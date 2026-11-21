// The hb ui page for a session start: one read of this project's console record (the DH-1012 format) and, when the
// recorded process is alive, one health read. Read only: nothing here starts, stops or signals a process, and no gate or
// run waits on the answer.
import path from 'node:path';
import { gone, readUiHealth } from './archon.mjs';
import { statePath } from './names.mjs';
import { readJson } from './util.mjs';

// The exact command that starts the page for this project; the person runs it, the session only proposes it.
export const uiStartCommand = (project) => `hb ui --project ${path.resolve(project)}`;

// One line for hb brief and hb report: the live page and its pid, or the command that starts it.
export function uiStateText(state) {
  if (!state) return 'ui: unknown';
  if (state.state === 'live') return `ui: running at ${state.url} (pid ${state.pid})`;
  return `ui: not running; ${state.proposal}`;
}

// live: the recorded process is alive and answers health; dead: a record is present but its process is gone or does not
// answer; none: no usable record. At most one health read, and only for a live process.
export async function uiState(project, { fetchImpl } = {}) {
  const command = uiStartCommand(project);
  const proposal = `to start the page, run: ${command}`;
  let record = null;
  try { record = readJson(statePath(project, 'ui.json'), null); } catch { /* an unreadable record is no record */ }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return { state: 'none', command, proposal };
  const pid = Number.isInteger(record.pid) && record.pid > 0 ? record.pid : null;
  const port = Number.isInteger(record.port) && record.port > 0 ? record.port : null;
  const shown = { ...(port && { url: `http://127.0.0.1:${port}/` }), ...(pid && { pid }) };
  if (!pid || !port || gone(pid)) return { state: 'dead', ...shown, command, proposal };
  const answer = await readUiHealth(port, fetchImpl ? { fetchImpl } : {});
  return answer ? { state: 'live', ...shown } : { state: 'dead', ...shown, command, proposal };
}
