// DH-2584: a project folder that was moved keeps its run history. Its older engine homes still register it under the old
// folder, so they answer its run list for every project of that home, or for a newer registration alone. hb reads such a
// home's whole list and its project list, keeps the runs whose registration leads to this checkout's repository, and
// refuses, naming the home, the reason and what to do, where it cannot tell.
//
// Fake engines: this Node executable placed in the tool store per version, with a --require shim that answers `workflow
// runs`, `workflow runs --all` and `project list --json` from home-<version>.json as Archon does: a list limited to the
// home's registration of the folder, every run with `scopeFallback` when it has none, and `--limit` applied after `total`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { activeRelease } from '../src/archon.mjs';
import { updateCostRecord } from '../src/run-costs.mjs';
import { otherEngineTaskRows } from '../src/run-prepare.mjs';
import { allRunsListing, engineListings, forgetSavedListing, runsReader } from '../src/run-listings.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { brief, defaultArchon, prefetchedArchon, runList } from '../src/brief.mjs';
import { listedRow, ownRuns } from '../src/own-runs.mjs';
import { listRuns, pumpStartResult } from '../src/pump.mjs';
import { INVENTORY_REFUSAL, repositoryOf, taskLaunchInventory } from '../src/task-launch.mjs';
import { HARNESS_GITIGNORE, treeHash, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);
const OLD = '0.14.0', NEW = '0.17.1';

const SHIM = `const fs = require('fs'), path = require('path');
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const version = (/[\\\\/]tools[\\\\/]archon[\\\\/]([^\\\\/]+)[\\\\/]/.exec(process.execPath) || [])[1];
  const root = process.env.MP_ROOT;
  const argv = [path.basename(process.argv[1] || '')].concat(process.argv.slice(2));
  fs.appendFileSync(path.join(root, 'argv-' + version), JSON.stringify(argv) + '\\n');
  const home = JSON.parse(fs.readFileSync(path.join(root, 'home-' + version + '.json'), 'utf8'));
  const out = (data) => { fs.writeFileSync(1, JSON.stringify(data)); process.exit(0); };
  if (argv[0] === 'project' && argv[1] === 'list' && argv.includes('--json') && home.projects) out({ projects: home.projects });
  if (argv[0] === 'workflow' && argv[1] === 'runs' && argv.includes('--json') && home.runs) {
    const all = argv.includes('--all');
    const rows = all || !home.scope ? home.runs : home.runs.filter((r) => r.codebase_id === home.scope);
    const limit = Number(argv[argv.indexOf('--limit') + 1]);
    const listed = home.endless ? Array.from({ length: limit }, (_, i) => ({ id: 'run-' + i })) : rows.slice(0, limit);
    out({ runs: listed, total: home.noTotal ? undefined : home.total ?? rows.length, scopeFallback: !all && !home.scope });
  }
  process.exit(1);
}
`;

const previous = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, MP_ROOT: process.env.MP_ROOT };
const root = fs.mkdtempSync(path.join(TEST_TMP, 'moved-project-'));
const base = path.join(root, 'archon-base');
const project = path.join(root, 'new-place');
const before = path.join(root, 'old-place');
const other = path.join(root, 'neighbour');
const state = path.join(project, '.harness');
const release = (version) => `project-${version}`;

process.env.HB_HOME = path.join(root, 'hb-home');
process.env.ARCHON_HOME = base;
process.env.MP_ROOT = root;
writeFile(path.join(root, 'shim.cjs'), SHIM);
process.env.NODE_OPTIONS = `${previous.NODE_OPTIONS ?? ''} --require=${JSON.stringify(path.join(root, 'shim.cjs'))}`.trim();
for (const dir of [project, other]) execFileSync('git', ['init', '-q', dir], { windowsHide: true });
fs.symlinkSync(project, before, 'junction');
fs.mkdirSync(engineHome(NEW, { ARCHON_HOME: base }), { recursive: true });
fs.mkdirSync(path.join(base, 'workspaces/owner/repo/artifacts/runs'), { recursive: true });
for (const v of [OLD, NEW]) {
  placeStandIn(path.join(root, 'hb-home/.dev-harness/tools/archon', v, EXE));
  const dir = path.join(state, 'releases', release(v));
  fs.mkdirSync(dir, { recursive: true });
  const archon = { version: v, bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: 'unused', sha256: 'x' } } };
  writeJson(path.join(dir, 'release.json'), { id: release(v), content: treeHash(dir, []), gates: {}, tools: { archon }, archon: { provider: 'claude' }, components: { archon: { enabled: true } } });
}
writeJson(path.join(state, 'ledger.json'), { files: {}, preexisting: {}, reused: {} });
writeFile(path.join(state, '.gitignore'), HARNESS_GITIGNORE);
writeFile(path.join(project, 'docs/costs.md'), '| **Total** | 42 |\n');

