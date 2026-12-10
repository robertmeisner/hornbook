// The hb ui page for a session start: one read of this project's page start record and, when the recorded process is
// alive, one read of the page address it records. Read only: nothing here starts, stops or signals a process, and no
// gate or run waits on the answer.
import path from 'node:path';
import { gone } from './archon.mjs';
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

// The record a running `hb ui` keeps in each named project's state folder; the console's own record is ui.json.
export const pageRecordPath = (project) => statePath(project, 'ui-page.json');

// live: the recorded page process is alive and the recorded port gives any HTTP answer; dead: a record is present but its process is
// gone or does not answer; none: no usable record. At most one page read, and only for a live process.
export async function uiState(project, { fetchImpl = globalThis.fetch, timeout = 800 } = {}) {
  const command = uiStartCommand(project);
  const proposal = `to start the page, run: ${command}`;
  let record = null;
  try { record = readJson(pageRecordPath(project), null); } catch { /* an unreadable record is no record */ }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return { state: 'none', command, proposal };
  const pid = Number.isInteger(record.pid) && record.pid > 0 ? record.pid : null;
  const port = Number.isInteger(record.port) && record.port > 0 ? record.port : null;
  const shown = { ...(port && { url: `http://127.0.0.1:${port}/` }), ...(pid && { pid }) };
  if (!pid || !port || gone(pid)) return { state: 'dead', ...shown, command, proposal };
  let answers = false;
  try {
    // The redirect is not followed: a page that is slow to render is still a running page (DH-1762).
    const res = await fetchImpl(`http://127.0.0.1:${port}/`, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    answers = Boolean(res);
  } catch { /* no answer is a dead record */ }
  return answers ? { state: 'live', ...shown } : { state: 'dead', ...shown, command, proposal };
}
