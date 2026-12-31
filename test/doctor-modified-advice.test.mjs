// DH-2387 (issue 299): after an update is refused for an edited installed file, hb doctor and the refusal name the steps
// that work. When the project's definition changed since its active release, hb apply --force alone rebuilds the taken
// version and refuses ("bump the version"), so both name hb build --bump patch, then hb apply --force; otherwise doctor
// keeps today's hb apply --force line.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { buildRelease } from '../src/build.mjs';
import * as doctorModule from '../src/doctor.mjs';
import { statePath } from '../src/names.mjs';
import { readActive } from '../src/project.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { hashFile, readJson, writeFile, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const pass = { validate: () => ({ ok: true, results: [] }), stageSetup: false };
process.env.HB_HOME = path.join(TEST_TMP, 'home');

const dir = path.join(TEST_TMP, 'project');
const manifest = (extra = {}) => ({
  name: 'a', version: '0.1.0', agents: ['claude'], checks: { test: 'true' },
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    notes: { kind: 'skills', source: { type: 'local', path: 'own-skills' } },
  },
  ...extra,
});
fs.mkdirSync(path.join(dir, 'own-skills/notes'), { recursive: true });
fs.writeFileSync(path.join(dir, 'own-skills/notes/SKILL.md'), '---\nname: notes\ndescription: Use when you take notes.\n---\n\nNotes.\n');
// An installed file whose name has a space (DH-3141).
fs.writeFileSync(path.join(dir, 'own-skills/notes/my notes.md'), 'mine\n');
git(TEST_TMP, 'init', '-q', '--bare', 'origin.git');
git(dir, 'init', '-q', '-b', 'main');
git(dir, 'config', 'user.name', 'Test');
git(dir, 'config', 'user.email', 'test@example.com');
git(dir, 'remote', 'add', 'origin', path.join(TEST_TMP, 'origin.git'));
writeJson(path.join(dir, 'hornbook.json'), manifest());
git(dir, 'add', '-A');
git(dir, 'commit', '-qm', 'fixture');

// Doctor's next lines as hb doctor prints them: the report, the forced-update probe, then the steps.
const doctorNext = async () => {
  const report = doctorModule.doctor(dir);
  await doctorModule.checkForceTaken?.(dir, report);
  return doctorModule.doctorNext(report);
};
const commit = (message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', message); };
let edited;

test('a definition changed since the active release: the refusal and doctor name hb build --bump patch, then hb apply --force, and those steps work', async () => {
  const first = await upgrade(dir, { ...pass, bump: 'patch' });
  assert.equal(first.activated, true, first.message);
  commit('activate');
  const active = readActive(dir).release;
  // The guide page of an older release, which no release has now (DH-3173).
  const ledger = readJson(statePath(dir, 'ledger.json'));
  const page = '.claude/skills/hb-guide/guide/soak.md';
  for (const file of [path.join(dir, page), statePath(dir, 'releases', active, 'skills/hb-guide/guide/soak.md')]) writeFile(file, 'The page.\n');
  writeJson(statePath(dir, 'ledger.json'), { ...ledger, files: { ...ledger.files, [page]: hashFile(path.join(dir, page)) } });
  // An installed file edited and committed, as in the issue.
  const installed = Object.keys(ledger.files);
  edited = installed.find((rel) => rel.endsWith('/SKILL.md'));
  assert.ok(edited, 'the release installs a skill');
  const spaced = installed.find((rel) => rel.endsWith('/my notes.md'));
  assert.ok(spaced, 'the release installs the file with a space in its name');
  for (const rel of [edited, spaced]) fs.appendFileSync(path.join(dir, rel), '\nlocal edit\n');
  commit('edit');
  // The definition changes (an appended policy rule), so a build under the active version makes other content.
  writeJson(path.join(dir, 'hornbook.json'), { ...readJson(path.join(dir, 'hornbook.json')), policy: { append: ['- Local rule.'] } });
  commit('definition');

  const refusal = await upgrade(dir, { ...pass, bump: 'patch' }).then(() => null, (e) => e.message);
  assert.match(refusal ?? '', new RegExp(`modified: ${edited} was edited after activation`));
  assert.match(refusal, new RegExp(`\\n  hb build --bump patch, then hb apply --force: together they activate the next patch release and put its copies of ${installed.filter((rel) => [edited, spaced].includes(rel)).join(', ')} in place, keeping your versions under \\.hornbook/replaced/ \\(hb apply --force alone refuses: ${active} is already built with other content\\)$`));
  assert.equal(readActive(dir).release, active);

  fs.appendFileSync(path.join(dir, page), '\nlocal edit\n');
  const next = await doctorNext();
  const step = next.find((line) => line.includes(edited));
  const gone = `; the next release has no ${page} (hb guide <page> prints a page), and an edited one is kept under .hornbook/replaced/`;
  assert.ok(step?.endsWith(`${gone}; then hb doctor again`), next.join('\n'));
  assert.match(step ?? '', /^hb build --bump patch, then hb apply --force: /, next.join('\n'));
  assert.ok(!next.some((line) => line.startsWith('hb apply --force')), next.join('\n'));

  // The person runs the named steps: a new patch release becomes active and the edited copy is kept.
  const built = await buildRelease(dir, { bump: 'patch' });
  assert.notEqual(built.id, active);
  const applied = await applyProject(dir, { force: true, installTools: async () => ({}), doctor: () => ({ manual: [] }) });
  assert.equal(applied.activated, true);
  assert.equal(readActive(dir).release, built.id);
  const replaced = statePath(dir, 'replaced');
  for (const rel of [edited, page]) {
    const kept = fs.readdirSync(replaced).map((time) => path.join(replaced, time, rel)).filter((file) => fs.existsSync(file));
    assert.equal(kept.length, 1, rel);
    assert.match(fs.readFileSync(kept[0], 'utf8'), /local edit/);
  }
  assert.equal(fs.existsSync(path.join(dir, page)), false);
});

test('an unchanged definition: doctor keeps today\'s hb apply --force line', async () => {
  commit('activate patch');
  fs.appendFileSync(path.join(dir, edited), '\nanother edit\n');
  const next = await doctorNext();
  assert.ok(next.includes(`hb apply --force puts the release's copies of ${edited} back, keeping your versions under .hornbook/replaced/ (or git checkout -- <path> restores a committed copy); then hb doctor again`), next.join('\n'));
  assert.ok(!next.some((line) => line.startsWith('hb build --bump patch, then hb apply --force')), next.join('\n'));
});
