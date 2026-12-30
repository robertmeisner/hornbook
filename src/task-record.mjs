// What a build records for a criterion. A workflow step cannot write the backlog, so it writes <artifacts>/task-record.md
// and, after a final run, hb notes its text on the run's task as one Implementation Notes line, once per distinct text.
// The text is the builder's own statement, untrusted data: it reaches the task script only as one argv value, never through
// a shell. Never throws to its caller and never changes a run's verdict.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalize, taskIdOf } from './suggestions.mjs';
import { exists, readJson, writeJsonAtomic } from './util.mjs';

export const RECORD_FILE = 'task-record.md';
export const MAX_RECORD_CHARS = 6000;

// task-record.json holds `{ <sha256 of a noted text>: 'done' }`; a failed note leaves no entry, so the next check retries it.
const notedTexts = (file) => {
  try { const saved = readJson(file, {}); return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}; } catch { return {}; }
};

// null when there is nothing to note (no task, no file, a blank file); otherwise { task, status: 'noted' } or
// { task, status: 'failed', error }. runTask is the task-script runner the caller supplies (src/verdict-recording.mjs passes its bounded one).
export function noteTaskRecord(record, { runTask }) {
  const task = taskIdOf(record);
  if (!task || !record.artifacts) return null;
  const file = path.join(record.artifacts, RECORD_FILE);
  try {
    if (!exists(file)) return null;
    const text = normalize(fs.readFileSync(file, 'utf8'));
    if (!text) return null;
    const stateFile = path.join(record.artifacts, 'task-record.json');
    const state = notedTexts(stateFile);
    const sha = crypto.createHash('sha256').update(text).digest('hex');
    if (state[sha] !== 'done') {
      // The marker names the file relative to the run: hb task lesson scrubs absolute paths to <path>.
      const noted = text.length > MAX_RECORD_CHARS
        ? `${text.slice(0, MAX_RECORD_CHARS)} [cut at ${MAX_RECORD_CHARS} of ${text.length} characters; the whole text is ${RECORD_FILE} in the artifacts of run ${record.run}]`
        : text;
      // One argv element that starts with a letter, so a task script can never read the text as an option.
      runTask(['lesson', `Build record from run ${record.run}: ${noted}`, '--task', task, '--as', 'hb:retrospective']);
      state[sha] = 'done';
      writeJsonAtomic(stateFile, state);
    }
    return { task, status: 'noted' };
  } catch (e) {
    return { task, status: 'failed', error: normalize(e.message) };
  }
}
