// Only identifiers and gate facts cross the report boundary. Never copy a receipt, reason or reader error.
import fs from 'node:fs';
import path from 'node:path';
import { STAGE, ended } from '../components/backlog/lib/state.mjs';
import { run } from './util.mjs';
import { isId } from '../components/backlog/lib/cache.mjs';
import { deriver, heldMoves } from './upgrade-held.mjs';

function checked(value, ok) {
  if (!ok) throw new Error('incompatible backlog evidence');
  return value;
}
const token = (s) => checked(s, typeof s === 'string' && /^[\w.-][\w.:-]*$/.test(s) && !s.includes('..'));
// The ledger takes any text as a finding's ID, such as S1+S2 or a/b.
const findingId = (s) => encodeURIComponent(String(checked(s, s != null)).toWellFormed()).replace(/%(3A|2B)/g, decodeURIComponent);
const receipt = (s, id) => checked(s, typeof s === 'string' && s.startsWith(`receipts/${id}/`) && /^receipts\/[\w-]+(?:\.\d+)*\/[\w.-]+\.json$/.test(s));
const list = (a) => checked(a, Array.isArray(a));
const optional = (a) => a === undefined ? [] : list(a);
const time = (s) => checked(s, typeof s === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(s));
const hold = (h) => h == null ? null : { at: time(h.at), by: token(h.by), until: h.until == null ? null : token(h.until) };

function taskFacts(id, d, valid, codeAdvice) {
  checked(d, d.id === id && Object.hasOwn(d, 'claim') && d.inputs && typeof d.inputs === 'object');
  const tip = d.inputs.taskBranch;
  const facts = {
    stage: d.stage, condition: d.condition == null ? null : token(d.condition),
    claim: d.claim == null ? null : { holder: token(d.claim.actor.id), receipt: receipt(d.claim.receipt, id) },
    // An older reader knows that a task is paused but not since when.
    pause: d.paused == null ? (d.condition === 'PAUSED' ? 'unknown' : null) : time(d.paused.at), groomHold: hold(d.groomHold), startHold: hold(d.startHold),
    taskTip: tip == null ? null : checked(tip, isId(tip)),
  };
  const gap = d.inputs.integration === null || d.historyFetch || optional(d.historicalGaps).length || list(d.gates).some(g =>
    list(g.reasons).some(r => {
      checked(r, typeof r === 'string');
      return /cannot (compare|compute|list|read)|history is cut off|diff unavailable|missing object/i.test(r);
    }));
  const ref = (file, finding) => receipt(file, id) + '#' + findingId(finding);
  const owed = d.open.owed === undefined ? optional(d.repairs).filter(f => !f.repair) : list(d.open.owed);
  const blocking = new Set([...list(d.open.task), ...list(d.open.code), ...owed].map(f => ref(f.receipt, f.finding)));
  const advice = new Set(optional(d.advice).map(f => ref(f.receipt, f.id)));
  // Which code findings are advice is this reader's own rule. One that does not state it proves only what a receipt lists.
  const code = valid.filter(r => r.type === 'review' || (r.type === 'recheck' && r.subject === 'code'));
  for (const { receipt: file, finding } of codeAdvice ? list(codeAdvice(valid)) : code.flatMap(r => optional(r.advice).map(finding => ({ receipt: r.file, finding })))) advice.add(ref(file, finding.id));
  return { facts, blocking, advice, gap: !!gap };
}

// The answers that say a commit does not reach another one, as [the commit, the one it does not reach]. A positive
// answer proves itself.
const DENIED = {
  isAncestor: (yes, [a, b]) => yes ? [] : [[b, a]],
  revCount: (n, [a, b]) => n ? [[a, b]] : [],
  mergeBase: (base, [a, b]) => base && (base === a || base === b) ? [] : [[a, b], [b, a]],
  // Git repeats the merge from a merge base it may no longer see. Its parents are not at hand, so any cut below counts.
  remergeClean: (clean, [merge]) => clean ? [] : [[merge, null]],
  // A line that ends at a commit without a parent was cut there, unless the commit is a real root.
  firstParents: line => line?.at(-1)?.length === 1 ? [[line.at(-1)[0], null]] : [],
};

