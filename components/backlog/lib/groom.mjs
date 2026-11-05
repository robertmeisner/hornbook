// Deterministic grooming rules. Each rule returns findings for one task.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NORMATIVE_SECTIONS, SECTIONS, openQuestions, taskSize } from './format.mjs';
import { STAGE, activeClaim, countedReceipts, lastActivity } from './state.mjs';

const ACTIVE = new Set(['REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE']);
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;

export const BUILTIN = [
  { id: 'missing-ready-items', check: (t, b) => {
    if (STAGE[b.derived(t.id).stage] >= STAGE.READY) return [];
    const empty = NORMATIVE_SECTIONS.filter((k) => (SECTIONS[k].list ? !t.sections[k].length : !t.sections[k])).map((k) => SECTIONS[k].title);
    return empty.length ? [`empty sections: ${empty.join(', ')}`] : [];
  } },
  // The Description opens with a short plain paragraph a person without context can read.
  { id: 'human-summary', check: (t) => {
    const first = t.sections.description.split(/\n\s*\n/)[0]?.trim() ?? '';
    if (!first) return ['Description has no opening summary for people'];
    const sentences = first.split(/(?<=[.!?])\s+/).filter(Boolean).length;
    const problems = [];
    if (/^\s*([-*#]|\d+\.)/m.test(first) || first.includes('`')) problems.push('the opening summary should be plain prose, without lists, headings or code');
    if (sentences > 5 || first.length > 700) problems.push(`the opening summary is long (${sentences} sentences); keep it to two to four`);
    return problems;
  } },
  { id: 'material-questions', check: (t) => {
    const n = openQuestions(t).filter((q) => q.material).length;
    return n ? [`${n} material question(s) open`] : [];
  } },
  { id: 'stale', check: (t, b, c) => {
    const d = b.derived(t.id);
    if (!ACTIVE.has(d.stage) && d.stage !== 'REFINING') return [];
    const last = (b.receipts.get(t.id) ?? []).at(-1)?.at ?? t.meta.updated_date ?? t.meta.created_date;
    const limit = c.staleDays ?? 14;
    return last && days(last, b.now) > limit ? [`no activity for ${Math.floor(days(last, b.now))} days`] : [];
  } },
  { id: 'blocked-without-next', check: (t) => (t.meta.condition === 'BLOCKED' && !t.meta.next ? ['BLOCKED without a next action'] : []) },
  { id: 'dependency-not-done-or-cycle', check: (t, b) => {
    const d = b.derived(t.id);
    if (d.cycle) return ['dependency cycle'];
    return (t.meta.dependencies ?? []).filter((dep) => !b.tasks.has(dep)).map((dep) => `dependency ${dep} does not exist`);
  } },
  { id: 'ordinal-gap-or-duplicate', check: (t, b) => {
    if (t.meta.ordinal === undefined || t.meta.ordinal === '') return b.derived(t.id).stage === 'DONE' ? [] : ['no ordinal'];
    const same = [...b.tasks.values()].filter((x) => x.id !== t.id && x.meta.ordinal === t.meta.ordinal).map((x) => x.id);
    return same.length ? [`ordinal ${t.meta.ordinal} also used by ${same.join(', ')}`] : [];
  } },
  { id: 'oversized', check: (t, b, c) => {
    const ac = t.sections.acceptance.length, steps = t.sections.plan.split('\n').filter((l) => /^\s*(\d+\.|-)\s/.test(l)).length;
    const maxAc = c.maxCriteria ?? 15, maxSteps = c.maxPlanSteps ?? 20;
    return ac > maxAc || steps > maxSteps ? [`${ac} criteria and ${steps} plan steps; consider splitting`] : [];
  } },
  { id: 'over-budget', check: (t, b, hb) => {
    const { chars, budget, over } = taskSize({ ...t, title: t.meta.title }, hb);
    return over && b.derived(t.id).stage !== 'DONE' ? [`run text is ${chars} characters, over the budget of ${budget}; split or tighten it before its next run`] : [];
  } },
  { id: 'overlap', check: (t, b) => {
    const mine = pathClaim(b, t.id);
    if (!mine) return [];
    return [...b.tasks.keys()].filter((o) => o !== t.id).flatMap((o) => {
      const other = pathClaim(b, o);
      return other && pathsOverlap(mine.paths, other.paths) ? [`claimed paths overlap ${o}`] : [];
    });
  } },
  { id: 'ready-invalidated', check: (t, b) => {
    const { valid } = countedReceipts(b, t.id);
    const approved = valid.filter((r) => r.type === 'po-decision' && r.outcome === 'approve').at(-1);
    return approved && approved.taskVersion !== t.version ? ['changed since the PO approved it'] : [];
  } },
  { id: 'status-drift', check: (t, b) => {
    const d = b.derived(t.id);
    return t.meta.status !== d.stage ? [`status says ${t.meta.status}, receipts derive ${d.stage}`] : [];
  } },
  { id: 'unadjudicated-findings', check: (t, b) => {
    const g = b.derived(t.id).gates.flatMap((x) => x.reasons).filter((r) => r.startsWith('unadjudicated'));
    return g;
  } },
  { id: 'expired-lease', check: (t, b, c) => {
    const lease = b.lease(t.id);
    return lease?.expired ? [`lease of ${lease.actor} expired at ${lease.expires}`] : [];
  } },
  { id: 'superseded-claim', check: (t, b) => b.derived(t.id).superseded.map((f) => `${f} lost to the first claim`) },
  { id: 'ignored-receipts', check: (t, b) => b.derived(t.id).ignored.map((x) => `${x.receipt} ignored: ${x.reason}`) },
  { id: 'claim-without-activity', check: (t, b, c) => {
    const lease = b.lease(t.id);
    if (!lease) return [];
    const { valid } = countedReceipts(b, t.id);
    const claimAt = valid.filter((r) => r.type === 'claim').at(-1)?.order ?? -1;
    return valid.some((r) => r.order > claimAt && (r.actor?.id === lease.actor || r.claimant === lease.actor)) ? [] : [`${lease.actor} claimed it and has recorded nothing since`];
  } },
];


// A retained claim stops reserving its paths once the task's current derived stage is past review.
const FREES_PATHS = new Set(['VERIFY', 'ACCEPTANCE', 'DONE']);
export function pathClaim(model, id) {
  const d = model.derived(id);
  return FREES_PATHS.has(d.stage) ? null : d.claim;
}

export function pathsOverlap(a = [], b = []) {
  const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return a.some((x) => b.some((y) => {
    const [p, q] = [norm(x), norm(y)];
    return !p || !q || p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`);
  }));
}

export function leaseOf(list, valid, legacy, hb, now) {
  const { claim } = activeClaim(valid, legacy);
  if (!claim) return null;
  const hours = hb.leaseHours ?? 24;
  const last = lastActivity(list.filter((r) => r.order >= claim.order), claim.actor.id) ?? claim.at;
  const expires = new Date(Date.parse(last) + hours * 3600000).toISOString();
  return { actor: claim.actor.id, since: claim.at, lastActivity: last, expires, expired: Date.parse(expires) < Date.parse(now) };
}

// Project rules installed by backlog-rules components, loaded in sorted order.
export async function loadRules(project) {
  const root = path.join(project, '.harness/rules');
  const rules = [...BUILTIN];
  if (!fs.existsSync(root)) return rules;
  const files = [];
  for (const comp of fs.readdirSync(root).sort()) {
    const dir = path.join(root, comp);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).sort()) if (f.endsWith('.mjs')) files.push(path.join(dir, f));
  }
  for (const f of files) {
    const mod = await import(pathToFileURL(f).href);
    for (const rule of [mod.default, ...(mod.rules ?? [])].flat().filter(Boolean)) {
      if (rules.some((r) => r.id === rule.id)) throw new Error(`duplicate grooming rule ${rule.id} in ${f}`);
      rules.push(rule);
    }
  }
  return rules;
}
