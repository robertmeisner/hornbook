// hb pump --land (DH-1291): with the option on, a cycle records READY for a clean groom whose only missing gate is the
// PO approval, under the PO actor test and the ledger setting pumpConfirm, and takes the tasks at VERIFY through hb lane
// prep, check and land. The facts and the lane commands are fakes, so only the pump's decisions are under test.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as pumpModule from '../src/pump.mjs';
import { spawnSync } from 'node:child_process';
import { pump, pumpCycle } from '../src/pump.mjs';
import { startSuccessor } from '../src/pump-handoff.mjs';
import * as laneApi from '../src/lane.mjs';
import { git } from '../src/util.mjs';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { toolPath, hostPlatform } from '../src/tools.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const PO = 'claude:po';
const V = 'a'.repeat(64);
const ONLY = 'no PO approval for the current version';

// `lands` holds what each land answers in turn: an Error is thrown as its refusal, and once it is empty land succeeds.
// `refresh`, when set, is the Error hb lane refresh throws. `differs` names the tasks whose merge differs (DH-1304).
// Each recheck round runs run-<task>-<round>; `proposals` overrides a task's recheck proposal, `recheck` maps a round's
// results to what hb lane recheck answers (an Error is its refusal), and `confirmRefused` is the Error io.confirm throws.
// Land refuses while a differing merge of the lane has no confirmed recheck of its latest round, as hb lane land does.
// `paused` names the tasks at VERIFY whose condition is PAUSED (DH-1338). With `held`, each check stays pending until
// release() is called (DH-1362); `preps` holds what each prep answers in turn before the ordinary answer (an Error is
// thrown as its refusal). DH-1437: `stages` overrides a task's stage (VERIFY by default) and `conflicts` is the pump's
// read of the closed lanes, for the recheck after a conflict repair. DH-1519: `fastLanes` maps a task to the fastLane
// its status shows; a test changes it between cycles, as a recorded diff attestation does. DH-1665: `priorities` maps a
// task at VERIFY to its priority. DH-2351: `stepBase`, when set, is called at each ordinary prep and its answer is the
// `base` every prep step carries, as the lane start is.
function project({ stepBase, priorities = {}, verify = ['DH-1'], lane = null, roles = {}, checks = [{ ok: true, lines: [] }], drop = null, approval = null, pumpConfirm = true, runs = [], delegations = [], differs = [], lands = [], refresh = null, proposals = {}, recheck = null, confirmRefused = null, paused = [], held = false, preps = [], stages = {}, conflicts = null, fastLanes = {}, releaseOn, releases = [] } = {}) {
  const calls = [], lines = [], rechecks = [], pending = [];
  const latest = new Map(), confirmed = new Set();
  let round = 0;
  const heads = Object.fromEntries(verify.map((id) => [id, `${id}-head`]));
  let current = lane, readied = false;
  const status = (id) => (approval && id === approval.id
    ? { stage: 'REFINING', condition: null, gates: [{ into: 'READY', ok: false, reasons: approval.reasons ?? [ONLY] }], open: { task: approval.findings ?? [], code: [], owed: [] }, fastLane: approval.fastLane ?? null }
    : { stage: stages[id] ?? 'VERIFY', condition: null, reviewedHead: heads[id], gates: [], open: { task: [], code: [], owed: [] }, fastLane: fastLanes[id] ?? null });
  const io = {
    runs: () => runs,
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations, settings: { pumpConfirm: { value: pumpConfirm, source: 'default' } },
      decisions: approval && !readied ? [{ task: approval.id, kind: 'po-approval', text: ONLY }] : [] }),
    refining: () => [],
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    claim() { throw new Error('nothing is claimed here'); },
    start() { throw new Error('nothing starts here'); },
    roles: (id) => ({ coordinator: PO, po: PO, version: V, material: 0, ...roles[id] }),
    status,
    splitDrafts: (id) => (approval?.id === id ? approval.drafts ?? null : null),
    ready(id, version) { calls.push(`ready ${id} ${version.slice(0, 4)}`); readied = true; },
    verifying: () => verify.map((id) => ({ id, reviewedHead: status(id).reviewedHead, condition: paused.includes(id) ? 'PAUSED' : null, ...(priorities[id] && { priority: priorities[id] }) })),
    ...(conflicts && { conflicts }),
    // DH-1529: with `releaseOn` set the fake has the release io; each release answers the next of `releases` (an Error is
    // its refusal, a Promise is awaited), and once they are used up one release that activates hornbook-0.0.2.
    ...(releaseOn !== undefined && {
      releaseOn: () => releaseOn,
      async release(branch) {
        calls.push(`release ${branch}`);
        const answer = releases.length ? releases.shift() : [{ step: 'preflight', status: 'ok', detail: 'main equals origin' }, { step: 'upgrade', status: 'ok', detail: 'hornbook-0.0.2 is active; hornbook-0.0.1 was active' }];
        if (answer instanceof Error) throw answer;
        return answer;
      },
      // DH-1541: the release retry's pause, injected so no test waits.
      async pause(ms) { calls.push(`pause ${ms}`); },
    }),
    lane(sub, tasks = []) {
      calls.push(['lane', sub, ...tasks].join(' '));
      if (sub === 'status') return { lane: current?.id ?? null, preparedBy: current?.preparedBy, steps: current?.steps ?? [], contained: current?.contained ?? [] };
      // DH-2199: an answer with contained tasks opens the lane, as hb lane prep does.
      if (sub === 'prep' && preps.length) { const next = preps.shift(); if (next instanceof Error) throw next; if (next?.contained?.length) current = { id: 'lane-1', steps: next.steps ?? [], contained: next.contained }; return next; }
      if (sub === 'prep') { const base = stepBase?.(); current = { id: 'lane-1', preparedBy: 'pump', steps: tasks.map((task) => ({ task, reviewedHead: heads[task], ...(base && { base }), ...(differs.length && { samePatch: !differs.includes(task) }) })) }; return { ok: true, lane: current.id, steps: current.steps, missing: [], lines: [] }; }
      // A recheck started beside the check settles only once the check has been called.
      if (sub === 'check') {
        for (const settle of rechecks.splice(0)) settle();
        const answer = checks.shift() ?? { ok: true, lines: [] };
        return held ? new Promise((resolve) => pending.push(() => resolve(answer))) : answer;
      }
      if (sub === 'land') {
        const owed = current.steps.find((s) => latest.has(s.task) && !confirmed.has(latest.get(s.task)));
        if (owed) throw new Error(`${owed.task}: the integrated change differs from the reviewed one and has no recheck`);
      }
      if (sub === 'land' && lands.length) throw lands.shift();
      if (sub === 'refresh') { if (refresh) throw refresh; return { ok: true, lane: current.id, steps: current.steps, lines: ['lane head rebuilt; next: hb lane check'] }; }
      if (sub === 'land') { const ids = [...current.steps, ...(current.contained ?? [])].map((s) => s.task); current = null; return { ok: true, tasks: ids, integration: 'main', integrated: 'f'.repeat(40), lines: [] }; }
      if (sub === 'drop') { if (drop) throw drop; current = null; return { ok: true, lines: ['lane lane-1 removed'] }; }
      throw new Error(`unknown lane command ${sub}`);
    },
    laneAsync(sub, profile) {
      calls.push(['laneAsync', sub, ...(profile === undefined ? [] : ['--profile', profile])].join(' '));
      round += 1;
      const results = differs.filter((id) => current?.steps.some((s) => s.task === id)).map((id) => ({ task: id, merge: `${id}-merge`, result: 'done', run: `run-${id}-${round}`, digest: null }));
      const out = recheck ? recheck(results) : { ok: true, results, lines: results.map((r) => `${r.task}: the recheck of its merge ran as ${r.run}`) };
      for (const r of results) latest.set(r.task, out?.results?.find((x) => x.task === r.task && x.result === 'done')?.run ?? null);
      return new Promise((resolve, reject) => rechecks.push(() => (out instanceof Error ? reject(out) : resolve(out))));
    },
    async check(run) {
      calls.push(`check ${run}`);
      const task = run.slice(4, run.lastIndexOf('-'));
      return { verdict: 'passed', proposal: { text: JSON.stringify({ run, task, subject: 'code', head: `${task}-merge`, selected: [], newFindings: [], ...proposals[task] }), digest: `sha-${run}` } };
    },
    async confirm(run, digest) {
      calls.push(`confirm ${run} ${digest}`);
      if (confirmRefused) throw confirmRefused;
      confirmed.add(run);
    },
  };
  const memo = { said: new Set(), tried: new Set() };
  // A cycle waits for the landing it started unless `wait` is false, so a test reads the whole lane's flow.
  const cycle = async (land, actor = PO, { builds = 0, wait = true, profile } = {}) => {
    const result = await pumpCycle({ actor, builds, grooms: 0, io, memo, now: NOW, say: (l) => lines.push(l), ...(land === undefined ? {} : { land }), ...(profile && { profile }) });
    if (wait) await result.landing;
    return result;
  };
  return { io, memo, calls, lines, cycle, confirmed, fastLanes, release: () => { for (const settle of pending.splice(0)) settle(); }, lanes: () => calls.filter((c) => c.startsWith('lane ') && c !== 'lane status'), needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')),
    flow: () => calls.filter((c) => /^(lane|confirm )/.test(c) && c !== 'lane status'), confirmedLines: () => lines.filter((l) => l.startsWith('confirmed recheck ')),
    followUps: () => lines.filter((l) => l.startsWith('follow-up: ')) };
}

