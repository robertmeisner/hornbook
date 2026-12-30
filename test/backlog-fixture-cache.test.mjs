// The shared fixture cache (test/backlog-helpers.mjs) removes expired templates when it builds one, so it stays small.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { goneBranches, lastFetch } from '../components/backlog/lib/cache.mjs';
import { fixturesRoot, git, makeProject, setup, sharedSnapshot, snapshot, task } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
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
  t.after(() => { for (const dir of [unused, abandoned, used, ...created()]) removeFolder(dir); });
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

// A folder to build a template from; its text tells whose build a copy came from.
function source(text) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'source-'));
  fs.mkdirSync(path.join(root, 'sub'));
  for (const file of ['f.txt', 'sub/g.txt']) fs.writeFileSync(path.join(root, file), text);
  return root;
}
const contents = (root) => ['f.txt', 'sub/g.txt'].map((f) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : null));
const both = (text) => [text, text];
const publishedAs = (name) => fs.readdirSync(cache).filter((e) => e.endsWith(`-${tag}-${name}`)).map((e) => path.join(cache, e));

// Another process asks for the shared state, prints what its copy holds and exits.
function copyInAnotherProcess(name, root) {
  const code = `import fs from 'node:fs';
    import path from 'node:path';
    import { sharedSnapshot } from ${JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, 'backlog-helpers.mjs')).href)};
    const copy = sharedSnapshot(${JSON.stringify(name)}, () => ({ root: ${JSON.stringify(root)} }));
    console.log(JSON.stringify(${JSON.stringify(['f.txt', 'sub/g.txt'])}.map((f) => fs.readFileSync(path.join(copy.root, f), 'utf8'))));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  return JSON.parse(res.stdout);
}

// Sets a template's build time back past the two-hour age, short of the extra hour after which any builder prunes it.
function expire(dir) {
  const file = path.join(dir, 'map.json');
  const built = Date.now() - 2.5 * 3600000;
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), built }));
  return built;
}
const builtAt = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'map.json'), 'utf8')).built;

// Building marks a template in use at one place and copying at another, so each kind of user has its own case.
for (const [use, name, builder] of [['built', 'busy', 'this process'], ['only copies', 'copied', 'another process']]) {
  test(`an expired template a live process ${use} stays whole when another process asks for it, and that one gets its own`, (t) => {
    t.after(() => { for (const dir of publishedAs(name)) removeFolder(dir); });
    const shared = `${tag} ${name}`;
    if (builder === 'another process') copyInAnotherProcess(shared, source(builder));
    const mine = source('this process');
    const copy = () => contents(sharedSnapshot(shared, () => ({ root: mine })).root);
    assert.deepEqual(copy(), both(builder));
    const [dir] = publishedAs(name);
    const built = expire(dir);

    const other = copyInAnotherProcess(shared, source('last process'));

    assert.deepEqual(copy(), both(builder), 'the next copy is the project this process started from');
    assert.deepEqual(other, both('last process'), 'the other process gets a complete, fresh project');
    assert.equal(builtAt(dir), built, 'the template in use is not replaced');
  });
}

test('an expired template whose only user has ended is rebuilt in place', (t) => {
  t.after(() => { for (const dir of publishedAs('ended')) removeFolder(dir); });
  assert.deepEqual(copyInAnotherProcess(`${tag} ended`, source('ended process')), both('ended process'));
  const [dir] = publishedAs('ended');
  // A process that was killed leaves its mark behind.
  fs.mkdirSync(path.join(dir, 'users'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'users', String(spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid)), '');
  const built = expire(dir);

  const copy = sharedSnapshot(`${tag} ended`, () => ({ root: source('this process') }));

  assert.deepEqual(contents(copy.root), both('this process'));
  assert.deepEqual(contents(path.join(dir, 'root')), both('this process'), 'the new build is shared from the same folder');
  assert.ok(builtAt(dir) > built, 'the template carries its new build time');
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

test('a copy of a project kept for an hour counts as fetched just now, and the kept one is not changed', () => {
  const kept = setup(1);
  const hourAgo = Date.now() - 3600000;
  const files = { 'last-fetch': `${hourAgo}\n`, 'workflow/route/last-fetch': `${hourAgo}\n`, 'gone-branches.json': `${JSON.stringify({ 'hb/task/DH-1': hourAgo })}\n` };
  const hb = path.join(kept.project, '.git/hb');
  fs.mkdirSync(path.join(hb, 'workflow/route'), { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(hb, file), text);
  const start = Date.now();

  const common = path.join(snapshot('kept for an hour', () => kept).project, '.git');

  assert.ok(lastFetch(common, null) >= start, 'the ledger was fetched just now');
  assert.ok(lastFetch(common, 'route') >= start, 'the ledger of the private route was fetched just now');
  assert.ok(goneBranches(common).get('hb/task/DH-1') >= start, 'the missing branch was noted just now');
  for (const [file, text] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(hb, file), 'utf8'), text, `${file} of the kept project`);
  assert.equal(fs.existsSync(path.join(makeProject().project, '.git/hb')), false, 'a copy without the times gets none');
});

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
