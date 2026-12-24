// DH-2734: hb cut on a private workflow remote whose versions reach origin as release commits: one commit each, with the
// files of a private commit and none of its history. Offline: local bare remotes only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cut } from '../src/cut.mjs';
import { statePath } from '../src/names.mjs';
import { treeHash } from '../src/util.mjs';
import { git, importCommits, receiptFile, setup, tmp } from './backlog-helpers.mjs';
import { PRIVATE, privateMain, privateRoute } from './private-route-fixture.mjs';

const REL = 'app-1.2.0';
const NOW = new Date('2026-03-01T00:00:00.000Z');

// Commits `files` (paths under the project), or nothing, on the checked-out main; returns the commit.
function commit(project, message, files = {}) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), text);
    git(project, 'add', '-f', f);
  }
  git(project, 'commit', '-q', '--allow-empty', '-m', message);
  return git(project, 'rev-parse', 'HEAD');
}
const publish = (p, sha, ...tags) => git(p.project, 'push', '-q', '--force', 'origin', `${sha}:refs/heads/main`, ...tags.map((t) => `${sha}:refs/tags/${t}`));
const releaseCommit = (p, of, parent, message) => git(p.project, 'commit-tree', `${of}^{tree}`, '-p', parent, '-m', message);

// DH-1 is delivered before v1.1.0; DH-2 and DH-3 after it. DH-1 and DH-3 are integrated by a commit that changes no file,
// so an older private commit has the same tree and only the newest match gives the right list. The release commits
// `v110` (tagged v1.1.0) and `v120` (origin's main) hold the files of the private commits `dh1` and `dh3`.
function published() {
  const s = setup(3);
  git(s.project, 'checkout', '-q', '-B', 'main', 'origin/main');
  const first = commit(s.project, 'manifest', { 'harness.json': '{ "name": "cut" }\n' });
  git(s.project, 'push', '-q', 'origin', 'main');
  const p = privateRoute(s);
  const state = (rel) => path.relative(p.project, statePath(p.project, rel)).replaceAll('\\', '/');
  commit(p.project, 'work on DH-1', { 'dh1.txt': 'one\n' });
  const dh1 = commit(p.project, 'integrate DH-1');
  const dh2 = commit(p.project, 'integrate DH-2', { 'dh2.txt': 'two\n' });
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'x.txt'), 'x\n');
  commit(p.project, `Activate ${REL}`, {
    [state(`releases/${REL}/x.txt`)]: 'x\n',
    [state(`releases/${REL}/release.json`)]: JSON.stringify({ id: REL, version: '1.2.0', content: treeHash(dir, ['x.txt']) }),
    [state('active.json')]: JSON.stringify({ release: REL, history: [{ release: REL, action: 'activate', at: '2026-02-01T00:00:00.000Z' }] }),
  });
  const dh3 = commit(p.project, 'integrate DH-3');
  git(p.project, 'push', '-q', PRIVATE, 'main');

  const ref = `refs/remotes/${PRIVATE}/hb/backlog`;
  git(p.project, 'fetch', '-q', PRIVATE, `+refs/heads/hb/backlog:${ref}`);
  importCommits(p.project, ref, [dh1, dh2, dh3].map((integrated, i) => {
    const [file, text] = receiptFile(`DH-${i + 1}`, 'direct', 'claude:coord', 1, { route: 'direct', integrated, integration: 'main', range: { base: first, head: integrated } });
    return { files: { [file]: text }, message: `direct DH-${i + 1}` };
  }));
  git(p.project, 'push', '-q', PRIVATE, `${ref}:refs/heads/hb/backlog`);

  const v110 = releaseCommit(p, dh1, first, 'Release v1.1.0');
  const v120 = releaseCommit(p, dh3, v110, 'Release v1.2.0');
  publish(p, v110, 'v1.1.0');
  publish(p, v120);
  return { ...p, dh1, dh3, v110, v120 };
}

// The soak is not under test: an urgent cut skips it, and its reason opens the notes.
const cutOf = (p, sha, opts = {}) => cut(p.project, { commit: sha, now: NOW, urgent: 'test', ...opts });
const passed = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r; };
const notes = (r) => passed(r).notes.replace('Urgent: test\n\n', '');
const warnings = (r) => r.lines.filter((l) => l.startsWith('warning:'));
const TASKS = '- DH-2 Task 2\n- DH-3 Task 3';

describe('hb cut of a release commit', () => {
  test('a release commit gets the notes of the private commit with its files', () => {
    const p = published();
    const r = cutOf(p, p.v120);
    assert.equal(notes(r), `Delivered since v1.1.0:\n${TASKS}`);
    assert.deepEqual(warnings(r), []);
    assert.ok(r.lines.includes(`git tag -a v1.2.0 ${p.v120} -m v1.2.0`), 'the tag names the public commit');
    for (const since of [p.dh1, p.v110]) assert.equal(notes(cutOf(p, p.v120, { since })), `Delivered since ${since}:\n${TASKS}`);
    // Published with its private history, the named commit counts as it is; only the start is a release commit.
    assert.equal(privateMain(p), p.dh3);
    publish(p, p.dh3);
    assert.equal(notes(cutOf(p, p.dh3)), `Delivered since v1.1.0:\n${TASKS}`);
  });

  test('without a private commit with the same files hb asks for the start and warns for the end', () => {
    const p = published();
    const none = execFileSync('git', ['mktree'], { cwd: p.project, input: '', encoding: 'utf8', windowsHide: true }).trim();
    const other = git(p.project, 'commit-tree', none, '-m', 'other files');
    git(p.project, 'push', '-q', 'origin', `${other}:refs/tags/v1.1.5`);
    const refused = cutOf(p, p.v120);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.causes.length, 1, JSON.stringify(refused));
    assert.match(refused.causes[0], /v1\.1\.5 .*--since <commit-or-tag>/);
    assert.equal(notes(cutOf(p, p.v120, { since: p.dh1 })), `Delivered since ${p.dh1}:\n${TASKS}`, 'the start it asks for is taken');

    // A release commit that leaves a file out.
    git(p.project, 'checkout', '-q', '--detach', p.v120);
    git(p.project, 'rm', '-q', 'dh2.txt');
    const less = commit(p.project, 'Release v1.2.0 without a file');
    publish(p, less);
    const warned = cutOf(p, less, { since: p.v110 });
    assert.equal(notes(warned), `Delivered since ${p.v110}:\n- no task`);
    assert.equal(warnings(warned).length, 1, warned.lines?.join('\n'));
    assert.ok(warnings(warned)[0].includes(less.slice(0, 12)), warnings(warned)[0]);
  });
});
