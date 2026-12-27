// What a task page shows of its owner's acceptance: the ticked criteria and Definition of Done items and one fenced
// record in the Final Summary. Both are derived from the receipts and sit outside the task version, so writing them
// changes no version and drops no approval.
import { CHECKLIST, SECTIONS } from './format.mjs';
import { countedReceipts, decider, holdsRole, roleEvidence, roleHolder, versionAt, withOwner } from './state.mjs';

const TICKED = ['acceptance', 'dod'];
const SUMMARY = SECTIONS.summary.marker;
const OPEN = /^```hb-acceptance\s*$/;
const CLOSE = /^```\s*$/;
const PLACEHOLDER = 'None yet.';

// The last counted owner accept of a DONE task that names the last verify receipt and binds the current version, or null.
export function decisionOf(model, id) {
  const t = model.tasks.get(id);
  if (!t || model.derived(id).stage !== 'DONE') return null;
  const { valid } = countedReceipts(model, id);
  const verify = valid.filter((r) => r.type === 'verify' || r.type === 'direct').at(-1);
  const authority = [...(model.receipts.get('*') ?? []), ...valid];
  // Each decision is judged by its own owner (state.mjs, ownerOf): the receipt's, else the field, else the default.
  const by = (r) => withOwner(model, t, r);
  return valid.filter((r) => r.type === 'owner-decision' && r.outcome === 'accept' && r.verify === verify?.file
    && holdsRole(authority, 'owner', decider(r), by(r), r.order) && binds(model, t, r)).at(-1) ?? null;
}

// The change a task's owner first accepted (DH-2001): the first owner accept among all its receipts, counted or not, since
// a return after acceptance stops the first one counting and the judge trial needs it, and the range of the verify or
// direct receipt it names. Null when the task has no acceptance or that receipt names no range.
export function acceptedChangeOf(model, id) {
  const receipts = model.receipts.get(id) ?? [];
  const decision = receipts.find((r) => r?.type === 'owner-decision' && r.outcome === 'accept');
  const named = decision && receipts.find((r) => (r?.type === 'verify' || r?.type === 'direct') && r.file === decision.verify);
  const { base, head } = named?.range ?? {};
  if (typeof base !== 'string' || typeof head !== 'string') return null;
  return { base, head, integrated: named.integrated ?? null, verify: named.file, at: decision.at ?? null };
}

// A decision names the version it accepted. One that names none binds a leaf only when the task's text at the decision's
// ledger commit equals its text now; a parent's stage ignores its version, so a parent needs a decision that names it.
function binds(model, t, r) {
  if (r.taskVersion !== undefined) return r.taskVersion === t.version;
  if (model.children.has(t.id)) return false;
  return versionAt(model, r.commit, t.id) === t.version;
}

// The record of an accepted task, as lines: who accepted and by which delegation, the decision, the version it names,
// the verify receipt with its checks, and the counted reviews and rechecks recorded before the decision.
export function recordOf(model, decision) {
  const t = model.tasks.get(decision.task);
  const { valid } = countedReceipts(model, decision.task);
  const verify = valid.find((r) => r.file === decision.verify);
  const authority = [...(model.receipts.get('*') ?? []), ...valid];
  const judge = withOwner(model, t, decision);
  // The person whose words or decision a coordinator recorded accepted, and the record names that coordinator too (DH-1114).
  const who = decider(decision);
  const evidence = roleEvidence(authority, 'owner', who, judge, decision.order);
  const namedOwner = who.id === roleHolder(authority, 'owner', judge, decision.order);
  const via = namedOwner ? (evidence?.type === 'handover' ? 'owner; handover ' + evidence.file : 'owner')
    : 'delegate; delegation ' + evidence?.file;
  const fields = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('; ');
  const list = (name, items) => (items.length ? [`${name}:`, ...items] : [`${name}: none`]);
  const reviews = valid.filter((r) => (r.type === 'review' || r.type === 'recheck') && r.order < decision.order)
    .map((r) => fields({ receipt: r.file, type: r.type, by: r.actor.id, at: r.at, base: r.base, head: r.head }));
  return [
    `accepted by: ${who.id} (${via})${decision.said ? `; recorded by ${decision.actor.id} ${decision.said.summary === undefined ? 'from their words' : 'as a summary of their decision'}` : ''}`,
    `decision: ${fields({ receipt: decision.file, at: decision.at, channel: decision.channel, words: decision.said?.words, summary: decision.said?.summary, source: decision.said?.source, scope: decision.scope, residuals: decision.residuals, note: decision.note })}`,
    `version: ${decision.taskVersion ?? 'none recorded'}`,
    // A task delivered outside the workflows says so, with who recorded it under which authority and its evidence.
    ...(verify.type === 'direct' ? [
      `direct: ${fields({ receipt: verify.file, route: 'delivered outside the workflows', range: `${verify.range.base}..${verify.range.head}`, integration: verify.integration, repository: verify.repository && `${verify.repository.path} (${verify.repository.url})`, by: verify.actor.id, channel: verify.channel })}`,
      `review: ${fields({ receipt: verify.review.receipt, reviewer: verify.review.reviewer })}`,
      ...list(`checks on ${verify.checksCommit}`, verify.checks.map(fields)),
    ] : [
      `verify: ${fields({ receipt: verify.file, integrated: verify.integrated, integration: verify.integration, range: `${verify.range.base}..${verify.range.head}`, reviewedHead: verify.reviewedHead })}`,
      ...list('checks', verify.checks.map(fields)),
    ]),
    ...list('reviews', reviews),
  ].map((l) => l.replace(/\s*\n\s*/g, ' ')).join('\n');
}

