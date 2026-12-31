// Disk caches under <git common dir>/hb/cache/<task script hash>/: ledger file lists by commit (their texts in the shared
// blob store <git common dir>/hb/blobs/, DH-2307), the parsed store (DH-1513), hb brief's finished tasks (DH-2294), answers about fixed
// commits and the printed results of reads (DH-1272); and <git common dir>/hb/cache/history-answers-<format>.json (DH-1671, DH-1809)
// and history-replay-<format>.bin (DH-1925), and metrics-report-<hash>.json.gz (DH-2885). Never starts git. Every file error is ignored and counts as a miss, so the folder may be deleted at any time.
import { deserialize, serialize } from 'node:v8';
import fs from 'node:fs';
import path from 'node:path';
import { crc32, gunzipSync, gzipSync } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';

const KEEP_VERSIONS = 4;
// File lists kept per version.
const KEEP_SNAPSHOTS = 4;
// Snapshots one command keeps in memory: each holds the whole ledger text (about 300 MB on a large ledger), shared between them.
const MEMORY_SNAPSHOTS = 3;
const MAX_ANSWERS = 250000;
const KEEP_RESULTS = 20;
const ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const isId = (s) => typeof s === 'string' && ID.test(s);

// The repository's common dir, shared by all its worktrees, found from <project>/.git alone.
export function commonDir(project) {
  try {
    const dot = path.join(project, '.git');
    const marker = fs.lstatSync(dot).isSymbolicLink() ? fs.realpathSync(dot) : dot;
    let gitdir = marker;
    if (!fs.statSync(marker).isDirectory()) {
      const pointer = fs.readFileSync(marker, 'utf8').replace(/[\r\n]+$/, '');
      if (!pointer.startsWith('gitdir: ') || pointer.length === 8) return null;
      gitdir = path.resolve(project, pointer.slice(8));
    }
    try {
      const shared = fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').replace(/[\r\n]+$/, '');
      return path.resolve(fs.realpathSync(gitdir), shared);
    } catch { return gitdir; }
  } catch { return null; }
}

const attempt = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
let tmpSeq = 0;
function writeFile(file, text) {
  const tmp = `${file}.${process.pid}.${tmpSeq++}.tmp`;
  attempt(() => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); });
  attempt(() => fs.rmSync(tmp, { force: true }));
}
const readJson = (file) => attempt(() => JSON.parse(fs.readFileSync(file, 'utf8')));
const mtime = (file) => attempt(() => fs.statSync(file).mtimeMs, 0);
const touch = (file) => attempt(() => { const now = new Date(); fs.utimesSync(file, now, now); });

// Time of this repository's last successful ledger fetch, in epoch milliseconds, or null.
const fetchFile = (common, route) => path.join(common, route ? `hb/workflow/${route}/last-fetch` : 'hb/last-fetch');
export const lastFetch = (common, route) => attempt(() => { const n = Number(fs.readFileSync(fetchFile(common, route), 'utf8')); return Number.isFinite(n) ? n : null; });
export const recordFetch = (common, route) => { if (common) writeFile(fetchFile(common, route), `${Date.now()}\n`); };
export const forgetFetch = (common, route) => { if (common) attempt(() => fs.rmSync(fetchFile(common, route), { force: true })); };

// DH-3116: the branches a backlog names that origin did not have, as Map(name, epoch ms it was seen missing). They are kept
// on disk, so for ten minutes no hb process asks origin for one of them again.
const GONE_MS = 10 * 60000;
const goneFile = (common) => path.join(common, 'hb/gone-branches.json');
export const goneBranches = (common) => new Map(Object.entries((common && readJson(goneFile(common))) ?? {}).filter(([, at]) => { const age = Date.now() - at; return age >= 0 && age < GONE_MS; }));
export const recordGone = (common, gone) => { if (common) writeFile(goneFile(common), `${JSON.stringify(Object.fromEntries(gone))}\n`); };

// Snapshot: { commit, files: [[path, blob, content]], order: [[path, index, commit]] }, in readTree/addedOrder order.
// On disk a snapshot is its file list, files-<commit>.bin (node:v8): { format, commit, files: [[path, blob]], order }, where
// hb.json alone keeps its text, [path, blob, text], since its text may be a diagnostic placeholder of this commit.
const LIST_FORMAT = 1;
const OWN_TEXT = 'hb.json';
const validList = (s, commit) => !!s && s.format === LIST_FORMAT && s.commit === commit && Array.isArray(s.files) && Array.isArray(s.order)
  && s.files.every((f) => Array.isArray(f) && typeof f[0] === 'string' && isId(f[1]) && (f[0] === OWN_TEXT ? f.length === 3 && typeof f[2] === 'string' : f.length === 2))
  && s.order.every((o) => Array.isArray(o) && o.length === 3 && typeof o[0] === 'string' && Number.isInteger(o[1]) && isId(o[2]));
