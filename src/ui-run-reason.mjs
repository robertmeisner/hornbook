// DH-2878: what hb ui says of how a run ended, in one place for every page that says it: the task the run was for, whether
// someone cancelled it, the step it stopped at, its newest review, and why it stopped in one plain sentence. The list of
// failed runs and a run's page show the same sentence and fold the whole message below it. Everything is read from the run journal's
// rows, the run record and the run's own artifacts folder; an older release may lack any field, so each one is optional.
import fs from 'node:fs';
import path from 'node:path';
import { stepCause } from '../components/backlog/lib/continuation.mjs';
import { FOLDER_FLAGS, folderPattern, knownFolders, spaced } from '../components/backlog/lib/known-folders.mjs';
import { stopCause } from './runs.mjs';
import { taskIdInRun } from './task-launch.mjs';

const object = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const told = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
const texts = (x) => (Array.isArray(x) ? x.map(told).filter(Boolean) : []);

// ---- the run's task ----

export const recordedTask = (record) => record?.provenance?.criteriaSnapshot?.id ?? taskIdInRun(record?.provenance?.task);
// hb starts a stopped build again with the task in its delivery launch only; a merge run started by hand names it in its row.
export const taskOfRun = (launch, row = null, record = null) => launch?.task ?? launch?.deliveryLaunch?.task ?? row?.mergeTask ?? recordedTask(record) ?? null;
// Whether `typed`, a task id in any case or its bare number, names `task`.
export function namesTask(typed, task) {
  if (typeof task !== 'string') return false;
  const id = task.toLowerCase(), want = typed.toLowerCase();
  return id === want || (/^\d+$/.test(want) && id.endsWith(`-${want}`));
}

// ---- cancelled runs ----

export const UNSUCCESSFUL = new Set(['failed', 'blocked', 'interrupted', 'cancelled']);
// src/detach.mjs writes this where the caller gave no name.
const NO_NAME = 'name not supplied';

// `{ by }` for a run someone cancelled (`by` null when no name was recorded), else null. A run hb stopped itself or whose
// merge it refused is never cancelled; one without a name is when hb noted the cancel, or when its record ended before
// anything failed. DH-2932: Archon marks the steps of a run failed when the provider's limit holds it, so a run cancelled
// while it waited for that limit was stopped by a person too.
const AT_LIMIT = "the provider's usage or credit limit";
const stoppedAtLimit = (record) => record?.status === 'cancelled' && !texts(record.failedChecks).length
  && Boolean(told(object(record.nodeErrors)[stoppedStep(record)])?.includes(AT_LIMIT));
export function cancellation(row, record) {
  if (!UNSUCCESSFUL.has(row?.verdict) || row.refusal || told(row.stopped) || told(record?.stopped)) return null;
  const by = told(row.cancelledBy);
  if (by) return { by: by === NO_NAME ? null : by };
  if (row.verdict === 'cancelled' || stoppedAtLimit(record)) return { by: null };
  return row.verdict !== 'interrupted' && record && stopCause(record, row.verdict) === 'interrupted' ? { by: null } : null;
}

// The step an unsuccessful run stopped at: the first that failed, else the one at work when it was stopped.
export function stoppedStep(record) {
  const nodes = Object.entries(object(record?.nodes));
  return ['failed', 'stopped', 'running'].map((state) => nodes.find((n) => n[1] === state)?.[0]).find(Boolean) ?? null;
}

// ---- the run's own files ----

function readObject(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size <= 1 << 20 ? object(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
  } catch { return null; }
}

// The newest review of a run as { round, verdict, findings }, from its artifacts folder; null when none can be read.
export function newestReview(dir) {
  if (!dir) return null;
  let names;
  try {
    const folder = path.join(dir, 'reviews');
    names = fs.lstatSync(folder).isDirectory() ? fs.readdirSync(folder).filter((name) => /^\d+\.json$/.test(name)) : [];
  } catch { return null; }
  const last = names.sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).at(-1);
  const found = last && readObject(path.join(dir, 'reviews', last));
  return found ? { round: parseInt(last, 10), verdict: told(found.verdict), head: told(found.head),
    findings: (Array.isArray(found.findings) ? found.findings : []).filter((f) => told(f?.text)) } : null;
}

// ---- one plain sentence ----

