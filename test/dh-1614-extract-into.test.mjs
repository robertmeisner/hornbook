// hb extract --into (DH-1614): the read-only route that moves selected parts of a project's own harness into the domain
// harness folder it already extends, run here step by step on a scratch project that extends a fixture domain repository
// tagged v0.1.0, which itself extends a fixture bare base. Every remote is a local repository: no network.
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

// The fixture base: a policy and one skills component, tagged as a release on main of a bare repository.
function publish(bare, version, line) {
  const work = path.join(TEST_TMP, `base-work-${version}`);
  git(TEST_TMP, 'clone', '-q', bare, work);
  write(path.join(work, 'hornbook.json'), json({
    name: 'base',
    version,
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components', 'policy') } },
      base: { kind: 'skills', source: { type: 'local', path: 'skills' } },
    },
    policy: { append: [line] },
  }));
  write(path.join(work, 'skills/base-skill/SKILL.md'), skill('base-skill'));
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', version);
  git(work, 'tag', `v${version}`);
  git(work, 'push', '-q', 'origin', 'HEAD:main', `v${version}`);
}

const sh = (dir, script) => {
  const r = spawnSync('sh', ['-e', '-c', script], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
  assert.equal(r.status, 0, `${script}\n${r.stderr}`);
  return r.stdout;
};

const ownManifest = (domain, components = {}) => ({
  name: 'fixture',
  version: '1.0.0',
  extends: `git:${domain}@0.1`,
  components: {
    'review-skill': { kind: 'skills', source: { type: 'local', path: 'review' } },
    'project-only-skill': { kind: 'skills', source: { type: 'local', path: 'only' } },
    ...components,
  },
  checks: { unit: 'node --version' },
  checkSetup: ['node', '--version'],
  policy: { append: ['Project line.'] },
});

// A domain repository tagged v0.1.0 that extends the base, and a project extending it by git:<domain>@0.1 with its lock
// committed; the folder name has a space, so every printed path must be quoted.
function fixture(tag, components = {}) {
  const domain = path.join(TEST_TMP, `${tag} domain`);
  write(path.join(domain, 'hornbook.json'), json({
    name: 'acme',
    version: '0.1.0',
    extends: `git:${base}@1.2`,
    components: { 'domain-skill': { kind: 'skills', source: { type: 'local', path: 'domain-skills' } } },
    policy: { append: ['Domain line.'] },
  }));
  write(path.join(domain, 'domain-skills/domain-skill/SKILL.md'), skill('domain-skill'));
  git(TEST_TMP, 'init', '-q', '-b', 'main', domain);
  git(domain, 'add', '-A');
  git(domain, 'commit', '-q', '-m', 'domain');
  git(domain, 'tag', 'v0.1.0');
  const dir = path.join(TEST_TMP, `${tag}-project`);
  write(path.join(dir, 'review/review-skill/SKILL.md'), skill('review-skill'));
  write(path.join(dir, 'only/project-only-skill/SKILL.md'), skill('project-only-skill'));
  for (const c of Object.values(components)) write(path.join(dir, c.source.path, 'extra-skill/SKILL.md'), skill('extra-skill'));
  write(path.join(dir, 'hornbook.json'), json(ownManifest(domain, components)));
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'project');
  sh(dir, 'hb build');
  git(dir, 'add', 'hornbook.lock.json');
  git(dir, 'commit', '-q', '-m', 'lock');
  return { dir, domain };
}