after(() => {
  for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  removeFolder(root);
});

const run = (id, codebase, { status = 'completed', at = '2026-01-02T10:00:00.000Z', folder = before } = {}) => ({
  id, codebase_id: codebase, workflow_name: 'hornbook-task', status, user_message: `Backlog task DH-7 (version abc): ${id}`,
  started_at: at, completed_at: status === 'completed' ? '2026-01-02T11:00:00.000Z' : null, working_path: path.join(root, 'gone', id),
  metadata: { total_tokens_in: 5, total_tokens_out: 1, total_cost_usd: 1, workflow_source: { origin: folder } },
});
const theirs = (id, extra) => run(id, 'cb-theirs', { folder: other, ...extra });
const PROJECTS = [
  { id: 'cb-before', name: 'mine', default_cwd: before },
  { id: 'cb-theirs', name: 'theirs', default_cwd: other },
  { id: 'cb-gone', name: 'gone', default_cwd: path.join(root, 'deleted-place') },
];
const NOW_RUN = run('run-now', 'cb-now', { at: '2026-01-05T10:00:00.000Z', folder: project });
const setHome = (version, home) => writeJson(path.join(root, `home-${version}.json`), home);
const oldHome = (home = {}) => setHome(OLD, { scope: null, runs: [run('run-early', 'cb-before'), theirs('run-theirs')], projects: PROJECTS, ...home });
const calls = (version) => { try { return fs.readFileSync(path.join(root, `argv-${version}`), 'utf8').trim().split('\n').length; } catch { return 0; } };

const nothingSaved = () => { for (const name of fs.readdirSync(state)) if (name.startsWith('engine-listings')) fs.rmSync(path.join(state, name)); };

// Each case starts from the same project: its history names the older engine, nothing is saved, both homes answer.
beforeEach(() => {
  writeJson(path.join(state, 'active.json'), { release: release(NEW), history: [{ release: release(OLD) }] });
  nothingSaved();
  setHome(NEW, { scope: 'cb-now', runs: [NOW_RUN], projects: [{ id: 'cb-now', name: 'mine', default_cwd: project }] });
  oldHome();
});

const ids = (rows) => rows.map((r) => r.id).sort();
// The list hb deliver reads before it claims or launches, and the lists of the overview's two clients.
const deliveryRuns = () => taskLaunchInventory(project, 'DH-7', runsReader, { scopedOnly: true });
const overviewRuns = () => runList(defaultArchon(project, 1000));
const messageOf = (fn) => { try { fn(); } catch (e) { return e.message; } return 'no refusal'; };

test('moved project: delivery works and the overview lists the earlier runs', () => {
  oldHome({ runs: [run('run-early-2', 'cb-before'), theirs('run-theirs', { status: 'running' }), run('run-early', 'cb-before'), run('run-lost', 'cb-unlisted'), run('run-nobody', null)] });
  const mine = ['run-early', 'run-early-2', 'run-now'];
  assert.equal(messageOf(deliveryRuns), 'no refusal');
  assert.deepEqual(ids(deliveryRuns()), mine);
  assert.deepEqual(ids(overviewRuns()), mine);
  assert.deepEqual(ids(runList(prefetchedArchon(project))), mine);
  const overview = brief(project, { fetch: false });
  assert.deepEqual((overview.runs.toRecord.entries ?? overview.runs.toRecord).filter((r) => r.kind === 'run').map((r) => r.run).sort(), mine);
});

