// Offline, read-only historical ledger replay for metrics (DH-1162).
// Pins the configured route's local ledger tip once per project, replays first-parent commits
// incrementally without writing refs or working files, and derives leaf stage stays,
// human decision waits, completions and explicit coverage gaps. Its writes are the git answers file that
// cache.mjs historyAnswers keeps between reads (DH-1671) and the finished replay cache.mjs keptReplay keeps (DH-1925).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NORMATIVE_SECTIONS, STATUSES, parseTask, parseYaml, sha256, taskVersion } from './format.mjs';
import { commonDir, historyAnswers, isId, keptReplay, paced } from './cache.mjs';
import { BRANCH } from './ledger.mjs';
import { SELECTION_RECORD } from './handover.mjs';
import { patchId as computePatchId } from './patch-id.mjs';
import { resolveWorkflowRoute, workflowConfig } from './remotes.mjs';
import {
  TYPES,
  countedReceipts,
  deriveTask,
  ended,
  linkTasks,
  receiptEntry,
  roleDefaults,
  taskDecisions,
  validateReceipt,
} from './state.mjs';

const NS_PER_MS = 1_000_000n;
const NS_PER_SEC = 1_000_000_000n;
const DATE_LIMIT = 8_640_000_000_000_000n * NS_PER_MS;
const UTC_MINUTE = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const ZONED_ISO = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const ORDINARY_MODES = new Set(['100644', '100755']);
const BLOB_CHUNK = 2000;
// How often a long replay is kept while it runs, and how long a catch-up takes before it is worth keeping (DH-2885).
const KEEP_EVERY_MS = 120_000;
const SLOW_MS = 10_000;

export const NONTERMINAL_STAGES = STATUSES.filter((s) => !ended(s));

function validCalendarDay(year, month, day) {
  if (!(month >= 1 && month <= 12 && day >= 1)) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lastDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= lastDay;
}

// Reliable creation time on a task: ordinary UTC minute stamp ("YYYY-MM-DD HH:MM") or a zone-qualified ISO timestamp.
// Date-only values lack time-of-day precision and return null.
export function parseReliableCreatedDate(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const min = UTC_MINUTE.exec(trimmed);
  if (min) {
    const [year, month, day, hour, minute, sec = 0] = min.slice(1).map((v) => Number(v ?? 0));
    if (!validCalendarDay(year, month, day)) return null;
    const ms = Date.UTC(year, month - 1, day, hour, minute, sec);
    const ns = BigInt(ms) * NS_PER_MS;
    return -DATE_LIMIT <= ns && ns <= DATE_LIMIT ? ns : null;
  }
  const iso = ZONED_ISO.exec(trimmed);
  if (iso) {
    const [year, month, day] = iso.slice(1, 4).map(Number);
    if (!validCalendarDay(year, month, day)) return null;
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
    const frac = (iso[7] ?? '').padEnd(9, '0');
    const ns = BigInt(ms) * NS_PER_MS + BigInt(frac.slice(3));
    return -DATE_LIMIT <= ns && ns <= DATE_LIMIT ? ns : null;
  }
  return null;
}

function offlineEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_TRACE')) env[key] = '0';
  }
  return {
    ...env,
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TRACE2: '0',
    GIT_TRACE2_EVENT: '0',
    GIT_TRACE2_PERF: '0',
    LC_ALL: 'C',
    LANG: 'C',
    LANGUAGE: 'C',
    ...extra,
  };
}

function offlineGit(cwd, args, { input, env, raw = false, bytes = false } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    input,
    encoding: bytes ? undefined : 'utf8',
    maxBuffer: 1 << 28,
    env: offlineEnv(env),
    windowsHide: true,
  });
  const ok = !res.error && res.status === 0;
  const out = bytes ? (res.stdout ?? Buffer.alloc(0)) : (res.stdout ?? '');
  return {
    ok,
    status: res.status,
    out: bytes || raw ? out : out.trim(),
    err: (res.stderr ?? '').toString().trim(),
  };
}

const isRelevantPath = (p) => (
  p === 'config.yml'
  || p === 'hb.json'
  || p.startsWith('hb.json/')
  || /^versions\/[0-9a-f]{64}\.json$/.test(p)
  || SELECTION_RECORD.test(p)
  || /^tasks\/[^/]+\.md$/.test(p)
  || /^receipts\/[^/]+\/[^/]+\.json$/.test(p)
);

function parseCommitLog(raw) {
  const commits = [];
  for (const record of raw.split('\x1e')) {
    if (!record) continue;
    const parts = record.split('\0');
    if (parts.length < 3) continue;
    const sha = parts[0].replace(/^\n+/, '');
    const sec = Number(parts[1]);
    if (!/^[0-9a-f]{40,64}$/.test(sha) || !Number.isFinite(sec)) continue;
    const parents = parts[2] ? parts[2].split(' ').filter(Boolean) : [];
    const changes = [];
    for (let i = 3; i + 1 < parts.length; i += 2) {
      const header = parts[i].replace(/^\n+/, '');
      const filePath = parts[i + 1];
      if (!header.startsWith(':') || !filePath) continue;
      if (!isRelevantPath(filePath)) continue;
      const fields = header.slice(1).split(' ');
      if (fields.length < 5) continue;
      const [, newMode, , newOid, status] = fields;
      changes.push({ path: filePath, mode: newMode, oid: newOid, status: status[0] });
    }
    commits.push({ sha, sec, parents, changes });
  }
  return commits;
}

