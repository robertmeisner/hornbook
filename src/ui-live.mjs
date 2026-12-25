// DH-1687: pages that show live work update themselves. A view wraps each part of its page that updates in an element
// with `data-live="<name>"` and marks each item in it with a unique `data-key`; the page frame (src/ui-shell.mjs) adds
// LIVE_STYLE, LIVE_STATUS and LIVE_SCRIPT only to a page holding such a part. While the tab is visible the script asks for
// the page's current address every LIVE_MS, puts each answer part in place of its own and the answer's top-bar counters,
// computer readout and menu cues in place of the page's, keeps what the person set (open sections, scroll, the board's picked stage) and briefly marks
// the items that are new or whose text changed. It runs no script that arrives in an answer.
import { workflowSelection } from './ui-workflow-selection.mjs';
import { duration } from './ui-flow.mjs';
import { figures } from './ui-numbers.mjs';

export const LIVE_MS = 15000;

// Whether rendered content holds a live part.
export const isLive = (content) => /<[a-z][^>]*\sdata-live="/.test(content);

// What a compared item's text leaves out because it moves with the clock alone: times, a card's age, the usual-time bar.
const DRIFT = 'time,.age,.ov-usual';

// An item's text as the comparison reads it: its text nodes, without the parts matching `drift`.
export function itemText(node, drift) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1 || node.matches(drift)) return '';
  let text = '';
  for (const child of node.childNodes) text += itemText(child, drift);
  return text;
}

// The live part's items, key to compared text; only the innermost keyed items count, so a column is not marked for a card.
export function texts(part, drift) {
  const out = Object.create(null);
  for (const el of part.querySelectorAll('[data-key]')) if (!el.querySelector('[data-key]')) out[el.getAttribute('data-key')] = itemText(el, drift);
  return out;
}

// The keys whose item is new or whose text changed.
export const changedKeys = (before, after) => Object.keys(after).filter((k) => before[k] !== after[k]);

// The part's details elements, each named by the data-key of the item it sits in (itself included) and its place there.
export function folds(part) {
  const seen = Object.create(null);
  return [...part.querySelectorAll('details')].map((d) => {
    const owner = d.closest('[data-key]');
    const key = owner ? owner.getAttribute('data-key') : '';
    seen[key] = (seen[key] ?? 0) + 1;
    return [`${key}#${seen[key]}`, d];
  });
}

