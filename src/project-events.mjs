// DH-1595: the project event feed. monitor/events.jsonl in the state folder of the project's primary checkout, so every
// linked checkout shares one feed and no other repository sees it. Each consumer keeps its own bookmark { seq, offset }
// in monitor/cursors/<consumer>.json, moved only after its page is delivered; a read touches only the bytes after it or
// a bounded tail. Single writer: only the project's monitor appends (DH-1596), so seq needs no lock.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { git } from '../components/backlog/lib/ledger.mjs';
import { workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { withLock } from './integrate.mjs';
import { statePath } from './names.mjs';

const FIELDS = ['kind', 'state', 'previous', 'run', 'workflow', 'task', 'verdict', 'route', 'reset', 'cycle', 'detail'];
const TAIL = 64 * 1024;
const PAGE = 50;
const FIRST = 20;
const CONSUMER = /^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/;
const real = (dir) => { try { return fs.realpathSync(dir); } catch { return null; } };

// The Git directory a checkout's own .git names: a folder, or a gitdir: pointer file.
export function gitDirOf(checkout) {
  const dot = path.join(checkout, '.git');
  if (fs.statSync(dot).isDirectory()) return dot;
  return path.resolve(checkout, fs.readFileSync(dot, 'utf8').replace(/[\r\n]+$/, '').replace(/^gitdir: /, ''));
}

// The primary checkout of the project's repository, found by hb's workflow routing resolver (a --separate-git-dir
// checkout included) and verified to own the shared Git directory, so a linked worktree of a bare repository, which has
// none, is refused rather than given a feed of its own. Resolved once per process and project.
const primaries = new Map();
function primaryOf(project) {
  const key = path.resolve(project);
  if (primaries.has(key)) return primaries.get(key);
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory; no event feed');
  const unknown = (why) => new Error(`cannot identify the project's primary checkout${why ? ` (${why})` : ''}; no event feed`);
  let primary;
  try { primary = workflowConfig(project, git).primary; } catch (e) { throw unknown(e.message); }
  let own;
  try { own = real(gitDirOf(primary)); } catch { own = null; }
  if (!own || own !== real(common)) throw unknown();
  primaries.set(key, primary);
  return primary;
}

// The monitor folder, or a refusal before anything is written.
function monitorOf(project, consumer) {
  if (consumer !== null && (typeof consumer !== 'string' || !CONSUMER.test(consumer))) {
    throw new Error(`--consumer needs <host>:<name> of letters, digits, _ and -, not "${consumer ?? ''}"`);
  }
  const dir = statePath(primaryOf(project), 'monitor');
  return { dir, feed: path.join(dir, 'events.jsonl'), cursor: consumer && path.join(dir, 'cursors', `${consumer.replace(':', '%3A')}.json`) };
}

// The folder ignores itself, so feed and bookmarks never show in git status or stop hb release.
function ensure(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
}

const sizeOf = (file) => { try { return fs.statSync(file).size; } catch (e) { if (e.code === 'ENOENT') return 0; throw e; } };

// Walks the complete lines of file[start, end) in 64 KiB chunks and calls take(event, end) for each that parses to an
// object, end being the offset just past it; returns the end of the last complete line. Only one chunk (and the line
// it cuts) stays in memory. A tail walk (tail, start > 0) drops the first, possibly cut, line.
function scan(file, start, end, tail, take, chunkSize = TAIL) {
  let last = start;
  if (end <= start) return last;
  const fd = fs.openSync(file, 'r');
  try {
    let carry = Buffer.alloc(0), drop = tail && start > 0;
    for (let pos = start; pos < end;) {
      const chunk = Buffer.alloc(Math.min(chunkSize, end - pos));
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (!n) break;
      const buf = Buffer.concat([carry, chunk.subarray(0, n)]);
      const base = pos - carry.length;
      let at = 0;
      for (let nl = buf.indexOf(10); nl >= 0; at = nl + 1, nl = buf.indexOf(10, at)) {
        last = base + nl + 1;
        if (drop) { drop = false; continue; }
        let event;
        try { event = JSON.parse(buf.toString('utf8', at, nl)); } catch { continue; }
        if (event && typeof event === 'object' && !Array.isArray(event) && take(event, last) === false) return last;
      }
      carry = buf.subarray(at);
      pos += n;
    }
  } finally { fs.closeSync(fd); }
  return last;
}

const seqOf = (event, fallback) => (Number.isSafeInteger(event?.seq) ? event.seq : fallback);

// One page: after a bookmark, its first `limit` events and how many more wait; with none, the last 20 events of the
// feed's last 64 KiB. `next` is the bookmark after the page, written only once the page is delivered.
function page(feed, bookmark, size, limit) {
  const events = [];
  if (!bookmark) {
    let seq = 0;
    const last = scan(feed, Math.max(0, size - TAIL), size, true, (e) => { seq = seqOf(e, seq); events.push(e); if (events.length > FIRST) events.shift(); });
    return { events, more: 0, next: { seq, offset: last } };
  }
  let more = 0, cut = bookmark.offset, seq = bookmark.seq;
  const { countedTo, unread } = bookmark;
  // A full page inside the counted range needs only a small read-ahead and a count of new lines.
  if (Number.isSafeInteger(countedTo) && countedTo > cut && countedTo <= size &&
      Number.isSafeInteger(unread) && unread > limit && limit > 0) {
    scan(feed, cut, countedTo, false, (e, end) => {
      events.push(e);
      cut = end;
      seq = seqOf(e, seq);
      return events.length < limit;
    }, 256);
    if (events.length === limit) {
      more = unread - events.length;
      const last = scan(feed, countedTo, size, false, () => { more++; });
      return { events, more, next: { seq, offset: cut, countedTo: last, unread: more } };
    }
    events.length = 0;
    cut = bookmark.offset;
    seq = bookmark.seq;
  }
  const last = scan(feed, bookmark.offset, size, false, (e, end) => {
    if (events.length < limit) { events.push(e); cut = end; seq = seqOf(e, seq); } else more++;
  });
  return { events, more, next: { seq, offset: more ? cut : last, countedTo: last, unread: more } };
}

const linesOf = ({ events, more }) => [...events.map(formatEvent), ...(more ? [`MORE: ${more} unread`] : [])];

function readBookmark(file, size) {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Number.isSafeInteger(b?.offset) && b.offset >= 0 && b.offset <= size && Number.isSafeInteger(b?.seq) ? b : null;
  } catch { return null; }
}

