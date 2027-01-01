// DH-2909: with `checkQuietSeconds`, a check that prints nothing for that long is ended with everything it started, counts
// as failed, and leaves a picture of what it was waiting for beside its log. Without the setting nothing changes. Fixture
// evidence only: the stand-in check would end by itself with exit 0 after 20 s, so without the setting every case that
// expects a stop sees it pass. The cases go by the recorded reason, never by a measured time.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { ADMITTED_ENV, CUSTODY_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { failedCheckDetails } from '../src/run-verify.mjs';
import { buildRelease } from '../src/build.mjs';
import { laneCheck, lanePrep, laneState } from '../src/lane.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { runReason } from '../src/ui-run-reason.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { fixedFile } from './backlog-helpers.mjs';
import { cleanMerges } from './conflict-clean-fixture.mjs';
import * as groom from './groom-baseline-fixture.mjs';
import { fixture as integrateFixture, integrate, journal, journalFiles, originMain, refusal, useArchon } from './integrate-helpers.mjs';
import { fixture as laneFixture } from './lane-fixture.mjs';
import { startTimeOf } from './started-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { sealRelease } from './release-fixture.mjs';

const SILENT = 1.5, STOOD = `stood still for ${SILENT} s`;
const ROOT = path.dirname(import.meta.dirname), GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
delete process.env[ADMITTED_ENV];
delete process.env[CUSTODY_ENV];
const slashes = (file) => file.replaceAll('\\', '/');
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', windowsHide: true });
const pictures = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => /quiet/.test(f));

// The stand-in check: `node check.cjs <mode> <folder>`. A hanging or busy one starts a child, and writes <folder>/slow.ready,
// which starts the limits, once both have recorded their own number and start time there.
const recordSelf = `const recordSelf = (role) => import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(dir + '/' + role + '.json', JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })))`;
const CHECK = `${recordSelf};
const fs = require('fs'), [mode, dir] = process.argv.slice(2), ready = () => fs.writeFileSync(dir + '/slow.ready', '');
const talk = (ms) => { ready(); const start = performance.now(); setInterval(() => { console.log('still here'); if (performance.now() - start > ms) process.exit(0); }, 50); };
if (mode === 'single') { fs.writeFileSync(dir + '/single-ran', ''); }
else if (mode === 'child-mark') { recordSelf('child'); setTimeout(() => {}, 60000); }
else if (mode === 'pause') { console.log('last words'); ready(); setTimeout(() => {}, ${SILENT * 1000 + 700}); }
else if (mode === 'talk') talk(${SILENT * 2000});
else if (mode === 'chatter') talk(20000);
else {
  console.log('last words');
  require('child_process').spawn(process.execPath, [__filename, 'child-mark', dir], { stdio: 'ignore', windowsHide: true });
  recordSelf('check');
  const recorded = setInterval(() => {
    if (!['check', 'child'].every((role) => fs.existsSync(dir + '/' + role + '.json'))) return;
    clearInterval(recorded);
    ready();
    if (mode === 'busy') { const end = performance.now() + 20000; while (performance.now() < end); process.exit(0); }
    setTimeout(() => process.exit(0), 20000);
  }, 20);
}
`;
const command = (script, mode, dir) => `"${slashes(process.execPath)}" "${slashes(script)}" ${mode} "${slashes(dir)}"`;

// Both processes of a stopped check stand in its picture, and neither runs any more.
async function assertStopped(dir, picture) {
  const started = Object.fromEntries(['check', 'child'].map((role) => [role, json(path.join(dir, `${role}.json`))]));
  for (const own of Object.values(started)) assert.equal(typeof own.startTime, 'string', JSON.stringify(started));
  assert.match(picture, new RegExp(`^ *pid ${started.check.pid}\\b.*check\\.cjs.*(?:hang|busy)`, 'm'));
  assert.match(picture, new RegExp(`^ *pid ${started.child.pid}\\b.*child-mark`, 'm'));
  assert.match(picture, /last words/, 'the picture keeps the end of the output');
  assert.doesNotMatch(picture, /gate\.mjs|heavy-check-run|do-not-tell/, "neither hb's own runner nor an environment value is in it");
  const running = () => Object.values(started).filter((own) => startTimeOf(own.pid) === own.startTime);
  let left = running();
  for (const end = performance.now() + 10000; left.length && performance.now() < end; left = running()) await delay(50);
  assert.deepEqual(left, [], 'hb ended every process of the check');
}