test('one place stays available to other tasks until Archon providers are ready', async (t) => {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'held-'));
  const { HB_HOME, ARCHON_HOME } = process.env;
  t.after(() => {
    if (HB_HOME === undefined) delete process.env.HB_HOME;
    else process.env.HB_HOME = HB_HOME;
    process.env.ARCHON_HOME = ARCHON_HOME;
  });
  process.env.HB_HOME = home;
  process.env.ARCHON_HOME = path.join(home, 'engines');
  const version = '0.18.0';
  const entry = { version, bin: { [hostPlatform()]: 'archon' } };
  const binary = toolPath('archon', entry);
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, '');
  const verify = ['DH-1', 'DH-2'];
  const waiting = [{ task: 'DH-1', tool: 'archon', version, ref: 'DH-1-head', entry }];
  const p = project({ verify, preps: [{ steps: [], waiting, lines: [] }] });
  p.io.laneSetting = () => 1;
  p.io.project = home;
  const release = path.join(home, '.hornbook/releases/test');
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(path.join(home, '.hornbook/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ id: 'test', archon: { providers: ['extra'] } }));
  const receipt = (id, tag = 'v0.18.0') => {
    const dir = path.join(process.env.ARCHON_HOME, 'hornbook-engines', version, ...PROVIDER_RECEIPTS, 'provider-' + id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ descriptor: { id }, tag }));
  };
  await p.cycle(true);
  await p.cycle(true);
  const landed = ['lane prep DH-1', 'lane drop', 'lane prep DH-2', 'lane check', 'lane land'];
  assert.deepEqual(p.lanes(), landed);
  verify.pop();
  for (const id of ['claude', 'codex', 'pi']) {
    receipt(id);
    await p.cycle(true);
    assert.deepEqual(p.lanes(), landed);
  }
  receipt('extra', 'v0.17.2');
  await p.cycle(true);
  assert.deepEqual(p.lanes(), landed, 'a refused community replacement stays held');
  receipt('extra');
  await p.cycle(true);
  assert.deepEqual(p.lanes(), [...landed, 'lane prep DH-1', 'lane check', 'lane land']);
});

test('landing: without land no lane command runs; with land: true the task at VERIFY is prepped, checked and landed in that order', async () => {
  const off = project();
  await off.cycle();
  await off.cycle(false);
  assert.deepEqual(off.calls.filter((c) => c.startsWith('lane')), []);
  const on = project();
  await on.cycle(true);
  assert.deepEqual(on.lanes(), ['lane prep DH-1', 'lane check', 'lane land']);
  assert.equal(on.lines.filter((l) => l.startsWith('landed')).length, 1, on.lines.join('\n'));
  assert.deepEqual(on.needs(), []);
});

test('a paused task at VERIFY is left out of the lane; the other task at VERIFY is prepped, checked and landed', async () => {
  const p = project({ verify: ['DH-1', 'DH-2'], paused: ['DH-1'] });
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-2', 'lane check', 'lane land']);
  assert.deepEqual(p.needs(), []);
});

test('failed check: no land, the lane is dropped, one NEEDS COORDINATOR line, and the next cycle preps only the task not held', async () => {
  const failing = { ok: false, suspects: ['DH-2'], lines: ['test: exit 1 in 3 s; output x.log', '  not ok 1 - src/dh-2/DH-2.txt', 'repair: DH-2: rejecting finished work is the owner\'s or the coordinator\'s decision; if they send it back, hb task reject DH-2 --to IMPLEMENTING --reason "<the failure>" --channel "<where and when the owner said it>" --as <owner>, then its claimant codex:w2 runs hb task claim DH-2 --as codex:w2, hb task refresh DH-2 --as codex:w2 and hb run hornbook-task --task DH-2 --as codex:w2 (printed only; nothing is started)'] };
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [failing] });
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane drop']);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.match(p.needs()[0], /DH-2/);
  assert.ok(p.lines.some((l) => l.includes('hb run hornbook-task --task DH-2')), p.lines.join('\n'));
  // DH-1444: the NEEDS line repeats the lane's repair route as it is, in order.
  const at = ['hb task reject DH-2 --to IMPLEMENTING', 'hb task claim DH-2', 'hb task refresh DH-2', 'hb run hornbook-task --task DH-2'].map((c) => p.needs()[0].indexOf(c));
  assert.ok(at[0] >= 0 && at.every((n, i) => i === 0 || n > at[i - 1]), `the route is out of order or missing (${at}): ${p.needs()[0]}`);
  p.calls.length = 0;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land']);
  assert.equal(p.needs().length, 1);
  // A drop that origin refuses is printed once, and the lane is never touched again by the pump.
  const refused = project({ checks: [{ ok: false, suspects: [], lines: [] }], drop: new Error('origin holds the merge of DH-1') });
  await refused.cycle(true);
  await refused.cycle(true);
  assert.deepEqual(refused.lanes(), ['lane prep DH-1', 'lane check', 'lane drop']);
  assert.equal(refused.needs().filter((l) => l.includes('origin holds the merge of DH-1')).length, 1, refused.lines.join('\n'));
});

// DH-3142: each file the check names is in the request with its output, whatever the request says about the cause.
test('a failed check with two broken files names both, their outputs and the one whose task was searched for', async () => {
  const broken = { files: [{ file: 'test/a.test.mjs', output: 'a.log' }, { file: 'test/b.test.mjs', output: 'b.log' }], searched: 'test/a.test.mjs' }, base = 'b'.repeat(40);
  for (const more of [{ suspects: ['DH-2'], bisect: { file: 'test/a.test.mjs', task: 'DH-2' } }, { suspects: [], bisect: { file: 'test/a.test.mjs', base } }, { suspects: [], timedOut: { name: 'test', seconds: 3600, output: 'x.log' } }]) {
    const p = project({ verify: ['DH-1', 'DH-2'], checks: [{ ok: false, broken, lines: [], ...more }] });
    p.io.integrationHead = () => base;
    await p.cycle(true);
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    for (const part of ['test/a.test.mjs (output a.log)', 'test/b.test.mjs (output b.log)', 'searched for test/a.test.mjs only']) assert.ok(p.needs()[0].includes(part), `${part}: ${p.needs()[0]}`);
    // The same tasks fail again after a time limit too, so the way to try them again says so.
    if (more.timedOut) assert.match(p.needs()[0], /test\/a\.test\.mjs, test\/b\.test\.mjs fail alone too, so another check fails until/);
  }
});

// DH-2350: a check whose bisect finds the failure at the lane's base names the broken integration branch, and the held
// tasks join a lane again once origin's integration head moves from that base.
test('a failure already at the lane\'s base names the broken integration branch and holds the lane until it moves', async () => {
  const base = 'b'.repeat(40), file = 'test/broken.test.mjs';
  const failing = { ok: false, suspects: [], bisect: { file, base }, lines: [`bisected: ${file} already fails alone at the lane's base ${base.slice(0, 12)}`] };
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [failing] });
  let head = base;
  p.io.integrationHead = () => head;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane drop']);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.ok(p.needs()[0].includes(file) && p.needs()[0].includes(base.slice(0, 12)), p.needs()[0]);
  assert.match(p.needs()[0], /the integration branch itself fails/);
  assert.doesNotMatch(p.needs()[0], /no single task is named/);
  p.calls.length = 0;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), [], p.lines.join('\n'));
  head = 'c'.repeat(40);
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane land']);
});

// DH-2802: a file that also passed where it failed shows no broken branch or task, so the request asks for a new check of
// the same tasks; they are held as for a failure at the base.
test('an unsteady file asks for another check of the same tasks, not for a repair', async () => {
  const base = 'b'.repeat(40), head = 'd'.repeat(40), file = 'test/unsteady.test.mjs';
  for (const [commit, where] of [[base, "the lane's base"], [head, 'the lane head']]) {
    const p = project({ verify: ['DH-1', 'DH-2'], checks: [{ ok: false, suspects: [], bisect: { file, base, unsteady: { commit, passed: 1, runs: 2 } }, lines: [] }] });
    let tip = base;
    p.io.integrationHead = () => tip;
    await p.cycle(true);
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    const [line] = p.needs();
    assert.ok(line.includes(file) && line.includes('unsteady') && line.includes(`${where} ${commit.slice(0, 12)}`) && line.includes('1 of 2 runs'), line);
    assert.doesNotMatch(line, /itself fails|needs a repair task|already fails/);
    const at = ['hb lane prep DH-1 DH-2', 'hb lane check', `hb lane land --as ${PO}`].map((c) => line.indexOf(c));
    assert.ok(at[0] >= 0 && at[1] > at[0] && at[2] > at[1], line);
    p.calls.length = 0;
    await p.cycle(true);
    assert.deepEqual(p.lanes(), [], p.lines.join('\n'));
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    tip = 'c'.repeat(40);
    await p.cycle(true);
    assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane land'], p.lines.join('\n'));
  }
});

// DH-2350: a check whose bisect did not run gives its reason in place of "no single task is named".
test('a failed check with a skipped bisect gives the reason it did not run', async () => {
  const reason = 'the check process cleanup is unconfirmed, so nothing more runs in its worktree';
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [{ ok: false, suspects: [], bisectSkipped: { file: 'app.mjs', reason }, lines: [] }] });
  await p.cycle(true);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.ok(p.needs()[0].includes(reason) && p.needs()[0].includes('app.mjs'), p.needs()[0]);
  assert.doesNotMatch(p.needs()[0], /no single task is named/);
});

// DH-2852: the pump dropped the lane, so its request names the way back to the same lane besides the setting.
test('a check that ran out of time names the limit, the setting and the commands that rebuild the lane, in order', async () => {
  const failing = () => ({ ok: false, suspects: [], timedOut: { name: 'test', seconds: 3600, output: 'host-checks/lane-1/a.log' }, lines: [] });
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [failing()] });
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane drop']);
  const [need, ...more] = p.needs();
  assert.deepEqual(more, []);
  for (const part of ['checkLimitSeconds', '3600 s', 'host-checks/lane-1/a.log', 'hb apply']) assert.ok(need.includes(part), `${part}: ${need}`);
  const at = ['hb lane prep DH-1 DH-2', 'hb lane check', 'hb lane land'].map((c) => need.indexOf(c));
  assert.ok(at[0] >= 0 && at[0] < at[1] && at[1] < at[2], `${at}: ${need}`);
  assert.doesNotMatch(need, /no single task is named by the failing output|fix the cause first/);
  await unnamedRetry(failing());
});

