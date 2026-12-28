// Only identifiers and gate facts cross the report boundary. Never copy a receipt, reason or reader error.
import { STAGE, ended } from '../components/backlog/lib/state.mjs';
import { run } from './util.mjs';
import { isId } from '../components/backlog/lib/cache.mjs';

function checked(value, ok) {
  if (!ok) throw new Error('incompatible backlog evidence');
  return value;
}
const token = (s) => checked(s, typeof s === 'string' && /^[\w.-][\w.:-]*$/.test(s) && !s.includes('..'));
const receipt = (s, id) => checked(s, typeof s === 'string' && s.startsWith(`receipts/${id}/`) && /^receipts\/[\w-]+\/[\w.-]+\.json$/.test(s));
const list = (a) => checked(a, Array.isArray(a));
const optional = (a) => a === undefined ? [] : list(a);
const time = (s) => checked(s, typeof s === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(s));
const hold = (h) => h == null ? null : { at: time(h.at), by: token(h.by), until: h.until == null ? null : token(h.until) };

function taskFacts(id, d, valid) {
  checked(d.stage, typeof d.stage === 'string' && Object.hasOwn(STAGE, d.stage));
  checked(d, d.id === id && Object.hasOwn(d, 'claim') && d.inputs && typeof d.inputs === 'object');
  const tip = d.inputs.taskBranch;
  const facts = {
    stage: d.stage, condition: d.condition == null ? null : token(d.condition),
    claim: d.claim == null ? null : { holder: token(d.claim.actor.id), receipt: receipt(d.claim.receipt, id) },
    pause: d.paused == null ? null : time(d.paused.at), groomHold: hold(d.groomHold), startHold: hold(d.startHold),
    taskTip: tip == null ? null : checked(tip, isId(tip)),
  };
  const gap = d.inputs.integration === null || d.historyFetch || optional(d.historicalGaps).length || list(d.gates).some(g =>
    list(g.reasons).some(r => {
      checked(r, typeof r === 'string');
      return /cannot (compare|compute|list|read)|history is cut off|diff unavailable|missing object/i.test(r);
    }));
  const ref = (file, finding) => receipt(file, id) + '#' + token(finding);
  const owed = d.open.owed === undefined ? optional(d.repairs).filter(f => !f.repair) : list(d.open.owed);
  const blocking = new Set([...list(d.open.task), ...list(d.open.code), ...owed].map(f => ref(f.receipt, f.finding)));
  const advice = new Set(optional(d.advice).map(f => ref(f.receipt, f.id)));
  // As in the findings command, only this reader's counted reviews and code rechecks establish code advice.
  for (const r of valid) {
    if (r.type !== 'review' && !(r.type === 'recheck' && r.subject === 'code')) continue;
    for (const f of [...optional(r.advice), ...optional(r.findings).filter(f => f.severity !== 'blocker')]) advice.add(ref(r.file, f.id));
  }
  return { facts, blocking, advice, gap: !!gap };
}

// Git can answer an ancestry question negatively when an object is missing. Check the commits
// actually used by either reader together, independently of its verdict.
export function deriveFacts(state, model, repo, trackPatches) {
  const memo = new Map(), tasks = new Map();
  for (const id of model.tasks.keys()) {
    checked(id, typeof id === 'string' && /^[\w-]+-\d+$/.test(id));
    tasks.set(id, { commits: new Set(), patches: trackPatches ? new Set() : null });
  }
  let stack, current;
  for (const [key, ask] of Object.entries(model.ask)) {
    if (typeof ask !== 'function') continue;
    model.ask[key] = (...args) => {
      // A child or dependency can make all its queries before its own turn in the shared memo.
      const { commits, patches } = stack.size > 1 ? tasks.get([...stack].at(-1)) : current;
      for (const arg of args) if (isId(arg)) commits.add(arg);
      if (patches && (key === 'patchId' || key === 'contextPatchId')) {
        const [base, head] = args;
        checked(args, isId(base) && isId(head));
        patches.add(head + ' ' + base);
      }
      return ask(...args);
    };
  }
  for (const [id, task] of tasks) {
    current = task;
    stack = new Set();
    try {
      const d = state.deriveTask(model, id, { repo, memo, stack });
      const valid = state.countedReceipts ? state.countedReceipts(model, id).valid : [];
      Object.assign(task, taskFacts(id, d, valid));
      const start = valid.findLast(r => r.type === 'start-hold');
      if (start?.until && !start.cleared && start.until !== id && tasks.has(start.until) && ['REFINING', 'READY'].includes(d.stage)) {
        // Hold checks copy the stack. Keep the original verdict and replay only this task's queries with the target already on the stack.
        const local = new Map(memo);
        local.delete(id);
        task.commits.clear();
        task.patches?.clear();
        stack = new Set([start.until]);
        state.deriveTask(model, id, { repo, memo: local, stack });
      }
      for (const tip of [d.inputs.taskBranch, d.inputs.integration, d.reviewedHead, d.batchBaseline]) if (isId(tip)) task.commits.add(tip);
    } catch { task.facts = null; }
  }
  return tasks;
}

export function compareTasks(project, a, b, patches) {
  const changes = [], gaps = [];
  const ids = [...new Set([...a.keys(), ...b.keys()])]
    .filter(id => !ended(a.get(id)?.facts?.stage) || !ended(b.get(id)?.facts?.stage)).sort();
  const commits = new Set();
  for (const id of ids) for (const task of [a.get(id), b.get(id)]) {
    if (!task) continue;
    for (const sha of task.commits) commits.add(sha);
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
  for (const id of ids) {
    const old = a.get(id), next = b.get(id);
    const before = old?.facts ?? null, after = next?.facts ?? null;
    const history = [old, next].some(t => t && (t.gap || [...t.commits].some(c => commits.has(c))));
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
    if (!findings.length && JSON.stringify(before) === JSON.stringify(after)) continue;
    const direction = before.stage === after.stage ? 'unchanged' : after.stage === 'CLOSED' ? 'closed' : before.stage === 'CLOSED' ? 'reopened'
      : STAGE[before.stage] < STAGE[after.stage] ? 'advance' : 'regress';
    changes.push({ id, before, after, direction, advancesWhileClaimed: !!before.claim && direction === 'advance', findings });
  }
  return { changes, gaps };
}