// One checks step of a build whose release runs the stand-in as its check `slow` under `limit`.
async function gateRun(mode, limit, env = {}) {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'hb-quiet-gate-')), out = path.join(repo, 'out'), dir = path.join(repo, 'seen'), script = path.join(repo, 'check.cjs');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.mkdirSync(out);
  fs.mkdirSync(dir);
  fs.writeFileSync(script, CHECK);
  write(path.join(repo, SHARED, 'checks.json'), { slow: command(script, mode, dir) });
  write(path.join(repo, SHARED, 'check-limit.json'), limit);
  git(repo, 'init', '-q');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\nout/\nseen/\ncheck.cjs\n');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const child = spawn(process.execPath, [GATE, 'checks', out, 'verify'], {
    cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '200', HB_TEST_CHECK_READY: dir, QUIET_SECRET: 'do-not-tell', ...env },
  });
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  child.stderr.on('data', (d) => { text += d; });
  const status = await new Promise((resolve) => child.on('close', resolve));
  assert.ok(fs.existsSync(path.join(out, 'checks.json')), text);
  const [entry] = json(path.join(out, 'checks.json'));
  return { status, text, out, dir, entry };
}

describe('in a build', { concurrency: 4 }, () => {
  for (const mode of ['hang', 'busy']) {
    test(`a ${mode} check that prints nothing is ended with its child, and the run page says it stood still`, async () => {
      const g = await gateRun(mode, { seconds: 60, quiet: { slow: SILENT } });
      assert.equal(g.entry.reason, STOOD, `${JSON.stringify(g.entry)}\n${g.text}`);
      assert.equal(g.status, 1, g.text);
      assert.deepEqual([g.entry.exitCode, g.entry.timedOut, g.entry.quiet.seconds], [null, true, SILENT]);
      const { picture } = g.entry.quiet;
      assert.equal(path.dirname(picture), path.dirname(g.entry.log), 'the picture lies beside the log');
      assert.ok(g.text.includes(`FAIL slow`) && g.text.includes(STOOD) && g.text.includes(picture), g.text);
      await assertStopped(g.dir, fs.readFileSync(picture, 'utf8'));
      if (process.platform === 'linux') assert.match(fs.readFileSync(picture, 'utf8'), /^ *thread \d+ .*\b[RS] .*user [\d.]+ s, system [\d.]+ s/m);
      write(path.join(g.out, 'failure-source.json'), { step: 'verify', file: 'checks.json' });
      const [said] = failedCheckDetails('hornbook-task', [{ nodeId: 'verify', state: 'failed' }], g.out);
      assert.ok(said.endsWith(`${STOOD}; picture ${picture}`), said);
      const page = runReason({ row: {}, record: { status: 'failed', problems: [said] } });
      assert.ok(page.sentence.startsWith(`The check slow failed: ${STOOD}; picture `), page.sentence);
      assert.ok(page.full.includes(picture), page.full);
    });
  }

  test('a check that keeps printing for longer than the silent time passes', async () => {
    const { entry, out } = await gateRun('talk', { seconds: 60, quiet: SILENT });
    assert.deepEqual([entry.exitCode, entry.reason, pictures(out)], [0, undefined, []]);
  });

  test('a check that prints for ever is ended at the total limit, as timed out', async () => {
    const { entry, out } = await gateRun('chatter', { seconds: 3, quiet: SILENT });
    assert.deepEqual([entry.exitCode, entry.reason, entry.quiet, pictures(out)], [null, 'timed out after 3 s', undefined, []]);
  });

  test('without the setting, or with it for another check only, a silent check passes and no picture is written', async () => {
    for (const limit of [{ seconds: 60 }, { seconds: 60, quiet: { other: 0.2 } }]) {
      const { entry, out } = await gateRun('pause', limit);
      assert.deepEqual([entry.exitCode, 'timedOut' in entry, pictures(out)], [0, false, []]);
    }
  });

  // The list of processes is what can fail or hang, so a stand-in takes the place of the program that gives it.
  // Only the one that never answers gets a short limit: a slow start of the other would read as no answer.
  for (const [how, code, said, limit] of [
    ['fails', 'process.exit(3)', /exit 3/],
    ['does not answer', 'setTimeout(() => {}, 60000)', /no answer within 0\.5 s/, { HB_TEST_QUIET_LIMIT_MS: '500' }],
  ]) {
    test(`a process list that ${how} keeps no check from being ended, and the picture says so in one line`, async () => {
      const g = await gateRun('hang', { seconds: 60, quiet: SILENT }, { HB_TEST_QUIET_LIST: JSON.stringify([process.execPath, '-e', code]), ...limit });
      assert.equal(g.entry.reason, STOOD, `${JSON.stringify(g.entry)}\n${g.text}`);
      const picture = fs.readFileSync(g.entry.quiet.picture, 'utf8'), lines = picture.split('\n').filter((l) => /^processes: not read/.test(l));
      assert.equal(lines.length, 1, picture);
      assert.match(lines[0], said);
      assert.match(picture, /last words/);
      const own = json(path.join(g.dir, 'child.json'));
      assert.notEqual(startTimeOf(own.pid), own.startTime, 'the child of the check was ended too');
    });
  }
});

