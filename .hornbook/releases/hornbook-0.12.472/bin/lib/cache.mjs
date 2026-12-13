// Disk caches under <git common dir>/hb/cache/<task script hash>/: ledger snapshots by commit, the parsed store (DH-1513), answers about fixed
// commits and the printed results of reads (DH-1272); and <git common dir>/hb/cache/history-answers-<format>.json (DH-1671, DH-1809)
// and history-replay-<format>.json (DH-1925). Never starts git. Every file error is ignored and counts as a miss, so the folder may be deleted at any time.
import fs from 'node:fs';
import path from 'node:path';

const KEEP_VERSIONS = 4;
const KEEP_SNAPSHOTS = 4;
// Snapshots one command keeps in memory: each holds the whole ledger text (about 50 MB on a large ledger).
const MEMORY_SNAPSHOTS = 3;
const MAX_ANSWERS = 50000;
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

// Snapshot: { commit, files: [[path, blob, content]], order: [[path, index, commit]] }, in readTree/addedOrder order.
const validSnapshot = (s, commit) => !!s && s.commit === commit && Array.isArray(s.files) && Array.isArray(s.order)
  && s.files.every((f) => Array.isArray(f) && f.length === 3 && typeof f[0] === 'string' && isId(f[1]) && typeof f[2] === 'string')
  && s.order.every((o) => Array.isArray(o) && o.length === 3 && typeof o[0] === 'string' && Number.isInteger(o[1]) && isId(o[2]));

const ANSWER = { m: (v) => v === null || isId(v), a: (v) => typeof v === 'boolean', c: (v) => Number.isInteger(v) && v >= 0, p: (v) => v === 'empty' || isId(v), q: (v) => v === 'empty' || isId(v),
  d: (v) => typeof v?.stats === 'string' && v.stats.endsWith('\0') && typeof v.digest === 'string' && /^[a-f0-9]{64}$/.test(v.digest),
  f: (v) => Array.isArray(v) && v.every((l) => Array.isArray(l) && l.length > 0 && l.every(isId)),
  // The owner and the version of a task at a ledger commit (state.mjs, pointKey).
  o: (v) => typeof v === 'string', v: (v) => v === null || isId(v) };
const validAnswer = (k, v) => ANSWER[k.split(':')[0]]?.(v) ?? false;

const cacheRoot = (common, route) => common && path.join(common, route ? `hb/workflow/${route}/cache` : 'hb/cache');
// answers.json's mark: the patch-id format of its `p` and `q` answers, the one historyAnswers uses (DH-2000).
const MARK = 'format';
// The kinds another script version's answers lend a version that has no answers.json yet: they hold for fixed commits
// whatever the code version; `o` and `v` (state.mjs, pointKey) depend on it and are worked out again.
const TAKEN_KINDS = new Set(['a', 'm', 'c', 'f', 'p', 'q']);
const answerObject = (d) => (d && typeof d === 'object' && !Array.isArray(d) ? d : null);
// The answers stored in dir, none in a shallow repository or when the file cannot be read. Without a file of its own,
// take the most recently used sibling's reusable answers, skipping stores that have none.
const storedAnswers = (common, dir) => {
  if (!dir || fs.existsSync(path.join(common, 'shallow'))) return new Map();
  const file = path.join(dir, 'answers.json');
  if (fs.existsSync(file)) return new Map(Object.entries(answerObject(readJson(file)) ?? {}));
  const root = path.dirname(dir);
  const others = attempt(() => fs.readdirSync(root, { withFileTypes: true }), []).filter((e) => e.isDirectory() && e.name !== path.basename(dir))
    .map((e) => ({ name: e.name, used: mtime(path.join(root, e.name, 'used')) })).sort((a, b) => b.used - a.used);
  for (const { name } of others) {
    const other = answerObject(readJson(path.join(root, name, 'answers.json')));
    if (other?.[MARK] !== HISTORY_FORMAT || Object.keys(other).length > MAX_ANSWERS + 1) continue;
    const entries = Object.entries(other).filter(([k, v]) => TAKEN_KINDS.has(k.split(':')[0]) && validAnswer(k, v));
    if (entries.length) return new Map(entries);
  }
  return new Map();
};