function writeBookmark(dir, feed, file, bookmark, expected, remaining = () => Infinity) {
  ensure(dir);
  const deadline = performance.now() + 5000;
  for (;;) {
    try {
      return withLock(`${file}.lock`, () => {
        const size = sizeOf(feed);
        const offset = readBookmark(file, size)?.offset ?? null;
        if (bookmark.offset > size || offset > bookmark.offset || remaining() <= 0) return false;
        if (expected !== undefined && offset !== expected) return false;
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(bookmark));
        fs.renameSync(tmp, file);
        return true;
      });
    } catch (e) {
      if (e.code !== 'lock-held') throw e;
      if (remaining() <= 0) return false;
      if (performance.now() >= deadline) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(10, remaining()));
    }
  }
}

// Appends one event, keeping only the allowed fields whose value is a scalar; a string is cut to 200 characters.
export function appendEvent(project, event, { now = () => new Date().toISOString() } = {}) {
  const { dir, feed } = monitorOf(project, null);
  const size = sizeOf(feed);
  const tail = page(feed, null, size, 0).next;
  const line = { seq: tail.seq + 1, at: now() };
  for (const key of FIELDS) {
    if (!Object.hasOwn(event ?? {}, key)) continue;
    const v = event[key];
    if (typeof v === 'string') line[key] = v.slice(0, 200);
    else if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) line[key] = v;
  }
  ensure(dir);
  // The tail's last complete line ends before the file does exactly when the file does not end with a newline.
  const open = tail.offset !== size;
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
// feed's end) gets the last 20 from the feed's last 64 KiB. emit(result) delivers the page; only once it has resolved
// is this consumer's bookmark, and no other, moved past the page, so a failed delivery leaves the page unread.
export async function readEvents(project, consumer, { limit = PAGE, emit = () => {} } = {}) {
  const { dir, feed, cursor } = monitorOf(project, consumer);
  const size = sizeOf(feed);
  const { events, more, next } = page(feed, readBookmark(cursor, size), size, limit);
  const result = { events, more, bookmark: { seq: next.seq, offset: next.offset }, lines: linesOf({ events, more }) };
  await emit(result);
  writeBookmark(dir, feed, cursor, next);
  return result;
}