test('two registrations: runs of the earlier registration are listed beside the newer one', () => {
  const crowd = Array.from({ length: 1200 }, (_, i) => theirs(`run-theirs-${i}`));
  oldHome({
    scope: 'cb-after',
    runs: [run('run-later', 'cb-after'), run('run-unplaced', 'cb-gone', { status: 'paused' }), ...crowd, run('run-early', 'cb-before')],
    projects: [...PROJECTS, { id: 'cb-after', name: 'mine again', default_cwd: project }],
  });
  const mine = ['run-early', 'run-later', 'run-now'];
  assert.deepEqual(ids(overviewRuns()), mine);
  assert.deepEqual(ids(deliveryRuns()), mine);
  const { runs, total } = runsReader(project, ['workflow', 'runs', '--limit', '1']);
  assert.deepEqual([ids(runs), total], [['run-later', 'run-now'], 3], 'the limit is applied to the runs that are ours, and the total counts them');
});

test('still refused: the message names the home, the reason and what to do', () => {
  const placed = [run('run-early', 'cb-before'), theirs('run-theirs')];
  const stuck = (codebase) => ({ runs: [...placed, run('run-stuck', codebase, { status: 'running' })] });
  const end = [/run-stuck/, /workflow abandon run-stuck/, /removes the run's worktree with any uncommitted files/];
  for (const [name, home, expected] of [
    ['a short list', { total: 5 }, [/listed 2 of 5 runs/, /try again/]],
    ['an unreadable run list', { runs: null }, [/could not list its runs/, /try again/]],
    ['an unreadable project list', { projects: null }, [/could not list its projects/, /try again/]],
    ['an unfinished run that names no project', stuck(null), end],
    ['an unfinished run of a project the home does not list', stuck('cb-unlisted'), end],
    ['an unfinished run of a project whose folder is gone', stuck('cb-gone'), end],
  ]) {
    oldHome(home);
    const { runs: { active }, spend } = brief(project, { fetch: false });
    for (const [reader, message] of [['deliver', messageOf(deliveryRuns)], ['brief', String(active.unavailable)]]) {
      for (const part of [base, ...expected]) {
        assert.ok(typeof part === 'string' ? message.includes(part) : part.test(message), `${name}, ${reader}: ${part} is missing from: ${message}`);
      }
      assert.doesNotMatch(message, /first run registers|\n/, `${name}, ${reader}`);
      assert.ok(!message.includes(other) && !message.includes('theirs'), `${name}, ${reader} names another project: ${message}`);
    }
    assert.ok(messageOf(deliveryRuns).startsWith(INVENTORY_REFUSAL), name);
    assert.equal(active.fix, undefined, `${name}: the overview suggests no first run`);
    assert.ok(spend.today.unavailable, `${name}: the day's spend is unavailable with the list`);
  }
});

test('a project the engine in use does not know yet: its runs are placed as in an older home', () => {
  const home = engineHome(NEW, { ARCHON_HOME: base });
  const without = PROJECTS.filter((p) => p.id !== 'cb-before');
  const inUse = (runs, more = {}) => setHome(NEW, { scope: null, runs, projects: without, ...more });
  const COMMANDS = [['hb task direct', () => listRuns(project), "Archon's run list for this project is incomplete"], ['hb deliver', deliveryRuns, INVENTORY_REFUSAL]];
  // The stand-in home has no database whose change would end a saved list, so each home below starts unsaved.
  const lists = (expected, why) => {
    nothingSaved();
    for (const [command, read] of COMMANDS) {
      assert.equal(messageOf(read), 'no refusal', `${why}, ${command}`);
      assert.deepEqual(ids(read()), expected, `${why}, ${command}`);
    }
  };
  oldHome({ runs: [], projects: [] });
  inUse([]);
  lists([], 'an empty home');
  inUse([theirs('run-theirs', { status: 'running' })]);
  lists([], "a home with only another project's running run");
  inUse([theirs('run-theirs', { status: 'running' }), run('run-mine', 'cb-before', { status: 'paused' })], { projects: PROJECTS });
  lists(['run-mine'], "a paused run registered under the project's earlier folder");
  inUse([]);
  oldHome({ runs: [run('run-early', 'cb-before', { status: 'running' })] });
  lists(['run-early'], 'an empty home in use beside an older one with a running run');

  oldHome({ runs: [], projects: [] });
  const stuck = run('run-stuck', 'cb-gone', { status: 'running' });
  inUse([stuck]);
  for (const [command, read, first] of COMMANDS) {
    const message = messageOf(read);
    assert.ok(message.startsWith(first), `${command}: ${message}`);
    for (const part of [home, 'run-stuck', 'hb run hornbook-selftest --as <you>', 'no AI model']) assert.ok(message.includes(part), `${command}: ${part} is missing from: ${message}`);
    assert.doesNotMatch(message.replaceAll(home, ''), /older|abandon|\n/, command);
  }
  // A first run registers the project, and the home then answers for it alone.
  inUse([stuck, NOW_RUN], { scope: 'cb-now', projects: [...without, { id: 'cb-now', name: 'mine', default_cwd: project }] });
  lists(['run-now'], 'once the home knows the project');

  inUse([theirs('run-theirs')], { total: 5 });
  for (const [command, read, first] of COMMANDS) {
    const message = messageOf(read);
    assert.ok(message.startsWith(first) && message.includes(home) && message.includes('listed 1 of 5 runs; try again'), `${command}: ${message}`);
  }
  const saved = path.join(state, 'engine-listings.json.whole');
  assert.ok(!fs.existsSync(saved) || !(home in JSON.parse(fs.readFileSync(saved, 'utf8'))), 'the list of the engine in use is always read live');
});

test('a home that gives no total: a full answer is read again with a larger limit, and refused when it stays full', () => {
  const limits = (from) => fs.readFileSync(path.join(root, `argv-${OLD}`), 'utf8').trim().split('\n').slice(from).map((line) => JSON.parse(line))
    .filter((argv) => argv.includes('--all')).map((argv) => Number(argv[argv.indexOf('--limit') + 1]));
  for (const [others, expected] of [[998, [1000]], [999, [1000, 10000]], [1200, [1000, 10000]]]) {
    nothingSaved();
    const from = calls(OLD);
    oldHome({ noTotal: true, runs: [...Array.from({ length: others }, (_, i) => theirs(`run-theirs-${i}`)), run('run-early', 'cb-before')] });
    assert.deepEqual(ids(allRunsListing(project).runs), ['run-early', 'run-now'], `${others + 1} runs`);
    assert.deepEqual(limits(from), expected, `the limits asked for with ${others + 1} runs`);
  }
  nothingSaved();
  oldHome({ noTotal: true, endless: true });
  assert.match(allRunsListing(project).refused ?? 'no refusal', /listed 100000 of an unknown number of runs; try again/);
});

test('cost record: it keeps the earlier runs and gains the new one', () => {
  const record = path.join(project, 'docs/costs.md');
  writeFile(record, '# Costs\n\n<!-- hb:costs:begin -->\n<!-- hb:costs:end -->\n');
  assert.deepEqual(updateCostRecord(project), { updated: 2 });
  setHome(NEW, { scope: 'cb-now', runs: [run('new-run', 'cb-now', { folder: project }), NOW_RUN], projects: [] });
  assert.deepEqual(updateCostRecord(project), { updated: 3 });
  const text = fs.readFileSync(record, 'utf8');
  for (const id of ['run-early', 'run-now', 'new-run']) assert.ok(text.includes(id.slice(0, 8)), `${id} is missing from:\n${text}`);
  assert.ok(!text.includes('run-theirs'.slice(0, 8)), text);
});

test('a folder renamed without a link: the runs the project\'s own journal names keep their place and their costs', () => {
  const journal = path.join(state, 'runs.jsonl');
  const record = path.join(project, 'docs/costs.md');
  writeFile(record, '# Costs\n\n<!-- hb:costs:begin -->\n<!-- hb:costs:end -->\n');
  writeFile(journal, `${JSON.stringify({ run: 'run-early', workflow: 'hornbook-task' })}\n`);
  oldHome({ runs: [run('run-early', 'cb-before'), run('run-unnamed', 'cb-before'), theirs('run-theirs')] });
  // A linked worktree has the project's state but no journal of its own.
  const linked = path.join(root, 'linked-checkout');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: project, windowsHide: true, stdio: 'ignore' });
  git('commit', '-q', '--allow-empty', '-m', 'first');
  git('worktree', 'add', '-q', '--detach', linked);
  fs.cpSync(state, path.join(linked, '.harness'), { recursive: true, filter: (file) => file !== journal });
  fs.unlinkSync(before);
  try {
    assert.deepEqual(ids(allRunsListing(linked).runs), ['run-early', 'run-now'], 'the main checkout\'s journal counts in a linked worktree');
    assert.deepEqual(ids(allRunsListing(project).runs), ['run-early', 'run-now']);
    assert.deepEqual(updateCostRecord(project), { updated: 2 });
    assert.ok(fs.readFileSync(record, 'utf8').includes('run-early'.slice(0, 8)));
  } finally {
    fs.symlinkSync(project, before, 'junction');
    fs.rmSync(journal);
  }
});

