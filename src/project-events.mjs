// DH-1595: the project event feed. monitor/events.jsonl in the state folder of the project's main checkout (the parent of
// its Git common directory), so every linked checkout shares one feed. Each consumer keeps its own bookmark
// { seq, offset } in monitor/cursors/<consumer>.json, and a read touches only the bytes after it or a bounded tail.
// Single writer: only the project's monitor appends (DH-1596), so seq needs no lock.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { statePath } from './names.mjs';

const FIELDS = ['kind', 'state', 'previous', 'run', 'workflow', 'task', 'verdict', 'route', 'reset', 'cycle', 'detail'];
const TAIL = 64 * 1024;
const PAGE = 50;
const FIRST = 20;
const CONSUMER = /^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/;

// The monitor folder, or a refusal before anything is written.
function monitorOf(project, consumer) {
  if (consumer !== null && (typeof consumer !== 'string' || !CONSUMER.test(consumer))) {
    throw new Error(`--consumer needs <host>:<name> of letters, digits, _ and -, not "${consumer ?? ''}"`);
  }
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory; no event feed');
  const dir = statePath(path.dirname(common), 'monitor');
  return { dir, feed: path.join(dir, 'events.jsonl'), cursor: consumer && path.join(dir, 'cursors', `${consumer.replace(':', '%3A')}.json`) };
}

// The folder ignores itself, so feed and bookmarks never show in git status or stop hb release.
function ensure(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
}

const sizeOf = (file) => { try { return fs.statSync(file).size; } catch (e) { if (e.code === 'ENOENT') return 0; throw e; } };

function bytes(file, start, end) {
  const buf = Buffer.alloc(Math.max(0, end - start));
  if (!buf.length) return buf;
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
  return buf;
}

// The complete lines of file[start, end) that parse to an object, each with the byte offset just past it, and the end
// of the last complete line. A tail read (start > 0 mid-file) drops the first, possibly cut, line.
function scan(file, start, end, tail = false) {
  const buf = bytes(file, start, end);
  const events = [];
  let at = 0, last = start;
  if (tail && start > 0) { const nl = buf.indexOf(10); if (nl < 0) return { events, last }; at = nl + 1; last = start + at; }
  for (let nl = buf.indexOf(10, at); nl >= 0; at = nl + 1, nl = buf.indexOf(10, at)) {
    last = start + nl + 1;
    let event;
    try { event = JSON.parse(buf.toString('utf8', at, nl)); } catch { continue; }
    if (event && typeof event === 'object' && !Array.isArray(event)) events.push({ event, end: last });
  }
  return { events, last };
}

function readBookmark(file, size) {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Number.isSafeInteger(b?.offset) && b.offset >= 0 && b.offset <= size && Number.isSafeInteger(b?.seq) ? b : null;
  } catch { return null; }
}

function writeBookmark(dir, file, bookmark) {
  ensure(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(bookmark));
  fs.renameSync(tmp, file);
}

const lastSeq = (events) => events.map((e) => e.event.seq).filter(Number.isSafeInteger).at(-1) ?? 0;

// Appends one event, keeping only the allowed fields whose value is a scalar; a string is cut to 200 characters.
export function appendEvent(project, event, { now = () => new Date().toISOString() } = {}) {
  const { dir, feed } = monitorOf(project, null);
  const size = sizeOf(feed);
  const line = { seq: lastSeq(scan(feed, Math.max(0, size - TAIL), size, true).events) + 1, at: now() };
  for (const key of FIELDS) {
    if (!Object.hasOwn(event ?? {}, key)) continue;
    const v = event[key];
    if (typeof v === 'string') line[key] = v.slice(0, 200);
    else if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) line[key] = v;
  }
  ensure(dir);
  const open = size > 0 && bytes(feed, size - 1, size)[0] !== 10;
  fs.appendFileSync(feed, `${open ? '\n' : ''}${JSON.stringify(line)}\n`);
  return line;
}

// One event as a line: seq, time, kind, then the other fields as key=value.
export function formatEvent(e) {
  const rest = Object.entries(e).filter(([k]) => !['seq', 'at', 'kind'].includes(k))
    .map(([k, v]) => `${k}=${typeof v === 'string' && v && !/\s/.test(v) ? v : JSON.stringify(v)}`);
  return [e.seq, e.at, e.kind ?? 'event', ...rest].join(' ');
}

// The events after the consumer's bookmark, oldest first and at most 50; a consumer with no bookmark (or one past the
// feed's end) gets the last 20 from the feed's last 64 KiB. Moves only this consumer's bookmark.
export function readEvents(project, consumer, { limit = PAGE } = {}) {
  const { dir, feed, cursor } = monitorOf(project, consumer);
  const size = sizeOf(feed);
  const bookmark = readBookmark(cursor, size);
  let page, more = 0, next;
  if (bookmark) {
    const { events, last } = scan(feed, bookmark.offset, size);
    page = events.slice(0, limit);
    more = events.length - page.length;
    next = { seq: page.length ? lastSeq(page) : bookmark.seq, offset: more ? page.at(-1).end : last };
  } else {
    const { events, last } = scan(feed, Math.max(0, size - TAIL), size, true);
    page = events.slice(-FIRST);
    next = { seq: lastSeq(events), offset: last };
  }
  writeBookmark(dir, cursor, next);
  const result = { events: page.map((e) => e.event), more, bookmark: next };
  return { ...result, lines: [...result.events.map(formatEvent), ...(more ? [`MORE: ${more} unread`] : [])] };
}

// Waits until the consumer has something new. A bookmarked consumer with unread events gets them at once; one with no
// bookmark first sets it at the feed's end. Then the feed's size is checked every everySeconds until events arrive or
// maxMinutes pass. Always says RESULT: <n> new or RESULT: none last.
export async function waitEvents(project, consumer, { maxMinutes = 30, everySeconds = 10, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), say = console.log } = {}) {
  const { dir, feed, cursor } = monitorOf(project, consumer);
  const size = sizeOf(feed);
  let bookmark = readBookmark(cursor, size);
  if (!bookmark) {
    bookmark = { seq: lastSeq(scan(feed, Math.max(0, size - TAIL), size, true).events), offset: size };
    writeBookmark(dir, cursor, bookmark);
  }
  const deadline = now() + maxMinutes * 60000;
  let result = { events: [], more: 0, lines: [] };
  for (;;) {
    if (sizeOf(feed) > bookmark.offset) {
      result = readEvents(project, consumer);
      bookmark = result.bookmark;
      if (result.events.length) break;
    }
    if (now() >= deadline) break;
    await sleep(everySeconds * 1000);
  }
  for (const line of result.lines) say(line);
  say(result.events.length ? `RESULT: ${result.events.length} new` : 'RESULT: none');
  return result;
}
