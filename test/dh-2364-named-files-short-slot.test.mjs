// DH-2364: a run of the suite runner that names a few test files (a builder's proof run) asks for a short heavy-check slot,
// so it may take the top slot DH-1667 keeps for short checks instead of waiting behind whole suites and landings.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { acquireHeavyCheckSync, lockDirectory, slotName } from '../components/backlog/lib/heavy-checks.mjs';
// A namespace import, so a missing export fails its own case and not the whole file.
import * as suite from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-suite.mjs');
const KEPT = /is kept for short checks/;
const named = (n) => Array.from({ length: n }, (_, i) => `test/f${i}.test.mjs`);

test('only a run naming 1 to MAX_NAMED test files asks for a short slot', () => {
  assert.equal(suite.MAX_NAMED, 12);
  const cases = [[named(1), true], [named(12), true], [[], false], [['--changed'], false], [['--quick'], false], [named(13), false]];
  for (const [args, short] of cases) assert.equal(suite.shortRun(args), short, `${args.length} argument(s) ${args.slice(0, 1)}`);
});

test('a run naming one test file starts in the short slot while a long check holds the only long slot', { skip: process.versions.bun && "under Bun: the case runs the suite runner, which starts Node's test runner" }, async (t) => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'dh-2364-'));
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, 'test'), { recursive: true });
  fs.writeFileSync(path.join(project, 'test', 'tiny.test.mjs'), "import test from 'node:test';\ntest('tiny', () => {});\n");
  // A private slot store at limit 2; an empty process folder, so the runner's custody scan sees no other machine's processes.
  fs.mkdirSync(path.join(root, 'proc'));
  const env = { ...process.env, HB_HOME: path.join(root, 'hb-home'), HB_HEAVY_CHECKS: '2', HB_TEST_PROC_ROOT: path.join(root, 'proc'), HB_TEST_TMP: path.join(root, 'tmp') };
  for (const key of ['HB_HEAVY_ADMITTED', 'HB_HEAVY_CUSTODY', 'HB_TEST_HEAVY_CHECK_STOP_WAIT_MS', 'NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete env[key];
  // The long holder uses the child's own store, so slot 1 is held where the child looks.
  const holder = acquireHeavyCheckSync({ project: root, run: 'long-holder', env, kind: 'test-command', log: () => {} });
  t.after(() => holder.releaseSync());
  assert.equal(holder.slot, 1);
  const lock = path.join(lockDirectory(env), slotName(1));
  const child = spawn(process.execPath, [RUNNER, 'test/tiny.test.mjs'], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  // Ends on the child's exit; its first line saying it waits for a long slot, a wait that without the change never ends,
  // stops the child (SIGKILL: its slot wait blocks the event loop, so it never runs a SIGTERM handler), and the case still
  // waits for that exit so no process outlives it.
  const result = await new Promise((resolve) => {
    const take = (d) => {
      output += d;
      if (KEPT.test(output)) child.kill('SIGKILL');
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.once('close', (status) => resolve({ status, output }));
  });
  assert.doesNotMatch(result.output, KEPT);
  assert.equal(result.status, 0, result.output);
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).run, 'long-holder', 'the long holder still holds slot 1');
});
