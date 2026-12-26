// scripts/export-public-history.mjs --continue: the published history goes on with one public commit per new private one (DH-2919).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { objectReader } from '../scripts/export-public-history.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const script = fileURLToPath(new URL('../scripts/export-public-history.mjs', import.meta.url));
const root = fs.mkdtempSync(path.join(TEST_TMP, 'continue-history-'));
test.after(() => removeFolder(root));

// Private-looking values are joined at run time so this file itself scans clean.
const NAME = 'qzjdoe';
const ADDRESS = NAME + '@' + 'mailbox-private' + '.org';
const NOREPLY = '1234+owner@users.noreply.github.com';
const HOST = 'vexillo' + 'quorn';

const git = (repo, ...args) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
const put = (repo, files) => {
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(repo, name);
    if (body === null) { fs.rmSync(file); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
};
let clock = 0;
const commit = (repo, message, files, how = ['commit', '-q', '-m', message], email = ADDRESS) => {
  put(repo, files);
  git(repo, 'add', '-A');
  clock++;
  execFileSync('git', how, { cwd: repo, windowsHide: true, env: {
    ...process.env, GIT_AUTHOR_NAME: 'Q Doe', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'Q Doe', GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: `${1700000000 + clock * 100} +0100`, GIT_COMMITTER_DATE: `${1700000050 + clock * 100} -0200` } });
  return git(repo, 'rev-parse', 'HEAD').trim();
};
const init = (name) => {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  return repo;
};
let sequence = 0;
const fresh = (name) => path.join(root, `${name}-${++sequence}`);
const list = (rows, dir = root) => {
  const file = path.join(dir, `list-${++sequence}.tsv`);
  fs.writeFileSync(file, rows.map((row) => [row].flat().join('\t') + '\n').join(''));
  return file;
};
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });

// The private repository: two published commits, then an edit, a side branch, its merge and one more edit.
const app = (over = {}) => Object.values({ head: 'head', host: `runs on ${HOST}`, next: 'next to it', gap1: 'a', gap2: 'b', gap3: 'c', tools: 'kit-public and acme-tool and kit',
  beside: 'beside the tools', gap4: 'd', gap5: 'e', gap6: 'f', tail: 'tail', ...over }).join('\n') + '\n';
const source = init('private');
const p1 = commit(source, 'First', { 'app.txt': app(), 'README.md': 'private readme\n', 'internal/plan.md': 'plan one\n', 'internal/deep/more.md': 'more\n',
  'docs/costs.md': 'cost report\n', 'image.bin': Buffer.from([0, 1, 2, 3]), 'gone.md': 'gone soon\n' });
const p2 = commit(source, `Second by ${ADDRESS}`, { 'other.md': 'other\n' });
git(source, 'checkout', '-q', '-b', 'side');
const s1 = commit(source, 'Side work', { 'side.md': `side on ${HOST}\n` });
git(source, 'checkout', '-q', 'main');
const p3 = commit(source, 'Third names a private plan', { 'app.txt': app({ next: 'next to it, edited' }), 'internal/plan.md': 'plan two\n', 'README.md': 'private readme, edited\n', 'docs/costs.md': 'cost report two\n' });
const m1 = commit(source, '', {}, ['merge', '-q', '--no-ff', '-m', 'Merge the side work', 'side']);
const p4 = commit(source, `Fourth\n\nSeen on ${HOST}.`, { 'app.txt': app({ next: 'next to it, edited', tools: 'kit-public and acme-tool and kit, edited', beside: 'beside the tools, edited' }), 'internal/new.md': 'a new plan\n', 'gone.md': null });
git(source, 'tag', '0.1.0');
const news = [s1, p3, m1, p4];

