// DH-2372: a run journal line that an interrupted write left starting with zero bytes. The zeros are one lost row of an
// unknown run; the text after them is read as an ordinary line. Other damage (a torn fragment, zeros after or inside a
// row) keeps its ordinary reading. hb never changes the journal: only the coordinator's hb recover run-journal review
// clears the Workflows page's note, and the delivery gate keeps its own reading of the line.
import { journalReviewed } from '../components/backlog/lib/run-journal.mjs';

export const REVIEW_GUIDE = { file: 'docs/guide/run-records.md', anchor: 'review-a-gap-without-changing-history', text: 'How to review a gap' };

// The items one physical journal line (numbered from 1, empty lines counted) gives runJournalRows.
export function* lineItems(text, line) {
  const zeroed = text.length - text.replace(/^\0+/, '').length;
  const rest = text.slice(zeroed);
  let row, parsed = false;
  try { row = JSON.parse(rest); parsed = true; } catch { /* not a whole row */ }
  if (!zeroed || (rest && !parsed)) { yield parsed ? { row, line } : { invalid: true, line }; return; }
  yield { invalid: true, zeroed, line };
  if (parsed) yield { row, line };
}

// The Workflows page's journal damage notes for readJournal's result (`unreadable`, `zeroed`) in project `dir`, none once a
// valid coordinator review covers the damage. Each note is `{ text }`; a zeroed-line note also names the guide section.
export function journalNotes(dir, journal) {
  const zeroed = journal.zeroed ?? [];
  const other = journal.unreadable - zeroed.length;
  if (!journal.unreadable || journalReviewed(dir)) return [];
  const lost = zeroed.map((z) => `Journal line ${z.line} lost a row of an unknown run in an interrupted write (${z.bytes} zero bytes)${z.read ? '; the row after it was read' : ''}.`);
  return [
    zeroed.length ? { text: `${lost.join(' ')} Builds wait until the coordinator reviews the damage with hb recover run-journal.`, guide: REVIEW_GUIDE } : null,
    other > 0 ? { text: `${other} unreadable journal line${other === 1 ? ' was' : 's were'} skipped.` } : null,
  ].filter(Boolean);
}
