// DH-506: a project that has never used Hornbook gets one `no harness yet` block from `hb brief` and one `hb:` line
// from every `hb task` command, instead of a wall of `unavailable:` parts and an instruction to edit a file that does
// not exist. Each test builds its own throwaway git repository; nothing here starts Archon, a model or the network.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { git, setup } from './backlog-helpers.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { statePath, stateRel } from '../src/names.mjs';
import { guideText } from './guide-text.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hb = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_OLD_NAMES_NOTICED: '1' } });
// The route the task criteria require, word for word: the file, one stage per heading, and the actor its writes need.
// It writes people into roles, so the person runs it as themselves (the role rule); an agent shows the line.
const IMPORT = 'hb task migrate <file> --stage <ID>=<status> ... --po <po> --coordinator <coordinator> --as human:<name>';
const PART_HEADINGS = ['release', 'runs in progress', 'runs to record', 'task branches on another release', 'backlog', 'changed', 'spend', 'rules'];

// One commit, optionally pushed to a bare origin; no harness.json, .hornbook/active.json or .hornbook/bin/task.mjs.
function freshRepo({ origin = false } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-no-harness-'));
  const project = path.join(root, 'p');
  let remote = null;
  if (origin) {
    remote = path.join(root, 'remote.git');
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(root, 'clone', '-q', remote, project);
  } else {
    git(root, 'init', '-q', '-b', 'main', project);
  }
  git(project, 'config', 'user.name', 'tester');
  git(project, 'config', 'user.email', 'tester@example.com');
  git(project, 'config', 'maintenance.auto', 'false');
  fs.writeFileSync(path.join(project, 'app.txt'), 'v1\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'init');
  if (origin) git(project, 'push', '-q', 'origin', 'main');
  return { root, remote, project };
}

// The forwarder refuses a script that differs from the active release; this ledger makes the copied files its own.
function writeInstallLedger(project) {
  const dir = statePath(project, 'bin');
  const files = Object.fromEntries(walk(dir).map((rel) => [stateRel(project, `bin/${rel}`), hashFile(path.join(dir, rel))]));
  fs.writeFileSync(statePath(project, 'ledger.json'), JSON.stringify({ files, preexisting: {}, reused: {} }));
}

const briefTextOf = (project, ...extra) => {
  const res = hb('brief', '--project', project, ...extra);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  return res.stdout;
};

// The block: one heading, no part output, the setup route and the one-time import.
function assertBlock(text) {
  const lines = text.trimEnd().split('\n');
  assert.equal(lines[0], 'no harness yet');
  assert.equal(text.split('no harness yet').length - 1, 1);
  assert.doesNotMatch(text, /unavailable:/);
  for (const heading of PART_HEADINGS) assert.doesNotMatch(text, new RegExp(`(?:^|\\n)${heading}(?:\\n|$)`), heading);
  assert.ok(text.indexOf('hb init') >= 0 && text.indexOf('hb init') < text.indexOf('hb apply'), 'hb init, then hb apply');
  assert.match(text, /--local-remote if there is no origin/);
  assert.match(text, /a non-empty backlog\/ folder is moved aside before hb apply \(it is not imported\)/);
  assert.ok(text.includes(IMPORT), IMPORT);
}

describe('hb brief: a project with no harness yet', () => {
  test('prints one onboarding block and no per-part output', () => {
    const { project } = freshRepo();
    assertBlock(briefTextOf(project));
    assert.equal(fs.existsSync(path.join(project, '.git/hb')), false);
  });

  test('--json is one { noHarness, text } object with the same block, with and without --no-fetch', () => {
    const { project } = freshRepo();
    const plain = briefTextOf(project);
    assertBlock(plain);
    for (const extra of [['--no-fetch'], []]) {
      const res = hb('brief', '--project', project, '--json', ...extra);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stderr, '');
      const data = JSON.parse(res.stdout);
      assert.deepEqual(Object.keys(data).sort(), ['noHarness', 'text']);
      assert.equal(data.noHarness, true);
      assert.equal(data.text, plain.trimEnd());
      assert.doesNotMatch(JSON.stringify(data), /unavailable/);
    }
    assert.equal(fs.existsSync(path.join(project, '.git/hb')), false);
  });

  test('returns before the fetch: a moved origin/main stays where it was', () => {
    const { root, remote, project } = freshRepo({ origin: true });
    const writer = path.join(root, 'writer');
    git(root, 'clone', '-q', remote, writer);
    git(writer, 'config', 'user.name', 'tester');
    git(writer, 'config', 'user.email', 'tester@example.com');
    fs.appendFileSync(path.join(writer, 'app.txt'), 'v2\n');
    git(writer, 'add', '-A');
    git(writer, 'commit', '-qm', 'move origin');
    git(writer, 'push', '-q', 'origin', 'main');
    const before = git(project, 'rev-parse', 'origin/main');
    assert.notEqual(before, git(remote, 'rev-parse', 'refs/heads/main'));
    assertBlock(briefTextOf(project));
    assert.equal(git(project, 'rev-parse', 'origin/main'), before);
    assert.equal(fs.existsSync(path.join(project, '.git/hb')), false);
  });

  test('every hb task command exits 1 with the same one-line route', () => {
    const { project } = freshRepo();
    const [, setupLine, backlogLine] = briefTextOf(project).trimEnd().split('\n').map((line) => line.trim());
    for (const command of ['next', 'list']) {
      const res = hb('task', command, '--project', project);
      assert.equal(res.status, 1, command);
      assert.equal(res.stdout, '');
      const line = res.stderr.trimEnd();
      assert.equal(line.split('\n').length, 1, line);
      assert.equal(line, `hb: this project has no harness yet; ${setupLine}; ${backlogLine}`);
      assert.ok(line.indexOf('hb init') < line.indexOf('hb apply') && line.indexOf('hb apply') < line.indexOf('hb task migrate'), line);
      assert.ok(line.includes(IMPORT), line);
      assert.doesNotMatch(line, /add it to harness\.json/);
    }
  });

  test('the printed import form runs with --dry-run against a ledger', () => {
    const { project: printed } = freshRepo();
    const form = briefTextOf(printed).split('\n').find((line) => line.includes('hb task migrate'));
    const runnable = form.slice(form.indexOf('hb task migrate ')).trimEnd();
    assert.equal(runnable, IMPORT);
    assert.match(form, /the person then imports a Markdown task list one time, as themselves/);
    // The placeholders are replaced; the ... stands for the further --stage pairs a multi-heading file needs.
    const args = runnable.split(' ').slice(2).map((token) => ({
      '<file>': 'sample.md', '<ID>=<status>': 'XX-1=DONE', '<po>': 'human:robert', '<coordinator>': 'claude:coord', 'human:<name>': 'human:robert',
    })[token] ?? token);
    const p = setup(0);
    writeInstallLedger(p.project);
    fs.writeFileSync(path.join(p.project, 'sample.md'), '## XX-1: One\n\n**Outcome:** first\n');
    const res = hb('task', ...args, '--project', p.project, '--dry-run');
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /dry run: would write \d+ file\(s\)/);
    assert.match(res.stdout, /tasks\/xx-1 - One\.md/);
  });
});

