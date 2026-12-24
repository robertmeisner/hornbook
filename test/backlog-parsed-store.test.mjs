// DH-1513: buildModel reuses what it computed for each unchanged task file and receipt, kept in the cache folder by blob id.
// DH-2332: a receipt the store knows is parsed only when its task's list is read, and the store is add-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir, PARSED_ADDED, parsedStore } from '../components/backlog/lib/cache.mjs';
import { buildModel } from '../components/backlog/lib/state.mjs';
import { readLedger } from '../components/backlog/lib/ledger.mjs';
import { bulkLedger, fixtures, git, receiptFile, run, taskFile, taskPath, tmp } from './backlog-helpers.mjs';

const blobId = (text) => { const b = Buffer.from(text); return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };
const ledger = (entries) => ({ files: new Map(entries), order: new Map(), blobs: new Map(entries.map(([p, c]) => [p, blobId(c)])) });
// The real store on the folder `dir`, with its gets that hit and its puts counted.
function counted(dir) {
  const store = parsedStore(dir);
  const c = { hits: 0, puts: 0, store };
  c.get = (blob, check) => { const e = store.get(blob, check); if (e !== undefined) c.hits++; return e; };
  c.put = (blob, entry) => { c.puts++; store.put(blob, entry); };
  return c;
}
// The store's files in `dir` (base and added, or a release's parsed.json), and the union of their entries.
const storeFiles = (dir) => fs.readdirSync(dir).filter((f) => /^parsed.*\.json$/.test(f)).sort();
const union = (dir) => Object.assign({}, ...storeFiles(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).entries));
const stored = (dir) => Object.keys(union(dir)).sort();
// The model with every receipt list read, so a deferred receipt is part of it.
const full = (model) => { for (const list of model.receipts.values()) assert.ok(Array.isArray(list)); return model; };

const VALID = [
  taskFile('DH-1'), taskFile('DH-2', { description: 'Another.' }),
  receiptFile('DH-1', 'draft', 'claude:coord', 1, { taskVersion: 'a'.repeat(64) }),
  receiptFile('DH-2', 'draft', 'claude:coord', 2, { taskVersion: 'b'.repeat(64) }),
];

test('a second build with the same store computes nothing and hits every task file and receipt', () => {
  const { files, order, blobs } = ledger(VALID);
  const file = tmp();
  const first = counted(file);
  buildModel(files, order, first, blobs);
  assert.deepEqual([first.puts, first.hits], [VALID.length, 0]);
  first.store.save(blobs.values());
  const second = counted(file);
  buildModel(files, order, second, blobs);
  assert.deepEqual([second.puts, second.hits], [0, VALID.length]);
  // The same store object, already holding the entries in memory, hits too.
  const again = { get: (b, ok) => { const e = first.store.get(b, ok); if (e !== undefined) again.hits++; return e; }, put: () => assert.fail('put on a warm store'), hits: 0 };
  buildModel(files, order, again, blobs);
  assert.equal(again.hits, VALID.length);
});

test('a warm store builds the model a build without a store builds; the odd files are recomputed, not stored', () => {
  const [, dupText] = taskFile('DH-1', { description: 'Same id, another file.' });
  const noId = ['tasks/no-id.md', taskFile('DH-9')[1].replace('id: DH-9\n', '')];
  const odd = [
    receiptFile('DH-1', 'grill', 'claude:rev', 3, {}, 'reviewer'), // missing taskVersion and findings: a receipt with problems
    receiptFile('DH-1', 'from-the-future', 'claude:coord', 4),
    noId,
    ['tasks/dh-1 - duplicate.md', dupText],
  ];
  const { files, order, blobs } = ledger([...VALID, ...odd]);
  const plain = buildModel(files, order);
  assert.ok(plain.errors.some((e) => e.includes('missing taskVersion')), plain.errors.join('\n'));
  assert.ok(plain.errors.some((e) => e.startsWith('duplicate id DH-1')), plain.errors.join('\n'));
  assert.equal(plain.taskErrors.length, 1);
  assert.equal(plain.newer.length, 1);

  const file = tmp();
  const cold = counted(file);
  assert.deepEqual(buildModel(files, order, cold, blobs), plain);
  cold.store.save(blobs.values());
  assert.deepEqual(stored(file), [...VALID, odd[0]].map(([p]) => blobs.get(p)).sort());

  const warm = counted(file);
  assert.deepEqual(full(buildModel(files, order, warm, blobs)), full(plain));
  assert.deepEqual([warm.hits, warm.puts], [VALID.length + 1, 0]);
});

