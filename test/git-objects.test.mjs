// DH-3000: an abandoned objects/maintenance.lock stops Git's automatic packing without a word. hb doctor and the
// maintenance report name such a lock and a pile-up of loose objects; hb removes and packs nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { gitObjectSigns } from '../components/workflows/.shared/git-objects.mjs';
import { gather } from '../components/workflows/.shared/maintain-evidence.mjs';
import { render } from '../components/workflows/.shared/maintain-report.mjs';
import { doctor } from '../src/doctor.mjs';

const NOW = Date.parse('2031-01-10T12:00:00Z');
const HOUR = 3600000;
const LIMIT = 3;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' });

// A repository in a folder with a space and an apostrophe: `loose` made-up loose objects, and a lock `lockAge` hours old.
let n = 0;
function repo({ loose = 0, lockAge } = {}) {
  const project = path.join(TEST_TMP, `it's repo ${++n}`);
  git(TEST_TMP, 'init', '-q', project);
  const objects = path.join(project, '.git', 'objects');
  addLoose(objects, 0, loose);
  const lock = path.join(objects, 'maintenance.lock');
  if (lockAge !== undefined) {
    fs.writeFileSync(lock, '');
    const at = (NOW - lockAge * HOUR) / 1000;
    fs.utimesSync(lock, at, at);
  }
  return { project, objects, lock };
}
function addLoose(objects, from, to) {
  for (let i = from; i < to; i++) {
    const dir = path.join(objects, (i % 256).toString(16).padStart(2, '0'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, i.toString(16).padStart(38, '0')), '');
  }
}
// The computer started 100 hours before NOW, and no open file can be read, as on Windows and macOS.
const given = { bootMs: NOW - 100 * HOUR, limit: LIMIT, platform: 'win32' };
const PACK = 'maintenance run --task=loose-objects';

test('hb doctor names an abandoned lock and a pile-up, each under a key its numbers do not change', () => {
  const { project, objects, lock } = repo({ loose: LIMIT, lockAge: 30 });
  const read = () => {
    const r = doctor(project, { now: () => new Date(NOW), external: { projects: () => [], spend: () => ({}), load: () => ({ load15: 0, cores: 20 }), running: () => 0, gitObjects: given } });
    return ['maintenance.lock was', PACK].map((words) => {
      const lines = r.warnings.filter((w) => w.includes(words));
      assert.equal(lines.length, 1, `one warning with "${words}": ${r.warnings.join('\n')}`);
      return { text: lines[0], key: r.warningKeys[lines[0]] };
    });
  };
  const before = read();
  addLoose(objects, LIMIT, LIMIT + 1);
  fs.utimesSync(lock, (NOW - 50 * HOUR) / 1000, (NOW - 50 * HOUR) / 1000);
  const after = read();
  for (const i of [0, 1]) {
    assert.notEqual(after[i].text, before[i].text);
    assert.ok(before[i].key);
    assert.equal(after[i].key, before[i].key);
  }
  assert.ok(fs.existsSync(lock));
});