// DH-2351: a failed check that names no task, with no bisect at the base, holds the lane's tasks against the lane start,
// the base of its first prep step, and they join a lane again once origin's integration head moves from it.
const unnamedRetry = async (failing) => {
  const B = 'b'.repeat(40);
  let head = B;
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [failing], stepBase: () => head });
  p.io.integrationHead = () => head;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane drop']);
  p.calls.length = 0;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), [], p.lines.join('\n'));
  head = 'c'.repeat(40);
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane land'], p.lines.join('\n'));
};

test('a failed check whose bisect was skipped holds the lane until the integration branch moves from its base', async () => {
  await unnamedRetry({ ok: false, suspects: [], bisectSkipped: { file: 'app.mjs', reason: 'the check process cleanup is unconfirmed' }, lines: [] });
});

test('a failed check that names no task and has no bisect holds the lane until the integration branch moves from its base', async () => {
  await unnamedRetry({ ok: false, suspects: [], lines: [] });
});

test('an unnamed failure says the lane waits for the integration branch to move from its base, and a failed retry is said again', async () => {
  const B = 'b'.repeat(40), C = 'c'.repeat(40);
  let head = B;
  const failing = { ok: false, suspects: [], lines: [] };
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [failing, { ...failing }], stepBase: () => head });
  p.io.integrationHead = () => head;
  await p.cycle(true);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.ok(p.needs()[0].includes(`until the integration branch moves from ${B.slice(0, 12)} or their reviewed head changes`), p.needs()[0]);
  head = C;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane drop', 'lane prep DH-1 DH-2', 'lane check', 'lane drop']);
  assert.equal(p.needs().length, 2, p.lines.join('\n'));
  assert.ok(p.needs()[1].includes(`until the integration branch moves from ${C.slice(0, 12)} or their reviewed head changes`), p.needs()[1]);
});

test('a task the failed check names stays held after the integration branch moves from the lane\'s base', async () => {
  let head = 'b'.repeat(40);
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [{ ok: false, suspects: ['DH-2'], lines: [] }], stepBase: () => head });
  p.io.integrationHead = () => head;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane drop']);
  p.calls.length = 0;
  head = 'c'.repeat(40);
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land'], p.lines.join('\n'));
});

// DH-2377: a task the bisect names but marks possibly flaky is held against the lane's start, as an unnamed failure is,
// and the NEEDS COORDINATOR line carries the lane's `possibly flaky:` line in place of a reject route.
test('a possibly flaky task is said to be possibly flaky and joins a lane again once the integration branch moves', async () => {
  const file = 'test/flaky.test.mjs', flaky = `possibly flaky: DH-2: ${file} fails first at its merge, but its change touches neither ${file} nor a file it imports; no reject is suggested: try the lane again after main moves`;
  let head = 'b'.repeat(40);
  const failing = { ok: false, suspects: ['DH-2'], bisect: { file, task: 'DH-2', merge: 'DH-2-merge', possiblyFlaky: true }, lines: [`bisected: ${file} passes alone at the lane's base and fails first at the merge of DH-2 (DH-2-merge)`, flaky] };
  const p = project({ verify: ['DH-1', 'DH-2'], checks: [failing], stepBase: () => head });
  p.io.integrationHead = () => head;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane drop']);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.ok(p.needs()[0].includes(flaky), p.needs()[0]);
  assert.doesNotMatch(p.needs()[0], /hb task reject/);
  p.calls.length = 0;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land'], p.lines.join('\n'));
  p.calls.length = 0;
  head = 'c'.repeat(40);
  await p.cycle(true);
  assert.ok(p.lanes()[0]?.startsWith('lane prep') && p.lanes()[0].split(' ').includes('DH-2'), p.lines.join('\n'));
});

test('refused before the suite: an existing lane, or a task whose PO and coordinator the actor is not, gets no prep or check and one line', async () => {
  const existing = project({ lane: { id: 'lane-old', steps: [{ task: 'DH-1' }] } });
  await existing.cycle(true);
  await existing.cycle(true);
  assert.deepEqual(existing.lanes(), []);
  assert.equal(existing.needs().length, 1, existing.lines.join('\n'));
  assert.match(existing.needs()[0], /lane-old/);
  const foreign = project({ verify: ['DH-1', 'DH-2'], roles: { 'DH-1': { coordinator: 'claude:other', po: 'human:robert' } } });
  await foreign.cycle(true);
  assert.deepEqual(foreign.lanes(), ['lane prep DH-2', 'lane check', 'lane land']);
  const alone = project({ roles: { 'DH-1': { coordinator: 'claude:other', po: 'human:robert' } } });
  await alone.cycle(true);
  await alone.cycle(true);
  assert.deepEqual(alone.lanes(), []);
  for (const p of [foreign, alone]) {
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    assert.match(p.needs()[0], /DH-1 has coordinator claude:other and PO human:robert/);
  }
});

test('approval: READY is recorded only for a clean groom whose one missing gate is the PO approval, by the PO, under pumpConfirm and land', async () => {
  const yes = project({ verify: [], approval: { id: 'DH-5' } });
  await yes.cycle(true);
  await yes.cycle(true);
  assert.deepEqual(yes.calls.filter((c) => c.startsWith('ready')), [`ready DH-5 ${V.slice(0, 4)}`]);
  assert.deepEqual(yes.needs(), []);
  const running = [{ id: 'r1', workflow: 'hornbook-groom', task: 'DH-5', status: 'running', stale: false, live: true, started: NOW, ended: NOW }];
  const cases = [
    ['another reason', { approval: { id: 'DH-5', reasons: [ONLY, 'field paths is empty'] } }],
    ['an open material question', { approval: { id: 'DH-5' }, roles: { 'DH-5': { material: 1 } } }],
    ['an open task finding', { approval: { id: 'DH-5', findings: [{ receipt: 'g', finding: 'F1' }] } }],
    ['split drafts', { approval: { id: 'DH-5', drafts: { run: 'groom-run', count: 2 } } }],
    ['a fast-lane task', { approval: { id: 'DH-5', fastLane: { selected: true } } }],
    ['a running run', { approval: { id: 'DH-5' }, runs: running }],
    ['a non-PO actor', { approval: { id: 'DH-5' }, roles: { 'DH-5': { po: 'human:robert' } } }],
    ['pumpConfirm off', { approval: { id: 'DH-5' }, pumpConfirm: false }],
    ['land off', { approval: { id: 'DH-5' } }, false],
  ];
  for (const [name, options, land = true] of cases) {
    const p = project({ verify: [], ...options });
    await p.cycle(land);
    assert.deepEqual(p.calls.filter((c) => c.startsWith('ready')), [], name);
    assert.equal(p.needs().filter((l) => l.includes('approve READY for DH-5')).length, 1, `${name}\n${p.lines.join('\n')}`);
  }
  // A PO delegate the human PO recorded approves as the PO does.
  const delegate = project({ verify: [], approval: { id: 'DH-5' }, roles: { 'DH-5': { po: 'human:robert' } }, delegations: [{ role: 'po', delegate: PO, scope: '*', actor: 'human:robert' }] });
  await delegate.cycle(true);
  assert.deepEqual(delegate.calls.filter((c) => c.startsWith('ready')), [`ready DH-5 ${V.slice(0, 4)}`]);
});

