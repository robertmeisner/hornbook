// The expanded hornbook-task and hornbook-groom graphs, driven through Archon's node rules with the real gate commands.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { archonCommand } from './fixture-archon-command.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { endRecordedPid } from './started-pid.mjs';
import { expandRounds } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const HELPER = pathToFileURL(path.join(repoRoot, 'test/started-pid.mjs')).href;
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const page = (n) => String(n).padStart(2, '0');
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const source = (name) => fs.readFileSync(path.join(repoRoot, `components/workflows/${name}/${name}.yaml`), 'utf8').replace(/\r\n/g, '\n');
const TASK = expandRounds(source('hornbook-task'), 'hornbook-task.yaml');
// The last allowed round the workflow hands to fix-check, read from the expanded graph.
const MAX = Number(TASK.match(/gate\.mjs post-fix "\$ARTIFACTS_DIR" 1 (\d+)\n/)[1]);
const GROOM = expandRounds(source('hornbook-groom'), 'hornbook-groom.yaml');

// The expanded YAML read line by line: id, depends_on, trigger_rule, when and the node's body text.
function parseNodes(yaml) {
  const lines = yaml.split('\n');
  const nodes = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^  - id: ([\w-]+)/);
    if (!m) continue;
    let end = i + 1;
    while (end < lines.length && !/^  - id: |^  # /.test(lines[end])) end++;
    const block = lines.slice(i, end);
    const dep = block.find((l) => /^    depends_on: \[/.test(l));
    const rule = block.map((l) => l.match(/^    trigger_rule: (.*)$/)).find(Boolean);
    const when = block.map((l) => l.match(/^    when: (.*)$/)).find(Boolean);
    nodes.set(m[1], {
      id: m[1],
      deps: dep ? dep.match(/\[(.*)\]/)[1].split(',').map((s) => s.trim()).filter(Boolean) : [],
      rule: rule ? rule[1].trim() : 'all_success',
      when: when ? when[1].trim() : undefined,
      body: block.join('\n'),
      lines: block,
    });
  }
  return nodes;
}

function whenTrue(when, output) {
  const expr = when.replace(/^"|"$/g, '');
  // Archon joins conditions with && (and || between such groups); the groom's grill-risk uses &&.
  if (expr.includes(' && ')) return expr.split(' && ').every((part) => whenTrue(part, output));
  let m = expr.match(/^\$([\w-]+)\.output == '(\w+)'$/);
  if (m) return output.get(m[1]) === m[2];
  m = expr.match(/^\$([\w-]+)\.output\.verdict == '(\w+)'$/);
  if (m) return output.get(m[1]) === m[2];
  m = expr.match(/^\$([\w-]+)\.output != '(\w+)'$/);
  if (m) return output.get(m[1]) !== m[2];
  throw new Error(`unknown when expression: ${when}`);
}

// Archon's rules, applied in the expanded order: a dependency that failed or was skipped skips the node unless it is
// all_done, or none_failed_min_one_success with no failed and at least one completed dependency (observed with Archon
// 0.14.0: a dependency skipped by its when does not stop such a node); a false when skips it; a continuation whose source did not complete fails; a run node takes its outcome
// from run(), which also sees the states so far.
function simulate(graph, run, after = () => {}) {
  const state = new Map();
  const output = new Map();
  const log = new Map();
  for (const [id, node] of graph) {
    const blocked = node.rule === 'none_failed_min_one_success'
      ? node.deps.some((d) => state.get(d) === 'failed') || !node.deps.some((d) => state.get(d) === 'completed')
      : node.rule !== 'all_done' && node.deps.some((d) => state.get(d) !== 'completed');
    if (blocked) { state.set(id, 'skipped'); continue; }
    if (node.when && !whenTrue(node.when, output)) { state.set(id, 'skipped'); continue; }
    const resumed = node.body.match(/^    context: \{ resume: ([\w-]+) \}$/m)?.[1];
    if (resumed && state.get(resumed) !== 'completed') { state.set(id, 'failed'); output.set(id, ''); continue; }
    const res = run(id, node, state);
    state.set(id, res.state);
    output.set(id, res.output ?? '');
    log.set(id, res);
    after(id, res);
  }
  return { state, output, log };
}

// --- real gate helpers ---

