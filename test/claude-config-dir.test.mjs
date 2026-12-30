// DH-794: HB_CLAUDE_CONFIG_DIR chooses the Claude config folder of a hb run for a release with a Claude AI step. The run
// environment carries that folder and none of the Anthropic routing or credential variables, the folder and its source
// are recorded at launch, hb run --check reports that record, and hb run --resume refuses another folder. With nothing set
// the environment is untouched, an ambient CLAUDE_CONFIG_DIR included.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { listenOn, socketAddress } from './socket-address.mjs';
import { launchEnv, runEnv } from '../src/archon.mjs';
import { prepareRecovery } from '../src/run-resume.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { checkRun, journalLines } from '../src/verdict-recording.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import * as claudeConfigModule from '../src/claude-config.mjs';

const { claudeConfig, claudeConfigLine, claudeEnv, folderInForce } = claudeConfigModule;
// Read through the namespace so the file loads before trustFolder exists (DH-1178's red state is a failing case).
const trustFolder = (...args) => claudeConfigModule.trustFolder(...args);
import { builderIdentity } from '../src/build.mjs';
import { treeHash } from '../src/util.mjs';
import { launchDetached, recoverRun } from '../src/detach.mjs';
import { importHost } from '../src/host.mjs';
import { endRecordedPid, startTimeOf } from './started-pid.mjs';
import { ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'claude-config-'));
const folder = (name) => { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true }); return d; };
const WORK = folder('work');
const OTHER = folder('other');
const AMBIENT = folder('ambient');
const AN_FILE = path.join(root, 'a-file');
fs.writeFileSync(AN_FILE, '');

const HB = 'HB_CLAUDE_CONFIG_DIR';
const pick = (provider, model = 'sonnet') => ({ provider, model, effort: 'high' });
const mapped = (p) => ({ 'w': { a: p, b: p } });
const claudeRelease = { archon: { provider: 'codex', models: mapped(pick('claude')) } };
const sonnetOnly = { archon: { provider: 'codex', models: { w: { a: pick('claude', 'sonnet'), b: pick('claude', 'sonnet') } } } };
const unmapped = { archon: { provider: 'claude' } };
const codexOnly = { archon: { provider: 'claude', models: mapped(pick('codex', 'gpt-6')) } };
const deepseek = { archon: { provider: 'claude', models: mapped(pick('claude', 'deepseek-flash')) } };
// The eleven variables the task names, spelled here so a name dropped from the source list fails a test.
const STRIPPED = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'];
const ENV = { PATH: '/bin', ...Object.fromEntries(STRIPPED.map((k) => [k, 'v'])), CLAUDE_CONFIG_DIR: AMBIENT };

