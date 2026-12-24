// Embedded in the live script. DH-2917: the address with `inspect` means that run's row is open, with its step graph in the
// row under it; without it every row is closed. A click on a row opens it and a second one closes it, with no page load.
// Opening by a click on the row replaces the address (DH-2366), the Steps button and closing add a history entry, so Back
// returns to what was open before. A refresh that loses the open row drops it from the address.
export function workflowSelection(update) {
  const panel = document.querySelector('[data-live="run-panel"]');
  const runs = document.querySelector('[data-live="runs"]');
  if (!panel || !runs) return;
  const rows = () => [...runs.querySelectorAll('tr[data-run]')];
  const rowOf = key => rows().find(row => row.dataset.key === key);
  const topOf = row => row.getBoundingClientRect().top;
  // The open run's key, the key of the row just clicked, whether its graph is still to be
  // brought into sight, and whether the next answer is to a person's choice.
  let key = runs.querySelector('tr.selected')?.dataset.key ?? null, clicked = null, opening = false, asked = false;
  // This script holds the clicked row still itself; the browser's own anchoring would move the page a second time.
  document.body.style.overflowAnchor = 'none';
  function address() {
    const query = new URLSearchParams(location.search);
    if (key) query.set('inspect', key);
    else query.delete('inspect');
    return location.pathname + (query.size ? '?' + query : '');
  }
  const name = () => history.replaceState(history.state, '', address());
  // A shorter list must still reach the bottom of the current viewport.
  function holdPosition() {
    document.body.style.minHeight = scrollY ? Math.ceil(scrollY + innerHeight) + 'px' : '';
    if (!scrollY) window.removeEventListener('scroll', holdPosition);
  }
  // Runs `change` and scrolls by as much as it moved `row`; the page's top is as far as that goes.
  function keeping(row, change) {
    const before = row && topOf(row), room = scrollY + innerHeight;
    if (scrollY) {
      document.body.style.minHeight = Math.ceil(room) + 'px';
      window.addEventListener('scroll', holdPosition);
    }
    change();
    const now = row && rowOf(row.dataset.key), moved = now ? topOf(now) - before : 0;
    if (Math.abs(moved) < 1) return;
    // The place comes first: a new height can make the browser move the page.
    const top = scrollY + moved;
    if (top > 0) document.body.style.minHeight = Math.ceil(room + moved) + 'px';
    window.addEventListener('scroll', holdPosition);
    scrollTo({ top, behavior: 'instant' });
  }
  // Scrolls just enough to show the opened row's heading and first steps, and never the run's own row out of sight.
  function reveal() {
    const row = rowOf(key), open = row?.nextElementSibling;
    if (!open) return;
    const steps = [...open.querySelectorAll('[data-node], .flow-list > li')].filter(step => step.getClientRects().length).slice(0, 3);
    const end = Math.max(...(steps.length ? steps : [open]).map(step => step.getBoundingClientRect().bottom)) + 16;
    const room = topOf(row) - document.querySelector('.topbar').getBoundingClientRect().bottom - 8;
    const top = Math.min(room, Math.max(0, end - innerHeight));
    if (top) scrollBy({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }
  function note(text, role) {
    const line = document.createElement('p');
    line.className = 'muted';
    line.textContent = text;
    if (role) line.setAttribute('role', role);
    return line;
  }
  // Until the answer comes, and when none does, the details panel and the open row say so.
  function message(row, failed) {
    const details = note((failed ? 'Details unavailable' : 'Loading details') + ' for run ' + row.dataset.run);
    details.classList.add('run-panel');
    if (!failed) details.style.minHeight = (panel.querySelector('.run-panel')?.getBoundingClientRect().height ?? 0) + 'px';
    panel.replaceChildren(details);
    let open = row.nextElementSibling;
    if (!open?.matches('.run-open')) {
      if (open?.matches('.ov-track')) open.remove();
      open = document.createElement('tr');
      open.className = 'run-open';
      const cell = open.insertCell(), box = document.createElement('div');
      cell.colSpan = row.cells.length;
      box.className = 'run-open-in';
      cell.append(box);
      row.after(open);
    }
    const line = note(failed ? 'The steps could not be loaded: hb ui gave no answer. ' : 'Loading the steps', 'status');
    if (failed) {
      const link = document.createElement('a');
      link.href = location.pathname + '/run/' + encodeURIComponent(row.dataset.run);
      link.textContent = "Open the run's page";
      line.append(link);
    }
    open.querySelector('.run-open-in').replaceChildren(line);
  }
  // Opens `row`, or closes the open one without it; `still` is the clicked row.
  function show(row, still) {
    clicked = still?.dataset.key ?? null;
    opening = Boolean(row);
    asked = true;
    keeping(still, () => {
      runs.querySelector('tr.run-open')?.remove();
      for (const item of rows()) {
        const open = item === row;
        item.classList.toggle('selected', open);
        item.setAttribute('aria-selected', String(open));
        item.querySelector('.run-pick').setAttribute('aria-expanded', String(open));
      }
      if (row) message(row);
    });
    if (row) reveal();
    update(true, true);
  }
  runs.addEventListener('click', event => {
    const row = event.target.closest('tr[data-run]');
    if (!row || event.target.closest('a') || event.defaultPrevented) return;
    const button = event.target.closest('.run-pick'), closing = row.dataset.key === key;
    // Selecting a row's text with the mouse ends in a click too.
    if (!button && String(getSelection())) return;
    key = closing ? null : row.dataset.key;
    if (closing || button) history.pushState(null, '', address());
    else name();
    show(closing ? null : row, row);
  });
  window.addEventListener('popstate', () => {
    const chosen = new URLSearchParams(location.search).get('inspect');
    if (chosen === key) return;
    key = chosen;
    show(key ? rowOf(key) : null);
  });
  return {
    address,
    // Puts the answer in place with `swap`. The clicked row, else the open one while it is in the window, stays where it is.
    swapped(swap) {
      const row = rowOf(clicked ?? key), end = row && (row.nextElementSibling ?? row).getBoundingClientRect().bottom;
      if (row && end > 0 && topOf(row) < innerHeight) keeping(row, swap);
      else swap();
      if (key && runs.querySelector('tr.selected')?.dataset.key !== key) {
        key = null;
        name();
      }
      if (opening && key) reveal();
      // A strip that comes back when a row closes is no news.
      if (asked) for (const strip of runs.querySelectorAll('.ov-track.live-changed')) strip.classList.remove('live-changed');
      opening = asked = false;
      clicked = null;
    },
    failed() {
      opening = asked = false;
      clicked = null;
      const row = key && rowOf(key);
      if (row) message(row, true);
    },
  };
}