test('a pump that re-executes on a new hb keeps --land, and a plain pump does not gain it', async () => {
  const argv = [];
  // A started child: it emits `spawn` on the next turn and never exits.
  const spawn = (cmd, args) => {
    argv.push(args);
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  await startSuccessor('/p', { actor: PO, builds: 1, grooms: 1, cycles: 2, land: true }, spawn);
  await startSuccessor('/p', { actor: PO, builds: 1, grooms: 1, cycles: 2 }, spawn);
  assert.deepEqual(argv.map((a) => a.includes('--land')), [true, false]);
});

// The refusal laneLand gives when origin's branch moved after the lane started.
const moved = () => new Error("origin's main is at 1111111111aa, the lane starts at 2222222222bb; nothing is pushed or recorded. Rebuild the lane on it with hb lane refresh");

test('the pump rechecks while the lane is checked, and again after a refresh', async () => {
  // The first land is refused for a moved origin, and the refresh's merges again differ for DH-2.
  const p = project({ verify: ['DH-1', 'DH-2'], differs: ['DH-2'], lands: [moved()] });
  await p.cycle(true);
  // Each recheck starts before its check and is still pending when the check runs; land comes after both.
  // Each round's clean recheck is confirmed by the digest of its own read, after its check and before its land.
  assert.deepEqual(p.flow(), ['lane prep DH-1 DH-2', 'laneAsync recheck', 'lane check', 'confirm run-DH-2-1 sha-run-DH-2-1', 'lane land', 'lane refresh', 'laneAsync recheck', 'lane check', 'confirm run-DH-2-2 sha-run-DH-2-2', 'lane land']);
  assert.equal(p.confirmedLines().length, 2, p.lines.join('\n'));
  const ran = p.lines.map((l, i) => (/^DH-2: the recheck of its merge ran as run-DH-2-\d$/.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.equal(ran.length, 2, p.lines.join('\n'));
  assert.ok(ran[1] < p.lines.findIndex((l) => l.startsWith('landed')), p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => l.startsWith('landed')).length, 1, p.lines.join('\n'));
  assert.deepEqual(p.needs(), []);
  // A lane whose merges all carry the reviewed patch starts no recheck.
  const same = project({ verify: ['DH-1'], differs: ['DH-9'] });
  await same.cycle(true);
  assert.deepEqual(same.calls.filter((c) => c.startsWith('laneAsync')), []);
});

// DH-1700: a pump started with --profile runs the lane's rechecks on that profile, not the default one.
test('a pump with --profile passes it to hb lane recheck', async () => {
  const p = project({ verify: ['DH-1', 'DH-2'], differs: ['DH-2'] });
  await p.cycle(true, PO, { profile: 'claude-subscription' });
  assert.deepEqual(p.flow(), ['lane prep DH-1 DH-2', 'laneAsync recheck --profile claude-subscription', 'lane check', 'confirm run-DH-2-1 sha-run-DH-2-1', 'lane land']);
  assert.deepEqual(p.needs(), []);
});

// DH-1337: under pumpConfirm the coordinator's pump confirms a recheck with no selected and no new finding, then lands.
test('a clean recheck is confirmed by the digest of its read, after the check and before land, and the lane lands', async () => {
  const p = project({ verify: ['DH-1', 'DH-2'], differs: ['DH-2'] });
  await p.cycle(true);
  assert.deepEqual(p.flow(), ['lane prep DH-1 DH-2', 'laneAsync recheck', 'lane check', 'confirm run-DH-2-1 sha-run-DH-2-1', 'lane land']);
  assert.equal(p.confirmedLines().length, 1, p.lines.join('\n'));
  assert.match(p.confirmedLines()[0], /run-DH-2-1 of DH-2/);
  assert.equal(p.lines.filter((l) => l.startsWith('landed')).length, 1, p.lines.join('\n'));
  assert.deepEqual(p.needs(), []);
});

const blocker = { 'DH-1': { newFindings: [{ id: 'N1', severity: 'blocker' }] } };

test('a blocker is announced once while the check is held, and an older receipt cannot clear it', async () => {
  const p = project({ held: true, differs: ['DH-1'], proposals: blocker });
  p.io.history = (task) => [{ type: 'recheck', actor: { id: `archon:run-${task}-0:review` } }];
  const { landing } = await p.cycle(true, PO, { wait: false });
  await new Promise((resolve) => setImmediate(resolve));
  const early = p.needs();
  p.release();
  await landing;
  assert.equal(early.length, 1);
  assert.match(early[0], /run-DH-1-1 of DH-1.*1 new finding/);
  assert.deepEqual(p.needs(), early);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check']);
});

test('a recheck recorded during the check lets land decide whether findings still block it', async () => {
  for (const refused of [false, true]) {
    const p = project({ held: true, differs: ['DH-1'], proposals: blocker, lands: refused ? [new Error('open finding')] : [] });
    p.io.history = (task) => [...p.confirmed].filter((run) => run.startsWith(`run-${task}-`))
      .map((run) => ({ type: 'recheck', actor: { id: `archon:${run}:review` } }));
    const { landing } = await p.cycle(true, PO, { wait: false });
    await new Promise((resolve) => setImmediate(resolve));
    p.confirmed.add('run-DH-1-1');
    p.release();
    await landing;
    assert.deepEqual(p.flow(), ['lane prep DH-1', 'laneAsync recheck', 'lane check', 'lane land']);
    assert.equal(p.needs().length, refused ? 2 : 1);
    if (refused) assert.match(p.needs()[1], /lane land.*refused.*open finding/);
    else assert.match(p.lines.at(-1), /^landed DH-1/);
  }
});

test('a recheck the pump may not confirm is left with one NEEDS COORDINATOR line and the lane is not landed', async () => {
  const finding = { receipt: 'receipts/DH-2/review.json', finding: 'F1', severity: 'blocker' };
  const failed = (rs) => ({ ok: false, results: rs.map((r) => ({ task: r.task, merge: r.merge, result: 'failed', reason: `run ${r.run}: ended failed` })), lines: ['DH-2: the recheck of its merge failed'] });
  // [name, options, the reason the line must carry, the confirm calls, the confirmed recheck lines]
  const cases = [
    ['a selected finding', { proposals: { 'DH-2': { selected: [finding] } } }, /run-DH-2-1 of DH-2.*1 selected and 0 new finding/, [], 0],
    ['a new finding', { proposals: { 'DH-2': { newFindings: [{ id: 'N1', severity: 'blocker', text: 'the merge drops a check' }] } } }, /run-DH-2-1 of DH-2.*0 selected and 1 new finding/, [], 0],
    ['pumpConfirm off', { pumpConfirm: false }, /run-DH-2-1 of DH-2.*pumpConfirm is off/, [], 0],
    ['a PO who is not the coordinator', { roles: { 'DH-2': { coordinator: 'claude:other' } } }, /run-DH-2-1 of DH-2.*neither the coordinator of DH-2 \(claude:other\) nor a coordinator delegate/, [], 0],
    ['a failed recheck', { recheck: failed }, /DH-2.*failed: run run-DH-2-1: ended failed/, [], 0],
    ['no results', { recheck: () => new Error('the lane lock is held') }, /hb lane recheck was refused: the lane lock is held/, [], 0],
    ['a refused confirmation', { confirmRefused: new Error('the proposal of run run-DH-2-1 no longer has its digest') }, /run-DH-2-1 of DH-2.*confirmation was refused: the proposal of run run-DH-2-1 no longer has its digest/, ['confirm run-DH-2-1 sha-run-DH-2-1'], 0],
    ['a mixed round', { differs: ['DH-1', 'DH-2'], proposals: { 'DH-2': { selected: [finding] } } }, /run-DH-2-1 of DH-2.*1 selected and 0 new finding/, ['confirm run-DH-1-1 sha-run-DH-1-1'], 1],
  ];
  for (const [name, options, reason, confirms, confirmedLines] of cases) {
    const p = project({ verify: ['DH-1', 'DH-2'], differs: ['DH-2'], ...options });
    await p.cycle(true);
    const out = `${name}\n${p.lines.join('\n')}`;
    assert.deepEqual(p.calls.filter((c) => c.startsWith('confirm ')), confirms, out);
    assert.equal(p.confirmedLines().length, confirmedLines, out);
    assert.equal(p.lines.some((l) => l.startsWith('landed')), false, out);
    assert.equal(p.needs().length, 1, out);
    assert.match(p.needs()[0], reason, out);
  }
});

// DH-1437: should, nit and advice findings block nothing (DH-1282), so under pumpConfirm a recheck whose new findings are
// all of those is confirmed like a clean one, and each finding is named once in a follow-up: line for the coordinator.
const should = { id: 'N1', severity: 'should', text: 'the merge keeps an old comment' };
test('a recheck whose only new finding is a should is confirmed and named', async () => {
  const p = project({ verify: ['DH-1', 'DH-2'], differs: ['DH-2'], proposals: { 'DH-2': { newFindings: [should] } } });
  await p.cycle(true);
  const out = p.lines.join('\n');
  assert.deepEqual(p.calls.filter((c) => c.startsWith('confirm ')), ['confirm run-DH-2-1 sha-run-DH-2-1'], out);
  assert.equal(p.confirmedLines().length, 1, out);
  assert.deepEqual(p.needs(), [], out);
  assert.deepEqual(p.followUps(), ['follow-up: DH-2 run-DH-2-1 N1 [should]: the merge keeps an old comment'], out);
  assert.equal(p.lines.filter((l) => l.startsWith('landed')).length, 1, out);
});

test('a recheck with a should, a nit and an advice finding is confirmed with one follow-up line each, not repeated in a second cycle', async () => {
  const newFindings = [should, { id: 'N2', severity: 'nit', text: 'a name reads oddly' }, { id: 'N3', severity: 'advice', text: 'x'.repeat(500) }];
  const p = project({ verify: ['DH-1', 'DH-2'], differs: ['DH-2'], proposals: { 'DH-2': { newFindings } } });
  await p.cycle(true);
  const out = p.lines.join('\n');
  assert.deepEqual(p.calls.filter((c) => c.startsWith('confirm ')), ['confirm run-DH-2-1 sha-run-DH-2-1'], out);
  assert.deepEqual(p.needs(), [], out);
  const named = p.followUps();
  assert.equal(named.length, 3, out);
  assert.equal(named[0], 'follow-up: DH-2 run-DH-2-1 N1 [should]: the merge keeps an old comment');
  assert.equal(named[1], 'follow-up: DH-2 run-DH-2-1 N2 [nit]: a name reads oddly');
  assert.match(named[2], /^follow-up: DH-2 run-DH-2-1 N3 \[advice\]: x+$/);
  assert.ok(named[2].length < 400, 'a long text is cut to a readable length');
  await p.cycle(true);
  const again = p.followUps();
  assert.equal(new Set(again).size, again.length, `a follow-up line is said twice:\n${p.lines.join('\n')}`);
  assert.equal(again.filter((l) => l.includes(' run-DH-2-1 ')).length, 3, p.lines.join('\n'));
});

test('a recheck with a selected finding, a blocker among shoulds, or a finding without a severity is left for the coordinator', async () => {
  const finding = { receipt: 'receipts/DH-2/review.json', finding: 'F1', severity: 'should' };
  const cases = [
    ['a selected finding beside a should', { selected: [finding], newFindings: [should] }, /run-DH-2-1 of DH-2.*1 selected and 1 new finding/],
    ['a blocker among shoulds', { newFindings: [should, { id: 'N2', severity: 'blocker', text: 'the merge drops a check' }, { ...should, id: 'N3' }] }, /run-DH-2-1 of DH-2.*0 selected and 3 new finding/],
    ['a finding without a severity', { newFindings: [{ id: 'N1', text: 'something is off' }] }, /run-DH-2-1 of DH-2.*0 selected and 1 new finding/],
  ];
  for (const [name, proposal, reason] of cases) {
    const p = project({ verify: ['DH-1', 'DH-2'], differs: ['DH-2'], proposals: { 'DH-2': proposal } });
    await p.cycle(true);
    const out = `${name}\n${p.lines.join('\n')}`;
    assert.deepEqual(p.calls.filter((c) => c.startsWith('confirm ')), [], out);
    assert.equal(p.confirmedLines().length, 0, out);
    assert.deepEqual(p.followUps(), [], out);
    assert.equal(p.lines.some((l) => l.startsWith('landed')), false, out);
    assert.equal(p.needs().length, 1, out);
    assert.match(p.needs()[0], reason, out);
  }
});

test('the recheck after a conflict repair whose only new finding is a should is confirmed and named', async () => {
  const ago = (minutes) => NOW - minutes * 60000;
  const ran = (id, workflow, minutes) => ({ id, workflow, task: 'DH-2', status: 'completed', stale: false, live: false, started: ago(minutes), ended: ago(minutes) });
  const p = project({ verify: ['DH-1'], stages: { 'DH-2': 'REVIEW' }, conflicts: () => [{ task: 'DH-2', at: new Date(ago(30)).toISOString() }],
    runs: [ran('run-DH-2-0', 'hornbook-conflict', 20), ran('run-DH-2-1', 'hornbook-recheck', 10)], proposals: { 'DH-2': { newFindings: [should] } } });
  await p.cycle(true);
  await p.cycle(true);
  const out = p.lines.join('\n');
  assert.deepEqual(p.calls.filter((c) => c.startsWith('confirm ')), ['confirm run-DH-2-1 sha-run-DH-2-1'], out);
  assert.equal(p.confirmedLines().filter((l) => /run-DH-2-1 of DH-2/.test(l)).length, 1, out);
  assert.deepEqual(p.needs(), [], out);
  assert.deepEqual(p.followUps(), ['follow-up: DH-2 run-DH-2-1 N1 [should]: the merge keeps an old comment'], out);
});

test('a moved-origin refusal is refreshed, checked and landed again', async () => {
  assert.ok(laneApi.MOVED_ORIGIN instanceof RegExp, 'src/lane.mjs exports MOVED_ORIGIN');
  assert.match(moved().message, laneApi.MOVED_ORIGIN);
  const p = project({ lands: [moved()] });
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land', 'lane refresh', 'lane check', 'lane land']);
  assert.deepEqual(p.needs(), [], p.lines.join('\n'));
  assert.ok(p.lines.at(-1).startsWith('landed DH-1'), p.lines.join('\n'));
  // Any other refusal of land behaves as before: one line, no refresh.
  const other = project({ lands: [new Error('the ledger does not accept the batch, nothing is pushed')] });
  await other.cycle(true);
  assert.deepEqual(other.lanes(), ['lane prep DH-1', 'lane check', 'lane land']);
  assert.equal(other.needs().length, 1, other.lines.join('\n'));
});

test('a second moved-origin refusal, or a refused refresh, stops with one line', async () => {
  const cases = [
    ['a second refusal', { lands: [moved(), moved()] }, ['lane prep DH-1', 'lane check', 'lane land', 'lane refresh', 'lane check', 'lane land']],
    ['a refused refresh', { lands: [moved()], refresh: new Error('commit 333333333333 changes src/dh-1/DH-1.txt; nothing is changed') }, ['lane prep DH-1', 'lane check', 'lane land', 'lane refresh']],
  ];
  for (const [name, options, calls] of cases) {
    const p = project(options);
    await p.cycle(true);
    assert.deepEqual(p.lanes(), calls, name);
    assert.equal(p.needs().length, 1, `${name}\n${p.lines.join('\n')}`);
    assert.equal(p.lines.some((l) => l.startsWith('landed')), false, name);
  }
});

// DH-1362: the landing runs beside the cycle, so builds and grooms keep starting while a lane is checked and landed.
// The race's other side is setImmediate: a cycle that does not wait on the held check settles in microtasks before it.
const settledFirst = (promise) => Promise.race([promise, new Promise((resolve) => setImmediate(resolve, 'still waiting'))]);
const heldLane = async () => {
  const p = project({ held: true });
  const first = await settledFirst(p.cycle(true, PO, { wait: false }));
  return { p, first };
};

test('with the check held, the cycle settles first and returns the landing, and land has not run', async () => {
  const { p, first } = await heldLane();
  assert.notEqual(first, 'still waiting', 'the cycle waited for the held check');
  assert.ok(first.landing instanceof Promise, 'the cycle returns the landing in flight');
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check']);
  p.release();
  await first.landing;
});

test('while the check is held, the next cycle starts a READY build, starts no second landing and records no recheck run', async () => {
  const { p, first } = await heldLane();
  assert.notEqual(first, 'still waiting', 'the cycle waited for the held check');
  p.io.runs = () => [{ id: 'run-DH-1-9', workflow: 'hornbook-recheck', task: 'DH-1', status: 'completed', stale: false, live: false, started: NOW - 60000, ended: NOW - 60000 }];
  p.io.propose = () => ({ ids: ['DH-7'], free: 1 });
  p.io.claim = (id) => `receipts/${id}/claim.json`;
  p.io.start = (workflow, task) => { p.calls.push(`start ${workflow} ${task}`); return { run: 'run-build-7' }; };
  const second = await settledFirst(p.cycle(true, PO, { builds: 1, wait: false }));
  assert.notEqual(second, 'still waiting', 'the second cycle waited');
  assert.equal(second.landing, first.landing, 'the second cycle reports the same landing');
  assert.ok(p.calls.includes('start hornbook-task DH-7'), p.calls.join('\n'));
  assert.ok(p.lines.some((l) => l === 'build of DH-7 started: run run-build-7'), p.lines.join('\n'));
  assert.equal(p.calls.filter((c) => c.startsWith('lane prep')).length, 1, p.calls.join('\n'));
  assert.equal(p.calls.filter((c) => c === 'lane status').length, 1, p.calls.join('\n'));
  assert.deepEqual(p.calls.filter((c) => c.startsWith('check ')), []);
  assert.deepEqual(p.needs(), []);
  p.release();
  await first.landing;
});

test('once the held check settles, the landing lands the lane once, across both cycles', async () => {
  const { p, first } = await heldLane();
  assert.notEqual(first, 'still waiting', 'the cycle waited for the held check');
  await p.cycle(true, PO, { wait: false });
  assert.deepEqual(p.calls.filter((c) => c === 'lane land'), []);
  p.release();
  await first.landing;
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land']);
  assert.equal(p.lines.filter((l) => l.startsWith('landed ')).length, 1, p.lines.join('\n'));
  assert.equal(p.memo.landing, null, 'the landing is cleared once it ends');
  assert.deepEqual(p.needs(), []);
});

test('a landing that throws outside its own try blocks says one landing stopped line, and the next cycle lands again', async () => {
  const p = project({ preps: [null] });
  await p.cycle(true);
  assert.equal(p.lines.filter((l) => l.startsWith('landing stopped: ')).length, 1, p.lines.join('\n'));
  assert.deepEqual(p.lanes(), ['lane prep DH-1']);
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane prep DH-1', 'lane check', 'lane land']);
  assert.equal(p.lines.filter((l) => l.startsWith('landing stopped: ')).length, 1, p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => l.startsWith('landed ')).length, 1, p.lines.join('\n'));
});

// DH-1367: hb lane prep refuses while an activation is written but not committed; the commit comes within minutes.
test('a prep refused for an uncommitted activation is a wait: one plain line, no hold, and the next cycles prep again', async () => {
  const refusal = () => new Error('the checkout\'s active release (next) differs from the one at HEAD (test): the activation is written but not committed; commit and push it, then prep again; nothing was prepared');
  const p = project({ verify: ['DH-1', 'DH-2'], preps: [refusal(), refusal()] });
  await p.cycle(true);
  await p.cycle(true);
  assert.deepEqual(p.needs(), [], p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => l.includes('not committed')).length, 1, p.lines.join('\n'));
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane prep DH-1 DH-2', 'lane prep DH-1 DH-2', 'lane check', 'lane land']);
  assert.deepEqual(p.needs(), [], p.lines.join('\n'));
});

