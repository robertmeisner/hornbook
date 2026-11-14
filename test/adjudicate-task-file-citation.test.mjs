// Citation of a task file whose title has an apostrophe: the file name drops the apostrophe, a proposer that rebuilds
// the name from the title writes a hyphen for it, and the adjudication gate reads that citation as the task file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const GATE = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
const gate = (cwd, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: 'utf8', input, windowsHide: true });

test('a task-file citation with the apostrophe of the title written as a hyphen is saved as the real file', () => {
  const { project } = setup(1);
  task(project, ['new', "Show the pet's photo"], { as: 'claude:coord' });
  refine(project, 'DH-2', 'claude:coord');
  task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const art = path.join(tmp(), 'art');
  fs.mkdirSync(art);
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: 'run-1' }));
  const load = gate(project, ['load-findings', art, 'DH-2', 'task']);
  assert.equal(load.status, 0, load.stderr);
  const selection = JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8'));
  const { file } = JSON.parse(fs.readFileSync(path.join(art, 'evidence/task.json'), 'utf8'));
  // The name as a reader of the title writes it.
  const guessed = file.replace(/pets/i, 'pet-s');
  assert.notEqual(guessed, file, file);
  const save = (evidence) => {
    const [f] = selection.findings;
    const res = gate(project, ['save-adjudication', art], JSON.stringify({ findings: [{ receipt: f.receipt, finding: f.finding, disposition: 'rejected', reason: 'the task text covers it', evidence }] }));
    return { res, saved: fs.existsSync(path.join(art, 'proposal.json')) ? JSON.parse(fs.readFileSync(path.join(art, 'proposal.json'), 'utf8')).findings[0].evidence : null };
  };

  const ok = save([`evidence/${guessed}`, `${selection.ledger}:${guessed}:1`, `evidence/${file}`]);
  assert.equal(ok.res.status, 0, ok.res.stderr);
  assert.deepEqual(ok.saved, [`evidence/${file}`, `${selection.ledger}:${file}:1`, `evidence/${file}`]);
  assert.equal(gate(project, ['check-adjudication', art]).status, 0, 'the saved proposal passes the final gate');

  // Only this task's file is meant: a missing file of another task, or in another folder, is still refused.
  for (const wrong of [`evidence/${path.posix.dirname(file)}/dh-9 - Show-the-pet-s-photo.md`, `evidence/other/${path.posix.basename(guessed)}`]) {
    const bad = save([wrong]);
    assert.notEqual(bad.res.status, 0, wrong);
    assert.ok(bad.res.stderr.includes(`evidence ${wrong} is not a file in the run's evidence/`), bad.res.stderr);
    assert.equal(bad.saved, null);
  }

  // Without the copy of the task there is no name to compare with: references are checked as written, as before.
  fs.rmSync(path.join(art, 'evidence/task.json'));
  assert.equal(save([`evidence/${file}`]).res.status, 0);
  const strict = save([`evidence/${guessed}`]);
  assert.notEqual(strict.res.status, 0);
  assert.ok(strict.res.stderr.includes(`evidence evidence/${guessed} is not a file in the run's evidence/`), strict.res.stderr);
});
