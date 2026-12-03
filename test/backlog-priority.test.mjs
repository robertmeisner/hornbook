import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ledgerTip, makeProject, task, run } from './backlog-helpers.mjs';

test('priority creation, status and grooming', () => {
  const { root, project } = makeProject();
  try {
    const as = 'claude:coord';
    task(project, ['init', '--prefix', 'DH'], { as });
    for (const value of ['high', 'medium', 'low']) task(project, ['new', value, '--priority', value], { as });
    task(project, ['new', 'missing'], { as });
    const bad = run(project, ['new', 'invalid', '--priority', 'urgent'], { as });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /task: --priority must be high, medium or low, not urgent/);
    const rows = task(project, ['list', '--json']).tasks;
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((r) => r.priority), ['high', 'medium', 'low', null]);
    for (const [i, value] of ['high', 'medium', 'low', null].entries()) {
      const id = `DH-${i + 1}`;
      assert.equal(task(project, ['status', id, '--json']).priority, value);
      assert.match(task(project, ['status', id]), new RegExp(`priority: ${value ?? 'none'}`));
      const file = fs.readdirSync(path.join(project, 'backlog/tasks')).find(f => f.toLowerCase().startsWith(`${id.toLowerCase()} - `));
      const raw = fs.readFileSync(path.join(project, 'backlog/tasks', file), 'utf8');
      if (value) assert.match(raw, new RegExp(`priority: ${value}`));
      else assert.doesNotMatch(raw, /^priority:/m);
    }
    const findings = task(project, ['groom', '--json']).findings.filter(f => f.rule === 'no-priority');
    assert.deepEqual(findings.map(f => f.id ?? f.task), ['DH-4']);
    assert.match(JSON.stringify(findings), /no priority: set high, medium or low/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('legacy READY without criteria is passed over', () => {
  const { root, project } = makeProject();
  try {
    const as = 'claude:coord';
    task(project, ['init', '--prefix', 'DH'], { as });
    const file = path.join(root, 'old.md');
    fs.writeFileSync(file, '# Backlog\n\n## DH-1: Old work\n\n- **Outcome:** work.\n\n## DH-2: Done work\n\n- **Outcome:** done.\n');
    task(project, ['migrate', file, '--stage', 'DH-1=READY', '--stage', 'DH-2=DONE', '--po', 'human:robert', '--coordinator', as], { as });
    const missing = task(project, ['groom', '--json']).findings.filter(f => f.rule === 'no-priority');
    assert.deepEqual(missing.map(f => f.id ?? f.task), ['DH-1']);
    const reason = 'DH-1 is READY without acceptance criteria; send it back to grooming';
    assert.match(task(project, ['claim', 'DH-1'], { as, fail: true }), new RegExp(reason));
    assert.match(JSON.stringify(task(project, ['next', '--parallel', '1', '--json']).skipped), new RegExp(reason));
    assert.match(task(project, ['next'], { as, fail: true }), new RegExp(reason));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('batch entries keep a priority and a bad one refuses the whole batch', () => {
  const { root, remote, project } = makeProject();
  try {
    const as = 'claude:coord';
    task(project, ['init', '--prefix', 'DH'], { as });
    const file = path.join(root, 'batch.json');
    const tip = () => ledgerTip(remote);
    const before = tip();
    for (const priority of ['urgent', 5, '']) {
      fs.writeFileSync(file, JSON.stringify([{ title: 'Fine', priority: 'high' }, { title: 'Bad', priority }]));
      const bad = run(project, ['new', '--batch', file, '--json'], { as });
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /priority must be high, medium or low/);
      assert.equal(tip(), before);
    }
    assert.equal(task(project, ['list', '--json']).tasks.length, 0);
    fs.writeFileSync(file, JSON.stringify([{ title: 'One', priority: 'high' }, { title: 'Two', priority: 'low' }, { title: 'Three' }]));
    assert.deepEqual(task(project, ['new', '--batch', file, '--json'], { as }).ids, ['DH-1', 'DH-2', 'DH-3']);
    for (const [i, value] of ['high', 'low', null].entries()) {
      const id = `DH-${i + 1}`;
      assert.equal(task(project, ['status', id, '--json']).priority, value);
      const name = fs.readdirSync(path.join(project, 'backlog/tasks')).find(f => f.toLowerCase().startsWith(`${id.toLowerCase()} - `));
      const raw = fs.readFileSync(path.join(project, 'backlog/tasks', name), 'utf8');
      if (value) assert.match(raw, new RegExp(`^priority: ${value}$`, 'm'));
      else assert.doesNotMatch(raw, /^priority:/m);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
