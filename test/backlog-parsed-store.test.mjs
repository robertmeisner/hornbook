// DH-1513: buildModel reuses the parsed form of each unchanged task file and receipt, kept in the cache folder by blob id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir, parsedStore } from '../components/backlog/lib/cache.mjs';
import { buildModel } from '../components/backlog/lib/state.mjs';
import { readLedger } from '../components/backlog/lib/ledger.mjs';
import { fixtures, git, receiptFile, run, taskFile, tmp } from './backlog-helpers.mjs';

const blobId = (text) => { const b = Buffer.from(text); return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };
const ledger = (entries) => ({ files: new Map(entries), order: new Map(), blobs: new Map(entries.map(([p, c]) => [p, blobId(c)])) });
// The real store, with its gets that hit and its puts counted.
function counted(file) {
  const store = parsedStore(file);
  const c = { hits: 0, puts: 0, store };
  c.get = (blob, check) => { const e = store.get(blob, check); if (e !== undefined) c.hits++; return e; };
  c.put = (blob, entry) => { c.puts++; store.put(blob, entry); };
  return c;
}
const stored = (file) => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).entries).sort();

const VALID = [
  taskFile('DH-1'), taskFile('DH-2', { description: 'Another.' }),
  receiptFile('DH-1', 'draft', 'claude:coord', 1, { taskVersion: 'a'.repeat(64) }),
  receiptFile('DH-2', 'draft', 'claude:coord', 2, { taskVersion: 'b'.repeat(64) }),
];

test('a second build with the same store computes nothing and hits every task file and receipt', () => {
  const { files, order, blobs } = ledger(VALID);
  const file = path.join(tmp(), 'parsed.json');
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

  const file = path.join(tmp(), 'parsed.json');
  const cold = counted(file);
  assert.deepEqual(buildModel(files, order, cold, blobs), plain);
  cold.store.save(blobs.values());
  assert.deepEqual(stored(file), [...VALID, odd[0]].map(([p]) => blobs.get(p)).sort());

  const warm = counted(file);
  assert.deepEqual(buildModel(files, order, warm, blobs), plain);
  assert.deepEqual([warm.hits, warm.puts], [VALID.length + 1, 0]);
});

test('an entry of the wrong shape is a miss, and the store keeps only the blobs of the snapshot saved', () => {
  const { files, order, blobs } = ledger(VALID);
  const file = path.join(tmp(), 'parsed.json');
  const plain = buildModel(files, order);
  const warm = parsedStore(file);
  buildModel(files, order, warm, blobs);
  warm.save(blobs.values());
  const { entries } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const wrong = { [blobs.get(VALID[0][0])]: { v: 5 }, [blobs.get(VALID[2][0])]: { h: 'x', p: 'none' }, ['f'.repeat(40)]: { h: 'a'.repeat(64), p: [] } };
  fs.writeFileSync(file, JSON.stringify({ entries: { ...entries, ...wrong } }));
  const store = counted(file);
  assert.deepEqual(buildModel(files, order, store, blobs), plain);
  assert.deepEqual([store.puts, store.hits], [2, 2]);
  store.store.save(blobs.values());
  assert.deepEqual(stored(file), [...blobs.values()].sort());
});

// --- through the task script ---

const ENV = { HB_FETCH_WINDOW: '0' };
const cacheRoot = (p) => path.join(commonDir(p), 'hb/cache');
const storeFile = (p) => {
  const found = fs.readdirSync(cacheRoot(p)).map((d) => path.join(cacheRoot(p), d, 'parsed.json')).filter((f) => fs.existsSync(f));
  assert.equal(found.length, 1, found.join(', '));
  return found[0];
};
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
  const file = storeFile(project);
  assert.deepEqual(stored(file), tipBlobs(project));
  const bytes = fs.readFileSync(file);
  const { mtimeMs } = fs.statSync(file);
  assert.equal(status(project), out);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(fs.statSync(file).mtimeMs, mtimeMs);

  // Mark every stored entry: an entry the next build reuses keeps the mark, one it computes has none.
  const disk = JSON.parse(bytes);
  for (const e of Object.values(disk.entries)) e.old = true;
  fs.writeFileSync(file, JSON.stringify(disk));
  const before = new Set(tipBlobs(project));
  const res = run(project, ['new', 'Another task'], { as: 'claude:coord', env: ENV });
  assert.equal(res.status, 0, res.stderr);
  const after = status(project);
  const now = JSON.parse(fs.readFileSync(storeFile(project), 'utf8')).entries;
  assert.deepEqual(Object.keys(now).sort(), tipBlobs(project));
  const computed = Object.keys(now).filter((b) => !now[b].old).sort();
  assert.ok(computed.length > 0);
  assert.deepEqual(computed, tipBlobs(project).filter((b) => !before.has(b)));

  for (const damage of [() => fs.writeFileSync(file, '{not json'), () => fs.rmSync(file), () => fs.writeFileSync(file, JSON.stringify({ entries: [1, 2] })),
    () => fs.writeFileSync(file, JSON.stringify({ entries: Object.fromEntries(Object.keys(now).map((b) => [b, { v: 1, h: 2 }])) }))]) {
    damage();
    assert.equal(status(project), after);
  }
});