// The answers openCache stores, for a read-only load: read from disk on first use, new ones kept in memory only. It
// creates, touches and writes no file (DH-1340).
export function readAnswers(common, scriptHash, route) {
  const root = cacheRoot(common, route);
  let answers = null;
  const load = () => (answers ??= storedAnswers(common, root && path.join(root, scriptHash)));
  return {
    answer(key) { const v = load().get(key); return v !== undefined && validAnswer(key, v) ? v : undefined; },
    remember(key, value) { load().set(key, value); },
  };
}

// The git answers the ledger-history replay (flow-history.mjs) keeps between reads (DH-1671), shared by every worktree:
// only ancestry, merge bases, counts, first-parent lists, patch ids and present commits, which hold for fixed commits whatever the code
// version. None in a shallow repository or without a common dir. The file is read once; remember saves every `saveEvery`
// new answers, merged with the file's current ones, and save writes only when there are new answers.
// Format 2 (DH-1781): patch ids leave out Markdown context lines, so a format-1 file's patch answers are not reused;
// `q` answers are the context-full ids the comparison also accepts.
// Each format has a file of its own (DH-1809): history-answers.json is format 1, an older release's, never read or written
// here; format n from 2 on is history-answers-<n>.json, so two releases on one repository keep each other's answers.
// `e` (DH-1923) is only "the commit is present": an absent commit may be fetched later, so it is asked again on every read.
// It is checked here, not in ANSWER, so the live task-state answers (state.mjs) keep their own rules.
const HISTORY_KINDS = new Set(['a', 'm', 'c', 'f', 'p', 'q', 'e']);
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

// The finished ledger-history replay (DH-1925), one per repository in history-replay-<format>.json: flow-history.mjs decides
// when it may be reused. Its BigInts, Maps, Sets and undefined values are written as objects tagged with a NUL key. None in
// a shallow repository or without a common dir; a missing, unreadable, corrupt or other-format file reads as null.
const REPLAY_FORMAT = 1;
const TAG = '\0';
const encode = (k, v) => (typeof v === 'bigint' ? { [TAG]: 'b', v: String(v) } : v instanceof Map ? { [TAG]: 'm', v: [...v] }
  : v instanceof Set ? { [TAG]: 's', v: [...v] } : v === undefined ? { [TAG]: 'u' } : v);