describe('the folder resolver and the run environment', () => {
  for (const [name, release] of [['sonnet-only', sonnetOnly], ['claude-only', claudeRelease], ['no mapping', unmapped]]) {
    test(`${name}: HB_CLAUDE_CONFIG_DIR is the folder, and the routing and credential variables are gone`, () => {
      const env = { ...ENV, [HB]: WORK };
      const out = runEnv(release, env);
      assert.equal(out.CLAUDE_CONFIG_DIR, WORK);
      for (const k of STRIPPED) assert.equal(k in out, false, k);
      assert.deepEqual(Object.keys(out).sort(), ['CLAUDE_CONFIG_DIR', 'HB_CLAUDE_CONFIG_DIR', 'PATH']);
      assert.equal(out.PATH, '/bin');
      assert.equal(env.ANTHROPIC_API_KEY, 'v', 'the input environment is not modified');
      assert.deepEqual(claudeConfig(release.archon, env), { dir: WORK, source: HB });
    });
  }

  test('without HB_CLAUDE_CONFIG_DIR the environment is returned as it is, ambient folder and API key included', () => {
    for (const release of [sonnetOnly, claudeRelease, unmapped, codexOnly]) {
      const env = { ...ENV };
      assert.equal(runEnv(release, env), env);
    }
    assert.deepEqual(claudeConfig(claudeRelease.archon, ENV), { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
    assert.deepEqual(claudeConfig(claudeRelease.archon, { PATH: '/bin' }), { dir: path.join(os.homedir(), '.claude'), source: 'default' });
    // An ambient folder is never validated or refused, however odd.
    assert.deepEqual(claudeConfig(claudeRelease.archon, { CLAUDE_CONFIG_DIR: 'relative/missing' }), { dir: 'relative/missing', source: 'CLAUDE_CONFIG_DIR' });
    assert.equal(runEnv(claudeRelease, { CLAUDE_CONFIG_DIR: 'relative/missing' }).CLAUDE_CONFIG_DIR, 'relative/missing');
  });

  test('an unbound hornbook-integrate launch of an applying release records the folder but keeps the plain environment and prints no line', () => {
    const env = { ...ENV, [HB]: WORK };
    const bound = launchEnv(claudeRelease, env, true);
    assert.deepEqual(bound.claude.config, { dir: WORK, source: HB });
    assert.equal(bound.env, env, 'nothing is removed and the folder is not applied');
    assert.equal(bound.claude.line, null);
    // A bound launch of the same release applies the folder and prints its line.
    const applied = launchEnv(claudeRelease, env, false);
    assert.equal(applied.env.CLAUDE_CONFIG_DIR, WORK);
    assert.match(applied.claude.line, /removed from the run environment: .*ANTHROPIC_API_KEY/);
    assert.deepEqual(launchEnv(claudeRelease, ENV, true).claude.config, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
    // A DeepSeek release with no model for the launch would refuse for want of its key; the plain environment is kept,
    // and the folder in force is the ambient one or the default, not HB_CLAUDE_CONFIG_DIR (DH-1010).
    const plain = { PATH: '/bin', [HB]: WORK };
    assert.equal(launchEnv(deepseek, plain, true).env, plain);
    assert.deepEqual(launchEnv(deepseek, plain, true).claude.config, { dir: path.join(os.homedir(), '.claude'), source: 'default' });
    assert.equal(launchEnv(codexOnly, env, true).env, env);
  });

  test('a release with no Claude step ignores HB_CLAUDE_CONFIG_DIR, even a wrong one', () => {
    for (const value of [WORK, 'relative', path.join(root, 'missing')]) {
      const env = { ...ENV, [HB]: value };
      assert.equal(runEnv(codexOnly, env), env);
      assert.equal(claudeConfig(codexOnly.archon, env), null);
    }
  });

  test('a DeepSeek release keeps its own environment with or without HB_CLAUDE_CONFIG_DIR', () => {
    const base = { PATH: '/bin', DEEPSEEK_API_KEY: 'd', ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: AMBIENT };
    const plain = runEnv(deepseek, base);
    assert.deepEqual(plain, { PATH: '/bin', DEEPSEEK_API_KEY: 'd', CLAUDE_CONFIG_DIR: AMBIENT, ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'd',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-flash', ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-flash', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-flash', ANTHROPIC_SMALL_FAST_MODEL: 'deepseek-flash', CLAUDE_CODE_SUBAGENT_MODEL: 'deepseek-flash' });
    for (const value of [WORK, 'relative']) assert.deepEqual(runEnv(deepseek, { ...base, [HB]: value }), { ...plain, [HB]: value });
    assert.deepEqual(claudeConfig(deepseek.archon, { ...base, [HB]: WORK }), { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
  });

  test('a DeepSeek release resolves the ambient folder, else the default, and never HB_CLAUDE_CONFIG_DIR', () => {
    const home = { dir: path.join(os.homedir(), '.claude'), source: 'default' };
    for (const [env, expected] of [
      [{ CLAUDE_CONFIG_DIR: AMBIENT }, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' }],
      [{}, home],
      // HB_CLAUDE_CONFIG_DIR is ignored for a DeepSeek release, usable or unusable, next to an ambient folder or without one.
      [{ CLAUDE_CONFIG_DIR: AMBIENT, [HB]: WORK }, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' }],
      [{ [HB]: WORK }, home],
      [{ CLAUDE_CONFIG_DIR: AMBIENT, [HB]: 'relative' }, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' }],
      [{ [HB]: 'relative' }, home],
      [{ CLAUDE_CONFIG_DIR: 'relative/missing' }, { dir: 'relative/missing', source: 'CLAUDE_CONFIG_DIR' }],
    ]) assert.deepEqual(claudeConfig(deepseek.archon, env), expected, JSON.stringify(env));
  });

  test('a DeepSeek launch resolves the ambient folder it did not choose and prints no folder line', () => {
    const env = { PATH: '/bin', CLAUDE_CONFIG_DIR: AMBIENT, DEEPSEEK_API_KEY: 'd', ANTHROPIC_API_KEY: 'k', [HB]: WORK };
    const launch = launchEnv(deepseek, env, false);
    assert.deepEqual(launch.claude.config, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
    assert.equal(launch.claude.line, null, 'hb chose no folder, so no folder line is printed');
    assert.equal(launch.env.CLAUDE_CONFIG_DIR, AMBIENT, 'the ambient folder reaches the run unchanged');
    assert.equal(launch.env.DEEPSEEK_API_KEY, 'd');
    assert.equal('ANTHROPIC_API_KEY' in launch.env, false, 'the Anthropic credentials are replaced or removed as today');
  });

  test('a relative path, a missing folder and a file are refused, naming the variable and the fix', () => {
    for (const [value, why] of [['relative/dir', 'not an absolute path'], [path.join(root, 'missing'), 'does not exist'], [AN_FILE, 'not a folder']]) {
      assert.throws(() => runEnv(claudeRelease, { ...ENV, [HB]: value }), (e) => e.message.includes(HB) && e.message.includes(why) && /set HB_CLAUDE_CONFIG_DIR to an existing absolute folder, or unset it/.test(e.message));
    }
  });
});

// DH-1178: hb's own choice of the default folder leaves CLAUDE_CONFIG_DIR unset, so Claude reads ~/.claude.json, where the
// person's trust lives; and hb bench trusts its throwaway project in the file Claude reads, then takes only that entry back.
// Bun's os.homedir() keeps the HOME the process started with, so underHome would reach the person's own ~/.claude (DH-1911).
const HOME_UNDER_BUN = { skip: process.versions.bun && "under Bun: os.homedir() does not follow a HOME the running process sets, which these cases change" };
describe('the default folder and the bench trust entry', () => {
  const setHomes = (home, profile) => {
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    if (profile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = profile;
  };
  const underHome = (fn) => {
    const saved = [process.env.HOME, process.env.USERPROFILE];
    const tmpHome = fs.mkdtempSync(path.join(root, 'home [test]+ (local)-'));
    try {
      setHomes(tmpHome, tmpHome);
      assert.equal(os.homedir(), tmpHome, 'unexpected home');
      fs.mkdirSync(path.join(tmpHome, '.claude'));
      return fn(tmpHome);
    } finally { setHomes(...saved); }
  };
  const readFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

  test('temporary homes protect the outer account and restore both variables even on failure', HOME_UNDER_BUN, () => {
    const outer = folder('outer profile');
    const file = path.join(outer, '.claude.json');
    const sentinel = '{"keep":true}';
    fs.writeFileSync(file, sentinel);
    const saved = [process.env.HOME, process.env.USERPROFILE];
    try {
      for (const pair of [[outer, outer], [undefined, outer], [outer, undefined]]) {
        setHomes(...pair);
        for (const fail of [false, true]) {
          const run = () => underHome((tmpHome) => {
            assert.equal(process.env.HOME, tmpHome);
            assert.equal(process.env.USERPROFILE, tmpHome);
            assert.equal(os.homedir(), tmpHome);
            const restore = trustFolder(folderInForce({}), {}, folder('trust-isolated'));
            assert.equal(fs.readFileSync(file, 'utf8'), sentinel);
            assert.ok(fs.existsSync(path.join(tmpHome, '.claude.json')));
            if (fail) throw new Error('injected failure');
            restore();
          });
          if (fail) assert.throws(run, { message: 'injected failure' }); else run();
          assert.deepEqual([process.env.HOME, process.env.USERPROFILE], pair);
          assert.equal(fs.readFileSync(file, 'utf8'), sentinel);
        }
      }
    } finally { setHomes(...saved); }
  });

  test('a mismatched resolved home stops the case before any trust write', HOME_UNDER_BUN, (t) => {
    t.mock.method(os, 'homedir', () => folder('wrong profile'));
    assert.throws(() => underHome(() => assert.fail('case ran')), /unexpected home/);
  });

  test('HB_CLAUDE_CONFIG_DIR at the default folder removes CLAUDE_CONFIG_DIR and the credentials; another folder is still set', HOME_UNDER_BUN, () => underHome((tmpHome) => {
    const dir = path.join(tmpHome, '.claude');
    for (const env of [{ ...ENV, [HB]: dir }, { ...ENV, [HB]: `${dir}${path.sep}` }]) {
      const config = claudeConfig(claudeRelease.archon, env);
      assert.deepEqual(config, { dir: env[HB], source: HB });
      const { env: out, removed } = claudeEnv(config, env);
      assert.equal('CLAUDE_CONFIG_DIR' in out, false, 'the ambient CLAUDE_CONFIG_DIR is removed too');
      for (const k of STRIPPED) assert.equal(k in out, false, k);
      assert.deepEqual(removed, STRIPPED);
      assert.ok(claudeConfigLine(config, removed).startsWith(`hb: Claude config folder ${env[HB]} (from ${HB});`));
    }
    const override = folder('override [test]+ (local)');
    const other = claudeEnv({ dir: override, source: HB }, { ...ENV, [HB]: override });
    assert.equal(other.env.CLAUDE_CONFIG_DIR, override);
  }));

  test('the trust entry is added beside the other keys, and the restore takes back only that entry', HOME_UNDER_BUN, () => underHome((tmpHome) => {
    const project = folder('trust-project');
    const file = path.join(tmpHome, '.claude.json');
    const before = { numStartups: 3, projects: { '/elsewhere': { hasTrustDialogAccepted: true } } };
    fs.writeFileSync(file, JSON.stringify(before));
    const restore = trustFolder({ dir: path.join(tmpHome, '.claude'), source: 'default' }, {}, project);
    const trusted = readFile(file);
    assert.equal(trusted.projects[fs.realpathSync(project)].hasTrustDialogAccepted, true);
    assert.equal(trusted.numStartups, 3);
    assert.deepEqual(trusted.projects['/elsewhere'], before.projects['/elsewhere']);
    // Claude Code writes to the file while the arm runs; that write survives the restore.
    fs.writeFileSync(file, JSON.stringify({ ...trusted, tipsHistory: { a: 1 } }));
    restore();
    assert.deepEqual(readFile(file), { ...before, tipsHistory: { a: 1 } });
  }));

  // The file holds the account, so Claude keeps it private; neither write may widen its mode, and a new one is private.
  test('the trust and the restore keep the file mode, and a file the trust creates is private', { skip: process.platform === 'win32' || HOME_UNDER_BUN.skip }, () => underHome((tmpHome) => {
    const file = path.join(tmpHome, '.claude.json');
    const modeOf = () => fs.statSync(file).mode & 0o777;
    const saved = process.umask(0o022);
    try {
      for (const mode of [0o600, 0o640]) {
        fs.writeFileSync(file, JSON.stringify({ oauthAccount: {}, keep: true }));
        fs.chmodSync(file, mode);
        const restore = trustFolder(folderInForce({}), {}, folder(`trust-mode-${mode.toString(8)}`));
        assert.equal(modeOf(), mode, 'after the trust');
        restore();
        assert.equal(modeOf(), mode, 'after the restore');
      }
      fs.rmSync(file);
      trustFolder(folderInForce({}), {}, folder('trust-mode-new'));
      assert.equal(modeOf(), 0o600, 'a created file');
    } finally { process.umask(saved); }
  }));

  test('a file the trust created is deleted by the restore', HOME_UNDER_BUN, () => underHome((tmpHome) => {
    const project = folder('trust-created');
    const file = path.join(tmpHome, '.claude.json');
    const restore = trustFolder(folderInForce({}), {}, project);
    assert.deepEqual(Object.keys(readFile(file).projects), [fs.realpathSync(project)]);
    restore();
    assert.equal(fs.existsSync(file), false);
  }));

  test('the trust is written to the file Claude reads under the arm environment', HOME_UNDER_BUN, () => underHome((tmpHome) => {
    const project = folder('trust-where');
    const own = folder('trust [own]+ (local)');
    const key = fs.realpathSync(project);
    const cases = [
      ['no folder variable', {}, path.join(tmpHome, '.claude.json')],
      ['HB_CLAUDE_CONFIG_DIR at the default folder', { [HB]: path.join(tmpHome, '.claude') }, path.join(tmpHome, '.claude.json')],
      ['HB_CLAUDE_CONFIG_DIR at another folder', { [HB]: own }, path.join(own, '.claude.json')],
      ['an ambient CLAUDE_CONFIG_DIR', { CLAUDE_CONFIG_DIR: AMBIENT }, path.join(AMBIENT, '.claude.json')],
    ];
    for (const [name, env, file] of cases) {
      const restore = trustFolder(claudeConfig(claudeRelease.archon, env), env, project);
      assert.equal(readFile(file).projects[key].hasTrustDialogAccepted, true, name);
      for (const [, , elsewhere] of cases) if (elsewhere !== file) assert.equal(fs.existsSync(elsewhere), false, `${name} wrote ${elsewhere}`);
      restore();
      assert.equal(fs.existsSync(file), false, name);
    }
  }));
});

// A project with a claimed DH-1 and an active release whose archon.provider is claude, with the stand-in Archon.
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
const PIPE = socketAddress(root, 'ipc');
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
const { project: p } = setup(1);
makeReady(p, 'DH-1');
task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
const show = task(p, ['show', 'DH-1', '--json']);
const claimed = task(p, ['status', 'DH-1', '--json']);
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
const facts = writeWorkflows(relDir, { 'hornbook-task': ['provenance', 'verify', 'final-gate'], 'hornbook-selftest': ['x'] });
const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools, archon: { provider: 'claude' } }));
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD: '', HELPER }));
// The stand-in run says hello to this server and then waits, so a test can signal a run that is alive.
const sockets = [];
const server = net.createServer((sock) => { sockets.push(sock); sock.on('error', () => {}); });
// In a hook, not a top-level await: cases registered above would start before the rest of this setup ran.
before(() => listenOn(server, PIPE));
const TOUCHED = ['HB_HOME', 'NODE_OPTIONS', HB, 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY'];
const previous = Object.fromEntries(TOUCHED.map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
const restore = () => { for (const k of [HB, 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY']) delete process.env[k]; };
restore();
const endRecorded = async (f) => {
  try { const r = JSON.parse(fs.readFileSync(path.join(STATE, f), 'utf8')); await endRecordedPid(r.pid, r.startTime, { graceMs: 0 }); } catch { /* ended already */ }
};
after(async () => {
  for (const sock of sockets) sock.destroy();
  server.close();
  for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  for (const f of fs.existsSync(STATE) ? fs.readdirSync(STATE).filter((n) => /\.pid$/.test(n)) : []) await endRecorded(f);
});

const journalFile = path.join(p, '.harness/runs.jsonl');
const FAST = { confirmMs: 60000, pollMs: 20, heartbeatMs: 1000, spendMs: 3000, readMs: 30000 };
// The supervisor now records the ended run itself; wait until its own process has gone, so a later reset never races it.
async function waitSupervisor(log) {
  const pid = Number((fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').match(/supervisor-pid (\d+)/)?.[1]) || null;
  assert.ok(pid, `no supervisor-pid line in ${log}`);
  const file = path.join(STATE, `supervisor-${pid}.pid`);
  const end = performance.now() + 120000;
  for (;;) {
    let record = null;
    try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not written yet */ }
    let alive = true;
    try { process.kill(pid, 0); } catch (e) { alive = e.code !== 'ESRCH'; }
    if (!alive) return;
    // An unreadable start time proves nothing about a live process; only another start time shows the pid was reused.
    const startTime = record && startTimeOf(record.pid);
    if (startTime && startTime !== record.startTime) return;
    if (performance.now() > end) throw new Error(`the supervisor ${pid} did not finish`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
const state = () => JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
const calls = (sub) => {
  const f = path.join(STATE, 'argv.jsonl');
  const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return sub ? all.filter((a) => a[0] === sub) : all;
};
function fresh() {
  restore();
  resetStandInDirectory(fs, STATE);
  fs.rmSync(journalFile, { force: true });
  publishStandInState(fs, STATE, { runs: [] });
}
test('fixture reset preserves an active state publisher', () => {
  fresh();
  let called = false;
  const controlledFs = { ...fs, renameSync(from, to) {
    called = true;
    assert.ok(fs.existsSync(from));
    fresh();
    assert.ok(fs.existsSync(from), 'fixture reset must not remove another writer temporary file');
    fs.renameSync(from, to);
  } };
  publishStandInState(controlledFs, STATE, { runs: ['published'] });
  assert.equal(called, true);
  assert.deepEqual(state(), { runs: ['published'] });
});

// Waits until this launch's Archon has ended, which its own supervisor log says, and only then reads the run list: an
// open state.json can make Windows refuse the stand-in's rename. An end without completion fails at once with that log.
const waitForCompletion = ({ run, log }) => new Promise((resolve, reject) => {
  let done = false;
  const finish = (error) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    clearInterval(recheck);
    if (error) reject(error); else resolve();
  };
  const check = (late) => {
    if (done) return;
    try {
      const text = fs.readFileSync(log, 'utf8');
      const code = text.match(/^archon exited (\S+)$/m)?.[1];
      if (!code && !late) return;
      const status = state().runs.find((r) => r.id === run)?.status ?? 'not listed';
      if (code === '0' && status === 'completed') finish();
      else finish(new Error(`run ${run}: ${code ? `the stand-in exited ${code}` : 'timed out waiting for the stand-in to exit'} while the run was ${status}; ${log}:\n${text}`));
    } catch (error) { finish(error); }
  };
  const recheck = setInterval(check, 250);
  const timer = setTimeout(() => check(true), 60000);
  check();
});
// Whether a wait has not settled yet, once everything already due has run.
const open = (wait) => Promise.race([wait.then(() => false, () => false), new Promise((resolve) => setImmediate(resolve, true))]);
test('completion is seen on the timer and other completed runs are ignored', async t => {
  fresh();
  const started = { run: UUID, log: path.join(root, 'completion.log') };
  fs.writeFileSync(started.log, 'supervisor-pid 2147483647\n');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const clear = t.mock.method(globalThis, 'clearInterval');
  const waiting = waitForCompletion(started);
  publishStandInState(fs, STATE, { runs: [{ id: 'other', status: 'completed' }, { id: UUID, status: 'running' }] });
  t.mock.timers.tick(1000);
  assert.equal(await open(waiting), true);
  publishStandInState(fs, STATE, { runs: [{ id: UUID, status: 'completed' }] });
  fs.appendFileSync(started.log, 'archon exited 0\n');
  t.mock.timers.tick(1000);
  assert.equal(await open(waiting), false, 'the timer must see the completion');
  await waiting;
  // Another run's completion never stands in for this one, even after a clean exit.
  publishStandInState(fs, STATE, { runs: [{ id: 'other', status: 'completed' }] });
  await assert.rejects(waitForCompletion(started), new RegExp(`run ${UUID}: the stand-in exited 0 while the run was not listed`));
  // A stand-in that never ends fails at the sixty second deadline and not before.
  fs.writeFileSync(started.log, 'supervisor-pid 2147483647\n');
  publishStandInState(fs, STATE, { runs: [{ id: UUID, status: 'running' }] });
  const stuck = assert.rejects(waitForCompletion(started), new RegExp(`run ${UUID}: timed out .* while the run was running`));
  t.mock.timers.tick(59999);
  assert.equal(await open(stuck), true);
  t.mock.timers.tick(1);
  assert.equal(await open(stuck), false);
  assert.equal(clear.mock.callCount(), 3, 'each of the three waits ends its timer once');
  await stuck;
});

// DH-2609: a stand-in that ended without publishing completion must be reported from its own launch log, not at the deadline.
test('a stand-in that exits before completion is reported with its log before the deadline', async t => {
  fresh();
  const started = { run: UUID, log: path.join(root, 'premature.log') };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const clear = t.mock.method(globalThis, 'clearInterval');
  publishStandInState(fs, STATE, { runs: [{ id: 'other', status: 'completed' }, { id: UUID, status: 'running' }] });
  fs.writeFileSync(started.log, 'supervisor-pid 2147483647\nEPERM: operation not permitted, rename\n');
  const outcome = waitForCompletion(started).then(() => null, (error) => error);
  fs.appendFileSync(started.log, 'archon exited 1\n');
  t.mock.timers.tick(1000);
  assert.equal(await open(outcome), false, 'a premature exit must end the wait before the deadline');
  assert.equal(clear.mock.callCount(), 1);
  assert.match((await outcome).message, new RegExp(`${UUID}.*exited 1.*running[\\s\\S]*EPERM: operation not permitted`));
});
test('a supervisor whose start time cannot be read is still waited for while it lives', async t => {
  fresh();
  const pid = 2147483647; // No such process, so its start time reads as null, as a failed PowerShell read does on Windows.
  const log = path.join(root, 'supervisor.log');
  fs.writeFileSync(log, `supervisor-pid ${pid}\n`);
  fs.writeFileSync(path.join(STATE, `supervisor-${pid}.pid`), JSON.stringify({ pid, startTime: 'recorded' }));
  let probes = 0;
  t.mock.method(process, 'kill', (target, signal) => {
    assert.deepEqual([target, signal], [pid, 0]);
    probes += 1;
    if (probes > 1) throw Object.assign(new Error('ended'), { code: 'ESRCH' });
    return true;
  });
  await waitSupervisor(log);
  assert.equal(probes, 2, 'an unreadable start time is no proof that a live supervisor ended');
});

// Starts a real detached launch under a run id of its own, lets its stand-in complete only once the launch is confirmed,
// and returns the launch line after that stand-in and its supervisor have ended.
async function launchToCompletion(env, ...flags) {
  fresh();
  const run = randomUUID();
  fs.writeFileSync(path.join(STATE, 'run.id'), run);
  flag('complete.on.signal', ...flags);
  let onConnection;
  const connected = new Promise((resolve) => { onConnection = resolve; });
  server.once('connection', onConnection);
  try {
    const { started, ...failed } = await withEnv(env, () => launchDetached(p, 'hornbook-selftest', 'x', { noWorktree: true, actor: 'claude:test', timing: FAST }));
    assert.ok(started, JSON.stringify(failed));
    assert.equal(started.run, run);
    connected.then((sock) => sock.write('finish'));
    try { await waitForCompletion(started); } catch (error) {
      // End a stuck stand-in by its own record so its supervisor can finish, and report the first failure.
      await endRecorded('run.pid');
      await waitSupervisor(started.log).catch((e) => { error.message += `\n${e.message}`; });
      throw error;
    }
    await waitSupervisor(started.log);
    const line = journalLines(p).find((l) => l.launch === started.launch);
    assert.equal(line.run, run);
    return line;
  } finally { server.off('connection', onConnection); }
}

// A started promise keeps the environment until it settles: a recovery reads it again after it recorded the try before it.
const withEnv = (env, fn) => {
  Object.assign(process.env, env);
  let result;
  try { result = fn(); } finally { if (typeof result?.finally !== 'function') restore(); }
  return typeof result?.finally === 'function' ? result.finally(restore) : result;
};
const stderrOf = (fn) => {
  const lines = [];
  const write = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try { fn(); } finally { console.error = write; }
  return lines;
};

describe('the launch', () => {
  test('a launch on a non-baseline engine prepares the run once in that engine home', () => {
    fresh();
    const prep = prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true });
    const base = process.env.ARCHON_HOME ?? path.join(os.homedir(), '.archon');
    const home = path.join(base, 'hornbook-engines', 'test');
    assert.equal(prep.plain.ARCHON_HOME, home, 'the run reads are bound to the engine home');
    assert.equal(prep.env.ARCHON_HOME, home, 'Archon is started in the same engine home, not one below it');
  });

  test('prints one line naming the folder and the removed variables, and hands the folder to Archon without them', () => {
    fresh();
    const lines = stderrOf(() => {
      withEnv({ [HB]: WORK, CLAUDE_CONFIG_DIR: AMBIENT, ANTHROPIC_API_KEY: 'secret-value' }, () => {
        const prep = prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true });
        assert.equal(prep.env.CLAUDE_CONFIG_DIR, WORK);
        assert.equal('ANTHROPIC_API_KEY' in prep.env, false);
        assert.deepEqual(prep.claudeConfig, { dir: WORK, source: HB });
      });
    });
    const named = lines.filter((l) => l.includes(WORK));
    assert.equal(named.length, 1, lines.join('\n'));
    assert.match(named[0], /ANTHROPIC_API_KEY/);
    assert.equal(lines.some((l) => l.includes('secret-value')), false, 'no value is printed');
  });

  test('a launch with nothing set prints nothing, passes the ambient folder through and records the folder in force', () => {
    fresh();
    const lines = stderrOf(() => {
      withEnv({ CLAUDE_CONFIG_DIR: AMBIENT, ANTHROPIC_API_KEY: 'k' }, () => {
        const prep = prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true });
        assert.equal(prep.env.CLAUDE_CONFIG_DIR, AMBIENT);
        assert.equal(prep.env.ANTHROPIC_API_KEY, 'k');
        assert.deepEqual(prep.claudeConfig, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
      });
    });
    assert.equal(lines.some((l) => l.includes('Claude config folder')), false);
    assert.deepEqual(withEnv({}, () => prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true }).claudeConfig), { dir: path.join(os.homedir(), '.claude'), source: 'default' });
  });

  test('a bad HB_CLAUDE_CONFIG_DIR is refused before Archon is started', () => {
    fresh();
    for (const value of ['relative', path.join(root, 'missing'), AN_FILE]) {
      assert.throws(() => withEnv({ [HB]: value }, () => prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true })), new RegExp(HB));
    }
    assert.deepEqual(calls('run'), []);
  });

  // A foreground run's launch line carries the folder whether Archon's output names the run or hb finds the id from the run list.
  for (const [how, flags] of [['Archon names the run', ['run.completes']], ['hb finds the run from the run list', ['run.completes', 'print.none']]]) {
    test(`a foreground run records its folder on its launch line when ${how}`, async () => {
      fresh();
      flag(...flags);
      const lines = [];
      const write = console.error;
      console.error = (...a) => lines.push(a.join(' '));
      let result;
      try { result = await withEnv({ [HB]: WORK, ANTHROPIC_API_KEY: 'secret-value' }, () => runWorkflow(p, 'hornbook-selftest', 'x', { noWorktree: true, pollMs: 20, queryTimeout: 30000 })).catch((e) => e); } finally { console.error = write; }
      const rows = fs.readFileSync(journalFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.run === UUID);
      assert.deepEqual(rows.map((l) => l.claudeConfig), rows.map(() => ({ dir: WORK, source: HB })), `${rows.length} lines; ${result?.message ?? ''}`);
      assert.ok(rows.length >= 1);
      assert.equal(lines.filter((l) => l.includes(WORK)).length, 1, lines.join('\n'));
    });
  }

  // DH-1010: a DeepSeek release's steps write their transcripts into the ambient folder, so the launch records that
  // folder (hb chose none, so no folder line) and the value reaches every line of runs.jsonl for the run.
  test('a DeepSeek launch records the ambient folder and prints no folder line', async () => {
    fresh();
    flag('run.completes');
    // release.json is outside the release content hash, so the active release can map a DeepSeek step for this test only.
    const file = path.join(relDir, 'release.json');
    const original = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(original), archon: { provider: 'claude', models: { 'hornbook-selftest': { x: pick('claude', 'deepseek-flash') } } } }));
    const lines = [];
    const write = console.error;
    console.error = (...a) => lines.push(a.join(' '));
    let result;
    try {
      result = await withEnv({ CLAUDE_CONFIG_DIR: AMBIENT, DEEPSEEK_API_KEY: 'd', [HB]: WORK }, () => runWorkflow(p, 'hornbook-selftest', 'x', { noWorktree: true, pollMs: 20, queryTimeout: 30000 })).catch((e) => e);
    } finally {
      console.error = write;
      fs.writeFileSync(file, original);
    }
    const rows = fs.readFileSync(journalFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.run === UUID);
    assert.deepEqual(rows.map((l) => l.claudeConfig), rows.map(() => ({ dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' })), `${rows.length} lines; ${result?.message ?? ''}`);
    assert.ok(rows.length >= 2, `a launch line and a verdict line; ${result?.message ?? ''}`);
    assert.equal(lines.some((l) => l.includes('Claude config folder')), false, lines.join('\n'));
  });

  for (const [name, env, expected] of [
    ['HB_CLAUDE_CONFIG_DIR', { [HB]: WORK, CLAUDE_CONFIG_DIR: AMBIENT }, { dir: WORK, source: HB }],
    ['CLAUDE_CONFIG_DIR', { CLAUDE_CONFIG_DIR: AMBIENT }, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' }],
    ['the default', {}, { dir: path.join(os.homedir(), '.claude'), source: 'default' }],
  ]) {
    test(`a detached launch records the folder from ${name} on its launch line`, async () => {
      assert.deepEqual((await launchToCompletion(env)).claudeConfig, expected);
    });
  }

  test('a detached launch whose stand-in cannot publish completion fails with its exit code and output', async () => {
    await assert.rejects(launchToCompletion({}, 'complete.refused'), /the stand-in exited 1 while the run was running;[\s\S]*EPERM: injected refusal of the completion rename/);
  });
});

// A detached launch whose Archon prints no run id still records the folder: the supervisor finds the run from the run list.
describe('a run found from the run list', () => {
  test('a detached launch records the folder on the launch line of a run Archon lists without printing', async () => {
    assert.deepEqual((await launchToCompletion({ [HB]: WORK }, 'print.none')).claudeConfig, { dir: WORK, source: HB });
  });

  test('a signal before Archon names the run still records the folder on the run it cancels', async () => {
    fresh();
    flag('print.none');
    const hello = new Promise((resolve) => server.once('connection', (sock) => { sock.once('data', resolve); }));
    const signals = new EventEmitter();
    const run = withEnv({ [HB]: WORK }, () => runWorkflow(p, 'hornbook-selftest', 'x', { noWorktree: true, signals, pollMs: 20, queryTimeout: 30000 }));
    await hello;
    signals.emit('SIGINT');
    const result = await run;
    assert.equal(result.run, UUID);
    assert.deepEqual(journalLines(p).filter((l) => l.run === UUID).map((l) => l.claudeConfig), [{ dir: WORK, source: HB }]);
  });
});

// A stopped hornbook-task run of DH-1 on a real worktree, whose launch line names the Claude config folder (or none: a run
// recorded before this change).
let runs = 0;
function sourceRun(recorded, ledger) {
  runs += 1;
  const run = `00000000-0000-4000-8000-${String(runs).padStart(12, '0')}`;
  const branch = `hb/hornbook-task-cc-${runs}`;
  const wt = path.join(root, `wt-${runs}`);
  git(p, 'fetch', '-q', 'origin');
  git(p, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-1');
  if (ledger) {
    fs.writeFileSync(path.join(wt, '.harness/ledger.json'), JSON.stringify(ledger));
    git(wt, 'add', '.harness/ledger.json');
    git(wt, 'commit', '-q', '-m', 'baseline ledger of the reuse release');
  }
  const baseline = git(wt, 'rev-parse', 'HEAD');
  const text = `Backlog task DH-1 (version ${show.version.slice(0, 12)}): Task 1\nHost launch branch: ${branch}`;
  const proof = { task: 'DH-1', branch, taskBranch: 'hb/task/DH-1', actor: 'codex:w1', version: show.version,
    claimBaseline: claimed.claim.baseline, claimReceipt: claimed.claim.receipt, baseline, release: ledger?.release ?? 'test', messageHash: createHash('sha256').update(text).digest('hex') };
  fs.appendFileSync(journalFile, JSON.stringify({ run, workflow: 'hornbook-task', deliveryLaunch: proof, ...(recorded && { claudeConfig: recorded }) }) + '\n');
  const art = path.join(root, 'arch/artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run, workflow: 'hornbook-task', task: text, branch, baseline, claimBaseline: claimed.claim.baseline,
    release: ledger?.release ?? 'test', builder: { fingerprint: builder.fingerprint }, lockFingerprint, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } }));
  fs.writeFileSync(path.join(STATE, 'state.json'), JSON.stringify({ runs: [{ id: run, workflow_name: 'hornbook-task', status: 'failed', user_message: text, working_path: wt,
    checkout_baseline: { commit: baseline }, transcript_path: path.join(root, 'arch/logs', `${run}.jsonl`), started_at: '2026-11-10T00:00:00.000Z',
    completed_at: '2026-11-10T01:00:00.000Z', nodes: [{ nodeId: 'implement', state: 'failed' }] }] }));
  return { run, art };
}
const resume = (run) => recoverRun(p, { mode: 'resume', runId: run, actor: 'codex:w1', timing: FAST });

describe('hb run --resume and hb run --check', () => {
  test('a resume under another folder is refused, naming both folders, before anything is written or launched', async () => {
    fresh();
    const r = sourceRun({ dir: WORK, source: HB });
    const before = fs.readFileSync(journalFile, 'utf8');
    for (const env of [{ [HB]: OTHER }, { CLAUDE_CONFIG_DIR: AMBIENT }, {}]) {
      await assert.rejects(withEnv(env, () => resume(r.run)), (e) => e.message.includes(WORK) && e.message.includes(HB) && /resolves .* \(from /.test(e.message) && /nothing launched/.test(e.message)
        && e.message.includes(Object.values(env)[0] ?? path.join(os.homedir(), '.claude')));
    }
    assert.equal(fs.readFileSync(journalFile, 'utf8'), before);
    assert.deepEqual(calls('resume'), []);
  });

  test('a resume under the recorded folder continues, and the check reports the launch value from any environment', async () => {
    fresh();
    flag('resume.completes');
    const r = sourceRun({ dir: WORK, source: HB });
    const started = await withEnv({ [HB]: WORK }, () => resume(r.run));
    assert.deepEqual([started.started.mode, started.started.status], ['resume', 'completed']);
    assert.deepEqual(calls('resume'), [['resume', r.run]]);
    const check = await withEnv({ [HB]: OTHER, CLAUDE_CONFIG_DIR: AMBIENT }, () => checkRun(p, r.run, 'claude:coord'));
    assert.ok(check.recorded);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.art, 'run-record.json'), 'utf8')).claudeConfig, { dir: WORK, source: HB });
    assert.deepEqual(journalLines(p).find((l) => l.run === r.run && l.verdict).claudeConfig, { dir: WORK, source: HB });
  });

  // AC #5: the folder is compared by directory, so the recorded HB folder and the same directory reached through
  // CLAUDE_CONFIG_DIR are one folder for a resume and its record, while a different directory is still refused.
  test('a recorded folder reached through either variable is one folder, and a different one is refused', async () => {
    fresh();
    flag('resume.completes');
    const same = sourceRun({ dir: WORK, source: HB });
    const started = await withEnv({ CLAUDE_CONFIG_DIR: WORK }, () => resume(same.run));
    assert.deepEqual([started.started.mode, started.started.status], ['resume', 'completed']);
    const check = await withEnv({ CLAUDE_CONFIG_DIR: WORK }, () => checkRun(p, same.run, 'claude:coord'));
    assert.ok(check.recorded);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(same.art, 'run-record.json'), 'utf8')).claudeConfig, { dir: WORK, source: HB });
    const other = sourceRun({ dir: WORK, source: HB });
    await assert.rejects(withEnv({ CLAUDE_CONFIG_DIR: OTHER }, () => resume(other.run)), (e) => e.message.includes(WORK) && e.message.includes(OTHER) && /nothing launched/.test(e.message));
    assert.equal(calls('resume').filter((c) => c[1] === other.run).length, 0);
  });

  test('a run recorded as launched on the default folder is refused under another one and resumes under the default', async () => {
    fresh();
    flag('resume.completes');
    const dir = path.join(os.homedir(), '.claude');
    const ambient = sourceRun({ dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
    await assert.rejects(withEnv({ [HB]: WORK }, () => resume(ambient.run)), (e) => e.message.includes(`unset ${HB} and set CLAUDE_CONFIG_DIR to ${AMBIENT}`));
    const r = sourceRun({ dir, source: 'default' });
    // The fix never tells a default-folder run to set HB_CLAUDE_CONFIG_DIR, which would switch on the credential removal.
    await assert.rejects(withEnv({ [HB]: WORK }, () => resume(r.run)), (e) => e.message.includes(dir) && e.message.includes(WORK) && /unset HB_CLAUDE_CONFIG_DIR and CLAUDE_CONFIG_DIR/.test(e.message) && !/run \S+ run was/.test(e.message));
    assert.equal((await withEnv({}, () => resume(r.run))).started.status, 'completed');
  });

  // DH-1010: the value a DeepSeek release resolves is the one the existing recording carries into runs.jsonl and run-record.json.
  test('the folder a DeepSeek release resolves reaches the recording of its run', async () => {
    fresh();
    flag('resume.completes');
    const resolved = claudeConfig(deepseek.archon, { CLAUDE_CONFIG_DIR: AMBIENT });
    assert.deepEqual(resolved, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
    const r = sourceRun(resolved);
    const started = await withEnv({ CLAUDE_CONFIG_DIR: AMBIENT }, () => resume(r.run));
    assert.equal(started.started.status, 'completed');
    await checkRun(p, r.run, 'claude:coord');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.art, 'run-record.json'), 'utf8')).claudeConfig, resolved);
    assert.deepEqual(journalLines(p).find((l) => l.run === r.run && l.verdict).claudeConfig, resolved);
  });

  test('a run recorded before this change resumes as today, under any folder, and its record carries no folder', async () => {
    fresh();
    flag('resume.completes');
    const r = sourceRun(null);
    const started = await withEnv({ [HB]: WORK }, () => resume(r.run));
    assert.equal(started.started.status, 'completed');
    await checkRun(p, r.run, 'claude:coord');
    assert.equal('claudeConfig' in JSON.parse(fs.readFileSync(path.join(r.art, 'run-record.json'), 'utf8')), false);
    assert.equal(state().runs[0].status, 'completed');
  });
});