export const LIVE_SCRIPT = `(() => {
  const DRIFT = ${JSON.stringify(DRIFT)}, FIELD = 'input,select,textarea,[contenteditable]', FOCUS = 'a,summary,button', duration = ${duration}, figures = ${figures}, itemText = ${itemText}, texts = ${texts}, changedKeys = ${changedKeys}, folds = ${folds};
  const status = document.getElementById('live-status');
  const foldsByPart = Object.create(null);
  let last = Date.now(), reason = '', busy = false, again = false, timer = null;
  const show = () => {
    if (!status) return;
    if (document.hidden || reason) status.textContent = reason && !document.hidden ? 'Not updated: ' + reason : 'Paused';
    else status.innerHTML = 'Updated ' + figures(duration(Math.max(0, Math.floor((Date.now() - last) / 1000) * 1000))) + ' ago';
    status.classList.toggle('live-fine', !document.hidden && !reason);
  };
  // A person selecting text or typing in a field of a live part is not interrupted: the update waits for the next turn.
  // A focused link or summary (a click focuses it) does not hold the update; the swap puts its focus back.
  const waits = () => {
    const sel = typeof getSelection === 'function' ? getSelection() : null;
    if (sel && String(sel)) return true;
    const f = document.activeElement;
    return Boolean(f && f.closest && f.closest('[data-live]') && f.matches(FIELD) && !f.matches('.flow-mode'));
  };
  const fresh = (from) => { for (const s of from.querySelectorAll('script')) s.remove(); return [...from.childNodes].map((n) => document.importNode(n, true)); };
  // A focused link outside every keyed item, a question mark or a counter, is found again by its address and its
  // place among the links to it.
  const linkFocus = (box) => {
    const f = document.activeElement, href = f && f.getAttribute && f.getAttribute('href');
    const same = () => [...box.querySelectorAll('a')].filter((a) => a.getAttribute('href') === href), at = href ? same().indexOf(f) : -1;
    return () => { if (at >= 0) (same()[at] ?? same()[0])?.focus({ preventScroll: true }); };
  };
  const swap = (part, next) => {
    const list = part.getAttribute('data-live') === 'runs' && part.querySelector('.runs-scroll');
    const scroll = list?.scrollLeft;
    const before = texts(part, DRIFT);
    const open = foldsByPart[part.getAttribute('data-live')] ??= Object.create(null);
    for (const [k, d] of folds(part)) open[k] = d.open;
    const picked = part.querySelector('.stage-col.shown'), stage = picked && picked.getAttribute('data-stage');
    // The stage row holds no keyed item: its picked and its focused button are found again by their stage (DH-2743).
    const tab = (test) => part.getAttribute('data-live') === 'stages' && [...part.querySelectorAll('[data-stage]')].find(test)?.getAttribute('data-stage');
    const current = tab((a) => a.getAttribute('aria-current')), focused = tab((a) => a === document.activeElement);
    const box = part.parentNode, left = box ? box.scrollLeft : 0, x = scrollX, y = scrollY;
    // The focused element, as the keyed item it sits in and its place among that item's focusable elements.
    const f = document.activeElement, owner = f && f.closest && f.closest('[data-live]') === part ? f.closest('[data-key]') : null;
    const focusKey = owner && owner.getAttribute('data-key'), focusAt = owner ? [owner, ...owner.querySelectorAll(FOCUS)].indexOf(f) : -1;
    const refocus = owner ? null : linkFocus(part);
    // DH-1941: a resting page holds its highlights still, so an item lit during the rest stays lit until the page wakes.
    const lit = document.documentElement.hasAttribute('data-rest') ? [...part.querySelectorAll('.live-changed')].map((e) => e.getAttribute('data-key')) : [];
    const mode = part.getAttribute('data-live') === 'runs' && part.querySelector('.flow-mode:checked');
    const track = mode && (mode.classList.contains('fm-time') ? '.time-scroll' : '.flow-scroll');
    const offset = track && part.querySelector(track).scrollLeft;
    // The details panel scrolls in itself beside a long list; the same run's keeps its place.
    const pane = part.querySelector('.run-panel'), down = pane?.scrollTop;
    part.replaceChildren(...fresh(next));
    const details = down ? part.querySelector('.run-panel') : null;
    if (details && details.dataset.panel === pane.dataset.panel) details.scrollTop = down;
    if (mode) {
      const radio = [...part.querySelectorAll('.flow-mode')].find(el => el.id === mode.id);
      if (radio) {
        radio.checked = true;
        part.querySelector(track).scrollLeft = offset;
        if (f === mode) radio.focus({ preventScroll: true });
      }
    }
    for (const [k, d] of folds(part)) if (k in open && !(d.matches('.run-more') && d.open)) d.open = open[k];
    const scroller = list && part.querySelector('.runs-scroll');
    if (scroller) scroller.scrollLeft = scroll;
    const again = focusKey && [...part.querySelectorAll('[data-key]')].find((e) => e.getAttribute('data-key') === focusKey);
    const target = again && focusAt >= 0 && [again, ...again.querySelectorAll(FOCUS)][focusAt];
    if (target) target.focus({ preventScroll: true });
    refocus?.();
    const cols = [...part.querySelectorAll('.stage-col')];
    if (stage && cols.some((c) => c.getAttribute('data-stage') === stage)) for (const c of cols) c.classList.toggle('shown', c.getAttribute('data-stage') === stage);
    const tabs = current || focused ? [...part.querySelectorAll('[data-stage]')] : [];
    if (tabs.some((a) => a.getAttribute('data-stage') === current)) for (const a of tabs) { if (a.getAttribute('data-stage') === current) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); }
    tabs.find((a) => a.getAttribute('data-stage') === focused)?.focus({ preventScroll: true });
    const changed = new Set([...changedKeys(before, texts(part, DRIFT)), ...lit]);
    for (const el of part.querySelectorAll('[data-key]')) if (changed.has(el.getAttribute('data-key')) && !el.querySelector('[data-key]')) el.classList.add('live-changed');
    // The page-open pulse plays once: an updated part stops it on the items that did not change.
    part.classList.add('live-updated');
    if (box) box.scrollLeft = left;
    scrollTo(x, y);
  };
  // now === true: a person asked for it (DH-1940), so it neither waits for a selection nor is dropped while one is in flight.
  let generation = 0;
  const update = async (now, choosing = false) => {
    if (document.hidden) return show();
    if (busy && !choosing) { again = again || now === true; return; }
    if (now !== true && waits()) return;
    const request = ++generation;
    busy = true;
    try {
      const res = await fetch(selection?.address() ?? location.href, { headers: { accept: 'text/html' } });
      if (request !== generation) return;
      if (!res.ok) { reason = String(res.status); return; }
      const next = new DOMParser().parseFromString(await res.text(), 'text/html');
      if (request !== generation || (now !== true && waits())) return;
      const parts = [...document.querySelectorAll('[data-live]')];
      const found = parts.map((p) => next.querySelector('[data-live="' + p.getAttribute('data-live') + '"]'));
      // An answer without the page's live parts is another page: read it whole, once, and stop.
      if (!parts.length || found.some((f) => !f)) {
        if (selection) throw new Error('Missing workflow parts');
        clearInterval(timer); location.reload(); return;
      }
      const swapAll = () => parts.forEach((p, i) => swap(p, found[i]));
      if (selection) selection.swapped(swapAll);
      else swapAll();
      const bar = document.querySelector('.counters'), nextBar = next.querySelector('.counters');
      if (bar && nextBar) {
        const refocus = linkFocus(bar);
        bar.replaceChildren(...fresh(nextBar));
        refocus();
      }
      // DH-1989: the computer readout takes the answer's, before the top bar's counters and before the menu's footer.
      for (const [box, anchor] of [['.topbar', '.bar-leading'], ['.side-body', '.side-foot']]) {
        const old = document.querySelector(box + ' .host-load'), got = next.querySelector(box + ' .host-load'), at = document.querySelector(box + ' ' + anchor);
        if (old && got) {
          // Keep the native disclosure and its focused summary in place.
          for (const part of ['summary', '.load-info']) old.querySelector(part).replaceChildren(...fresh(got.querySelector(part)));
          continue;
        }
        if (old) old.remove();
        if (got && at) {
          const copy = document.importNode(got, true);
          if (box === '.topbar') at.append(copy);
          else at.before(copy);
        }
      }
      // DH-1929: each menu entry takes its cue from the answer's entry of the same address; the links stay, so focus stays.
      const links = [...next.querySelectorAll('nav.sections a.section-link')];
      for (const a of document.querySelectorAll('nav.sections a.section-link')) {
        const b = links.find((l) => l.getAttribute('href') === a.getAttribute('href')), cue = b && b.querySelector('.nav-cue');
        a.replaceChildren(...[...a.childNodes].filter((n) => !(n.nodeType === 1 && n.matches('.nav-cue'))), ...(cue ? [document.importNode(cue, true)] : []));
      }
      reason = '';
      last = Date.now();
    } catch {
      if (request === generation) reason = 'no answer';
    } finally {
      if (request !== generation) return;
      if (reason && choosing) selection.failed();
      busy = false;
      show();
      if (again) { again = false; update(true); }
    }
  };
  const selection = (${workflowSelection})(update);
  // DH-1940: a plain click on Show all done tasks fills the page in place from the link's address, which the address bar keeps.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a.stage-all');
    if (!a || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    history.replaceState(null, '', a.getAttribute('href'));
    a.textContent = 'Loading all done tasks\u2026';
    update(true);
  });
  document.addEventListener('visibilitychange', () => (document.hidden ? show() : update()));
  timer = setInterval(update, ${LIVE_MS});
  setInterval(show, 1000);
  show();
})();`;