const listOf = (s) => ({ format: LIST_FORMAT, commit: s.commit, files: s.files.map((f) => (f[0] === OWN_TEXT ? f : [f[0], f[1]])), order: s.order });
const LIST = /^files-[0-9a-f]+\.bin$/;
const readList = (file, commit) => attempt(() => { const l = deserialize(fs.readFileSync(file)); return validList(l, commit) ? l : null; });

// The blob store (DH-2307): each ledger file's text once, by blob id, shared by every task-script version, in pieces
// piece-*.bin written whole and renamed into place. A piece is a 4-byte id-section length, the CRC-32 of everything after
// these 8 bytes, the ids (node:v8) and then their texts in the same order as one joined string with the end offset of
// each (node:v8), so its ids read without its texts and a damaged piece is refused. The joined string lands in V8's large
// object space at once and each text is a slice of it, so a read copies no text from young to old space; a piece holds
// either texts of one-byte characters only or the others, so a single wide character never doubles a piece's memory.
// A piece that cannot be read counts as missing: its texts are read from git again.
const PIECE_TEXT = 16 << 20;
// Compaction keeps a piece of at least this size whose texts are all live and new to the result.
const FULL_PIECE = 8 << 20;
const MAX_PIECES = 64;
const PIECE = /^piece-[0-9a-z]+-\d+-\d+\.bin$/;
const WIDE = /[^\x00-\xff]/;
// The texts of a piece's joined string and end offsets, or null when they do not fit its `count` ids.
const pieceTexts = (body, count) => {
  if (!Array.isArray(body) || body.length !== 2 || typeof body[0] !== 'string' || !Array.isArray(body[1]) || body[1].length !== count) return null;
  const [all, ends] = body;
  const texts = [];
  let from = 0;
  for (const end of ends) {
    if (!Number.isInteger(end) || end < from || end > all.length) return null;
    texts.push(all.slice(from, end));
    from = end;
  }
  return from === all.length ? texts : null;
};
const blobRoot = (common, route) => common && path.join(common, route ? `hb/workflow/${route}/blobs` : 'hb/blobs');
function blobStore(dir, readOnly, liveIds) {
  const pieceIds = new Map();
  const names = () => attempt(() => fs.readdirSync(dir), []).filter((f) => PIECE.test(f));
  const idsOf = (buf, end) => {
    const n = buf.readUInt32LE(0);
    if (8 + n > end) return null;
    const ids = deserialize(buf.subarray(8, 8 + n));
    return Array.isArray(ids) && ids.every(isId) ? { ids, n } : null;
  };
  // The ids of a piece from its first bytes, without its texts; null when they cannot be read.
  const header = (name) => {
    if (pieceIds.has(name)) return pieceIds.get(name);
    const ids = attempt(() => {
      const fd = fs.openSync(path.join(dir, name), 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const head = Buffer.alloc(8);
        if (size < 8 || fs.readSync(fd, head, 0, 8, 0) !== 8) return null;
        const n = head.readUInt32LE(0);
        if (8 + n > size) return null;
        const buf = Buffer.alloc(8 + n);
        fs.readSync(fd, buf, 0, 8 + n, 0);
        return idsOf(buf, size)?.ids ?? null;
      } finally { fs.closeSync(fd); }
    });
    pieceIds.set(name, ids);
    return ids;
  };
  const drop = (name) => { pieceIds.set(name, null); if (!readOnly) attempt(() => fs.rmSync(path.join(dir, name), { force: true })); };
  // One buffer, as large as the largest piece to read, that every piece is read into: deserialize copies the texts out, so
  // reading the store allocates one buffer and not one per piece; it is let go when the read ends.
  let scratch = Buffer.alloc(0);
  const sized = (list, run) => {
    const largest = list.reduce((m, name) => Math.max(m, attempt(() => fs.statSync(path.join(dir, name)).size, 0)), 0);
    if (scratch.length < largest) scratch = Buffer.allocUnsafe(largest);
    try { return run(); } finally { scratch = Buffer.alloc(0); }
  };
  const readPiece = (name) => {
    const fd = fs.openSync(path.join(dir, name), 'r');
    try {
      const size = fs.fstatSync(fd).size;
      if (scratch.length < size) scratch = Buffer.allocUnsafe(size);
      let at = 0;
      for (let n; at < size && (n = fs.readSync(fd, scratch, at, size - at, at)); at += n);
      return scratch.subarray(0, at);
    } finally { fs.closeSync(fd); }
  };
  // The ids and texts of a whole piece, or null (and a damaged piece removed) when it cannot be read.
  const piece = (name) => {
    const read = attempt(() => {
      const buf = readPiece(name);
      if (buf.length < 8 || buf.readUInt32LE(4) !== crc32(buf.subarray(8))) return null;
      const head = idsOf(buf, buf.length);
      const texts = head && pieceTexts(deserialize(buf.subarray(8 + head.n)), head.ids.length);
      return texts ? [head.ids, texts] : null;
    });
    if (read) pieceIds.set(name, read[0]); else drop(name);
    return read;
  };
  let seq = 0;
  const write = (entries) => {
    const ids = serialize(entries.map((e) => e[0]));
    let end = 0;
    const body = Buffer.concat([ids, serialize([entries.map((e) => e[1]).join(''), entries.map((e) => (end += e[1].length))])]);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(ids.length, 0);
    head.writeUInt32LE(crc32(body), 4);
    const name = `piece-${Date.now().toString(36)}-${process.pid}-${seq++}.bin`;
    writeFile(path.join(dir, name), Buffer.concat([head, body]));
    if (fs.existsSync(path.join(dir, name))) pieceIds.set(name, entries.map((e) => e[0]));
  };
  // Writes [id, text] entries as pieces of at most PIECE_TEXT characters each, one-byte texts apart from wide ones.
  const writeAll = (entries) => {
    const wide = entries.filter((e) => WIDE.test(e[1]));
    for (const group of [wide.length ? entries.filter((e) => !WIDE.test(e[1])) : entries, wide]) {
      let batch = [], size = 0;
      for (const e of group) {
        batch.push(e);
        size += e[1].length;
        if (size >= PIECE_TEXT) { write(batch); batch = []; size = 0; }
      }
      if (batch.length) write(batch);
    }
  };
  const bytes = () => names().reduce((sum, f) => sum + attempt(() => fs.statSync(path.join(dir, f)).size, 0), 0);
  const sizeFile = dir && path.join(dir, 'size');
  // Rewrites the store to the texts `live` names: a full piece whose texts are all live and new is kept as it is, the rest
  // are read one at a time, their live texts written anew and the piece removed. A piece written meanwhile is not touched.
  const compact = (live) => sized(names(), () => {
    const done = new Set();
    let pending = [], size = 0;
    for (const name of names()) {
      const ids = header(name);
      if (ids && ids.every((id) => live.has(id) && !done.has(id)) && attempt(() => fs.statSync(path.join(dir, name)).size, 0) >= FULL_PIECE) {
        for (const id of ids) done.add(id);
        continue;
      }
      const read = ids?.some((id) => live.has(id) && !done.has(id)) ? piece(name) : null;
      if (read) {
        read[0].forEach((id, i) => {
          if (!live.has(id) || done.has(id)) return;
          done.add(id);
          pending.push([id, read[1][i]]);
          size += read[1][i].length;
        });
      }
      if (size >= PIECE_TEXT) { writeAll(pending); pending = []; size = 0; }
      drop(name);
    }
    if (pending.length) writeAll(pending);
    writeFile(sizeFile, `${bytes()}\n`);
  });
  return {
    // Into `into`, the stored text of every id in `want` (of every stored id when want is null) that `into` lacks.
    texts(want, into) {
      if (!dir || want?.size === 0) return into;
      const list = names().filter((name) => { const ids = header(name); return ids && (!want || ids.some((id) => want.has(id) && !into.has(id))); });
      return sized(list, () => {
        for (const name of list) {
          if (want && !header(name)?.some((id) => want.has(id) && !into.has(id))) continue;
          const read = piece(name);
          if (read) read[0].forEach((id, i) => { if ((!want || want.has(id)) && !into.has(id)) into.set(id, read[1][i]); });
        }
        return into;
      });
    },
    // Stores the [id, text] entries the store lacks; when it has grown past twice its size after the last compaction, or
    // holds too many pieces, compacts it to the texts the kept file lists name.
    add(entries) {
      if (!dir || readOnly) return;
      const have = new Set();
      for (const name of names()) for (const id of header(name) ?? []) have.add(id);
      const fresh = [];
      for (const e of entries) if (!have.has(e[0])) { have.add(e[0]); fresh.push(e); }
      if (fresh.length) writeAll(fresh);
      const total = bytes();
      const last = attempt(() => Number(fs.readFileSync(sizeFile, 'utf8')), NaN);
      if (!Number.isFinite(last)) writeFile(sizeFile, `${total}\n`);
      else if (names().length > MAX_PIECES || total > 2 * last) {
        const live = liveIds();
        for (const e of entries) live.add(e[0]);
        compact(live);
      }
    },
  };
}

