// hb extract --into with a domain named by its published URL (DH-1659): the project extends git:file://<bare>@0.1, the
// maintainer's clone of that bare repository is the --into folder, and step 8 pushes the new tag to the clone's remote
// before step 9 takes it. Every remote is a local repository behind a file:// URL: no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const HB = path.join(REPO, 'bin', 'hb.mjs');
const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...IDENTITY }, windowsHide: true });
let env;
let base;

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const skill = (name) => `---\nname: ${name}\ndescription: x\n---\n${name}\n`;
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const fileUrl = (p) => `file://${p.split(path.sep).join('/').replace(/^(?!\/)/, '/')}`;

const sh = (dir, script) => {
  // Git Bash can collapse JSON backslashes in sh -c arguments. Feed the printed step verbatim.
  const r = spawnSync('sh', ['-e'], { input: script + '\n', cwd: dir, encoding: 'utf8', env, windowsHide: true });
  assert.equal(r.status, 0, `${script}\n${r.stderr}`);
  return r.stdout;
};

// A bare domain repository tagged v0.1.0 that extends the fixture base, published by URL; the maintainer's clone of it
// (its folder name has a space, so every printed path must be quoted) on main at the tag; and a project extending
// git:<url>@0.1 with its lock committed.
function fixture(tag) {
  const bare = path.join(TEST_TMP, `${tag}-domain.git`);
  const url = fileUrl(bare);
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', bare);
  const work = path.join(TEST_TMP, `${tag}-domain-work`);
  git(TEST_TMP, 'clone', '-q', url, work);
  write(path.join(work, 'hornbook.json'), json({
    name: 'acme',
    version: '0.1.0',
    extends: `git:${base}@1.2`,
    components: { 'domain-skill': { kind: 'skills', source: { type: 'local', path: 'domain-skills' } } },
    policy: { append: ['Domain line.'] },
  }));
  write(path.join(work, 'domain-skills/domain-skill/SKILL.md'), skill('domain-skill'));
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'domain');
  git(work, 'tag', 'v0.1.0');
  git(work, 'push', '-q', 'origin', 'HEAD:main', 'v0.1.0');
  const clone = path.join(TEST_TMP, `${tag} clone`);
  git(TEST_TMP, 'clone', '-q', '-b', 'main', url, clone);
  const dir = path.join(TEST_TMP, `${tag}-project`);
  write(path.join(dir, 'review/review-skill/SKILL.md'), skill('review-skill'));
  write(path.join(dir, 'hornbook.json'), json({
    name: 'fixture',
    version: '1.0.0',
    extends: `git:${url}@0.1`,
    components: { 'review-skill': { kind: 'skills', source: { type: 'local', path: 'review' } } },
  }));
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'project');
  sh(dir, 'hb build');
  git(dir, 'add', 'hornbook.lock.json');
  git(dir, 'commit', '-q', '-m', 'lock');
  return { dir, bare, url, clone };
}

