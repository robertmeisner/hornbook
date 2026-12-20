// hb extract (DH-1090): the read-only route that moves a project's own harness into a domain harness folder, run here
// step by step on a scratch project that extends a fixture git base. Every remote is a local repository: no network.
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
let n = 0;

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const skill = (name) => `---\nname: ${name}\ndescription: x\n---\n${name}\n`;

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

// The project's own file: a local skills component narrowed by include, an override of a base component, every moved key
// and integration, which stays.
const ownManifest = (extra = {}) => ({
  name: 'fixture',
  version: '1.0.0',
  extends: `git:${base}@1.2`,
  components: {
    mine: { kind: 'skills', source: { type: 'local', path: 'mine' }, include: ['kept'] },
    base: { license: 'MIT' },
  },
  checks: { unit: 'node --version' },
  checkSetup: ['node', '--version'],
  limits: { runUsd: 20 },
  testBudget: { suiteSeconds: 120 },
  archon: { effort: 'medium' },
  policy: { append: ['Project line.'] },
  integration: { allow: [{ target: 'main', actors: ['claude:fixture'] }] },
  ...extra,
});

function project({ manifest = ownManifest(), file = 'hornbook.json' } = {}) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  write(path.join(dir, 'mine/kept/SKILL.md'), skill('kept'));
  write(path.join(dir, 'mine/left/SKILL.md'), skill('left'));
  write(path.join(dir, file), json(manifest));
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'project');
  return dir;
}

const extract = (dir, folder, extra = {}) => spawnSync(process.execPath, [HB, 'extract', folder], { cwd: dir, encoding: 'utf8', env: { ...env, ...extra }, windowsHide: true });
const sh = (dir, script) => {
  // Git for Windows sh collapses doubled backslashes in argv. Model only that boundary on POSIX.
  const args = ['-e'];
  const argv = process.platform === 'win32' ? args : args.map((arg) => arg.replaceAll('\\\\', '\\'));
  const r = spawnSync('sh', argv, { input: script + '\n', cwd: dir, encoding: 'utf8', env, windowsHide: true });
  assert.equal(r.status, 0, `${script}\n${r.stderr}`);
  return r.stdout;
};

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
const releaseOf = (stdout) => JSON.parse(stdout);

before(() => {
  const shim = path.join(TEST_TMP, 'shim');
  write(path.join(shim, 'hb'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(HB)} "$@"\n`);
  fs.chmodSync(path.join(shim, 'hb'), 0o755);
  env = { ...process.env, ...IDENTITY, HB_HOME: path.join(TEST_TMP, 'home'), PATH: `${shim}${path.delimiter}${process.env.PATH}` };
  base = path.join(TEST_TMP, 'base.git');
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', base);
  publish(base, '1.2.0', 'Base line one.');
});

test('route: hb extract prints the nine steps and writes nothing', () => {
  const dir = project();
  const folder = path.join(TEST_TMP, 'route-domain');
  const before = git(dir, 'status', '--porcelain', '--ignored');
  const r = extract(dir, folder);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(Object.keys(steps(r.stdout)).map(Number), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(git(dir, 'status', '--porcelain', '--ignored'), before);
  assert.equal(fs.existsSync(folder), false);
});

test('printed rewrites preserve Windows separators and shell punctuation through the final pin', () => {
  const drive = String.raw`D:\Acme's $team & (QA)\Shared`;
  const ref = `git:${drive}@1.2`;
  const dir = project({ manifest: ownManifest({ extends: ref }) });
  const folder = process.platform === 'win32' ? path.join(TEST_TMP, drive.slice(3)) : path.join(TEST_TMP, drive);
  const r = extract(dir, folder);
  assert.equal(r.status, 0, r.stderr);
  const route = steps(r.stdout);
  sh(dir, route[3].join('\n'));
  const values = [4, 9].map((step) => {
    const command = commands(route[step]).find((line) => line.startsWith('node -e '));
    sh(dir, command);
    return JSON.parse(fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8')).extends;
  });
  assert.deepEqual(values, [folder, `git:${folder}@0.1`]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'hornbook.json'), 'utf8')).extends, ref);
});

function runExtracted(name) {
  const dir = project();
  const folder = path.join(TEST_TMP, name);
  const r = extract(dir, folder);
  assert.equal(r.status, 0, r.stderr);
  const route = steps(r.stdout);
  const first = releaseOf(sh(dir, route[2].join('\n')));
  sh(dir, route[3].join('\n'));
  sh(dir, route[4].join('\n'));
  const second = releaseOf(sh(dir, route[5].join('\n')));
  sh(dir, commands(route[7]).find((l) => l.startsWith('git rm ')));
  return { dir, folder, route, first, second };
}

