// The shared fixture cache (test/backlog-helpers.mjs) removes expired templates when it builds one, so it stays small.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixturesRoot, git, makeProject, setup, sharedSnapshot, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const cache = fixturesRoot();
const tag = `cache-test-${process.pid}`;

// A published template as a build leaves it: its root, its map with the build time, and a mark per process using it.
function template(name, built, users = []) {
  const dir = path.join(cache, `${tag}-${name}`);
  fs.mkdirSync(path.join(dir, 'root'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify({ built, map: {} }));
  if (users.length) fs.mkdirSync(path.join(dir, 'users'));
  for (const pid of users) fs.writeFileSync(path.join(dir, 'users', String(pid)), '');
  return dir;
}

test('building a template removes expired ones no running test uses, and keeps the new one and one in use', (t) => {
  // A day old: past the two-hour template age and its margin, short of the two-day prune by folder time.
  const built = Date.now() - 86400000;
  const exited = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  const unused = template('unused', built);
  const abandoned = template('abandoned', built, [exited]);
  const used = template('used', built, [process.pid]);
  const created = () => fs.readdirSync(cache).filter((e) => e.endsWith(`-${tag}-new`)).map((e) => path.join(cache, e));
  t.after(() => { for (const dir of [unused, abandoned, used, ...created()]) fs.rmSync(dir, { recursive: true, force: true }); });
  const source = path.join(TEST_TMP, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'f.txt'), 'state');

  const copy = sharedSnapshot(`${tag} new`, () => ({ root: source }));

  assert.equal(fs.readFileSync(path.join(copy.root, 'f.txt'), 'utf8'), 'state');
  const fresh = created();
  assert.equal(fresh.length, 1);
  assert.ok(fs.existsSync(path.join(fresh[0], 'map.json')), 'the new template is published');
  assert.ok(fs.existsSync(used), 'a template a live process marked stays');
  assert.equal(fs.existsSync(unused), false, 'an expired template with no user is removed');
  assert.equal(fs.existsSync(abandoned), false, 'an expired template whose only user exited is removed');
});

function state({ project, remote }, backlog) {
  return {
    local: git(project, 'show-ref'),
    remote: git(remote, 'show-ref'),
    tasks: backlog ? task(project, ['list', '--json', '--no-fetch']).tasks.map(({ id, title, stage }) => [id, title, stage]) : [],
  };
}

for (const [name, build, backlog] of [['setup', () => setup(2), true], ['makeProject', makeProject, false]]) {
  test(`${name} repeats the same project without starting git`, () => {
    const first = build();
    const trace = path.join(TEST_TMP, name + '.trace');
    const saved = process.env.GIT_TRACE;
    process.env.GIT_TRACE = trace;
    let second;
    try { second = build(); } finally {
      if (saved === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = saved;
    }
    assert.equal(fs.existsSync(trace), false, 'copy started git');
    assert.notEqual(first.root, second.root);
    assert.deepEqual(state(second, backlog), state(first, backlog));
  });
}

test('each setup copy owns its worktrees, commits, backlog and remote', () => {
  const a = setup(2);
  const b = setup(2);
  for (const { project, remote, root } of [a, b]) {
    assert.equal(path.resolve(git(project, 'remote', 'get-url', 'origin')), path.join(root, 'remote.git'));
    assert.equal(remote, path.join(root, 'remote.git'));
    const worktrees = git(project, 'worktree', 'list', '--porcelain').split('\n')
      .filter((line) => line.startsWith('worktree ')).map((line) => path.resolve(line.slice(9)));
    const backlog = path.join(project, 'backlog');
    assert.deepEqual(worktrees, [project, backlog]);
    const pointer = path.join(backlog, '.git');
    const admin = path.join(project, '.git/worktrees/backlog');
    assert.equal(fs.readFileSync(pointer, 'utf8').trim(), 'gitdir: ' + admin.replaceAll('\\', '/'));
    assert.equal(path.resolve(fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trim()), pointer);
  }
  const before = state(b, true);
  fs.appendFileSync(path.join(a.project, 'app.txt'), 'change\n');
  git(a.project, 'commit', '-qam', 'change');
  git(a.project, 'push', '-q', 'origin', 'main');
  task(a.project, ['new', 'Third'], { as: 'claude:coord' });
  assert.equal(state(a, true).tasks.length, 3);
  assert.notEqual(git(a.remote, 'rev-parse', 'main'), git(b.remote, 'rev-parse', 'main'));
  assert.deepEqual(state(b, true), before);
});