// Whether a denied pair can be wrong because the clone's history is cut off. A hidden path between the two passes a cut
// that only the first commit reaches: one that both reach would close a circle.
function cutOff(project, pairs) {
  const git = (args, input) => run('git', args, { cwd: project, input }).stdout.trimEnd();
  if (!pairs.size || git(['rev-parse', '--is-shallow-repository']) !== 'true') return () => false;
  const file = path.resolve(project, git(['rev-parse', '--git-path', 'shallow']));
  const bits = new Map(fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map((sha, i) => [sha, 1n << BigInt(i)]));
  const cuts = new Map();
  const ends = [...pairs].flatMap(pair => pair.split(' ')).filter(isId);
  for (const line of git(['rev-list', '--topo-order', '--reverse', '--parents', '--stdin'], [...new Set(ends)].join('\n') + '\n').split('\n')) {
    const [sha, ...parents] = line.split(' ');
    cuts.set(sha, parents.reduce((all, parent) => all | cuts.get(parent), bits.get(sha) ?? 0n));
  }
  return pair => {
    const [from, other] = pair.split(' ');
    return (cuts.get(from) & ~(cuts.get(other) ?? 0n)) !== 0n;
  };
}

// Git can answer an ancestry question negatively when an object is missing or history is cut off. Check the commits
// and the negative answers actually used by either reader together, independently of its verdict. `beforeDiff` is called with
// the [base, head] ranges a reader is about to diff, and its error keeps that diff from starting.
export function deriveFacts(state, model, repo, trackPatches, beforeDiff) {
  const memo = new Map(), tasks = new Map();
  for (const id of model.tasks.keys()) {
    checked(id, typeof id === 'string' && /^[\w-]+-\d+(?:\.\d+)*$/.test(id));
    tasks.set(id, { commits: new Set(), denied: new Set(), patches: trackPatches ? new Set() : null });
  }
  let stack, current;
  const { expect, mergeBase } = model.ask;
  for (const [key, ask] of Object.entries(model.ask)) {
    if (typeof ask !== 'function') continue;
    model.ask[key] = (...args) => {
      // A child or dependency can make all its queries before its own turn in the shared memo.
      const { commits, denied, patches } = stack.size > 1 ? tasks.get([...stack].at(-1)) : current;
      for (const arg of args) if (isId(arg)) commits.add(arg);
      if (patches && (key === 'patchId' || key === 'contextPatchId')) {
        const [base, head] = args;
        checked(args, isId(base) && isId(head));
        patches.add(head + ' ' + base);
      }
      if (beforeDiff && (key === 'patchId' || key === 'contextPatchId')) beforeDiff([args]);
      const answer = ask(...args);
      for (const [from, other] of DENIED[key]?.(answer, args) ?? []) if (isId(from)) denied.add(from + ' ' + other);
      return answer;
    };
  }
  // A reader with much to ask diffs the deliveries it expects in groups, without a question for each.
  if (beforeDiff && expect) {
    model.ask.expect = list => expect(() => {
      const deliveries = list();
      beforeDiff(deliveries.flatMap(({ reviewedHead, range: { base, head } }) => [[base, head], isId(base) && isId(reviewedHead) ? [mergeBase(base, reviewedHead), reviewedHead] : []])
        .filter(([from, to]) => isId(from) && isId(to)));
      return deliveries;
    });
  }
  for (const [id, task] of tasks) {
    current = task;
    stack = new Set();
    try {
      const d = state.deriveTask(model, id, { repo, memo, stack });
      // Kept apart from the facts, so what a finished task's receipts hold can never make it count as active.
      task.stage = checked(d.stage, typeof d.stage === 'string' && Object.hasOwn(STAGE, d.stage));
      const valid = state.countedReceipts ? state.countedReceipts(model, id).valid : [];
      Object.assign(task, taskFacts(id, d, valid, typeof state.codeAdvice === 'function' ? state.codeAdvice : null));
      const start = valid.findLast(r => r.type === 'start-hold');
      if (start?.until && !start.cleared && start.until !== id && tasks.has(start.until) && ['REFINING', 'READY'].includes(d.stage)) {
        // Hold checks copy the stack. Keep the original verdict and replay only this task's queries with the target already on the stack.
        const local = new Map(memo);
        local.delete(id);
        task.commits.clear();
        task.denied.clear();
        task.patches?.clear();
        stack = new Set([start.until]);
        state.deriveTask(model, id, { repo, memo: local, stack });
      }
      for (const tip of [d.inputs.taskBranch, d.inputs.integration, d.reviewedHead, d.batchBaseline]) if (isId(tip)) task.commits.add(tip);
    } catch { task.facts = null; }
  }
  // For compareTasks: what this reader asks about a held task counts as that task's evidence too.
  const derive = deriver(state, model, repo, memo, (id, read) => {
    current = tasks.get(id);
    stack = new Set();
    return read(stack);
  });
  return Object.assign(tasks, { derive });
}

