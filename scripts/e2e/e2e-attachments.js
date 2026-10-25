'use strict';
// E2E: attachment retention (the screenshot cache).
//
// The bug this guards: the first version of the capacity sweep sorted newest
// first but dropped the newest files instead of the oldest. An operator would
// press "清理" and lose the screenshot they had just pasted while a year of
// stale evidence stayed.
//
// Order matters here: the Manager runs one sweep pass at startup
// (startAttachmentSweeper), so files are created AFTER the Manager is healthy.
// Creating them first would let the boot pass do the deleting and the script
// would then assert against an empty directory for the wrong reason.
//
// Layout driven (same as the app):
//   <work-dir>/agent-memory/attachments/<hash>.png
//   <work-dir>/agent-memory/sessions/<id>.json  containing attach://<hash>.png

const fs = require('node:fs');
const path = require('node:path');
const { httpJson, assert, assertEqual, workDirFor, startManager, stopManager, main } = require('./lib');

const PORT = Number(process.env.E2E_ATTACH_PORT || 18295);
const DAY = 24 * 60 * 60 * 1000;

const PNG_HEADER = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function writeAttachment(dir, name, bytes, ageMs) {
  const target = path.join(dir, name);
  const payload = Buffer.concat([PNG_HEADER, Buffer.alloc(Math.max(0, bytes - PNG_HEADER.length), 7)]);
  fs.writeFileSync(target, payload);
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(target, when, when);
  return target;
}

async function ageRuleScenario() {
  const workDir = workDirFor('attach-age');
  const attachDir = path.join(workDir, 'agent-memory', 'attachments');
  const sessionDir = path.join(workDir, 'agent-memory', 'sessions');
  fs.mkdirSync(attachDir, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });

  const mgr = await startManager({ port: PORT, workDir: workDir });
  const base = mgr.base;
  try {
    // Kept because a live thread references it, whatever its age.
    const referenced = 'keeppng0000000000000000000000000000000000000000000000000000000001.png';
    writeAttachment(attachDir, referenced, 4096, 60 * DAY);
    // Kept because it is inside the ten-minute grace window (upload in flight).
    const fresh = 'newpng00000000000000000000000000000000000000000000000000000000002.png';
    writeAttachment(attachDir, fresh, 4096, 60 * 1000);
    // Expired: unreferenced and past the 30-day retention window.
    const expired = 'oldpng00000000000000000000000000000000000000000000000000000000003.png';
    writeAttachment(attachDir, expired, 4096, 45 * DAY);
    // Just inside the window: must survive the age rule on its own.
    const young = 'youngpng0000000000000000000000000000000000000000000000000000000004.png';
    writeAttachment(attachDir, young, 4096, 20 * DAY);

    // The session file is what makes the first image referenced. Written in the
    // stored schema, which also exercises the reference parser.
    fs.writeFileSync(path.join(sessionDir, 'e2e-session.json'), JSON.stringify({
      id: 'e2e-session',
      updated: new Date().toISOString(),
      title: 'e2e attachment reference',
      messages: [
        { role: 'user', content: '看这张截图 attach://' + referenced },
        { role: 'assistant', content: '收到。' },
      ],
    }, null, 2));

    // Stats must match disk, otherwise the "预览" dialog is reassuring fiction.
    const stats = await httpJson(base, '/api/analysis/agent/attachments/stats');
    assertEqual(stats.status, 200, 'GET attachment stats');
    assertEqual(stats.body.files, 4, 'stats files');
    assertEqual(stats.body.referenced, 1, 'stats referenced');
    assertEqual(stats.body.orphan_files, 3, 'stats orphans');
    assertEqual(stats.body.bytes, 4 * 4096, 'stats bytes');
    assertEqual(stats.body.orphan_bytes, 3 * 4096, 'stats orphan bytes');
    assertEqual(stats.body.max_bytes, 512 * 1024 * 1024, 'default cap reported');

    // Dry run reports the same set and deletes nothing.
    const dry = await httpJson(base, '/api/analysis/agent/attachments/sweep', {
      method: 'POST',
      body: { dry_run: true },
    });
    assertEqual(dry.status, 200, 'POST dry run');
    assertEqual(dry.body.result.deleted, 1, 'dry run should find exactly the expired orphan');
    assertEqual(fs.readdirSync(attachDir).length, 4, 'dry run touched disk');

    // Real sweep: same decision, now applied.
    const sweep = await httpJson(base, '/api/analysis/agent/attachments/sweep', { method: 'POST' });
    assertEqual(sweep.status, 200, 'POST sweep');
    assertEqual(sweep.body.result.deleted, 1, 'sweep should delete exactly the expired orphan');
    const remaining = fs.readdirSync(attachDir).sort();
    assert(remaining.includes(referenced), 'referenced image was deleted: ' + remaining.join(','));
    assert(remaining.includes(fresh), 'fresh orphan was deleted inside the grace window: ' + remaining.join(','));
    assert(remaining.includes(young), 'orphan inside the retention window was deleted: ' + remaining.join(','));
    assert(!remaining.includes(expired), 'expired orphan survived: ' + remaining.join(','));

    // Stats after the sweep must agree with disk, not with a cached count.
    const after = await httpJson(base, '/api/analysis/agent/attachments/stats');
    assertEqual(after.body.files, 3, 'stats files after sweep');
    assertEqual(after.body.referenced, 1, 'stats referenced after sweep');
    assertEqual(after.body.orphan_files, 2, 'stats orphans after sweep');
    assertEqual(after.body.last_sweep_deleted, 1, 'stats records the sweep result');
    assertEqual(after.body.last_sweep_bytes, 4096, 'stats records freed bytes');

    // A second sweep must be a no-op: idempotent, no repeated deletes.
    const again = await httpJson(base, '/api/analysis/agent/attachments/sweep', { method: 'POST' });
    assertEqual(again.body.result.deleted, 0, 'second sweep must not delete anything');
  } finally {
    stopManager(mgr);
  }
}