// A release that reuses the person's copy of one skill: the baseline ledger records its hash, and verifyRun checks that
// copy in the folder the run recorded, not in the folder of this shell.
describe('hb run --check reads the reused skills of the recorded folder', () => {
  const reuseDir = path.join(p, '.harness/releases/reuse');
  fs.mkdirSync(reuseDir, { recursive: true });
  writeWorkflows(reuseDir, { 'hornbook-task': ['provenance', 'verify', 'final-gate'], 'hornbook-selftest': ['x'] });
  const copy = (dir, text) => { fs.mkdirSync(path.join(dir, 'mine'), { recursive: true }); fs.writeFileSync(path.join(dir, 'mine/SKILL.md'), text); };
  copy(path.join(reuseDir, 'skills'), 'pinned\n');
  const reuseLock = writeLock(reuseDir, tools);
  fs.writeFileSync(path.join(reuseDir, 'release.json'), JSON.stringify({ id: 'reuse', skills: { mine: { surfaces: ['claude'], reuse: true } }, content: releaseContent(reuseDir), lockFingerprint: reuseLock,
    gates: facts.gates, sessions: facts.sessions, tools, archon: { provider: 'claude' } }));
  const ledger = { release: 'reuse', files: ledgerFiles(reuseDir), preexisting: {}, reused: { 'claude:mine': treeHash(path.join(reuseDir, 'skills/mine')) } };
  const reusedProblems = (r) => verifyRun(p, r.run, 'hornbook-task').problems.filter((x) => x.startsWith('reused skill'));

  test('the copy in the recorded folder is judged, whatever the default folder holds', () => {
    fresh();
    copy(path.join(WORK, 'skills'), 'pinned\n');
    const r = sourceRun({ dir: WORK, source: HB }, ledger);
    assert.deepEqual(reusedProblems(r), []);
    fs.writeFileSync(path.join(WORK, 'skills/mine/SKILL.md'), 'changed\n');
    assert.equal(reusedProblems(r).length, 1, 'a changed copy in the recorded folder is reported');
    fs.rmSync(path.join(WORK, 'skills'), { recursive: true });
    copy(path.join(home, '.claude/skills'), 'pinned\n');
    assert.equal(reusedProblems(r).length, 1, 'the default folder is not consulted for a run recorded elsewhere');
  });

  test('a run recorded on the default folder, or with no folder, is judged by the default skills', () => {
    fresh();
    fs.rmSync(path.join(home, '.claude/skills'), { recursive: true, force: true });
    for (const recorded of [{ dir: path.join(home, '.claude'), source: 'default' }, null]) {
      const r = sourceRun(recorded, ledger);
      assert.equal(reusedProblems(r).length, 1);
      copy(path.join(home, '.claude/skills'), 'pinned\n');
      assert.deepEqual(reusedProblems(r), []);
      fs.rmSync(path.join(home, '.claude/skills'), { recursive: true });
    }
  });
});

