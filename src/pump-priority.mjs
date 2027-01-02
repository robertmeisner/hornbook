// DH-2355: a pump keeps the processor priority (niceness) of the session that starts it, and its landing checks run at
// it too. The pump records its niceness in its status file; hb brief and hb doctor name it when it is lowered, in the
// words below. hb never changes a process's priority.
import os from 'node:os';

const GUIDE = 'hb guide pump-detach#a-pump-keeps-the-priority-of-the-session-that-starts-it';
const RESTART = `stop it and start it again from a session at normal priority (see ${GUIDE})`;

// This process's niceness, or null on Windows (priority classes are not niceness) or when it cannot be read.
export function currentNiceness() {
  if (process.platform === 'win32') return null;
  try { return os.getPriority(); } catch { return null; }
}

const lowered = (niceness) => typeof niceness === 'number' && niceness > 0;

// The brief's pump-line clause for a lowered pump, or '' for a niceness of 0 or below, null or none.
export function loweredClause(niceness, suggestRestart = true) {
  if (!lowered(niceness)) return '';
  const status = `; runs lowered at niceness ${niceness}, so its landing checks run slowly`;
  return suggestRestart ? `${status}: ${RESTART}` : status;
}

// The doctor's warning for a pump that has not ended, is alive and runs lowered, or null.
export function pumpPriorityWarning(status, { alive }) {
  if (!status || typeof status !== 'object' || ['ended', 'handoff'].includes(status.phase) || !alive || !lowered(status.niceness)) return null;
  return `pump: process ${status.pid} runs lowered at niceness ${status.niceness}, so its landing checks lose the processor to other work; ${RESTART}`;
}
