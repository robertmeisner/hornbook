// DH-1518: a long text of a task's page, folded behind its own start; the page's items and its History (DH-2879) use it.
import { escapeHtml as esc } from './ui-components.mjs';

const ITEM_MAX = 200;
const openCode = (text) => (text.match(/`/g) ?? []).length % 2 === 1;

export const LONG_TEXT_STYLE = `details.item-more{margin:2px 0 0}
details:not([open])>summary>.when-open,details[open]>summary>.when-closed{display:none}
:is(li,.tl-reason,dd):has(>details.item-more[open])>.item-lead{display:none}`;

// A text longer than ITEM_MAX shows its first sentence, or else its first `max` characters, and its full text behind a
// closed Show all, which hides the shown start and reads Show less while open. render: text to HTML. A lead never ends
// inside an inline code span, so no stray backtick shows.
export function itemText(text, render = esc, max = ITEM_MAX) {
  const full = String(text ?? '');
  if (full.length <= ITEM_MAX) return render(full);
  const sentence = /^[\s\S]+?[.!?](?=\s)/.exec(full)?.[0];
  let part = full.slice(0, max - 1);
  if (openCode(part)) part = part.slice(0, part.lastIndexOf('`'));
  const lead = sentence && sentence.length <= max && !openCode(sentence) ? sentence : `${part.trimEnd()}…`;
  return `<span class="item-lead">${render(lead)}</span><details class="more item-more"><summary><span class="when-closed">Show all</span><span class="when-open">Show less</span></summary>${render(full)}</details>`;
}