test('a pump that sees hb drift waits for the landing in flight before it re-executes', async () => {
  const p = project({ held: true });
  const events = [];
  let reads = 0;
  const drift = () => ({ release: reads++ === 0 ? 'r1' : 'r2', fingerprint: null });
  // The check settles a little after the second cycle begins, as a real suite ends while the pump waits.
  const sleep = async () => { setImmediate(() => { events.push('check settled'); p.release(); }); };
  const reexec = async () => { events.push('reexec'); };
  const ran = pump('unused', PO, { io: p.io, builds: 0, grooms: 0, cycles: 3, land: true, env: {}, lock: async () => async () => {}, say: (l) => p.lines.push(l), sleep, drift, reexec });
  assert.equal(await ran, undefined);
  assert.deepEqual(events, ['check settled', 'reexec']);
  assert.equal(p.lines.filter((l) => l.startsWith('landed ')).length, 1, p.lines.join('\n'));
});

// DH-1965: the landing's fast-forward changes the hb code on disk while its release still runs. The release is held
// until a moment after the first sleep, and one task turns READY once the release has begun.
const heldRelease = ({ start }) => {
  let finish, begun;
  const events = [];
  const began = new Promise((resolve) => { begun = resolve; });
  const p = project({ releaseOn: true, releases: [new Promise((resolve) => { finish = resolve; })] });
  const release = p.io.release;
  p.io.release = (branch) => { begun(); return release(branch); };
  let offered = false;
  p.io.propose = () => (!offered && p.calls.includes('release main') ? (offered = true, { ids: ['DH-7'], free: 1 }) : { ids: [], free: 0 });
  p.io.claim = (id) => { events.push(`claim ${id}`); return `receipts/${id}/claim.json`; };
  p.io.start = (workflow, task) => { events.push(`start ${task}`); return start; };
  let sleeps = 0;
  const sleep = async () => {
    if (++sleeps > 1) return;
    await began;
    setImmediate(() => { events.push('release ended'); finish([{ step: 'upgrade', status: 'ok', detail: 'hornbook-0.0.2 is active; hornbook-0.0.1 was active' }]); });
  };
  const drift = () => ({ release: null, fingerprint: p.calls.includes('lane land') ? 'new' : 'old' });
  const handed = [];
  const reexec = async (args) => { events.push('reexec'); handed.push(args); };
  const run = (cycles) => pump('unused', PO, { io: p.io, builds: 1, grooms: 0, cycles, land: true, env: {}, lock: async () => async () => {}, say: (l) => p.lines.push(l), sleep, drift, reexec });
  return { p, events, handed, run, sleeps: () => sleeps };
};