test('an entry of the wrong shape is a miss, and a read adds only what it recomputed', () => {
  const { files, order, blobs } = ledger(VALID);
  const file = tmp();
  const plain = buildModel(files, order);
  const warm = parsedStore(file);
  buildModel(files, order, warm, blobs);
  warm.save(blobs.values());
  const entries = union(file);
  for (const f of storeFiles(file)) fs.rmSync(path.join(file, f));
  const wrong = { [blobs.get(VALID[0][0])]: { v: 5 }, [blobs.get(VALID[2][0])]: { h: 'x', p: 'none' }, ['f'.repeat(40)]: { h: 'a'.repeat(64), p: [], t: 'DH-1', y: 'draft' } };
  fs.writeFileSync(path.join(file, 'parsed-0.base.json'), JSON.stringify({ entries: { ...entries, ...wrong } }));
  const store = counted(file);
  assert.deepEqual(full(buildModel(files, order, store, blobs)), full(plain));
  assert.deepEqual([store.puts, store.hits], [2, 2]);
  // The two recomputed entries go to an added file; a merge, not this read, drops the blob no snapshot names.
  store.store.save(blobs.values());
  assert.deepEqual(stored(file), [...blobs.values(), 'f'.repeat(40)].sort());
});

test('a warm parsed store builds the same model and runs JSON.parse on no receipt text whose blob it holds', () => {
  const extra = receiptFile('DH-1', 'landing', 'claude:coord', 5, { commit: 'c'.repeat(40) });
  const { files, order, blobs } = ledger([...VALID, extra]);
  const plain = full(buildModel(files, order));
  const dir = tmp();
  const cold = parsedStore(dir);
  buildModel(files, order, cold, blobs);
  cold.save(blobs.values());
  const receiptTexts = new Set([...files].filter(([p]) => p.startsWith('receipts/')).map(([, text]) => text));
  const parsed = [];
  const parse = JSON.parse;
  JSON.parse = (text, ...rest) => { parsed.push(text); return parse(text, ...rest); };
  let warm;
  try {
    warm = buildModel(files, order, parsedStore(dir), blobs);
    assert.equal(parsed.filter((t) => receiptTexts.has(t)).length, 0, 'a known receipt was parsed by the build');
    // Reading one task's list parses that task's receipts alone.
    warm.receipts.get('DH-2');
    assert.deepEqual(parsed.filter((t) => receiptTexts.has(t)), [VALID[3][1]]);
  } finally { JSON.parse = parse; }
  assert.deepEqual(full(warm), plain);
  assert.deepEqual(warm.receipts.get('DH-1').map((r) => r.file), plain.receipts.get('DH-1').map((r) => r.file));
});

// Ledgers of VALID and one more receipt each, numbered from `from`.
const withReceipts = (...ns) => ledger([...VALID, ...ns.map((n) => receiptFile('DH-1', 'draft', 'claude:coord', 100 + n, { taskVersion: 'c'.repeat(64) }))]);
const read = (dir, { files, order, blobs }) => {
  const store = counted(dir);
  buildModel(files, order, store, blobs);
  return { store, save: () => store.store.save(blobs.values()) };
};

test('past the added-file limit a read merges: at most limit + 1 store files remain and the merged base holds only the blobs of the snapshot read', () => {
  const dir = tmp();
  for (let n = 1; n <= PARSED_ADDED; n++) {
    read(dir, withReceipts(n)).save();
    assert.equal(storeFiles(dir).length, n);
  }
  assert.ok(storeFiles(dir).every((f) => f.endsWith('.added.json')));
  const last = withReceipts(PARSED_ADDED + 1);
  read(dir, last).save();
  assert.ok(storeFiles(dir).length <= PARSED_ADDED + 1);
  assert.deepEqual(storeFiles(dir).map((f) => f.split('.').at(-2)), ['base']);
  assert.deepEqual(stored(dir), [...last.blobs.values()].sort());
  const again = read(dir, last);
  assert.deepEqual([again.store.puts, again.store.hits], [0, last.blobs.size]);
});