async function capRuleScenario() {
  const workDir = workDirFor('attach-cap');
  const attachDir = path.join(workDir, 'agent-memory', 'attachments');
  fs.mkdirSync(attachDir, { recursive: true });

  const mgr = await startManager({ port: PORT + 1, workDir: workDir });
  try {
    // 32 MB is the floor the setting accepts, so the files are sized to exceed
    // it: 3 x 12 MB = 36 MB. Only the age rule is out of play (all fresh), which
    // is the point — this isolates the capacity branch where newest-first lived.
    const size = 12 * 1024 * 1024;
    const oldest = 'cappng000000000000000000000000000000000000000000000000000000000001.png';
    const middle = 'cappng000000000000000000000000000000000000000000000000000000000002.png';
    const newest = 'cappng000000000000000000000000000000000000000000000000000000000003.png';
    writeAttachment(attachDir, oldest, size, 60 * 60 * 1000);
    writeAttachment(attachDir, middle, size, 50 * 60 * 1000);
    writeAttachment(attachDir, newest, size, 40 * 60 * 1000);

    // The shipped cap is 512 MB, far above these three files. Lower it to the
    // floor the setting accepts (32 MB) so the capacity branch is reachable.
    const capped = await httpJson(mgr.base, '/api/analysis/agent/settings', {
      method: 'POST',
      body: { attachment_max_megabytes: 32 },
    });
    assertEqual(capped.status, 200, 'POST cap setting');
    assertEqual(capped.body.settings.attachment_max_megabytes, 32, 'cap setting applied');

    const swept = await httpJson(mgr.base, '/api/analysis/agent/attachments/sweep', { method: 'POST' });
    assertEqual(swept.status, 200, 'POST cap sweep');
    assertEqual(swept.body.result.deleted, 1, 'cap sweep should evict exactly one file');

    const left = fs.readdirSync(attachDir).sort();
    assert(!left.includes(oldest), 'the OLDEST file survived the capacity rule (newest-first bug): ' + left.join(','));
    assert(left.includes(middle), 'the middle file was evicted instead of the oldest: ' + left.join(','));
    assert(left.includes(newest), 'the NEWEST file was evicted: ' + left.join(','));
    assertEqual(swept.body.result.freed_bytes, size, 'freed bytes must equal the evicted file');
  } finally {
    stopManager(mgr);
  }
}

main([
  { name: 'attachment age rule', run: ageRuleScenario },
  { name: 'attachment capacity rule', run: capRuleScenario },
]);
