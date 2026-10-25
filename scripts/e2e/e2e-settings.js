'use strict';
// E2E: assistant settings round-trip.
//
// The bug this guards: POST used to REPLACE the stored settings, so saving only
// the two step budgets silently reset attachment retention to the default
// (and, worse, a form that omitted a field could pin it to the floor).
//
// Covered here:
//   1. GET returns defaults and the clamps, so the UI can render real limits
//   2. POST with one out-of-range field is clamped, not rejected
//   3. POST does not disturb fields it did not mention (merge semantics)
//   4. autonomous >= confirm is enforced (an "autonomous" downgrade is a bug)
//   5. values survive a Manager restart (a file, not process memory)
//   6. a bad edit can be undone with "上一个版本", and the undo is itself
//      undoable (rollback is a save, not a special case)

const { httpJson, assert, assertEqual, workDirFor, startManager, stopManager, run, main } = require('./lib');

const PORT = Number(process.env.E2E_SETTINGS_PORT || 18291);

async function scenario() {
  const workDir = workDirFor('settings');
  const mgr = await startManager({ port: PORT, workDir: workDir });
  try {
    const base = mgr.base;

    // 1. Defaults
    const first = await httpJson(base, '/api/analysis/agent/settings');
    assertEqual(first.status, 200, 'GET settings status');
    assert(first.body && first.body.settings, 'GET settings must return a settings object');
    assertEqual(first.body.settings.step_budget_confirm, 8, 'default confirm budget');
    assertEqual(first.body.settings.step_budget_autonomous, 18, 'default autonomous budget');
    assertEqual(first.body.settings.attachment_max_age_days, 30, 'default retention days');
    assertEqual(first.body.settings.attachment_max_megabytes, 512, 'default retention MB');
    assertEqual(first.body.limits.step_budget_max, 60, 'clamp ceiling exposed');
    assertEqual(first.body.limits.retain_megabytes_min, 32, 'retention floor exposed');

    // 2. Clamping: 999 becomes the ceiling, and the response echoes the value
    //    actually in force rather than the value that was typed.
    const clamped = await httpJson(base, '/api/analysis/agent/settings', {
      method: 'POST',
      body: { step_budget_autonomous: 999 },
    });
    assertEqual(clamped.status, 200, 'POST clamped status');
    assertEqual(clamped.body.settings.step_budget_autonomous, 60, 'autonomous clamped to 60');

    // 3. Merge semantics: the POST above did not mention retention.
    assertEqual(clamped.body.settings.attachment_max_age_days, 30, 'retention days survived a budget-only save');
    assertEqual(clamped.body.settings.attachment_max_megabytes, 512, 'retention MB survived a budget-only save');

    // 4. An autonomous budget below the manual one is raised, because a
    //    "slower autonomous mode" is never what the operator meant.
    const raised = await httpJson(base, '/api/analysis/agent/settings', {
      method: 'POST',
      body: { step_budget_confirm: 24, step_budget_autonomous: 5 },
    });
    assertEqual(raised.status, 200, 'POST raised status');
    assertEqual(raised.body.settings.step_budget_confirm, 24, 'confirm budget saved');
    assert(raised.body.settings.step_budget_autonomous >= 24,
      'autonomous budget must not be below the manual budget, got ' + raised.body.settings.step_budget_autonomous);

    // Retention edits must work on their own too, without touching budgets.
    const retention = await httpJson(base, '/api/analysis/agent/settings', {
      method: 'POST',
      body: { attachment_max_age_days: 7, attachment_max_megabytes: 256 },
    });
    assertEqual(retention.status, 200, 'POST retention status');
    assertEqual(retention.body.settings.step_budget_confirm, 24, 'budget survived a retention-only save');
    assertEqual(retention.body.settings.attachment_max_megabytes, 256, 'retention MB saved');

    // 5b. History + rollback. Two edits happened above (budgets, then
    //     retention), so the stack has the defaults and the intermediate value.
    const history = await httpJson(base, '/api/analysis/agent/settings/history');
    assertEqual(history.status, 200, 'GET settings history');
    assert(history.body.entries.length >= 2, 'history should hold the superseded versions, got ' + history.body.entries.length);
    assertEqual(history.body.max, 10, 'history cap exposed');
    assert(history.body.entries[0].replaced_at, 'history entries must carry a timestamp');

    const beforeRollback = await httpJson(base, '/api/analysis/agent/settings');
    assertEqual(beforeRollback.body.history_count, history.body.entries.length, 'history_count must match the history endpoint');

    // Rolling back undoes the retention edit (the newest entry is the value
    // that edit replaced), so retention returns to the defaults.
    const rollback = await httpJson(base, '/api/analysis/agent/settings/rollback', { method: 'POST', body: {} });
    assertEqual(rollback.status, 200, 'POST rollback (' + rollback.text.slice(0, 300) + ')');
    assertEqual(rollback.body.settings.attachment_max_age_days, 30, 'rollback restored retention days');
    assertEqual(rollback.body.settings.attachment_max_megabytes, 512, 'rollback restored retention MB');
    assertEqual(rollback.body.settings.step_budget_confirm, 24, 'rollback must not touch the budget it did not replace');

    // The rollback is itself a save, so the value it replaced is now on top:
    // a second rollback returns to it. This is what makes a mis-click harmless.
    const undo = await httpJson(base, '/api/analysis/agent/settings/rollback', { method: 'POST', body: {} });
    assertEqual(undo.status, 200, 'second rollback');
    assertEqual(undo.body.settings.attachment_max_age_days, 7, 'second rollback returned to the pre-rollback value');

    // Put the state back where the persistence check below expects it.
    await httpJson(base, '/api/analysis/agent/settings/rollback', { method: 'POST', body: {} });
    const settled = await httpJson(base, '/api/analysis/agent/settings');
    assertEqual(settled.body.settings.attachment_max_age_days, 30, 'settled retention days');
  } finally {
    stopManager(mgr);
  }

  // 6. An empty stack must answer 409 with a reason, not restore zeroes. The
  //    GUI disables the button on history_count=0, so a request here means the
  //    state is stale and the operator needs to be told.
  const emptyDir = workDirFor('settings-empty');
  const emptyMgr = await startManager({ port: PORT + 2, workDir: emptyDir });
  try {
    const refused = await httpJson(emptyMgr.base, '/api/analysis/agent/settings/rollback', { method: 'POST', body: {} });
    assertEqual(refused.status, 409, 'rollback with no history must be 409');
    assert(refused.body && refused.body.error, 'the refusal must carry a reason');
    const unchanged = await httpJson(emptyMgr.base, '/api/analysis/agent/settings');
    assertEqual(unchanged.body.settings.step_budget_confirm, 8, 'a refused rollback must not change settings');
  } finally {
    stopManager(emptyMgr);
  }

  // 7. Persistence: a second Manager on the same work-dir must read back the
  //    saved values. This is what makes the settings survive an upgrade.
  const again = await startManager({ port: PORT + 1, workDir: workDir });
  try {
    const reloaded = await httpJson(again.base, '/api/analysis/agent/settings');
    assertEqual(reloaded.status, 200, 'GET after restart status');
    // State after the three rollbacks above: budgets 24/24 (untouched by the
    // retention rollback) and retention back at the shipped 30d/512MB.
    assertEqual(reloaded.body.settings.step_budget_confirm, 24, 'confirm budget persisted');
    assertEqual(reloaded.body.settings.step_budget_autonomous, 24, 'autonomous budget persisted');
    assertEqual(reloaded.body.settings.attachment_max_age_days, 30, 'retention days persisted');
    assertEqual(reloaded.body.settings.attachment_max_megabytes, 512, 'retention MB persisted');
    assert(reloaded.body.history_count > 0, 'history must survive a restart too, or undo dies with the process');
  } finally {
    stopManager(again);
  }
}

main([{ name: 'settings round-trip', run: scenario }]);