test('while the release after a landing runs on changed hb code, the pump claims and starts a READY build, preps no second lane, and hands over once the release ends', async () => {
  const { p, events, handed, run } = heldRelease({ start: { run: 'run-build-7' } });
  assert.equal(await run(4), undefined);
  assert.deepEqual(events, ['claim DH-7', 'start DH-7', 'release ended', 'reexec']);
  assert.ok(p.lines.includes('build of DH-7 started: run run-build-7'), p.lines.join('\n'));
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land'], p.calls.join('\n'));
  assert.equal(handed.length, 1);
  assert.equal(handed[0].land, true);
  assert.ok(p.lines.some((l) => l.startsWith('the hb code changed; the pump re-executes on the current hb')), p.lines.join('\n'));
});

test('a launch the activated release refuses during the hand-over wait ends the cycles: no further sleep, and the hand-over follows the release', async () => {
  const olderHb = "this project's harness is release hornbook-0.0.2, built by hb 0.0.2; the hb you called is 0.0.1";
  const { events, run, sleeps } = heldRelease({ start: { olderHb, error: 'nothing runs until hb itself is updated' } });
  assert.equal(await run(6), undefined);
  assert.deepEqual(events, ['claim DH-7', 'start DH-7', 'release ended', 'reexec']);
  assert.equal(sleeps(), 1, 'the pump slept again after the refused launch');
});

test('projectIo runs hb lane beside the pump: a refusal is a rejected promise carrying its reason', async () => {
  const empty = fs.mkdtempSync(path.join(TEST_TMP, 'empty-'));
  assert.equal(typeof pumpModule.projectIo, 'function', 'src/pump.mjs exports projectIo');
  const io = pumpModule.projectIo(empty, PO);
  let answer;
  assert.doesNotThrow(() => { answer = io.lane('status'); });
  assert.ok(answer instanceof Promise, 'lane answers a promise');
  await assert.rejects(answer, (e) => e instanceof Error && e.message.length > 0 && !/^exited /.test(e.message));
});

// DH-1519: a task left out for a missing diff attestation is held on its reviewed head and its attestation state, so a
// recorded attestation (same head) lets it join the next lane; a task held after failed checks still waits for a new head.
const STALE = 'diff attestation missing or stale';
test('a task left out for a missing diff attestation joins the next lane once the attestation is recorded', async () => {
  const p = project({ preps: [{ ok: true, steps: [], missing: [], lines: [`DH-1: ${STALE}`] }], fastLanes: { 'DH-1': { selected: true, eligible: false, reason: STALE } } });
  await p.cycle(true);
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane drop'], 'unchanged head and attestation: still held');
  p.fastLanes['DH-1'] = { selected: true, eligible: true, reason: null };
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane drop', 'lane prep DH-1', 'lane check', 'lane land']);
});

// DH-2836: a task left out because its branch holds another open task's reviewed code waits on that task's stage.
test('a task left out for the code of another task is offered again once that task\'s stage has changed', async () => {
  const stages = { 'DH-2': 'READY' };
  const line = 'DH-1: left out: it holds the reviewed commit 0123456789ab of DH-2';
  const p = project({ stages, preps: [{ ok: false, steps: [], missing: ['DH-1'], carrying: [{ task: 'DH-1', from: [{ task: 'DH-2', stage: 'READY', commits: ['0123456789ab'] }] }], lines: [line] }] });
  await p.cycle(true);
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane drop'], 'unchanged stage of DH-2: still held');
  stages['DH-2'] = 'CLOSED';
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane drop', 'lane prep DH-1', 'lane check', 'lane land']);
  assert.equal(p.lines.filter((l) => l.includes(line) && l.includes('stage of DH-2')).length, 1, p.lines.join('\n'));
});

test('a task held after its lane\'s checks failed is not offered again with an unchanged head, whatever its attestation', async () => {
  const p = project({ checks: [{ ok: false, suspects: ['DH-1'], lines: [] }], fastLanes: { 'DH-1': { selected: true, eligible: false, reason: STALE } } });
  await p.cycle(true);
  p.fastLanes['DH-1'] = { selected: true, eligible: true, reason: null };
  await p.cycle(true);
  p.fastLanes['DH-1'] = null;
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane drop']);
});

// DH-2199: a task whose reviewed head origin's branch already holds joins the lane as a contained task: a lane of such
// tasks only is checked and landed, not dropped with the task held; a contained task whose patch differs gets its recheck.
test('the pump lands a lane of contained tasks only instead of holding the task', async () => {
  const p = project({ preps: [{ ok: true, steps: [], contained: [{ task: 'DH-1', reviewedHead: 'DH-1-head', samePatch: true }], missing: [], lines: [] }] });
  await p.cycle(true);
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land']);
  assert.equal(p.lines.some((l) => l.includes('could not join the lane')), false, p.lines.join('\n'));
  assert.ok(p.lines.some((l) => l.startsWith('landed DH-1 ')), p.lines.join('\n'));
});

test('the pump starts the recheck a contained task whose patch differs needs', async () => {
  const p = project({ preps: [{ ok: true, steps: [], contained: [{ task: 'DH-1', reviewedHead: 'DH-1-head', samePatch: false }], missing: [], lines: [] }] });
  await p.cycle(true);
  assert.ok(p.calls.includes('laneAsync recheck'), p.calls.join('\n'));
  assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land']);
});

// DH-1529: under the setting pump.release, in a Hornbook source checkout, the landing's last step syncs the checkout's
// integration branch and runs hb release --bump patch; no next lane is prepped before it ends, and a failure holds landing.
const notLanding = (p) => p.calls.filter((c) => c !== 'lane status' && !c.startsWith('laneAsync') && !c.startsWith('check ') && !c.startsWith('confirm '));
test('with pump.release on, a landed lane is released once on its integration branch before any second prep, with one release line', async (t) => {
  let time = NOW;
  t.mock.method(Date, 'now', () => time);
  let finish;
  const held = new Promise((resolve) => { finish = resolve; });
  const p = project({ releaseOn: true, releases: [held] });
  const first = await p.cycle(true, PO, { wait: false });
  await new Promise((resolve) => setImmediate(resolve));
  // The release is still running: the next cycle starts no second landing, so no lane is prepped.
  await p.cycle(true, PO, { wait: false });
  assert.deepEqual(notLanding(p), ['lane prep DH-1', 'lane check', 'lane land', 'release main']);
  p.io.activated = (sha) => {
    assert.equal(sha, 'abcdef123456');
    return new Date(NOW + 9000).toISOString();
  };
  time += 19000; // The push and post-release work took another ten seconds.
  finish([
    { step: 'upgrade', status: 'ok', detail: 'hornbook-0.0.2 is active; hornbook-0.0.1 was active' },
    { step: 'checks', status: 'ok', detail: 'wait 3 s, validate 4 s' },
    { step: 'commit', status: 'ok', detail: 'abcdef123456 Activate hornbook-0.0.2' },
  ]);
  await first.landing;
  await p.cycle(true);
  assert.deepEqual(notLanding(p), ['lane prep DH-1', 'lane check', 'lane land', 'release main', 'lane prep DH-1', 'lane check', 'lane land', 'release main']);
  const summary = 'hb release after the landing of DH-1: ok - hornbook-0.0.2 is active; hornbook-0.0.1 was active';
  assert.deepEqual(p.lines.filter((l) => l.includes('hornbook-0.0.2')), [
    `${summary}, 9 s since landing, checks: wait 3 s, validate 4 s`,
    `${summary}, 0 s since landing`,
  ]);
  assert.ok(p.lines.findIndex((l) => l.startsWith('landed ')) < p.lines.findIndex((l) => l.includes('hornbook-0.0.2')), p.lines.join('\n'));
  assert.deepEqual(p.needs(), []);
});

test('a release without configured checks omits the checks marker', async () => {
  const p = project({ releaseOn: true, releases: [[
    { step: 'upgrade', status: 'ok', detail: 'hornbook-0.0.2 is active; hornbook-0.0.1 was active' },
    { step: 'checks', status: 'ok', detail: 'none set in release.checks' },
  ]] });
  await p.cycle(true);
  assert.match(p.lines.find((l) => l.startsWith('hb release after')), /was active, \d+ s since landing$/);
});

test('a release that needs nothing names that in its one line', async () => {
  const p = project({ releaseOn: true, releases: [[{ step: 'upgrade', status: 'unchanged', detail: 'nothing was released: hornbook-0.0.1 is current' }]] });
  await p.cycle(true);
  assert.equal(p.lines.filter((l) => l.includes('nothing was released')).length, 1, p.lines.join('\n'));
});