const extract = (dir, ...args) => spawnSync(process.execPath, [HB, 'extract', ...args], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
const SELECTION = ['--component', 'review-skill', '--key', 'checks', '--policy'];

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

let main;
before(() => {
  const shim = path.join(TEST_TMP, 'shim');
  write(path.join(shim, 'hb'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(HB)} "$@"\n`);
  fs.chmodSync(path.join(shim, 'hb'), 0o755);
  env = { ...process.env, ...IDENTITY, HB_HOME: path.join(TEST_TMP, 'home'), PATH: `${shim}${path.delimiter}${process.env.PATH}` };
  base = path.join(TEST_TMP, 'base.git');
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', base);
  publish(base, '1.2.0', 'Base line one.');
  main = fixture('main');
});

test('route: hb extract --into prints numbered steps and writes nothing', () => {
  const { dir, domain } = main;
  const status = () => [git(dir, 'status', '--porcelain', '--ignored'), git(domain, 'status', '--porcelain', '--ignored')];
  const before = status();
  const r = extract(dir, '--into', domain, ...SELECTION);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(Object.keys(steps(r.stdout)).map(Number), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(status(), before);
});

// Steps 2 to 5 and step 7's git rm, run once and shared by the digest and tag cases.
let moved;
function runMoved() {
  if (moved) return moved;
  const { dir, domain } = main;
  const r = extract(dir, '--into', domain, ...SELECTION);
  assert.equal(r.status, 0, r.stderr);
  const route = steps(r.stdout);
  sh(dir, route[2].join('\n'));
  const first = JSON.parse(sh(dir, route[3].join('\n')));
  sh(dir, route[4].join('\n'));
  const second = JSON.parse(sh(dir, route[5].join('\n')));
  sh(dir, commands(route[7]).find((l) => l.startsWith('git rm ')));
  moved = { dir, domain, route, first, second };
  return moved;
}

test('digest: the build after the move prints the by-path baseline unchanged, and only the selection moved', () => {
  const { dir, domain, first, second } = runMoved();
  assert.equal(first.unchanged, false);
  assert.equal(second.release, first.release);
  assert.equal(second.unchanged, true);
  // Selection (AC 3): the domain gains the selected component, the project's checks and its policy line last.
  const own = readJson(path.join(dir, 'hornbook.json'));
  const dom = readJson(path.join(domain, 'hornbook.json'));
  assert.deepEqual(Object.keys(dom.components).sort(), ['domain-skill', 'review-skill']);
  assert.deepEqual(dom.components['review-skill'], ownManifest(domain).components['review-skill']);
  assert.deepEqual(dom.checks, ownManifest(domain).checks);
  assert.deepEqual(dom.policy.append, ['Domain line.', 'Project line.']);
  assert.equal(dom.version, '0.1.1');
  assert.equal(dom.extends, `git:${base}@1.2`);
  assert.equal(fs.readFileSync(path.join(domain, 'review/review-skill/SKILL.md'), 'utf8'), skill('review-skill'));
  assert.deepEqual(Object.keys(own.components), ['project-only-skill']);
  assert.deepEqual(own.checkSetup, ownManifest(domain).checkSetup);
  for (const key of ['checks', 'policy']) assert.equal(key in own, false, key);
  assert.equal(own.extends, domain);
  assert.equal(git(dir, 'ls-files', '--', 'review').trim(), '');
  assert.equal(git(dir, 'ls-files', '--', 'only').trim(), 'only/project-only-skill/SKILL.md');
});

test('tag: the domain tag v0.1.1 is taken, the base keeps its pin and hb diff shows no change', () => {
  const { dir, domain, route, second } = runMoved();
  publish(base, '1.2.5', 'Base line two.');
  sh(dir, route[8].join('\n'));
  assert.equal(git(domain, 'status', '--porcelain').trim(), '');
  const step9 = commands(route[9]);
  const upToDiff = step9.slice(0, step9.findIndex((l) => l.startsWith('hb diff ')) + 1);
  assert.deepEqual(upToDiff.map((l) => l.split(' ').slice(0, 2).join(' ')), ['node -e', 'hb build', 'hb diff']);
  sh(dir, upToDiff.slice(0, 2).join('\n'));
  const own = readJson(path.join(dir, 'hornbook.json'));
  assert.equal(own.extends, `git:${domain}@0.1`);
  const lock = readJson(path.join(dir, 'hornbook.lock.json'));
  const pin = lock.bases[`git:${domain}@0.1`];
  assert.equal(pin.tag, 'v0.1.1');
  assert.equal(pin.commit, git(domain, 'rev-parse', 'v0.1.1^{commit}').trim());
  // The domain's own base keeps its pin, though a newer matching release exists.
  assert.equal(lock.bases[`git:${base}@1.2`].tag, 'v1.2.0');
  const diff = sh(dir, upToDiff[2]);
  assert.match(diff, /^Components:\n\(unchanged\)\nPolicy: unchanged\n/m);
  assert.match(diff, /^Checks:\nArchon:\n/m);
  for (const line of diff.split('Archon:\n')[1].split('\n').filter(Boolean)) {
    const [, from, to] = /^ {2}\w+: (.*) -> (.*)$/.exec(line);
    assert.equal(from, to, line);
  }
  const built = path.resolve(dir, upToDiff[2].split(' ')[3].replace(/^'|'$/g, ''));
  assert.notEqual(built, second.dir);
  assert.deepEqual(step9.filter((l) => /^hb (validate|install) /.test(l)).map((l) => path.resolve(dir, l.split(' ')[2].replace(/^'|'$/g, ''))), [built, built]);
});

test('refusals: exit 1, nothing on stdout and one stderr line per cause', () => {
  const { dir, domain } = fixture('refused', { 'domain-skill': { kind: 'skills', source: { type: 'local', path: 'mine' } } });
  const other = path.join(TEST_TMP, 'other-domain');
  write(path.join(other, 'hornbook.json'), json({ name: 'other', version: '0.1.0' }));
  git(TEST_TMP, 'init', '-q', '-b', 'main', other);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'other');
  const cases = [
    ['the folder is not the domain the project extends', [other, '--component', 'review-skill'], /is not the domain this project extends/, null],
    ['the component id is already in the domain', [domain, '--component', 'domain-skill'], /^hb: components\.domain-skill: the domain already declares this component/, null],
    ['the domain folder has an uncommitted change', [domain, '--component', 'review-skill'], /^hb: .*has uncommitted changes/, () => fs.appendFileSync(path.join(domain, 'hornbook.json'), '\n')],
  ];
  for (const [cause, [folder, ...selection], pattern, setup] of cases) {
    setup?.();
    const r = extract(dir, '--into', folder, ...selection);
    assert.equal(r.status, 1, `${cause}: ${r.stderr}`);
    assert.equal(r.stdout, '', cause);
    const lines = r.stderr.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `${cause}: ${r.stderr}`);
    assert.match(lines[0], pattern, cause);
  }
});