const directionOf = (before, after) => before === after ? 'unchanged' : after === 'CLOSED' ? 'closed' : before === 'CLOSED' ? 'reopened'
  : STAGE[before] < STAGE[after] ? 'advance' : 'regress';

export function compareTasks(project, a, b, patches) {
  const changes = [], gaps = [], ids = [];
  for (const id of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const before = a.get(id)?.stage, after = b.get(id)?.stage;
    if (!ended(before) || !ended(after)) ids.push(id);
    // A task finished on both sides may lack old evidence, so only its two stages are compared.
    else if (before !== after) changes.push({ id, before: { stage: before }, after: { stage: after }, direction: directionOf(before, after), advancesWhileClaimed: false, findings: [] });
  }
  const moves = ids.map(id => ({ id, active: a.get(id)?.facts?.stage, candidate: b.get(id)?.facts?.stage })).filter(m => m.active !== m.candidate);
  const held = a.derive && b.derive ? heldMoves(a.derive, b.derive, moves) : new Map();
  const commits = new Set(), denied = new Set();
  for (const id of ids) for (const task of [a.get(id), b.get(id)]) {
    if (!task) continue;
    for (const sha of task.commits) commits.add(sha);
    for (const pair of task.denied) denied.add(pair);
    if (patches) for (const range of task.patches ?? []) patches.add(range);
  }
  if (commits.size) {
    const input = [...commits].join('\n') + '\n';
    const result = run('git', ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { cwd: project, input });
    for (const line of result.stdout.split('\n')) {
      const [sha, type] = line.split(' ');
      if (type === 'commit') commits.delete(sha);
    }
  }
  // What names a missing commit is a gap already, and Git cannot walk from it.
  for (const pair of denied) if (pair.split(' ').some(sha => commits.has(sha))) denied.delete(pair);
  const unproven = cutOff(project, denied);
  for (const id of ids) {
    const old = a.get(id), next = b.get(id);
    const before = old?.facts ?? null, after = next?.facts ?? null;
    const history = [old, next].some(t => t && (t.gap || [...t.commits].some(c => commits.has(c)) || [...t.denied].some(pair => denied.has(pair) && unproven(pair))));
    if (!before || !after || history) {
      gaps.push({ id, before, after, reason: history ? 'history unavailable' : 'incompatible reader evidence' });
      continue;
    }
    const findings = [];
    for (const ref of [...new Set([...old.blocking, ...next.blocking])].sort()) {
      if (old.blocking.has(ref) === next.blocking.has(ref)) continue;
      const change = next.blocking.has(ref) ? 'newly blocking' : next.advice.has(ref) ? 'moved to advice' : 'no longer blocking';
      findings.push({ ref, change });
    }
    // Both readers say paused and one cannot say since when: that alone is no change.
    const paused = before.condition === 'PAUSED' && after.condition === 'PAUSED' && [before, after].some(f => f.pause === 'unknown');
    const same = f => JSON.stringify(paused ? { ...f, pause: null } : f);
    if (!findings.length && same(before) === same(after)) continue;
    const direction = directionOf(before.stage, after.stage);
    changes.push({ id, before, after, direction, advancesWhileClaimed: !!before.claim && direction === 'advance', findings, ...(held.has(id) && { held: held.get(id) }) });
  }
  return { changes: changes.sort((x, y) => x.id < y.id ? -1 : 1), gaps };
}
