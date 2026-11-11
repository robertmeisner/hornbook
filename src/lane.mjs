// hb lane: several reviewed tasks integrated as one batch. `prep` builds a chain of merge commits, one per task in the
// order given, on a temporary worktree on top of origin's integration branch; `check` runs the active release's checks
// once, on the head of the chain; `land` pushes that head and records one verify receipt per task and nothing else: a
// recheck is recorded by its reviewer, never by the lane. Each task keeps its
// own compared range (the lane before its merge .. its merge commit), so the ledger's range check and the independent
// recheck of a changed patch work per task as they do for harness-integrate. The lane never accepts a task.
// The state file is an index only: every value that carries authority is read again from git, origin or the ledger.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { actorOf, fetchBranch, taskScript } from './archon.mjs';
import { checkExecution, checksOf, keptHostCheck, keptPass, lockDir, mergeSuffix, openIntegration, permission, push, targetLock, withLock } from './integrate.mjs';
import { readActive } from './project.mjs';
import { exists, git, readJson, writeJsonAtomic } from './util.mjs';
import { composedLines, wordMergeFile } from './wordmerge.mjs';

const ACTOR = /^[a-z]+:\S+$/;
// Word-level merging is for prose only: a word merge of code can compile and still be wrong.
// shortcut: the file kinds are fixed (Markdown and YAML); make them a project setting when a project needs others.
const PROSE = /\.(md|ya?ml)$/i;

const home = (project) => path.join(project, '.harness/integration/lane');
const stateFile = (project) => path.join(home(project), 'current.json');
// Everything one lane leaves: merge messages, recheck material, the receipts it recorded and its final state.
const folder = (project, lane) => path.join(home(project), lane.id);
const now = () => new Date().toISOString();
const short = (sha) => String(sha ?? 'none').slice(0, 12);
const head = (lane) => lane.steps.at(-1)?.merge ?? lane.base;
const save = (project, lane) => writeJsonAtomic(stateFile(project), lane);
// One lane command at a time in a project.
const locked = (project, fn) => withLock(path.join(lockDir(project), 'lane.lock'), fn);

const out = (cwd, ...args) => {
  const r = git(cwd, ...args);
  if (!r.ok) throw new Error(`git ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim() || `exit ${r.status}`}`);
  return r.stdout.trim();
};
// A backlog read that is never answered from an earlier fetch.
const fresh = (project, args) => taskScript(project, args, { env: { ...process.env, HB_FETCH_WINDOW: '0' } });
const isAncestor = (project, a, b) => git(project, 'merge-base', '--is-ancestor', a, b).status === 0;
const originTip = (project, branch) => { const f = fetchBranch(project, branch); return f.ref ? out(project, 'rev-parse', f.ref) : null; };

function load(project) {
  const lane = readJson(stateFile(project), null);
  if (!lane) throw new Error('this project has no lane; start one with: hb lane prep <task>...');
  return lane;
}

// The lane worktree holds exactly the lane: its head is the last merge and nothing is uncommitted.
function sound(lane) {
  if (!exists(lane.worktree)) throw new Error(`the lane worktree ${lane.worktree} is gone; remove the lane with hb lane drop and build it again`);
  if (lane.stopped) throw new Error(`the lane is stopped at ${lane.stopped.task}; resolve its merge in ${lane.worktree} and run hb lane prep again`);
  const at = out(lane.worktree, 'rev-parse', 'HEAD');
  if (at !== head(lane)) throw new Error(`the lane worktree is at ${short(at)}, not the lane head ${short(head(lane))}; remove the lane with hb lane drop and build it again`);
  if (out(lane.worktree, 'status', '--porcelain')) throw new Error(`the lane worktree ${lane.worktree} is not clean`);
}

