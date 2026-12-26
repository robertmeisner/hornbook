// A task's product owner declines that no later approval answered (DH-2256), for the next groom's drafter to follow.
import { countedReceipts, poDecided } from './state.mjs';

// The counted declines the PO or a delegate gave after the task's last such approval (of any version), or all of them
// when it was never approved, newest first: { version, at, words }, plus person and source for a decision from the chat. One recorded
// as the recorder's summary holds `summary` in place of `words` (DH-2979).
export function declinesOf(model, id) {
  const task = model.tasks.get(id);
  const { valid } = countedReceipts(model, id);
  const decisions = valid.filter((r) => r.type === 'po-decision' && poDecided(model, task, valid, r)).sort((a, b) => a.order - b.order);
  const approved = decisions.findLast((r) => r.outcome === 'approve')?.order ?? -1;
  return decisions.filter((r) => r.outcome === 'decline' && r.order > approved).reverse()
    .map((r) => ({ version: r.taskVersion, at: r.at, ...(r.said?.summary === undefined ? { words: r.said ? r.said.words : r.channel } : { summary: r.said.summary }), ...(r.said && { person: r.said.person, source: r.said.source }) }));
}