// A lane whose release runs the stand-in as its check `test`, with `singleTest` as its rerun of one file.
test('a lane check that stands still is ended, and the landing says so everywhere', async () => {
  const p = laneFixture(), rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const script = path.join(rel, 'check.cjs'), dir = path.join(p.root, 'seen'), proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(dir);
  fs.mkdirSync(proc);
  fs.writeFileSync(script, CHECK);
  const full = { test: command(script, 'hang', dir) };
  write(path.join(shared, 'checks.json'), full);
  write(path.join(shared, 'check-tiers.json'), { full, singleTest: [process.execPath, script, 'single', dir, '{test}'] });
  write(path.join(shared, 'check-limit.json'), { seconds: 60, quiet: { test: SILENT } });
  sealRelease(rel);
  Object.assign(process.env, { HB_TEST_PROC_ROOT: proc, HB_HOME: fs.mkdtempSync(path.join(TEST_TMP, 'hb-quiet-lane-')), HB_HEAVY_CHECKS: '1' });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  process.env.HB_TEST_READY_FILE = path.join(dir, 'slow.ready');
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.HB_TEST_READY_FILE; delete process.env.HB_TEST_PROC_ROOT; }
  const text = checked.lines.join('\n'), [record] = checked.checks;
  assert.equal(checked.ok, false, text);
  assert.equal(record.quiet?.seconds, SILENT, `${JSON.stringify(record)}\n${text}`);
  const { picture } = record.quiet;
  assert.equal(path.dirname(picture), path.dirname(record.output), 'the picture lies beside the log');
  await assertStopped(dir, fs.readFileSync(path.join(p.project, picture), 'utf8'));
  assert.ok(checked.lines.some((l) => l.startsWith(`test: ${STOOD}; picture ${picture}; output ${record.output}`)), text);
  for (const said of [checked.lines.at(-1), laneState(p.project).next]) {
    for (const part of [STOOD, 'checkQuietSeconds', picture, 'hb build --bump patch and hb apply', 'hb lane check']) assert.ok(said.includes(part), `${part}: ${said}`);
    assert.doesNotMatch(said, /checkLimitSeconds|first half/);
  }
  assert.deepEqual(checked.suspects, [], text);
  assert.equal(fs.existsSync(path.join(dir, 'single-ran')), false, 'no file ran again alone');
  // The log keeps the check's own output and no path: a lane looks for its suspects in the paths of a failing log.
  const log = fs.readFileSync(path.join(p.project, record.output), 'utf8');
  assert.match(log, /last words[^]*checkQuietSeconds/);
  assert.doesNotMatch(log, /check\.cjs|quiet\.txt/);
  const page = await WORKFLOWS_VIEW.route({ project: { dir: p.project, key: 'shop' }, parts: ['p', 'shop', 'workflows', 'landing', laneState(p.project).lane], ctx: { now: Date.now() }, query: new URLSearchParams() });
  assert.match(page.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), new RegExp(`test ${STOOD}`));
});

test('the merge of a single task is refused with a check that stood still', async () => {
  // It names a failed file that would pass alone, so a run of that file alone would turn this check into a passed one.
  const hang = fixedFile('quiet-hang-check.cjs', `const fs = require('fs');
fs.writeFileSync('alone.mjs', "import fs from 'node:fs';\\nfs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'alone.mjs', status: 'passed' }]));\\n");
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'alone.mjs', status: 'failed' }]));
setTimeout(() => process.exit(0), 20000);
`);
  const p = integrateFixture({ hostCheck: `node "${slashes(hang)}"`, checkLimit: 60, checkQuiet: SILENT, tiers: true });
  useArchon(p);
  process.env.HB_HEAVY_CHECKS = '0';
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)).catch(() => 'no refusal: the task was merged'), 'check-failed');
  const j = journal(p, journalFiles(p)[0].replace('.json', ''));
  assert.match(j.refusal.message, new RegExp(`^check test ${STOOD}( at load [\\d.]+)?$`));
  assert.equal(j.hostChecks[0].quiet.seconds, SILENT);
  assert.equal(j.hostChecks[0].reruns, undefined, 'no file ran again alone');
  assert.match(fs.readFileSync(path.join(p.project, j.hostChecks[0].quiet.picture), 'utf8'), /stood still/);
  assert.equal(originMain(p), before);
});