// The lane never records a recheck: the reviewer does, through the routes every recheck takes.
const recheckRoute = (s) => `hb task record ${s.task} recheck --file <recheck.json> --as <reviewer>, with {"subject":"code","head":"${s.merge}","findings":[]} in the file (each finding: {"id","severity","text"}), or hb run harness-recheck --task ${s.task} --subject code --head ${s.merge} --as <reviewer>`;
const materialOf = (project, lane, task) => path.join(folder(project, lane), `recheck-${task}.txt`);

// The material an independent reviewer needs to recheck a merge whose patch differs from the reviewed one. Read only.
function recheckMaterial(project, lane, step, title) {
  const { task, base, merge, reviewedHead: rh } = step;
  const g = (...a) => git(project, ...a).stdout.trimEnd();
  const cut = (text, width, rows) => text.split('\n').slice(0, rows).map((l) => l.slice(0, width)).join('\n');
  const mb = g('merge-base', base, rh);
  const names = (range) => g('diff', '--name-only', range).split('\n').filter(Boolean);
  const laneSide = new Set(names(`${mb}..${base}`));
  const shared = names(`${mb}..${rh}`).filter((f) => laneSide.has(f));
  const changed = (range) => g('diff', range).split('\n').filter((l) => /^[+-][^+-]/.test(l));
  const before = changed(`${mb}..${rh}`), after = changed(`${base}..${merge}`);
  const only = (a, b) => { const rest = [...b]; return a.filter((l) => { const i = rest.indexOf(l); if (i < 0) return true; rest.splice(i, 1); return false; }); };
  const differing = [...only(before, after).map((l) => `< ${l}`), ...only(after, before).map((l) => `> ${l}`)];
  return `${[
    `Task ${task}${title ? `: ${title}` : ''}. Reviewed head: ${rh}. Lane head it was merged into: ${base}. Merge commit, the head to recheck: ${merge}.`,
    `How it was merged: ${step.how}.`,
    `A reviewer who is not the implementer records the result under their own name: ${recheckRoute(step)}`,
    '', '== 1. Conflict resolutions in the merge commit (git show --remerge-diff); empty means the merge had no conflict',
    cut(g('show', '--remerge-diff', '--format=', merge), 900, 120),
    '', "== 2. The task's own patch before the merge, file list", g('diff', '--stat', `${mb}..${rh}`),
    '', "== 3. The task's own patch after the merge, file list (from the lane head to the merge commit)", g('diff', '--stat', `${base}..${merge}`),
    '', `== 4. Added and removed lines of the two patches compared: ${differing.length} differing line(s) (< reviewed patch only, > merged patch only)`,
    cut(differing.join('\n'), 700, 40),
    '', '== 5. Files both sides changed since the merge base (where git combined two changes in one file)', shared.join('\n'),
    '', '== 6. Hunks of the patch after the merge in those files, with the lines around each change',
    ...shared.map((f) => cut(g('diff', '-U4', `${base}..${merge}`, '--', f), 260, 150)),
    '', '== 7. What the lane side changed in those same files since the merge base (to judge whether the two changes interact)',
    ...shared.map((f) => `--- ${f}\n${cut(g('diff', '-U1', `${mb}..${base}`, '--', f).split('\n').filter((l) => /^@@|^[+-][^+-]/.test(l)).join('\n'), 200, 40)}`),
    '', '== 8. Every line the merge itself composed (present on neither side), compared word by word with the nearest line of each side',
    ...(step.files.length ? step.files.map((f) => composedLines(project, merge, f)) : ['(no file was merged word by word or by hand)']),
    '', "== 9. Checks: the release's checks run once on the head of the batch that contains this commit; their result is in the verify receipt",
  ].join('\n')}\n`;
}

