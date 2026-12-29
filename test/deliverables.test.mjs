// DH-1635: a final run's declared deliverables are copied into the main checkout under hb-deliverables/, privately, with a
// manifest; a file that cannot be kept is reported with its recovery and never thrown.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { deliverablesHeld, listDeliverables, preserveDeliverables } from '../src/deliverables.mjs';

const RUN = '0a1b2c3d-0000-4000-8000-000000001635';
const TASK = 'DH-7';
const BRANCH = `hb/task/${TASK}`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);

let n = 0;
// A project repository with one commit, and a run record whose artifacts folder lies outside it.
function setup(declaration, files = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `dl-${n++}-`));
  const p = path.join(root, 'p');
  fs.mkdirSync(p);
  git(p, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(p, 'README.md'), 'x\n');
  git(p, 'add', 'README.md');
  git(p, 'commit', '-q', '-m', 'base');
  const artifacts = path.join(root, 'artifacts', RUN);
  fs.mkdirSync(artifacts, { recursive: true });
  for (const [rel, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(artifacts, rel)), { recursive: true });
    fs.writeFileSync(path.join(artifacts, rel), bytes);
  }
  if (declaration !== undefined) fs.writeFileSync(path.join(artifacts, 'deliverables.json'), typeof declaration === 'string' ? declaration : JSON.stringify(declaration));
  const record = { run: RUN, status: 'completed', artifacts, provenance: { task: `Backlog task ${TASK} v1`, branch: BRANCH } };
  return { root, p, artifacts, record, dir: path.join(p, 'hb-deliverables', TASK, RUN) };
}
const manifestOf = (s) => JSON.parse(fs.readFileSync(path.join(s.dir, 'manifest.json'), 'utf8'));
const listAll = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).sort() : []);

test('preserves a declared file', () => {
  const s = setup({ files: ['mockups/home.png'] }, { 'mockups/home.png': PNG });
  const r = preserveDeliverables(s.record, { project: s.p });
  const copy = path.join(s.dir, 'files/mockups/home.png');
  assert.equal(sha256(fs.readFileSync(copy)), sha256(PNG));
  const location = `hb-deliverables/${TASK}/${RUN}/files/mockups/home.png`;
  const item = { path: 'mockups/home.png', source: 'artifact', status: 'preserved', location, sha256: sha256(PNG) };
  assert.deepEqual(manifestOf(s), { run: RUN, task: TASK, status: 'complete', items: [item] });
  assert.deepEqual(r, { ...manifestOf(s), manifest: `hb-deliverables/${TASK}/${RUN}/manifest.json` });
  fs.rmSync(s.artifacts, { recursive: true });
  assert.deepEqual(fs.readFileSync(copy), PNG);
  // A later check of the run, whose record no longer names an artifacts folder, gives the manifest's result.
  assert.deepEqual(preserveDeliverables({ ...s.record, artifacts: null }, { project: s.p }), r);
});