const extract = (dir, ...args) => spawnSync(process.execPath, [HB, 'extract', ...args], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
const SELECTION = ['--component', 'review-skill'];

// The printed route as { <n>: [lines] }; a step's lines run from its `# <n>.` line to the next step.
function steps(text) {
  const out = {};
  let at = 0;
  for (const line of text.split('\n')) {
    const m = /^# (\d+)\./.exec(line);
    if (m) at = Number(m[1]);
    if (at) (out[at] ??= []).push(line);
  }
  return out;
}
const commands = (lines) => lines.filter((l) => !l.startsWith('#'));

before(() => {
  const shim = path.join(TEST_TMP, 'shim');
  write(path.join(shim, 'hb'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(HB)} "$@"\n`);
  fs.chmodSync(path.join(shim, 'hb'), 0o755);
  env = { ...process.env, ...IDENTITY, HB_HOME: path.join(TEST_TMP, 'home'), PATH: `${shim}${path.delimiter}${process.env.PATH}` };
  base = path.join(TEST_TMP, 'base.git');
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', base);
  const work = path.join(TEST_TMP, 'base-work');
  git(TEST_TMP, 'clone', '-q', base, work);
  write(path.join(work, 'hornbook.json'), json({
    name: 'base',
    version: '1.2.0',
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components', 'policy') } } },
  }));
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'tag', 'v1.2.0');
  git(work, 'push', '-q', 'origin', 'HEAD:main', 'v1.2.0');
});

test('route: a project extending a published URL gets the nine steps, step 8 pushes, and nothing is written', () => {
  const { dir, clone } = fixture('route');
  const status = () => [git(dir, 'status', '--porcelain', '--ignored'), git(clone, 'status', '--porcelain', '--ignored')];
  const before = status();
  const r = extract(dir, '--into', clone, ...SELECTION);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  const route = steps(r.stdout);
  assert.deepEqual(Object.keys(route).map(Number), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const display = path.resolve(clone).split(path.sep).join('/').replaceAll("'", "'\\''");
  assert.equal(route[8].at(-1), `git -C '${display}' push --atomic origin main v0.1.1`);
  assert.match(route[8][0], /publish/);
  assert.match(route[8][0], /never a deleted tag/);
  assert.deepEqual(status(), before);
});

test('publish: running the route pushes v0.1.1 to the published domain and the project takes it unchanged', () => {
  const { dir, bare, url, clone } = fixture('publish');
  const r = extract(dir, '--into', clone, ...SELECTION);
  assert.equal(r.status, 0, r.stderr);
  const route = steps(r.stdout);
  sh(dir, route[2].join('\n'));
  const first = JSON.parse(sh(dir, route[3].join('\n')));
  sh(dir, route[4].join('\n'));
  const second = JSON.parse(sh(dir, route[5].join('\n')));
  assert.equal(second.release, first.release);
  assert.equal(second.unchanged, true);
  sh(dir, commands(route[7]).find((l) => l.startsWith('git rm ')));
  sh(dir, route[8].join('\n'));
  assert.equal(git(bare, 'rev-parse', 'v0.1.1^{commit}').trim(), git(clone, 'rev-parse', 'HEAD').trim());
  assert.equal(git(bare, 'rev-parse', 'main').trim(), git(clone, 'rev-parse', 'HEAD').trim());
  const step9 = commands(route[9]);
  const upToDiff = step9.slice(0, step9.findIndex((l) => l.startsWith('hb diff ')) + 1);
  sh(dir, upToDiff.slice(0, 2).join('\n'));
  assert.equal(readJson(path.join(dir, 'hornbook.json')).extends, `git:${url}@0.1`);
  const pin = readJson(path.join(dir, 'hornbook.lock.json')).bases[`git:${url}@0.1`];
  assert.equal(pin.tag, 'v0.1.1');
  assert.equal(pin.commit, git(bare, 'rev-parse', 'v0.1.1^{commit}').trim());
  assert.match(sh(dir, upToDiff[2]), /^Components:\n\(unchanged\)\nPolicy: unchanged\n/m);
});

test('refusals: a clone of another repository or with a detached HEAD exits 1 with one stderr line', () => {
  const { dir, url, clone } = fixture('refused');
  const other = fileUrl(path.join(TEST_TMP, 'other.git'));
  const one = (cause, pattern) => {
    const r = extract(dir, '--into', clone, ...SELECTION);
    assert.equal(r.status, 1, `${cause}: ${r.stderr}`);
    assert.equal(r.stdout, '', cause);
    const lines = r.stderr.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `${cause}: ${r.stderr}`);
    assert.match(lines[0], pattern, cause);
    return lines[0];
  };
  git(clone, 'remote', 'set-url', 'origin', other);
  const line = one('the remote is another URL', /no remote/);
  assert.ok(line.includes(url), line);
  assert.ok(line.includes(other), line);
  git(clone, 'remote', 'set-url', 'origin', `${url}/`);
  git(clone, 'checkout', '-q', '--detach', 'HEAD');
  one('the HEAD is detached', /detached/);
});
