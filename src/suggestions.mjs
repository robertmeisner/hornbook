// Suggestions from workflow steps: a step may leave a small JSON file in its artifacts; after a final run hb records
// each item in the run's suggestions.json, files it as an improvement idea unless the release keeps it (the default),
// and notes a `task` item on the run's task. The text is untrusted data: it reaches the task script only as body-file
// content and argv values, never through a shell. Never throws to its caller and never changes a run's verdict.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkPublic, projectNames } from './public-text.mjs';
import { DEFAULT_IMPROVEMENT, normalizeCause, safeCause } from './retrospect.mjs';
import { exists, readJson, storeDir, writeFile, writeJsonAtomic } from './util.mjs';

export const SUGGESTION_KINDS = ['harness', 'process', 'project', 'task'];
const MAX_ITEMS = 3;
const MAX_CHARS = 600;
const done = (s) => typeof s === 'string' && (s === 'filed' || s === 'alreadyOpen' || s === 'kept' || s === 'skipped');
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// One line, and no comment opener that could start a ledger marker.
export const normalize = (s) => String(s).replace(/\s+/g, ' ').trim().replaceAll('<!--', '< !--');

// [{ kind, change, evidence }] from a step's file, plus the count of items dropped as invalid or beyond the first 3.
export function parseSuggestions(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { items: [], ignored: 0 }; }
  if (!Array.isArray(data)) return { items: [], ignored: 0 };
  const items = [];
  let ignored = Math.max(0, data.length - MAX_ITEMS);
  for (const raw of data.slice(0, MAX_ITEMS)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { ignored += 1; continue; }
    const kind = raw.kind;
    const change = typeof raw.change === 'string' ? normalize(raw.change) : '';
    const evidence = typeof raw.evidence === 'string' ? normalize(raw.evidence) : null;
    if (!SUGGESTION_KINDS.includes(kind) || !change || evidence === null) { ignored += 1; continue; }
    const item = { kind, change, evidence };
    if (JSON.stringify(item).length > MAX_CHARS) { ignored += 1; continue; }
    items.push(item);
  }
  return { items, ignored };
}

// The valid items of every node-id file under <artifacts>/suggestions, deduped on kind+change with the first step kept.
// A missing directory or record is empty; an unreadable file throws so fileSuggestions can report the failure.
export function collectSuggestions(record) {
  const empty = { items: [], found: 0, steps: 0, ignored: 0 };
  if (!record?.artifacts) return empty;
  const dir = path.join(record.artifacts, 'suggestions');
  if (!exists(dir)) return empty;
  const items = [];
  const seen = new Set();
  let found = 0, steps = 0, ignored = 0;
  for (const id of Object.keys(record.nodes ?? {})) {
    if (!/^[\w-]+$/.test(id)) continue;
    const file = path.join(dir, `${id}.json`);
    if (!exists(file)) continue;
    // Raw text: malformed JSON is an ignored file, not a collection failure.
    const parsed = parseSuggestions(fs.readFileSync(file, 'utf8'));
    found += parsed.items.length;
    if (parsed.items.length) steps += 1;
    ignored += parsed.ignored;
    for (const item of parsed.items) {
      const key = `${item.kind}\n${item.change}`;
      if (seen.has(key)) { ignored += 1; continue; }
      seen.add(key);
      items.push({ ...item, step: id });
    }
  }
  return { items, found, steps, ignored };
}

export const suggestionCause = (item) => `suggestion:${normalizeCause(`${item.kind} ${item.change}`)}`;

export function suggestionTitle(item) {
  if (item.change.length <= 72) return `Suggestion: ${item.change}`;
  const hash = crypto.createHash('sha256').update(suggestionCause(item)).digest('hex').slice(0, 8);
  return `Suggestion: ${item.change.slice(0, 72)}… (${hash})`;
}

// No Cause: line: hb task improvement appends its own.
export const suggestionBody = (item, run) => [
  `Kind: ${item.kind}`, `Change: ${item.change}`, `Evidence: ${item.evidence}`, `Run: ${run}`, `Step: ${item.step}`,
].join('\n');

// One argv element that starts with a letter, so a task script can never read the text as an option.
export const lessonText = (item, run) => `Suggestion (${item.kind}) from step ${item.step} at run ${run}: ${item.change}. Evidence: ${item.evidence}.`;

// The local queue of suggestions about the harness: one JSON line per item, read by the harness coordinator.
export const queueFile = (env = process.env) => path.join(storeDir(env), 'suggestions-queue.jsonl');

export function readQueue(env = process.env) {
  const file = queueFile(env);
  if (!exists(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } });
}

// Appends the item once per run, kind and change; a line already there is left as it is.
function enqueue(project, record, item) {
  if (readQueue().some((q) => q.run === record.run && q.kind === item.kind && q.change === item.change)) return;
  const file = queueFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { public: ok, blocked } = checkPublic(item, projectNames(project));
  fs.appendFileSync(file, `${JSON.stringify({ kind: item.kind, change: item.change, evidence: item.evidence, run: record.run, step: item.step,
    project, public: ok, ...(ok ? {} : { blocked }) })}\n`);
}

// The run's task, by the same rule recordRun uses, but only when it has the id shape a backlog task can have.
export function taskIdOf(record) {
  const message = record?.provenance?.task ?? '';
  const id = message.match(/^Backlog task (\S+)/)?.[1] ?? message.trim().split(/\s+/)[0];
  return /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id) ? id : null;
}