const ANSWER = { m: (v) => v === null || isId(v), a: (v) => typeof v === 'boolean', r: (v) => typeof v === 'boolean', c: (v) => Number.isInteger(v) && v >= 0, p: (v) => v === 'empty' || isId(v), q: (v) => v === 'empty' || isId(v),
  d: (v) => typeof v?.stats === 'string' && v.stats.endsWith('\0') && typeof v.digest === 'string' && /^[a-f0-9]{64}$/.test(v.digest),
  f: (v) => Array.isArray(v) && v.every((l) => Array.isArray(l) && l.length > 0 && l.every(isId)),
  // The owner and the version of a task at a ledger commit (state.mjs, pointKey).
  o: (v) => typeof v === 'string', v: (v) => v === null || isId(v) };
const validAnswer = (k, v) => ANSWER[k.split(':')[0]]?.(v) ?? false;

const cacheRoot = (common, route) => common && path.join(common, route ? `hb/workflow/${route}/cache` : 'hb/cache');
// answers.json's mark: the patch-id format of its `p` and `q` answers, the one historyAnswers uses (DH-2000).
const MARK = 'format';
// The kinds another script version's answers lend a version that has no answers.json yet: they hold for fixed commits
// whatever the code version; `o` and `v` (state.mjs, pointKey) depend on it and are worked out again, unless the
// lending folder's mark file holds this version's mark (DH-2333).
const TAKEN_KINDS = new Set(['a', 'm', 'c', 'f', 'p', 'q', 'r']);
const MARKED_KINDS = new Set([...TAKEN_KINDS, 'o', 'v']);
// A version folder's mark of the code that decides `o` and `v` (task.mjs, answerMark), written when the folder is created.
const MARK_FILE = 'answers-code';
// Its mark of the code that decides `d` answers and the file lists (task.mjs, readMark, DH-2348), written likewise.
const READ_FILE = 'read-code';
const markOf = (dir, file) => attempt(() => fs.readFileSync(path.join(dir, file), 'utf8'), null);
const answerObject = (d) => (d && typeof d === 'object' && !Array.isArray(d) ? d : null);
// A cut-off history can be completed later, which would change an answer. A recorded store (task.mjs, wrap) stays as it is.
const cutOff = (common, recorded) => !recorded && fs.existsSync(path.join(common, 'shallow'));
// The answers stored in dir, none in a shallow repository or when the file cannot be read. Without a file of its own,
// take the most recently used sibling's reusable answers, skipping stores that have none; its `o` and `v` answers too
// when its mark file equals `mark`, and its `d` answers when its read-code file equals `readMark`.
const storedAnswers = (common, dir, mark, readMark, recorded) => {
  if (!dir || cutOff(common, recorded)) return new Map();
  const file = path.join(dir, 'answers.json');
  if (fs.existsSync(file)) return new Map(Object.entries(answerObject(readJson(file)) ?? {}));
  const root = path.dirname(dir);
  const others = attempt(() => fs.readdirSync(root, { withFileTypes: true }), []).filter((e) => e.isDirectory() && e.name !== path.basename(dir))
    .map((e) => ({ name: e.name, used: mtime(path.join(root, e.name, 'used')) })).sort((a, b) => b.used - a.used);
  for (const { name } of others) {
    const other = answerObject(readJson(path.join(root, name, 'answers.json')));
    if (other?.[MARK] !== HISTORY_FORMAT || Object.keys(other).length > MAX_ANSWERS + 1) continue;
    const kinds = mark && markOf(path.join(root, name), MARK_FILE) === `${mark}\n` ? MARKED_KINDS : TAKEN_KINDS;
    const diffs = !!readMark && markOf(path.join(root, name), READ_FILE) === `${readMark}\n`;
    const entries = Object.entries(other).filter(([k, v]) => (kinds.has(k.split(':')[0]) || (diffs && k.startsWith('d:'))) && validAnswer(k, v));
    if (entries.length) return new Map(entries);
  }
  return new Map();
};