// Read blobs strictly offline. If a chunk fails (for example, a missing promisor blob in a
// partial clone with GIT_NO_LAZY_FETCH=1), bisect the chunk so every readable blob still loads
// and each missing blob is recorded as a coverage gap.
function readBlobsOffline(repo, oids) {
  const texts = new Map();
  const utf8Valid = new Map();
  const missing = new Set();

  function loadChunk(list) {
    if (!list.length) return;
    const res = offlineGit(repo, ['cat-file', '--batch'], { input: `${list.join('\n')}\n`, bytes: true });
    if (!res.ok) {
      if (list.length === 1) {
        missing.add(list[0]);
        return;
      }
      const mid = list.length >> 1;
      loadChunk(list.slice(0, mid));
      loadChunk(list.slice(mid));
      return;
    }
    const buf = res.out;
    let pos = 0;
    for (const oid of list) {
      const nl = buf.indexOf(10, pos);
      if (nl < 0) { missing.add(oid); break; }
      const line = buf.subarray(pos, nl).toString('utf8');
      if (line.endsWith(' missing')) {
        missing.add(oid);
        pos = nl + 1;
        continue;
      }
      const parts = line.split(' ');
      const type = parts[1];
      const size = Number(parts[2]);
      if (type !== 'blob' || !Number.isSafeInteger(size) || size < 0 || nl + 1 + size >= buf.length) {
        missing.add(oid);
        pos = nl + 1;
        continue;
      }
      const bytes = buf.subarray(nl + 1, nl + 1 + size);
      const text = bytes.toString('utf8');
      texts.set(oid, text);
      utf8Valid.set(oid, Buffer.from(text, 'utf8').equals(bytes));
      pos = nl + 1 + size + 1;
    }
  }

  for (let i = 0; i < oids.length; i += BLOB_CHUNK) {
    loadChunk(oids.slice(i, i + BLOB_CHUNK));
  }
  return { texts, utf8Valid, missing };
}

const commitPresent = (repo, a) => offlineGit(repo, ['cat-file', '-e', `${a}^{commit}`]).ok;

// `disk` (cache.mjs historyAnswers) answers from earlier reads and is given every kept answer; it keeps only the stable kinds.
// `absent` holds the commits it found absent from the repository, those a kept replay found included: a question naming one
// of them gets the answer git's failure gives, without a git process (DH-2885).
function offlineAsker(repo, commitIndex, disk, known = []) {
  const store = new Map();
  const absent = new Set(known);
  const ask = (kind, a, b, query) => {
    const key = isId(a) && isId(b) ? `${kind}:${a}:${b}` : null;
    if (key && store.has(key)) return store.get(key);
    const saved = key ? disk.answer(key) : undefined;
    if (saved !== undefined) { store.set(key, saved); return saved; }
    if (key && (absent.has(a) || absent.has(b))) return kind === 'e' || kind === 'a' ? false : null;
    const { value, keep } = query();
    if (key && keep) { store.set(key, value); disk.remember(key, value); }
    return value;
  };
  return {
    store: { answer: (k) => store.get(k), remember: (k, v) => store.set(k, v) },
    absent,
    hasCommit: (a) => {
      if (!isId(a)) return false;
      if (commitIndex.has(a)) return true;
      return ask('e', a, a, () => {
        const value = commitPresent(repo, a);
        if (!value) absent.add(a);
        return { value, keep: true };
      });
    },
    isAncestor: (a, b) => {
      if (commitIndex.has(a) && commitIndex.has(b)) return commitIndex.get(a) <= commitIndex.get(b);
      return ask('a', a, b, () => {
        const res = offlineGit(repo, ['merge-base', '--is-ancestor', a, b]);
        return { value: res.ok, keep: res.status === 0 || res.status === 1 };
      });
    },
    mergeBase: (a, b) => ask('m', a, b, () => {
      const res = offlineGit(repo, ['merge-base', a, b]);
      return { value: res.ok ? res.out.trim() : null, keep: res.status === 0 || res.status === 1 };
    }),
    revCount: (a, b) => ask('c', a, b, () => {
      const res = offlineGit(repo, ['rev-list', '--count', `${a}..${b}`]);
      return { value: res.ok ? Number(res.out) : null, keep: true };
    }),
    firstParents: (a, b) => ask('f', a, b, () => {
      const res = offlineGit(repo, ['rev-list', '--first-parent', '--parents', `${a}..${b}`]);
      return { value: res.ok ? res.out.split('\n').filter(Boolean).map((l) => l.split(' ')) : null, keep: res.ok };
    }),
    patchId: (a, b) => ask('p', a, b, () => computePatchId(repo, a, b, offlineEnv())),
    contextPatchId: (a, b) => ask('q', a, b, () => computePatchId(repo, a, b, offlineEnv(), true)),
  };
}