test('an abandoned folder at the old place: its unfinished run stops the list, naming the home and the run', () => {
  const stateOnly = path.join(root, 'state-only');
  const brokenGit = path.join(root, 'broken-git');
  fs.mkdirSync(path.join(stateOnly, '.harness'), { recursive: true });
  writeFile(path.join(brokenGit, '.git'), `gitdir: ${path.join(root, 'nowhere')}\n`);
  // hb's own files under .git, written by a monitor that kept running, make no repository.
  const husk = path.join(root, 'husk');
  fs.mkdirSync(path.join(husk, '.git/hb/agent-pool'), { recursive: true });
  for (const folder of [stateOnly, brokenGit, husk]) {
    nothingSaved();
    oldHome({
      runs: [run('run-early', 'cb-before'), run('run-stuck', 'cb-abandoned', { status: 'running' })],
      projects: [...PROJECTS, { id: 'cb-abandoned', name: 'mine', default_cwd: folder }],
    });
    const message = messageOf(deliveryRuns);
    for (const part of [INVENTORY_REFUSAL, base, 'run-stuck', 'workflow abandon run-stuck']) assert.ok(message.includes(part), `${folder}: ${part} is missing from: ${message}`);
  }
});

// The placing rule in process: registration -> folder -> repository, looked up on disk at each call.
test('a run is placed by the folder its project is registered under, never by a name or its own recorded folder', () => {
  const plain = path.join(root, 'plain-folder');
  const worktree = path.join(root, 'a-worktree');
  fs.mkdirSync(plain, { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: project, windowsHide: true, stdio: 'ignore' });
  git('commit', '-q', '--allow-empty', '-m', 'first');
  git('worktree', 'add', '-q', '--detach', worktree);
  const projects = [['link', before], ['here', project], ['worktree', worktree], ['neighbour', other], ['plain', plain], ['gone', path.join(root, 'deleted-place')], ['nowhere', undefined]]
    .map(([id, folder]) => ({ id, folder }));
  const own = repositoryOf(project);
  const place = (list, scoped = null, extra = {}) => ownRuns({ runs: list, projects, own, scoped, ...extra });
  const each = projects.map(({ id }) => run(`run-${id}`, id, { folder: project }));
  const placed = place(each);
  assert.deepEqual(ids(placed.runs), ['run-here', 'run-link', 'run-worktree'], 'finished runs hb cannot place are left out, whatever folder they record');
  assert.equal(placed.registered, true);
  assert.equal(placed.unplaced, undefined);
  for (const [id, blocks] of [['neighbour', false], ['plain', false], ['gone', true], ['nowhere', true], ['unlisted', true], [undefined, true]]) {
    const open = run('run-open', id, { status: 'paused' });
    assert.equal(place([open]).unplaced?.id, blocks ? 'run-open' : undefined, `an unfinished run of ${id}`);
    assert.equal(place([open], []).unplaced, undefined, `a home that recognises the project: ${id}`);
  }
  assert.deepEqual(ids(place([run('run-listed', undefined)], ['run-listed']).runs), ['run-listed'], 'a run the home lists for this project counts without a registration');
  assert.deepEqual(place(each, null, { own: null }).runs, [], 'without a repository of our own no folder is ours');
});