// While new answers keep coming, calls `fn` each time `every` ms have passed since the first one or the last call (DH-2780).
const SAVE_EVERY_MS = 10_000;
// Reading this many texts from git takes about as long, and comes before the first answer.
const MANY_TEXTS = 5000;
export const paced = (every, fn) => {
  let since = null;
  return () => {
    since ??= Date.now();
    if (Math.abs(Date.now() - since) < every) return;
    fn();
    since = Date.now();
  };
};

// The answers openCache stores, for a read-only load: read from disk on first use, new ones kept in memory only. It
// creates, touches and writes no file (DH-1340). `long` is openCache's.
export function readAnswers(common, scriptHash, route, mark, readMark, long, recorded = false) {
  const root = cacheRoot(common, route);
  let answers = null;
  const pace = paced(SAVE_EVERY_MS, () => long?.(false));
  const load = () => (answers ??= storedAnswers(common, root && path.join(root, scriptHash), mark, readMark, recorded));
  return {
    answer(key) { const v = load().get(key); return v !== undefined && validAnswer(key, v) ? v : undefined; },
    remember(key, value) { load().set(key, value); pace(); },
  };
}

// The git answers the ledger-history replay (flow-history.mjs) keeps between reads (DH-1671), shared by every worktree:
// only ancestry, merge bases, counts, first-parent lists, patch ids, clean remerges and present commits, which hold for fixed commits whatever the code
// version. None in a shallow repository or without a common dir. The file is read once; remember saves every `saveEvery`
// new answers, merged with the file's current ones, and save writes only when there are new answers.
// Format 2 (DH-1781): patch ids leave out Markdown context lines, so a format-1 file's patch answers are not reused;
// `q` answers are the context-full ids the comparison also accepts.
// Each format has a file of its own (DH-1809): history-answers.json is format 1, an older release's, never read or written
// here; format n from 2 on is history-answers-<n>.json, so two releases on one repository keep each other's answers.
// `e` (DH-1923) is only "the commit is present": an absent commit may be fetched later, so it is asked again on every read.
// It is checked here, not in ANSWER, so the live task-state answers (state.mjs) keep their own rules.
const HISTORY_KINDS = new Set(['a', 'm', 'c', 'f', 'p', 'q', 'r', 'e']);
const HISTORY_FORMAT = 2;
const historyAnswer = (k, v) => {
  const kind = k.split(':')[0];
  return kind === 'e' ? v === true : HISTORY_KINDS.has(kind) && validAnswer(k, v);
};
export function historyAnswers(common, saveEvery = 2000) {
  const file = common && !fs.existsSync(path.join(common, 'shallow')) ? path.join(common, `hb/cache/history-answers-${HISTORY_FORMAT}.json`) : null;
  const stored = () => {
    const d = file && readJson(file);
    return new Map(d?.format === HISTORY_FORMAT && d.answers && typeof d.answers === 'object' && !Array.isArray(d.answers)
      ? Object.entries(d.answers).filter(([k, v]) => historyAnswer(k, v)) : []);
  };
  const disk = stored();
  const added = new Map();
  const save = () => {
    if (!file || !added.size) return;
    writeFile(file, JSON.stringify({ format: HISTORY_FORMAT, answers: Object.fromEntries([...stored(), ...added]) }));
    added.clear();
  };
  return {
    answer: (key) => disk.get(key),
    remember(key, value) {
      if (!file || !historyAnswer(key, value)) return;
      added.set(key, value);
      if (added.size >= saveEvery) save();
    },
    save,
  };
}

