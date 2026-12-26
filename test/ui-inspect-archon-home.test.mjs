// DH-2358: the Workflows view reads a finished run from the Archon home the project's run journal records for it, when the
// page itself runs under another home, and Inspect names why it cannot read a run. Synthetic runs in scratch Archon homes
// under the test temporary folder, served by a page against a stub console. No model call and no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { openUi } from '../src/ui.mjs';
import { spawnScript } from '../src/ui-reads.mjs';
import { EventEmitter, T0, box, install, iso, optionsFor, output, page, pageUrl, stubArchon, until } from './ui-workflow-helpers.mjs';

const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FLOW = ['prepare', 'implement', 'review'];
const writeJson = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); };

// A finished run's artifacts in the workspace `ws`, whose source links to `checkout`.
function run(ws, checkout, id) {
  if (checkout && !fs.existsSync(path.join(ws, 'source'))) { fs.mkdirSync(ws, { recursive: true }); fs.symlinkSync(checkout, path.join(ws, 'source')); }
  const art = path.join(ws, 'artifacts', 'runs', id);
  writeJson(path.join(art, 'run-record.json'), { run: id, workflow: 'fixture-build', status: 'completed', verdict: 'passed', startedAt: iso(0), completedAt: iso(60000),
    nodes: Object.fromEntries(FLOW.map((s) => [s, 'completed'])) });
  fs.writeFileSync(path.join(art, 'notes.md'), 'Recorded-Artifact-Marker\n');
  return art;
}

let f;
test.before(async () => {
  const b = box('inspect-home');
  const dir = install(snapshot('ui-inspect-home-shop', () => setup(1)), {});
  const checkout = fs.realpathSync(dir);
  const yaml = ['name: fixture-build', 'nodes:', ...FLOW.flatMap((id, i) => [`  - id: ${id}`, ...(i ? [`    depends_on: [${FLOW[i - 1]}]`] : []), '    bash: |', '      true'])];
  const flow = path.join(dir, '.archon', 'workflows', 'hornbook', 'fixture-build');
  fs.mkdirSync(flow, { recursive: true });
  fs.writeFileSync(path.join(flow, 'fixture-build.yaml'), `${yaml.join('\n')}\n`);
  // The project's own Archon home, an engine home under its own base, apart from the page's (process.env.ARCHON_HOME).
  const home = path.join(b.root, 'pump-archon', 'hornbook-engines', '0.19.0');
  const ws = path.join(home, 'workspaces', 'o', 'shop');
  const other = path.join(home, 'workspaces', 'o', 'other');
  const runs = [
    { id: ID(1), art: run(ws, checkout, ID(1)), home },
    { id: ID(2), art: run(path.join(b.root, 'elsewhere'), null, ID(2)) },
    { id: ID(3), art: run(other, fs.mkdtempSync(path.join(TEST_TMP, 'other-checkout-')), ID(3)), home },
    { id: ID(4), art: run(path.join(b.root, 'elsewhere'), null, ID(4)), home },
  ];
  const rows = runs.flatMap(({ id, art, home: h }, i) => [
    { launch: `l${i}`, run: id, workflow: 'fixture-build', task: 'DH-1', host: 'h', ...(h ? { archonHome: h } : {}) },
    { run: id, workflow: 'fixture-build', verdict: 'passed', release: 'rel-1', artifacts: art, at: iso(70000 + i), startedAt: iso(0), completedAt: iso(60000) },
  ]);
  fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }] });
  const out = output();
  const signals = new EventEmitter();
  // A failed start leaves its error where pageUrl finds it and closes the stand-in console, which would keep the file from ending.
  // Each task read is its own child that ends with the read, and the start reads end before the tests do (DH-1285, DH-1324).
  const ran = openUi([dir], optionsFor(b, out, { signals, port: stub.port, version: null, extra: { now: () => new Date(T0 + 900000), taskRead: spawnScript } })).catch((e) => { out.failed = e; return stub.close(); });
  f = { b, url: await pageUrl(out), close: async () => { signals.emit('SIGTERM'); await ran; await stub.close(); removeFolder(b.root); } };
  await until(() => out.said.some((l) => l.startsWith('hb: ui start reads done')), 'the start reads', 60000);
});
test.after(() => f?.close());

const inspect = (id) => page(f.url, `/p/shop/workflows?inspect=run:${id}:0`);

test('recorded home: Inspect draws the run', async () => {
  const body = await inspect(ID(1));
  assert.ok(body.includes('<section class="panel graph-section"'), 'the step graph is drawn');
  // The page's selection script holds the bare words for a failed live read, so the server's own lines are looked for.
  assert.ok(!body.includes(`Details unavailable for run ${ID(1)}`), 'the run panel reads the run');
  assert.ok(!body.includes(`Step graph unavailable for run ${ID(1)}`));
});

test('recorded home: run page reads the sources', async () => {
  const body = await page(f.url, `/p/shop/workflows/run/${ID(1)}`);
  for (const id of ['steps', 'artifacts']) assert.ok(body.includes(`<section class="panel run-detail" id="${id}">`), `${id} panel`);
  assert.ok(body.includes('notes.md'), 'the artifacts are listed');
  assert.ok(!body.includes('Recorded sources are not read'));
});

test('refused: Inspect names the reason', async () => {
  const body = await inspect(ID(2));
  const reason = 'its artifacts folder is outside this page&#39;s Archon home';
  assert.ok(body.includes(`Details unavailable for run ${ID(2)}: ${reason}.`), 'the run panel names the reason');
  assert.ok(body.includes(`Step graph unavailable for run ${ID(2)}: ${reason}.`), 'the graph line names the same reason');
});

test('recorded home of another checkout is refused', async () => {
  const body = await inspect(ID(3));
  assert.ok(body.includes(`Details unavailable for run ${ID(3)}: its Archon workspace belongs to another checkout.`));
  assert.ok(!body.includes('<section class="panel graph-section"'));
});

test('refused: a folder in neither home names both homes in words', async () => {
  const body = await inspect(ID(4));
  assert.ok(body.includes(`Details unavailable for run ${ID(4)}: its artifacts folder is outside this page&#39;s Archon home and the Archon home the run journal records for it.`));
});
