import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const script = fileURLToPath(new URL('../scripts/export-public-history.mjs', import.meta.url));
const root = fs.mkdtempSync(path.join(TEST_TMP, 'export-history-'));
test.after(() => removeFolder(root));

// Private-looking values are joined at run time so this file itself scans clean.
const NAME = 'qzjdoe';
const DOMAIN = 'mailbox-private' + '.org';
const ADDRESS = NAME + '@' + DOMAIN;
const HOME = '/' + 'home/' + NAME;
const HOST = 'vexillo' + 'quorn';
const COAUTHOR = 'helper' + '@' + 'assist-service.ai';
const PLACEHOLDER_HOME = '/' + 'home/' + 'runner';
const NOREPLY = '1234+owner@users.noreply.github.com';
const secrets = [NAME, DOMAIN, HOST];
const pairs = { address: [ADDRESS, NOREPLY], domain: [DOMAIN, 'example.invalid'], home: [HOME, '/' + 'home/user'], host: [HOST, 'buildhost'] };
const publicArgs = ['--public', COAUTHOR, '--public', PLACEHOLDER_HOME];

const git = (repo, ...args) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
const put = (repo, name, body) => {
  fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  fs.writeFileSync(path.join(repo, name), body);
};
// The suite's isolated environment names a test identity, so the fixture's private identity is set the same way.
const fixtureEnv = (n) => ({
  ...process.env, GIT_AUTHOR_NAME: 'Q Doe', GIT_AUTHOR_EMAIL: ADDRESS, GIT_COMMITTER_NAME: 'Q Doe', GIT_COMMITTER_EMAIL: ADDRESS,
  GIT_AUTHOR_DATE: `${1700000000 + n * 100} +0100`, GIT_COMMITTER_DATE: `${1700000050 + n * 100} -0200`,
});
const commit = (repo, n, message) => execFileSync('git', ['commit', '-q', '-m', message], { cwd: repo, env: fixtureEnv(n), windowsHide: true });

// The fixture: three commits on main, an annotated release tag, a `wip` tag and a second branch.
const source = path.join(root, 'source');
fs.mkdirSync(source);
git(source, 'init', '-q', '-b', 'main');
git(source, 'config', 'gc.auto', '0');
git(source, 'config', 'maintenance.auto', 'false');
put(source, 'notes.md', `owner ${ADDRESS}\nlogs in ${HOME}/project\nbuilt on ${HOST}\nmail at ${DOMAIN}\n`);
put(source, 'docs/costs.md', 'cost report fixture only\n');
put(source, 'image.bin', Buffer.from([0, 1, 2, 3]));
put(source, 'same-a.txt', `same ${HOST}\n`);
put(source, 'same-b.txt', `same ${HOST}\n`);
git(source, 'add', '-A');
commit(source, 1, `First on ${HOST}\n\nRan from ${HOME}/work.`);
put(source, 'notes.md', 'owner moved\n');
put(source, 'ci.md', `runs in ${PLACEHOLDER_HOME}/work\n`);
git(source, 'add', '-A');
commit(source, 2, `Second\n\nCo-Authored-By: Helper <${COAUTHOR}>`);
execFileSync('git', ['tag', '-a', '0.1.0', '-m', `Release by ${ADDRESS}`], { cwd: source, env: fixtureEnv(2), windowsHide: true });
git(source, 'rm', '-q', 'docs/costs.md');
commit(source, 3, `Third, see ${DOMAIN}`);
git(source, 'tag', 'wip');
git(source, 'checkout', '-q', '-b', 'side');
put(source, 'side.md', 'side work\n');
git(source, 'add', '-A');
commit(source, 4, 'Side work');
git(source, 'checkout', '-q', 'main');
const costsBlob = git(source, 'rev-parse', 'HEAD~2:docs/costs.md').trim();
const sourceCommits = git(source, 'rev-list', '--reverse', 'main').trim().split('\n');
const sourceState = () => git(source, 'for-each-ref', '--format=%(objectname) %(refname)') + git(source, 'count-objects', '-v');
const before = sourceState();

let sequence = 0;
const mapFile = (entries, dir = root) => {
  const file = path.join(dir, `map-${++sequence}.tsv`);
  fs.writeFileSync(file, entries.map((p) => p.join('\t')).join('\n') + '\n');
  return file;
};
const destination = () => path.join(root, `copy-${++sequence}`);
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
const noSecret = (r) => {
  for (const s of secrets) {
    assert.ok(!r.stdout.includes(s), 'no private text in the output');
    assert.ok(!r.stderr.includes(s), 'no private text in the errors');
  }
};