function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env, HB_HEAVY_CHECKS: '0' };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}
const as = (node, run = 'run1') => ({ WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) });
const head = (cwd) => git(cwd, 'rev-parse', 'HEAD');
const commit = (cwd) => {
  fs.appendFileSync(path.join(cwd, 'f'), 'x\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'fix');
};
const clean = (cwd) => git(cwd, 'status', '--porcelain') === '';

// A repository with one commit, copied per scenario so each starts at the same place.
const TEMPLATE = (() => {
  const dir = tmp('hb-rw-template-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 't');
  git(dir, 'config', 'user.email', 't@t');
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), '\n.archon/\n');
  fs.writeFileSync(path.join(dir, 'f'), '0\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'c0');
  return dir;
})();

// Runs the generated hornbook-task graph for one scenario. Model and script node outcomes come from the scenario;
// fix-check, the round checks, review-cycle and final-gate run the real gate commands.
function taskScenario(scenario) {
  const cwd = tmp('hb-rw-');
  fs.cpSync(TEMPLATE, cwd, { recursive: true });
  const art = tmp('hb-rw-art-');
  const shared = path.join(cwd, '.archon/workflows/hornbook/.shared');
  writeJson(path.join(shared, 'identity.json'), { release: 'r1' });
  // A scenario may give the run a node detail for the gates' run-state read; the stub answers without Archon.
  let gateEnv = scenario.gateEnv ?? {};
  if (scenario.runDetail) gateEnv = { ...gateEnv, ...archonCommand(art, scenario.runDetail) };
  const childPid = path.join(art, 'child.pid');
  const fixture = path.join(art, 'check-fixture.mjs');
  if (scenario.infrastructure) {
    // The check writes its own pid and start time before it starts its work, so a cleanup after a gate failure can end it
    // with endRecordedPid (DH-174).
    fs.writeFileSync(fixture, [
      "import fs from 'node:fs';",
      `import { startTimeOf } from ${JSON.stringify(HELPER)};`,
      'fs.writeFileSync(process.argv[2], JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));',
      "fs.writeFileSync(process.argv[3], '');",
      'setInterval(() => {}, 60000);',
    ].join('\n'));
    scenario.cleanup?.(async () => {
      let record;
      try { record = JSON.parse(fs.readFileSync(childPid, 'utf8')); } catch { return; }
      await endRecordedPid(record.pid, record.startTime, { graceMs: 0 });
    });
  }
  const runs = path.join(art, 'check-runs.log').replace(/\\/g, '/');
  const command = scenario.infrastructure ? `"${process.execPath}" "${fixture}" "${childPid}" "${path.join(art, 'test.ready')}"` : `node -e "require('fs').appendFileSync('${runs}','x');process.exit(require('fs').readFileSync('f','utf8').trim().split('\\n').length <= ${scenario.failUntil ?? 0} ? 1 : 0)"`;
  writeJson(path.join(shared, 'checks.json'), { test: command });
  if (scenario.infrastructure) writeJson(path.join(shared, 'check-limit.json'), { seconds: 0.1 });
  const forge = (n) => {
    const review = readJson(path.join(art, `reviews/${page(n)}.json`));
    writeJson(path.join(art, `fixes/${page(n)}.json`), { n: Number(n), reviewed: review.head, head: head(cwd), tree: git(cwd, 'rev-parse', 'HEAD^{tree}') });
  };
  const roundCheck = () => {
    const guard = gate(cwd, ['rounds-ok', art], gateEnv);
    if (guard.status !== 0) return { state: 'failed', output: 'failed', stderr: guard.stderr };
    const done = gate(cwd, ['approved', art]);
    return { state: 'completed', output: done.status === 0 ? 'settled' : 'open' };
  };
  const run = (id) => {
    let m = id.match(/^review-head-r(\d+)$/);
    if (m) {
      const r = gate(cwd, ['head', art, m[1]], as(id));
      return r.status === 0 ? { state: 'completed' } : { state: 'failed', stderr: r.stderr };
    }
    m = id.match(/^review-r(\d+)$/);
    if (m) {
      const verdict = scenario.reviews?.[m[1]];
      return verdict === undefined || verdict === 'fail' ? { state: 'failed' } : { state: 'completed', output: verdict };
    }
    m = id.match(/^save-review-r(\d+)$/);
    if (m) {
      const r = gate(cwd, ['save-review', art, m[1]], as(id), JSON.stringify({ verdict: scenario.reviews[m[1]], findings: scenario.findings?.[m[1]] ?? [] }));
      if (r.status !== 0) return { state: 'failed', stderr: r.stderr };
      const route = gate(cwd, ['fix-route', art, m[1]], { ...as(id), ...(scenario.infrastructure && { HB_TEST_CHECK_READY: art }) });
      return route.status === 0 ? { state: 'completed', output: route.stdout.trim() } : { state: 'failed', stderr: route.stderr };
    }
    m = id.match(/^fix-r(\d+)$/);
    if (m) {
      const action = scenario.fix?.[m[1]] ?? 'commit';
      if (action === 'fail') return { state: 'failed' };
      if (action === 'commit' || action === 'commit-fail') commit(cwd);
      if (scenario.forge?.includes(Number(m[1]))) forge(m[1]);
      return { state: action === 'commit-fail' ? 'failed' : 'completed' };
    }
    m = id.match(/^fix-check-r(\d+)$/);
    if (m) {
      let r = gate(cwd, ['fixed', art, m[1]], as(id));
      if (r.status === 0) r = gate(cwd, ['post-fix', art, m[1], String(MAX)], { ...as(id), ...(scenario.infrastructure && { HB_TEST_CHECK_READY: art }) });
      return { state: r.status === 0 ? 'completed' : 'failed', output: r.stdout.trim(), stderr: r.stderr };
    }
    if (/^review-cycle-check-r\d+$/.test(id)) return roundCheck();
    if (id === 'review-cycle') {
      const guard = gate(cwd, ['rounds-ok', art], gateEnv);
      if (guard.status !== 0) return { state: 'failed', output: 'review-cycle stopped: a round failed', stderr: guard.stderr };
      const done = gate(cwd, ['approved', art]);
      return done.status === 0
        ? { state: 'completed', output: 'review-cycle settled' }
        : { state: 'failed', output: 'review-cycle reached its limit of 3 rounds without settling' };
    }
    if (id === 'final-gate') {
      const guard = gate(cwd, ['rounds-ok', art], gateEnv);
      const done = guard.status === 0 ? gate(cwd, ['approved', art]) : guard;
      return { state: guard.status === 0 && done.status === 0 && clean(cwd) ? 'completed' : 'failed', stderr: guard.status === 0 ? '' : guard.stderr };
    }
    if (id === 'verify') return { state: scenario.verify ?? 'completed' };
    // These scenarios report no coordinator stop, so the decision node prints `none` and the wait is skipped.
    if (id === 'implement-decision') return { state: 'completed', output: 'none' };
    return { state: 'completed' };
  };
  const result = simulate(parseNodes(TASK), run, (id) => scenario.after?.(id, { cwd, art }));
  // How many times the full check command ran, for the scenarios that count them.
  result.checkRuns = fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').length : 0;
  return result;
}

// hornbook-groom carries no guard or continue_after: its check output is the settled predicate the scenario gives.
function groomScenario(settledRounds, grillRoute = 'pair') {
  // A check after a settled round reads the latest saved round, so it stays settled when the round is skipped.
  const settled = (r) => settledRounds.some((k) => k <= r);
  return simulate(parseNodes(GROOM), (id) => {
    const m = id.match(/^refine-cycle-check-r(\d+)$/);
    if (m) return { state: 'completed', output: settled(Number(m[1])) ? 'settled' : 'open' };
    if (id === 'refine-cycle') {
      return settledRounds.length
        ? { state: 'completed', output: 'refine-cycle settled' }
        : { state: 'failed', output: 'refine-cycle reached its limit of 3 rounds without settling' };
    }
    // A round with material findings: the route sends its synthesis to the model step.
    if (/^synthesis-route-r\d+$/.test(id)) return { state: 'completed', output: 'merge' };
    if (/^resume-route-r\d+$/.test(id)) return { state: 'completed', output: 'resume' };
    if (/^grill-route-r\d+$/.test(id)) return { state: 'completed', output: grillRoute };
    return { state: 'completed' };
  });
}

test('the expanded hornbook-task guards every check and waits on the previous fix-check', () => {
  const graph = parseNodes(TASK);
  assert.ok(!graph.has('review-head-r4'), 'no round past the limit exists');
  assert.deepEqual(graph.get('fix-check-r1').deps, ['fix-r1']);
  assert.equal(graph.get('fix-check-r1').when, undefined);
  assert.equal(graph.get('fix-check-r1').rule, 'all_success');
  assert.deepEqual(graph.get('review-head-r2').deps, ['review-cycle-check-r1', 'fix-check-r1', 'verify']);
  assert.deepEqual(graph.get('review-head-r3').deps, ['review-cycle-check-r2', 'fix-check-r2', 'verify']);
  for (const r of [1, 2, 3]) {
    assert.deepEqual(graph.get(`review-cycle-check-r${r}`).deps, [`first-look-r${r}`, `fix-check-r${r}`, ...(r === 1 ? [] : [`review-cycle-check-r${r - 1}`])]);
    // The first look and the review of a round start together, and nothing that judges the change waits for the look (DH-3098).
    assert.deepEqual(graph.get(`first-look-r${r}`).deps, [`review-head-r${r}`]);
    assert.deepEqual(graph.get(`review-r${r}`).deps, [`review-head-r${r}`]);
    assert.deepEqual([...graph.values()].filter((n) => n.deps.includes(`first-look-r${r}`)).map((n) => n.id), [`review-cycle-check-r${r}`]);
    assert.equal(graph.get(`review-cycle-check-r${r}`).rule, 'all_done');
    assert.match(graph.get(`review-cycle-check-r${r}`).body, /rounds-ok "\$ARTIFACTS_DIR"; then echo failed; exit 1; fi/);
    assert.match(graph.get(`review-cycle-check-r${r}`).body, /approved "\$ARTIFACTS_DIR"; then echo settled; else echo open; fi/);
    assert.match(graph.get(`fix-check-r${r}`).body, /gate\.mjs post-fix/);
    assert.match(graph.get(`review-r${r}`).body, /post-fix\/<round>\/checks\.json/);
    assert.match(graph.get(`fix-r${r}`).body, /post-fix\/<round>\/checks\.json/);
    assert.match(graph.get(`fix-check-r${r}`).body, new RegExp(`gate\\.mjs fixed "\\$ARTIFACTS_DIR" ${r}\\n`));
    assert.match(graph.get(`review-head-r${r}`).body, new RegExp(`gate\\.mjs head "\\$ARTIFACTS_DIR" ${r}\\n`));
  }
  assert.equal(graph.get('review-cycle').rule, 'all_done');
  assert.match(graph.get('review-cycle').body, /rounds-ok "\$ARTIFACTS_DIR"; then echo "review-cycle stopped: a round failed"; exit 1; fi/);
  assert.match(graph.get('review-cycle').body, /reached its limit of 3 rounds without settling/);
  assert.match(graph.get('final-gate').body, /commits "\$ARTIFACTS_DIR"\n[^]*rounds-ok "\$ARTIFACTS_DIR"\n[^]*checks "\$ARTIFACTS_DIR" final-gate/);
});

test('a fix that committed nothing fails its round and skips every later node and check', () => {
  const { state, log } = taskScenario({ reviews: { 1: 'changes' }, fix: { 1: 'none' } });
  assert.equal(state.get('fix-check-r1'), 'failed');
  assert.match(log.get('fix-check-r1').stderr.trimEnd().split('\n').at(-1), /^GATE FAILED: round 1: fix-r1 committed nothing; HEAD is still [0-9a-f]{40}; findings in reviews\/01\.json$/);
  assert.equal(state.get('review-cycle-check-r1'), 'failed');
  for (const r of [2, 3]) {
    for (const id of ['review-head', 'review', 'save-review', 'fix', 'fix-check']) assert.equal(state.get(`${id}-r${r}`), 'skipped', `${id}-r${r}`);
    assert.equal(state.get(`review-cycle-check-r${r}`), 'skipped', `review-cycle-check-r${r}`);
  }
  assert.equal(state.get('review-cycle'), 'failed');
  assert.equal(state.get('final-gate'), 'failed');
});

test('a fix that moves HEAD starts the next round, which can approve and settle', () => {
  const { state, output } = taskScenario({ reviews: { 1: 'changes', 2: 'approve' }, fix: { 1: 'commit' } });
  assert.equal(state.get('fix-check-r1'), 'completed');
  assert.equal(state.get('review-cycle-check-r1'), 'completed');
  assert.equal(output.get('review-cycle-check-r1'), 'open');
  assert.equal(state.get('review-head-r2'), 'completed');
  assert.equal(state.get('review-r2'), 'completed');
  assert.equal(state.get('fix-r2'), 'skipped', 'an approving review skips its fix');
  assert.equal(state.get('fix-check-r2'), 'skipped');
  assert.equal(state.get('review-cycle-check-r2'), 'completed');
  assert.equal(output.get('review-cycle-check-r2'), 'settled');
  assert.equal(state.get('review-head-r3'), 'skipped');
  assert.equal(state.get('review-cycle-check-r3'), 'skipped');
  assert.equal(state.get('review-cycle'), 'completed');
  assert.equal(output.get('review-cycle'), 'review-cycle settled');
  assert.equal(state.get('final-gate'), 'completed');
});

test('an approving round 1 skips the fix and settles at once', () => {
  const { state, output } = taskScenario({ reviews: { 1: 'approve' } });
  assert.equal(state.get('fix-r1'), 'skipped');
  assert.equal(state.get('fix-check-r1'), 'skipped');
  assert.equal(state.get('review-cycle-check-r1'), 'completed');
  assert.equal(output.get('review-cycle-check-r1'), 'settled');
  for (const r of [2, 3]) {
    assert.equal(state.get(`review-head-r${r}`), 'skipped');
    assert.equal(state.get(`review-cycle-check-r${r}`), 'skipped');
  }
  assert.equal(state.get('review-cycle'), 'completed');
  assert.equal(state.get('final-gate'), 'completed');
});

test('a failed fix skips its check and stops the loop at the guard', () => {
  const { state, output } = taskScenario({ reviews: { 1: 'changes' }, fix: { 1: 'fail' } });
  assert.equal(state.get('fix-r1'), 'failed');
  assert.equal(state.get('fix-check-r1'), 'skipped');
  assert.equal(state.get('review-cycle-check-r1'), 'failed');
  for (const r of [2, 3]) {
    for (const id of ['review-head', 'review', 'save-review', 'fix', 'fix-check']) assert.equal(state.get(`${id}-r${r}`), 'skipped');
    assert.equal(state.get(`review-cycle-check-r${r}`), 'skipped');
  }
  assert.equal(state.get('review-cycle'), 'failed');
  assert.equal(output.get('review-cycle'), 'review-cycle stopped: a round failed');
  assert.equal(state.get('final-gate'), 'failed');
});

test('a failed review node fails its round check at once, skips the later checks, and both gate messages name the cause', () => {
  const error = "Node 'review-r1' failed: provider reported unknown: API Error: 400 Content Exists Risk";
  const { state, log } = taskScenario({ reviews: { 1: 'fail' }, runDetail: { nodes: [{ nodeId: 'review-r1', state: 'failed', error }] } });
  assert.equal(state.get('review-cycle-check-r1'), 'failed');
  for (const r of [2, 3]) assert.equal(state.get(`review-cycle-check-r${r}`), 'skipped', `review-cycle-check-r${r}`);
  assert.equal(state.get('review-cycle'), 'failed');
  assert.equal(state.get('final-gate'), 'failed');
  for (const id of ['review-cycle', 'final-gate']) {
    assert.match(log.get(id).stderr, /review-r1 failed:/, id);
    assert.match(log.get(id).stderr, /Content Exists Risk/, id);
  }
});

test('a failed fix with a forged receipt and no checks leaves the loop open and fails the final gate', () => {
  const { state, output } = taskScenario({ reviews: { 1: 'changes' }, fix: { 1: 'commit-fail' }, forge: [1] });
  assert.equal(state.get('fix-r1'), 'failed');
  assert.equal(state.get('fix-check-r1'), 'skipped');
  // The guard accepts a fix whose checks have not run yet (DH-723); nothing approves it, so no round settles.
  assert.equal(output.get('review-cycle-check-r1'), 'open');
  for (const r of [2, 3]) assert.equal(state.get(`review-head-r${r}`), 'skipped');
  assert.equal(state.get('review-cycle'), 'failed');
  assert.equal(output.get('review-cycle'), 'review-cycle reached its limit of 3 rounds without settling');
  assert.equal(state.get('final-gate'), 'failed', 'final-gate fails at its approved check');
});

test('a failed check is not read as open and stops the loop', () => {
  const { state } = taskScenario({
    reviews: { 1: 'changes' }, fix: { 1: 'commit' },
    after: (id, { art }) => { if (id === 'fix-check-r1') fs.rmSync(path.join(art, 'reviews/01.json')); },
  });
  assert.equal(state.get('fix-check-r1'), 'completed');
  assert.equal(state.get('review-cycle-check-r1'), 'failed');
  assert.equal(state.get('review-head-r2'), 'skipped');
  assert.equal(state.get('review-cycle'), 'failed');
  assert.equal(state.get('final-gate'), 'failed');
});

test('a saved review with no match in its captured head fails the round it belongs to', () => {
  const { state } = taskScenario({
    reviews: { 1: 'changes' }, fix: { 1: 'commit' },
    after: (id, { art }) => {
      if (id !== 'save-review-r1') return;
      const file = path.join(art, 'review-heads/01.json');
      writeJson(file, { ...readJson(file), head: '0'.repeat(40) });
    },
  });
  assert.equal(state.get('fix-check-r1'), 'completed');
  assert.equal(state.get('review-cycle-check-r1'), 'failed');
  assert.equal(state.get('review-cycle'), 'failed');
});

test('a captured head with no saved review fails the round it belongs to', () => {
  const { state } = taskScenario({
    reviews: { 1: 'changes' }, fix: { 1: 'commit' },
    after: (id, { art }) => { if (id === 'save-review-r1') fs.rmSync(path.join(art, 'reviews/01.json')); },
  });
  assert.equal(state.get('review-cycle-check-r1'), 'failed');
  assert.equal(state.get('final-gate'), 'failed');
});

test('cross-round evidence: breaking a round-1 receipt fails the round-2 check', () => {
  const { state } = taskScenario({
    reviews: { 1: 'changes', 2: 'changes' }, fix: { 1: 'commit', 2: 'commit' },
    after: (id, { art }) => {
      if (id !== 'fix-check-r2') return;
      writeJson(path.join(art, 'fixes/01.json'), { n: 1, reviewed: '0'.repeat(40), head: '1'.repeat(40), tree: 't' });
    },
  });
  assert.equal(state.get('review-cycle-check-r1'), 'completed');
  assert.equal(state.get('fix-check-r2'), 'completed');
  assert.equal(state.get('review-cycle-check-r2'), 'failed');
  assert.equal(state.get('review-head-r3'), 'skipped');
  assert.equal(state.get('review-cycle-check-r3'), 'skipped');
});

test('a failure in round 2 skips round 3 and stops the loop', () => {
  const { state, output } = taskScenario({ reviews: { 1: 'changes', 2: 'changes' }, fix: { 1: 'commit', 2: 'none' } });
  assert.equal(state.get('review-cycle-check-r1'), 'completed');
  assert.equal(state.get('fix-check-r2'), 'failed');
  assert.equal(state.get('review-cycle-check-r2'), 'failed');
  assert.equal(state.get('review-head-r3'), 'skipped');
  assert.equal(state.get('review-cycle-check-r3'), 'skipped');
  assert.equal(output.get('review-cycle'), 'review-cycle stopped: a round failed');
  assert.equal(state.get('final-gate'), 'failed');
});

test('three changed rounds that keep moving HEAD reach the limit without a fourth round', () => {
  const { state, output } = taskScenario({ reviews: { 1: 'changes', 2: 'changes', 3: 'changes' }, fix: { 1: 'commit', 2: 'commit', 3: 'commit' } });
  for (const r of [1, 2, 3]) {
    assert.equal(state.get(`fix-check-r${r}`), 'completed');
    assert.equal(output.get(`review-cycle-check-r${r}`), 'open');
  }
  assert.equal(state.get('review-cycle'), 'failed');
  assert.equal(output.get('review-cycle'), 'review-cycle reached its limit of 3 rounds without settling');
  assert.equal(state.get('final-gate'), 'failed');
});

test('failed checks force a fix after approval and the repaired tree settles', () => {
  let first;
  const { state, output, checkRuns } = taskScenario({ reviews: { 1: 'changes', 2: 'approve', 3: 'approve' }, failUntil: 2,
    after: (id, { art }) => {
      if (id === 'fix-check-r1') assert.equal(fs.existsSync(path.join(art, 'post-fix')), false, 'fix 1 waits for the next review');
      if (id === 'save-review-r2') first = readJson(path.join(art, 'post-fix/1/checks.json'))[0];
    },
  });
  assert.equal(first.exitCode, 1);
  assert.equal(first.step, 'post-fix');
  assert.ok(first.command && first.head && fs.existsSync(first.log));
  assert.equal(output.get('review-cycle-check-r1'), 'open');
  assert.equal(output.get('save-review-r2'), 'fix', 'an approving review with a failing full check routes to another fix');
  assert.equal(state.get('fix-r2'), 'completed');
  assert.equal(state.get('fix-check-r2'), 'completed');
  assert.equal(output.get('review-cycle-check-r2'), 'open');
  assert.equal(output.get('save-review-r3'), 'skip');
  assert.equal(state.get('fix-r3'), 'skipped');
  assert.equal(output.get('review-cycle-check-r3'), 'settled');
  assert.equal(checkRuns, 2, 'one full run per approving review, none for a fix between');
  assert.equal(state.get('final-gate'), 'completed');
});

test('fix rounds 1 and 2 then an approving review 3 run the full checks once, for fix 2', () => {
  let afterFix2;
  const { state, output, checkRuns } = taskScenario({ reviews: { 1: 'changes', 2: 'changes', 3: 'approve' },
    after: (id, { art }) => { if (id === 'fix-check-r2') afterFix2 = fs.existsSync(path.join(art, 'post-fix')); },
  });
  assert.equal(afterFix2, false, 'no full checks before the next review');
  assert.equal(checkRuns, 1);
  assert.equal(output.get('save-review-r3'), 'skip');
  assert.equal(state.get('review-cycle'), 'completed');
  assert.equal(state.get('final-gate'), 'completed');
});

test('a fix in the last allowed round runs its full checks at once, and approval needs the passing result', () => {
  const { state, output, checkRuns } = taskScenario({ reviews: { 1: 'changes', 2: 'changes', 3: 'changes' }, failUntil: 0 });
  assert.equal(state.get('fix-check-r3'), 'completed');
  assert.equal(checkRuns, 1, 'only the last fix ran the full checks');
  assert.equal(output.get('review-cycle'), 'review-cycle reached its limit of 3 rounds without settling');
  assert.equal(state.get('final-gate'), 'failed');
});

test('failed checks exhaust the review limit and a timeout blocks the next review', (t) => {
  const exhausted = taskScenario({ reviews: { 1: 'changes', 2: 'approve', 3: 'approve' }, failUntil: 9 });
  assert.equal(exhausted.state.get('fix-r3'), 'completed');
  assert.equal(exhausted.state.get('review-cycle'), 'failed');
  assert.match(exhausted.output.get('review-cycle'), /reached its limit/);
  assert.equal(exhausted.state.get('final-gate'), 'failed');
  const timed = taskScenario({ reviews: { 1: 'changes', 2: 'approve' }, infrastructure: true, cleanup: (fn) => t.after(fn),
    after: (id, { art }) => {
      if (id !== 'save-review-r2') return;
      const record = JSON.parse(fs.readFileSync(path.join(art, 'child.pid'), 'utf8'));
      assert.throws(() => process.kill(record.pid, 0), { code: 'ESRCH' }, 'the timed-out fixture must be gone before the gate returns');
      fs.rmSync(path.join(art, 'child.pid'));
    },
  });
  assert.equal(timed.state.get('save-review-r2'), 'failed');
  assert.equal(timed.state.get('fix-r2'), 'skipped');
  assert.equal(timed.state.get('final-gate'), 'failed');
});

test('hornbook-groom settles in round 2 without a round 3, or fails at its limit without extra rounds', () => {
  const settled = groomScenario([2]);
  assert.equal(settled.output.get('refine-cycle-check-r1'), 'open');
  assert.equal(settled.state.get('draft-r2'), 'completed');
  assert.equal(settled.output.get('refine-cycle-check-r2'), 'settled');
  for (const id of ['draft', 'check-proposal', 'resume-route', 'grill-route', 'grill-structure', 'grill-structure-fresh', 'grill-risk', 'grill-risk-fresh', 'save-grills', 'synthesize', 'synthesize-fresh', 'save-synthesis']) {
    assert.equal(settled.state.get(`${id}-r3`), 'skipped', `${id}-r3`);
  }
  // A resuming round runs the standard reviewers and skips their twins.
  for (const id of ['grill-structure', 'grill-risk', 'synthesize']) assert.deepEqual([settled.state.get(`${id}-r2`), settled.state.get(`${id}-fresh-r2`)], ['completed', 'skipped'], id);
  assert.equal(settled.output.get('refine-cycle-check-r3'), 'settled');
  assert.equal(settled.state.get('refine-cycle'), 'completed');

  const limit = groomScenario([]);
  for (const r of [1, 2, 3]) assert.equal(limit.output.get(`refine-cycle-check-r${r}`), 'open');
  assert.equal(limit.state.get('refine-cycle'), 'failed');
  assert.equal(limit.output.get('refine-cycle'), 'refine-cycle reached its limit of 3 rounds without settling');
  assert.ok(!parseNodes(GROOM).has('draft-r4'), 'no round past the limit exists');
});

test('a combined grill route runs grill-structure alone in every round, and each round still saves and settles', () => {
  const combined = groomScenario([2], 'combined');
  for (const r of [1, 2]) {
    assert.equal(combined.state.get(`grill-risk-r${r}`), 'skipped', `grill-risk-r${r}`);
    assert.equal(combined.state.get(`save-grills-r${r}`), 'completed', `save-grills-r${r}`);
    assert.equal(combined.state.get(`save-synthesis-r${r}`), 'completed', `save-synthesis-r${r}`);
  }
  assert.equal(combined.state.get('grill-structure-r1'), 'completed');
  assert.deepEqual([combined.state.get('grill-structure-r2'), combined.state.get('grill-structure-fresh-r2'), combined.state.get('grill-risk-fresh-r2')], ['completed', 'skipped', 'skipped']);
  assert.equal(combined.output.get('refine-cycle-check-r2'), 'settled');
  assert.equal(combined.state.get('refine-cycle'), 'completed');
  // The pair route runs both reviewers, as before.
  const pair = groomScenario([1]);
  assert.deepEqual([pair.state.get('grill-structure-r1'), pair.state.get('grill-risk-r1'), pair.state.get('save-grills-r1')], ['completed', 'completed', 'completed']);
});

test('a quiet round skips only the synthesis model step: the round\'s own save node still runs', () => {
  const graph = parseNodes(GROOM);
  assert.deepEqual(graph.get('save-synthesis-r1').deps, ['synthesis-route-r1', 'synthesize-r1']);
  assert.equal(graph.get('save-synthesis-r1').rule, 'none_failed_min_one_success');
  const { state, output } = simulate(graph, (id) => {
    if (/^synthesis-route-r\d+$/.test(id)) return { state: 'completed', output: 'quiet' };
    if (/^refine-cycle-check-r\d+$/.test(id)) return { state: 'completed', output: 'settled' };
    return { state: 'completed', output: id === 'refine-cycle' ? 'refine-cycle settled' : '' };
  });
  assert.equal(state.get('synthesize-r1'), 'skipped');
  assert.equal(state.get('save-synthesis-r1'), 'completed');
  assert.equal(output.get('refine-cycle-check-r1'), 'settled');
  // A round that never started has no completed dependency, so its save node stays skipped.
  for (const id of ['synthesis-route-r2', 'synthesize-r2', 'save-synthesis-r2', 'save-synthesis-r3']) assert.equal(state.get(id), 'skipped', id);
  assert.equal(state.get('final-gate'), 'completed');
});

test('a refused proposal makes the next round start its reviewers and synthesis fresh, and so every round after it', () => {
  const graph = parseNodes(GROOM);
  assert.match(graph.get('check-proposal-r1').body, /proposal-refusal\.txt/);
  const run = (refuseThrough, failed = new Set(), open = new Set()) => {
    const routes = new Map();
    return simulate(graph, (id, node, state) => {
      const n = Number(id.match(/\d+$/)?.[0]);
      if (failed.has(id)) return { state: 'failed' };
      if (id.startsWith('check-proposal-r') && n <= refuseThrough) return { state: 'failed' };
      // A round's check is settled exactly when its synthesis saved; state holds node states, not outputs.
      const saved = (k) => state.get(`save-synthesis-r${k}`) === 'completed';
      if (id.startsWith('refine-cycle-check-r')) return { state: 'completed', output: saved(n) && !open.has(n) ? 'settled' : 'open' };
      if (id === 'refine-cycle') {
        const settled = saved(3);
        return { state: settled ? 'completed' : 'failed', output: settled ? 'refine-cycle settled' : 'refine-cycle reached its limit of 3 rounds without settling' };
      }
      if (id === 'final-gate') return { state: saved(3) ? 'completed' : 'failed' };
      // The gate's rule: fresh after a refused draft or after a round that itself ran fresh.
      if (id.startsWith('resume-route-r')) {
        const choice = state.get(`check-proposal-r${n - 1}`) === 'failed' || routes.get(n - 1) === 'fresh' ? 'fresh' : 'resume';
        routes.set(n, choice);
        return { state: 'completed', output: choice };
      }
      if (id.startsWith('synthesis-route-r')) return { state: 'completed', output: routes.get(n) === 'fresh' ? 'merge_fresh' : 'merge' };
      if (id.startsWith('grill-route-r')) return { state: 'completed', output: 'pair' };
      return { state: 'completed' };
    });
  };
  // Round 2 finds blockers, so round 3 runs too.
  const refusedOnce = run(1, new Set(), new Set([2]));
  assert.equal(refusedOnce.state.get('grill-structure-r1'), 'skipped');
  // Round 2 and round 3 both run their reviewers and synthesis on the fresh twins; nothing tries to resume a session that was never saved.
  for (const r of [2, 3]) {
    assert.equal(refusedOnce.output.get(`resume-route-r${r}`), 'fresh');
    for (const id of ['grill-structure', 'grill-risk', 'synthesize']) {
      assert.equal(refusedOnce.state.get(`${id}-fresh-r${r}`), 'completed', `${id}-fresh-r${r}`);
      assert.equal(refusedOnce.state.get(`${id}-r${r}`), 'skipped', `${id}-r${r}`);
    }
    assert.equal(refusedOnce.state.get(`save-grills-r${r}`), 'completed');
    assert.equal(refusedOnce.state.get(`save-synthesis-r${r}`), 'completed');
  }
  assert.equal(refusedOnce.state.get('refine-cycle'), 'completed');
  assert.equal(refusedOnce.state.get('final-gate'), 'completed');
  // Every node that resumes another has a source that ran, in every route the graph can take.
  for (const [id, node] of graph) {
    const source = node.body.match(/^    context: \{ resume: ([\w-]+) \}$/m)?.[1];
    if (source) assert.ok(graph.has(source), `${id} resumes ${source}`);
  }
  const exhausted = run(3);
  for (const n of [1, 2, 3]) assert.equal(exhausted.state.get(`check-proposal-r${n}`), 'failed');
  assert.equal(exhausted.state.get('final-gate'), 'failed');
  assert.ok(!graph.has('draft-r4'));
  // A synthesis that did not complete for another reason is not recovered: the next round's continuation fails as before.
  const incomplete = run(0, new Set(['synthesize-r1']));
  assert.equal(incomplete.state.get('synthesize-r1'), 'failed');
  assert.equal(incomplete.state.get('grill-structure-r2'), 'completed');
  assert.equal(incomplete.state.get('synthesize-r2'), 'failed');
  assert.equal(incomplete.state.get('save-synthesis-r2'), 'skipped');
  assert.equal(incomplete.state.get('synthesize-r3'), 'failed');
  assert.equal(incomplete.output.get('refine-cycle-check-r1'), 'open');
  assert.equal(incomplete.state.get('refine-cycle'), 'failed');
  assert.equal(incomplete.state.get('final-gate'), 'failed');
});
