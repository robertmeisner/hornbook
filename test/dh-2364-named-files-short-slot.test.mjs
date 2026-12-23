// DH-2364: a run of the suite runner that names a few test files (a builder's proof run) asks for a short heavy-check slot,
// so it may take the top slot DH-1667 keeps for short checks instead of waiting behind whole suites and landings.
// DH-2808: a run that names one to four files takes a small place of its own instead, and no slot.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { acquireHeavyCheckSync, lockDirectory, slotName } from '../components/backlog/lib/heavy-checks.mjs';
// A namespace import, so a missing export fails its own case and not the whole file.
import * as suite from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-suite.mjs');
const KEPT = /is kept for short checks/;
const WAITING = /waiting for a slot/;
const NO_BUN = { skip: process.versions.bun && "under Bun: the case runs the suite runner, which starts Node's test runner" };
const named = (n) => Array.from({ length: n }, (_, i) => `test/f${i}.test.mjs`);

test('only a run naming 1 to MAX_NAMED test files asks for a short slot', () => {
  assert.equal(suite.MAX_NAMED, 12);
  const cases = [[named(1), true], [named(12), true], [[], false], [['--changed'], false], [['--quick'], false], [named(13), false]];
  for (const [args, short] of cases) assert.equal(suite.shortRun(args), short, `${args.length} argument(s) ${args.slice(0, 1)}`);
});

// A project whose test files all hold `text`, a private slot store at `limit`, and an empty process folder, so the runner's
// custody scan sees no other machine's processes.
function fixture({ limit, files, text = () => "import test from 'node:test';\ntest('tiny', () => {});\n" }) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'dh-2364-'));
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, 'test'), { recursive: true });
  fs.mkdirSync(path.join(root, 'proc'));
  const env = { ...process.env, HB_HOME: path.join(root, 'hb-home'), HB_HEAVY_CHECKS: String(limit), HB_TEST_PROC_ROOT: path.join(root, 'proc'), HB_TEST_TMP: path.join(root, 'tmp') };
  for (const key of ['HB_HEAVY_ADMITTED', 'HB_HEAVY_CUSTODY', 'HB_HEAVY_WORKERS', 'HB_TEST_HEAVY_CHECK_STOP_WAIT_MS', 'NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete env[key];
  const slots = lockDirectory(env);
  for (const file of named(files)) fs.writeFileSync(path.join(project, file), text({ root, slots }));
  return { root, project, env, slots };
}

// Holds a slot in the runner's own store, where the runner looks.
function hold(t, { project, env }, run, short = false) {
  const holder = acquireHeavyCheckSync({ project, run, env, kind: 'test-command', short, log: () => {} });
  t.after(() => holder.releaseSync());
  return holder;
}

// Starts the runner on `files` test files. A runner that prints `stopOn`, a wait that would never end, is stopped (SIGKILL:
// its slot wait blocks the event loop, so it never runs a SIGTERM handler). `done` settles on its exit, so no process outlives
// the case, and `waits` on its first line about a wait.
function run({ project, env }, files, stopOn) {
  const child = spawn(process.execPath, [RUNNER, ...named(files)], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  let waited;
  const waits = new Promise((resolve) => { waited = resolve; });
  const done = new Promise((resolve) => {
    const take = (d) => {
      output += d;
      if (WAITING.test(output)) waited();
      if (stopOn?.test(output)) child.kill('SIGKILL');
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.once('close', (status) => resolve({ status, output }));
  });
  return { done, waits };
}

const slotFiles = (dir) => { try { return fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };

test('a run naming five test files starts in the short slot while a long check holds the only long slot', NO_BUN, async (t) => {
  const f = fixture({ limit: 2, files: 5 });
  assert.equal(hold(t, f, 'long-holder').slot, 1);
  const result = await run(f, 5, KEPT).done;
  assert.doesNotMatch(result.output, KEPT);
  assert.equal(result.status, 0, result.output);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.slots, slotName(1)), 'utf8')).run, 'long-holder', 'the long holder still holds slot 1');
});

test('a named file starts while checks hold every slot', NO_BUN, async (t) => {
  const f = fixture({ limit: 3, files: 1 });
  const held = [hold(t, f, 'long-1'), hold(t, f, 'long-2'), hold(t, f, 'short', true)].map((h) => h.slot);
  assert.deepEqual(held, [1, 2, 3]);
  const result = await run(f, 1, WAITING).done;
  assert.doesNotMatch(result.output, WAITING);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^# hb-test-concurrency \{"value":1,/m);
});

test('a named file takes no slot, five files take one', NO_BUN, async () => {
  // Each test file of the run writes down the slot folder and the mark of an admitted run, as it sees them.
  const text = ({ root, slots }) => `import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
test('look', () => {
  let slots = [];
  try { slots = fs.readdirSync(${JSON.stringify(slots)}); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.writeFileSync(path.join(${JSON.stringify(root)}, path.basename(import.meta.filename) + '.json'), JSON.stringify({ slots, admitted: process.env.HB_HEAVY_ADMITTED }));
});
`;
  for (const [files, slots] of [[1, []], [5, [slotName(1)]]]) {
    const f = fixture({ limit: 3, files, text });
    const result = await run(f, files, WAITING).done;
    assert.equal(result.status, 0, result.output);
    for (const file of named(files)) {
      const seen = JSON.parse(fs.readFileSync(path.join(f.root, `${path.basename(file)}.json`), 'utf8'));
      assert.deepEqual(seen, { slots, admitted: '1' }, `${files} named file(s), seen by ${file}`);
    }
  }
});

test('no more named runs at once than small places', NO_BUN, async (t) => {
  // Each run's test file connects here and stays open until its connection is closed, so nothing polls.
  const open = [];
  let connected = () => {};
  let finish = false;
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    if (finish) socket.end();
    open.push(socket);
    connected();
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const text = () => `import { once } from 'node:events';
import net from 'node:net';
import test from 'node:test';
test('stays open', async () => {
  const socket = net.connect(${server.address().port}, '127.0.0.1');
  socket.resume();
  await once(socket, 'close');
});
`;
  const f = fixture({ limit: 3, files: 1, text });
  const places = Math.max(1, Math.floor(os.availableParallelism() / 4));
  const runs = [];
  t.after(async () => {
    finish = true;
    for (const socket of open) socket.end();
    await Promise.all(runs.map((r) => r.done));
    server.close();
  });
  // Resolves when n test files have connected; a run that ends before that fails the case with its output.
  const openRuns = (n, live) => Promise.race([
    new Promise((resolve) => { connected = () => { if (open.length >= n) resolve(); }; connected(); }),
    ...live.map((r) => r.done.then(({ status, output }) => assert.fail(`a run ended (${status}) before ${n} were open: ${output}`))),
  ]);
  // One after another: runs that arrive together stand in line behind each other for a moment even while places are free.
  for (let i = 0; i < places; i++) {
    runs.push(run(f, 1, WAITING));
    await openRuns(i + 1, runs);
  }
  assert.deepEqual(slotFiles(f.slots), [], 'the named runs take no slot');

  const extra = run(f, 1);
  runs.push(extra);
  await Promise.race([extra.waits, openRuns(places + 1, [extra])]);
  assert.equal(open.length, places, 'one more run waits its turn');
  assert.deepEqual(slotFiles(f.slots), [], 'the waiting run stands in no line for a slot');
  open[0].end();
  await openRuns(places + 1, [extra]);
  open[places].end();
  const result = await extra.done;
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, WAITING);
  assert.match(result.output, /admitted after/);
});