test('two stores on one folder that interleave adds and merges leave a later read hitting every entry of its snapshot', () => {
  const dir = tmp();
  for (let n = 1; n < PARSED_ADDED; n++) read(dir, withReceipts(...Array.from({ length: n }, (_, i) => i + 1))).save();
  const upTo = Array.from({ length: PARSED_ADDED - 1 }, (_, i) => i + 1);
  // Both read the same files; each adds its own receipt, so the folder passes the limit.
  const x = read(dir, withReceipts(...upTo, 50));
  const y = read(dir, withReceipts(...upTo, 51));
  y.save();
  x.save();
  assert.equal(storeFiles(dir).length, PARSED_ADDED + 1);
  // Both read past the limit and merge; the second removes files the first already removed and keeps the first's base.
  const x2 = read(dir, withReceipts(...upTo, 50, 51, 52));
  const y2 = read(dir, withReceipts(...upTo, 50, 51, 53));
  assert.deepEqual([x2.store.puts, y2.store.puts], [1, 1]);
  x2.save();
  y2.save();
  assert.deepEqual(storeFiles(dir).map((f) => f.split('.').at(-2)), ['base', 'base']);
  // An add after a merge another store made is kept too.
  const z = read(dir, withReceipts(...upTo, 50, 51, 52, 53, 54));
  z.save();
  const later = withReceipts(...upTo, 50, 51, 52, 53, 54);
  const last = read(dir, later);
  assert.deepEqual([last.store.puts, last.store.hits], [0, later.blobs.size]);
});

// --- through the task script ---

const ENV = { HB_FETCH_WINDOW: '0' };
const cacheRoot = (p) => path.join(commonDir(p), 'hb/cache');
// The version folder that holds the store's files.
const storeDir = (p) => {
  const found = fs.readdirSync(cacheRoot(p)).map((d) => path.join(cacheRoot(p), d)).filter((d) => storeFiles(d).length);
  assert.equal(found.length, 1, found.join(', '));
  return found[0];
};
// Each store file's inode and bytes.
const fileState = (dir) => Object.fromEntries(storeFiles(dir).map((f) => [f, { ino: fs.statSync(path.join(dir, f)).ino, bytes: fs.readFileSync(path.join(dir, f), 'utf8') }]));
const dropResults = (p) => {
  if (!fs.existsSync(cacheRoot(p))) return;
  for (const d of fs.readdirSync(cacheRoot(p))) for (const f of fs.readdirSync(path.join(cacheRoot(p), d))) if (/^result-/.test(f)) fs.rmSync(path.join(cacheRoot(p), d, f));
};
const status = (p) => { dropResults(p); const res = run(p, ['status', 'DH-1'], { env: ENV }); assert.equal(res.status, 0, res.stderr); return res.stdout; };
// The task file and receipt blobs of the ledger tip: what the store may hold.
const tipBlobs = (p) => readLedger(p, git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog')).files
  .filter(([name]) => /^(tasks\/[^/]+\.md|receipts\/[^/]+\/[^/]+\.json)$/.test(name)).map(([, blob]) => blob).sort();

test('status writes the store once, a warm status leaves it untouched, and a write stores only the changed blobs', () => {
  const { project } = fixtures.tasks(2);
  fs.rmSync(cacheRoot(project), { recursive: true, force: true });
  const out = status(project);
  const dir = storeDir(project);
  assert.deepEqual(stored(dir), tipBlobs(project));
  const files = fileState(dir);
  const mtimes = storeFiles(dir).map((f) => fs.statSync(path.join(dir, f)).mtimeMs);
  assert.equal(status(project), out);
  assert.deepEqual(fileState(dir), files);
  assert.deepEqual(storeFiles(dir).map((f) => fs.statSync(path.join(dir, f)).mtimeMs), mtimes);

  // Mark every stored entry: an entry the next build reuses keeps the mark, one it computes has none.
  for (const f of storeFiles(dir)) {
    const disk = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const e of Object.values(disk.entries)) e.old = true;
    fs.writeFileSync(path.join(dir, f), JSON.stringify(disk));
  }
  const before = new Set(tipBlobs(project));
  const res = run(project, ['new', 'Another task'], { as: 'claude:coord', env: ENV });
  assert.equal(res.status, 0, res.stderr);
  const after = status(project);
  const now = union(storeDir(project));
  assert.deepEqual(tipBlobs(project).filter((b) => !now[b]), []);
  const computed = Object.keys(now).filter((b) => !now[b].old).sort();
  assert.ok(computed.length > 0);
  assert.deepEqual(computed, tipBlobs(project).filter((b) => !before.has(b)));

  const damage = (fn) => () => { for (const f of storeFiles(dir)) fn(path.join(dir, f)); };
  for (const each of [damage((f) => fs.writeFileSync(f, '{not json')), damage((f) => fs.rmSync(f)), damage((f) => fs.writeFileSync(f, JSON.stringify({ entries: [1, 2] }))),
    damage((f) => fs.writeFileSync(f, JSON.stringify({ entries: Object.fromEntries(Object.keys(now).map((b) => [b, { v: 1, h: 2 }])) })))]) {
    each();
    assert.equal(status(project), after);
  }
});