// The text of a task file with its ticks and Final Summary record set for the decision (null: none binds it). Other text
// stays as it is, and the same text comes back when nothing changes.
export function applyView(raw, decision, record) {
  let text = raw;
  for (const key of TICKED) {
    const at = span(text, SECTIONS[key].marker);
    if (!at) continue;
    const body = text.slice(...at).split('\n')
      .map((l) => (CHECKLIST.test(l) ? l.replace(/^- \[[ xX]\]/, decision ? '- [x]' : '- [ ]') : l)).join('\n');
    text = text.slice(0, at[0]) + body + text.slice(at[1]);
  }
  return summary(text, decision ? record : null);
}

// Text between a section's BEGIN and END markers, as [start, end]; null when either is missing.
function span(text, marker) {
  const begin = `<!-- ${marker}:BEGIN -->`;
  const a = text.indexOf(begin);
  const b = a < 0 ? -1 : text.indexOf(`<!-- ${marker}:END -->`, a);
  return b < 0 ? null : [a + begin.length, b];
}

// The record block among the Final Summary's lines: where the first one stood, or the end. An opening fence with no
// closing fence takes the lines up to the next blank line, so text after a damaged block is kept.
// shortcut: a damaged block is only recognised by its blank-line end, not by content, when to upgrade: never needed for
// blocks this command writes, which have no blank lines.
function summary(text, record) {
  const at = span(text, SUMMARY);
  const body = (lines) => (lines.length ? `\n${lines.join('\n')}\n` : '\n');
  if (!at) return record ? `${text.replace(/\n*$/, '\n')}\n## ${SECTIONS.summary.title}\n\n<!-- ${SUMMARY}:BEGIN -->${body(blockLines(record))}<!-- ${SUMMARY}:END -->\n` : text;
  const inner = text.slice(...at).replace(/^\n/, '').replace(/\n$/, '');
  const lines = inner ? inner.split('\n') : [];
  const kept = [];
  let place = -1, found = false;
  for (let i = 0; i < lines.length; i++) {
    if (!OPEN.test(lines[i])) { kept.push(lines[i]); continue; }
    if (place < 0) place = kept.length;
    found = true;
    let j = i + 1;
    while (j < lines.length && !CLOSE.test(lines[j]) && lines[j].trim()) j++;
    i = CLOSE.test(lines[j] ?? '') ? j : j - 1;
  }
  if (!found && !record) return text;
  let out = kept;
  if (record) {
    const block = blockLines(record);
    const rest = kept.join('\n').trim() === PLACEHOLDER ? [] : kept;
    if (rest !== kept) place = -1;
    if (place >= 0) out = [...rest.slice(0, place), ...block, ...rest.slice(place)];
    else out = [...rest, ...(rest.some((l) => l.trim()) ? [''] : []), ...block];
  }
  return text.slice(0, at[0]) + body(out) + text.slice(at[1]);
}

const blockLines = (record) => ['```hb-acceptance', ...record.split('\n'), '```'];
