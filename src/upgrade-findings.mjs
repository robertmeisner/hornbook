// Only identifiers and gate facts cross the report boundary. Never copy a receipt, reason or reader error.
import { STAGE, ended } from '../components/backlog/lib/state.mjs';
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

export function taskFacts(state, model, id, d) {
  checked(id, /^[\w-]+-\d+$/.test(id));
  checked(d.stage, Object.hasOwn(STAGE, d.stage));
  const tip = d.inputs?.taskBranch;
  const facts = {
    stage: d.stage, condition: d.condition == null ? null : token(d.condition),
    claim: d.claim == null ? null : { holder: token(d.claim.actor.id), receipt: receipt(d.claim.receipt, id) },
    pause: d.paused == null ? null : time(d.paused.at), groomHold: hold(d.groomHold), startHold: hold(d.startHold),
    taskTip: tip == null ? null : checked(tip, isId(tip)),
  };
  const gap = d.historyFetch || optional(d.historicalGaps).length || list(d.gates).some(g =>
    list(g.reasons).some(r => /cannot (compare|compute|list|read)|history is cut off|diff unavailable|missing object/i.test(r)));
  const ref = (file, finding) => receipt(file, id) + '#' + token(finding);
  const blocking = new Set([...list(d.open.task), ...list(d.open.code), ...optional(d.open.owed)].map(f => ref(f.receipt, f.finding)));
  const advice = new Set(optional(d.advice).map(f => ref(f.receipt, f.id)));
  // As in the findings command, only this reader's counted reviews and code rechecks establish code advice.
  if (state.countedReceipts) for (const r of state.countedReceipts(model, id).valid) {
    if (r.type !== 'review' && !(r.type === 'recheck' && r.subject === 'code')) continue;
    for (const f of [...optional(r.advice), ...optional(r.findings).filter(f => f.severity !== 'blocker')]) advice.add(ref(r.file, f.id));
  }
  return { facts, blocking, advice, gap: !!gap };
}

export function compareTasks(a, b) {
  const changes = [];
  for (const id of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const old = a.get(id), next = b.get(id);
    const before = old.facts, after = next.facts;
    if (old.gap || next.gap) throw Object.assign(new Error('history unavailable'), { history: { id, before, after } });
    if (ended(before.stage) && ended(after.stage)) continue;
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
  return changes;
}