test("an adding read leaves every existing store file's inode and bytes unchanged, and the next read hits its new entries", () => {
  const { project } = fixtures.tasks(2);
  fs.rmSync(cacheRoot(project), { recursive: true, force: true });
  status(project);
  const dir = storeDir(project);
  const files = fileState(dir);
  const res = run(project, ['new', 'Another task'], { as: 'claude:coord', env: ENV });
  assert.equal(res.status, 0, res.stderr);
  const out = status(project);
  const now = fileState(dir);
  for (const [f, was] of Object.entries(files)) assert.deepEqual(now[f], was, f);
  assert.ok(Object.keys(now).length > Object.keys(files).length, 'the read added a file');
  assert.deepEqual(tipBlobs(project).filter((b) => !union(dir)[b]), []);
  // The next read hits every entry, so it adds no file and changes none.
  assert.equal(status(project), out);
  assert.deepEqual(fileState(dir), now);
});

// DH-2715: the model of the backlog as a write would leave it takes what the write leaves alone from the store too.
test('a write parses no receipt of another task', () => {
  const { project } = fixtures.ready();
  bulkLedger(project, { tasks: 4, receipts: 30, appointed: 0, commits: 31 });
  const others = new Set(readLedger(project, git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog')).files
    .filter(([name]) => /^receipts\/DH-[2-4]\//.test(name)).map(([, , text]) => text));
  assert.equal(others.size, 30);
  const parse = JSON.parse;
  const note = (n) => {
    let parsed = 0;
    JSON.parse = (text, ...rest) => { if (others.has(text)) parsed++; return parse(text, ...rest); };
    let res;
    try { res = run(project, ['lesson', `Note ${n}`, '--task', 'DH-1'], { as: 'claude:coord', env: ENV }); } finally { JSON.parse = parse; }
    assert.equal(res.status, 0, res.stderr);
    return parsed;
  };
  assert.ok(note(1) >= 30, 'the first note fills the store');
  assert.deepEqual([note(2), note(3)], [0, 0]);
});

test('an edited READY task goes back to refining with a filled store', () => {
  const { project } = fixtures.ready();
  status(project);
  assert.deepEqual(tipBlobs(project).filter((b) => !union(storeDir(project))[b]), []);
  const card = taskPath(project, 'DH-1');
  const text = fs.readFileSync(card, 'utf8');
  assert.match(text, /^status: READY$/m);
  fs.writeFileSync(card, text.replace('Do DH-1.', 'Do DH-1 another way.'));
  const res = run(project, ['save', 'DH-1'], { as: 'claude:coord', env: ENV });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /DH-1 moved from READY to REFINING \(new task version\)/);
  assert.match(status(project), /^DH-1 REFINING$/m);
  assert.match(fs.readFileSync(card, 'utf8'), /^status: REFINING$/m);
});