// Binary search for the latest entry in `entries` with entry.idx <= targetIdx.
function latestAtOrBefore(entries, targetIdx) {
  if (!entries?.length) return null;
  let lo = 0;
  let hi = entries.length - 1;
  let found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid].idx <= targetIdx) {
      found = entries[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

const isHuman = (actorId) => typeof actorId === 'string' && actorId.startsWith('human:');

function evaluateDecisionQueues(model, task, derived, defaultsError) {
  const queues = taskDecisions(model, task, derived);
  if (!queues.length) return { humanWaiting: false, authorityGap: false };
  const roles = derived.roles;
  let humanWaiting = false;
  let authorityGap = false;
  for (const q of queues) {
    if (q.kind === 'po-approval') {
      const actors = roles?.po?.actors ?? [];
      if (!actors.length) authorityGap = true;
      else if (actors.every(isHuman)) humanWaiting = true;
    } else if (q.kind === 'acceptance') {
      const actors = roles?.owner?.actors ?? [];
      if (!actors.length || (!task.meta.owner && defaultsError)) authorityGap = true;
      else if (actors.every(isHuman)) humanWaiting = true;
    } else if (q.kind === 'owner-question') {
      const ownerActors = roles?.owner?.actors ?? [];
      const poActors = roles?.po?.actors ?? [];
      const settlers = [...ownerActors, ...poActors];
      if (settlers.some((id) => !isHuman(id))) {
        // An agent holds PO or owner (or delegation) and can settle this question.
      } else if (!settlers.length || (!task.meta.owner && defaultsError)) {
        authorityGap = true;
      } else {
        humanWaiting = true;
      }
    }
  }
  return { humanWaiting, authorityGap };
}

function emptyHistory(status, route = null, extra = {}) {
  return {
    coverage: {
      status,
      tip: null,
      route,
      commits: 0,
      incompleteHistory: false,
      missingObjects: 0,
      parseErrors: 0,
      branchFactGaps: 0,
      authorityGaps: 0,
      backwardTimestamps: 0,
      ...extra,
    },
    firstCommitAt: null,
    lastCommitAt: null,
    commits: [],
    completions: [],
    regressions: [],
    stageIntervals: [],
    waitIntervals: [],
    dataGapSpans: [],
    authorityGapSpans: [],
    branchGapSpans: [],
    backwardSpans: [],
    tipModel: null,
  };
}

// The task file and config.yml at a ledger commit, from the replay's logs.
function replayPoint(commitIndex, configTextLog, taskPointLog) {
  return {
    read(requests) {
      return requests.map((q) => {
        const idx = commitIndex.get(q.commit);
        if (idx === undefined) return { config: null, task: null, broken: false };
        const cfg = latestAtOrBefore(configTextLog, idx)?.text ?? null;
        const tEntry = latestAtOrBefore(taskPointLog.get(q.id), idx);
        return { config: cfg, task: tEntry?.task ?? null, broken: Boolean(tEntry?.broken) };
      });
    },
  };
}

// The tip model's fields that are data; the others are readers and caches a reused replay builds anew.
const MODEL_DATA = ['tasks', 'receipts', 'errors', 'taskErrors', 'newer', 'versions', 'versionRaw', 'handoverLists', 'config', 'hb', 'hbError', 'defaults',
  'parents', 'children', 'linkProblems', 'parentLoops'];
// The tip model with its readers and empty caches, as the replay builds it.
const tipModelOf = (data, ask, point, route) => ({
  ...data, ask, point, route, refs: new Map(), releaseClass: new Map(), pointLenient: true, pointState: { memo: new Map(), prefetched: true, receipts: data.receipts },
});

const LIB = path.dirname(fileURLToPath(import.meta.url));
let ownCode = null;
// The replay's code: every module beside this one, so a release that changes a replay rule never reuses an older replay.
const replayCode = () => (ownCode ??= sha256(fs.readdirSync(LIB).filter((f) => f.endsWith('.mjs')).sort()
  .map((f) => `${f}\0${sha256(fs.readFileSync(path.join(LIB, f)))}\n`).join('')));

// Whether every one of these commits is still missing here, asked in one git process.
function stillAbsent(project, ids) {
  if (!ids.length) return true;
  const res = offlineGit(project, ['cat-file', '--batch-check'], { input: ids.map((id) => `${id}^{commit}\n`).join('') });
  const lines = res.out.split('\n');
  return res.ok && lines.length === ids.length && lines.every((line) => line.endsWith(' missing'));
}

function reusable(project, saved, route) {
  return saved?.code === replayCode() && saved.route === route.alias && isId(saved.tip)
    && Array.isArray(saved.result?.commits) && saved.result.commits.at(-1)?.sha === saved.tip
    && saved.state?.trackers instanceof Map && saved.model?.tasks instanceof Map && saved.model.receipts instanceof Map
    && saved.taskPointLog instanceof Map && Array.isArray(saved.configTextLog)
    && Array.isArray(saved.absent) && saved.absent.every(isId) && stillAbsent(project, saved.absent);
}

// saveEvery: new git answers after which the answers file is saved, so a stopped read keeps what it asked.
// keepEvery: new ledger commits past the kept replay's tip after which the replay is written again; reads in between
// replay those commits in memory, so a read does not rewrite the large kept file each time the ledger moves (DH-2202).
// A catch-up that was slow is kept however few its commits. progress(read, total) tells how many commits are replayed.
export function readLedgerHistory(project, { saveEvery = 2000, keepEvery = 200, progress } = {}) {
  const common = commonDir(project);
  const answers = historyAnswers(common, saveEvery);
  try { return replayLedger(project, answers, keptReplay(common), keepEvery, progress); } finally { answers.save(); }
}

function replayLedger(project, answers, kept, keepEvery, progress) {
  const inRepo = offlineGit(project, ['rev-parse', '--git-common-dir']);
  if (!inRepo.ok || !inRepo.out) return emptyHistory('missing');

  let route;
  try {
    const config = workflowConfig(project, offlineGit);
    // A worktree that disagrees with the primary's route still reads the primary's route (DH-2224).
    if (config.manifestError && !config.routeMismatch) return emptyHistory('invalid');
    route = resolveWorkflowRoute(project, config, offlineGit);
  } catch {
    return emptyHistory('invalid');
  }

  const tipRes = offlineGit(project, ['rev-parse', '--verify', '--quiet', `${route.ref(BRANCH)}^{commit}`]);
  if (!tipRes.ok || !tipRes.out) return emptyHistory('missing', route.alias);
  const tip = tipRes.out;
  let saved = kept.read();
  if (!reusable(project, saved, route)) saved = null;
  const began = Date.now();
  if (saved?.tip === tip) {
    const { result, model, configTextLog, taskPointLog } = saved;
    const index = new Map(result.commits.map((c, idx) => [c.sha, idx]));
    return { ...result, tipModel: tipModelOf(model, offlineAsker(project, index, answers, saved.absent), replayPoint(index, configTextLog, taskPointLog), route) };
  }

  const log = (range) => offlineGit(project, [
    'log', '--first-parent', '--reverse', '--root', '--raw', '--no-renames', '--no-abbrev', '-z',
    '--format=%x1e%H%x00%ct%x00%P', range,
  ], { raw: true });
  let logRes = log(saved ? `${saved.tip}..${tip}` : tip);
  let commits = parseCommitLog(logRes.out);
  if (saved && (!logRes.ok || commits[0]?.parents[0] !== saved.tip || commits.at(-1)?.sha !== tip)) {
    saved = null;
    logRes = log(tip);
    commits = parseCommitLog(logRes.out);
  }
  if (!commits.length) return emptyHistory('invalid', route.alias, { tip, incompleteHistory: !logRes.ok });

  // Detect shallow/truncated history by checking the raw commit object of the oldest commit for any parent header.
  let incompleteHistory = saved?.result.coverage.incompleteHistory ?? !logRes.ok;
  if (!saved) {
    const oldestRaw = offlineGit(project, ['cat-file', '-p', commits[0].sha], { raw: true });
    if (!oldestRaw.ok) incompleteHistory = true;
    else {
      const headerEnd = oldestRaw.out.indexOf('\n\n');
      const headers = headerEnd >= 0 ? oldestRaw.out.slice(0, headerEnd) : oldestRaw.out;
      if (/^parent [0-9a-f]{40,64}$/m.test(headers)) incompleteHistory = true;
    }
  }

  // Collect all unique blob SHAs needed across the entire first-parent replay.
  const neededBlobs = new Set();
  for (const c of commits) {
    for (const ch of c.changes) {
      if (ch.status !== 'D' && ORDINARY_MODES.has(ch.mode) && isId(ch.oid)) {
        neededBlobs.add(ch.oid);
      }
    }
  }
  const { texts: blobTexts, utf8Valid, missing: missingBlobs } = readBlobsOffline(project, [...neededBlobs]);

  // Blob-level parse caches: identical task/receipt blobs across commits are never reparsed.
  const parsedTaskCache = new Map();
  const parsedReceiptCache = new Map();
  const parseTaskBlob = (oid) => {
    if (parsedTaskCache.has(oid)) return parsedTaskCache.get(oid);
    let res;
    try {
      const raw = blobTexts.get(oid);
      const task = parseTask(raw);
      if (!task.meta.id) throw new Error('no id');
      res = { ok: true, id: task.meta.id, raw, ...task, version: taskVersion(task) };
    } catch (e) {
      res = { ok: false, error: e.message };
    }
    parsedTaskCache.set(oid, res);
    return res;
  };
  const parseReceiptBlob = (oid) => {
    if (parsedReceiptCache.has(oid)) return parsedReceiptCache.get(oid);
    let res;
    try {
      const raw = blobTexts.get(oid);
      const data = JSON.parse(raw);
      if (typeof data.type === 'string' && /^[a-z][a-z-]*$/.test(data.type) && !TYPES.has(data.type)) {
        res = { ok: true, newer: true };
      } else {
        const problems = validateReceipt(data);
        res = {
          ok: true,
          newer: false,
          problems,
          data,
          hash: sha256(raw),
        };
      }
    } catch (e) {
      res = { ok: false, error: e.message };
    }
    parsedReceiptCache.set(oid, res);
    return res;
  };

  // Incremental model state.
  const previous = saved?.result ?? emptyHistory('readable');
  const state = saved?.state ?? {};
  const commitTimes = previous.commits;
  const offset = commitTimes.length;
  const commitIndex = new Map(commitTimes.map((c, idx) => [c.sha, idx]));
  commits.forEach((c, idx) => commitIndex.set(c.sha, offset + idx));
  const ask = offlineAsker(project, commitIndex, answers, saved?.absent);
  const { configTextLog = [], taskPointLog = new Map() } = saved ?? {};
  const point = replayPoint(commitIndex, configTextLog, taskPointLog);

  const { tasks = new Map(), receipts = new Map(), versions = new Set(), versionRaw = new Map(), handoverLists = new Map() } = saved?.model ?? {};
  let { config = {}, defaults = {}, hb = {}, hbError = null } = saved?.model ?? {};
  const { fileToTaskId = new Map(), fileToReceipt = new Map(), receiptOrder = new Map(),
    versionUsers = new Map(), hbSubPaths = new Set(), brokenPaths = new Set(),
    prevStage = new Map(), trackers = new Map() } = state;
  let { nextReceiptIndex = 0, configText = '', defaultsError = false, openDataGapStart = null } = state;

  // versionUsers: the tasks whose receipts name a hash, a version snapshot's or a handover's stored task list.
  const trackReceiptVersions = (taskId, data) => {
    for (const v of [data.from, data.to, data.taskVersion, data.selection?.list]) {
      if (typeof v === 'string' && v.length === 64) {
        let set = versionUsers.get(v);
        if (!set) { set = new Set(); versionUsers.set(v, set); }
        set.add(taskId);
      }
    }
  };
  // Ordinal-only edits leave the existing sibling order intact until links change.
  let links = saved?.model ?? linkTasks(tasks);
  let reverseDeps = new Map();

  const rebuildReverseDeps = () => {
    const next = new Map();
    for (const [id, t] of tasks) {
      for (const dep of t.meta.dependencies ?? []) {
        let set = next.get(dep);
        if (!set) { set = new Set(); next.set(dep, set); }
        set.add(id);
      }
    }
    reverseDeps = next;
  };

  // The replay marks an unreadable task file or receipt as a data gap; deriving a snapshot must not abort the report,
  // so a historical point read leaves missing owner evidence unknown instead of throwing (pointLenient).
  const model = tipModelOf({
    tasks,
    receipts,
    errors: [],
    taskErrors: [],
    newer: [],
    versions,
    versionRaw,
    handoverLists,
    config,
    hb,
    hbError,
    defaults,
    parents: links.parents,
    children: links.children,
    linkProblems: links.linkProblems,
    parentLoops: links.parentLoops,
  }, ask, point, route);

  const memo = new Map();
  if (saved) rebuildReverseDeps();
  const { completions, regressions, stageIntervals, waitIntervals, dataGapSpans,
    authorityGapSpans, branchGapSpans, backwardSpans } = previous;
  // The final snapshot appends open spans. Their trackers carry the starts into the next commit.
  for (const list of [stageIntervals, waitIntervals]) while (list.at(-1)?.end === null) list.pop();
  for (const list of [dataGapSpans, authorityGapSpans, branchGapSpans]) while (list.at(-1)?.[1] === null) list.pop();
  let { parseErrors, branchFactGaps, authorityGaps, backwardTimestamps } = previous.coverage;
  let prevAt = previous.lastCommitAt;

  const getTracker = (id) => {
    let tr = trackers.get(id);
    if (!tr) {
      tr = {
        seenLeaf: false,
        isImport: false,
        leadStart: null,
        cycleStart: null,
        completed: false,
        everDone: false,
        currentStage: null,
        openStage: null,
        openStageStart: null,
        openWait: false,
        openWaitStart: null,
        openAuthorityGap: false,
        openAuthorityGapStart: null,
        openBranchGap: false,
        openBranchGapStart: null,
      };
      trackers.set(id, tr);
    }
    return tr;
  };

  const closeLeafIntervals = (id, tr, at) => {
    if (tr.openStage !== null) {
      if (at > tr.openStageStart) stageIntervals.push({ task: id, stage: tr.openStage, start: tr.openStageStart, end: at });
      tr.openStage = null;
      tr.openStageStart = null;
    }
    if (tr.openWait) {
      if (at > tr.openWaitStart) waitIntervals.push({ task: id, start: tr.openWaitStart, end: at });
      tr.openWait = false;
      tr.openWaitStart = null;
    }
    if (tr.openAuthorityGap) {
      if (at > tr.openAuthorityGapStart) authorityGapSpans.push([tr.openAuthorityGapStart, at]);
      tr.openAuthorityGap = false;
      tr.openAuthorityGapStart = null;
    }
    if (tr.openBranchGap) {
      if (at > tr.openBranchGapStart) branchGapSpans.push([tr.openBranchGapStart, at]);
      tr.openBranchGap = false;
      tr.openBranchGapStart = null;
    }
  };

  const pushPointTask = (id, idx, taskObj, broken = false) => {
    let log = taskPointLog.get(id);
    if (!log) { log = []; taskPointLog.set(id, log); }
    const last = log[log.length - 1];
    if (last && last.idx === idx) { last.task = taskObj; last.broken = broken; return; }
    if (last && last.task === taskObj && last.broken === broken) return;
    log.push({ idx, task: taskObj, broken });
  };

  const clearReleaseClassFor = (taskId) => {
    const list = receipts.get(taskId);
    if (!list) return;
    for (const r of list) if (r.type === 'release') model.releaseClass.delete(r.file);
  };

  const removeReceiptAt = (filePath) => {
    const prev = fileToReceipt.get(filePath);
    if (!prev) return null;
    fileToReceipt.delete(filePath);
    const list = receipts.get(prev.taskId);
    if (list) {
      const idx = list.findIndex((r) => r.file === filePath);
      if (idx >= 0) list.splice(idx, 1);
      if (!list.length) receipts.delete(prev.taskId);
    }
    return prev.taskId;
  };

  const upsertReceipt = (filePath, data, hash, orderPos) => {
    const prevTask = removeReceiptAt(filePath);
    const entry = receiptEntry(data, filePath, orderPos, hash);
    let list = receipts.get(data.task);
    if (!list) { list = []; receipts.set(data.task, list); }
    // Keep sorted by receipt order (almost always appended at the end).
    if (!list.length || list[list.length - 1].order <= entry.order) list.push(entry);
    else {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].order <= entry.order) lo = mid + 1;
        else hi = mid;
      }
      list.splice(lo, 0, entry);
    }
    fileToReceipt.set(filePath, { taskId: data.task, entry });
    return [prevTask, data.task];
  };

  // The history up to the last replayed commit. Open-ended intervals continue from their start through any later window or
  // cutoff; they join copies, so the replay can go on after it.
  const historyNow = () => {
    const open = { stage: [], wait: [], authority: [], branch: [] };
    for (const [id, tr] of trackers) {
      if (tr.openStage !== null) open.stage.push({ task: id, stage: tr.openStage, start: tr.openStageStart, end: null });
      if (tr.openWait) open.wait.push({ task: id, start: tr.openWaitStart, end: null });
      if (tr.openAuthorityGap) open.authority.push([tr.openAuthorityGapStart, null]);
      if (tr.openBranchGap) open.branch.push([tr.openBranchGapStart, null]);
    }
    return {
      coverage: {
        status: 'readable',
        tip: commitTimes.at(-1).sha,
        route: route.alias,
        commits: commitTimes.length,
        incompleteHistory,
        missingObjects: missingBlobs.size,
        parseErrors,
        branchFactGaps,
        authorityGaps,
        backwardTimestamps,
      },
      firstCommitAt: commitTimes[0].at,
      lastCommitAt: commitTimes.at(-1).at,
      commits: commitTimes,
      completions,
      regressions,
      stageIntervals: [...stageIntervals, ...open.stage],
      waitIntervals: [...waitIntervals, ...open.wait],
      dataGapSpans: openDataGapStart === null ? dataGapSpans : [...dataGapSpans, [openDataGapStart, null]],
      authorityGapSpans: [...authorityGapSpans, ...open.authority],
      branchGapSpans: [...branchGapSpans, ...open.branch],
      backwardSpans,
    };
  };
  // The point log keeps of each task file what a point read uses: its fields and normative sections.
  const pointTask = (t) => t && { meta: t.meta, sections: Object.fromEntries(NORMATIVE_SECTIONS.map((k) => [k, t.sections[k]])) };
  const keep = (result) => kept.keep({
    code: replayCode(),
    tip: result.coverage.tip,
    route: route.alias,
    absent: [...ask.absent],
    state: { fileToTaskId, fileToReceipt, receiptOrder, nextReceiptIndex, versionUsers, hbSubPaths,
      brokenPaths, prevStage, trackers, configText, defaultsError, openDataGapStart },
    result,
    model: Object.fromEntries(MODEL_DATA.map((k) => [k, model[k]])),
    configTextLog,
    taskPointLog: new Map([...taskPointLog].map(([id, log]) => [id, log.map((e) => ({ ...e, task: pointTask(e.task) }))])),
  });
  // A replay that could not read the whole log or every blob is not kept: a later read may read more.
  const keepable = logRes.ok && !missingBlobs.size;
  // A long replay is kept on its way too, so a stopped one goes on from there (DH-2885).
  const keepNow = paced(KEEP_EVERY_MS, () => keep(historyNow()));

  for (const c of commits) {
    const i = commitTimes.length;
    progress?.(i - offset, commits.length);
    if (keepable && i > offset) keepNow();
    const rawAt = BigInt(c.sec) * NS_PER_SEC;
    let at = rawAt;
    if (prevAt !== null && rawAt < prevAt) {
      backwardTimestamps += 1;
      backwardSpans.push([rawAt, prevAt]);
      at = prevAt;
    }
    prevAt = at;
    commitTimes.push({ sha: c.sha, rawAt, at });

    let globalDirty = false;
    let linksDirty = false;
    const dirtyTasks = new Set();
    const removedTasks = new Set();

    for (const ch of c.changes) {
      const p = ch.path;
      brokenPaths.delete(p);
      if (p === 'config.yml') {
        globalDirty = true;
        if (ch.status === 'D') {
          configText = '';
          config = {};
          defaults = {};
          defaultsError = false;
          configTextLog.push({ idx: i, text: null });
        } else if (!ORDINARY_MODES.has(ch.mode) || missingBlobs.has(ch.oid)) {
          brokenPaths.add(p);
          defaults = {};
          defaultsError = true;
          configTextLog.push({ idx: i, text: null });
        } else {
          configText = blobTexts.get(ch.oid) ?? '';
          configTextLog.push({ idx: i, text: configText });
          try {
            config = parseYaml(configText.replace(/\r\n/g, '\n'));
          } catch {
            parseErrors += 1;
            brokenPaths.add(p);
            config = {};
          }
          try {
            defaults = roleDefaults(new Map([['config.yml', configText]]));
            defaultsError = false;
          } catch {
            parseErrors += 1;
            brokenPaths.add(p);
            defaults = {};
            defaultsError = true;
          }
        }
        model.config = config;
        model.defaults = defaults;
      } else if (p === 'hb.json' || p.startsWith('hb.json/')) {
        globalDirty = true;
        if (p.startsWith('hb.json/')) {
          if (ch.status === 'D') hbSubPaths.delete(p);
          else hbSubPaths.add(p);
          hbError = hbSubPaths.size ? 'hb.json must be a file containing an object' : null;
          if (hbError) { parseErrors += 1; brokenPaths.add('hb.json'); hb = {}; }
          else brokenPaths.delete('hb.json');
        } else if (ch.status === 'D') {
          hb = {};
          hbError = hbSubPaths.size ? 'hb.json must be a file containing an object' : null;
        } else if (!ORDINARY_MODES.has(ch.mode) || missingBlobs.has(ch.oid) || !utf8Valid.get(ch.oid)) {
          brokenPaths.add(p);
          hb = {};
          hbError = 'hb.json: unreadable blob';
        } else {
          try {
            const value = JSON.parse(blobTexts.get(ch.oid));
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('must contain an object');
            hb = value;
            hbError = hbSubPaths.size ? 'hb.json must be a file containing an object' : null;
          } catch (e) {
            parseErrors += 1;
            brokenPaths.add(p);
            hb = {};
            hbError = `hb.json: ${e.message}`;
          }
        }
        model.hb = hb;
        model.hbError = hbError;
      } else if (/^versions\/[0-9a-f]{64}\.json$/.test(p)) {
        const ver = p.slice(9, -5);
        if (ch.status === 'D') {
          versions.delete(ver);
          versionRaw.delete(ver);
        } else if (!ORDINARY_MODES.has(ch.mode) || missingBlobs.has(ch.oid)) {
          brokenPaths.add(p);
          versions.delete(ver);
          versionRaw.delete(ver);
        } else {
          versions.add(ver);
          versionRaw.set(ver, blobTexts.get(ch.oid));
        }
        model.versionValues?.delete(ver);
        const users = versionUsers.get(ver);
        if (users) for (const tid of users) dirtyTasks.add(tid);
      } else if (SELECTION_RECORD.test(p)) {
        // A handover's stored task list (DH-2140), kept as versionRaw is so a list from an earlier commit still resolves.
        const hash = p.slice(20, -5);
        if (ch.status === 'D') handoverLists.delete(hash);
        else if (!ORDINARY_MODES.has(ch.mode) || missingBlobs.has(ch.oid)) {
          brokenPaths.add(p);
          handoverLists.delete(hash);
        } else handoverLists.set(hash, blobTexts.get(ch.oid));
        const users = versionUsers.get(hash);
        if (users) for (const tid of users) dirtyTasks.add(tid);
      } else if (/^tasks\/[^/]+\.md$/.test(p)) {
        const prevId = fileToTaskId.get(p);
        if (ch.status === 'D') {
          fileToTaskId.delete(p);
          if (prevId && tasks.get(prevId)?.file === p) {
            tasks.delete(prevId);
            removedTasks.add(prevId);
            dirtyTasks.add(prevId);
            linksDirty = true;
            pushPointTask(prevId, i, null, false);
          }
        } else if (!ORDINARY_MODES.has(ch.mode) || missingBlobs.has(ch.oid)) {
          brokenPaths.add(p);
          if (prevId) {
            dirtyTasks.add(prevId);
            pushPointTask(prevId, i, null, true);
          }
        } else {
          const parsed = parseTaskBlob(ch.oid);
          if (!parsed.ok) {
            parseErrors += 1;
            brokenPaths.add(p);
            if (prevId) {
              dirtyTasks.add(prevId);
              pushPointTask(prevId, i, null, true);
            }
          } else {
            const id = parsed.id;
            const prevTask = tasks.get(id);
            if (prevId && prevId !== id && tasks.get(prevId)?.file === p) {
              tasks.delete(prevId);
              removedTasks.add(prevId);
              dirtyTasks.add(prevId);
              linksDirty = true;
              pushPointTask(prevId, i, null, false);
            }
            const entry = {
              id,
              file: p,
              raw: parsed.raw,
              meta: parsed.meta,
              sections: parsed.sections,
              body: parsed.body,
              version: parsed.version,
            };
            tasks.set(id, entry);
            fileToTaskId.set(p, id);
            dirtyTasks.add(id);
            pushPointTask(id, i, entry, false);
            const prevParent = String(prevTask?.meta.parent_task_id ?? '').trim();
            const nextParent = String(entry.meta.parent_task_id ?? '').trim();
            const prevDeps = (prevTask?.meta.dependencies ?? []).join('\0');
            const nextDeps = (entry.meta.dependencies ?? []).join('\0');
            if (!prevTask || prevParent !== nextParent || prevDeps !== nextDeps) {
              linksDirty = true;
            }
          }
        }
      } else if (/^receipts\/[^/]+\/[^/]+\.json$/.test(p)) {
        if (ch.status === 'D') {
          const affected = removeReceiptAt(p);
          if (affected === '*') globalDirty = true;
          else if (affected) dirtyTasks.add(affected);
        } else if (!ORDINARY_MODES.has(ch.mode) || missingBlobs.has(ch.oid)) {
          brokenPaths.add(p);
          const dirTask = p.split('/')[1];
          if (dirTask === '*') globalDirty = true;
          else if (dirTask) dirtyTasks.add(dirTask);
        } else {
          if (ch.status === 'A' || !receiptOrder.has(p)) {
            receiptOrder.set(p, { index: nextReceiptIndex++, commit: c.sha });
          }
          const parsed = parseReceiptBlob(ch.oid);
          if (!parsed.ok) {
            parseErrors += 1;
            brokenPaths.add(p);
            const dirTask = p.split('/')[1];
            if (dirTask === '*') globalDirty = true;
            else if (dirTask) dirtyTasks.add(dirTask);
          } else if (!parsed.newer) {
            if (parsed.problems.length) {
              parseErrors += 1;
              brokenPaths.add(p);
            }
            const [prevTask, nextTask] = upsertReceipt(p, parsed.data, parsed.hash, receiptOrder.get(p));
            if (nextTask && nextTask !== '*') trackReceiptVersions(nextTask, parsed.data);
            for (const tid of [prevTask, nextTask]) {
              if (!tid) continue;
              if (tid === '*') globalDirty = true;
              else dirtyTasks.add(tid);
            }
          }
        }
      }
    }

    // Track data-gap spans across commits while any path remains missing or malformed.
    const commitHasDataGap = brokenPaths.size > 0;
    if (commitHasDataGap && openDataGapStart === null) openDataGapStart = at;
    else if (!commitHasDataGap && openDataGapStart !== null) {
      if (at > openDataGapStart) dataGapSpans.push([openDataGapStart, at]);
      openDataGapStart = null;
    }

    if (linksDirty) {
      const oldParents = model.parents;
      const oldChildren = model.children;
      const oldLoops = model.parentLoops;
      links = linkTasks(tasks);
      model.parents = links.parents;
      model.children = links.children;
      model.linkProblems = links.linkProblems;
      model.parentLoops = links.parentLoops;
      rebuildReverseDeps();
      for (const id of new Set([
        ...oldParents.keys(), ...links.parents.keys(),
        ...oldChildren.keys(), ...links.children.keys(),
        ...oldLoops.keys(), ...links.parentLoops.keys(),
      ])) {
        const hadKids = oldChildren.has(id);
        const hasKids = links.children.has(id);
        const oldKidKey = (oldChildren.get(id) ?? []).join('\0');
        const newKidKey = (links.children.get(id) ?? []).join('\0');
        if (hadKids !== hasKids || oldKidKey !== newKidKey
          || oldParents.get(id) !== links.parents.get(id)
          || oldLoops.get(id) !== links.parentLoops.get(id)) {
          dirtyTasks.add(id);
        }
      }
    }

    if (!globalDirty && !dirtyTasks.size && !removedTasks.size) continue;

    // Close intervals for any removed task.
    for (const id of removedTasks) {
      if (!tasks.has(id)) {
        const tr = trackers.get(id);
        if (tr) closeLeafIntervals(id, tr, at);
        memo.delete(id);
        prevStage.delete(id);
      }
    }

    // Build derivation worklist (with reverse-dependency and parent stage-change propagation).
    const queue = [];
    const queued = new Set();
    const enqueue = (id) => {
      if (!tasks.has(id) || queued.has(id)) return;
      queued.add(id);
      queue.push(id);
    };

    if (globalDirty) {
      memo.clear();
      model.releaseClass.clear();
      model.pointState.memo.clear();
      for (const id of tasks.keys()) enqueue(id);
    } else {
      for (const id of dirtyTasks) {
        if (!tasks.has(id)) continue;
        memo.delete(id);
        clearReleaseClassFor(id);
        enqueue(id);
      }
    }

    const derivedThisCommit = new Set();
    for (let qi = 0; qi < queue.length; qi += 1) {
      const id = queue[qi];
      memo.delete(id);
      const d = deriveTask(model, id, { repo: project, memo, stack: new Set(), historical: true });
      derivedThisCommit.add(id);
      const beforeStage = prevStage.get(id);
      if (beforeStage !== d.stage) {
        prevStage.set(id, d.stage);
        const parentId = model.parents.get(id);
        if (parentId) {
          memo.delete(parentId);
          enqueue(parentId);
        }
        const dependents = reverseDeps.get(id);
        if (dependents) {
          for (const depId of dependents) {
            memo.delete(depId);
            enqueue(depId);
          }
        }
      }
    }

    // Update leaf observations for every task affected at this commit.
    for (const id of derivedThisCommit) {
      const t = tasks.get(id);
      const d = memo.get(id);
      if (!t || !d) continue;
      const tr = getTracker(id);

      // Once linked as a parent, its derived rollup contributes no further observations.
      if (model.children.has(id)) {
        closeLeafIntervals(id, tr, at);
        tr.currentStage = d.stage;
        continue;
      }

      if (!tr.seenLeaf) {
        tr.seenLeaf = true;
        const { legacy } = countedReceipts(model, id);
        tr.isImport = Boolean(legacy);
        tr.leadStart = tr.isImport ? null : parseReliableCreatedDate(t.meta.created_date);
        // A task already at DONE when first seen (imported at DONE or first commit of retained history)
        // supplies a snapshot and seeds completion deduplication without adding a dated completion.
        if (d.stage === 'DONE') {
          tr.completed = true;
          tr.everDone = true;
        }
      }

      // First counted PO approval that makes READY observable starts cycle time.
      if (tr.cycleStart === null && !tr.completed) {
        const readyGate = d.gates.find((g) => g.into === 'READY');
        if (readyGate?.ok && !readyGate.legacy && !readyGate.direct && !(i === 0 && incompleteHistory)) {
          tr.cycleStart = at;
        }
      }

      // First evidenced DONE transition per task over retained history.
      if (d.stage === 'DONE' && !tr.completed) {
        tr.completed = true;
        tr.everDone = true;
        const leadMs = tr.leadStart !== null && at >= tr.leadStart ? Number(at - tr.leadStart) / 1e6 : null;
        const cycleMs = tr.cycleStart !== null && at >= tr.cycleStart ? Number(at - tr.cycleStart) / 1e6 : null;
        completions.push({
          task: id,
          at,
          commit: c.sha,
          leadMs,
          cycleMs,
          hasGap: Boolean(d.historicalGaps?.length),
        });
      } else if (tr.everDone && !ended(d.stage) && tr.currentStage === 'DONE') {
        regressions.push({ task: id, at, commit: c.sha, toStage: d.stage });
      }

      // Nonterminal stage stay intervals.
      const nextStage = ended(d.stage) ? null : d.stage;
      if (nextStage !== tr.openStage) {
        if (tr.openStage !== null && at > tr.openStageStart) {
          stageIntervals.push({ task: id, stage: tr.openStage, start: tr.openStageStart, end: at });
        }
        tr.openStage = nextStage;
        tr.openStageStart = nextStage !== null ? at : null;
      }

      // Unioned human decision wait intervals and missing-authority gaps.
      const { humanWaiting, authorityGap } = evaluateDecisionQueues(model, t, d, defaultsError);
      if (humanWaiting !== tr.openWait) {
        if (tr.openWait && at > tr.openWaitStart) {
          waitIntervals.push({ task: id, start: tr.openWaitStart, end: at });
        }
        tr.openWait = humanWaiting;
        tr.openWaitStart = humanWaiting ? at : null;
      }
      if (authorityGap !== tr.openAuthorityGap) {
        if (tr.openAuthorityGap && at > tr.openAuthorityGapStart) {
          authorityGapSpans.push([tr.openAuthorityGapStart, at]);
        }
        if (authorityGap) authorityGaps += 1;
        tr.openAuthorityGap = authorityGap;
        tr.openAuthorityGapStart = authorityGap ? at : null;
      }

      // Historical branch-fact gaps.
      const hasBranchGap = Boolean(d.historicalGaps?.length);
      if (hasBranchGap !== tr.openBranchGap) {
        if (tr.openBranchGap && at > tr.openBranchGapStart) {
          branchGapSpans.push([tr.openBranchGapStart, at]);
        }
        if (hasBranchGap) branchFactGaps += 1;
        tr.openBranchGap = hasBranchGap;
        tr.openBranchGapStart = hasBranchGap ? at : null;
      }

      tr.currentStage = d.stage;
    }
  }

  progress?.(commits.length, commits.length);
  const result = historyNow();
  if (keepable && (!saved || commits.length >= keepEvery || Date.now() - began > SLOW_MS)) keep(result);
  return { ...result, tipModel: model };
}