// Waits until the consumer has something new. A bookmarked consumer with unread events gets them at once; one with no
// bookmark first sets it at the feed's end. Then the feed's size is checked every everySeconds, never sleeping past
// the deadline and never reading once it is reached, until events arrive or maxMinutes pass. Always says
// RESULT: <n> new or RESULT: none last, and moves the bookmark only after say has delivered every line.
export async function waitEvents(project, consumer, { maxMinutes = 30, everySeconds = 10, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), say = console.log } = {}) {
  const { dir, feed, cursor } = monitorOf(project, consumer);
  const size = sizeOf(feed);
  let bookmark = readBookmark(cursor, size);
  if (!bookmark) {
    bookmark = page(feed, null, size, 0).next;
    writeBookmark(dir, feed, cursor, bookmark);
  }
  const deadline = now() + maxMinutes * 60000;
  let found = { events: [], more: 0, next: bookmark };
  for (;;) {
    const grown = sizeOf(feed);
    if (grown > found.next.offset) {
      found = page(feed, found.next, grown, PAGE);
      if (found.events.length) break;
    }
    const left = deadline - now();
    if (left <= 0) break;
    await sleep(Math.min(everySeconds * 1000, left));
    // What arrives once the deadline is reached is left unread for the next read or wait.
    if (now() >= deadline) break;
  }
  const lines = [...linesOf(found), found.events.length ? `RESULT: ${found.events.length} new` : 'RESULT: none'];
  for (const line of lines) await say(line);
  if (found.next.offset !== bookmark.offset) writeBookmark(dir, feed, cursor, found.next);
  return { events: found.events, more: found.more, bookmark: { seq: found.next.seq, offset: found.next.offset }, lines };
}

// Scan one fixed feed snapshot across page boundaries without collecting event text.
// Only the waiter that advances from the observed offset owns the signal.
export async function claimWake(project, consumer, actionable, remaining) {
  if (typeof consumer !== 'string' || !CONSUMER.test(consumer) || consumer.endsWith('-wake')) throw new Error('--consumer needs a read name (without -wake)');
  const { dir, feed, cursor } = monitorOf(project, consumer + '-wake');
  while (remaining() > 0) {
    const size = sizeOf(feed);
    const start = readBookmark(cursor, size);
    if (!start) {
      if (writeBookmark(dir, feed, cursor, page(feed, null, size, 0).next, null, remaining)) return false;
      continue;
    }
    let found = false, seq = start.seq;
    const offset = scan(feed, start.offset, size, false, event => {
      if (remaining() <= 0) return false;
      seq = seqOf(event, seq);
      found ||= actionable(event);
    });
    if (offset === start.offset) return false;
    await Promise.resolve();
    if (writeBookmark(dir, feed, cursor, { seq, offset }, start.offset, remaining)) return found;
  }
  return false;
}

// A listener reserves no wake cursor. The unread feed itself survives a lost queue receipt.
export function listenerFeed(project, consumer) {
  const { dir, feed, cursor } = monitorOf(project, consumer);
  return {
    file: path.join(dir, 'listeners', path.basename(cursor)),
    initialize() {
      ensure(dir);
      const size = sizeOf(feed);
      if (!readBookmark(cursor, size)) writeBookmark(dir, feed, cursor, page(feed, null, size, 0).next, null);
    },
    pending(actionable, checked) {
      const size = sizeOf(feed);
      const start = readBookmark(cursor, size)?.offset ?? 0;
      let found = false;
      const end = scan(feed, Math.max(start, checked <= size ? checked : 0), size, false, event => {
        found ||= actionable(event);
      });
      return { found, end };
    },
    drain(end, receive) {
      if (end > sizeOf(feed)) throw new Error('event feed changed during delivery');
      let bookmark = readBookmark(cursor, sizeOf(feed)) ?? { offset: 0, seq: 0 };
      while (bookmark.offset < end) {
        const { events, next } = page(feed, bookmark, end, PAGE);
        if (next.offset <= bookmark.offset) throw new Error('incomplete listener page');
        if (events.length && receive(events) !== true) return false;
        if (!writeBookmark(dir, feed, cursor, next)) return false;
        bookmark = next;
      }
      return true;
    },
  };
}