test('the copy holds main and its release tag under the no-reply address with the source messages and dates', () => {
  const dest = destination();
  const r = run('--map', mapFile(Object.values(pairs)), ...publicArgs, source, dest);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  noSecret(r);
  assert.match(r.stdout, /^copy: 3 commits, 1 release tags$/m);
  assert.match(r.stdout, /^private scan: 3 commits, 1 tags, \d+ file names, \d+ text file versions scanned, 1 binary skipped, 0 matches$/m);
  assert.deepEqual(git(dest, 'for-each-ref', '--format=%(refname)').trim().split('\n'), ['refs/heads/main', 'refs/tags/0.1.0']);
  const log = (repo) => git(repo, 'log', '--reverse', '--format=%ae|%ce|%ad|%cd|%B%x00', '--date=raw', 'main').split('\0\n').filter(Boolean);
  const copy = log(dest);
  assert.equal(copy.length, 3);
  const expected = log(source).map((entry) => entry.split(ADDRESS).join(NOREPLY).split(HOME).join(pairs.home[1])
    .split(HOST).join(pairs.host[1]).split(DOMAIN).join(pairs.domain[1]));
  assert.deepEqual(copy, expected);
  for (const entry of copy) assert.match(entry, new RegExp(`^${NOREPLY.replace(/[.+]/g, '\\$&')}\\|${NOREPLY.replace(/[.+]/g, '\\$&')}\\|`));
  assert.equal(git(dest, 'for-each-ref', '--format=%(taggeremail)|%(contents)', 'refs/tags/0.1.0'), `<${NOREPLY}>|Release by ${NOREPLY}\n\n`);
  assert.equal(git(dest, 'show', 'main:image.bin'), '\0\x01\x02\x03', 'a binary file version is copied unchanged');
  assert.equal(git(dest, 'show', 'main:same-b.txt'), 'same buildhost\n', 'a file version seen before is reused');
});

test('the cost report never reaches the copy', () => {
  const dest = destination();
  assert.equal(run('--map', mapFile(Object.values(pairs)), ...publicArgs, source, dest).status, 0);
  assert.doesNotMatch(git(dest, 'log', '--format=', '--name-only', '--all'), /docs\/costs\.md/);
  assert.doesNotMatch(git(dest, 'cat-file', '--batch-all-objects', '--batch-check'), new RegExp(costsBlob));
});

test('with every private text mapped the copy holds none, keeps the longer pair whole and the report shows no value', () => {
  const dest = destination();
  const r = run('--map', mapFile([pairs.domain, pairs.home, pairs.address, pairs.host]), ...publicArgs, source, dest);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, / 0 matches$/m);
  noSecret(r);
  const everything = git(dest, 'log', '--all', '-p', '--format=%an %ae %cn %ce%n%B', '--', '.') + git(dest, 'cat-file', '-p', 'refs/tags/0.1.0');
  for (const s of secrets) assert.ok(!everything.includes(s), 'no private text in the copy');
  assert.ok(everything.includes(NOREPLY), 'the address has its own replacement');
  assert.ok(!everything.includes(`${NAME}@example.invalid`), 'the shorter domain pair is not applied inside the address');
  assert.ok(git(dest, 'show', `main~2:notes.md`).includes(`${pairs.home[1]}/project`), 'an old file version is rewritten');
});

test('a private detail left out of the map is reported by place, not value', () => {
  const dest = destination();
  const r = run('--map', mapFile([pairs.address, pairs.domain, pairs.host]), ...publicArgs, source, dest);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  noSecret(r);
  assert.ok(!r.stdout.includes(HOME));
  const lines = r.stdout.split('\n').filter((l) => l.endsWith(': home-path'));
  assert.deepEqual(lines, [`${sourceCommits[0]} message:3: home-path`, `${sourceCommits[0]} notes.md:2: home-path`]);
  assert.match(r.stdout, / 2 matches$/m);
});

test('without --public the reviewed texts are counted as matches', () => {
  const r = run('--map', mapFile(Object.values(pairs)), source, destination());
  assert.equal(r.status, 1);
  assert.deepEqual(r.stdout.split('\n').filter((l) => / (email|home-path)$/.test(l)), [
    `${sourceCommits[1]} message:3: email`,
    `${sourceCommits[1]} ci.md:1: home-path`,
  ]);
});

test('a bad call exits 2 and writes nothing', () => {
  const good = mapFile(Object.values(pairs));
  const existing = destination();
  fs.mkdirSync(existing);
  put(existing, 'keep.txt', 'kept\n');
  let r = run('--map', good, source, existing);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /destination already exists/);
  assert.deepEqual(fs.readdirSync(existing), ['keep.txt']);
  assert.equal(fs.readFileSync(path.join(existing, 'keep.txt'), 'utf8'), 'kept\n');

  const inside = fs.mkdtempSync(path.join(root, 'inside-'));
  fs.cpSync(source, inside, { recursive: true });
  let dest = destination();
  r = run('--map', mapFile(Object.values(pairs), inside), inside, dest);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /map file is inside the source/);
  assert.ok(!fs.existsSync(dest));

  r = run('--map', good, source, path.join(source, 'copy'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /destination is inside the source/);
  assert.ok(!fs.existsSync(path.join(source, 'copy')));

  const malformed = path.join(root, 'malformed.tsv');
  fs.writeFileSync(malformed, `${ADDRESS}\t${NOREPLY}\n${HOME} no tab here\n`);
  dest = destination();
  r = run('--map', malformed, source, dest);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /map file line 2 is not/);
  noSecret(r);
  assert.ok(!r.stderr.includes(HOME) && !r.stderr.includes('no tab'));
  assert.ok(!fs.existsSync(dest));
});

// Runs last: node:test runs a file's top-level tests in order.
test('the source refs and object count are the same after every run', () => {
  assert.equal(sourceState(), before);
});
