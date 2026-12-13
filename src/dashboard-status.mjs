// One line for hb brief and hb report: the live page and its pid, or the command that starts it.
export function uiStateText(state) {
  if (!state) return 'ui: unknown';
  if (state.state === 'live') return `ui: running at ${state.url} (pid ${state.pid})`;
  return `ui: not running; ${state.proposal}`;
}
