// Fixtures of the Fun mode tests (DH-2888); not a test file. A page server over fixture projects whose clock, run list,
// task list and report are given by the test, and a writer of the files Fun mode watches: run logs, the run journal, the
// open landing with its test lists, the reports of another system, and the backlog's own branch. No Archon, no model, no network.
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { importCommits, setup } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, readyUrl, startUi } from './ui-page-helpers.mjs';
import { runObject } from './ui-workflow-helpers.mjs';
import { takeWorlds } from '../src/added-worlds.mjs';
import { savePreview } from '../src/clean-preview.mjs';
import { statePath } from '../src/names.mjs';
import { writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

export const T = Date.parse('2026-12-20T10:00:00.000Z');
const MIN = 60000;
export const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const row = (id, title, stage, more = {}) => ({ id, title, stage, priority: 'medium', claimant: null, ...more });

// The words of drawn HTML, and of the link with the key `key` in it: where it leads and what it says; {} when it is not there.
export const said = (html) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/[\s\u00a0]+/g, ' ').replace(/ ([,.;:])/g, '$1').trim();
export function thingIn(html, key) {
  const [, before, inner] = [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].find(([, attributes]) => attributes.includes(`data-key="${key}"`)) ?? [];
  return before === undefined ? {} : { href: /href="([^"]*)"/.exec(before)[1].replaceAll('&amp;', '&'), says: said(inner) };
}
// One part of Live, or '' where it is not drawn.
export const partOf = (html, name) => new RegExp(`<section class="fun-part part-${name}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';

export function clock(start = T) {
  let at = start;
  return { now: () => new Date(at), ms: () => at, iso: (minutesAgo = 0) => new Date(at - minutesAgo * MIN).toISOString(), forward: (seconds) => { at += seconds * 1000; } };
}

// What one project has on record. `runs` is what Archon's run list answers, `error` makes that list unreadable.
export function project(name, time, { tasks = [], needsYou = [], waiting, done = [], history = [] } = {}) {
  const dir = install(setup(0), { name });
  const root = path.join(path.dirname(dir), `${name}-workspace`);
  const write = (file, text, append) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (append) fs.appendFileSync(file, text); else fs.writeFileSync(file, text);
    fs.utimesSync(file, time.now(), time.now());
  };
  const p = {
    name, dir, tasks, needsYou, waiting, done, history, claims: [], runs: [], error: null,
    log: (n, ...lines) => write(path.join(root, 'logs', `${ID(n)}.jsonl`), lines.map((l) => `${JSON.stringify({ workflow_id: ID(n), ts: time.iso(), ...l })}\n`).join(''), true),
    journal: (...rows) => write(statePath(dir, 'runs.jsonl'), rows.map((r) => `${typeof r === 'string' ? r : JSON.stringify(r)}\n`).join(''), true),
    // A run at work: its launch in the journal, its row in the run list and the steps of its log.
    work: (n, task, { minutes = 10, workflow = 'hornbook-task', listed = true, steps = ['implement'] } = {}) => {
      p.journal({ launch: `l-${n}`, run: ID(n), workflow, task, at: time.iso(minutes) });
      const row = { ...runObject({ id: ID(n), workflow, status: 'running', origin: dir, codebase: { id: 'cb1' }, message: `Backlog task ${task} (version abc): Task` }), started_at: time.iso(minutes), transcript_path: path.join(root, 'logs', `${ID(n)}.jsonl`) };
      if (listed) p.runs.push(row);
      steps.forEach((step, i) => p.log(n, ...(i ? [{ type: 'node_complete', step: steps[i - 1] }] : []), { type: 'node_start', step, ts: time.iso(Math.max(0, minutes - 1)) }));
    },
    end: (n, verdict = 'passed') => p.journal({ run: ID(n), workflow: 'hornbook-task', verdict, artifacts: path.join(root, 'artifacts', 'runs', ID(n)), at: time.iso() }),
    // DH-2959: a run that has ended, with the record a page reads its start, its steps and its reason from; `by` cancelled it.
    ran: (n, task, { verdict = 'passed', workflow = 'hornbook-task', from = 60, ago = 30, why = null, by = null } = {}) => {
      const artifacts = path.join(root, 'artifacts', 'runs', ID(n));
      write(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: ID(n), workflow, verdict, startedAt: time.iso(from), completedAt: time.iso(ago), gates: {}, nodes: { implement: 'completed', checks: why ? 'failed' : 'completed' }, ...(why && { nodeErrors: { checks: why } }) }));
      p.journal({ launch: `l-${n}`, run: ID(n), workflow, task, at: time.iso(from) }, { run: ID(n), workflow, verdict, artifacts, at: time.iso(ago), ...(by && { cancelledBy: by }) });
    },
    // The picture that run `n` of `task` left as a result, as its manifest names it.
    picture: (n, task) => {
      const base = `hb-deliverables/${task}/${ID(n)}`, name = 'look.png';
      write(path.join(dir, base, 'manifest.json'), JSON.stringify({ task, run: ID(n), status: 'complete', items: [{ path: name, location: `${base}/files/${name}`, preview: true, source: 'artifact', status: 'preserved', sha256: 'a'.repeat(64) }] }));
    },
    // A saved estimate of the space of its worktrees, `hours` old.
    estimate: (hours, estimates) => {
      savePreview(dir, estimates);
      const file = statePath(dir, 'retrospective/clean-preview.json');
      write(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), capturedAt: time.ms() - hours * 60 * MIN }));
    },
    // The project is a second checkout of the backlog of `first`.
    sameBacklog: (first) => {
      const git = (at, ...args) => execFileSync('git', args, { cwd: at, encoding: 'utf8', windowsHide: true }).trim();
      git(dir, 'remote', 'set-url', 'origin', git(first.dir, 'remote', 'get-url', 'origin'));
    },
    // The open landing `id` at its check, which another live process (the test's parent) runs.
    landing: (id, tasks, { minutes = 5, commands = [{ name: 'test', tier: 'full', at: time.iso(4) }], ...more } = {}) => write(statePath(dir, 'integration/lane/current.json'), JSON.stringify({
      id, integration: 'main', at: time.iso(minutes), steps: tasks.map((task) => ({ task, merge: 'a'.repeat(40), samePatch: true })),
      checking: { head: 'a'.repeat(40), pid: process.ppid, at: time.iso(4), timing: { setupAt: time.iso(4), queuedAt: time.iso(4), runningAt: time.iso(4) }, commands }, ...more,
    })),
    results: (id, name, list) => write(statePath(dir, 'integration/host-checks', id, name), JSON.stringify(Object.entries(list).map(([test, status]) => ({ id: test, status })))),
    // A landing that has ended, as its record is kept.
    landed: (id, tasks, { outcome = 'landed', ago = 60, tests = null, minutes = 20 } = {}) => {
      fs.rmSync(statePath(dir, 'integration/lane/current.json'), { force: true });
      const results = 'results-aa.json';
      if (tests) p.results(id, results, Object.fromEntries(Array.from({ length: tests }, (_, i) => [`test/t${i}.test.mjs`, 'passed'])));
      write(statePath(dir, 'integration/lane', id, 'lane.json'), JSON.stringify({
        id, integration: 'main', outcome, at: time.iso(ago + minutes), closed: time.iso(ago), steps: tasks.map((task) => ({ task, merge: 'b'.repeat(40) })),
        result: { head: 'b'.repeat(40), at: time.iso(ago), checks: { test: 'test' }, records: [{ name: 'test', exitCode: 0, durationMs: minutes * MIN, timing: { tier: 'full', ...(tests && { results }) } }] },
      }));
    },
    // A receipt on the backlog's branch, as another hb command records one: only its file name may be read.
    receipt: (task, kind) => importCommits(dir, 'refs/remotes/origin/hb/backlog', [{ files: { [`receipts/${task}/${time.iso().replace(/[-:.]/g, '')}-${kind}-37b9ad13.json`]: 'this text is never read' } }]),
    // Another computer took `task`, as the backlog's report names it.
    taken: (task, { by = 'codex:w1', minutes = 23 } = {}) => p.claims.push({ id: task, actor: by, at: time.iso(minutes) }),
    // The work goes on at another computer: the journal here ends `worked` days ago, and the newest record of the backlog
    // came by a fetch `fetched` days ago.
    elsewhere: ({ worked = 13, fetched = 1 } = {}) => {
      const ref = 'refs/remotes/origin/hb/backlog', common = path.join(dir, '.git'), at = time.ms() - fetched * 24 * 60 * MIN, date = `${Math.floor(at / 1000)} +0000`;
      const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } }).trim();
      p.ran(90, 'DH-90', { from: worked * 24 * 60 + 30, ago: worked * 24 * 60 });
      const record = git('commit-tree', `${ref}^{tree}`, '-p', ref, '-m', 'a record of another computer');
      write(path.join(common, 'logs', ref), '');
      git('update-ref', ref, record);
      write(path.join(common, 'hb', 'last-fetch'), `${at}\n`);
    },
    release: (release) => write(statePath(dir, 'active.json'), JSON.stringify({ release, content: 'c', history: [{ action: 'activate', release, at: time.iso() }] })),
    // The project runs another release from now on, which records the 3D worlds as on or off; null leaves them out, as an older release does.
    worlds: (on) => {
      const release = `rel-worlds-${on}`;
      writeJson(statePath(dir, 'releases', release, 'release.json'), { id: release, components: on === null ? {} : { 'fun-worlds': { kind: 'worlds', enabled: on } } });
      p.release(release);
    },
  };
  return p;
}

// The project `p` runs a release that took the world of test/fixtures/fun-world/ under the name `id`, as a build does; the worlds of hb are off in it.
export function addWorld(p, id) {
  const root = path.join(import.meta.dirname, 'fixtures/fun-world'), release = `rel-adds-${id}`, out = statePath(p.dir, 'releases', release);
  const worlds = takeWorlds(id, { source: { type: 'git', repo: 'your-name/pond' } }, { root, files: ['index.js', 'thumb.jpg', 'world.json'] }, { project: p.dir, out, taken: [] });
  writeJson(path.join(out, 'release.json'), { id: release, components: { 'fun-worlds': { kind: 'worlds', enabled: false } }, worlds });
  p.release(release);
}

// A folder of worlds like components/fun-worlds with worlds of the test's own: { id: { js, json } }. `shipped` names the worlds
// taken from the real folder; `json: null` leaves out what a world says about itself.
export function worldsFolder(name, own = {}, { shipped = ['_template'] } = {}) {
  const from = path.join(import.meta.dirname, '..', 'components', 'fun-worlds'), folder = path.join(TEST_TMP, `worlds-${name}`);
  for (const part of ['frame.html', 'STATE.md', 'sample.js', 'sounds', 'stage', 'three', 'tools', ...shipped.map((id) => `worlds/${id}`)]) fs.cpSync(path.join(from, part), path.join(folder, part), { recursive: true });
  for (const [id, { js = '', json = { name: `The ${id}`, about: `A world of the test called ${id}.` } }] of Object.entries(own)) {
    const at = path.join(folder, 'worlds', id);
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'index.js'), js);
    fs.copyFileSync(path.join(from, 'worlds', '_template', 'thumb.jpg'), path.join(at, 'thumb.jpg'));
    if (json !== null) fs.writeFileSync(path.join(at, 'world.json'), typeof json === 'string' ? json : JSON.stringify(json));
  }
  return folder;
}

// Connects reports of the other system (HB_UI_SOURCES) for the page server started next: { project: how many runs it reports },
// `list` stands in for the whole list, as one that cannot be used does. Each report is `seconds` old.
export function connect(t, time, projects, { seconds = 12, list } = {}) {
  const { root } = boxFor('fun-sources'), system = process.platform === 'win32' ? 'wsl' : 'windows', file = path.join(root, 'sources.json');
  const sources = Object.keys(projects).map((project) => ({ machine: 'Studio', system, project, file: `${project}.json` }));
  writeJson(file, list ?? sources);
  for (const [project, count] of Object.entries(projects)) {
    const runs = Array.from({ length: count }, (_, i) => ({ run: String(i + 1).repeat(64), attempt: String(i + 1).repeat(64), at: time.iso(2), status: 'running', task: 'DH-1', workflow: 'hornbook-task' }));
    writeJson(path.join(root, `${project}.json`), { version: 1, system, project, observedAt: time.iso(seconds / 60), warnings: [], runs });
  }
  const before = process.env.HB_UI_SOURCES;
  process.env.HB_UI_SOURCES = file;
  t.after(() => { if (before === undefined) delete process.env.HB_UI_SOURCES; else process.env.HB_UI_SOURCES = before; });
  return system === 'wsl' ? 'WSL' : 'Windows';
}

// The page server over these projects. `counts` holds what was read: the run list, run states and the task script.
export async function serve(t, time, projects, extra = {}) {
  const counts = { runList: 0, runRead: 0, taskRead: 0 };
  const own = (dir) => projects.find((p) => p.dir === dir);
  const out = output();
  const options = optionsFor(boxFor('fun'), out, {
    signals: new EventEmitter(),
    extra: {
      now: time.now, countMs: 60000,
      // The records of these projects stand in their checkouts alone, so a fetch would take them back.
      fetchNewest: async () => null,
      runList: async (dir) => { counts.runList += 1; const p = own(dir); if (p.error) throw new Error(p.error); return { runs: structuredClone(p.runs) }; },
      runRead: async () => { counts.runRead += 1; throw new Error('no run state in this test'); },
      taskRead: async ({ dir }, args) => { counts.taskRead += 1; const p = own(dir); if (args[0] === 'history' && p.history.length) return { history: p.history }; if (args[0] !== 'list' || !p.tasks) throw new Error(args[0] === 'show' ? `no task ${args[1]}` : 'not read in this test'); return { tasks: p.tasks }; },
      reportRead: async (p) => ({ ledger: p.ledger, needsYou: own(p.dir).needsYou, waiting: own(p.dir).waiting, done: own(p.dir).done, history: own(p.dir).history, claims: own(p.dir).claims }),
      ...extra,
    },
  });
  startUi(t, projects.map((p) => p.dir), options);
  const url = await readyUrl(out);
  // Each read has a connection of its own, as in readPage of ui-page-helpers.mjs: after a build of over 5 s a reused one is reset.
  const get = async (rel) => { const res = await fetch(new URL(rel, url), { redirect: 'manual', headers: { connection: 'close' } }); return { status: res.status, type: res.headers.get('content-type'), location: res.headers.get('location'), headers: Object.fromEntries(res.headers), body: await res.text() }; };
  // The answer of now.json, or {} where the server knows none, so a case fails on what it says and not on parsing.
  const now = async (query = '') => { const { status, body } = await get(`/hb-ui/fun/now.json${query}`); return status === 200 ? JSON.parse(body) : {}; };
  return { url, get, now, counts, said: out.said, project: async (key) => (await now()).projects?.find((p) => p.key === key) ?? {} };
}