// The public repository: both published commits as the whole-history mode writes them, and one edit made only in public.
const MAP = [[ADDRESS, NOREPLY], [HOST, 'buildhost']];
git(source, 'branch', 'keep', 'main');
git(source, 'update-ref', 'refs/heads/main', p2);
const clone = path.join(root, 'public');
const whole = path.join(root, 'whole.git');
const first = run('--map', list(MAP), source, whole);
assert.equal(first.status, 0, first.stdout + first.stderr);
git(source, 'update-ref', 'refs/heads/main', 'keep');
git(source, 'branch', '-q', '-D', 'keep');
git(root, 'clone', '-q', whole, clone);
const [q1] = git(clone, 'rev-list', '--reverse', 'main').trim().split('\n');
const publicApp = fs.readFileSync(path.join(clone, 'app.txt'), 'utf8');
const q2 = commit(clone, 'An edit made only in public', { 'app.txt': publicApp.replace('tail', 'tail, edited in public') }, undefined, NOREPLY);
const COMMITS = [[p1, q1], [p2, q2]];
const sourceState = () => git(source, 'for-each-ref') + git(source, 'count-objects', '-v') + git(source, 'status', '--porcelain');
const before = sourceState();

// One continuation: its result, the copy, the old and the new commit map.
const go = ({ published = q2, commits = list(COMMITS), out = fresh('commits'), map = list(MAP), from = source, publicClone = clone, extra = [] } = {}) => {
  const copy = fresh('copy');
  const oldMap = fs.readFileSync(commits, 'utf8');
  const r = run('--continue', published, '--commits', commits, '--commits-out', out, '--map', map, ...extra, from, publicClone, copy);
  assert.equal(fs.readFileSync(commits, 'utf8'), oldMap, 'the old commit map is not changed');
  return { r, copy, out };
};
const good = (options) => {
  const done = go(options);
  assert.equal(done.r.status, 0, done.r.stdout + done.r.stderr);
  done.map = new Map(fs.readFileSync(done.out, 'utf8').trim().split('\n').map((l) => l.split('\t')));
  done.show = (id, file) => git(done.copy, 'show', `${done.map.get(id)}:${file}`);
  done.files = (id) => git(done.copy, 'ls-tree', '-r', '--name-only', done.map.get(id)).trim().split('\n');
  return done;
};
const stopped = ({ r, copy, out }, reason) => {
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, reason);
  assert.ok(!fs.existsSync(copy), 'no finished copy');
  assert.ok(!fs.existsSync(out), 'no new commit map');
  for (const word of [NAME, HOST]) assert.ok(!(r.stdout + r.stderr).includes(word), 'no private text in the output');
};

test('the published history goes on: one public commit for each new private one, the same ids every time', () => {
  const { copy, out, map } = good();
  assert.deepEqual([...map.keys()].sort(), [p1, p2, ...news].sort(), 'one new line for each new commit');
  assert.ok(fs.readFileSync(out, 'utf8').startsWith(COMMITS.map((c) => c.join('\t') + '\n').join('')), 'the old lines come first');
  git(copy, 'merge-base', '--is-ancestor', q2, 'main');
  assert.equal(git(copy, 'rev-parse', 'main').trim(), map.get(p4));
  assert.equal(git(copy, 'rev-list', '--count', `${q2}..main`).trim(), String(news.length));
  for (const id of news) {
    const parents = (repo, commitId) => git(repo, 'show', '-s', '--format=%P', commitId).trim().split(' ');
    assert.deepEqual(parents(copy, map.get(id)), parents(source, id).map((p) => map.get(p)));
    const facts = (repo, commitId) => git(repo, 'show', '-s', '--date=raw', '--format=%an <%ae> %ad|%cn <%ce> %cd|%B', commitId);
    assert.equal(facts(copy, map.get(id)), facts(source, id).replaceAll(ADDRESS, NOREPLY).replaceAll(HOST, 'buildhost'));
  }
  const again = good();
  assert.equal(git(again.copy, 'rev-parse', 'main'), git(copy, 'rev-parse', 'main'));
  assert.equal(fs.readFileSync(again.out, 'utf8'), fs.readFileSync(out, 'utf8'));
});

