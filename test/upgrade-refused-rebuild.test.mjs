// DH-1537: an upgrade whose activation was refused leaves its release built and installed; the next upgrade at the
// same id replaces that never-activated release instead of refusing the id as taken, unless recorded state names it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { upgrade as upgradeHere } from '../src/upgrade.mjs';

const root = path.resolve(import.meta.dirname, '..');
let tmp, template;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const put = (p, f, data) => { const file = path.join(p, f); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const writeJson = (p, f, data) => put(p, f, JSON.stringify(data, null, 2) + '\n');
const ok = () => ({ ok: true, results: [] });
const folders = (p, id) => [statePath(p, 'build', id), statePath(p, 'releases', id)];
const active = (p) => JSON.parse(fs.readFileSync(statePath(p, 'active.json'), 'utf8')).release;
// A launch Archon has not named yet, by this live process, holds every activation (DH-663) and leaves the install in place.
const holdLaunch = (p) => { const log = statePath(p, `last-run-${process.pid}.log`); fs.writeFileSync(log, ''); return () => fs.rmSync(log); };
const replacedLines = (message, id) => message.split('\n').filter((l) => l.includes(`Replaced never-activated ${id}.`));

before(() => {
  tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-refused-rebuild-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  template = path.join(tmp, 'template');
  fs.mkdirSync(template);
  for (const name of ['bin', 'src', 'components', 'profiles', 'model-sets', 'docs', 'package.json', 'LICENSE']) fs.cpSync(path.join(root, name), path.join(template, name), { recursive: true });
});
after(() => removeFolder(tmp));

// Hornbook's own source checkout, as test/source-release.test.mjs builds it: its upgrade is its own copy of src.
async function ownCheckout() {
  const p = path.join(tmp, 'own');
  fs.cpSync(template, p, { recursive: true });
  put(p, 'mine/skill/SKILL.md', '---\nname: skill\ndescription: test\n---\ntest\n');
  writeJson(p, 'harness.json', { name: 'hornbook', version: '1.2.3', agents: ['codex'], checks: { ok: 'node -e 0' }, components: { mine: { kind: 'skills', source: { type: 'local', path: 'mine' } }, policy: { kind: 'policy', source: { type: 'local', path: 'components/policy' } } } });
  writeJson(p, 'package-lock.json', { version: '0.1.0', packages: { '': { version: '0.1.0' } } });
  git(p, 'init', '-q', '-b', 'main');
  git(p, 'config', 'user.email', 't@t'); git(p, 'config', 'user.name', 't');
  git(p, 'remote', 'add', 'origin', p);
  git(p, 'add', '.'); git(p, 'commit', '-qm', 'initial');
  fs.mkdirSync(path.join(p, '.harness'));
  const { buildRelease } = await import(pathToFileURL(path.join(p, 'src/build.mjs')).href);
  const { install } = await import(pathToFileURL(path.join(p, 'src/project.mjs')).href);
  const { upgrade } = await import(pathToFileURL(path.join(p, 'src/upgrade.mjs')).href);
  install(p, (await buildRelease(p)).dir);
  git(p, 'add', '.'); git(p, 'commit', '-qm', 'first release');
  return { p, upgrade, change: (text) => put(p, 'mine/skill/SKILL.md', `---\nname: skill\ndescription: test\n---\n${text}\n`) };
}

// A project that is not the own checkout, with an active release down-1.0.1.
async function downstream(name) {
  const p = path.join(tmp, name);
  fs.cpSync(path.join(root, 'components/policy'), path.join(p, 'policy'), { recursive: true });
  writeJson(p, 'harness.json', { name: 'down', version: '1.0.0', agents: ['codex'], checks: { ok: 'node -e 0' }, components: { policy: { kind: 'policy', source: { type: 'local', path: 'policy' } } } });
  assert.equal((await upgradeHere(p, { bump: 'patch', validate: ok })).release, 'down-1.0.1');
  return { p, upgrade: upgradeHere, change: (text) => fs.appendFileSync(path.join(p, 'policy/policy.md'), `\n- ${text}\n`) };
}

// The refused upgrade at `id`, then a source change: both folders stay, and the same id is reached again.
async function refusedThenChanged({ p, upgrade, change }, id) {
  change('first change');
  const release = holdLaunch(p);
  await assert.rejects(upgrade(p, { bump: 'patch', validate: ok }), /activation refused/);
  release();
  for (const dir of folders(p, id)) assert.ok(fs.existsSync(dir), `${dir} is left by the refused activation`);
  change('second change');
}

async function replacedAndActive(project, id) {
  await refusedThenChanged(project, id);
  const before = folders(project.p, id).map((dir) => JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8')).content);
  const result = await project.upgrade(project.p, { bump: 'patch', validate: ok });
  assert.equal(result.release, id);
  assert.equal(result.activated, true);
  assert.equal(active(project.p), id);
  assert.equal(replacedLines(result.message, id).length, 1, result.message);
  for (const [i, dir] of folders(project.p, id).entries()) assert.notEqual(JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8')).content, before[i]);
}

test('own checkout: the next upgrade replaces a release whose activation was refused, and says so', async () => {
  await replacedAndActive(await ownCheckout(), 'hornbook-1.2.4');
});

test('downstream project: the next upgrade replaces a release whose activation was refused, and says so', async () => {
  await replacedAndActive(await downstream('down-replaced'), 'down-1.0.2');
});

test('a refused release named by the ledger or by pending.json keeps the refusal', async () => {
  const id = 'down-1.0.2';
  const project = await downstream('down-named');
  await refusedThenChanged(project, id);
  const { p } = project;
  const taken = /already exists with different content/;
  writeJson(p, path.relative(p, statePath(p, 'pending.json')), { target: id, files: {} });
  await assert.rejects(project.upgrade(p, { bump: 'patch', validate: ok }), taken);
  fs.rmSync(statePath(p, 'pending.json'));
  const ledgerFile = statePath(p, 'ledger.json');
  const ledger = fs.readFileSync(ledgerFile, 'utf8');
  fs.writeFileSync(ledgerFile, JSON.stringify({ ...JSON.parse(ledger), release: id }));
  await assert.rejects(project.upgrade(p, { bump: 'patch', validate: ok }), taken);
  fs.writeFileSync(ledgerFile, ledger);
  for (const dir of folders(p, id)) assert.ok(fs.existsSync(dir), `${dir} is kept`);
  assert.equal(active(p), 'down-1.0.1');
});
