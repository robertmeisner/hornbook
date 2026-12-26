// DH-1653: two checkouts of one project on the hb ui page. A manifest name two named projects share is shown with the
// folder, and on All projects (`/overview`) a backlog two checkouts read is counted once: its Needs you cards, its Done
// rows and the top bar's `N need you`. The views run in-process over fake projects; the identity is read from small git
// repositories under TEST_TMP. No server, network or Archon.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { T0 } from './ui-workflow-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import * as uiProject from '../src/ui-project.mjs';
import { shell } from '../src/ui-shell.mjs';

const { assignKeys } = uiProject;
// Through the namespace, so the file runs before the reader exists and #3 fails on its assertions, not on the import.
const backlogIdentity = (dir) => uiProject.backlogIdentity?.(dir) ?? '';
const text = (html) => html.replace(/<[^>]+>/g, '').trim();
const options = (page) => [...page.match(/<select id="project-switcher"[\s\S]*?<\/select>/)[0].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]);
const frame = (projects) => shell(projects, projects[0], 'overview', '', { views: [OVERVIEW_VIEW], pagePort: 1, running: 0, all: true });

// The projects as resolveProjects gives them, before the page reads them.
const named = () => [
  { dir: path.join(TEST_TMP, 'a', 'notebook'), name: 'notebook', release: 'r', menu: [] },
  { dir: path.join(TEST_TMP, 'b', 'notebook-b'), name: 'notebook', release: 'r', menu: [] },
  { dir: path.join(TEST_TMP, 'c', 'shop'), name: 'shop', release: 'r', menu: [] },
];

// `/overview` over the projects, each titled from its own report items; no runs.
function overview(projects) {
  const ctx = { now: T0, ownRuns: async () => ({ runs: [] }) };
  const read = async (p) => ({ tasks: [...(p.needsYou ?? []), ...(p.done ?? [])].map((t) => ({ id: t.id, title: `Title ${t.id}` })) });
  return OVERVIEW_VIEW.route({ project: projects[0], parts: ['overview'], query: new URLSearchParams(), ctx, projects, read, metrics: async () => { throw new Error('no metrics read expected'); } });
}

// Read projects: the two notebook checkouts read one backlog with the same 10 waiting items and 1 done task.
function readProjects() {
  const projects = named();
  assignKeys(projects);
  const waiting = Array.from({ length: 10 }, (_, i) => ({ id: `DH-${i + 1}`, outcome: 'Acceptance' }));
  Object.assign(projects[0], { ledger: 'l1', backlog: 'root-n url-n', needsYou: waiting, done: [{ id: 'DH-50' }] });
  Object.assign(projects[1], { ledger: 'l1', backlog: 'root-n url-n', needsYou: waiting, done: [{ id: 'DH-50' }] });
  Object.assign(projects[2], { ledger: 'l2', backlog: 'root-s url-s', needsYou: [{ id: 'DH-1', outcome: 'Decision' }, { id: 'DH-2', outcome: 'PO approval' }], done: [] });
  return projects;
}

test('#1 the Project options name a clashing manifest name with its folder and keep their keys', () => {
  const projects = named();
  assignKeys(projects);
  assert.deepEqual(options(frame(projects)).slice(1), [['/p/notebook/overview', 'notebook (notebook)'], ['/p/notebook-2/overview', 'notebook (notebook-b)'], ['/p/shop/overview', 'shop']]);
  assert.deepEqual(projects.map((p) => p.manifestName), ['notebook', 'notebook', 'shop']);
});

test('#1 a clash of folder basenames too names the full folder; a fake with no manifest name keeps its name', () => {
  const projects = [{ dir: path.join(TEST_TMP, 'a', 'app'), name: 'App' }, { dir: path.join(TEST_TMP, 'b', 'app'), name: ' app ' }];
  assignKeys(projects);
  assert.deepEqual(projects.map((p) => p.name), [`App (${projects[0].dir})`, `app (${projects[1].dir})`]);
  const fake = [{ key: 'x', name: 'x' }];
  assert.equal(frame(fake).includes('>x</option>'), true);
});

test('#2 the /overview summary rows name both notebook checkouts by folder', async () => {
  const projects = named();
  assignKeys(projects);
  const body = await overview(projects);
  const rows = [...body.matchAll(/<a class="ov-project" href="[^"]*">([^<]*)<\/a>/g)].map((m) => text(m[1]));
  assert.deepEqual(rows, ['notebook (notebook)', 'notebook (notebook-b)', 'shop']);
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString().trim();

test('#3 two clones of one bare repository share a non-empty identity; a clone pushed to another remote gets another', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'identity-'));
  const at = (name) => path.join(root, name);
  git(root, 'init', '-q', 'seed');
  git(at('seed'), 'checkout', '-q', '-b', 'hb/backlog');
  git(at('seed'), 'commit', '-q', '--allow-empty', '-m', 'Create the backlog');
  git(root, 'clone', '-q', '--bare', 'seed', 'one.git');
  git(root, 'init', '-q', '--bare', 'two.git');
  for (const name of ['c1', 'c2', 'c3']) git(root, 'clone', '-q', at('one.git'), name);
  git(at('c3'), 'push', '-q', at('two.git'), 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog');
  git(at('c3'), 'remote', 'set-url', 'origin', at('two.git'));
  git(at('c3'), 'fetch', '-q', 'origin');
  const [one, two, three] = ['c1', 'c2', 'c3'].map((name) => backlogIdentity(at(name)));
  assert.ok(one, 'the first clone has an identity');
  assert.equal(two, one, 'the second clone of the same remote has the same one');
  assert.ok(three, 'the clone on another remote has an identity');
  assert.notEqual(three, one, 'another remote, another identity, though the root commit is the same');
  assert.equal(backlogIdentity(at('seed')), '', 'no remote: an empty identity');
});

test('#4 /overview counts a backlog two checkouts read once: 12 Needs you cards and 1 notebook Done row', async () => {
  const body = await overview(readProjects());
  const cards = [...body.matchAll(/<li class="ov-card attention"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.equal(cards.length, 12);
  assert.equal(cards.filter((c) => c.includes('href="/p/notebook/task/')).length, 10, 'the first checkout links its own task pages');
  assert.equal(cards.filter((c) => c.includes('href="/p/notebook-2/task/')).length, 0);
  const done = body.slice(body.indexOf('id="done"'));
  assert.equal((done.match(/href="\/p\/notebook(-2)?\/task\/DH-50"/g) ?? []).length, 1, 'one notebook Done row');
  assert.match(done, /<h2>Done, last 24 hours <span class="badge">1<\/span><\/h2>/);
});

test('#4 an empty identity is counted on its own', async () => {
  const projects = readProjects();
  projects[1].backlog = '';
  projects[0].backlog = '';
  const cards = (await overview(projects)).match(/<li class="ov-card attention"[^>]*>/g);
  assert.equal(cards.length, 22);
});

test('#5 the /overview top bar counts the shared backlog once: 12 need you', () => {
  assert.equal(/<span class="counter amber">([^<]*)<\/span>/.exec(frame(readProjects()))?.[1], '12 need you');
});
