'use strict';
// E2E: the ReAct step limit.
//
// The bug this guards: when the tool budget ran out, the loop returned a canned
// sentence and threw away every tool result it had just collected — the operator
// paid for N steps of retrieval and got "已达到上限" for it. A second bug hid in
// the same path: the synthetic wrap-up instruction was appended to the session,
// so the next turn opened with a question the operator never asked.
//
// This script needs a real MCP child (the tool list is fetched from it) and a
// stub LLM that keeps asking for tools until it is told to stop. Flow:
//
//   1. create a thread with 逐步确认 budget = 3
//   2. the stub answers every tool-bearing request with env.list
//   3. assert status=step_limit, steps==limit==3, reply carries the wrap-up
//   4. assert the session on disk has no synthetic instruction and no stray
//      user turn
//   5. assert the wrap-up call went out WITHOUT tools (that is what makes it a
//      summary rather than another step)

const fs = require('node:fs');
const path = require('node:path');
const {
  httpJson, assert, assertEqual, workDirFor,
  startManager, stopManager, startStubLLM, stopStubLLM, main, sleep,
} = require('./lib');

const PORT = Number(process.env.E2E_STEP_PORT || 18297);
const LLM_PORT = Number(process.env.E2E_STUB_PORT || 18298);

async function scenario() {
  const workDir = workDirFor('step');
  const stub = await startStubLLM({ port: LLM_PORT, workDir: workDir });
  const mgr = await startManager({
    port: PORT,
    workDir: workDir,
    llmStub: stub.base,
  });
  try {
    // A budget of 3 keeps the test fast. 60 is the ceiling; anything in range
    // exercises the same branch, and a small number makes the failure readable.
    const settings = await httpJson(mgr.base, '/api/analysis/agent/settings', {
      method: 'POST',
      body: { step_budget_confirm: 3, step_budget_autonomous: 3 },
    });
    assertEqual(settings.status, 200, 'POST step budget');
    assertEqual(settings.body.settings.step_budget_confirm, 3, 'budget saved');

    const chat = await httpJson(mgr.base, '/api/analysis/chat', {
      method: 'POST',
      body: {
        messages: [{ role: 'user', content: '把三个环境的清单都核对一遍。' }],
        skill: 'general',
        autonomous: false,
      },
    });
    assertEqual(chat.status, 200, 'chat status (' + chat.text.slice(0, 400) + ')');

    // 1. The stop must be reported as a budget stop, with the ceiling it hit.
    assertEqual(chat.body.status, 'step_limit', 'chat status field');
    assertEqual(chat.body.steps, 3, 'steps consumed must equal the budget');
    assertEqual(chat.body.limit, 3, 'the ceiling must be echoed, not hard-coded in the UI');

    // 2. The wrap-up must be present. This is the regression: an empty canned
    //    stop would still be status=step_limit, so the reply text is the check.
    assert(typeof chat.body.reply === 'string' && chat.body.reply.length > 0, 'reply must not be empty');
    assert(chat.body.reply.includes('上限'), 'reply must explain the stop: ' + chat.body.reply);
    assert(chat.body.reply.includes('收尾') || chat.body.reply.includes('已确认'),
      'reply must carry the wrap-up content, not just a limit notice: ' + chat.body.reply);
    assert(chat.body.reply.includes('继续执行'), 'reply must tell the operator how to continue');

    // 3. The model DID stop asking for tools during the wrap-up call. If the
    //    wrap-up still offered tools, the model would loop forever.
    assertEqual(stub.wrapUps, 1, 'exactly one tool-less wrap-up call');
    assertEqual(stub.toolCalls, 3, 'the stub should have been asked for tools exactly budget times');

    // 4. The synthetic instruction must not be persisted. The session file is
    //    the thing the next turn reads, so a leak here changes the next answer.
    assert(chat.body.session_id, 'response must carry a session id');
    const sessionPath = path.join(workDir, 'agent-memory', 'sessions', chat.body.session_id + '.json');
    assert(fs.existsSync(sessionPath), 'session not persisted: ' + sessionPath);
    const raw = fs.readFileSync(sessionPath, 'utf8');
    assert(!raw.includes('本轮工具调用次数已达上限，需要先收尾'),
      'the synthetic wrap-up instruction leaked into the session file');
    const stored = JSON.parse(raw);
    const userTurns = stored.messages.filter((m) => m.role === 'user');
    assertEqual(userTurns.length, 1, 'session must contain exactly the operator turn, got ' + userTurns.length);
    assertEqual(userTurns[0].content, '把三个环境的清单都核对一遍。', 'operator turn was rewritten');
    const last = stored.messages[stored.messages.length - 1];
    assertEqual(last.role, 'assistant', 'the wrap-up summary must be the last stored message');

    // 5. The tool log survived: the tool results are still in the session, so a
    //    follow-up "继续执行" resumes from real data instead of from scratch.
    const toolTurns = stored.messages.filter((m) => m.role === 'tool');
    assertEqual(toolTurns.length, 3, 'tool results were discarded from the session');

    // 6. The session listing (what the sidebar renders) must show this thread,
    //    so a stop is recoverable after a reload.
    const sessions = await httpJson(mgr.base, '/api/analysis/agent/sessions');
    assertEqual(sessions.status, 200, 'GET sessions');
    assert(sessions.body.sessions.some((s) => s.id === chat.body.session_id), 'stopped thread missing from the session list');

    // 7. Continuing must be possible: a second turn with the same session id
    //    must not re-run the wrap-up or renumber the budget.
    const followUp = await httpJson(mgr.base, '/api/analysis/chat', {
      method: 'POST',
      body: {
        session_id: chat.body.session_id,
        messages: [{ role: 'user', content: '继续' }],
        skill: 'general',
        autonomous: false,
      },
    });
    assertEqual(followUp.status, 200, 'follow-up status (' + followUp.text.slice(0, 300) + ')');
    assert(followUp.body.steps <= 4, 'follow-up must start with a fresh budget, got ' + followUp.body.steps);
  } finally {
    stopManager(mgr);
    stopStubLLM(stub);
  }
}

async function autonomousScenario() {
  // The same limit must apply in ReAct mode, driven by the OTHER setting. This
  // catches a copy/paste bug where autonomy read the manual budget.
  const workDir = workDirFor('step-auto');
  const stub = await startStubLLM({ port: LLM_PORT + 1, workDir: workDir });
  const mgr = await startManager({ port: PORT + 1, workDir: workDir, llmStub: stub.base });
  try {
    const settings = await httpJson(mgr.base, '/api/analysis/agent/settings', {
      method: 'POST',
      body: { step_budget_confirm: 2, step_budget_autonomous: 5 },
    });
    assertEqual(settings.body.settings.step_budget_autonomous, 5, 'autonomous budget saved');

    const chat = await httpJson(mgr.base, '/api/analysis/chat', {
      method: 'POST',
      body: {
        messages: [{ role: 'user', content: '自动核对三个环境。' }],
        skill: 'general',
        autonomous: true,
      },
    });
    assertEqual(chat.status, 200, 'autonomous chat status');
    assertEqual(chat.body.status, 'step_limit', 'autonomous chat must stop at its own budget');
    assertEqual(chat.body.limit, 5, 'autonomous run must use the autonomous budget, not the manual one');
    assertEqual(chat.body.steps, 5, 'autonomous steps');
    assertEqual(stub.toolCalls, 5, 'autonomous tool calls');
  } finally {
    stopManager(mgr);
    stopStubLLM(stub);
  }
}

main([
  { name: 'step limit wrap-up', run: scenario },
  { name: 'autonomous budget', run: autonomousScenario },
]);
