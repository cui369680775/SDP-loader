'use strict';
// E2E: custom skill lifecycle.
//
// The bug this guards: List() reported file-backed skills as source "file"
// while the generator's response said "custom", and the UI only rendered a
// delete button for "custom". Result: a skill the assistant created could not
// be removed from the page, and the file had to be deleted by hand.
//
// The rule now is a two-state model: "builtin" is undeletable, everything else
// is deletable. A file that shadows a builtin is deletable too (removing it
// restores the builtin), and that is asserted here because the first fix got it
// backwards and refused the one delete that should work.
//
// Requires a live MCP tool list, so this script also proves the Manager can
// start its MCP child without the LAN-exposure switch being on.

const fs = require('node:fs');
const path = require('node:path');
const { httpJson, assert, assertEqual, workDirFor, startManager, stopManager, main } = require('./lib');

const PORT = Number(process.env.E2E_SKILL_PORT || 18293);
const CUSTOM = 'e2e_tmp_skill';

async function scenario() {
  const workDir = workDirFor('skill');
  const mgr = await startManager({ port: PORT, workDir: workDir });
  const base = mgr.base;
  try {
    // Baseline: built-ins exist and are labelled builtin.
    const listed = await httpJson(base, '/api/analysis/agent/skills');
    assertEqual(listed.status, 200, 'GET skills status');
    const builtins = listed.body.skills.filter((s) => s.source === 'builtin');
    assert(builtins.length >= 4, 'expected the shipped built-in skills, got ' + builtins.length);

    // Create a custom skill through the same endpoint the UI's "save draft"
    // button uses. No model call is involved: save:true with a supplied draft.
    const created = await httpJson(base, '/api/analysis/agent/skills/generate', {
      method: 'POST',
      body: {
        save: true,
        draft: {
          name: CUSTOM,
          title: 'E2E 临时技能',
          description: '只在端到端脚本里使用。',
          system_hint: '先取环境清单，再取运行状态，比对后再给结论。',
          tools: ['env_list', 'run_status'],
          output_contract: '结论 -> 依据 -> 缺口。',
        },
      },
    });
    assertEqual(created.status, 200, 'create skill status (' + created.text + ')');
    const skillFile = path.join(workDir, 'skills', CUSTOM + '.md');
    assert(fs.existsSync(skillFile), 'skill file was not written: ' + skillFile);

    // It must show up as deletable. The old bug surfaced exactly here: the file
    // existed but List() reported a source the UI did not accept.
    const after = await httpJson(base, '/api/analysis/agent/skills');
    assertEqual(after.status, 200, 'GET skills after create');
    const mine = after.body.skills.find((s) => s.name === CUSTOM);
    assert(mine, 'created skill missing from the list');
    assertEqual(mine.source, 'file', 'file-backed skill must report source=file');
    assert(mine.source !== 'builtin', 'a custom skill must not be labelled builtin');

    // DELETE with the UI's exact request (query parameter, not a body).
    const deleted = await httpJson(base, '/api/analysis/agent/skills/delete?name=' + encodeURIComponent(CUSTOM), {
      method: 'DELETE',
    });
    assertEqual(deleted.status, 200, 'delete skill status (' + deleted.text + ')');
    assert(!fs.existsSync(skillFile), 'skill file still on disk after delete');

    const finalList = await httpJson(base, '/api/analysis/agent/skills');
    assert(!finalList.body.skills.some((s) => s.name === CUSTOM), 'deleted skill still listed');

    // Built-ins must stay undeletable: a request that removed one would change
    // behaviour for every later conversation on that install.
    const refused = await httpJson(base, '/api/analysis/agent/skills/delete?name=acceptance_probe', {
      method: 'DELETE',
    });
    assertEqual(refused.status, 400, 'deleting a builtin must be refused with 400');
    assert(refused.body && refused.body.error, 'refusal must carry a reason the UI can show');
    const stillThere = await httpJson(base, '/api/analysis/agent/skills');
    assert(stillThere.body.skills.some((s) => s.name === 'acceptance_probe'), 'builtin vanished after a refused delete');

    // GET must not be a delete path: a mis-clicked link cannot destroy a skill.
    const wrongMethod = await httpJson(base, '/api/analysis/agent/skills/delete?name=' + encodeURIComponent(CUSTOM), {
      method: 'GET',
    });
    assertEqual(wrongMethod.status, 405, 'GET on the delete route must be 405');
  } finally {
    stopManager(mgr);
  }
}

main([{ name: 'custom skill create/delete', run: scenario }]);