function decode(v) {
  if (Array.isArray(v)) return v.map(decode);
  if (!v || typeof v !== 'object') return v;
  if (!Object.hasOwn(v, TAG)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
  if (v[TAG] === 'b') return BigInt(v.v);
  if (v[TAG] === 'm') return new Map(v.v.map(([k, x]) => [decode(k), decode(x)]));
  if (v[TAG] === 's') return new Set(v.v.map(decode));
  if (v[TAG] === 'u') return undefined;
  throw new Error('unknown tag');
}
export function keptReplay(common) {
  const file = common && !fs.existsSync(path.join(common, 'shallow')) ? path.join(common, `hb/cache/history-replay-${REPLAY_FORMAT}.json`) : null;
  return {
    read: () => (file ? attempt(() => { const d = decode(JSON.parse(fs.readFileSync(file, 'utf8'))); return d?.format === REPLAY_FORMAT ? d.replay ?? null : null; }) : null),
    // A replay too large for one string is not kept.
    keep: (replay) => { if (file) attempt(() => writeFile(file, JSON.stringify({ format: REPLAY_FORMAT, replay }, encode))); },
  };
}

// The metrics read of each finished run's transcripts and Archon log (DH-1924), in <git common dir>/hb/cache/metrics-runs-<format>.json:
// by run id, the key of the inputs it was read with, the size and modification time of every file it looked at (null for
// one that was missing) and its value. get returns the value only while the key and every file are unchanged. track(paths)
// is the callback that stats each path into the map before the caller reads it, so a file that changes during the read is
// read again next time. save writes the runs in `keep`, only after a put or when it drops a run. An unreadable or
// other-format file is an empty one.
const RUN_READS_FORMAT = 1;
const fileStat = (file) => attempt(() => { const s = fs.statSync(file); return [s.size, s.mtimeMs]; });
const sameStat = (a, b) => (a === null ? b === null : Array.isArray(a) && b !== null && a[0] === b[0] && a[1] === b[1]);
export function runReads(common) {
  const file = common && path.join(common, `hb/cache/metrics-runs-${RUN_READS_FORMAT}.json`);
  const d = file && readJson(file);
  const stored = d?.format === RUN_READS_FORMAT && d.runs && typeof d.runs === 'object' && !Array.isArray(d.runs) ? d.runs : {};
  const fresh = {};
  return {
    get(run, key) {
      const e = stored[run];
      return e?.key === key && e.value && typeof e.value === 'object' && Array.isArray(e.files) && e.files.every((f) => Array.isArray(f) && typeof f[0] === 'string' && sameStat(f[1], fileStat(f[0])))
        ? e.value : undefined;
    },
    track: (paths) => (p) => { if (!paths.has(p)) paths.set(p, fileStat(p)); },
    put(run, key, paths, value) { fresh[run] = { key, files: [...paths], value }; },
    save(keep) {
      const runs = Object.fromEntries(Object.entries({ ...stored, ...fresh }).filter(([run]) => keep.has(run)));
      if (!file || (!Object.keys(fresh).length && Object.keys(runs).length === Object.keys(stored).length)) return;
      writeFile(file, JSON.stringify({ format: RUN_READS_FORMAT, runs }));
    },
  };
}

// The parsed store (DH-1513): what buildModel computed for each task file and receipt, by blob id, in `file` (or in memory
// only when null). The file is read once, on the first get; an unreadable file or an entry `check` refuses is a miss.
// save(blobs) writes, only after a put, the entries of the given snapshot blobs that this store got or put; a readOnly store never writes.
export function parsedStore(file, readOnly = false) {
  let disk = null;
  const kept = new Map();
  let misses = 0;
  const load = () => {
    if (disk) return disk;
    const d = file && readJson(file);
    return (disk = new Map(d?.entries && typeof d.entries === 'object' && !Array.isArray(d.entries) ? Object.entries(d.entries) : []));
  };
  return {
    get(blob, check) {
      const e = kept.get(blob) ?? load().get(blob);
      if (e === undefined || !attempt(() => check(e), false)) return undefined;
      kept.set(blob, e);
      return e;
    },
    put(blob, entry) { kept.set(blob, entry); misses++; },
    save(blobs) {
      if (!file || !misses || readOnly) return;
      const entries = {};
      for (const b of blobs) if (kept.has(b)) entries[b] = kept.get(b);
      writeFile(file, JSON.stringify({ entries }));
      misses = 0;
    },
  };
}

// Without a common dir the cache keeps everything in memory for this command only. readOnly (DH-1906) reads the stored files
// as usual but keeps new entries in memory only: it creates, touches and writes no file or folder.
export function openCache(common, scriptHash, route, { readOnly = false } = {}) {
  const root = cacheRoot(common, route);
  const dir = root && path.join(root, scriptHash);
  if (dir && !readOnly && !fs.existsSync(dir)) {
    attempt(() => fs.mkdirSync(dir, { recursive: true }));
    writeFile(path.join(dir, 'used'), '');
    // Several releases take turns on one repository (main checkout and worktrees); keep the most recently used few.
    const others = attempt(() => fs.readdirSync(root, { withFileTypes: true }), []).filter((e) => e.isDirectory() && e.name !== scriptHash)
      .map((e) => ({ name: e.name, used: mtime(path.join(root, e.name, 'used')) })).sort((a, b) => b.used - a.used);
    for (const o of others.slice(KEEP_VERSIONS - 1)) attempt(() => fs.rmSync(path.join(root, o.name), { recursive: true, force: true }));
  } else if (dir && !readOnly) touch(path.join(dir, 'used'));

  const snapshots = new Map();
  const hold = (s) => { snapshots.delete(s.commit); snapshots.set(s.commit, s); if (snapshots.size > MEMORY_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value); };
  const snapFile = (commit) => path.join(dir, `snapshot-${commit}.json`);
  const snapFiles = () => (dir ? attempt(() => fs.readdirSync(dir), []).filter((f) => /^snapshot-[0-9a-f]+\.json$/.test(f)) : []);
  let answers = null;
  const added = new Map();
  const loadAnswers = () => (answers ??= storedAnswers(common, dir));

  const shallow = () => fs.existsSync(path.join(common, 'shallow'));
  const resultFile = (key) => path.join(dir, `result-${key}.json`);
  const resultFiles = () => attempt(() => fs.readdirSync(dir), []).filter((f) => /^result-[0-9a-f]{64}\.json$/.test(f));

  const snapshot = (commit) => {
    if (snapshots.has(commit)) return snapshots.get(commit);
    if (!dir) return null;
    const s = readJson(snapFile(commit));
    if (!validSnapshot(s, commit)) return null;
    if (!readOnly) touch(snapFile(commit));
    hold(s);
    return s;
  };

  let parsed = null;

  return {
    snapshot,
    parsed: () => (parsed ??= parsedStore(dir && path.join(dir, 'parsed.json'), readOnly)),
    // The newest stored snapshot (held in memory first, then the files by age) whose commit `accept` takes, other than
    // `except` (DH-994). `accept` judges a commit by its id alone, so only the chosen file is parsed; a stored file that is not
    // a valid snapshot is skipped. null when there is none.
    nearest(except, accept) {
      const ids = new Set([...snapshots.keys()].reverse());
      for (const { id } of snapFiles().map((f) => ({ id: f.slice(9, -5), t: mtime(path.join(dir, f)) })).sort((a, b) => b.t - a.t)) ids.add(id);
      ids.delete(except);
      for (const id of ids) {
        const s = isId(id) && accept(id) ? snapshot(id) : null;
        if (s) return s;
      }
      return null;
    },
    putSnapshot(s) {
      hold(s);
      if (!dir || readOnly) return;
      writeFile(snapFile(s.commit), JSON.stringify(s));
      const old = snapFiles().map((f) => ({ f, t: mtime(path.join(dir, f)) })).sort((a, b) => b.t - a.t).slice(KEEP_SNAPSHOTS);
      for (const { f } of old) attempt(() => fs.rmSync(path.join(dir, f), { force: true }));
    },
    // Blob contents of the snapshots held in memory, so a miss reads only the blobs that changed; with none held, of the
    // newest other snapshot file, read once and not kept. Contents are shared, never copied from a second parse.
    blobs(except) {
      const known = new Map();
      for (const s of snapshots.values()) if (s.commit !== except) for (const [, blob, content] of s.files) known.set(blob, content);
      if (known.size || !dir) return known;
      const newest = snapFiles().filter((f) => f !== `snapshot-${except}.json`).map((f) => ({ f, t: mtime(path.join(dir, f)) })).sort((a, b) => b.t - a.t)[0];
      const s = newest && readJson(path.join(dir, newest.f));
      if (newest && validSnapshot(s, newest.f.slice(9, -5))) for (const [, blob, content] of s.files) known.set(blob, content);
      return known;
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
    answer(key) {
      const v = loadAnswers().get(key);
      return v !== undefined && validAnswer(key, v) ? v : undefined;
    },
    remember(key, value) { loadAnswers().set(key, value); added.set(key, value); },
    flush() {
      if (!dir || readOnly || fs.existsSync(path.join(common, 'shallow'))) return;
      const file = path.join(dir, 'answers.json');
      const own = fs.existsSync(file);
      // The first save of a version keeps the answers it took from another version (storedAnswers), also with none new.
      if (!added.size && (own || !answers?.size)) return;
      const disk = own ? readJson(file) : Object.fromEntries(answers);
      const base = answerObject(disk) && Object.keys(disk).length <= MAX_ANSWERS ? disk : {};
      writeFile(file, JSON.stringify({ ...base, ...Object.fromEntries(added), [MARK]: HISTORY_FORMAT }));
      added.clear();
    },
  };
}