test('README and docs/guide.md name the same block, route and JSON shape', () => {
  for (const file of ['docs/readme-reference.md', 'docs/guide.md']) {
    const text = file === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.ok(text.includes('no harness yet'), file);
    assert.ok(text.includes('--local-remote'), file);
    assert.ok(text.includes(IMPORT), file);
    assert.ok(text.includes('{ "noHarness": true, "text": "<the block>" }'), file);
    assert.match(text, /non-empty `backlog\/` folder, move that folder aside before `hb apply`/, file);
  }
});

describe('hb: projects that have part of a harness keep their old output', () => {
  test('harness.json without an active release keeps the per-part output, and its task line names hb apply', () => {
    const { project } = freshRepo();
    fs.writeFileSync(path.join(project, 'harness.json'), '{"name":"clerk","version":"0.1.0","extends":"hb:default","checks":{"test":"true"}}\n');
    const text = briefTextOf(project, '--no-fetch');
    assert.doesNotMatch(text, /no harness yet/);
    assert.match(text, /^release\nunavailable: no active harness in this project$/m);
    assert.match(text, /unavailable: no backlog in this project/);
    for (const heading of PART_HEADINGS.filter((h) => h !== 'backlog')) assert.match(text, new RegExp(`(?:^|\\n)${heading}(?:\\n|$)`), heading);
    const next = hb('task', 'next', '--project', project);
    assert.equal(next.status, 1);
    assert.equal(next.stdout, '');
    assert.equal(next.stderr.trimEnd(), 'hb: no active release in this project; run hb apply first');
  });

  test('without an active release doctor, start and task all name hb apply', () => {
    const { project } = freshRepo();
    const lastLine = (res) => { assert.equal(res.status, 0, res.stderr); return res.stdout.trimEnd().split('\n').at(-1); };
    assert.equal(lastLine(hb('doctor', '--project', project)), 'next: hb start --as <host>:<name>', 'without a manifest hb start explains the setup');
    // sonnet-only: without it doctor ends with its question about Codex where Codex is not signed in.
    fs.writeFileSync(path.join(project, 'hornbook.json'), '{"name":"clerk","version":"0.1.0","extends":"hb:default","modelSet":"sonnet-only","checks":{"test":"true"}}\n');
    assert.equal(lastLine(hb('doctor', '--project', project)), 'next: hb apply --as <host>:<name>');
    const refusals = () => [['start', '--as', 'claude:coord'], ['task', 'next']].map((args) => {
      const res = hb(...args, '--project', project);
      assert.equal(res.status, 1, args[0]);
      return res.stderr.trimEnd();
    });
    for (const line of refusals()) assert.equal(line, 'hb: no active release in this project; run hb apply first');
    fs.mkdirSync(statePath(project, '.'), { recursive: true });
    fs.writeFileSync(statePath(project, 'active.json'), '{"release":"clerk-0.1.0"}\n');
    for (const line of refusals()) assert.match(line, /this project has no backlog component; add it to hornbook\.json and activate$/);
  });

  test('the task script without a manifest or active release keeps its parts and the drift refusal', () => {
    const { project } = setup(0);
    assert.equal(fs.existsSync(path.join(project, 'harness.json')), false);
    assert.equal(fs.existsSync(statePath(project, 'active.json')), false);
    assert.equal(fs.existsSync(statePath(project, 'ledger.json')), false);
    const text = briefTextOf(project, '--no-fetch');
    assert.doesNotMatch(text, /no harness yet/);
    assert.match(text, /^release\nunavailable: no active harness in this project$/m);
    assert.match(text, /^backlog$/m);
    const next = hb('task', 'next', '--project', project);
    assert.equal(next.status, 1);
    assert.match(next.stderr, /^hb: the task script differs from the active release:/);
    assert.doesNotMatch(next.stderr, /no harness yet/);
  });
});