// Adds the merge commit at the lane head as the task's step and asks the ledger whether its range may be integrated.
function addStep(project, lane, { task, base, reviewedHead, how, files }, lines) {
  const merge = out(lane.worktree, 'rev-parse', 'HEAD');
  if (out(lane.worktree, 'rev-list', '--parents', '-n', '1', merge) !== `${merge} ${base} ${reviewedHead}`) {
    throw new Error(`${task}: the lane head ${short(merge)} is not a merge of the lane at ${short(base)} and the reviewed head ${short(reviewedHead)}; remove the lane with hb lane drop and build it again`);
  }
  const range = fresh(project, ['integration-check', task, '--base', base, '--head', merge, '--json']);
  const step = { task, base, merge, reviewedHead, samePatch: range.samePatch === true, how, files };
  lane.steps.push(step);
  Object.assign(lane, { stopped: null, result: null });
  save(project, lane);
  lines.push(`${task}: ${how}; merge ${short(merge)}; the patch ${step.samePatch ? 'is the reviewed one' : 'differs from the reviewed one'}`);
  if (range.ok) return;
  lines.push(`  ${task} cannot land yet: ${range.problems.join('; ')}`);
  if (step.samePatch) return;
  const material = materialOf(project, lane, task);
  fs.writeFileSync(material, recheckMaterial(project, lane, step, fresh(project, ['show', task, '--json']).meta.title));
  lines.push(`  it needs an independent recheck of the merge commit ${merge}; the checks can run meanwhile. Material: ${material}`,
    `  the reviewer records it: ${recheckRoute(step)}`);
}