test('the copy holds only main, with the public edit kept, private texts replaced and the cost report left out', () => {
  const { copy, show, files } = good();
  assert.equal(git(copy, 'for-each-ref', '--format=%(refname)').trim(), 'refs/heads/main');
  assert.equal(fs.existsSync(path.join(copy, 'FETCH_HEAD')), false, 'no path of this computer is kept');
  assert.equal(show(p4, 'app.txt'), app({ host: 'runs on buildhost', next: 'next to it, edited', tools: 'kit-public and acme-tool and kit, edited', beside: 'beside the tools, edited', tail: 'tail, edited in public' }));
  assert.equal(show(m1, 'side.md'), 'side on buildhost\n');
  assert.deepEqual(files(p4), ['README.md', 'app.txt', 'image.bin', 'internal/deep/more.md', 'internal/new.md', 'internal/plan.md', 'other.md', 'side.md']);
  // No commit of the private repository is in the copy, and of its file versions only those that are public as they are.
  const inCopy = new Set(git(copy, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').trim().split('\n'));
  for (const id of [p1, p2, ...news]) assert.ok(!inCopy.has(id), 'a private commit in the copy');
  for (const place of [`${p3}:app.txt`, `${p4}:app.txt`, `${s1}:side.md`, `${p1}:docs/costs.md`, `${p3}:docs/costs.md`]) assert.ok(!inCopy.has(git(source, 'rev-parse', place).trim()), `${place} is in the copy`);
});

test('what is new on a list is gone from the first new commit on, also in and beside an edited line', () => {
  const dir = fresh('lists');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'public readme\n');
  fs.writeFileSync(path.join(dir, 'message.txt'), 'Third, told for everybody\n');
  const lists = { map: list([...MAP, ['kit', 'kit-public'], ['acme-tool', 'tool']], dir), extra: [
    '--leave-out', list(['internal/', 'gone.md'], dir), '--public-files', list([['README.md', 'readme.txt']], dir), '--messages', list([[p3, 'message.txt']], dir)] };
  const { copy, map, show, files } = good(lists);
  for (const id of news) {
    assert.deepEqual(files(id), ['README.md', 'app.txt', 'image.bin', 'other.md', ...([m1, p4, s1].includes(id) ? ['side.md'] : [])]);
    assert.equal(show(id, 'README.md'), 'public readme\n');
    // `kit-public` stays as it is, `kit` becomes it, and `acme-tool` is longer than the replacement `tool` in it.
    assert.match(show(id, 'app.txt'), /^kit-public and tool and kit-public(, edited)?$/m);
  }
  assert.equal(show(p4, 'app.txt'), app({ host: 'runs on buildhost', next: 'next to it, edited', tools: 'kit-public and tool and kit-public, edited', beside: 'beside the tools, edited', tail: 'tail, edited in public' }));
  assert.equal(git(copy, 'show', '-s', '--format=%B', map.get(p3)).trim(), 'Third, told for everybody');
  // A line that goes away was public before; whatever else a new commit shows is clean.
  const patches = git(copy, 'log', '-p', '-m', '--format=%B', `${q2}..main`).replace(/^-.*$/gm, '');
  for (const word of ['acme', 'a new plan', 'private plan', HOST]) assert.ok(!patches.includes(word), `${word} is in the new commits`);
  const inCopy = new Set(git(copy, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').trim().split('\n'));
  for (const place of [`${p3}:internal/plan.md`, `${p4}:internal/new.md`, `${p3}:README.md`]) assert.ok(!inCopy.has(git(source, 'rev-parse', place).trim()), `${place} is in the copy`);

  // Two versions one after the other give the same commits as both at once.
  const half = fresh('half');
  git(root, 'clone', '-q', '--bare', source, half);
  git(half, 'update-ref', 'refs/heads/main', m1);
  const one = good({ ...lists, from: half });
  const two = good({ ...lists, published: one.map.get(m1), commits: one.out, publicClone: one.copy });
  assert.equal(git(two.copy, 'rev-parse', 'main'), git(copy, 'rev-parse', 'main'));
});

test('a folder left out stays out whole when a private text reaches over its slash', () => {
  const from = init('folder');
  const map = list([...MAP, ['clients/acme', 'customer']]);
  const old = commit(from, 'First', { 'clients/acme/old.md': 'old plan\n', 'app.txt': 'one\n' });
  const publicClone = fresh('folder-public');
  assert.equal(run('--map', map, from, publicClone).status, 0);
  const published = git(publicClone, 'rev-parse', 'main').trim();
  assert.equal(git(publicClone, 'show', 'main:customer/old.md'), 'old plan\n', 'public before the folder was listed');
  const added = commit(from, 'Second', { 'clients/acme/new.md': 'new plan\n', 'clients/other.md': 'other plan\n' });
  const edited = commit(from, 'Third', { 'clients/acme/old.md': 'old plan, edited\n', 'app.txt': 'two\n' });
  const { files } = good({ from, publicClone, published, map, commits: list([[old, published]]), extra: ['--leave-out', list(['clients/'])] });
  for (const id of [added, edited]) assert.deepEqual(files(id), ['app.txt']);
});

test('with nothing new to publish it says so and writes nothing', () => {
  const done = good();
  const { r, copy, out } = go({ published: done.map.get(p4), commits: done.out, publicClone: done.copy });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing new/);
  assert.ok(!fs.existsSync(copy) && !fs.existsSync(out));
});

test('a conflict stops with the commit and the path, and a public version of the file is the way out', () => {
  const other = fresh('other-public');
  git(root, 'clone', '-q', clone, other);
  const q3 = commit(other, 'An edit in the way', { 'app.txt': publicApp.replace('next to it', 'next to it, in other words') }, undefined, NOREPLY);
  const options = { published: q3, commits: list([[p1, q1], [p2, q3]]), publicClone: other };
  const conflict = go(options);
  stopped(conflict, new RegExp(`${p3}.*conflict`));
  assert.match(conflict.r.stderr, /app\.txt/);
  const version = path.join(root, 'app-public.txt');
  fs.writeFileSync(version, 'decided by hand\n');
  assert.equal(good({ ...options, extra: ['--public-files', list([['app.txt', 'app-public.txt']])] }).show(p4, 'app.txt'), 'decided by hand\n');
});

// A private repository whose state file changes in both new commits. The published version was shortened by hand, from an older release.
const STATE = '.hornbook/active.json';
const stateFile = (over = {}) => JSON.stringify({ release: '1', content: 'one', activatedBy: `someone on ${HOST}`, previous: { release: '0' }, history: [{ release: '0' }], caps: { build: 3 }, ...over }, null, 2) + '\n';
const stateHistory = () => {
  const from = init(`state-${++sequence}`);
  const old = commit(from, 'First', { [STATE]: stateFile(), 'app.txt': 'one\n' });
  const publicClone = fresh('state-public');
  const copy = fresh('state-whole');
  assert.equal(run('--map', list(MAP), from, copy).status, 0);
  git(root, 'clone', '-q', copy, publicClone);
  const published = commit(publicClone, 'Shorten the state file', { [STATE]: '{ "release": "0", "previous": null, "history": [] }\n' }, undefined, NOREPLY);
  const states = [
    { release: '2', content: 'two', previous: { release: '1' }, history: [{ release: '1' }, { release: '0' }] },
    // Only the two private fields change here.
    { release: '2', content: 'two', previous: { release: '1', at: 'noon' }, history: [{ release: '1', at: 'noon' }, { release: '0' }] }].map(stateFile);
  const added = states.map((text, i) => commit(from, `Activate ${i}`, { [STATE]: text }));
  return { from, states, added, options: { from, publicClone, published, commits: list([[old, published]]) } };
};

test('the state file goes on from the private commit, without when this computer activated what', () => {
  const { from, states, added, options } = stateHistory();
  const { show } = good(options);
  added.forEach((id, i) => assert.deepEqual(JSON.parse(show(id, STATE)), { ...JSON.parse(states[i].replaceAll(HOST, 'buildhost')), previous: null, history: [] }));

  // The parser's own message would quote the file.
  const broken = commit(from, 'Break it', { [STATE]: `${HOST} is no JSON\n` });
  stopped(go(options), new RegExp(`${broken}.*active\\.json.*--public-files`));
});

test('a public version of the state file that a list names is used unchanged', () => {
  const { added, options } = stateHistory();
  const text = '{"release":"by hand","history":["kept"]}';
  fs.writeFileSync(path.join(root, 'state-public.json'), text);
  const { show } = good({ ...options, extra: ['--public-files', list([[STATE, 'state-public.json']])] });
  for (const id of added) assert.equal(show(id, STATE), text);
});

test('it stops when the published commit or an older private commit has no place in the commit map', () => {
  stopped(go({ commits: list([[p1, q1]]) }), /published commit is not in the commit map/);
  stopped(go({ commits: list([[p2, q2]]) }), new RegExp(`${p1}.*no place in the commit map`));
});

test('it stops for a list or a commit map inside the private repository, read or to be written', () => {
  const stray = path.join(source, 'private-lists');
  fs.mkdirSync(stray);
  const reason = /inside the private repository/;
  try {
    stopped(go({ commits: list(COMMITS, stray) }), reason);
    stopped(go({ map: list(MAP, stray) }), reason);
    stopped(go({ out: path.join(stray, 'new.tsv') }), reason);
    for (const option of ['--leave-out', '--public-files', '--messages']) stopped(go({ extra: [option, list([], stray)] }), reason);
  } finally { removeFolder(stray); }
});

test('it stops for a list it cannot use and names the line, never the text', () => {
  stopped(go({ extra: ['--leave-out', path.join(root, 'missing.tsv')] }), /cannot read the --leave-out file/);
  stopped(go({ map: list([...MAP, [`${HOST} without a tab`]]) }), /line 3/);
  stopped(go({ extra: ['--public-files', list([['README.md', `${HOST}.txt`]])] }), /--public-files file line 1/);
  stopped(go({ extra: ['--messages', list([['0'.repeat(40), 'message.txt']])] }), /--messages file line 1/);
  const taken = list([]);
  const { r } = go({ out: taken });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--commits-out.*already exists/);
  assert.equal(fs.readFileSync(taken, 'utf8'), '');
});

// Windows refuses to remove the working folder of a running process. This makes every system do so for the reader's process.
const guard = path.join(root, 'folder-in-use.mjs');
fs.writeFileSync(guard, `import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const original = childProcess.spawn;
const { rmSync } = fs;
const started = [];
childProcess.spawn = function (command, args, options) {
  const child = original.call(this, command, args, options);
  started.push({ child, cwd: options.cwd });
  return child;
};
fs.rmSync = (dir, options) => {
  const used = started.filter(({ cwd }) => cwd === dir);
  if (used.length) console.log('reader folder removed');
  if (used.some(({ child }) => child.exitCode === null && child.signalCode === null)) throw Object.assign(new Error('folder in use'), { code: 'EPERM' });
  return rmSync(dir, options);
};
syncBuiltinESMExports();
`);

test('the temporary folder is removed only after the reader of file versions has ended, after a success and a refusal', () => {
  const guarded = (...options) => spawnSync(process.execPath, ['--import', pathToFileURL(guard).href, script, '--continue', q2, '--commits', list(COMMITS), '--commits-out', fresh('commits'),
    '--map', list(MAP), ...options, source, clone, fresh('copy')], { encoding: 'utf8', windowsHide: true });
  const success = guarded();
  assert.equal(success.status, 0, success.stdout + success.stderr);
  assert.match(success.stdout, /reader folder removed/);
  const refusal = guarded('--map', list([...MAP, ['app.txt', 'same'], ['image.bin', 'same']]));
  assert.equal(refusal.status, 2, refusal.stdout + refusal.stderr);
  assert.match(refusal.stderr, /two files would get the public name same/);
  assert.match(refusal.stdout, /reader folder removed/);
});

test('closing the reader waits for its process, also with an answer left unread, when it was gone already or never started', { timeout: 60_000 }, async () => {
  const repo = init('reader');
  const ended = ({ child }) => child.exitCode !== null || child.signalCode !== null;
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'text', encoding: 'utf8', windowsHide: true }).trim();
  const used = objectReader(repo);
  assert.equal((await used.read(blob)).toString(), 'text');
  await used.close();
  assert.ok(ended(used), 'the process has ended');
  await used.close();

  // Not a file version, and more than a pipe holds, so Git still writes when the reader closes.
  const tree = execFileSync('git', ['mktree'], { cwd: repo, input: Array.from({ length: 20_000 }, (_, i) => `100644 blob ${blob}\tfile-${i}\n`).join(''), encoding: 'utf8', windowsHide: true }).trim();
  const unread = objectReader(repo);
  await assert.rejects(unread.read(tree), /cannot read a file version/);
  await unread.close();
  assert.ok(ended(unread), 'the process has ended with an answer left unread');

  const missing = objectReader(path.join(root, 'no-such-folder'));
  await missing.close();
  assert.ok(ended(missing), 'a process that never started counts as ended');
});

// Runs last: node:test runs a file's top-level tests in order.
test('the private repository is the same after every run', () => {
  assert.equal(sourceState(), before);
});