test("a groom's baseline check that stands still is ended and recorded so", () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-quiet-groom-')), script = path.join(dir, 'check.cjs');
  fs.writeFileSync(script, CHECK);
  const r = groom.prepare({ slow: command(script, 'hang', dir) }, { seconds: 60 });
  groom.write(path.join(groom.shared, 'check-limit.json'), { seconds: 60, quiet: { slow: SILENT } });
  const proc = spawnSync(process.execPath, [GATE, 'groom-baseline', r.art], { cwd: groom.repo, encoding: 'utf8', env: groom.groomEnv(r.id), windowsHide: true });
  const [entry] = json(r.file).checks;
  assert.equal(entry.quiet?.seconds, SILENT, `${JSON.stringify(entry)}\n${proc.stderr}`);
  assert.deepEqual([proc.status, entry.exitCode, entry.timedOut], [1, null, true]);
  assert.match(fs.readFileSync(path.join(path.dirname(r.file), entry.quiet.picture), 'utf8'), /stood still/);
  assert.ok(proc.stderr.includes(STOOD) && proc.stderr.includes(entry.quiet.picture), proc.stderr);
});

test('a check of a conflict run that stands still is ended, and the hand-off says so', () => {
  const r = cleanMerges({ seconds: 10, quiet: { changed: SILENT } })();
  r.write('.hornbook/hang', '');
  const check = r.first();
  assert.equal(check.status, 1, check.stdout);
  const { reason } = r.json('conflict-handoff.json');
  assert.match(reason, new RegExp(`check changed failed \\(${STOOD}; picture (\\S+)\\)`));
  const [entry] = r.json('conflict-checks.json');
  assert.deepEqual([entry.timedOut, entry.quiet.seconds], [true, SILENT]);
  assert.ok(fs.readFileSync(entry.quiet.picture, 'utf8').includes('stood still'));
});

function project(extra) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-quiet-manifest-'));
  write(path.join(dir, 'hornbook.json'), { name: 'p', version: '1.0.0', extends: 'hb:default', checks: { test: 'true' }, ...extra });
  return dir;
}

test('an impossible checkQuietSeconds is refused before anything runs, and the sentence names it', () => {
  const tiers = { quick: { fast: 'true' }, full: { test: 'true' }, afterFix: { changed: 'true' }, singleTest: ['true', '{test}'] };
  const load = (checkQuietSeconds, more) => loadManifest(project({ checkQuietSeconds, ...more }));
  for (const bad of [0, -1, 'ten', null, [5]]) assert.throws(() => load(bad), { message: 'hornbook.json: checkQuietSeconds must be a positive number of seconds, or an object of check names and such numbers' }, JSON.stringify(bad));
  assert.throws(() => load({ test: 0 }), { message: 'hornbook.json: checkQuietSeconds.test must be a positive number of seconds' });
  assert.throws(() => load({ nope: 5 }, { checkTiers: tiers }), { message: 'hornbook.json: checkQuietSeconds names the unknown check nope; the checks are: test, fast, changed' });
  assert.throws(() => load({ nope: 5 }, { checks: 'none' }), /unknown check nope; the project has no checks/);
  const good = { test: 5, fast: 1.5, changed: 9 };
  assert.deepEqual([load(good, { checkTiers: tiers }).checkQuietSeconds, load(30).checkQuietSeconds, load(undefined).checkQuietSeconds], [good, 30, undefined]);
});

test('a release holds the silent time only when the project sets it', async () => {
  const limits = [];
  const component = (name, include) => ({ kind: name, source: { type: 'local', path: path.join(ROOT, 'components', name) }, ...(include && { include }) });
  const whole = { extends: undefined, agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, components: { policy: component('policy'), workflows: component('workflows', ['.shared', 'hornbook-selftest']) } };
  for (const extra of [{}, { checkQuietSeconds: { test: 5 } }]) {
    const dir = project({ ...whole, ...extra }), built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
    limits.push(json(path.join(built.dir, 'archon/hornbook/.shared/check-limit.json')));
  }
  assert.deepEqual(limits, [{ seconds: 3600 }, { seconds: 3600, quiet: { test: 5 } }]);
});

test('the two shipped copies of the picture are the same', () => {
  const [one, two] = ['components/workflows/.shared', 'components/backlog/lib'].map((dir) => path.join(ROOT, dir, 'quiet-picture.mjs')).map((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8'));
  assert.ok(one, 'the picture is shipped');
  assert.equal(one, two);
});
