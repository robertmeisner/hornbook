// DH-1270: hb upgrade replays recent runs (DH-1269) under the candidate's gates before it activates. A difference stops the
// activation with the files restored, unless its exact fingerprint is accepted with a reason, which is recorded.
// Projects are plain folders (no Git, so no backlog and no readiness); one is built and activated once and copied per test.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { before } from 'node:test';
import { git, makeProject, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { bashQuote } from '../components/backlog/lib/git-objects.mjs';
import { buildRelease } from '../src/build.mjs';
import { lockPath, manifestPath, statePath } from '../src/names.mjs';
import { readActive } from '../src/project.mjs';
import { readJson, writeJson } from '../src/util.mjs';
// A namespace import, so a missing export fails its own test and not the file.
import * as up from '../src/upgrade.mjs';

const root = path.resolve(import.meta.dirname, '..');
process.env.HB_HOME = path.join(TEST_TMP, 'home');
const pass = () => ({ ok: true, results: [] });
const BASE = 'b'.repeat(40);
let template, n = 0;

before(async () => {
  template = path.join(TEST_TMP, 'template');
  fs.cpSync(path.join(root, 'components/policy'), path.join(template, 'policy'), { recursive: true });
  writeJson(manifestPath(template), {
    name: 'replay', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: 'policy' } } },
  });
  const first = await up.upgrade(template, { validate: pass });
  assert.equal(first.activated, true, first.message);
});

// A copy of the template whose policy has changed since its release, so an upgrade builds a new candidate.
function project({ changed = true } = {}) {
  const dir = path.join(TEST_TMP, `p-${++n}`);
  fs.cpSync(template, dir, { recursive: true });
  if (changed) fs.appendFileSync(path.join(dir, 'policy/policy.md'), '\n- Changed since the release.\n');
  return dir;
}
// The manifest, lock and package files and the active release, as bytes.
const FILES = (dir) => [manifestPath(dir), lockPath(dir), path.join(dir, 'package.json'), path.join(dir, 'package-lock.json'), statePath(dir, 'active.json')];
const snap = (dir) => FILES(dir).map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));

const F = 'f'.repeat(64);
const differs = (fingerprint = F) => ({
  release: null, limit: 20, replayed: ['r1'], skipped: [], ok: false, fingerprint,
  changes: [{ run: 'r1', workflow: 'hornbook-task', kind: 'verdict', recorded: 'passed', derived: 'blocked' }],
});
const clean = { release: null, limit: 20, replayed: [], skipped: [], changes: [], ok: true, fingerprint: null };
// A replay stub that records its calls and answers `report`.
function replayer(report) {
  const calls = [];
  return { calls, replay: (project, opts) => { calls.push([project, opts]); return report; } };
}
const accepted = (dir) => statePath(dir, 'replay-accepted.jsonl');

test('AC 1: the activation path replays once under the candidate, and a difference refuses with the files restored', async () => {
  const dir = project();
  const before = snap(dir), was = readActive(dir).release;
  const { calls, replay } = replayer(differs());
  const r = await up.upgrade(dir, { validate: pass, replay });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], dir);
  assert.equal(calls[0][1].limit, 20);
  assert.deepEqual(calls[0][1].release, readJson(statePath(dir, 'build', r.release, 'release.json')), 'the candidate parsed release.json');
  assert.notEqual(r.release, was);
  assert.equal(r.activated, false);
  assert.deepEqual(r.replay, differs());
  assert.match(r.message, new RegExp(`fingerprint ${F}: 1 change\\(s\\) in 1 run\\(s\\)`));
  assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
  assert.notEqual(r.fingerprint, F, 'it covers the candidate too');
  assert.ok(r.message.endsWith(`hb upgrade --bump minor --project ${bashQuote(dir)} --accept ${r.fingerprint} --reason "<why>" --as <name>`), r.message);
  assert.equal(readActive(dir).release, was, 'the previous release stays active');
  assert.deepEqual(snap(dir), before, 'manifest, lock, package files and active.json are byte-equal');
  assert.ok(fs.existsSync(statePath(dir, 'build', r.release)), 'the candidate stays built');
  const text = up.formatUpgrade(r);
  assert.match(text, /r1 hornbook-task verdict: passed -> blocked/);
  assert.ok(text.includes(`--accept ${r.fingerprint} --reason`));
});