const LONGEST = 200;
const plain = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replaceAll('`', '').replace(/\s+/g, ' ').trim();
const ABBREVIATION = /\b(?:e\.g|i\.e|vs|cf|approx)\.$/i;
// A whole path outside the project says less than its file name; the fold keeps it.
// After its label a log or a picture path may hold spaces: it ends at its own ending; elsewhere a space ends a
// path, but for the folders hb knows (wording, below). Its folder never runs on into the next path (DH-3155): not over the
// start of one, nor over a file's ending with a comma, a colon, a quote or a whole word behind it.
const NEXT_PATH = String.raw`[\s("'=:,>](?:[A-Za-z]:|~|\.{1,2})?[\\/]|\.[A-Za-z]\w*(?:[,:'"]\s|\s[^\s\\/]+\s)`;
const LOG_PATH = new RegExp(String.raw`\b(picture |output |log: )(?:[A-Za-z]:|~|\.{1,2})?[\\/](?:(?!${NEXT_PATH})[^;\r\n])*?[\\/]([^\\/;\r\n]+?\.(?:log|quiet\.txt))(?!\.?[\w\\/])`, 'g');
const shortened = (s) => s.replace(/(^|[\s("'=])(?:[A-Za-z]:|~|\.{1,2})?[\\/](?:[\w.@~-]+[\\/])+([\w.@~-]+)/g, '$1$2');
// A long text ends after a whole word.
function cutWords(s, most = LONGEST) {
  if (s.length <= most) return s;
  const whole = s.slice(0, most + 1).replace(/\s+\S*$/, '');
  return `${(whole.length > most ? s.split(' ')[0] : whole).replace(/[\s,;:.]+$/, '')}…`;
}
const ended = (s) => (/[.!?…]$/.test(s) ? s : `${s.replace(/[\s,;:]+$/, '')}.`);
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// How the texts of one run are shortened. `project`, the folder of the run's project, counts as a folder hb knows, and in those a
// space does not end a path (DH-3141); one process serves several projects, so nothing of it is kept here.
function wording(project) {
  const folder = folderPattern(knownFolders(project).filter(spaced)), whole = new RegExp(folder, FOLDER_FLAGS);
  // Behind the folder a path is read as `shortened` reads it, so text joined to it stays.
  const inFolder = new RegExp(`(^|[\\s("'=])(?:file://)?${folder}[\\\\/]+(?:[\\w.@~-]+[\\\\/]+)*([\\w.@~-]+)`, FOLDER_FLAGS);
  const shortPaths = (s) => shortened(s.replace(LOG_PATH, '$1$2').replace(inFolder, '$1$2'));
  function firstSentence(text) {
    const line = plain(text);
    // A full stop in such a folder's name ends no sentence.
    for (const m of line.replace(whole, (name) => name.replace(/[.!?]/g, '_')).matchAll(/[.!?](?=\s|$)/g)) {
      const said = line.slice(0, m.index + 1);
      if (!ABBREVIATION.test(said)) return said;
    }
    return line;
  }
  return {
    shortPaths,
    firstLine: (text) => firstSentence(text.split(/\r?\n/).find((line) => line.trim()) ?? ''),
    firstParagraph: (text) => firstSentence(text.trim().split(/\r?\n\s*\r?\n/)[0]),
    say: (lead, message) => ended(cutWords(shortPaths(message ? (lead ? `${lead}: ${message}` : capital(message)) : lead))),
  };
}

// The flattened log can start inside a passed test's name or its duration.
function passedOnly(text) {
  const lines = text.trim().replace(/^[^✔\r\n]*?\dms\)\s*(?=✔)/, '').split(/\r?\n/);
  return lines.every((line) => /^\s*✔/.test(line)) && !/[✖✗]|\bFAIL\b/.test(text);
}
// hb keeps the first 1,000 characters of a step's error (nodeErrorsOf in src/run-verify.mjs), 300 before DH-2897, and a
// script's error is the end of its output, so a full one can start and end inside a word: that part of a word is left out.
export const wasCut = (error) => error?.length === 300 || error?.length === 1000;
function stepError(error) {
  const raw = told(error);
  if (!raw) return null;
  const bare = stepCause(raw).replace(/^(?:Loop (?:'[^']*' )?iteration \d+ failed: )+/, '').trim();
  if (!bare || bare === 'no diagnostic output') return null;
  const passed = passedOnly(bare);
  let text = bare.replace(/^\[std(?:err|out)\]\s*/, '');
  if (wasCut(error)) {
    text = `${text.replace(/\s*\S*$/, '')}…`;
    if (/ running '[^']*': /.test(raw)) text = `… ${text.replace(/^\S*\s+/, '')}`;
  }
  const gate = text.lastIndexOf('GATE FAILED: ');
  return { text: gate < 0 ? text : text.slice(gate + 'GATE FAILED: '.length), raw: bare, passed };
}

const GATE_SUMMARY = /^gate \S+ is \S+$/;
export const NO_REASON = 'No reason was recorded.';
const GONE = /^worktree .+ is gone/;
const NOTE = /^(?:For each item of run |limit outcome: )/;
const FAST_LANE = /^review not started: fast lane check failed/;

// A test's file from the project's own test or source folder on, else its name alone.
const testFile = (file) => { const f = file.replaceAll('\\', '/'); return /(?:^|\/)((?:tests?|spec|src|__tests__)\/.+)$/.exec(f)?.[1] ?? f.split('/').at(-1); };

// The line and column end a file's name, so it can hold a space (DH-3141), but only where a stack line or a `test at` line
// surely begins: elsewhere " at " can be a word of a message. A name begins with a folder without a space and never runs on over
// a colon, the next " at ", vitest's ❯ or the end of one file into the next. Its greatest length keeps a long text quick to read.
const spacedFile = (start, not = '') => String.raw`(?:file:\/\/\/?)?(?:[A-Za-z]:)?${start}[\\/](?:(?!\sat\s|\.[A-Za-z]\w*[,;'"]?\s)[^\r\n:❯${not}]){1,500}?`;
const TEST_FILE = String.raw`\.(?:test|spec)\.[cm]?[jt]sx?`;
// Node's own `test at` line, also after the line before it on one line of text, holds nothing but the name: any relative path is whole.
const TEST_LINE = String.raw`(?:(?:^|[\r\n…])[ \t]*|(?:ms\)|failing tests:) )test at ((?:file:\/\/\/?)?(?:[A-Za-z]:)?[^\r\n:❯✔✖]{1,500}?)`;
const FAILING_TEST = new RegExp(String.raw`(?:${TEST_LINE}|(?:^|\s)at (\S+?)|(?:(?:^|[\r\n…])[ \t]*|\btest )at (${spacedFile(String.raw`[^\s:\\/]{0,100}`)})):\d+:\d+\s+✖ (.+?)(?: \([\d.]+m?s\)|\r?\n|$)`);
// The last form begins only where a word does, or a very long word would be read again from each of its characters (DH-3155).
const STACK_FILE = new RegExp(String.raw`\((${spacedFile('', '()')}${TEST_FILE}):\d+:\d+\)|(?<=(?:^|[\r\n…])[ \t]*|:\d+\)?\s)at (?:async )?(${spacedFile('', '()')}${TEST_FILE}):\d+:\d+|(?<![^\s()])([^\s()]+${TEST_FILE}):\d+:\d+`);
// The check, the first failing test with its file and the first line of its error, or else the cause, that a check's own
// output names; null when it names none of them. The kept end of an output can begin after the line that names the test.
function checkFailure(text, { firstLine, shortPaths }) {
  const listed = /^check (.+?) failed \(log: .+?\): (.*)$/s.exec(text);
  if (listed) return { name: listed[1], test: /^failing test: (.+)/.exec(listed[2])?.[1], cause: firstLine(listed[2].replace(/;\s*output unavailable$/, '')) };
  // A cut step error can lack the first word of `test at <file>`.
  const at = FAILING_TEST.exec(text);
  // Of several failed checks, a test belongs to the one named last before it.
  const from = text.slice(at?.index ?? 0);
  const thrown = /(?:^|\s)(\w*Error(?: \[\w+\])?: [^\r\n]+)/.exec(from), stack = STACK_FILE.exec(from);
  const names = [...text.slice(0, at?.index ?? thrown?.index).matchAll(/(?:^|\s)FAIL ([\w.:-]+)/g)].map((m) => m[1]);
  const file = at?.slice(1, 4).find(Boolean) ?? stack?.slice(1).find(Boolean);
  // On one line the error runs on into its stack.
  const error = thrown && plain(shortPaths(thrown[1].split(/\s+at (?:async |new )?(?:\S+ (?:\[as \S+\] )?\(|file:|node:|[\\/]|[A-Za-z]:\\)/)[0]));
  const name = at || thrown ? names.at(-1) : names[0];
  return name || at || error || file ? { name, test: at?.[4], file: file && testFile(file), error } : null;
}
function checkSentence({ name, test, file, error, cause }, say) {
  const lead = name ? `The check ${name} failed` : 'A check failed';
  if (!test) return say(file ? `${lead} in ${file}` : lead, error || cause);
  const first = `${lead}; first failing test: `, where = file ? ` (${file})` : '';
  // A long name leaves room for the file and the first words of the error.
  const named = cutWords(plain(test), Math.max(40, LONGEST - first.length - where.length - (error ? Math.min(error.length + 2, 60) : 0)));
  return ended(cutWords(`${first}${named}${where}${error ? `: ${error}` : ''}`));
}

function reviewSentence(review, failed, { firstParagraph, say }) {
  // A later review that failed itself is why the run stopped, not the findings of the one before.
  const later = failed.some((step) => Number(/^review-r(\d+)$/.exec(step)?.[1]) > review?.round);
  if (!review || later || review.verdict === 'approve' || !review.findings.length) return null;
  const blockers = review.findings.filter((f) => f.severity === 'blocker');
  const first = blockers[0] ?? review.findings[0], id = told(first.id);
  const what = !blockers.length ? 'asked for changes' : blockers.length === 1 ? 'found a blocker' : `found ${blockers.length} blockers`;
  const text = firstParagraph(first.text).replace(id ? `${id}: ` : /^$/, '');
  return say(`The review of round ${review.round} ${what}${id ? `, ${blockers.length > 1 ? 'first ' : ''}${id}` : ''}`, text);
}

// Why an unsuccessful run stopped: `sentence`, one plain sentence; `messages`, every message the run recorded of it, and
// `full`, the same as one text with the findings of a review that stopped it.
// `row`: its verdict row in the run journal; `record`: its run record, or null; `dir`: its artifacts folder, or null;
// `node`: the failed or stopped step a live step graph shows, for a run whose record names none; `project`: the folder of the
// run's project.
export function runReason({ row, record, dir = null, node = null, project }) {
  if (row?.refusal) return { sentence: row.refusal.reason, messages: [], full: row.refusal.reason };
  const words = wording(project), { firstLine, say } = words;
  const has = object(record), diagnostic = dir && readObject(path.join(dir, 'implement-diagnostic.json'));
  const problems = texts(has.problems), own = problems.filter((p) => !GATE_SUMMARY.test(p) && !GONE.test(p) && !NOTE.test(p));
  const step = stoppedStep(has) ?? node?.id ?? null, state = has.nodes?.[step] ?? node?.state;
  const failed = Object.keys(object(has.nodes)).filter((n) => has.nodes[n] === 'failed');
  const error = stepError(has.nodeErrors?.[step] ?? (node?.state === 'failed' && node.id === step && node.reason !== 'failed, with no error reported' ? node.reason : null));
  const checks = texts(has.failedChecks).filter((c) => !/evidence unavailable/.test(c));
  const items = [...new Set([...texts(diagnostic?.coordinatorItems), ...texts(dir && readObject(path.join(dir, 'implement-stop.json'))?.coordinatorItems)])];
  const cause = told(row?.cause) ?? told(has.cause), signal = told(row?.signal) ?? told(has.signal), by = told(row?.by);
  const stopped = told(has.stopped) ?? told(row?.stopped);
  const review = newestReview(dir);
  const cancel = cancellation(row, record);
  const outside = cause || signal ? `stopped from outside${signal ? ` (${signal})` : ''}${cause ? `: ${cause}` : ''}${by ? `, recorded by ${by}` : ''}` : null;

  // The step's own cause, by what hb wrote first: a problem that leads the list, the step's error, then the later ones.
  const lead = problems.length && own[0] === problems[0] ? own[0] : null;
  const message = lead ?? (error && !error.passed ? error.text : null) ?? own[0] ?? items[0] ?? (diagnostic?.ok === true ? null : told(diagnostic?.message)?.split(/;\s+/)[0]) ?? null;
  const failure = (words = 'failed') => {
    const unfinished = /^implement did not finish(?:: | )/;
    if (message && unfinished.test(message)) return say('The step implement did not finish', firstLine(message.replace(unfinished, '')));
    const said = message && !GONE.test(message) ? firstLine(message) : null;
    if (!step || state === 'running') return said ? say('', said) : NO_REASON;
    return said ? say(`The step ${step} ${words}`, said) : `The step ${step} ${words}, and no reason was recorded.`;
  };
  const asks = () => {
    const item = items[0] ?? own.map((p) => /(?:^|[;:]\s+)coordinator:\s*([^;]+)/i.exec(p)?.[1]).find(Boolean) ?? own.find((p) => p.startsWith('review not started: '))?.slice('review not started: '.length);
    return item ? say('The run waits for an answer', firstLine(item.replace(/^\s*coordinator:\s*/i, ''))) : null;
  };
  const failedCheck = () => {
    const listed = checks.map((c) => checkFailure(c, words) ?? { cause: firstLine(c) });
    const start = !listed.length && (told(diagnostic?.cannotStart) ?? own.map((p) => /^checks cannot start at .*?\): (.*)$/s.exec(p)?.[1]).find(Boolean));
    if (start) return say('The checks could not start', firstLine(start));
    const others = [diagnostic?.ok === true ? null : told(diagnostic?.message), error?.text, ...own, message].map((t) => t && checkFailure(t, words))
      // An error alone is a check's only where the record lists a failed check.
      .filter((c) => c && (c.name || c.test || listed.length));
    const all = [...listed, ...others];
    const found = all.find((c) => c.test) ?? all.find((c) => c.file || c.error) ?? all[0];
    // A message cut before the check's name still speaks of the only check that failed.
    const named = found && checkSentence({ ...found, name: found.name ?? (listed.length === 1 ? listed[0].name : undefined) }, say);
    return named || (own.some((p) => FAST_LANE.test(p)) ? 'A check of the fast lane failed, so the review did not start.' : null);
  };

  const kinds = {
    findings: () => reviewSentence(review, failed, words),
    checks: failedCheck,
    limit: () => stopped && say('hb stopped the run at a limit', firstLine(stopped.split(/;\s/)[0])),
    question: asks,
    provider: () => {
      const [id, said] = Object.entries(object(has.nodeErrors)).map(([n, e]) => [n, stepError(e)?.text ?? '']).find(([, e]) => /\bprovider\b/.test(e)) ?? [step];
      return say(id ? `The AI provider stopped the step ${id}` : 'The AI provider stopped the run', said && firstLine(said.replace(/^.*?failed: (?=provider reported |the provider's )/, '')));
    },
    // hb removes a worktree it no longer needs, so that line names no cause while a step's own failure does.
    harness: () => {
      if (!own.length && failed.length) return null;
      const said = own.find((p) => /^(?:checks mismatch:|surface changed in run:)/.test(p)) ?? message ?? problems[0];
      return say(step ? `hb itself stopped the step ${step}` : 'hb itself stopped the run', said && firstLine(said));
    },
    interrupted: () => (outside || !asks() ? say(`The run was stopped from outside${signal ? ` (${signal})` : ''}`, cause && firstLine(cause)) : asks()),
  };
  const kind = record ? stopCause(record, row?.verdict) : stopped ? 'limit' : row?.verdict === 'interrupted' ? 'interrupted' : null;
  const sentence = cancel ? (state === 'failed' ? failure('had failed').replace(/^The step/, `Cancelled${cancel.by ? ` by ${cancel.by}` : ''} after the step`)
    : cancel.by ? say(`Cancelled by ${cancel.by}`, cause && firstLine(cause)) : 'Cancelled; who did it was not recorded.')
    // A review that asked for changes explains the step that says so, whatever kind the record's few fields give.
    : (kinds[kind]?.() ?? (kind !== 'findings' && /review \d+: changes\b|stopped by review/i.test(`${message} ${error?.raw}`) ? kinds.findings() : null)
      ?? (told(row?.reason) && !record ? say('', firstLine(row.reason)) : null) ?? failedCheck() ?? failure());

  const findings = kinds.findings() === sentence ? review.findings.map((f) => `${told(f.id) ? `${f.id}: ` : ''}${f.text.trim()}`) : [];
  const unique = (xs) => xs.filter((p, i) => xs.findIndex((q) => q.includes(p)) === i);
  const recorded = [stopped, outside, told(row?.reason), ...own, ...checks, ...items, error?.raw, diagnostic?.ok === true ? null : told(diagnostic?.message)].filter(Boolean);
  const messages = unique(recorded.length || findings.length ? recorded : problems);
  return { sentence, messages, full: [...messages, ...findings].join('\n') };
}
// Whether the whole message says more than its sentence.
export const saysMore = (full, sentence) => !plain(sentence).toLowerCase().includes(plain(full).replace(/[\s.]+$/, '').toLowerCase());
