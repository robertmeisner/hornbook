// DH-2403 (GitHub #306): hb apply in a linked worktree, whose ledger branch the main checkout's backlog/ already holds,
// skips the backlog init and still names the setup to save; a backlog init that fails for another reason after the
// activation is carried as an error with the active release, after the setup is computed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyNext, applyProject, setupLines, switchSetupLines } from '../src/apply.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { exists, readJson, writeJson } from '../src/util.mjs';
import { stateRel, statePath } from '../src/names.mjs';

const root = path.resolve(import.meta.dirname, '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });

const template = path.join(TEST_TMP, 'template');
fs.mkdirSync(template);
git(template, 'init', '-q', '-b', 'main');
git(template, 'config', 'user.name', 'Test');
git(template, 'config', 'user.email', 'test@example.com');
writeJson(path.join(template, 'hornbook.json'), {
  name: 'shop-api', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
  },
});
git(template, 'add', 'hornbook.json');
git(template, 'commit', '-qm', 'initial');

const fixture = (name) => {
  const dir = path.join(TEST_TMP, name);
  fs.cpSync(template, dir, { recursive: true });
  git(TEST_TMP, 'init', '--bare', '-q', `${dir}.git`);
  git(dir, 'remote', 'add', 'origin', `${dir}.git`);
  return dir;
};
const apply = (dir, more = {}) => applyProject(dir, { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'human:test', ...more });
const activeId = (dir) => readJson(statePath(dir, 'active.json')).release;

test('a linked worktree whose ledger the main checkout holds finishes the apply and names the setup to save', async () => {
  const main = fixture('main');
  await apply(main);
  assert.ok(exists(path.join(main, 'backlog/.git')));
  const wt = path.join(TEST_TMP, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'wt', wt, 'HEAD');

  const result = await apply(wt);
  const id = activeId(wt);
  const lines = setupLines(result.setup).join('\n');
  assert.ok(lines.includes(stateRel(wt, `releases/${id}`)), lines);
  assert.match(lines, /git add -f /);
  assert.match(result.backlog.skipped, /checked out/);
  assert.equal(fs.realpathSync(result.backlog.checkout), fs.realpathSync(path.join(main, 'backlog')));
  assert.equal(exists(path.join(wt, 'backlog')), false);
  assert.equal(result.roles, null);

  // The skipped init counts as an existing backlog: a second apply with nothing new changes nothing.
  assert.equal((await apply(wt)).noop, true);
  assert.match(applyNext(result).join('\n'), /on wt.*origin\/main/s);

  const file = path.join(wt, 'hornbook.json');
  const manifest = readJson(file);
  writeJson(file, { ...manifest, workflowRemote: 'hb-private' });
  const mismatch = await apply(wt);
  const upgraded = await upgrade(wt, { validate: () => ({ ok: true, results: [] }) });
  for (const lines of [applyNext(mismatch), switchSetupLines(wt), upgraded.readiness]) {
    const advice = lines.join('\n');
    assert.doesNotMatch(advice, /origin\/main|git push|bring only/);
    assert.match(advice, /primary checkout.*hb sync/);
  }
  assert.equal(mismatch.setup.target, null);
  assert.equal(mismatch.privatePush, undefined);
  writeJson(file, manifest);

  git(wt, 'checkout', '-q', '--detach');
  const detached = await apply(wt);
  git(wt, 'checkout', '-q', 'wt');
  git(wt, 'update-ref', 'refs/remotes/origin/hb/backlog', 'HEAD');
  const unreadable = await apply(wt);
  for (const row of [detached, unreadable]) {
    const advice = applyNext(row).join('\n');
    assert.match(advice, /save the setup.*verify the integration branch.*hb doctor/s);
    assert.doesNotMatch(advice, /git push|commit the setup and push/);
  }
});

test('a backlog init that fails after the activation still computes the setup and names the active release', async () => {
  const dir = fixture('failing');
  const result = await apply(dir, { initBacklog: () => { throw new Error('stand-in: ledger unreachable'); } });
  const id = activeId(dir);
  assert.match(result.backlog.error, /stand-in: ledger unreachable/);
  assert.ok(result.backlog.error.includes(id), result.backlog.error);
  assert.doesNotMatch(result.backlog.error, /\n/);
  assert.equal(result.setup.release, stateRel(dir, `releases/${id}`));
  assert.equal(result.roles, null);
});