test('a long history: the ids a home lists for this project are walked once, not once per run', () => {
  const listed = Array.from({ length: 20000 }, (_, i) => run(`run-${i}`, undefined));
  let reads = 0;
  // Every read of the list counts, and the case stops at the first one past a few walks instead of after millions.
  const scoped = new Proxy(listed.map((r) => r.id), {
    get(target, key) {
      reads += 1;
      if (reads > 5 * listed.length) assert.fail(`the listed ids were read more than ${5 * listed.length} times for ${listed.length} runs`);
      return Reflect.get(target, key);
    },
  });
  const placed = ownRuns({ runs: [theirs('run-theirs'), ...listed], projects: [{ id: 'cb-theirs', folder: other }], own: repositoryOf(project), scoped });
  assert.deepEqual(placed.runs, listed);
});

test('a listed row keeps what a list reader uses', () => {
  const row = { ...NOW_RUN, checkout_baseline: { commit: 'c' }, metadata: { ...NOW_RUN.metadata, execution_owner: { pid: 1 }, wait: { kind: 'x' }, terminal_graph: {}, workflow_source: { origin: project, files: ['long'] } } };
  assert.deepEqual(listedRow(row), { ...NOW_RUN, metadata: { ...NOW_RUN.metadata, execution_owner: { pid: 1 }, wait: { kind: 'x' } } });
});

