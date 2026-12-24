import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { trackedReleasesWarning } from '../src/doctor-tracked-releases.mjs';
import { HARNESS_GITIGNORE, hashFile, run, treeHash, writeFile, writeJson } from '../src/util.mjs';

function fixture(state) {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'tracked-'));
  const git = (...args) => run('git', args, { cwd }).stdout;
  const releases = path.join(cwd, state, 'releases');
  const active = path.join(cwd, state, 'active.json');
  git('init', '-q');
  writeJson(active, { release: 'r1', previous: 'r10', history: [{ release: 'r10' }] });
  writeJson(path.join(releases, 'r1/release.json'), { id: 'r1', tools: {}, skills: {}, components: {}, agents: [] });
  writeFile(path.join(releases, 'index'), 'direct file');
  writeFile(path.join(cwd, 'other/releases/r0/file'), 'unrelated');
  writeFile(path.join(cwd, state, '.gitignore'), state === '.hornbook' ? HARNESS_GITIGNORE : 'releases/\n');
  git('add', '-f', 'other', state);
  writeFile(path.join(releases, 'ignored/file'), 'local only');
  function track(file) {
    writeFile(path.join(releases, file), file);
    git('add', '-f', state + '/releases/' + file);
  }
  function doctor(...args) {
    const env = { ...process.env, HB_PROJECT: cwd, HB_READONLY: '' };
    return run(process.execPath, [path.resolve('bin/hb.mjs'), 'doctor', ...args], { cwd, env }).stdout;
  }
  const snapshot = () => [git('ls-files', '--stage', '-z'), treeHash(releases), hashFile(active)];
  return { cwd, track, doctor, snapshot };
}

const advisory = (line) => line.includes('inactive release folder');

test('doctor reports tracked inactive releases once and remembers them across count changes', () => {
  const { track, doctor, snapshot } = fixture('.hornbook');
  track('r10/release.json');
  track('r10/nested/a b');
  track('old/file');
  const before = snapshot();
  const plain = doctor();
  const first = JSON.parse(doctor('--json'));
  assert.deepEqual(snapshot(), before);
  const warnings = first.warnings.filter(advisory);
  assert.deepEqual(plain.split(/\r?\n/).filter(advisory), warnings.map(w => 'warn  ' + w));
  assert.equal(warnings.length, 1, 'expected one inactive release warning');
  const [warning] = warnings;
  assert.match(warning, /2 inactive release folders/);
  assert.match(warning, /3 (tracked )?files/);
  assert.match(warning, /git rm -r --cached -- .*\.hornbook\/releases\/old.*\.hornbook\/releases\/r10/);
  assert.doesNotMatch(warning, /hb apply/);
  const key = first.warningKeys[warning];
  assert.ok(key);
  track('old/another');
  const next = JSON.parse(doctor('--json'));
  const changed = next.warnings.find(advisory);
  assert.match(changed, /4 (tracked )?files/);
  assert.equal(next.warningKeys[changed], key);
  assert.ok(!next.warningsSince.reason && !next.warningsSince.new.includes(changed));
});

test('doctor names the commands that save the active folder while Git holds active.json without it', () => {
  const { cwd, doctor } = fixture('.hornbook');
  const git = (...args) => run('git', args, { cwd });
  const lines = () => JSON.parse(doctor('--json')).warnings.filter((line) => line.includes('another copy of the project cannot be set up'));
  assert.deepEqual(lines(), [], 'both in Git');
  git('rm', '-rq', '--cached', '.hornbook/releases/r1');
  const [line, ...more] = lines();
  assert.equal(more.length, 0);
  assert.match(line ?? '', /\.hornbook\/releases\/r1 .*git add -f -- .*\.hornbook\/releases\/r1.*git commit.*push/);
  git('rm', '-rq', '--cached', '.hornbook');
  assert.deepEqual(lines(), [], 'the whole state folder is kept out of Git');
});

test('legacy state ignores local copies, direct files, unrelated paths and the active folder', () => {
  const { doctor, track } = fixture('.harness');
  assert.ok(!JSON.parse(doctor('--json')).warnings.some(advisory));
  track('r10/file');
  assert.match(JSON.parse(doctor('--json')).warnings.find(advisory) ?? '', /1 inactive release folder/);
});

test('no advice without Git index or a usable active release', () => {
  assert.equal(trackedReleasesWarning(TEST_TMP, 'r1'), null);
  const { cwd, track } = fixture('.hornbook');
  track('old/file');
  for (const active of [undefined, '', ' ', '..', 'r1/sub', 1]) {
    assert.equal(trackedReleasesWarning(cwd, active), null);
  }
});