// The top bar's status line, filled by the script.
export const LIVE_STATUS = '<span class="live-status" id="live-status"></span>';

// A live part lays out as its content would (display:contents keeps the board's sticky hint and scroll). A changed or new
// item's highlight fades over two seconds, a static outline under reduced motion; an updated part stops the page-open
// pulse of the Needs you cards that did not change. DH-1844: below 760 px the status line hangs on a small pill under the
// header row's right edge, over the page's top margin, so the row stays one line; DH-1900: on the opaque panel colour, so scrolled text never reads through it;
// DH-1951, DH-2877: the line with the project's name keeps clear of the pill, so the pill never covers what follows it.
// DH-2898: there it shows only while the page is paused or could not be updated.
export const LIVE_STYLE = `
[data-live]{display:contents}
.live-status{color:var(--muted);font-size:var(--text-xs);white-space:nowrap;font-variant-numeric:tabular-nums}
.live-changed{outline:2px solid transparent;outline-offset:-2px;animation:hb-live 2s ease-out 1}
@keyframes hb-live{from{background-color:var(--accent-soft);outline-color:var(--accent)}to{background-color:transparent;outline-color:transparent}}
.live-updated .attention:not(.live-changed),.live-updated .stage-card:not(.live-changed){animation:none}
@media (prefers-reduced-motion: reduce){.live-changed{animation:none;outline-color:var(--accent)}}
@media (max-width:760px){.live-status{position:absolute;top:100%;right:14px;margin-top:2px;padding:0 8px;line-height:16px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--panel)}}
@media (max-width:760px){.live-status.live-fine{display:none}}
`;
