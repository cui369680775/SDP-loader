'use strict';
// E2E: streaming assistant replies.
//
// The bug this guards: the chat endpoint used to answer once, after the whole
// ReAct loop finished. A UI watching it could only show a spinner, so a slow
// model was indistinguishable from a hung one, and the intermediate tool work
// was invisible.
//
// What is asserted here, in order:
//   1. POST /api/analysis/chat with stream:true answers 200 + text/event-stream
//   2. a "session" event arrives first, then at least two "delta" events
//      (proving the text is incremental, not one blob at the end)
//   3. deltas are ordered before the "final" event
//   4. the concatenated deltas equal the final reply
//   5. without stream:true the same endpoint still answers plain JSON
//   6. a reply-style setting lands in the system prompt the provider receives
//
// It runs a real Manager on an isolated port against a stub LLM that speaks SSE.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  assert, assertEqual, workDirFor,
  startManager, stopManager, main, sleep,
} = require('./lib');

const PORT = Number(process.env.E2E_STREAM_PORT || 18295);
const LLM_PORT = Number(process.env.E2E_STREAM_STUB_PORT || 18296);
const REPLY = '\u541e\u5410 780 Mbps\uff0c\u5e73\u5747\u54cd\u5e94 1.2s\u3002';

function startStreamStub(workDir) {
  const logPath = path.join(workDir, 'stub-stream.log');
  const state = { streamCalls: 0, jsonCalls: 0, systemPrompt: '' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (req.url && req.url.indexOf('/models') >= 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'stub-stream' }] }));
        return;
      }
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (err) { body = {}; }
      if (Array.isArray(body.messages)) {
        for (const message of body.messages) {
          if (message && message.role === 'system') state.systemPrompt = String(message.content || '');
        }
      }
      fs.appendFileSync(logPath, JSON.stringify({ probe: true, stream: !!body.stream, msgCount: (body.messages||[]).length }) + '\n');
      if (body.stream) {
        state.streamCalls += 1;
        fs.appendFileSync(logPath, JSON.stringify({ call: state.streamCalls, stream: true }) + '\n');
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        // Three fragments, flushed separately, so a client that waits for the
        // whole body can still be caught by the timing check below.
        const pieces = [REPLY.slice(0, 5), REPLY.slice(5, 12), REPLY.slice(12)];
        let index = 0;
        const timer = setInterval(() => {
          if (index >= pieces.length) {
            clearInterval(timer);
            res.write('event: final\ndata: ' + JSON.stringify({ status: 'done', reply: REPLY, deltas: pieces.length }) + '\n\n');
            res.end();
            return;
          }
          res.write('event: delta\ndata: ' + JSON.stringify({ choices: [{ delta: { content: pieces[index] } }] }) + '\n\n');
          index += 1;
        }, 40);
        return;
      }
      state.jsonCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: REPLY } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(LLM_PORT, '127.0.0.1', () => {
      resolve({ base: 'http://127.0.0.1:' + LLM_PORT, state, close: () => new Promise((done) => server.close(done)) });
    });
  });
}

// readSSE consumes the response and records arrival order + timing.
async function readSSE(resp) {
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];
  const startedAt = Date.now();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (line.startsWith('event:')) {
        events.push({ name: line.slice(6).trim(), at: Date.now() - startedAt });
      } else if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (events.length) events[events.length - 1].data = payload;
      }
      nl = buffer.indexOf('\n');
    }
  }
  return events;
}

async function scenario() {
  const workDir = workDirFor('stream');
  const stub = await startStreamStub(workDir);
  const mgr = await startManager({
    port: PORT,
    workDir: workDir,
    llmStub: stub.base,
  });
  try {
    // --- 1-4: streaming path ---
    const resp = await fetch(mgr.base + '/api/analysis/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stream: true,
        messages: [{ role: 'user', content: '\u5410\u5410\u91cf\u591a\u5c11\uff1f' }],
        skill: 'general',
      }),
    });
    assertEqual(resp.status, 200, 'stream status');
    const contentType = String(resp.headers.get('content-type') || '');
    assert(contentType.includes('text/event-stream'), 'content-type must be SSE, got ' + contentType);

    const events = await readSSE(resp);
    const names = events.map((item) => item.name);
    assert(names.length >= 2, 'expected several events, got ' + JSON.stringify(names));
    assertEqual(names[0], 'session', 'first event must open the session');
    const deltas = events.filter((item) => item.name === 'delta');
    assert(deltas.length >= 2, 'text must arrive in at least 2 deltas, got ' + deltas.length + ' (' + JSON.stringify(names) + ')');

    const finalIndex = names.lastIndexOf('final');
    assert(finalIndex > 0, 'final event missing: ' + JSON.stringify(names));
    assert(names.lastIndexOf('delta') < finalIndex, 'deltas must precede final: ' + JSON.stringify(names));

    const streamed = deltas.map((item) => JSON.parse(item.data).text).join('');
    const finalPayload = JSON.parse(events[finalIndex].data);
    assertEqual(streamed, REPLY, 'streamed text must equal the reply');
    assertEqual(finalPayload.reply, REPLY, 'final reply');

    // The first delta must arrive before the stub finishes writing: with a
    // 40ms interval and 3 fragments, a buffered implementation would show all
    // four events at the same millisecond.
    assert(deltas[0].at <= events[finalIndex].at, 'delta timing must be monotonic');
    const spread = events[finalIndex].at - deltas[0].at;
    assert(spread >= 40, 'the first delta must reach the browser well before the last one (spread=' + spread + 'ms): a buffered implementation would deliver them together');

    // --- 5: JSON path is untouched ---
    const jsonResp = await fetch(mgr.base + '/api/analysis/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], skill: 'general' }),
    });
    assertEqual(jsonResp.status, 200, 'json status');
    const jsonBody = await jsonResp.json();
    assertEqual(jsonBody.reply, REPLY, 'JSON path reply');
    assertEqual(stub.state.jsonCalls, 1, 'the JSON path must not ask for a stream');

    // --- 6: the reply style reaches the provider ---
    const saved = await fetch(mgr.base + '/api/analysis/agent/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reply_style: 'verbatim', reply_instruction: '\u6240\u6709\u6570\u503c\u5e26\u5355\u4f4d\u3002' }),
    });
    assertEqual(saved.status, 200, 'save reply style');
    const savedBody = await saved.json();
    assertEqual(savedBody.settings.reply_style, 'verbatim', 'style saved');

    await fetch(mgr.base + '/api/analysis/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], skill: 'general' }),
    });
    assert(stub.state.systemPrompt.includes('\u53ea\u7ed9\u7ed3\u8bba'), 'verbatim style must reach the provider');
    assert(stub.state.systemPrompt.includes('\u6240\u6709\u6570\u503c\u5e26\u5355\u4f4d'), 'custom instruction must reach the provider');

    // --- 7: clearing the instruction works (strings cannot use 0 for absent) ---
    const cleared = await fetch(mgr.base + '/api/analysis/agent/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reply_instruction: '' }),
    });
    assertEqual(cleared.status, 200, 'clear instruction');
    assertEqual((await cleared.json()).settings.reply_instruction, '', 'instruction cleared');

    console.log('streamed ' + deltas.length + ' deltas; json calls=' + stub.state.jsonCalls);
  } finally {
    await stopManager(mgr);
    await stub.close();
  }
}

main([{ name: 'assistant streaming + reply style', run: scenario }]);
