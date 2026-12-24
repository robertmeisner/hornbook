// DH-2879: where the keyboard is after a person opens or closes a task on the Tasks page: on the task's heading, then
// back on the card or row they came from. Two texts for the page's inline scripts: FOCUS_SCRIPT, the parts Board and
// List call when they swap the pane in place, and LINKS_FOCUS_SCRIPT, which takes the intent over to the next page, as
// Links opens and closes a task by loading one. A page that reloads itself while it waits for data (the shell's
// waiting-reload script) puts the focus back where it was; every other load leaves it to the browser.
export const FOCUS_SCRIPT = `
  const taskOf = (url) => (/[?&]task=([^&#]+)/.exec(url ?? '') ?? /\\/task\\/([^/?#]+)/.exec(url ?? ''))?.[1] ?? null;
  const tab = {
    take: (key) => { try { const v = globalThis.sessionStorage.getItem(key); globalThis.sessionStorage.removeItem(key); return v && JSON.parse(v); } catch { return null; } },
    put: (key, value) => { try { globalThis.sessionStorage.setItem(key, JSON.stringify(value)); } catch {} },
  };
  const address = () => location.pathname + location.search;
  const focusTitle = () => {
    const title = document.querySelector('.pane-title');
    if (!title) return false;
    title.setAttribute('tabindex', '-1');
    title.focus?.({ preventScroll: true });
    return true;
  };
  // The link the task was opened from, else the task's card or row that can take the focus, the one in its stage before
  // its copies in the columns ahead of the stages: a folded one, or one in a column a phone hides, cannot.
  const focusCard = (task, opener) => {
    const cards = [...document.querySelectorAll('.stage-card'), ...document.querySelectorAll('.task-row')].map((c) => c.querySelector('.task-link')).reverse();
    [opener, ...cards, ...document.querySelectorAll('.node')].some((a) => {
      if (!task || !a?.isConnected || taskOf(a.getAttribute('href')) !== task) return false;
      a.focus?.();
      return document.activeElement === a;
    });
  };
  const stay = 'hb-task-stay';
  const focusable = () => [...document.querySelectorAll('a,button,input,select,summary,.pane-title')];
  const named = (el) => JSON.stringify([el.tagName, ...['id', 'name', 'href'].map((n) => el.getAttribute(n)), el.getAttribute('href') ? null : el.textContent]);
  addEventListener('pagehide', () => {
    const el = document.activeElement;
    if (!document.getElementById?.('waiting-reload') || !el?.getAttribute) return;
    const like = focusable().filter((x) => named(x) === named(el));
    if (like.includes(el)) tab.put(stay, { at: address(), named: named(el), nth: like.indexOf(el) });
  });
  const stayed = tab.take(stay);
  if (stayed?.at === address()) {
    const el = focusable().filter((x) => named(x) === stayed.named)[stayed.nth];
    if (el?.getAttribute('class') === 'pane-title') focusTitle(); else el?.focus?.({ preventScroll: true });
  }
`;

export const LINKS_FOCUS_SCRIPT = `(() => {${FOCUS_SCRIPT}
  const key = 'hb-task-focus';
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return;
    const close = e.target.closest('.pane-close'), link = close ?? e.target.closest('.node') ?? e.target.closest('.task-link') ?? (e.target.closest('.pane-facts') && e.target.closest('a'));
    if (link) tab.put(key, { to: link.getAttribute('href'), card: close ? taskOf(address()) : null });
  });
  const came = tab.take(key);
  if (came?.to !== address()) return;
  if (came.card) focusCard(came.card);
  // A pane still being read has no heading yet; the page that brings it takes the focus.
  else if (!focusTitle()) tab.put(key, came);
})();`;