// A lane stopped on a conflict continues once its merge was committed by hand, or leaves the task out once the merge
// was aborted. Anything else stays stopped.
function resume(project, lane, lines) {
  const { task, base, reviewedHead, files } = lane.stopped;
  const wt = lane.worktree;
  if (!exists(wt)) throw new Error(`the lane worktree ${wt} is gone; remove the lane with hb lane drop and build it again`);
  const merging = git(wt, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').ok;
  const at = out(wt, 'rev-parse', 'HEAD');
  if (merging || out(wt, 'status', '--porcelain')) throw new Error(`${task}: its merge in ${wt} is not committed yet; resolve it, git add the files and git commit -F ${lane.stopped.message}, or leave the task out with git merge --abort`);
  if (at === base) {
    lane.stopped = null;
    save(project, lane);
    lines.push(`${task}: its merge was aborted; the task is left out of the lane`);
  } else addStep(project, lane, { task, base, reviewedHead, how: `conflict resolved by hand: ${files.join(' ')}`, files }, lines);
}

// Merges one task onto the lane. Returns false when the lane stops at it.
function addTask(project, lane, task, lines) {
  const skip = (why) => { lines.push(`${task}: left out: ${why}`); return true; };
  if (lane.steps.some((s) => s.task === task)) { lines.push(`${task}: already on the lane`); return true; }
  const show = fresh(project, ['show', task, '--json']);
  const d = show.derived, rh = d.reviewedHead, base = head(lane), wt = lane.worktree;
  if (d.stage !== 'VERIFY') return skip(`it is at ${d.stage}, not VERIFY`);
  if (show.meta.integration !== lane.integration) return skip(`it integrates into ${show.meta.integration || 'no branch'}, not ${lane.integration}`);
  if (d.fastLane && !d.fastLane.eligible) return skip(d.fastLane.reason);
  if (!rh || rh !== d.inputs?.taskBranch) return skip(`the reviewed head ${short(rh)} is not the task branch head ${short(d.inputs?.taskBranch)}`);
  const open = openIntegration(project, task);
  if (open) return skip(`it has an unfinished integration ${open.j.run ?? open.j.launch}; finish or close that first`);
  if (isAncestor(project, rh, base)) return skip(`the lane at ${short(base)} already contains its reviewed head ${short(rh)}`);
  const suffix = mergeSuffix(project, lane.base);
  if (!suffix.ok) throw new Error(suffix.reason);
  // The subject is the one harness-integrate gives its merge commit.
  const message = path.join(folder(project, lane), `merge-${task}.txt`);
  fs.writeFileSync(message, `Integrate ${task} (${short(rh)})${suffix.suffix ? ` ${suffix.suffix}` : ''}\n\nIntegrated in a batch of several tasks, with one run of the checks on the head of the batch.\n`);
  let how = 'clean merge', files = [];
  if (!git(wt, 'merge', '--no-ff', '-q', '-F', message, rh).ok) {
    files = out(wt, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    if (!files.length) {
      git(wt, 'merge', '--abort');
      throw new Error(`${task}: git could not merge ${short(rh)} and reports no conflicted file; the lane stays at ${short(base)}`);
    }
    const left = [];
    for (const f of files) {
      const r = PROSE.test(f) ? wordMergeFile(wt, f) : { merged: 0, left: 1, note: 'not a prose file, so it is not merged word by word' };
      lines.push(`${task}: ${f}: ${r.note ?? `${r.merged} block(s) merged word by word, ${r.left} left`}`);
      if (r.left) left.push(f);
    }
    if (left.length) {
      lane.stopped = { task, base, reviewedHead: rh, files, message };
      save(project, lane);
      lines.push(`${task}: the lane stops here: ${left.join(', ')} still conflict${left.length === 1 ? 's' : ''}. Resolve in ${wt}, then: git add ${files.join(' ')} && git commit -F ${message}`,
        `  then run hb lane prep again, with any remaining tasks. To leave ${task} out instead: git merge --abort in ${wt}, then hb lane prep`);
      return false;
    }
    out(wt, 'add', '--', ...files);
    out(wt, 'commit', '-q', '-F', message);
    how = `conflict merged word by word: ${files.join(' ')}`;
  }
  addStep(project, lane, { task, base, reviewedHead: rh, how, files }, lines);
  return true;
}

// Builds or extends the lane. Nothing is pushed and nothing is written to the ledger.
export function lanePrep(project, tasks) {
  return locked(project, () => {
    const lines = [];
    let lane = readJson(stateFile(project), null);
    if (!lane) {
      if (!tasks.length) throw new Error('usage: hb lane prep <task>...');
      const integration = fresh(project, ['show', tasks[0], '--json']).meta.integration;
      if (!integration) throw new Error(`${tasks[0]} has no integration branch`);
      const base = originTip(project, integration);
      if (!base) throw new Error(`origin has no readable ${integration}`);
      const id = `lane-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
      const worktree = path.join(os.tmpdir(), `hb-${id}`);
      out(project, 'worktree', 'add', '-q', '--detach', worktree, base);
      lane = { v: 1, id, integration, base, worktree, steps: [], stopped: null, result: null, pushed: null, at: now() };
      fs.mkdirSync(folder(project, lane), { recursive: true });
      save(project, lane);
      lines.push(`lane ${id} starts at ${short(base)} for ${integration}; worktree ${worktree}`);
    }
    if (lane.recorded) throw new Error('the lane is landed and recorded; remove what it left with hb lane drop, then start a new lane');
    if (lane.pushed) throw new Error(`the lane head is already on origin's ${lane.integration}; record its receipts with hb lane land --as <coordinator>`);
    if (lane.stopped) resume(project, lane, lines);
    sound(lane);
    const before = lane.steps.length;
    let ok = true;
    for (const task of tasks) if (!(ok = addTask(project, lane, task, lines))) break;
    const missing = tasks.filter((t) => !lane.steps.some((s) => s.task === t));
    lines.push(`lane head ${short(head(lane))}: ${lane.steps.map((s) => s.task).join(' ') || 'no task'}${ok && lane.steps.length ? '; next: hb lane check' : ''}`);
    return { ok: ok && !missing.length, lane: lane.id, head: head(lane), added: lane.steps.slice(before).map((s) => s.task), missing, steps: lane.steps, stopped: lane.stopped, lines };
  });
}

// Runs the active release's checks once, in a fresh worktree at the lane head, each through the host-check runner: it
// waits for a shared full-check slot and keeps the raw output, as an integration run does.
export function laneCheck(project) {
  return locked(project, () => {
    const lane = load(project);
    sound(lane);
    if (!lane.steps.length) throw new Error('the lane holds no task');
    const release = readActive(project).release;
    const checks = checksOf(project, release);
    const list = Object.entries(checks);
    if (!list.length || list.some(([, c]) => typeof c !== 'string' || !c.trim())) throw new Error(`release ${release} configures no checks, or an empty one; the lane has nothing to run`);
    const execution = checkExecution(project, release);
    if (!execution) throw new Error(`release ${release} has no valid check limit`);
    const candidate = head(lane);
    const lines = [];
    // The recheck is asked for before the suite is spent; it can be made while the checks run.
    for (const s of lane.steps) {
      const range = fresh(project, ['integration-check', s.task, '--base', s.base, '--head', s.merge, '--json']);
      if (!range.ok) lines.push(`${s.task} cannot land yet: ${range.problems.join('; ')}`);
    }
    if (lane.result?.head === candidate && lane.result.release === release && keptPass(project, lane.id, lane.result.records, { checks: lane.result.checks, candidate, release, execution })) {
      return { ok: true, head: candidate, checks: lane.result.records, reused: true, lines: [...lines, `the checks already passed on the lane head ${short(candidate)}; next: hb lane land --as <coordinator>`] };
    }
    const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-lane-check-')), 'wt');
    out(project, 'worktree', 'add', '-q', '--detach', wt, candidate);
    const records = [];
    try {
      for (const [name, command] of list) {
        const r = keptHostCheck(project, lane.id, { name, command, cwd: wt, candidate, execution });
        records.push(r);
        lines.push(`${name}: exit ${r.exitCode} in ${Math.round(r.durationMs / 1000)} s; output ${r.output}`);
        if (r.exitCode !== 0) {
          lines.push(...fs.readFileSync(path.join(project, r.output), 'utf8').split('\n').filter((l) => /^(✖|not ok|FAIL|Error)/.test(l)).slice(0, 15));
          break;
        }
      }
    } finally {
      git(project, 'worktree', 'remove', '--force', wt);
      fs.rmSync(path.dirname(wt), { recursive: true, force: true });
    }
    lane.result = { head: candidate, release, checks, records, at: now() };
    save(project, lane);
    const ok = records.length === list.length && records.every((r) => r.exitCode === 0);
    lines.push(ok ? `the checks passed on the lane head ${short(candidate)}; next: hb lane land --as <coordinator>`
      : `the checks failed on the lane head ${short(candidate)}; nothing is pushed. Remove the lane with hb lane drop and build it again without the failing task; with no clear culprit, halve the batch`);
    return { ok, head: candidate, checks: records, lines };
  });
}

// Files the lane's state with what it left and removes the lane worktree; the folder is kept as the record.
function close(project, lane, outcome) {
  // Test hook, like HB_TEST_INTEGRATE_CRASH: the cleanup fails at its start.
  if (process.env.HB_TEST_LANE_FAIL === 'cleanup') throw new Error('stopped by HB_TEST_LANE_FAIL');
  git(project, 'worktree', 'remove', '--force', lane.worktree);
  fs.rmSync(lane.worktree, { recursive: true, force: true });
  git(project, 'worktree', 'prune');
  fs.mkdirSync(folder(project, lane), { recursive: true });
  writeJsonAtomic(path.join(folder(project, lane), 'lane.json'), { ...lane, outcome, closed: now() });
  fs.rmSync(stateFile(project), { force: true });
}

// Whether the task already holds this lane's verify receipt for its step.
function holds(project, lane, s) {
  const { ledger, history } = fresh(project, ['history', '--task', s.task, '--json']);
  return history.filter((h) => h.type === 'verify').some((h) => {
    const stored = git(project, 'show', `${ledger}:${h.receipt}`);
    if (!stored.ok) throw new Error(`cannot read verify receipt ${h.receipt} of ${s.task}`);
    const v = JSON.parse(stored.stdout);
    return v.run === lane.id && v.integrated === head(lane) && v.range?.base === s.base && v.range?.head === s.merge;
  });
}

// The end of a landing. The lane is marked recorded before this runs, so a cleanup that fails is only reported and
// nothing asks for another land: hb lane drop removes what is left.
function landed(project, lane, lines) {
  const ids = lane.steps.map((s) => s.task);
  let cleaned = true;
  try { close(project, lane, 'landed'); } catch (e) {
    cleaned = false;
    lines.push(`the lane is landed and recorded, but its worktree and state could not be removed (${e.message}); remove them with hb lane drop`);
  }
  let stages = null;
  try { stages = Object.fromEntries(ids.map((id) => [id, taskScript(project, ['status', id, '--json']).stage])); } catch { /* the landing stands; the stages are only shown */ }
  lines.push(`landed ${ids.join(' ')} at ${head(lane)} on ${lane.integration}${stages ? `: ${ids.map((id) => `${id} ${stages[id]}`).join(', ')}` : ''}`,
    'one verify receipt per task is recorded; the lane accepts no task, acceptance stays with each task\'s owner');
  return { ok: true, lane: lane.id, integration: lane.integration, integrated: head(lane), tasks: ids, stages, cleaned, lines };
}

// Lands the batch. Under the lock every update of the integration branch takes, and in this order: the actor is the
// coordinator or PO of every task (before any write of any kind); the chain is the one prep built; the checks passed on
// its exact head under the active release; origin's branch still is where the lane started; the ledger accepts every
// task's range (a range that differs needs a recheck the reviewer recorded: the lane records none); the actor is
// allowed by the project's integration permission. The push is atomic with a fence on the ledger the checks read. Then
// one ledger write records a verify receipt per task. A second call after a failure continues where it stopped: it
// pushes nothing twice and records no receipt a task already holds.
export function laneLand(project, { actor }) {
  if (!ACTOR.test(actor ?? '') || actor === 'pool:agents') throw new Error('name the coordinator or PO of the lane\'s tasks with --as <host>:<name>');
  return locked(project, () => {
    const lane = load(project);
    return withLock(targetLock(project, lane.integration), () => {
      const lines = [];
      // The authority rule of harness-integrate, read from the ledger now and before anything is written.
      const read = () => lane.steps.map((s) => {
        const show = fresh(project, ['show', s.task, '--json']);
        if (![show.meta.coordinator, show.meta.po].includes(actor)) throw new Error(`${actor} is not the coordinator (${show.meta.coordinator || 'none'}) or PO (${show.meta.po || 'none'}) of ${s.task}; nothing is pushed or recorded`);
        return show;
      });
      let shows = read();
      if (lane.recorded) return landed(project, lane, [`lane ${lane.id} was landed and recorded before; only its cleanup was left`]);
      sound(lane);
      if (!lane.steps.length) throw new Error('the lane holds no task');
      const H = head(lane), ids = lane.steps.map((s) => s.task);
      lane.steps.forEach((s, i) => {
        if (s.base !== (i ? lane.steps[i - 1].merge : lane.base) || out(project, 'rev-list', '--parents', '-n', '1', s.merge) !== `${s.merge} ${s.base} ${s.reviewedHead}`) {
          throw new Error(`${s.task}: its merge ${short(s.merge)} is not the lane's next commit with the reviewed head as second parent; remove the lane with hb lane drop and build it again`);
        }
      });
      const release = readActive(project).release, result = lane.result;
      if (!result || result.head !== H) throw new Error(`the checks have not run on the lane head ${short(H)}; run hb lane check`);
      if (result.release !== release) throw new Error(`the active release changed to ${release} since the checks ran on ${result.release}; run hb lane check again`);
      if (!keptPass(project, lane.id, result.records, { checks: result.checks, candidate: H, release, execution: checkExecution(project, release) })) {
        throw new Error(`the checks did not pass on the lane head ${short(H)}, the release's check commands changed, or a retained log no longer matches its record; run hb lane check`);
      }
      const tip = originTip(project, lane.integration);
      // The head is this lane's own commit: once origin holds it, an earlier call pushed it and only receipts are owed.
      const pushed = !!tip && (lane.pushed === H || tip === H) && isAncestor(project, H, tip);
      if (!pushed && tip !== lane.base) throw new Error(`origin's ${lane.integration} is at ${short(tip)}, the lane starts at ${short(lane.base)}; nothing is pushed or recorded. Remove the lane with hb lane drop and build it again`);
      // After the push a task that already holds this lane's verify receipt is done: nothing is recorded for it twice.
      const held = lane.steps.map((s) => pushed && holds(project, lane, s));
      let owed;
      for (let attempt = 0; ; attempt++) {
        if (attempt) shows = read();
        owed = lane.steps.map((s, i) => ({ s, show: shows[i] })).filter((_, i) => !held[i]);
        for (const { s, show } of owed) {
          const { meta, derived: d } = show;
          if (d.stage !== 'VERIFY') throw new Error(pushed ? `${s.task} is at ${d.stage}, not VERIFY, and holds no verify receipt of this lane; ${lane.integration} already holds ${short(H)} and nothing is recorded for ${s.task}` : `${s.task} is at ${d.stage}, not VERIFY`);
          if (meta.integration !== lane.integration) throw new Error(`${s.task} integrates into ${meta.integration}, not ${lane.integration}`);
          if (d.reviewedHead !== s.reviewedHead) throw new Error(`${s.task}: its reviewed head is now ${short(d.reviewedHead)}, the lane merged ${short(s.reviewedHead)}; remove the lane with hb lane drop and build it again`);
          if (d.fastLane && !d.fastLane.eligible) throw new Error(`${s.task}: ${d.fastLane.reason}`);
        }
        const ranges = owed.map(({ s }) => fresh(project, ['integration-check', s.task, '--base', s.base, '--head', s.merge, '--json']));
        const refused = owed.map(({ s }, i) => !ranges[i].ok && `${s.task}: ${ranges[i].problems.join('; ')}${ranges[i].problems.some((p) => p.includes('has no recheck'))
          ? `. Its merge commit ${s.merge} needs an independent recheck, recorded by the reviewer: ${recheckRoute(s)}. Material: ${materialOf(project, lane, s.task)}` : ''}`).filter(Boolean);
        if (refused.length) throw new Error(`the ledger does not accept the batch, nothing is ${pushed ? 'recorded' : 'pushed'}: ${refused.join(' | ')}`);
        const ledger = shows[0].ledger;
        if (![...shows, ...ranges].every((x) => x.ledger === ledger)) {
          if (attempt < 4) continue;
          throw new Error('the ledger kept advancing during validation; run hb lane land again');
        }
        if (pushed) break;
        const allowed = permission(project, lane.base, lane.integration, actor);
        if (!allowed.ok) throw new Error(allowed.reason);
        const nonce = randomBytes(8).toString('hex');
        const { fence } = fresh(project, ['integration-fence', '--base', ledger, '--attempt', nonce, '--json']);
        const sent = push(project, { integration: lane.integration, target: lane.base }, H, lane.id, nonce, fence, ledger);
        if (sent.proof) {
          Object.assign(lane, { pushed: H, pushProof: sent.proof });
          save(project, lane);
          lines.push(`pushed ${short(H)} to ${lane.integration}`);
          break;
        }
        if (sent.ledgerRace && attempt < 4) continue;
        throw new Error(`the push was refused, nothing is recorded: ${sent.ambiguous ?? sent.error}`);
      }
      const after = originTip(project, lane.integration);
      if (!after || !isAncestor(project, H, after)) throw new Error(`origin's ${lane.integration} at ${short(after)} does not contain the lane head ${H}; nothing is recorded`);
      if (owed.length) {
        const receipts = owed.map(({ s }) => ({
          task: s.task, type: 'verify', node: 'host', run: lane.id, actor: actorOf(actor, lane.id), role: 'coordinator',
          integration: lane.integration, integrated: H, reviewedHead: s.reviewedHead, range: { base: s.base, head: s.merge }, checks: result.records, batch: ids,
        }));
        // The batch names the facts checked above; record-batch refuses it, inside the ledger's own write, if any has moved.
        const expect = Object.fromEntries(owed.map(({ s, show }) => [s.task, { version: show.version, batchBaseline: show.derived.batchBaseline, reviewedHead: show.derived.reviewedHead }]));
        const batch = path.join(folder(project, lane), 'receipts.batch.json');
        fs.writeFileSync(batch, `${JSON.stringify({ message: `Record lane ${lane.id} for ${owed.map(({ s }) => s.task).join(', ')}`, expect, receipts }, null, 2)}\n`);
        try { taskScript(project, ['record-batch', '--file', batch, '--as', actor, '--json']); } catch (e) {
          throw new Error(`no verify receipt was recorded (${e.message.trim()}); ${lane.integration} already holds ${short(H)}; settle what the ledger names and run hb lane land again`);
        }
      }
      // Recorded before the cleanup: from here nothing asks for another land.
      lane.recorded = now();
      save(project, lane);
      return landed(project, lane, lines);
    });
  });
}

// Read only, and without a fetch: what the lane holds and the next step.
export function laneStatus(project) {
  const lane = readJson(stateFile(project), null);
  if (!lane) return { lane: null, lines: ['no lane; start one with: hb lane prep <task>...'] };
  const H = head(lane), r = lane.result;
  const checks = r?.head !== H ? 'not run on this head' : r.records.length === Object.keys(r.checks).length && r.records.every((c) => c.exitCode === 0) ? 'passed' : 'failed';
  const next = lane.recorded ? 'hb lane drop (the lane is landed and recorded; only its worktree and state are left)'
    : lane.pushed ? 'hb lane land --as <coordinator> (the head is pushed; the receipts are owed)'
      : lane.stopped ? `resolve the merge of ${lane.stopped.task} in ${lane.worktree}, then hb lane prep`
        : !lane.steps.length ? 'hb lane prep <task>...' : checks === 'passed' ? 'hb lane land --as <coordinator>' : checks === 'failed' ? 'hb lane drop, then build the lane again without the failing task' : 'hb lane check';
  return {
    lane: lane.id, integration: lane.integration, base: lane.base, head: H, worktree: lane.worktree, steps: lane.steps, stopped: lane.stopped, checks, pushed: lane.pushed, recorded: lane.recorded ?? null, next,
    lines: [
      `lane ${lane.id} for ${lane.integration}: from ${short(lane.base)} to ${short(H)}; worktree ${lane.worktree}`,
      ...lane.steps.flatMap((s) => [`  ${s.task}: merge ${short(s.merge)}, ${s.how}; the patch ${s.samePatch ? 'is the reviewed one' : 'differs from the reviewed one'}`,
        ...(s.samePatch ? [] : [`    land needs an independent recheck of the merge commit ${s.merge} on the ledger; material ${materialOf(project, lane, s.task)}`])]),
      ...(lane.stopped ? [`  stopped at ${lane.stopped.task}: ${lane.stopped.files.join(' ')}`] : []),
      `checks: ${checks}`, `next: ${next}`,
    ],
  };
}

// Removes a lane that has not been pushed, or what a landed and recorded lane left. Nothing outside this machine changes.
export function laneDrop(project) {
  return locked(project, () => {
    const lane = load(project);
    if (lane.recorded) {
      close(project, lane, 'landed');
      return { ok: true, lane: lane.id, lines: [`lane ${lane.id} was landed and recorded; its worktree and state are removed. Its record stays in ${folder(project, lane)}`] };
    }
    if (lane.pushed || (lane.steps.length && originTip(project, lane.integration) === head(lane))) throw new Error(`the lane head is on origin's ${lane.integration}; record its receipts with hb lane land --as <coordinator> instead of dropping it`);
    close(project, lane, 'dropped');
    return { ok: true, lane: lane.id, lines: [`lane ${lane.id} removed; nothing was pushed or recorded. Its record stays in ${folder(project, lane)}`] };
  });
}
