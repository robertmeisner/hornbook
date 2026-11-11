// DH-705: hb task init --prefix sets the ledger prefix while no task exists, keeps it with a note once one does,
// and hb apply gives its derived prefix only when it creates the ledger.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { git, ledgerTip, makeProject, run, task } from './backlog-helpers.mjs';

const as = 'claude:coord';
const prefixOn = (remote) => git(remote, 'show', 'refs/heads/hb/backlog:config.yml').match(/^task_prefix: (.+)$/m)[1];
// A project whose ledger was created the way hb apply does, with the derived prefix CA.
const withLedger = () => {
  const p = makeProject();
  task(p.project, ['init', '--initial-prefix', 'CA'], { as });
  return p;
};

describe('init --prefix on an existing ledger', () => {
  test('AC #1: with no task it sets the prefix, and the next task is APP-1', () => {
    const { project, remote } = withLedger();
    assert.equal(prefixOn(remote), 'CA');
    const before = git(remote, 'rev-list', '--count', 'refs/heads/hb/backlog');
    const res = run(project, ['init', '--prefix', 'APP'], { as });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.equal(prefixOn(remote), 'APP');
    assert.equal(git(remote, 'rev-list', '--count', 'refs/heads/hb/backlog'), String(Number(before) + 1));
    assert.match(fs.readFileSync(path.join(project, 'backlog/config.yml'), 'utf8'), /^task_prefix: APP$/m);
    assert.match(task(project, ['new', 'First task'], { as }), /created APP-1/);
    assert.equal(run(project, ['save', 'APP-1'], { as }).status, 0);
  });

  test('AC #2: with a task it keeps the prefix, exits 0 and names it on stderr', () => {
    const { project, remote } = withLedger();
    task(project, ['new', 'First task'], { as });
    const tip = ledgerTip(remote);
    const res = run(project, ['init', '--prefix', 'OTHER'], { as });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /^note: .*prefix stays CA/);
    assert.match(res.stdout, /^ledger [0-9a-f]{12}; checkout current/);
    assert.equal(ledgerTip(remote), tip);
    assert.equal(prefixOn(remote), 'CA');
  });

  test('AC #3: the same prefix or none prints no note and keeps the tip, and --dry-run writes nothing', () => {
    const { project, remote } = withLedger();
    const tip = ledgerTip(remote);
    for (const args of [['init'], ['init', '--prefix', 'CA']]) {
      const res = run(project, args);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stderr, '');
      assert.equal(ledgerTip(remote), tip);
    }
    const dry = run(project, ['init', '--prefix', 'APP', '--dry-run'], { as });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(ledgerTip(remote), tip);
    task(project, ['new', 'First task'], { as });
    const withTask = ledgerTip(remote);
    for (const args of [['init'], ['init', '--prefix', 'CA'], ['init', '--prefix', 'OTHER', '--dry-run']]) {
      const res = run(project, args, { as });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stderr, '');
      assert.equal(ledgerTip(remote), withTask);
    }
  });
});

describe('hb apply and the prefix', () => {
  test('AC #4: a first apply creates the derived prefix; a second apply keeps one chosen with init', async () => {
    const dir = path.join(TEST_TMP, 'shop');
    const remote = path.join(TEST_TMP, 'apply-remote.git');
    const g = (cwd, ...a) => git(cwd, ...a);
    fs.mkdirSync(dir);
    g(TEST_TMP, 'init', '--bare', '-q', remote);
    g(dir, 'init', '-q', '-b', 'main');
    g(dir, 'config', 'user.name', 'Test');
    g(dir, 'config', 'user.email', 'test@example.com');
    g(dir, 'remote', 'add', 'origin', remote);
    const component = (kind) => ({ kind, source: { type: 'local', path: path.resolve(import.meta.dirname, `../components/${kind}`) } });
    fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'shop-api', version: '1.0.0', agents: ['claude'], checks: { test: 'true' }, components: { policy: component('policy'), backlog: component('backlog') } }));
    g(dir, 'add', 'harness.json');
    g(dir, 'commit', '-qm', 'initial');
    process.env.HB_HOME = path.join(TEST_TMP, 'home');
    const options = { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'human:test' };
    await applyProject(dir, options);
    assert.equal(prefixOn(remote), 'SA');
    assert.equal(run(dir, ['init', '--prefix', 'APP'], { as: 'human:test' }).status, 0);
    await applyProject(dir, options);
    assert.equal(prefixOn(remote), 'APP');
  });
});
