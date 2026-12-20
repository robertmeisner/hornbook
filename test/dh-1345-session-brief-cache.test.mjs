// DH-1345: on a busy machine the SessionStart hook's live backlog read times out. The hook then shows the last good summary it
// saved in the user store, with its age, and starts one background refresh. The real hook runs on stub task scripts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh1345-'));
const CORE = '# Core\nrules\n';
const SUCCESS_TAIL = 'Backlog summary only; run hb brief for runs, releases and changes, and hb start --as <host>:<name> for your role and your next command.';

// The hook beside a policy core, as a release holds it; built once for the file.
const hookRoot = path.join(tmp, 'hook');
fs.mkdirSync(path.join(hookRoot, 'hooks'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'components/core/hooks/session-start.mjs'), path.join(hookRoot, 'hooks/session-start.mjs'));
fs.writeFileSync(path.join(hookRoot, 'policy-core.md'), CORE);

// Tag children of the refresh hook without reading the parent through Linux procfs.
const preload = path.join(hookRoot, 'refresh.cjs');
fs.writeFileSync(preload, "if (process.argv.includes('--refresh')) process.env.TEST_REFRESH_PARENT = String(process.pid);");

let count = 0;
// A project whose task script sleeps `sleep` ms, then prints `lines`. A run whose parent is the hook's --refresh appends to the
// start marker, so the marker counts background refreshes and never the live reads the hook kills at its timeout.
const stubProject = ({ sleep = 0, lines }) => {
  const dir = path.join(tmp, `case-${count++}`);
  const project = path.join(dir, 'project'), home = path.join(dir, 'home'), marker = path.join(dir, 'refresh-starts');
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), [
    "import fs from 'node:fs';",
    `if (process.env.TEST_REFRESH_PARENT === String(process.ppid)) fs.appendFileSync(${JSON.stringify(marker)}, 'start\\n');`,
    `if (${sleep}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${sleep});`,
    `process.stdout.write(${JSON.stringify(`${lines.join('\n')}\n`)});`,
  ].join('\n'));
  const brief = path.join(home, '.hornbook', 'brief');
  const saved = path.join(brief, `${createHash('sha256').update(fs.realpathSync(project)).digest('hex')}.json`);
  return { project, home, marker, brief, saved, stamp: saved.replace(/\.json$/, '.refresh') };
};

const runHook = ({ project, home }, env = {}) => {
  const { HB_READONLY: ignored, ...base } = process.env;
  const res = spawnSync(process.execPath, [path.join(hookRoot, 'hooks/session-start.mjs')], {
    encoding: 'utf8', windowsHide: true, env: { ...base, NODE_OPTIONS: `${base.NODE_OPTIONS ?? ''} --require=${JSON.stringify(preload)}`, NODE_TEST_CONTEXT: 'child', CLAUDE_PROJECT_DIR: project, HB_HOME: home, ...env },
  });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout).hookSpecificOutput.additionalContext;
};
const save = (file, lines, at) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ at, lines })); };
// A fresh refresh stamp, so a case that times out starts no background run that outlives it.
const noRefresh = ({ brief, stamp }) => { fs.mkdirSync(brief, { recursive: true }); fs.writeFileSync(stamp, ''); };
const SLOW = { HB_BRIEF_TIMEOUT_MS: '300' };

test('a timed-out live read prints the saved summary with its age', () => {
  const stub = stubProject({ sleep: 20000, lines: ['live line'] });
  const lines = ['DH-1 READY first task', 'DH-2 VERIFY second task'];
  save(stub.saved, lines, new Date(Date.now() - 12.5 * 60000).toISOString());
  noRefresh(stub);
  const out = runHook(stub, SLOW);
  assert.ok(out.startsWith(CORE));
  const shown = out.slice(CORE.length).split('\n');
  assert.deepEqual(shown.slice(0, -1), lines, 'the saved lines, whole and in order');
  const closing = shown.at(-1);
  assert.match(closing, /timed out/);
  assert.match(closing, /\b12 min\b/);
  assert.match(closing, /hb brief/);
  assert.doesNotMatch(out, /summary unavailable/);
});

test('a successful read saves the summary', () => {
  const lines = ['DH-7 READY a task', 'DH-8 IMPLEMENTING another'];
  const stub = stubProject({ lines });
  const out = runHook(stub);
  assert.equal(out, `${CORE}${lines.join('\n')}\n${SUCCESS_TAIL}`, 'the output the hook printed before DH-1345');
  const saved = JSON.parse(fs.readFileSync(stub.saved, 'utf8'));
  assert.deepEqual(saved.lines, lines);
  const age = Date.now() - Date.parse(saved.at);
  assert.ok(age >= 0 && age < 60000, `saved ${age} ms ago`);
  assert.deepEqual(fs.readdirSync(stub.brief).filter((f) => f.endsWith('.tmp')), [], 'no temporary file is left');
});

test("no saved summary keeps today's line", () => {
  const stub = stubProject({ sleep: 20000, lines: ['live line'] });
  noRefresh(stub);
  const out = runHook(stub, SLOW);
  assert.match(out.slice(CORE.length), /^hb brief: summary unavailable \(.+\); run hb brief$/);
});

test('a timeout starts one background refresh', async () => {
  const lines = ['DH-9 READY refreshed in the background'];
  const stub = stubProject({ sleep: 2500, lines });
  const env = { HB_BRIEF_TIMEOUT_MS: '500' };
  assert.match(runHook(stub, env), /summary unavailable/);
  assert.ok(!fs.existsSync(stub.saved), 'the hook exits before the slow read finishes');
  runHook(stub, env);
  for (let waited = 0; !fs.existsSync(stub.saved); waited += 50) {
    assert.ok(waited < 20000, 'the background refresh saved the summary');
    await delay(50);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(stub.saved, 'utf8')).lines, lines);
  assert.equal(fs.readFileSync(stub.marker, 'utf8'), 'start\n', 'the second run within 5 minutes starts no second refresh');
});
