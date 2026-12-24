// DH-1386: hb brief and hb report answer faster. pathHolders derives only the tasks that can hold a claim, and the Archon
// run list is read beside the task-script child, not after it. The overlap tests use a task script that waits for a marker
// file the run-list read writes: run one after the other, the script gives up after 5 s and the backlog part is missing.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathClaim, pathHolders } from '../components/backlog/lib/groom.mjs';
import { readLedger, refs } from '../components/backlog/lib/ledger.mjs';
import { asker, buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { startRunsListing } from '../src/archon.mjs';
import { report } from '../src/report.mjs';
import { toolPath } from '../src/tools.mjs';
import { statePath } from '../src/names.mjs';
import { advance, git, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WINDOWS = process.platform === 'win32';

// --- pathHolders (criteria 1 and 2) ---

// Twelve tasks: DH-1 claimed, DH-2 claimed and taken to VERIFY, DH-3 claimed and released, DH-4 migrated with a legacy
// claim, DH-5 to DH-12 never claimed. Each task holds its own path, so no claim overlaps another.
function buildHolders() {
  const p = setup(0);
  const { project } = p;
  const baseline = git(project, 'rev-parse', 'HEAD');
  const tasks = Array.from({ length: 12 }, (_, i) => {
    const id = `DH-${i + 1}`;
    return {
      meta: {
        id, title: id, labels: [], dependencies: [], ordinal: i + 1,
        po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents',
        baseline: 'main', integration: 'main', environment: 'local', paths: [`src/dh-${i + 1}`], permissions: 'none',
      },
      sections: {
        description: `Do ${id}.`, scope: 'The change.', excluded: 'Everything else.',
        acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: 'Build it',
      },
      history: `migrated test fixture ${id}`,
      ...(id === 'DH-4'
        ? { legacyStage: 'IMPLEMENTING', claim: { implementer: 'codex:old', branch: 'hb/task/DH-4', baseline } }
        : { legacyStage: 'READY' }),
    };
  });
  task(project, ['migrate', '--manifest', writeJsonFile(tmp(), 'm.json', { schema: 1, tasks }), '--json'], { as: 'claude:coord' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
  advance(project, 'DH-2', 'VERIFY');
  task(project, ['claim', 'DH-3'], { as: 'codex:w3' });
  task(project, ['release', 'DH-3', '--reason', 'handed back'], { as: 'codex:w3' });
  return p;
}

// The ledger model the task script builds, with model.derived counting the tasks it derives.
function holdersModel(project) {
  const snap = readLedger(project, git(project, 'rev-parse', 'origin/hb/backlog'));
  const model = buildModel(new Map(snap.files.map(([p, , c]) => [p, c])), new Map(snap.order.map(([p, index, commit]) => [p, { index, commit }])));
  Object.assign(model, { refs: refs(project), commit: snap.commit, now: new Date().toISOString(), ask: asker(project) });
  const memo = new Map();
  const derived = [];
  model.derived = (id) => { derived.push(id); return deriveTask(model, id, { repo: project, memo }); };
  return { model, derived };
}

describe('pathHolders derives only the tasks that can hold a claim', () => {
  let model, derived;
  before(() => ({ model, derived } = holdersModel(snapshot('dh-1386 holders', buildHolders).project)));

  test('holders: the same holders, in the same order, as pathClaim over every task', () => {
    assert.deepEqual(['DH-1', 'DH-2', 'DH-3', 'DH-4'].map((id) => model.derived(id).stage), ['IMPLEMENTING', 'VERIFY', 'REFINING', 'IMPLEMENTING']);
    const reference = [...model.tasks.values()].sort((a, b) => a.meta.ordinal - b.meta.ordinal).flatMap((t) => {
      const c = pathClaim(model, t.id);
      return c ? [{ id: t.id, paths: c.paths ?? [], by: `claimed by ${c.actor.id}` }] : [];
    });
    assert.deepEqual(reference, [
      { id: 'DH-1', paths: ['src/dh-1'], by: 'claimed by codex:w1' },
      { id: 'DH-4', paths: ['src/dh-4'], by: 'claimed by codex:old' },
    ]);
    assert.deepEqual(pathHolders(model), reference);
  });

  test('count: only the four tasks with a claim or a claim-bearing migrated receipt are derived', () => {
    derived.length = 0;
    pathHolders(model);
    assert.deepEqual(derived.sort(), ['DH-1', 'DH-2', 'DH-3', 'DH-4']);
  });
});

// --- hb report (criterion 3) ---

// A task script that answers only once the marker exists, and gives up after 5 s. A script that gave up once fails at
// once on its next start, so a red run costs one wait, not one per fallback read.
function waitingScript(marker, answer) {
  return `import fs from 'node:fs';
const marker = ${JSON.stringify(marker)};
const failed = marker + '.gave-up';
if (fs.existsSync(failed)) { process.stderr.write('no marker\\n'); process.exit(3); }
await new Promise((resolve) => {
  const done = () => { clearTimeout(limit); clearInterval(recheck); watcher.close(); resolve(); };
  const look = () => { if (fs.existsSync(marker)) done(); };
  const limit = setTimeout(() => { fs.writeFileSync(failed, ''); process.stderr.write('no marker within 5 s\\n'); process.exit(3); }, 5000);
  const watcher = fs.watch(${JSON.stringify(path.dirname(marker))}, look);
  const recheck = setInterval(look, 250); // Watches can miss a change.
  look();
});
${answer}
`;
}

describe('hb report reads the run list beside the ledger child', () => {
  test('report: the ledger part answers while runs writes the marker the task script waits for', async () => {
    const project = tmp();
    const marker = path.join(tmp(), 'listed');
    fs.mkdirSync(statePath(project, 'bin'), { recursive: true });
    const ledger = { ledger: 'abc123', needsYou: [], done: [{ id: 'DH-9', outcome: 'Done', result: 'shipped' }], next: [], claims: [] };
    fs.writeFileSync(statePath(project, 'bin/task.mjs'), waitingScript(marker, `process.stdout.write(${JSON.stringify(JSON.stringify(ledger))});`));
    const runs = async () => { fs.writeFileSync(marker, ''); return { runs: [] }; };
    const data = await report(project, { runs, balance: async () => ({ error: 'none' }), ui: async () => null, env: { ...process.env } });
    assert.equal(data.ledger, 'abc123');
    assert.deepEqual(data.done, [{ id: 'DH-9', outcome: 'Done', result: 'shipped' }]);
  });
});

// --- hb brief (criteria 4 and 5) ---

const VERSION = '0.0.1-dh1386';
// A project with one READY task, an active release pinning a fake Archon, and that Archon in the tool store of HB_HOME:
// archonBin (src/archon.mjs) takes the active release's pinned tool from the store, so HB_HOME selects the binary.
// `list` is the fake's answer to `workflow runs`: a JSON body, or null to fail. With `wait` the task script waits for
// the marker the run-list command writes.
function briefProject({ list, wait }) {
  const { project } = snapshot('dh-1386 brief', () => setup(1));
  const home = tmp();
  const marker = path.join(tmp(), 'listed');
  const tool = { version: VERSION, bin: { [`${process.platform}-${process.arch}`]: 'archon' } };
  const env = { ...process.env, HB_HOME: home, ARCHON_HOME: path.join(tmp(), 'archon'), HB_FETCH_WINDOW: '0', HB_ACTOR: '' };
  const bin = toolPath('archon', tool, env);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  const answer = list === null ? "process.stderr.write('archon failed\\n'); process.exit(1);" : `process.stdout.write(${JSON.stringify(JSON.stringify(list))});`;
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'workflow' && args[1] === 'runs') { fs.writeFileSync(${JSON.stringify(marker)}, ''); ${answer} }
else process.stdout.write('{}');
`, { mode: 0o755 });
  fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'fixture-1.0.0', history: [] }));
  fs.mkdirSync(statePath(project, 'releases/fixture-1.0.0'), { recursive: true });
  fs.writeFileSync(statePath(project, 'releases/fixture-1.0.0/release.json'), JSON.stringify({ id: 'fixture-1.0.0', components: { archon: { kind: 'tool', enabled: true, version: VERSION } }, tools: { archon: tool } }));
  if (wait) {
    // The real script runs on from a copy of bin once the marker is there, since its command modules import the task.mjs
    // beside them (DH-2298); its entry check reads process.argv[1].
    const script = statePath(project, 'bin/task.mjs');
    const real = statePath(project, 'bin-real/task.mjs');
    fs.cpSync(path.dirname(script), path.dirname(real), { recursive: true });
    fs.writeFileSync(script, waitingScript(marker, `process.argv[1] = ${JSON.stringify(real)};\nawait import(${JSON.stringify('../bin-real/task.mjs')});`));
  }
  return { project, env };
}

const hbBrief = ({ project, env }) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'brief', '--project', project, '--no-fetch'], { encoding: 'utf8', env, windowsHide: true, timeout: 30_000 });
// The printed brief between two headings: the heading line up to the next heading.
const between = (text, from, to) => {
  const lines = text.split('\n');
  const at = lines.indexOf(from);
  return at < 0 ? null : lines.slice(at, lines.indexOf(to, at)).join('\n');
};
// The runs part: runs in progress, runs to record and the lane, which reads no run list.
const runsPart = (text) => between(text, 'runs in progress', 'task branches on another release');
// The backlog part: the task script's text, after the one row of the task branches section.
const backlogPart = (text) => between(text, 'task branches on another release', 'changed')?.split('\n').slice(2).join('\n');
const REGISTER_FIX = 'Archon does not list this project yet; any first run registers it, and the self-test uses no AI model: hb run hornbook-selftest --as <you>';
const LANE = 'lane:\n  no lane\n  no refused landing';

describe('hb report reads its default run list beside the ledger child', { skip: WINDOWS && 'the fake Archon is a script with a shebang' }, () => {
  const hbReport = ({ project, env }) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'report', '--project', project, '--json'], { encoding: 'utf8', env, windowsHide: true });
  test('report cli: the ledger answers while the task script waits for the run list, and a failed list says so', () => {
    const res = hbReport(briefProject({ list: { runs: [], total: 0 }, wait: true }));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.match(data.ledger, /^[0-9a-f]{40}$/);
    assert.equal(JSON.stringify(data.running).includes('unavailable'), false, JSON.stringify(data.running));
    const failed = JSON.parse(hbReport(briefProject({ list: null })).stdout);
    assert.deepEqual(failed.running.filter((r) => r.outcome === 'Runs'), [{ id: 'unavailable', outcome: 'Runs', result: "Archon's run list is unreadable" }]);
  });
});

describe('hb brief reads the run list beside the task script', { skip: WINDOWS && 'the fake Archon is a script with a shebang' }, () => {
  test('brief: the backlog and the runs parts both answer while the task script waits for the run list', () => {
    const res = hbBrief(briefProject({ list: { runs: [], total: 0 }, wait: true }));
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /marker/);
    assert.match(backlogPart(res.stdout), /DH-1/);
    assert.equal(runsPart(res.stdout), `runs in progress\nnone\nruns to record\nnone\n${LANE}`);
  });

  for (const list of [null, { runs: [], total: 0 }]) {
    test(`second take returns the same ${list ? 'good' : 'failed'} listing without waiting`, (t) => {
      const { project, env } = briefProject({ list });
      const previous = process.env;
      process.env = env;
      t.after(() => { process.env = previous; });
      const listing = startRunsListing(project);
      t.after(() => listing.wait());
      const first = listing.take();
      assert.deepEqual(first, list);
      t.mock.method(Atomics, 'wait', () => assert.fail('second take waited for a removed answer file'));
      const start = performance.now();
      assert.equal(listing.take(), first);
      assert.ok(performance.now() - start < 5000);
    });
  }

  test('unavailable list: a failing list and an unregistered project print the runs part as before', () => {
    const failed = hbBrief(briefProject({ list: null }));
    assert.ifError(failed.error);
    assert.equal(failed.status, 0, failed.stderr);
    assert.equal(runsPart(failed.stdout), `runs in progress\nunavailable: Archon's run list is unreadable\nruns to record\nunavailable: Archon runs: Archon's run list is unreadable\n${LANE}`);
    const unregistered = hbBrief(briefProject({ list: { runs: [], total: 0, scopeFallback: true } }));
    assert.equal(unregistered.status, 0, unregistered.stderr);
    assert.equal(runsPart(unregistered.stdout), `runs in progress\nunavailable: Archon's run list fell back to another scope\n  fix: ${REGISTER_FIX}\nruns to record\nunavailable: Archon runs: Archon's run list fell back to another scope\n${LANE}`);
  });
});
