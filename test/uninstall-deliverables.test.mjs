// DH-1637: hb uninstall --all keeps the project's Archon workspace folder while one of its runs declared a file in
// deliverables.json that hb has not saved in hb-deliverables/ and that still exists in the run's artifacts. The plan names
// the run and the file, --yes skips the removal, and neither writes anything.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as deliverables from '../src/deliverables.mjs';
import { apply, format, plan } from '../src/uninstall-all.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

delete process.env.HB_READONLY;

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const RUN = '00000000-0000-4000-8000-0000000000aa';
const FILE = 'mock/page.html';
const BYTES = '<p>the mockup</p>\n';
const REASON = `run ${RUN} holds an unsaved deliverable ${FILE}`;
const esc = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const snap = (dir) => Object.fromEntries(walk(dir, new Set()).map((f) => {
  const p = path.join(dir, f);
  return [f, fs.lstatSync(p).isSymbolicLink() ? `-> ${fs.readlinkSync(p)}` : hashFile(p)];
}));

let n = 0;
// A project with one commit, and an Archon workspace linking to it whose run declares FILE. copy: the bytes of hb's copy in
// hb-deliverables/ (none when undefined); artifact: whether the run's artifacts still hold the file.
function fixture({ copy, artifact = true } = {}) {
  const p = path.join(TEST_TMP, `p${++n}`, 'proj');
  fs.mkdirSync(p, { recursive: true });
  git(p, 'init', '-q', '-b', 'main');
  git(p, 'config', 'user.name', 'tester');
  git(p, 'config', 'user.email', 'tester@example.com');
  writeFile(path.join(p, 'app.txt'), 'v1\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'app');
  const ws = path.join(process.env.ARCHON_HOME, 'workspaces', 'acme', `proj${n}`);
  fs.mkdirSync(ws, { recursive: true });
  fs.symlinkSync(p, path.join(ws, 'source'), 'junction');
  const run = path.join(ws, 'artifacts', 'runs', RUN);
  writeJson(path.join(run, 'provenance.json'), { run: RUN, task: 'Backlog task DH-1 (version abc): a task' });
  writeJson(path.join(run, 'deliverables.json'), { files: [FILE] });
  if (artifact) writeFile(path.join(run, FILE), BYTES);
  if (copy !== undefined) writeFile(path.join(p, 'hb-deliverables', 'DH-1', RUN, 'files', FILE), copy);
  return { p, ws, run };
}

const uninstallAll = (f) => {
  const planned = plan(f.p);
  const lines = [];
  return { text: format(planned), result: apply(f.p, planned, { print: (l) => lines.push(l) }), lines: lines.join('\n') };
};

test('an unsaved deliverable keeps the workspace', () => {
  for (const copy of [undefined, '<p>other bytes</p>\n']) {
    const f = fixture({ copy });
    const saved = path.join(f.p, 'hb-deliverables');
    const before = fs.existsSync(saved) ? snap(saved) : null;
    const wsBefore = snap(f.ws);
    const { text, result, lines } = uninstallAll(f);
    assert.match(text, new RegExp(`^Archon workspace folder: ${esc(f.ws)}, .*; --yes skips workspace removal: ${esc(REASON)}`, 'm'));
    assert.equal(result.failed, null);
    assert.match(lines, new RegExp(`^skipped remove the project's Archon workspace folder: ${esc(REASON)}`, 'm'));
    assert.deepEqual(snap(f.ws), wsBefore, 'the workspace folder stays as it was');
    assert.equal(fs.existsSync(saved), before !== null, copy === undefined ? 'no hb-deliverables/ folder is created' : 'the copy stays');
    if (before) assert.deepEqual(snap(saved), before);
  }
});

test('a saved or gone deliverable does not keep it', () => {
  for (const options of [{ copy: BYTES }, { artifact: false }]) {
    const f = fixture(options);
    const { text, result, lines } = uninstallAll(f);
    assert.doesNotMatch(text, /unsaved deliverable/);
    assert.match(text, new RegExp(`^Archon workspace folder: ${esc(f.ws)}, .*; --yes removes it with its artifacts, logs and state$`, 'm'));
    assert.equal(result.failed, null);
    assert.match(lines, new RegExp(`^deleted ${esc(f.ws)}$`, 'm'));
    assert.equal(fs.existsSync(f.ws), false);
  }
});

// A run with no task keeps nothing (DH-1635); a provenance hb cannot read is a read error, so the run holds its files.
test('a run without a task holds nothing, and an unreadable provenance holds the run', () => {
  const f = fixture();
  fs.rmSync(path.join(f.run, 'provenance.json'));
  assert.deepEqual(deliverables.deliverablesHeld(f.run, f.p), []);
  writeFile(path.join(f.run, 'provenance.json'), '{ not json');
  assert.deepEqual(deliverables.deliverablesHeld(f.run, f.p), [{ run: RUN, task: null, path: 'provenance.json' }]);
});