// Keep shared references and native replay values without building a single JSON string. A save also removes the half-written
// file of a process that was stopped while it saved, once that is an hour old (DH-2885).
const REPLAY_FORMAT = 2;
const HALF_WRITTEN_MS = 3_600_000;
export function keptReplay(common) {
  const file = common && !fs.existsSync(path.join(common, 'shallow')) ? path.join(common, `hb/cache/history-replay-${REPLAY_FORMAT}.bin`) : null;
  return {
    read: () => file && attempt(() => {
      const d = deserialize(fs.readFileSync(file));
      return d?.format === REPLAY_FORMAT ? d.replay ?? null : null;
    }),
    keep: (replay) => file && attempt(() => {
      writeFile(file, serialize({ format: REPLAY_FORMAT, replay }));
      if (fs.existsSync(file)) fs.rmSync(path.join(common, 'hb/cache/history-replay-1.json'), { force: true });
      const dir = path.dirname(file);
      for (const name of fs.readdirSync(dir)) {
        const half = path.join(dir, name);
        if (name.startsWith(`${path.basename(file)}.`) && name.endsWith('.tmp') && Date.now() - mtime(half) > HALF_WRITTEN_MS) fs.rmSync(half, { force: true });
      }
    }),
  };
}

// The metrics read of each finished run's transcripts and Archon log (DH-1924), in <git common dir>/hb/cache/metrics-runs-<format>.json:
// by run id, the key of the inputs it was read with, the size and modification time of every file it looked at (null for
// one that was missing) and its value. get returns the value only while the key and every file are unchanged. track(paths)
// is the callback that stats each path into the map before the caller reads it, so a file that changes during the read is
// read again next time. While readings are put they are saved every SAVE_EVERY_MS, so a stopped report keeps them (DH-2885).
// save joins them to what the file holds by then, as another worktree's report may have written it, and drops a run only
// when `keep` lacks it and none of its files is left: a checkout that does not know a run may share the file with one that
// does. An unreadable or other-format file is an empty one.
const RUN_READS_FORMAT = 1;
const fileStat = (file) => attempt(() => { const s = fs.statSync(file); return [s.size, s.mtimeMs]; });
const sameStat = (a, b) => (a === null ? b === null : Array.isArray(a) && b !== null && a[0] === b[0] && a[1] === b[1]);
export function runReads(common) {
  const file = common && path.join(common, `hb/cache/metrics-runs-${RUN_READS_FORMAT}.json`);
  const load = () => { const d = file && readJson(file); return d?.format === RUN_READS_FORMAT && d.runs && typeof d.runs === 'object' && !Array.isArray(d.runs) ? d.runs : {}; };
  const stored = load();
  const fresh = {};
  let unsaved = false;
  const gone = (e) => !Array.isArray(e?.files) || !e.files.some((f) => fs.existsSync(String(f?.[0])));
  const save = (keep) => {
    if (!file) return;
    const now = load(), runs = { ...now, ...fresh };
    if (keep) for (const run of Object.keys(runs)) if (!keep.has(run) && gone(runs[run])) delete runs[run];
    if (!unsaved && Object.keys(runs).length === Object.keys(now).length) return;
    writeFile(file, JSON.stringify({ format: RUN_READS_FORMAT, runs }));
    unsaved = false;
  };
  const saveNow = paced(SAVE_EVERY_MS, () => save());
  return {
    get(run, key) {
      const e = stored[run];
      return e?.key === key && e.value && typeof e.value === 'object' && Array.isArray(e.files) && e.files.every((f) => Array.isArray(f) && typeof f[0] === 'string' && sameStat(f[1], fileStat(f[0])))
        ? e.value : undefined;
    },
    track: (paths) => (p) => { if (!paths.has(p)) paths.set(p, fileStat(p)); },
    put(run, key, paths, value) { fresh[run] = { key, files: [...paths], value }; unsaved = true; saveNow(); },
    save,
  };
}

