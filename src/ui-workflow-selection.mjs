// Embedded in the live script. A choice replaces the address in place (DH-2366): no page load and no new history entry,
// so a reload or a copied link names the chosen run; a refresh that loses the chosen row drops it from the address again.
// DH-2878: Inspect scrolls to the run's panel and has a history entry of its own, so Back returns to the run chosen before.
export function workflowSelection(update) {
  let inspect = false;
  const panel = document.querySelector('[data-live="run-panel"]');
  const graph = document.querySelector('[data-live="run-graph"]');
  const runs = document.querySelector('[data-live="runs"]');
  if (!panel || !graph || !runs) return;
  const selected = () => runs.querySelector('tr.selected');
  // A reloaded address keeps its run chosen through later live refreshes.
  const named = new URLSearchParams(location.search).get('inspect');
  let key = selected()?.dataset.key === named ? named : null;
  function address() {
    const query = new URLSearchParams(location.search);
    if (key) query.set('inspect', key);
    else query.delete('inspect');
    return location.pathname + (query.size ? '?' + query : '');
  }
  const name = () => history.replaceState(history.state, '', address());
  // A shorter result must still reach the bottom of the current viewport.
  function holdPosition() {
    document.body.style.minHeight = scrollY ? Math.ceil(scrollY + innerHeight) + 'px' : '';
    if (!scrollY) window.removeEventListener('scroll', holdPosition);
  }
  function message(text) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.setAttribute('role', 'status');
    note.textContent = text + ' for run ' + selected().dataset.run;
    note.classList.add('run-panel');
    // Keep the document tall enough for the current scroll position until the live swap.
    const space = document.createElement('div');
    if (text === 'Loading details') {
      const facts = panel.querySelector('.run-panel');
      const chart = graph.querySelector('.graph-section, .unavailable, [inert]');
      if (facts) note.style.minHeight = facts.getBoundingClientRect().height + 'px';
      if (chart) {
        space.inert = true;
        space.style.height = chart.getBoundingClientRect().height + 'px';
        space.style.marginBottom = getComputedStyle(chart).marginBottom;
      }
    }
    panel.replaceChildren(note);
    graph.replaceChildren(space);
  }
  function choose(row) {
    for (const item of runs.querySelectorAll('tr[data-run]')) {
      const picked = item === row;
      item.classList.toggle('selected', picked);
      item.setAttribute('aria-selected', String(picked));
      item.querySelector('.run-pick').setAttribute('aria-pressed', String(picked));
    }
    if (!inspect && scrollY) {
      holdPosition();
      window.addEventListener('scroll', holdPosition);
    }
    message('Loading details');
    update(true, true);
  }
  runs.addEventListener('click', event => {
    const row = event.target.closest('tr[data-run]');
    if (!row || event.target.closest('a') || event.defaultPrevented) return;
    const before = key;
    key = row.dataset.key;
    inspect = !!event.target.closest('.run-pick');
    if (inspect && key !== before) history.pushState(null, '', address());
    else name();
    choose(row);
  });
  window.addEventListener('popstate', () => {
    const chosen = new URLSearchParams(location.search).get('inspect');
    if (chosen === key) return;
    key = chosen;
    inspect = false;
    const row = [...runs.querySelectorAll('tr[data-run]')].find(item => item.dataset.key === key);
    if (row) choose(row);
    else update(true, true);
  });
  return {
    address,
    refreshed() {
      const reveal = inspect;
      inspect = false;
      if (key && selected()?.dataset.key !== key) {
        key = null;
        name();
      }
      const section = reveal && key && panel.querySelector('.run-panel');
      if (section) {
        window.removeEventListener('scroll', holdPosition);
        document.body.style.minHeight = '';
        const header = document.querySelector('.topbar').getBoundingClientRect();
        const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
        scrollBy({ top: section.getBoundingClientRect().top - header.bottom - 12, behavior });
      }
    },
    failed() {
      inspect = false;
      if (key) message('Details unavailable');
    },
  };
}