test('an idle older home is read once, and where its folders lead is looked up at every read', () => {
  assert.deepEqual(ids(allRunsListing(project).runs), ['run-early', 'run-now']);
  const read = calls(OLD);
  assert.deepEqual(ids(allRunsListing(project).runs), ['run-early', 'run-now']);
  assert.equal(calls(OLD), read, 'the saved whole list answers');
  assert.equal(execFileSync('git', ['status', '--porcelain', '--', '.harness/engine-listings.json.whole'], { cwd: project, encoding: 'utf8', windowsHide: true }), '', 'git ignores the saved list');
  fs.unlinkSync(before);
  try {
    assert.deepEqual(ids(allRunsListing(project).runs), ['run-now'], 'without the link nothing shows the earlier runs are ours');
  } finally { fs.symlinkSync(project, before, 'junction'); }
  assert.equal(calls(OLD), read);
  // A resume in that home drops its saved list, as it drops the saved listing (DH-1524).
  writeJson(path.join(state, 'active.json'), { release: release(OLD), history: [] });
  forgetSavedListing(project);
  writeJson(path.join(state, 'active.json'), { release: release(NEW), history: [{ release: release(OLD) }] });
  allRunsListing(project);
  assert.ok(calls(OLD) > read, 'the home is read live again');
});

test('a registration of this project is proof that it used the home; a home without any proof adds and stops nothing', () => {
  writeJson(path.join(state, 'active.json'), { release: release(NEW), history: [] });
  const bare = (id, codebase, status) => ({ ...run(id, codebase, { status }), metadata: {} });
  oldHome({ runs: [bare('run-early', 'cb-before'), bare('run-theirs', 'cb-theirs')] });
  assert.deepEqual(ids(allRunsListing(project).runs), ['run-early', 'run-now']);
  const stuck = [bare('run-stuck', 'cb-gone', 'running')];
  nothingSaved();
  oldHome({ runs: stuck });
  assert.match(allRunsListing(project).refused, /run-stuck/);
  nothingSaved();
  oldHome({ runs: stuck, projects: PROJECTS.filter((p) => p.id !== 'cb-before') });
  assert.deepEqual(ids(allRunsListing(project).runs), ['run-now']);
});

// The two guards below pass before and after the change: other readers and the pump's retry see no difference.
test('other readers: every home answers as before after a merged list was read', () => {
  const answers = () => engineListings(project).map(({ home, listing }) => ({ home, listing }));
  const first = answers();
  messageOf(overviewRuns);
  assert.deepEqual(answers(), first);
  assert.deepEqual(ids(first.find((e) => e.home === base).listing.runs), ['run-early', 'run-theirs']);
});

test('pump retry: a launch refused on an older home that cannot be read keeps the exact text the pump compares', () => {
  setHome(OLD, { runs: null });
  const message = messageOf(() => otherEngineTaskRows(project, 'DH-7', activeRelease(project)));
  assert.equal(pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: ${message}\n` }).error, INVENTORY_REFUSAL);
});