test('AC 2: a clean replay activates; the up-to-date path, --no-activate and a failed validation replay nothing', async () => {
  const dir = project();
  const ok = replayer(clean);
  const r = await up.upgrade(dir, { validate: pass, replay: ok.replay });
  assert.equal(ok.calls.length, 1);
  assert.equal(r.activated, true, r.message);
  assert.equal(readActive(dir).release, r.release);
  assert.equal(fs.existsSync(accepted(dir)), false, 'a clean activation records no acceptance');

  const never = replayer(differs());
  const same = await up.upgrade(project({ changed: false }), { validate: pass, replay: never.replay });
  assert.equal(same.upToDate, true);
  const planned = await up.upgrade(project(), { validate: pass, replay: never.replay, activateNow: false });
  assert.equal(planned.activated, false);
  const failed = await up.upgrade(project(), { validate: () => ({ ok: false, results: [{ name: 'x', ok: false, detail: 'bad' }] }), replay: never.replay });
  assert.equal(failed.activated, false);
  assert.equal(failed.failed.length, 1);
  assert.deepEqual(never.calls, []);
});

// A real recorded run on the active release that its own gates passed; the candidate requires one more gate.
function journal(dir, status = 'completed') {
  const active = readActive(dir).release;
  const artifacts = path.join(dir, 'runs', 'r1');
  fs.mkdirSync(artifacts, { recursive: true });
  writeJson(path.join(artifacts, 'run-record.json'), {
    run: 'r1', workflow: 'hornbook-task', status, problems: [], nodes: { 'review-r1': 'completed' }, stopped: null,
    baseline: BASE, provenance: { release: active, baseline: BASE },
  });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: 'r1', workflow: 'hornbook-task', artifacts, verdict: 'passed', at: '2026-11-30T00:00:00Z' })}\n`);
}
const withGate = async (project, opts) => {
  const built = await buildRelease(project, opts);
  const file = path.join(built.dir, 'release.json');
  const release = readJson(file);
  fs.writeFileSync(file, `${JSON.stringify({ ...release, gates: { ...release.gates, 'hornbook-task': ['review-r1', 'verify'] } }, null, 2)}\n`);
  return built;
};

test('AC 3: through the real replay, a candidate that adds a required gate is refused, and its accepted fingerprint activates', async () => {
  const dir = project();
  journal(dir);
  const before = snap(dir), was = readActive(dir).release;
  const refused = await up.upgrade(dir, { validate: pass, build: withGate });
  assert.equal(refused.activated, false, refused.message);
  assert.deepEqual(refused.replay.replayed, ['r1']);
  assert.deepEqual(refused.replay.changes.map((c) => [c.kind, c.derived]), [['gate', ['gate verify is absent']], ['verdict', 'blocked']]);
  assert.match(refused.replay.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(readActive(dir).release, was);
  assert.deepEqual(snap(dir), before);
  assert.equal(up.upgradeExitCode(refused), 1);

  const fingerprint = refused.replay.fingerprint;
  const done = await up.upgrade(dir, { validate: pass, build: withGate, acceptReplay: { fingerprint, reason: 'verify is a new required gate' } });
  assert.equal(done.activated, true, done.message);
  assert.equal(readActive(dir).release, refused.release);
  assert.ok(done.message.includes(`accepted replay difference ${fingerprint}`), done.message);
  const lines = fs.readFileSync(accepted(dir), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map(({ at, ...rest }) => rest), [{ fingerprint, reason: 'verify is a new required gate', release: refused.release, actor: null }]);
});

test('AC 4: an accepted fingerprint appends one record line; a different one is refused naming the current one and appends nothing', async () => {
  const dir = project();
  const wrong = await up.upgrade(dir, { validate: pass, replay: replayer(differs()).replay, acceptReplay: { fingerprint: 'a'.repeat(64), reason: 'old' } });
  assert.equal(wrong.activated, false);
  assert.ok(wrong.message.includes(`the accepted fingerprint ${'a'.repeat(64)} is not the current one`), wrong.message);
  assert.ok(wrong.message.includes(`--accept ${wrong.fingerprint} --reason`), wrong.message);
  assert.equal(fs.existsSync(accepted(dir)), false);

  const r = await up.upgrade(dir, { validate: pass, replay: replayer(differs()).replay, actor: 'claude:tester', acceptReplay: { fingerprint: F, reason: 'intended' } });
  assert.equal(r.activated, true, r.message);
  const text = fs.readFileSync(accepted(dir), 'utf8');
  assert.equal(text.split('\n').length, 2, 'one line, newline-terminated');
  const line = JSON.parse(text);
  assert.deepEqual(Object.keys(line), ['fingerprint', 'reason', 'release', 'actor', 'at']);
  assert.deepEqual({ ...line, at: null }, { fingerprint: F, reason: 'intended', release: r.release, actor: 'claude:tester', at: null });
  assert.ok(!Number.isNaN(Date.parse(line.at)));
  assert.match(fs.readFileSync(statePath(dir, '.gitignore'), 'utf8'), /^replay-accepted\.jsonl$/m, 'the record is machine-local and ignored');

  // --accept takes the printed fingerprint, and asks no role for a replay alone; the record names the replay's own.
  const other = project();
  const accept = { fingerprint: wrong.fingerprint, reason: 'intended' };
  const stale = await up.upgrade(other, { validate: pass, replay: replayer({ ...differs('e'.repeat(64)), changes: [] }).replay, actor: 'claude:tester', accept });
  assert.equal(stale.activated, false);
  assert.ok(stale.message.includes(`the accepted fingerprint ${wrong.fingerprint} is not the current one`), stale.message);
  const now = await up.upgrade(other, { validate: pass, replay: replayer(differs()).replay, actor: 'claude:tester', accept });
  assert.equal(now.activated, true, now.message);
  assert.deepEqual({ ...JSON.parse(fs.readFileSync(accepted(other), 'utf8')), at: null }, { ...line, at: null });
});

test('AC 5: a misused accept pair is a usage error before anything is built or validated', async () => {
  const dir = path.join(TEST_TMP, 'never-read');
  let calls = 0;
  const stubs = { build: async () => { calls++; throw new Error('built'); }, validate: () => { calls++; return pass(); }, replay: () => { calls++; return clean; } };
  const cases = [
    [{ fingerprint: F }, true, /go together/],
    [{ fingerprint: F, reason: '  ' }, true, /--reason must say why/],
    [{ reason: 'why' }, true, /go together/],
    [{ fingerprint: F, reason: 'why' }, false, /--no-activate/],
    [{ fingerprint: F }, false, /go together/],
    [{ reason: 'why' }, false, /go together/],
  ];
  for (const [acceptReplay, activateNow, error] of cases) {
    await assert.rejects(up.upgrade(dir, { ...stubs, acceptReplay, activateNow }), error, JSON.stringify([acceptReplay, activateNow]));
  }
  const good = { fingerprint: F, reason: 'why' };
  for (const [options, error] of [
    [{ accept: { fingerprint: F } }, /--accept <fingerprint> and --reason <text> go together/],
    [{ accept: { reason: 'why' } }, /--accept <fingerprint> and --reason <text> go together/],
    [{ accept: { fingerprint: F, reason: '  ' } }, /--reason must say why/],
    [{ accept: good, actor: null }, /--accept needs a name: --as <host:name> or HB_ACTOR/],
    [{ accept: good, activateNow: false }, /--accept cannot be combined with --no-activate/],
    [{ accept: good, acceptReplay: good }, /--accept cannot be combined with --accept-replay/],
  ]) await assert.rejects(up.upgrade(dir, { ...stubs, actor: 'claude:tester', ...options }), error, JSON.stringify(options));
  assert.equal(calls, 0);
  assert.equal(fs.existsSync(dir), false);
});

test('AC 6: upgradeExitCode is 1 for a replay refusal or a failed validation and 0 otherwise', () => {
  assert.equal(up.upgradeExitCode({ activated: false, replay: differs() }), 1);
  assert.equal(up.upgradeExitCode({ activated: false, failed: [{ name: 'x' }] }), 1);
  assert.equal(up.upgradeExitCode({ activated: true }), 0);
  assert.equal(up.upgradeExitCode({ upToDate: true }), 0);
  assert.equal(up.upgradeExitCode({ activated: false, planned: {} }), 0, '--no-activate');
});

test('AC 6: hb release abandons its upgrade step on a replay refusal and runs no check, commit or push', async (t) => {
  // A disposable source checkout, level with its bare origin, so the release preflight passes; its own release module runs.
  const p = path.join(TEST_TMP, 'source');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
  for (const name of ['bin', 'src', 'components', 'profiles', 'model-sets', 'package.json']) fs.cpSync(path.join(root, name), path.join(p, name), { recursive: true });
  writeJson(path.join(p, 'harness.json'), {
    name: 'hornbook', version: '1.2.3', agents: ['claude'], checks: { ok: 'true' },
    integration: { allow: [{ target: 'main', actors: ['claude:tester'] }] },
    components: { policy: { kind: 'policy', source: { type: 'local', path: 'components/policy' } } },
  });
  writeJson(path.join(p, '.harness/active.json'), { release: 'hornbook-1.2.3', history: [] });
  git(p, 'init', '-q', '-b', 'main');
  git(p, 'config', 'user.email', 't@t');
  git(p, 'config', 'user.name', 't');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'source');
  git(TEST_TMP, 'clone', '-q', '--bare', p, `${p}.git`);
  git(p, 'remote', 'add', 'origin', `${p}.git`);
  git(p, 'fetch', '-q', 'origin');
  const { release, formatRelease } = await import(pathToFileURL(path.join(p, 'src/release.mjs')).href);
  const head = git(p, 'rev-parse', 'HEAD');
  const refusal = { release: 'hornbook-1.2.4', activated: false, replay: differs(), message: `hornbook-1.2.4 judges recent runs differently (replay fingerprint ${F})` };
  const ran = [];
  const io = {
    integration: () => 'main', claims: () => [], upgrade: async () => refusal,
    check: async (c) => { ran.push(['check', c]); return { ok: true, output: '' }; },
    command: async (c) => { ran.push(['command', c]); return { ok: true, output: '' }; },
    rollback: () => { ran.push(['rollback']); },
  };
  const steps = await release(p, { actor: 'claude:tester', io });
  assert.deepEqual(steps.map((s) => s.step).filter((s) => s !== 'after'), ['preflight', 'upgrade']);
  assert.equal(steps[1].status, 'failed');
  assert.ok(steps[1].detail.includes(`replay fingerprint ${F}`), steps[1].detail);
  assert.deepEqual(ran, []);
  assert.equal(git(p, 'rev-parse', 'HEAD'), head, 'no commit');
  assert.equal(git(`${p}.git`, 'rev-parse', 'main'), head, 'no push');
  assert.match(formatRelease(steps), /^upgrade: failed/m);

  for (const shared of [false, true]) {
    await t.test(shared ? 'shared cause appears once' : 'three distinct reasons appear once', async () => {
      const results = Array.from({ length: shared ? 4 : 5 }, (_, i) => ({
        name: 'check' + (i + 1), ok: false, ...(shared ? { cause: 'common reason', detail: 'common reason' } : { detail: 'reason' + (i + 1) }),
      }));
      const folder = project();
      const result = await up.upgrade(folder, { validate: () => ({ ok: false, results }) });
      assert.deepEqual(result.failed, results);
      const stopped = await release(p, { actor: 'claude:tester', io: { ...io, upgrade: async () => result } });
      assert.deepEqual(ran, []);
      for (const text of [up.formatUpgrade(result), formatRelease(stopped)]) {
        assert.match(text, /check1[^]*check2[^]*check3/);
        assert.doesNotMatch(text, /check[45]|reason[45]/);
        for (const word of ['check1', 'check2', 'check3', (results.length - 3) + ' more failed',
          ...(shared ? ['common reason'] : ['reason1', 'reason2', 'reason3'])]) {
          assert.equal(text.split(word).length, 2, text);
        }
        const [command, ...more] = text.split('\n').filter((line) => /hb validate \S+$/.test(line));
        assert.ok(command && !more.length, `one line ends with the command that lists every failed check: ${text}`);
        const built = command.match(/hb validate (\S+)$/)[1];
        assert.doesNotMatch(built, /\\/);
        assert.match(command, /in the project folder/);
        assert.equal(JSON.parse(fs.readFileSync(path.resolve(folder, built, 'release.json'), 'utf8')).id, result.release);
      }
    });
  }
  const three = [1, 2, 3].map((i) => ({ name: 'check' + i, ok: false, detail: 'reason' + i }));
  assert.doesNotMatch(up.formatUpgrade(await up.upgrade(project(), { validate: () => ({ ok: false, results: three }) })), /hb validate/);
});

test('DH-3084: the printed command repeats --ignore-unreadable-runs, so it is not refused for the runs the first one passed over', async () => {
  const dir = project();
  const r = await up.upgrade(dir, { validate: pass, replay: replayer(differs()).replay, ignoreUnreadableRuns: true });
  assert.ok(r.message.endsWith(`hb upgrade --bump minor --ignore-unreadable-runs --project ${bashQuote(dir)} --accept ${r.fingerprint} --reason "<why>" --as <name>`), r.message);
});

test('DH-3084: with the remote out of reach an accepted upgrade says nothing was activated, and the command it prints accepts the changed replay offline', async () => {
  const { root: home, remote, project: dir } = makeProject();
  fs.rmSync(path.join(dir, '.harness'), { recursive: true });
  const local = (kind) => ({ kind, source: { type: 'local', path: path.join(root, `components/${kind}`) } });
  const manifest = (version, checks) => writeJson(path.join(dir, 'harness.json'), { name: 'replay', version, agents: ['claude'], checks, components: { policy: local('policy'), backlog: local('backlog') } });
  manifest('1.0.0', { test: 'true' });
  const first = await up.upgrade(dir, { validate: pass, stageSetup: false });
  task(dir, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  journal(dir, 'failed');
  manifest('1.0.0', { test: 'true', more: 'true' });
  // hb upgrade as a person types it, from the project's folder and outside a workflow run. Only the validation is a stand-in: it would start Archon.
  const bin = path.join(home, 'bin'), script = path.join(home, 'hb.mjs');
  fs.mkdirSync(bin);
  fs.writeFileSync(script, `
    import { parseArgs } from 'node:util';
    import { formatUpgrade, upgrade, upgradeExitCode } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/upgrade.mjs')).href)};
    const text = { type: 'string' }, flag = { type: 'boolean' };
    const { values: v, positionals: [, ...only] } = parseArgs({ allowPositionals: true, options: { bump: text, as: text, reason: text, accept: text, 'accept-replay': text, 'ignore-unreadable-runs': flag } });
    const given = (fingerprint) => fingerprint && { fingerprint, reason: v.reason };
    try {
      const r = await upgrade(process.cwd(), { only, bump: v.bump, actor: v.as, accept: given(v.accept), acceptReplay: given(v['accept-replay']), ignoreUnreadableRuns: v['ignore-unreadable-runs'], validate: () => ({ ok: true, results: [] }), stageSetup: false });
      console.log(formatUpgrade(r));
      process.exitCode = upgradeExitCode(r);
    } catch (e) { console.error(e.message); process.exitCode = 1; }
  `);
  fs.writeFileSync(path.join(bin, 'hb'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  const sh = (command) => {
    const r = spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_READONLY: undefined, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
    return { status: r.status, text: r.stdout + r.stderr };
  };
  const command = (text, option) => (new RegExp(`hb upgrade [^\\n]*--${option} [0-9a-f]{64} --reason "<why>" --as <name>`).exec(text)?.[0] ?? assert.fail(text)).replace('<why>', 'known').replace('<name>', 'claude:coord');
  const refused = sh('hb upgrade --bump patch --ignore-unreadable-runs --as claude:coord');
  assert.equal(refused.status, 1, refused.text);
  const accept = command(refused.text, 'accept');

  fs.renameSync(remote, `${remote}.away`);
  const offline = sh(accept);
  assert.equal(offline.status, 1, offline.text);
  assert.match(offline.text, new RegExp(`nothing was activated, ${first.release} stays active`));
  // The remote may well have answered, so the refusal names only what is certain and ends with Git's own words.
  assert.match(offline.text, /--accept needs the shared backlog, and the backlog could not be fetched; run the same command again/);
  assert.doesNotMatch(offline.text, /could not be reached/);
  assert.match(offline.text, /\ncannot fetch hb\/backlog from origin: [^]*repository exists\.\n$/);
  assert.match(offline.text, /a changed replay alone can be accepted offline with --accept-replay/);
  assert.equal(readActive(dir).release, first.release);
  const replay = command(offline.text, 'accept-replay');
  assert.match(replay, /^hb upgrade --bump patch --ignore-unreadable-runs --accept-replay /);
  const done = sh(replay);
  assert.equal(done.status, 0, done.text);
  assert.notEqual(readActive(dir).release, first.release);
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/hb/backlog'), 'refs/remotes/origin/hb/backlog');
});
