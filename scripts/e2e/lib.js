'use strict';
// Shared helpers for the end-to-end scripts in this directory.
//
// These scripts exist because the paths they cover were each broken at least
// once, and every break was found by hand, mid-test:
//
//   settings      a POST that edits one field used to reset the others
//   skill delete  the source label disagreed with List(), so nothing was
//                 deletable from the UI
//   attachments   the capacity sweep first dropped the NEWEST files
//   step limit    the loop stopped with a canned sentence and lost the tool log
//
// Go unit tests cover the logic; these scripts cover the wiring an operator
// actually touches (HTTP routes, JSON field names, disk layout). They start a
// real Manager on an isolated port and never touch the production one.

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const MANAGER_BIN = process.env.E2E_MANAGER_BIN || path.join(REPO, 'quic-agent-manager.exe');
const MCP_BIN = process.env.E2E_MCP_BIN || path.join(REPO, 'sdp-perf-mcp.exe');
const LICENSE = process.env.E2E_LICENSE || path.join(REPO, 'dist', 'license.dat');
const TMP_ROOT = process.env.E2E_TMP || 'D:\\gotmp';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(message + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
}

async function httpJson(base, route, options) {
  const opts = options || {};
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    init.headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(base + route, init);
  const text = await resp.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (err) {
    parsed = null;
  }
  return { status: resp.status, body: parsed, text: text };
}

function rmrf(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) {
    // Windows keeps a handle for a moment after a killed child exits.
  }
}

// workDirFor gives each run its own tree so two runs never share state.
function workDirFor(name) {
  const dir = path.join(TMP_ROOT, 'e2e-' + name + '-' + process.pid + '-' + Date.now());
  rmrf(dir);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// startManager spawns an isolated Manager. It refuses to serve without a
// license, so every caller passes the same arguments.
async function startManager(opts) {
  const port = opts.port;
  const workDir = opts.workDir;
  const args = [
    '-port', String(port),
    '-work-dir', workDir,
    '-store', path.join(workDir, 'agents.json'),
    '-history-store', path.join(workDir, 'run-history.json'),
    '-llm-config', path.join(workDir, 'llm-config.json'),
    '-mcp-bin', MCP_BIN,
    '-license', LICENSE,
    '-local-work-dir', path.join(workDir, 'remote-jobs'),
  ];
  if (opts.llmStub) {
    fs.writeFileSync(path.join(workDir, 'llm-config.json'), JSON.stringify({
      base_url: opts.llmStub,
      api_key: 'e2e-stub',
      model: 'stub',
      timeout_sec: 60,
      max_tokens: 512,
      temperature: 0,
    }, null, 2));
  }
  const stdout = fs.openSync(path.join(workDir, 'manager.out.log'), 'a');
  const stderr = fs.openSync(path.join(workDir, 'manager.err.log'), 'a');
  const child = spawn(MANAGER_BIN, args, {
    cwd: workDir,
    stdio: ['ignore', stdout, stderr],
    windowsHide: true,
  });
  const base = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error('Manager exited early (code ' + child.exitCode + '); see ' + path.join(workDir, 'manager.err.log'));
    }
    try {
      const resp = await fetch(base + '/api/health');
      if (resp.ok) {
        return { child: child, base: base, workDir: workDir, port: port };
      }
    } catch (err) {
      // not listening yet
    }
    await sleep(250);
  }
  throw new Error('Manager did not become healthy on port ' + port);
}

// stopManager kills the tree: the Manager owns an MCP grandchild, and a leaked
// grandchild holds the MCP port and breaks the next script.
function stopManager(mgr) {
  if (!mgr || !mgr.child || mgr.child.exitCode !== null) {
    return;
  }
  try {
    execFileSync('taskkill', ['/PID', String(mgr.child.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch (err) {
    try { mgr.child.kill(); } catch (e) { /* already gone */ }
  }
}

// startStubLLM imitates an OpenAI-compatible endpoint. Behaviour is driven by
// whether the request advertises tools:
//   tools present -> ask for a read-only tool (the ReAct case)
//   tools absent  -> answer in prose (the wrap-up call)
function startStubLLM(opts) {
  const logPath = path.join(opts.workDir, 'stub-llm.log');
  const state = { calls: 0, toolCalls: 0, wrapUps: 0, logPath: logPath };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (req.url && req.url.indexOf('/models') >= 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'stub' }] }));
        return;
      }
      state.calls += 1;
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (err) { body = {}; }
      const toolCount = Array.isArray(body.tools) ? body.tools.length : 0;
      fs.appendFileSync(logPath, JSON.stringify({ call: state.calls, tools: toolCount }) + '\n');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (toolCount > 0) {
        state.toolCalls += 1;
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: '\u6b63\u5728\u6838\u5bf9\u73af\u5883\u6e05\u5355\uff08\u7b2c ' + state.toolCalls + ' \u6b65\uff09\u3002',
              tool_calls: [{
                id: 'call_' + state.toolCalls,
                type: 'function',
                function: { name: 'env.list', arguments: '{}' },
              }],
            },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }));
        return;
      }
      state.wrapUps += 1;
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '\u6536\u5c3e\u6458\u8981\uff1a\u5df2\u786e\u8ba4\u7684\u73af\u5883\u6e05\u5355\u89c1\u5de5\u5177\u7ed3\u679c\uff1b\u5c1a\u672a\u53d6\u5230\u7684\u6570\u636e\u5df2\u5217\u51fa\u3002',
            tool_calls: [],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 20 },
      }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => {
      state.server = server;
      state.base = 'http://127.0.0.1:' + opts.port;
      resolve(state);
    });
  });
}

function stopStubLLM(stub) {
  if (stub && stub.server) {
    try { stub.server.close(); } catch (err) { /* closed */ }
  }
}

// run wraps a scenario so every script has the same PASS/FAIL shape and a
// non-zero exit code on failure, which is what a batch runner needs.
async function run(name, scenario) {
  const started = Date.now();
  console.log('');
  console.log('=== ' + name + ' ===');
  try {
    await scenario();
    console.log('PASS ' + name + ' (' + (Date.now() - started) + 'ms)');
    return true;
  } catch (err) {
    console.error('FAIL ' + name + ': ' + (err && err.stack ? err.stack : err));
    return false;
  }
}

async function main(scenarios) {
  let failures = 0;
  for (const item of scenarios) {
    const ok = await run(item.name, item.run);
    if (!ok) { failures += 1; }
  }
  console.log('');
  if (failures > 0) {
    console.error(failures + ' scenario(s) failed');
    process.exitCode = 1;
    return;
  }
  console.log('all scenarios passed');
}

module.exports = {
  REPO: REPO, MANAGER_BIN: MANAGER_BIN, MCP_BIN: MCP_BIN, LICENSE: LICENSE, TMP_ROOT: TMP_ROOT,
  sleep: sleep, assert: assert, assertEqual: assertEqual, httpJson: httpJson,
  rmrf: rmrf, workDirFor: workDirFor,
  startManager: startManager, stopManager: stopManager,
  startStubLLM: startStubLLM, stopStubLLM: stopStubLLM,
  run: run, main: main,
};