// The last finished reports of the Metrics page (DH-2885): one gzip-packed JSON file for each checkout `dir` and question
// `args`, the KEEP_REPORTS written last. The worktrees share the folder, so a report names its checkout, and load answers
// only the report of this one and these arguments, else null. What else a report holds is the page's own.
const KEEP_REPORTS = 24;
const REPORT = /^metrics-report-[0-9a-f]+\.json\.gz$/;
export function keptReports(dir) {
  const common = commonDir(dir), folder = common && path.join(common, 'hb/cache');
  const fileOf = (args) => path.join(folder, `metrics-report-${createHash('sha256').update(JSON.stringify([dir, args])).digest('hex').slice(0, 24)}.json.gz`);
  return {
    load: (args) => folder && attempt(() => {
      const kept = JSON.parse(gunzipSync(fs.readFileSync(fileOf(args))));
      return kept.dir === dir && JSON.stringify(kept.args) === JSON.stringify(args) ? kept : null;
    }),
    save: (args, report) => folder && attempt(() => {
      writeFile(fileOf(args), gzipSync(JSON.stringify({ dir, args, ...report })));
      const files = fs.readdirSync(folder).filter((n) => REPORT.test(n)).map((n) => path.join(folder, n)).map((file) => ({ file, at: mtime(file) }));
      for (const { file } of files.sort((a, b) => b.at - a.at).slice(KEEP_REPORTS)) attempt(() => fs.rmSync(file, { force: true }));
    }),
  };
}

// The parsed store (DH-1513): what buildModel computed for each task file and receipt, by blob id, in the version folder
// `dir` (or in memory only when null). Its entries are a pure function of the blob, so it is add-only (DH-2332): a store is
// every readable parsed-*.json file there, base and added, read once on the first get and unioned; an unreadable file or
// an entry `check` refuses is a miss. save(blobs), only after a put, writes the entries put since in a new added file and
// never replaces, truncates or rewrites a store file: a rename over a file waits for its data to reach the disk. When the
// added files would pass PARSED_ADDED it merges instead: a new base of the entries of the given snapshot blobs this store
// got or put, then it removes the files it read. A file another process removed meanwhile, or a second base, is no error:
// the next read unions them and the next merge collapses them. A readOnly store never writes.
export const PARSED_ADDED = 16;
const PARSED = /^parsed-[0-9a-f-]+\.(base|added)\.json$/;
export function parsedStore(dir, readOnly = false) {
  let disk = null;
  const read = new Set();
  const kept = new Map();
  const fresh = new Map();
  const load = () => {
    if (disk) return disk;
    disk = new Map();
    for (const f of (dir ? attempt(() => fs.readdirSync(dir), []) : []).filter((f) => PARSED.test(f)).sort()) {
      read.add(f);
      const d = readJson(path.join(dir, f));
      if (d?.entries && typeof d.entries === 'object' && !Array.isArray(d.entries)) for (const [b, e] of Object.entries(d.entries)) if (!disk.has(b)) disk.set(b, e);
    }
    return disk;
  };
  const write = (kind, entries) => {
    const name = `parsed-${randomUUID()}.${kind}.json`;
    writeFile(path.join(dir, name), JSON.stringify({ entries }));
    return name;
  };
  return {
    get(blob, check) {
      const e = kept.get(blob) ?? load().get(blob);
      if (e === undefined || !attempt(() => check(e), false)) return undefined;
      kept.set(blob, e);
      return e;
    },
    put(blob, entry) { kept.set(blob, entry); fresh.set(blob, entry); },
    save(blobs) {
      if (!dir || !fresh.size || readOnly) return;
      load();
      const added = [...read].filter((f) => f.endsWith('.added.json'));
      if (added.length < PARSED_ADDED) {
        read.add(write('added', Object.fromEntries(fresh)));
      } else {
        const entries = {};
        for (const b of blobs) if (kept.has(b)) entries[b] = kept.get(b);
        const base = write('base', entries);
        for (const f of read) attempt(() => fs.rmSync(path.join(dir, f), { force: true }));
        read.clear();
        read.add(base);
      }
      fresh.clear();
    },
  };
}