test('a failed release or sync holds landing for the life of the pump with one NEEDS COORDINATOR line quoting it, while builds still start', async () => {
  for (const why of ['preflight: claude:po may not release to main: integration.allow does not name it', 'git merge --ff-only FETCH_HEAD: fatal: Not possible to fast-forward, aborting.']) {
    const p = project({ verify: ['DH-1', 'DH-2'], releaseOn: true, releases: [new Error(why)] });
    await p.cycle(true);
    p.io.propose = () => ({ ids: ['DH-7'], free: 1 });
    p.io.claim = (id) => `receipts/${id}/claim.json`;
    p.io.start = (workflow, task) => { p.calls.push(`start ${workflow} ${task}`); return { run: 'run-build-7' }; };
    await p.cycle(true, PO, { builds: 1 });
    await p.cycle(true, PO, { builds: 1 });
    assert.deepEqual(p.lanes(), ['lane prep DH-1 DH-2', 'lane check', 'lane land'], p.calls.join('\n'));
    assert.equal(p.calls.filter((c) => c.startsWith('release ')).length, 1, p.calls.join('\n'));
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    assert.ok(p.needs()[0].includes(why), p.needs()[0]);
    assert.match(p.needs()[0], /start the pump again/);
    assert.ok(p.calls.includes('start hornbook-task DH-7'), p.calls.join('\n'));
  }
});

// DH-1541: a release refused only because a launch holds the project launch reservation is tried again every 30 seconds,
// at most 20 more times; any other refusal stops at once.
const HELD = () => new Error('upgrade: activation refused, nothing written: a task launch or another activation holds the project launch reservation (delivery lock held by process 7 for task DH-9); retry when it ends');
const pauses = (p) => p.calls.filter((c) => c.startsWith('pause '));
const tries = (p) => p.calls.filter((c) => c.startsWith('release ')).length;

test('a release refused once while the launch reservation is held is tried again and reported released, with one wait line', async () => {
  const p = project({ releaseOn: true, releases: [HELD()] });
  await p.cycle(true);
  assert.equal(tries(p), 2, p.calls.join('\n'));
  assert.deepEqual(pauses(p), ['pause 30000']);
  assert.equal(p.lines.filter((l) => l.includes('holds the project launch reservation')).length, 1, p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => l.includes('hornbook-0.0.2 is active')).length, 1, p.lines.join('\n'));
  assert.deepEqual(p.needs(), []);
});

test('a release refused with the launch reservation held on every try stops after 21 tries and 20 waits of 30 seconds', async () => {
  const p = project({ releaseOn: true, releases: Array.from({ length: 21 }, HELD) });
  await p.cycle(true);
  assert.equal(tries(p), 21, p.calls.join('\n'));
  assert.deepEqual(pauses(p), Array(20).fill('pause 30000'));
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.match(p.needs()[0], /holds the project launch reservation.*start the pump again/);
  assert.equal(p.memo.releaseHold, true);
});

test('a release refused for any other reason stops at once with its NEEDS COORDINATOR line and no wait', async () => {
  const p = project({ releaseOn: true, releases: [new Error('upgrade: the build failed')] });
  await p.cycle(true);
  assert.equal(tries(p), 1, p.calls.join('\n'));
  assert.deepEqual(pauses(p), []);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.match(p.needs()[0], /the build failed.*start the pump again/);
});

test('with pump.release off, absent or not true, or in a source checkout that is not hb\'s own, a landing calls no release', async () => {
  for (const releaseOn of [false, undefined]) {
    const p = project({ releaseOn });
    await p.cycle(true);
    assert.deepEqual(p.lanes(), ['lane prep DH-1', 'lane check', 'lane land']);
    assert.deepEqual(p.calls.filter((c) => c.startsWith('release ')), []);
    assert.deepEqual(p.needs(), []);
  }
  // The real setting: only the value true in hornbook.json, in hb's own source checkout or a downstream project (DH-1710).
  assert.equal(typeof pumpModule.pumpReleaseOn, 'function', 'src/pump.mjs exports pumpReleaseOn');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'release-on-'));
  const own = () => true;
  const write = (pump) => fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify(pump === undefined ? {} : { pump }));
  for (const value of [false, 'true', 1, null]) { write({ release: value }); assert.equal(pumpModule.pumpReleaseOn(dir, own), false, `pump.release ${JSON.stringify(value)}`); }
  write(undefined);
  assert.equal(pumpModule.pumpReleaseOn(dir, own), false, 'no pump.release');
  write({ release: true });
  assert.equal(pumpModule.pumpReleaseOn(dir, own), true);
  assert.equal(pumpModule.pumpReleaseOn(dir), true, 'a downstream project: a folder that is not a source checkout');
  assert.equal(pumpModule.projectIo(dir, PO).releaseOn(), true);
  // Another Hornbook source checkout run with this hb stays off, as hb release refuses it.
  for (const f of ['.git/HEAD', 'bin/hb.mjs', 'src/build.mjs', 'src/identity.mjs']) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), ''); }
  assert.equal(pumpModule.pumpReleaseOn(dir), false, 'a source checkout that is not hb\'s own');
});

test('syncIntegration fast-forwards a clone whose origin is ahead, and throws on a diverged clone', () => {
  assert.equal(typeof pumpModule.syncIntegration, 'function', 'src/pump.mjs exports syncIntegration');
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'sync-'));
  const ok = (r) => { assert.ok(r.ok, r.stderr); return r.stdout.trim(); };
  const origin = path.join(root, 'origin.git'), a = path.join(root, 'a'), b = path.join(root, 'b');
  ok(git(root, 'init', '-q', '--bare', '-b', 'main', origin));
  ok(git(root, 'clone', '-q', origin, a));
  const commit = (dir, name) => { fs.writeFileSync(path.join(dir, name), name); ok(git(dir, 'add', name)); ok(git(dir, 'commit', '-q', '-m', name)); };
  ok(git(a, 'checkout', '-q', '-b', 'main'));
  commit(a, 'one');
  ok(git(a, 'push', '-q', 'origin', 'main'));
  ok(git(root, 'clone', '-q', origin, b));
  commit(b, 'two');
  ok(git(b, 'push', '-q', 'origin', 'main'));
  pumpModule.syncIntegration(a, 'main');
  assert.equal(ok(git(a, 'rev-parse', 'HEAD')), ok(git(b, 'rev-parse', 'HEAD')));
  commit(a, 'three');
  commit(b, 'four');
  ok(git(b, 'push', '-q', 'origin', 'main'));
  const before = ok(git(a, 'rev-parse', 'HEAD'));
  assert.throws(() => pumpModule.syncIntegration(a, 'main'), /ff-only|fast-forward/i);
  assert.equal(ok(git(a, 'rev-parse', 'HEAD')), before, 'a diverged clone is left as it was');
});

// DH-1992: another hb command fetching in the same checkout rewrites FETCH_HEAD between the pump's fetch and its merge.
// The stand-in is a git first on PATH that, right after the pump's own fetch, fetches another branch in the same clone.
test('syncIntegration ends on origin\'s main when another fetch in the clone lands between its fetch and its merge', { skip: process.platform === 'win32' && 'a shell stand-in for git' }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'sync-race-'));
  const ok = (r) => { assert.ok(r.ok, r.stderr); return r.stdout.trim(); };
  const origin = path.join(root, 'origin.git'), b = path.join(root, 'b');
  ok(git(root, 'init', '-q', '--bare', '-b', 'main', origin));
  ok(git(root, 'clone', '-q', origin, b));
  ok(git(b, 'checkout', '-q', '-b', 'main'));
  const commit = (name) => { fs.writeFileSync(path.join(b, name), name); ok(git(b, 'add', name)); ok(git(b, 'commit', '-q', '-m', name)); return ok(git(b, 'rev-parse', 'HEAD')); };
  const zero = commit('zero');
  commit('one');
  ok(git(b, 'push', '-q', 'origin', 'main'));
  const clones = ['diverged', 'ahead'].map((other) => { const dir = path.join(root, `a-${other}`); ok(git(root, 'clone', '-q', origin, dir)); return [other, dir]; });
  const main = commit('two');
  ok(git(b, 'push', '-q', 'origin', 'main'));
  commit('ahead');
  ok(git(b, 'push', '-q', 'origin', 'main:ahead'));
  ok(git(b, 'checkout', '-q', '-b', 'diverged', zero));
  commit('diverged');
  ok(git(b, 'push', '-q', 'origin', 'diverged'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  // Drops its own folder from PATH, runs the real git, then once fetches HB_OTHER as another command would.
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nPATH="${PATH#*:}"\ngit "$@" || exit $?\nif [ "$1" = fetch ] && [ ! -e "$HB_MARK" ]; then : > "$HB_MARK"; git fetch --quiet origin "$HB_OTHER"; fi\n', { mode: 0o755 });
  const saved = { PATH: process.env.PATH, HB_OTHER: process.env.HB_OTHER, HB_MARK: process.env.HB_MARK };
  for (const [other, dir] of clones) {
    Object.assign(process.env, { PATH: `${bin}${path.delimiter}${saved.PATH}`, HB_OTHER: other, HB_MARK: path.join(root, `${other}.mark`) });
    try { pumpModule.syncIntegration(dir, 'main'); } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    assert.ok(fs.existsSync(path.join(root, `${other}.mark`)), `the stand-in fetched ${other}`);
    assert.equal(ok(git(dir, 'rev-parse', 'HEAD')), main, `with ${other} fetched in between, the checkout ends on origin's main`);
  }
});