test('the maintenance report shows both signs without any proposal, and no such section without them', () => {
  const report = (project) => {
    const out = fs.mkdtempSync(path.join(TEST_TMP, 'artifacts-'));
    gather(out, { project, now: NOW, tmp: out, free: () => 100e9, uid: 4242, gitObjects: given });
    return render(JSON.parse(fs.readFileSync(path.join(out, 'evidence.json'), 'utf8')), { kept: [], dropped: [] });
  };
  const both = repo({ loose: LIMIT, lockAge: 30 });
  const text = report(both.project);
  const section = text.split('\n## ').find((s) => s.startsWith('Git packing'));
  assert.ok(section, `no section on Git packing in:\n${text}`);
  assert.match(section, /maintenance\.lock was/);
  assert.ok(section.includes(PACK));
  assert.match(section, /not proved by maintain-guard/);
  assert.ok(!report(repo({ loose: LIMIT - 1 }).project).includes('Git packing'));
  // A reading that failed is listed as not read; one from before this section adds nothing.
  fs.writeFileSync(path.join(both.objects, 'ff'), 'not a folder');
  assert.match(report(both.project), /## Evidence not read\n(\n|.)*- gitPacking: /);
  assert.ok(!render({ disk: { freeBytes: 1 } }, { kept: [], dropped: [] }).includes('Git packing'));
});

// An injected process folder: per program the files it holds open, or null for one whose open files cannot be read.
function procs(...programs) {
  const folder = fs.mkdtempSync(path.join(TEST_TMP, 'proc-'));
  programs.forEach((files, i) => {
    const fd = path.join(folder, String(i + 1), 'fd');
    fs.mkdirSync(path.dirname(fd));
    if (!files) return fs.writeFileSync(fd, ''); // a list that cannot be read, also for root
    fs.mkdirSync(fd);
    files.forEach((held, j) => fs.symlinkSync(held, path.join(fd, String(j))));
  });
  return folder;
}
const linux = (...programs) => ({ platform: 'linux', procFolder: procs(...programs) });
const LOCK = /maintenance\.lock was left behind/;
const OTHERS = /programs of other users were not checked/;
const UNCHECKED = /Whether a running program still holds it was not checked/;
const posix = { skip: process.platform === 'win32' && 'the injected process folder needs links' };

// Each row: the repository, the options, and what each sign's text matches, in order; none is no sign.
const cases = [
  ['no lock and few loose objects', { loose: LIMIT - 1 }, {}, []],
  ['a fresh lock', { lockAge: 1 }, {}, []],
  ['a lock older than the last start, younger than a day', { lockAge: 2 }, { bootMs: NOW - HOUR }, [[LOCK, /since 2031-01-10 10:00 UTC/]]],
  ['a lock older than a day, since the last start', { lockAge: 25 }, {}, [[LOCK, /since 2031-01-09 11:00 UTC/]]],
  ['a lock where open files cannot be looked at', { lockAge: 30 }, { platform: 'darwin' }, [[LOCK, UNCHECKED]]],
  ['a pile-up at the limit', { loose: LIMIT }, {}, [[/holds 3 small files/, /`git -C .* maintenance run --task=loose-objects`/, /again until the number falls/]]],
  ['a pile-up beside an abandoned lock', { loose: LIMIT, lockAge: 30 }, {}, [[LOCK], [/First remove the abandoned lock.*maintenance\.lock.*Then.*--task=loose-objects/]]],
  ['a pile-up beside a fresh lock', { loose: LIMIT, lockAge: 1 }, {}, [[/In a quiet moment/]]],
];
for (const [name, fixture, options, expected] of cases) {
  test(`the rule: ${name}`, () => {
    const { project, lock } = repo(fixture);
    const { signs, unavailable } = gitObjectSigns(project, { now: NOW, ...given, ...options });
    assert.equal(unavailable, undefined);
    assert.equal(signs.length, expected.length, JSON.stringify(signs));
    expected.forEach((words, i) => words.forEach((w) => assert.match(signs[i].text, w)));
    assert.equal(fs.existsSync(lock), fixture.lockAge !== undefined, 'hb leaves the lock alone');
  });
}

test('the rule: a program that holds the old lock hides the sign, and programs that cannot be read are named', posix, () => {
  const { project, lock } = repo({ lockAge: 30 });
  const held = fs.realpathSync(lock);
  const read = (options) => gitObjectSigns(project, { now: NOW, ...given, ...options }).signs.map((s) => s.text);
  assert.deepEqual(read(linux(null, ['/dev/null', held])), []);
  const [all, some, none, noFolder] = [linux(['/dev/null'], []), linux(null, ['/dev/null']), linux(null), { platform: 'linux', procFolder: path.join(TEST_TMP, 'missing') }].map((options) => {
    const texts = read(options);
    assert.equal(texts.length, 1);
    return texts[0];
  });
  assert.match(all, /No running program holds it/);
  assert.match(some, OTHERS);
  assert.match(none, UNCHECKED);
  assert.match(noFolder, UNCHECKED);
});

test('the rule: this process holding the lock open is seen in the real process list', { skip: process.platform !== 'linux' && 'reads /proc' }, () => {
  const { project, lock } = repo({ lockAge: 30 });
  const fd = fs.openSync(lock);
  try { assert.deepEqual(gitObjectSigns(project, { now: NOW, ...given, platform: 'linux' }).signs, []); } finally { fs.closeSync(fd); }
});

test('the rule: a linked worktree reads the common Git folder', () => {
  const { project, lock } = repo({ loose: LIMIT, lockAge: 30 });
  git(project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start');
  const linked = path.join(TEST_TMP, 'linked');
  git(project, 'worktree', 'add', '-q', linked);
  const { signs } = gitObjectSigns(linked, { now: NOW, ...given });
  assert.equal(signs.length, 2);
  assert.ok(signs[0].text.includes(path.basename(path.dirname(path.dirname(path.dirname(lock))))), signs[0].text);
});

test('the rule: the commands are quoted for Bash and PowerShell, one form where both agree', () => {
  const { project } = repo({ loose: LIMIT, lockAge: 30 });
  const [lock, pile] = gitObjectSigns(project, { now: NOW, ...given }).signs.map((s) => s.text);
  assert.match(lock, /run in Bash `rm '[^`]*it'\\''s repo [^`]*maintenance\.lock'` or in PowerShell `rm '[^`]*it''s repo [^`]*maintenance\.lock'`/);
  assert.match(pile, /in Bash `git -C '[^`]*it'\\''s repo \d+' maintenance run --task=loose-objects` or in PowerShell `git -C '[^`]*it''s repo \d+' maintenance/);
  const spaced = path.join(TEST_TMP, 'two words');
  fs.renameSync(project, spaced);
  const [one] = gitObjectSigns(spaced, { now: NOW, ...given }).signs;
  assert.match(one.text, /To remove it, run `rm '[^`]*two words[^`]*maintenance\.lock'`$/);
});

test('the rule: a failed reading is reported beside what could be read, and a folder without Git says nothing', () => {
  const { project, objects } = repo({ lockAge: 30 });
  fs.writeFileSync(path.join(objects, 'ff'), 'not a folder');
  const part = gitObjectSigns(project, { now: NOW, ...given });
  assert.equal(part.signs.length, 1);
  assert.ok(part.unavailable);
  fs.rmSync(objects, { recursive: true });
  fs.writeFileSync(objects, 'not a folder');
  const none = gitObjectSigns(project, { now: NOW, ...given });
  assert.deepEqual(none.signs, []);
  assert.ok(none.unavailable);
  const r = doctor(project, { external: { projects: () => [], spend: () => ({}), load: () => ({ load15: 0, cores: 20 }), running: () => 0 } });
  assert.equal(r.warnings.filter((w) => r.warningKeys?.[w] === 'Git packing not read').length, 1, r.warnings.join('\n'));
  assert.deepEqual(gitObjectSigns(fs.mkdtempSync(path.join(TEST_TMP, 'plain-')), given), { signs: [] });
});

test('hb doctor and the maintenance report ship the same rule', () => {
  const bytes = (folder) => fs.readFileSync(path.resolve(import.meta.dirname, '../components', folder, 'git-objects.mjs'));
  assert.ok(bytes('backlog/lib').equals(bytes('workflows/.shared')), 'the two git-objects.mjs copies are byte-identical');
});
