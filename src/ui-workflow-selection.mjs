// Embedded in the live script. Only requests carry the choice, so links and the address bar stay unchanged.
export function workflowSelection(update) {
  let key = null, inspect = false;
  const panel = document.querySelector('[data-live="run-panel"]');
  const graph = document.querySelector('[data-live="run-graph"]');
  const runs = document.querySelector('[data-live="runs"]');
  if (!panel || !graph || !runs) return;
  const selected = () => runs.querySelector('tr.selected');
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
  runs.addEventListener('click', event => {
    const row = event.target.closest('tr[data-run]');
    if (!row || event.target.closest('a') || event.defaultPrevented) return;
    key = row.dataset.key;
    inspect = !!event.target.closest('.run-pick');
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
  });
  return {
    address() {
      const query = new URLSearchParams(location.search);
      if (key) query.set('inspect', key);
      else query.delete('inspect');
      return location.pathname + (query.size ? '?' + query : '');
    },
    refreshed() {
      const reveal = inspect;
      inspect = false;
      if (selected()?.dataset.key !== key) key = null;
      const section = reveal && key && graph.querySelector('.graph-section');
      if (section) {
        window.removeEventListener('scroll', holdPosition);
        document.body.style.minHeight = '';
        const header = document.querySelector('.topbar').getBoundingClientRect();
        scrollBy({ top: section.getBoundingClientRect().top - header.bottom - 12, behavior: 'instant' });
      }
    },
    failed() {
      inspect = false;
      if (key) message('Details unavailable');
    },
  };
}