test('private and versioned', () => {
  const s = setup({ files: ['report.md'], project: ['docs/report.md'] }, { 'report.md': 'r\n' });
  // The run worked in a linked worktree on its branch and committed the versioned copy there.
  const wt = path.join(s.root, 'wt');
  git(s.p, 'worktree', 'add', '-q', '-b', BRANCH, wt);
  fs.mkdirSync(path.join(wt, 'docs'));
  fs.writeFileSync(path.join(wt, 'docs/report.md'), 'versioned\n');
  git(wt, 'add', 'docs/report.md');
  git(wt, 'commit', '-q', '-m', 'report');
  const r = preserveDeliverables(s.record, { project: wt });
  assert.equal(r.status, 'complete');
  assert.deepEqual(r.items[1], { path: 'docs/report.md', source: 'project', status: 'in-project', location: 'docs/report.md', sha256: sha256('versioned\n') });
  assert.deepEqual(listAll(path.join(s.dir, 'files')), ['report.md'], 'the versioned file is not copied');
  assert.ok(!fs.existsSync(path.join(wt, 'hb-deliverables')), 'copies go to the main checkout, never the linked worktree');
  assert.equal(fs.readFileSync(path.join(s.p, 'hb-deliverables/.gitignore'), 'utf8'), '*\n');
  assert.equal(git(s.p, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('DH-3065: a loose file the run committed on its branch counts as kept in the project', () => {
  const s = setup({ files: ['docs/plan.md', 'README.md', 'LICENSE', 'nowhere.md'] });
  fs.writeFileSync(path.join(s.p, 'LICENSE'), 'old\n');
  git(s.p, 'add', 'LICENSE');
  git(s.p, 'commit', '-q', '-m', 'license');
  const baseline = git(s.p, 'rev-parse', 'HEAD'), wt = path.join(s.root, 'wt');
  git(s.p, 'worktree', 'add', '-q', '-b', BRANCH, wt);
  fs.mkdirSync(path.join(wt, 'docs'));
  fs.writeFileSync(path.join(wt, 'docs/plan.md'), 'plan\n');
  fs.writeFileSync(path.join(wt, 'LICENSE'), 'new\n');
  git(wt, 'add', '.');
  git(wt, 'commit', '-q', '-m', 'plan');
  const record = { ...s.record, provenance: { ...s.record.provenance, baseline } };
  const kept = (p, text) => ({ path: p, source: 'project', status: 'in-project', location: p, sha256: sha256(text) });
  const missing = (p) => ({ path: p, source: 'artifact', status: 'missing', location: null, sha256: null, recovery: MISSING });
  const expected = [kept('docs/plan.md', 'plan\n'), missing('README.md'), kept('LICENSE', 'new\n'), missing('nowhere.md')];
  // README.md is on the branch, but only as the run found it.
  assert.deepEqual(preserveDeliverables(record, { project: s.p }).items, expected);
  git(s.p, 'worktree', 'remove', '--force', wt);
  git(s.p, 'branch', '-q', '-D', BRANCH);
  assert.deepEqual(preserveDeliverables(record, { project: s.p }).items, expected, 'a later check without the branch keeps the result');
});

const MISSING = 'the run did not write this file; start a new run of the task to make it';
const UNSAFE = "correct the step's declaration in a new run; a re-check of this run gives the same result";
test('failures', () => {
  const outside = fs.mkdtempSync(path.join(TEST_TMP, 'dl-outside-'));
  fs.writeFileSync(path.join(outside, 'secret'), 'secret\n');
  const conflictAt = `hb-deliverables/${TASK}/${RUN}/files/a.png`;
  const rows = [
    { name: 'missing file', declaration: { files: ['nope.png'] }, path: 'nope.png', status: 'missing', recovery: MISSING },
    { name: 'project file absent from the run branch', declaration: { project: ['absent.md'] }, path: 'absent.md', status: 'missing', recovery: MISSING },
    { name: 'parent path', declaration: { files: ['../x'] }, path: '../x', status: 'unsafe', recovery: UNSAFE },
    { name: 'absolute path', declaration: { files: [path.join(outside, 'secret')] }, path: path.join(outside, 'secret'), status: 'unsafe', recovery: UNSAFE },
    { name: 'symbolic link', declaration: { files: ['link.png'] }, arrange: (s) => fs.symlinkSync(path.join(outside, 'secret'), path.join(s.artifacts, 'link.png')), path: 'link.png', status: 'unsafe', recovery: UNSAFE },
    { name: 'symbolic link folder', declaration: { files: ['dir/secret'] }, arrange: (s) => fs.symlinkSync(outside, path.join(s.artifacts, 'dir')), path: 'dir/secret', status: 'unsafe', recovery: UNSAFE },
    { name: 'malformed: not JSON', declaration: '{', path: 'deliverables.json', status: 'unsafe', recovery: UNSAFE },
    { name: 'malformed: non-string entry', declaration: { files: [1] }, path: 'deliverables.json', status: 'unsafe', recovery: UNSAFE },
    { name: 'malformed: other key', declaration: { files: ['a.png'], extra: [] }, path: 'deliverables.json', status: 'unsafe', recovery: UNSAFE },
    { name: 'different file at the destination', declaration: { files: ['a.png'] }, files: { 'a.png': PNG },
      arrange: (s) => { fs.mkdirSync(path.join(s.dir, 'files'), { recursive: true }); fs.writeFileSync(path.join(s.p, conflictAt), 'theirs\n'); },
      path: 'a.png', status: 'conflict', recovery: `move ${conflictAt} aside, then run hb run --check ${RUN}` },
  ];
  for (const row of rows) {
    const s = setup(row.declaration, row.files);
    row.arrange?.(s);
    const r = preserveDeliverables(s.record, { project: s.p });
    assert.equal(r.status, 'incomplete', row.name);
    assert.equal(r.items.length, 1, row.name);
    assert.equal(r.items[0].path, row.path, row.name);
    assert.equal(r.items[0].status, row.status, row.name);
    assert.equal(r.items[0].recovery, row.recovery, row.name);
    assert.deepEqual(manifestOf(s).items, r.items, row.name);
    if (row.status === 'conflict') assert.equal(fs.readFileSync(path.join(s.p, conflictAt), 'utf8'), 'theirs\n', 'the existing destination is kept');
    if (row.status === 'unsafe') assert.deepEqual(listAll(path.join(s.dir, 'files')), [], `${row.name}: nothing is copied`);
  }
});

const nothing = { run: RUN, task: TASK, status: 'complete', items: [] };
test('an empty list is nothing to keep', () => {
  for (const declaration of [{ files: [] }, { files: [], previews: [] }, { files: [], project: [] }, {}]) {
    const name = JSON.stringify(declaration);
    const s = setup(declaration);
    assert.deepEqual(preserveDeliverables(s.record, { project: s.p }), { ...nothing, manifest: null }, name);
    assert.ok(!fs.existsSync(path.join(s.p, 'hb-deliverables')), `${name}: nothing is written`);
  }
});

test('an empty list replaces an earlier incomplete record', () => {
  const s = setup({ files: [], previews: [] });
  const earlier = { path: 'deliverables.json', source: 'artifact', status: 'unsafe', location: null, sha256: null, recovery: UNSAFE };
  fs.mkdirSync(s.dir, { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'manifest.json'), JSON.stringify({ run: RUN, task: TASK, status: 'incomplete', items: [earlier] }));
  const replaced = preserveDeliverables(s.record, { project: s.p });
  assert.deepEqual(replaced, { ...nothing, manifest: `hb-deliverables/${TASK}/${RUN}/manifest.json` });
  assert.deepEqual(manifestOf(s), nothing);
  assert.deepEqual(preserveDeliverables({ ...s.record, artifacts: null }, { project: s.p }), replaced);
});

test('repeat and isolation', () => {
  const s = setup({ files: ['a.png', 'sub/b.txt'] }, { 'a.png': PNG, 'sub/b.txt': 'b\n' });
  const first = preserveDeliverables(s.record, { project: s.p });
  const manifest = fs.readFileSync(path.join(s.dir, 'manifest.json'));
  const again = preserveDeliverables(s.record, { project: s.p });
  assert.deepEqual(again, first);
  assert.deepEqual(fs.readFileSync(path.join(s.dir, 'manifest.json')), manifest, 'the manifest is byte-identical');
  assert.deepEqual(listAll(path.join(s.dir, 'files')), ['a.png', 'sub', path.join('sub', 'b.txt')], 'one copy of each file');
  // A run of a second project writes only under that project.
  const before = listAll(s.p);
  const t = setup({ files: ['a.png'] }, { 'a.png': PNG });
  assert.equal(preserveDeliverables(t.record, { project: t.p }).status, 'complete');
  assert.deepEqual(listAll(s.p), before);
  // A run with no declaration, or with no task, has no deliverables.
  assert.equal(preserveDeliverables(setup().record, { project: s.p }), null);
  assert.equal(preserveDeliverables({ ...t.record, provenance: { task: 'check the release' } }, { project: t.p }), null);
  // A failure to write is an item, never an exception: here a file stands where the run's folder would be.
  const u = setup({ files: ['a.png'] }, { 'a.png': PNG });
  fs.mkdirSync(path.dirname(u.dir), { recursive: true });
  fs.writeFileSync(u.dir, 'in the way\n');
  const failed = preserveDeliverables(u.record, { project: u.p });
  assert.equal(failed.status, 'incomplete');
  assert.equal(failed.items[0].status, 'failed');
  assert.match(failed.items[0].recovery, new RegExp(`hb run --check ${RUN}$`));
});

test('only preserved selections gain a marker, including on manifest fallback', () => {
  const files = ['done.png', 'draft.png', 'missing.wav', 'conflict.mp4'];
  const base = { files, project: ['README.md'] };
  const s = setup(base, { 'done.png': PNG, 'draft.png': PNG, 'conflict.mp4': 'new' });
  git(s.p, 'branch', BRANCH);
  fs.mkdirSync(path.join(s.dir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'files/conflict.mp4'), 'old');
  const options = { project: s.p };
  const expected = preserveDeliverables(s.record, options);
  assert.deepEqual(expected.items.map(i => i.status), ['preserved', 'preserved', 'missing', 'conflict', 'in-project']);
  const listing = listDeliverables(s.p);
  expected.items[0].preview = true;
  listing[0].preview = true;
  fs.writeFileSync(path.join(s.artifacts, 'deliverables.json'), JSON.stringify({ ...base, previews: [files[0], files[2], files[3]] }));
  assert.deepEqual(preserveDeliverables(s.record, options), expected);
  assert.deepEqual(manifestOf(s).items, expected.items);
  assert.deepEqual(listDeliverables(s.p), listing);
  assert.deepEqual(preserveDeliverables({ ...s.record, artifacts: null }, options), expected);
});

test('invalid previews leave preservation and last-copy holds unchanged', () => {
  const done = 'done.png';
  const refs = ['references/input.png', './references/input.png', './/./References//input.png', '.\\REFERENCES\\input.png'];
  const base = { files: [done, ...refs, '../unsafe'], project: ['README.md'] };
  const s = setup(base, { [done]: PNG, [refs[0]]: PNG });
  fs.writeFileSync(path.join(s.artifacts, 'provenance.json'), JSON.stringify(s.record.provenance));
  const held = () => deliverablesHeld(s.artifacts, s.p);
  const before = held();
  assert.ok(before.some(i => i.path === done));
  const invalid = [null, done, {}, ...[1, '', '../unsafe', 'absent', './done.png', 'README.md', ...refs].map(p => [done, p])];
  const declare = previews => fs.writeFileSync(path.join(s.artifacts, 'deliverables.json'), JSON.stringify({ ...base, previews }));
  for (const previews of invalid) {
    declare(previews);
    assert.deepEqual(held(), before, JSON.stringify(previews));
  }
  declare();
  const control = preserveDeliverables(s.record, { project: s.p });
  assert.deepEqual(held(), []);
  for (const previews of invalid) {
    declare(previews);
    assert.deepEqual(preserveDeliverables(s.record, { project: s.p }), control, JSON.stringify(previews));
    assert.deepEqual(held(), []);
  }
});