const summaryLine = (count, steps, filed, alreadyOpen, notes, failed, queued) => (count
  ? `${count} suggestion(s) from ${steps} step(s): ${filed} filed, ${alreadyOpen} already open, ${notes} noted, ${failed} failed${queued ? `, ${queued} queued` : ''}`
  : 'no suggestions');

// The documented result, and only that: items stay out of the run's JSON summary.
const result = (collected, count, filed = 0, alreadyOpen = [], notes = [], failed = 0, queued = 0) => ({
  line: summaryLine(count, collected.steps, filed, alreadyOpen.length, notes.length, failed, queued),
  found: collected.found, steps: collected.steps, ignored: collected.ignored, filed, alreadyOpen, notes, failed,
  ...(queued ? { queued } : {}),
});

// Files each item once, writes <artifacts>/suggestions.json, and retries only what is still incomplete.
// runTask is the task-script runner the caller supplies (src/verdict-recording.mjs passes its bounded one); there is no default.
export function fileSuggestions(project, record, { runTask }) {
  try {
    const collected = collectSuggestions(record);
    if (!record.artifacts) return result(collected, 0);
    const stateFile = path.join(record.artifacts, 'suggestions.json');
    let state = {};
    try {
      const saved = readJson(stateFile, null);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) state = saved;
    } catch { /* an unreadable or corrupt state starts over; filing and noting are idempotent enough to retry */ }
    if (!collected.items.length && !exists(stateFile)) return result(collected, 0);
    for (const item of collected.items) {
      const key = `${item.kind}|${item.change}`;
      if (!(key in state)) state[key] = { step: item.step, status: null, task: null, note: null };
    }
    const taskId = taskIdOf(record);
    // `harness` items go to the local queue under split and upstream, and to both places under both; any other kind only to the backlog.
    const target = record.settings?.improvement?.file_to ?? DEFAULT_IMPROVEMENT.file_to;
    const filing = record.settings?.improvement?.suggestions !== 'keep';
    const toQueue = (kind) => filing && kind === 'harness' && target !== 'project';
    const toBacklog = (kind) => !(kind === 'harness' && (target === 'split' || target === 'upstream'));
    const rows = Object.entries(state).filter(([key]) => key !== 'completed' && key.includes('|')).map(([key, entry]) => {
      const bar = key.indexOf('|');
      const item = collected.items.find((i) => `${i.kind}|${i.change}` === key)
        // A file that has gone still retries from the state; only its evidence is then empty.
        ?? { kind: key.slice(0, bar), change: key.slice(bar + 1), evidence: '', step: entry.step };
      return { kind: item.kind, entry, item };
    });
    rows.forEach(({ kind, entry, item }, i) => {
      const cause = suggestionCause(item);
      if (!done(entry.status)) {
        // improvement.suggestions "keep": the item stays in the run's artifacts and nothing is filed.
        if (!filing) entry.status = 'kept';
        else if (!toBacklog(kind)) entry.status = 'skipped';
        else try {
          const bodyFile = path.join(record.artifacts, 'suggestion-bodies', `${i + 1}-${safeCause(cause)}.md`);
          writeFile(bodyFile, suggestionBody(item, record.run));
          const out = runTask(['improvement', '--title', suggestionTitle(item), '--body', bodyFile, '--cause', cause,
            '--run', record.run, ...(taskId ? ['--source-task', taskId] : []), '--as', 'hb:retrospective', '--json']);
          if (out?.filed) { entry.status = 'filed'; entry.task = out.task ?? null; }
          else if (out?.reason === 'duplicate') { entry.status = 'alreadyOpen'; entry.task = out.task ?? null; }
          else entry.status = 'failed';
        } catch { entry.status = 'failed'; }
        writeJsonAtomic(stateFile, state);
      }
      if (toQueue(kind) && entry.queued !== 'queued') {
        try { enqueue(project, record, item); entry.queued = 'queued'; } catch { entry.queued = 'failed'; }
        writeJsonAtomic(stateFile, state);
      }
      if (kind === 'task' && taskId && done(entry.status) && entry.note !== 'done') {
        try { runTask(['lesson', lessonText(item, record.run), '--task', taskId, '--as', 'hb:retrospective']); entry.note = 'done'; }
        catch { entry.note = 'failed'; }
        writeJsonAtomic(stateFile, state);
      }
    });
    // A task item can be noted only on a run that has a task; without one, filing it is all it can do.
    const complete = ({ kind, entry }) => done(entry.status) && (!toQueue(kind) || entry.queued === 'queued') && (kind !== 'task' || !taskId || entry.note === 'done');
    if (record.status === 'completed' && rows.length && rows.every(complete)) state.completed = true;
    else delete state.completed;
    writeJsonAtomic(stateFile, state);
    const filed = rows.filter(({ entry }) => entry.status === 'filed').length;
    const alreadyOpen = rows.filter(({ entry }) => entry.status === 'alreadyOpen' && entry.task).map(({ entry }) => entry.task);
    const notes = taskId && rows.some(({ kind, entry }) => kind === 'task' && entry.note === 'done') ? [taskId] : [];
    const failed = rows.filter((row) => !complete(row)).length;
    const queued = rows.filter(({ entry }) => entry.queued === 'queued').length;
    return result(collected, rows.length, filed, alreadyOpen, notes, failed, queued);
  } catch (e) {
    return { error: oneLine(e.message) };
  }
}