// Without a common dir the cache keeps everything in memory for this command only. readOnly (DH-1906) reads the stored files
// as usual but keeps new entries in memory only: it creates, touches and writes no file or folder. `mark` (task.mjs,
// answerMark) goes into a new folder's mark file and `readMark` (task.mjs, readMark) into its read-code file; a new folder
// starts with the valid file lists of the most recently used sibling whose read-code equals it (DH-2348).
// New answers are saved every `saveEvery` ms while the call works, so a stopped command loses only the last ones. `long` is
// called when a read takes long, with whether a stopped command goes on from what is saved (DH-2780).
export function openCache(common, scriptHash, route, { readOnly = false, mark = null, readMark = null, saveEvery = SAVE_EVERY_MS, long, recorded = false } = {}) {
  const root = cacheRoot(common, route);
  const dir = root && path.join(root, scriptHash);
  if (dir && !readOnly && !fs.existsSync(dir)) {
    attempt(() => fs.mkdirSync(dir, { recursive: true }));
    writeFile(path.join(dir, 'used'), '');
    if (mark) writeFile(path.join(dir, MARK_FILE), `${mark}\n`);
    if (readMark) writeFile(path.join(dir, READ_FILE), `${readMark}\n`);
    // Several releases take turns on one repository (main checkout and worktrees); keep the most recently used few.
    const others = attempt(() => fs.readdirSync(root, { withFileTypes: true }), []).filter((e) => e.isDirectory() && e.name !== scriptHash)
      .map((e) => ({ name: e.name, used: mtime(path.join(root, e.name, 'used')) })).sort((a, b) => b.used - a.used);
    const lender = readMark && others.find((o) => markOf(path.join(root, o.name), READ_FILE) === `${readMark}\n`);
    // Its texts are in the shared blob store; each copy keeps its age, so nearest() and the pruning order stay the same.
    for (const f of lender ? attempt(() => fs.readdirSync(path.join(root, lender.name)), []).filter((f) => LIST.test(f)) : []) {
      const from = path.join(root, lender.name, f);
      if (!readList(from, f.slice(6, -4))) continue;
      attempt(() => { fs.copyFileSync(from, path.join(dir, f)); const t = fs.statSync(from).mtime; fs.utimesSync(path.join(dir, f), t, t); });
    }
    for (const o of others.slice(KEEP_VERSIONS - 1)) attempt(() => fs.rmSync(path.join(root, o.name), { recursive: true, force: true }));
  } else if (dir && !readOnly) touch(path.join(dir, 'used'));

  const snapshots = new Map();
  const hold = (s) => { snapshots.delete(s.commit); snapshots.set(s.commit, s); if (snapshots.size > MEMORY_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value); };
  const snapFile = (commit) => path.join(dir, `files-${commit}.bin`);
  const snapFiles = () => (dir ? attempt(() => fs.readdirSync(dir), []).filter((f) => LIST.test(f)) : []);
  // The blob ids every kept file list of every version names: the texts the store keeps when it is compacted.
  const liveIds = () => {
    const live = new Set();
    for (const v of attempt(() => fs.readdirSync(root, { withFileTypes: true }), []).filter((e) => e.isDirectory())) {
      for (const f of attempt(() => fs.readdirSync(path.join(root, v.name)), []).filter((f) => LIST.test(f))) {
        const l = attempt(() => deserialize(fs.readFileSync(path.join(root, v.name, f))));
        if (l?.format === LIST_FORMAT && Array.isArray(l.files)) for (const e of l.files) if (Array.isArray(e) && isId(e[1])) live.add(e[1]);
      }
    }
    return live;
  };
  const store = blobStore(dir && blobRoot(common, route), readOnly, liveIds);
  // The texts of `want` (blob ids): those the snapshots held in memory share (hb.json's own text aside), then the store's.
  const textsOf = (want) => {
    const known = new Map();
    for (const s of snapshots.values()) for (const [p, blob, content] of s.files) if (p !== OWN_TEXT && want.has(blob)) known.set(blob, content);
    return store.texts(want, known);
  };
  let answers = null;
  const added = new Map();
  const loadAnswers = () => (answers ??= storedAnswers(common, dir, mark, readMark, recorded));

  const shallow = () => cutOff(common, recorded);
  const saves = () => !!dir && !readOnly && !shallow();
  const flush = () => {
    if (!saves()) return;
    const file = path.join(dir, 'answers.json');
    const own = fs.existsSync(file);
    // The first save of a version keeps the answers it took from another version (storedAnswers), also with none new.
    if (!added.size && (own || !answers?.size)) return;
    const disk = own ? readJson(file) : Object.fromEntries(answers);
    const base = answerObject(disk) && Object.keys(disk).length <= MAX_ANSWERS + Number(Object.hasOwn(disk, MARK)) ? disk : {};
    writeFile(file, JSON.stringify({ ...base, ...Object.fromEntries(added), [MARK]: HISTORY_FORMAT }));
    added.clear();
  };
  const pace = paced(saveEvery, () => { long?.(saves()); flush(); });
  const resultFile = (key) => path.join(dir, `result-${key}.json`);
  const resultFiles = () => attempt(() => fs.readdirSync(dir), []).filter((f) => /^result-[0-9a-f]{64}\.json$/.test(f));

  // The snapshot of `commit` from its file list and the texts held in memory or stored. A text neither holds is read with
  // `fill` (ids → Map of id to text, ledger.mjs reads them from git) and stored; without `fill` such a snapshot is a miss.
  const snapshot = (commit, fill) => {
    if (snapshots.has(commit)) return snapshots.get(commit);
    if (!dir) return null;
    const list = readList(snapFile(commit), commit);
    if (!list) return null;
    const want = new Set();
    for (const f of list.files) if (f.length === 2) want.add(f[1]);
    const known = textsOf(want);
    const missing = [...want].filter((b) => !known.has(b));
    if (missing.length) {
      if (!fill) return null;
      const got = fill(missing);
      for (const b of missing) known.set(b, got.get(b));
      if (!readOnly) store.add(missing.map((b) => [b, known.get(b)]));
    }
    if (!readOnly) touch(snapFile(commit));
    const s = { commit, files: list.files.map((f) => (f.length === 3 ? f : [f[0], f[1], known.get(f[1])])), order: list.order };
    hold(s);
    return s;
  };

  let parsed = null;

  return {
    snapshot,
    parsed: () => (parsed ??= parsedStore(dir, readOnly)),
    // The newest stored snapshot (held in memory first, then the file lists by age) whose commit `accept` takes, other than
    // `except` (DH-994). `accept` judges a commit by its id alone, so only the chosen list is read; a stored list that is not
    // valid, or whose texts are missing without `fill` (as for snapshot), is skipped. null when there is none.
    nearest(except, accept, fill) {
      const ids = new Set([...snapshots.keys()].reverse());
      for (const { id } of snapFiles().map((f) => ({ id: f.slice(6, -4), t: mtime(path.join(dir, f)) })).sort((a, b) => b.t - a.t)) ids.add(id);
      ids.delete(except);
      for (const id of ids) {
        const s = isId(id) && accept(id) ? snapshot(id, fill) : null;
        if (s) return s;
      }
      return null;
    },
    // Stores the snapshot's file list and the texts the blob store lacks (hb.json's own text stays in the list).
    putSnapshot(s) {
      hold(s);
      if (!dir || readOnly) return;
      store.add(s.files.filter((f) => f[0] !== OWN_TEXT).map((f) => [f[1], f[2]]));
      writeFile(snapFile(s.commit), serialize(listOf(s)));
      const old = snapFiles().map((f) => ({ f, t: mtime(path.join(dir, f)) })).sort((a, b) => b.t - a.t).slice(KEEP_SNAPSHOTS);
      for (const { f } of old) attempt(() => fs.rmSync(path.join(dir, f), { force: true }));
    },
    // Blob contents of the snapshots held in memory, so a miss reads only the blobs that changed, and then the blob store's
    // texts of `want` (blob ids; every stored text when null) not held. Contents are shared, never copied from a second read.
    blobs(except, want = null) {
      const known = new Map();
      for (const s of snapshots.values()) if (s.commit !== except) for (const [, blob, content] of s.files) known.set(blob, content);
      if (!dir) return known;
      const texts = store.texts(want, known);
      if (want && [...want].filter((id) => !texts.has(id)).length >= MANY_TEXTS) long?.(saves());
      return texts;
    },
    // The output stored under `key` (a 64-digit hash) while `now` (epoch ms) is at or before its time limit; null otherwise.
    result(key, now) {
      if (!dir || !isId(key) || shallow()) return null;
      const e = readJson(resultFile(key));
      if (!e || e.key !== key || typeof e.output !== 'string') return null;
      if (e.validUntil !== null && !(typeof e.validUntil === 'string' && now <= Date.parse(e.validUntil))) return null;
      if (!readOnly) touch(resultFile(key));
      return e.output;
    },
    // Stores one read's output; validUntil is an ISO time after which it is stale, or null. The newest 20 entries stay.
    putResult(key, output, validUntil = null) {
      if (!dir || readOnly || !isId(key) || shallow()) return;
      writeFile(resultFile(key), JSON.stringify({ key, validUntil, output }));
      const old = resultFiles().filter((f) => f !== `result-${key}.json`).map((f) => ({ f, t: mtime(path.join(dir, f)) })).sort((a, b) => b.t - a.t).slice(KEEP_RESULTS - 1);
      for (const { f } of old) attempt(() => fs.rmSync(path.join(dir, f), { force: true }));
    },
    // A named JSON file of this version's folder (brief-ended.json, DH-2294): null when missing or unreadable; readOnly writes none.
    keptJson: (name) => (dir ? readJson(path.join(dir, name)) : null),
    keepJson(name, value) { if (dir && !readOnly) writeFile(path.join(dir, name), JSON.stringify(value)); },
    answer(key) {
      const v = loadAnswers().get(key);
      return v !== undefined && validAnswer(key, v) ? v : undefined;
    },
    answerKeys: () => loadAnswers().keys(),
    remember(key, value) { loadAnswers().set(key, value); added.set(key, value); pace(); },
    flush,
  };
}
