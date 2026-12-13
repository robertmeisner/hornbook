import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, inspect } from './startup-fixture.mjs';

test('registration lifecycle across linked checkouts', { skip: process.platform !== 'linux' }, () => {
  const { project, home, env, git, history } = fixture();
  const linked = path.join(home, 'linked');
  git('commit', '--allow-empty', '-qm', 'initial');
  git('worktree', 'add', '-q', linked);
  const cli = path.resolve('bin/hb.mjs');
  function run(dir, action, yes = false, extra = {}, expected = 0) {
    const r = spawnSync(process.execPath, [cli, 'startup', action, '--project', dir, ...(yes ? ['--yes'] : [])],
      { windowsHide: true, timeout: 120000, env: { ...env, ...extra }, encoding: 'utf8' });
    const output = r.stdout + r.stderr;
    assert.equal(r.status, expected, output);
    inspect(output);
    return expected === 0 ? r.stdout : output;
  }
  for (const dir of [project, linked]) {
    fs.mkdirSync(path.join(dir, '.hornbook'));
    fs.writeFileSync(path.join(dir, '.hornbook/active.json'), JSON.stringify({ release: 'fixture' }));
  }
  const before = fs.readdirSync(home, { recursive: true });
  assert.match(run(project, 'status'), /disabled/);
  const preview = run(linked, 'enable');
  assert.ok(preview.includes(project) && preview.includes(cli));
  assert.match(preview, /Windows.*Ubuntu/);
  assert.match(preview, /continuous/);
  assert.deepEqual(fs.readdirSync(home, { recursive: true }), before);
  assert.match(run(project, 'enable', true, { FAIL: '1' }, 1), /systemd/);
  assert.match(run(project, 'status'), /disabled/);
  assert.match(run(project, 'enable', true, { FAIL_RELOAD: '1' }, 1), /daemon-reload/);
  assert.match(run(project, 'status'), /disabled/);
  const agent = path.join(home, '42');
  fs.mkdirSync(agent);
  fs.writeFileSync(path.join(agent, 'stat'), '42 (codex) S 1');
  fs.writeFileSync(path.join(agent, 'cmdline'), 'codex\0');
  for (const action of ['enable', 'disable']) {
    for (const guard of [{ HB_READONLY: '1' }, { HB_PROC_ROOT: home, HB_PROC_START: '42' }]) {
      assert.match(run(project, action, true, guard, 1), /person|agent|workflow/);
    }
    const plan = run(project, action);
    assert.ok(run(linked, action, true).includes(plan.trim()));
    run(project, action, true);
    assert.match(run(project, 'status'), action === 'enable' ? /waiting/ : /disabled/);
  }
  assert.equal(history(), 'enable\ndisable\n');
  const unit = JSON.parse(preview.split('\n').find(l => l.startsWith('Entry ')).slice(6));
  fs.writeFileSync(unit, 'unrelated');
  run(project, 'enable', true, {}, 1);
  run(project, 'disable', true, {}, 1);
  assert.equal(fs.readFileSync(unit, 'utf8'), 'unrelated');
});