// DH-1725: the landing batch size comes from --lane, else pump.lane in the project's hornbook.json read at each landing,
// else 5. The fake lane records each prep's tasks; the setting is read through projectIo's own laneSetting.
const fifteen = Array.from({ length: 15 }, (_, i) => `DH-${i + 1}`);
const preps = (p) => p.lanes().filter((c) => c.startsWith('lane prep ')).map((c) => c.split(' ').slice(2));
function sized(lane) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'lane-size-'));
  const write = (value) => fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify(value === undefined ? {} : { pump: { lane: value } }));
  write(lane);
  const p = project({ verify: fifteen });
  p.io.laneSetting = pumpModule.projectIo(dir, PO).laneSetting;
  return { ...p, write };
}
const quiet = { env: {}, lock: async () => async () => {}, sleep: async () => {}, drift: () => null, builds: 0, grooms: 0, land: true };

test('pump.lane 12 preps 12 of 15 tasks at VERIFY, and a change to 8 is read at the next landing without a restart', async () => {
  const p = sized(12);
  await p.cycle(true);
  p.write(8);
  await p.cycle(true);
  assert.deepEqual(preps(p).map((t) => t.length), [12, 8]);
  assert.deepEqual(preps(p)[0], fifteen.slice(0, 12));
  assert.deepEqual(p.needs(), []);
});

test('without pump.lane a lane takes at most five tasks, and --lane 3 takes three over pump.lane 12', async () => {
  const plain = sized(undefined);
  await plain.cycle(true);
  assert.deepEqual(preps(plain).map((t) => t.length), [5]);
  const over = sized(12);
  await pump('unused', PO, { ...quiet, io: over.io, once: true, lane: 3, say: (l) => over.lines.push(l) });
  assert.deepEqual(preps(over), [['DH-1', 'DH-2', 'DH-3']]);
});

test('a pump.lane of 0, 31 or "x" gives one NEEDS COORDINATOR line naming pump.lane and 1 to 30, preps nothing, and the pump runs on', async () => {
  for (const bad of [0, 31, 'x']) {
    const p = sized(bad);
    const places = await pump('unused', PO, { ...quiet, io: p.io, cycles: 2, say: (l) => p.lines.push(l) });
    assert.deepEqual([places.builds, places.grooms], [0, 0], `${bad}: the pump ran both cycles`);
    assert.deepEqual(preps(p), [], `${bad}: nothing is prepped`);
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    assert.match(p.needs()[0], new RegExp(`pump\\.lane in hornbook\\.json is ${JSON.stringify(bad)}, not a whole number from 1 to 30`));
    assert.match(p.lines.at(-1), /^pump ended after its limit of 2 cycles/);
  }
});

test('hb pump refuses --lane 0, 31, x and --lane without --land before the pump starts', () => {
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const hb = (...args) => spawnSync(process.execPath, [cli, 'pump', '--as', PO, ...args], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  for (const value of ['0', '31', 'x']) {
    const r = hb('--land', '--lane', value);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stderr, `hb: --lane needs a whole number from 1 to 30, not "${value}"\n`);
  }
  const alone = hb('--lane', '3');
  assert.equal(alone.status, 1, alone.stderr);
  assert.match(alone.stderr, /^hb: --lane goes only with --land/);
});

test('a pump that re-executes on a new hb passes --lane on, and a pump without it passes none', async () => {
  const argv = [];
  const spawn = (cmd, args) => {
    argv.push(args);
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  const after = (a) => (a.includes('--lane') ? a[a.indexOf('--lane') + 1] : null);
  await startSuccessor('/p', { actor: PO, builds: 1, grooms: 1, cycles: 2, land: true, lane: 12 }, spawn);
  await startSuccessor('/p', { actor: PO, builds: 1, grooms: 1, cycles: 2, land: true }, spawn);
  await startSuccessor('/p', { actor: PO, builds: 1, grooms: 1, land: true, lane: 7 }, spawn);
  await startSuccessor('/p', { actor: PO, builds: 1, grooms: 1, land: true }, spawn);
  assert.deepEqual(argv.map(after), ['12', null, '7', null]);
  // pump() itself hands its --lane to the re-execution.
  const p = sized(undefined);
  const handed = [];
  let reads = 0;
  await pump('unused', PO, { ...quiet, io: p.io, cycles: 3, lane: 3, say: (l) => p.lines.push(l), drift: () => ({ release: reads++ === 0 ? 'r1' : 'r2', fingerprint: null }), reexec: async (args) => { handed.push(args); } });
  assert.deepEqual(handed.map((a) => [a.land, a.lane]), [[true, 3]]);
});

// DH-1665: the lane is filled highest priority first, in the ledger's order within one priority, up to the lane size.
test('the lane is filled highest priority first, in the ledger\'s order within one priority', async () => {
  const medium = { 'DH-1': 'medium', 'DH-2': 'medium', 'DH-3': 'medium', 'DH-4': 'medium', 'DH-5': 'medium' };
  const p = project({ verify: ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6'], priorities: { ...medium, 'DH-6': 'high' } });
  await p.cycle(true);
  assert.deepEqual(p.lanes()[0], 'lane prep DH-6 DH-1 DH-2 DH-3 DH-4');
});

// DH-1665: low comes last, and a task with no priority ranks as medium, in the ledger's order.
test('the lane ranks high, then medium or unset, then low, in the ledger\'s order within one rank', async () => {
  const p = project({ verify: ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6'], priorities: { 'DH-1': 'low', 'DH-2': 'low', 'DH-4': 'medium', 'DH-5': 'high', 'DH-6': 'medium' } });
  await p.cycle(true);
  assert.deepEqual(p.lanes()[0], 'lane prep DH-5 DH-3 DH-4 DH-6 DH-1');
});

// DH-1856: a pump that lands and releases releases first, so the repair of a task the lane left out starts on origin's
// regenerated files, also when the release finds nothing to release.
test('with pump.release on, the release of a landed lane comes before the conflict repair of the task it left out', async () => {
  const activates = [{ step: 'upgrade', status: 'ok', detail: 'hornbook-0.0.2 is active; hornbook-0.0.1 was active' }];
  const unchanged = [{ step: 'upgrade', status: 'unchanged', detail: 'nothing was released: hornbook-0.0.1 is current' }];
  for (const answer of [activates, unchanged]) {
    const p = project({ verify: ['DH-1', 'DH-2'], releaseOn: true, releases: [answer] });
    const lane = p.io.lane;
    p.io.lane = (sub, tasks) => {
      if (sub !== 'prep') return lane(sub, tasks);
      const out = lane(sub, ['DH-1']);
      return { ...out, lines: ['DH-2: conflicts with the lane on app.mjs'], conflicts: [{ task: 'DH-2', at: new Date(NOW).toISOString() }] };
    };
    p.io.start = (workflow, task) => { p.calls.push(`start ${workflow} ${task}`); return { run: `run-${workflow}-${task}` }; };
    await p.cycle(true);
    const release = p.calls.indexOf('release main'), repair = p.calls.indexOf('start hornbook-conflict DH-2');
    assert.ok(release >= 0 && repair > release, p.calls.join('\n'));
  }
});

test('only a landing that finishes during the rest starts the next cycle before the interval', async () => {
  for (const mode of ['off', 'empty', 'slow', 'early']) {
    const verify = mode === 'empty' ? [] : ['DH-1'];
    const p = project({ verify, held: true });
    const interval = Promise.withResolvers();
    const waits = [], starts = [];
    let elapsed = 0;
    const running = pump('unused', PO, {
      io: p.io, builds: 0, grooms: 0, cycles: 2, land: mode !== 'off', env: {},
      lock: async () => async () => {}, say: () => {}, drift: () => ({ release: null, fingerprint: null }),
      now: () => { starts.push(elapsed); return NOW + elapsed; },
      sleep: (ms) => { waits.push(ms); return interval.promise; },
    });
    await new Promise(setImmediate);
    assert.deepEqual(waits, [60000], mode);
    assert.deepEqual(starts, [0], mode);
    verify.length = 0;
    if (mode === 'early') {
      p.release();
      await new Promise(setImmediate);
    }
    elapsed = 60000;
    interval.resolve();
    await new Promise(setImmediate);
    if (mode === 'slow') assert.deepEqual(starts, [0, 60000], mode);
    p.release();
    await running;
    assert.deepEqual(starts, [0, mode === 'early' ? 0 : 60000], mode);
  }
});

test('three backlog wakes leave both scheduled cycles intact, including beside a landing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'pump-rest-'));
  t.after(() => removeFolder(dir));
  const init = git(dir, 'init', '-q');
  assert.ok(init.ok, init.stderr);
  const ref = path.join(dir, '.git/refs/remotes/origin/hb/backlog');
  fs.mkdirSync(path.dirname(ref), { recursive: true });
  const { ledgerMoved } = pumpModule.projectIo(dir, PO);
  for (const land of [false, true]) {
    const p = project({ held: true });
    const starts = [];
    let elapsed = 0;
    p.io.ledgerMoved = ledgerMoved;
    const run = pump('unused', PO, {
      ...quiet, land, io: p.io, cycles: 2, sleep: pumpModule.pumpSleep, say: line => p.lines.push(line),
      now: () => {
        starts.push(elapsed);
        fs.writeFileSync(ref, String(starts.length).repeat(40));
        return NOW + elapsed;
      },
    });
    const tick = async ms => {
      elapsed += ms;
      t.mock.timers.tick(ms);
      await new Promise(setImmediate);
    };
    await tick(0);
    for (let i = 1; i <= 3; i++) {
      if (i === 3) await tick(12000); // A later change waits only for the next poll.
      fs.writeFileSync(ref, 'a'.repeat(40));
      await tick(i === 3 ? 1999 : 9999);
      assert.equal(starts.length, i);
      await tick(1);
      assert.equal(starts.length, i + 1);
    }
    await tick(12000);
    fs.unlinkSync(ref);
    await tick(47999);
    assert.equal(starts.length, 4);
    await tick(1);
    p.release();
    await run;
    assert.deepEqual(starts, [0, 10000, 20000, 34000, 94000]);
    assert.match(p.lines.at(-1), /^pump ended after its limit of 2 cycles/);
  }
});