// DH-933: a release that maps a step to a vendor with a key variable (a pick's `key`) needs the variable at a resume too.
describe('a key variable a mapped step needs', () => {
  const piRelease = { provider: 'claude', providers: ['claude', 'pi'], models: { 'hornbook-task': { implement: { provider: 'pi', model: 'openai/gpt-6.1-terra', effort: 'high', key: 'OPENAI_API_KEY' } } } };

  test('a resume is refused without it before Archon is asked to resume, and is prepared with it', async () => {
    fresh();
    // release.json is outside the release's content hash, so the active release can map a pi step for this test only.
    const file = path.join(relDir, 'release.json');
    const original = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(original), archon: piRelease }));
    try {
      const r = sourceRun(null);
      for (const env of [{}, { OPENAI_API_KEY: '' }, { OPENAI_API_KEY: '  ' }]) {
        await assert.rejects(withEnv(env, () => resume(r.run)), { message: 'OPENAI_API_KEY is not set; this release runs AI steps that need it. Set it in your environment, not in a file' });
      }
      // With the key, the preparation that every resume starts with hands it to the run; no supervisor is started here.
      const prep = withEnv({ OPENAI_API_KEY: 'made-up-key' }, () => prepareRecovery(p, { mode: 'resume', runId: r.run, actor: 'codex:w1' }));
      assert.equal(prep.env.OPENAI_API_KEY, 'made-up-key');
      assert.deepEqual(calls('resume'), []);
    } finally {
      fs.writeFileSync(file, original);
    }
  });
});
