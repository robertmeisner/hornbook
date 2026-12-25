// The Copy buttons of Live and Setup (DH-2954): a button with data-copy copies the text of the element before it. Where the
// browser refuses, that text is shown so that a person can select it.
document.addEventListener('click', async ({ target }) => {
  if (!target.matches?.('[data-copy]')) return;
  const from = target.previousElementSibling, name = target.dataset.copy || 'Copy';
  try { await navigator.clipboard.writeText(from.textContent); target.textContent = 'Copied'; } catch { from.hidden = false; if ('open' in from) from.open = true; target.textContent = 'Select and copy'; }
  setTimeout(() => { target.textContent = name; }, 1500);
});