test('digest: after the switch to the folder the baseline release is unchanged', () => {
  const { dir, folder, route, first, second } = runExtracted('Acme Domain');
  assert.equal(first.unchanged, false);
  assert.equal(second.release, first.release);
  assert.equal(second.unchanged, true);
  const own = JSON.parse(fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8'));
  assert.deepEqual(Object.keys(own).sort(), ['extends', 'integration', 'name', 'version']);
  assert.equal(own.extends, folder);
  assert.deepEqual(own.integration, ownManifest().integration);
  // The skill include leaves out stays in the project and never reaches the folder; the selected one moved.
  assert.equal(git(dir, 'ls-files', '--', 'mine/left/SKILL.md').trim(), 'mine/left/SKILL.md');
  assert.equal(fs.existsSync(path.join(folder, 'mine/left')), false);
  assert.equal(git(dir, 'ls-files', '--', 'mine/kept').trim(), '');
  assert.equal(fs.readFileSync(path.join(folder, 'mine/kept/SKILL.md'), 'utf8'), skill('kept'));
  const domain = JSON.parse(fs.readFileSync(path.join(folder, 'hornbook.json'), 'utf8'));
  assert.equal(domain.name, 'acme-domain');
  assert.equal(domain.version, '0.1.0');
  assert.equal(domain.extends, ownManifest().extends);
  // Step 6 checks and installs the very build step 2 printed.
  const step6 = commands(route[6]);
  assert.equal(path.resolve(dir, step6[0].replace(/^hb validate '|'$/g, '')), first.dir);
  assert.equal(path.resolve(dir, step6[1].replace(/^hb install '|'$/g, '')), first.dir);
});

test('git tag: extending the folder by its tag pins v0.1.0 and hb diff shows no change', () => {
  const { dir, folder, route, first } = runExtracted('Tag Domain');
  publish(base, '1.2.5', 'Base line two.');
  sh(dir, route[8].join('\n'));
  const step9 = commands(route[9]);
  const upToDiff = step9.slice(0, step9.findIndex((l) => l.startsWith('hb diff ')) + 1);
  assert.deepEqual(upToDiff.map((l) => l.split(' ').slice(0, 2).join(' ')), ['node -e', 'hb build', 'hb diff']);
  sh(dir, upToDiff.slice(0, 2).join('\n'));
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'hornbook.lock.json'), 'utf8'));
  const pin = lock.bases[`git:${folder}@0.1`];
  assert.equal(pin.tag, 'v0.1.0');
  assert.equal(pin.commit, git(folder, 'rev-parse', 'v0.1.0^{commit}').trim());
  // The original base keeps its pin, though a newer matching release exists.
  assert.equal(lock.bases[ownManifest().extends].tag, 'v1.2.0');
  const diff = sh(dir, upToDiff[2]);
  assert.match(diff, /^Components:\n\(unchanged\)\nPolicy: unchanged\n/m);
  assert.match(diff, /^Checks:\nArchon:\n/m);
  for (const line of diff.split('Archon:\n')[1].split('\n').filter(Boolean)) {
    const [, from, to] = /^ {2}\w+: (.*) -> (.*)$/.exec(line);
    assert.equal(from, to, line);
  }
  // The rest of step 9 checks and installs the build that hb diff compared.
  const built = path.resolve(dir, upToDiff[2].split(' ')[3].replace(/^'|'$/g, ''));
  assert.notEqual(built, first.dir);
  assert.ok(fs.existsSync(path.join(built, 'release.json')));
  assert.deepEqual(step9.filter((l) => /^hb (validate|install) /.test(l)).map((l) => path.resolve(dir, l.split(' ')[2].replace(/^'|'$/g, ''))), [built, built]);
});

test('refusals: exit 1, nothing on stdout and one stderr line per cause', () => {
  const outside = path.join(TEST_TMP, 'refused-domain');
  const exists = path.join(TEST_TMP, 'existing-domain');
  fs.mkdirSync(exists);
  const mine = (sourcePath) => ownManifest({ components: { mine: { kind: 'skills', source: { type: 'local', path: sourcePath } } } });
  const cases = [
    ['the folder exists', project(), exists, /already exists/],
    ['the folder is inside the project', project(), 'domain', /is inside the project/],
    ['a folder named ..domain is inside the project', project(), '..domain', /is inside the project/],
    ['extends is a relative local path', project({ manifest: ownManifest({ extends: '../shared' }) }), outside, /extends is a local path/],
    ['a component source is outside the project', project({ manifest: mine('../elsewhere') }), outside, /components\.mine: source\.path resolves outside the project/],
    ['a component source is the project root', project({ manifest: mine('.') }), outside, /components\.mine: source\.path is the project root/],
    ['the project uses harness.json', project({ file: 'harness.json' }), outside, /still uses harness\.json/],
  ];
  const dirty = project();
  fs.appendFileSync(path.join(dirty, 'hornbook.json'), '\n');
  cases.push(['hornbook.json has an uncommitted change', dirty, outside, /^hb: hornbook\.json has uncommitted changes/]);
  for (const [cause, dir, folder, pattern] of cases) {
    const r = extract(dir, folder, { HB_OLD_NAMES_NOTICED: '1' });
    assert.equal(r.status, 1, cause);
    assert.equal(r.stdout, '', cause);
    const lines = r.stderr.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `${cause}: ${r.stderr}`);
    assert.match(lines[0], pattern, cause);
  }
  assert.equal(fs.existsSync(outside), false);
});
