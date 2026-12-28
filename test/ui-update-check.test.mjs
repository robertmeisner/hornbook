// DH-1600: the Setup view's Updates on GitHub row and its idle-only, once-a-day check. The GitHub lookup (the process
// runner), the ancestry check, the origin, the run lists, the clock and the environment are injected, so no test makes a
// network call or reads a real run list; the cache is a file under the test folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { rejectedGitConfig } from './ui-git-config-fixture.mjs';
import { SETUP_VIEW } from '../src/ui-setup.mjs';
import { COOLDOWN_MS, IDLE_MS, LOOKUP_MS, updateChecker } from '../src/ui-update-check.mjs';

const HEAD = 'a'.repeat(40);
const TAG = 'b'.repeat(40);
const URL = 'https://github.com/acme/hb';
const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-01T08:00:00Z');
const ENV = { PATH: process.env.PATH ?? '' };
const PROJECTS = [{ dir: 'one', name: 'one' }, { dir: 'two', name: 'two' }];
const refs = (...tags) => [`${HEAD}\tHEAD`, ...tags.map((t) => `${TAG}\trefs/tags/${t}`)].join('\n') + '\n';

let n = 0;
// A checker over a fresh cache file and an hb checkout at 0.12.0, with every seam counted; `opts` replaces any of them.
function rig(opts = {}) {
  const dir = path.join(TEST_TMP, `case-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '0.12.0' }));
  const r = { dir, cache: path.join(dir, 'store', 'ui-update-check.json'), clock: T0, calls: [], reads: 0, lists: { one: { runs: [] }, two: { runs: [] } } };
  r.make = (more = {}) => updateChecker({
    env: ENV, root: dir, origin: () => `${URL}.git`, cache: r.cache, now: () => r.clock,
    runner: async (file, args, options) => { r.calls.push({ file, args, options }); return { stdout: refs('v0.11.0') }; },
    ancestor: async () => 0,
    runs: async (p) => { r.reads += 1; const l = r.lists[p.dir]; if (l instanceof Error) throw l; return l; },
    ...opts, ...more,
  });
  r.checker = r.make();
  r.tick = async (at, checker = r.checker) => { r.clock = at; await checker.tick(PROJECTS); };
  r.entry = () => JSON.parse(fs.readFileSync(r.cache, 'utf8'))[URL];
  return r;
}

// The Setup view as a page request renders it, with stub sources for the other parts and the checker's status.
const page = () => ({ key: 'one', name: 'one', dir: path.join(TEST_TMP, 'no-project'), release: 'rel-1', ledger: 'f'.repeat(40) });
const READERS = { doctor: async () => ({}), release: () => ({ version: '1.0.0' }), manifest: () => ({}), settings: () => ({}), task: async () => ({}), env: {} };
async function render(project, checker) {
  const html = await SETUP_VIEW.route({ project, parts: ['p', 'one', 'setup'], setup: { ...READERS, updates: () => checker.status() } });
  const release = /<section[^>]*id="release"[\s\S]*?<\/section>/.exec(html)[0];
  const row = /<dt>Updates on GitHub<\/dt><dd>([\s\S]*?)<\/dd>/.exec(release)?.[1];
  assert.ok(row !== undefined, 'the Release part has an Updates on GitHub row');
  return { html: row, text: row.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() };
}

test('idle: busy or unknown delivery never checks', async () => {
  const r = rig();
  // An expired cache: the last check is older than a day.
  fs.mkdirSync(path.dirname(r.cache), { recursive: true });
  fs.writeFileSync(r.cache, JSON.stringify({ [URL]: { startedAt: new Date(T0 - COOLDOWN_MS - MIN).toISOString(), checkedAt: new Date(T0 - COOLDOWN_MS - MIN).toISOString(), result: { head: HEAD, release: null, newerSource: false } } }));
  r.lists.two = { runs: [{ id: 'run-1', status: 'running' }] };
  for (let m = 0; m <= 30; m += 1) await r.tick(T0 + m * MIN);
  assert.equal(r.calls.length, 0, 'a run in progress in any project holds the check for 30 minutes');
  r.lists.two = new Error('Archon run list gave no answer within 30 seconds');
  for (let m = 31; m <= 60; m += 1) await r.tick(T0 + m * MIN);
  r.lists.two = { error: 'unreadable' };
  for (let m = 61; m <= 90; m += 1) await r.tick(T0 + m * MIN);
  assert.equal(r.calls.length, 0, 'an unreadable list counts as busy');
  r.lists.two = { runs: [] };
  const idle = T0 + 100 * MIN;
  for (let m = 0; m < 15; m += 1) await r.tick(idle + m * MIN);
  await r.tick(idle + IDLE_MS - 1);
  assert.equal(r.calls.length, 0, 'zero-run lists for less than 15 minutes start no lookup');
  r.lists.one = { runs: [{ id: 'run-2', status: 'paused' }] };
  await r.tick(idle + IDLE_MS - 1);
  r.lists.one = { runs: [] };
  await r.tick(idle + IDLE_MS);
  await r.tick(idle + IDLE_MS + 14 * MIN);
  assert.equal(r.calls.length, 0, 'a run in progress clears the idle start');
  await r.tick(idle + IDLE_MS + 15 * MIN);
  assert.equal(r.calls.length, 1, 'the first tick after 15 minutes of readable zero-run lists makes exactly one lookup');
  await r.tick(idle + IDLE_MS + 16 * MIN);
  assert.equal(r.calls.length, 1);
});

test('cooldown: one check per repository a day', async () => {
  for (const [kind, answer] of [
    ['success', () => ({ stdout: refs('v0.13.0') })],
    ['failure', () => { throw Object.assign(new Error('Command failed'), { stderr: 'fatal: unable to access: Could not resolve host: github.com\n' }); }],
  ]) {
    const calls = [];
    const r = rig({ runner: async (file, args) => { calls.push(args); return answer(); } });
    await r.tick(T0);
    await r.tick(T0 + IDLE_MS);
    assert.equal(calls.length, 1, `${kind}: the first idle check looks up once`);
    assert.ok(r.entry().checkedAt && r.entry().result, `${kind}: the result is recorded with its checked-at time`);
    const reads = r.reads;
    for (let m = 1; m < 24 * 60; m += 30) await r.tick(T0 + IDLE_MS + m * MIN);
    const second = r.make();
    for (let m = 1; m < 24 * 60; m += 60) await r.tick(T0 + IDLE_MS + m * MIN, second);
    const project = page();
    for (let i = 0; i < 20; i += 1) await render(project, i % 2 ? second : r.checker);
    assert.equal(r.reads, reads, `${kind}: within 24 hours a tick reads no run list, in either hb ui, and no page request reads one`);
    assert.equal(calls.length, 1, `${kind}: within 24 hours no tick, second hb ui state or page request looks up`);
    const due = T0 + IDLE_MS + COOLDOWN_MS;
    await r.tick(due);
    assert.equal(r.reads, reads + 2, `${kind}: after 24 hours the tick reads each project's run list`);
    await r.tick(due + IDLE_MS - 1);
    assert.equal(calls.length, 1);
    await r.tick(due + IDLE_MS);
    assert.equal(calls.length, 2, `${kind}: the first tick after 24 hours and 15 idle minutes makes one lookup`);
  }
});

test('states: the Setup row tells source, release and unavailable apart', async () => {
  const shown = rig();
  const project = page();
  assert.equal((await render(project, shown.checker)).text, 'not checked yet; checks after 15 minutes with no runs in progress');
  const cases = [
    ['newer release', { stdout: refs('v0.11.0', 'v0.13.0', 'v0.14.0-rc.1') }, 0, /^newer release 0\.13\.0 checked \d{1,2} [A-Z][a-z]{2} 20\d\d, \d\d:\d\d UTC$/, [`${URL}/releases/tag/v0.13.0`]],
    ['newer source, remote HEAD missing locally', { stdout: refs('v0.12.0') }, 128, new RegExp(`^newer source ${HEAD.slice(0, 12)} checked .+ UTC$`), [`${URL}/commit/${HEAD}`]],
    ['newer source, not an ancestor', { stdout: refs() }, 1, new RegExp(`^newer source ${HEAD.slice(0, 12)} checked .+ UTC$`), [`${URL}/commit/${HEAD}`]],
    ['both', { stdout: refs('v1.0.0') }, 1, new RegExp(`^newer release 1\\.0\\.0 and source ${HEAD.slice(0, 12)} checked .+ UTC$`), [`${URL}/releases/tag/v1.0.0`, `${URL}/commit/${HEAD}`]],
    ['current', { stdout: refs('v0.12.0') }, 0, /^current checked .+ UTC$/, []],
    ['unavailable', new Error('Command failed: git ls-remote\nfatal: unable to access: Could not resolve host: github.com'), 0, /^unavailable fatal: unable to access: Could not resolve host: github\.com checked .+ UTC$/, []],
  ];
  let at = T0;
  for (const [name, answer, held, expected, links] of cases) {
    // Another hb ui writes the result after this page started; the page's next render shows it.
    const writer = shown.make({ runner: async () => { if (answer instanceof Error) throw answer; return answer; }, ancestor: async () => held });
    at += 2 * COOLDOWN_MS;
    await shown.tick(at, writer);
    await shown.tick(at + IDLE_MS, writer);
    const row = await render(project, shown.checker);
    assert.match(row.text, expected, name);
    for (const link of links) assert.ok(row.html.includes(`href="${link}"`), `${name}: links ${link}`);
    if (!links.length) assert.ok(!row.html.includes('href='), `${name}: no link`);
  }
});

test('safe: one credential-free bounded https ls-remote', async (t) => {
  for (const [reason, opts] of [
    ['not checked: effective URL is not an unambiguous GitHub repository', { origin: () => 'https://gitlab.com/acme/hb.git' }],
    ['not checked: this hb has no source checkout', { root: null }],
    ['not checked: HB_NO_UPDATE_CHECK is set', { env: { ...ENV, HB_NO_UPDATE_CHECK: '1' } }],
  ]) {
    const r = rig(opts);
    await r.tick(T0);
    await r.tick(T0 + IDLE_MS);
    assert.equal(r.calls.length, 0, `${reason}: no runner call`);
    assert.equal(r.reads, 0, `${reason}: no run list read`);
    assert.equal((await render(page(), r.checker)).text, reason);
  }
  const env = {
    ...ENV, GIT_ASKPASS: '/bin/askpass', SSH_ASKPASS: '/bin/askpass', GIT_DIR: '/x/.git',
    GIT_CONFIG_GLOBAL: rejectedGitConfig(t), GIT_CONFIG_PARAMETERS: "'url.git@github.com:.insteadof'='https://github.com/'",
    Git_Config_Count: 'invalid', Git_AskPass: 'prompt', Ssh_AskPass: 'prompt', Git_Allow_Protocol: 'file',
  };
  let emptyConfig;
  for (const origin of ['https://github.com/acme/hb.git', 'git@github.com:acme/hb.git']) {
    const r = rig({ env, origin: () => origin });
    await r.tick(T0);
    await r.tick(T0 + IDLE_MS);
    assert.equal(r.calls.length, 1, origin);
    const [{ file, args, options }] = r.calls;
    assert.equal(file, 'git');
    assert.deepEqual(args, ['ls-remote', URL, 'HEAD', 'refs/tags/*'], `${origin}: only ls-remote on the canonical https URL`);
    assert.equal(options.timeout, LOOKUP_MS);
    assert.equal(LOOKUP_MS, 10000);
    assert.equal(options.env.GIT_CONFIG_NOSYSTEM, '1');
    if (!emptyConfig) {
      emptyConfig = options.env.GIT_CONFIG_GLOBAL;
      assert.ok(emptyConfig);
      const config = spawnSync(file, ['config', '--global', '--list'], { ...options, encoding: 'utf8', windowsHide: true });
      assert.equal(config.status, 0, config.error?.message ?? config.stderr);
      assert.equal(config.stdout, '');
    } else assert.equal(options.env.GIT_CONFIG_GLOBAL, emptyConfig);
    assert.equal(options.env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(options.env.GIT_ALLOW_PROTOCOL, 'https');
    for (const name of ['GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_CONFIG_PARAMETERS', 'GIT_DIR', 'Git_Config_Count', 'Git_AskPass', 'Ssh_AskPass', 'Git_Allow_Protocol']) {
      assert.ok(!(name in options.env), `${name} is cleared`);
    }
    assert.equal(options.cwd, path.parse(os.tmpdir()).root, 'run outside any repository');
  }
  const r = rig({ runner: async (file, args, options) => { r.calls.push({ file, args, options }); throw Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }); } });
  await r.tick(T0);
  await r.tick(T0 + IDLE_MS);
  for (let m = 1; m <= 60; m += 1) await r.tick(T0 + IDLE_MS + m * MIN);
  assert.equal(r.calls.length, 1, 'a timed-out lookup is not retried');
  assert.deepEqual(r.entry().result, { reason: 'no answer within 10 seconds' });
  assert.match((await render(page(), r.checker)).text, /^unavailable no answer within 10 seconds checked 1 Dec 2026, 08:15 UTC$/);
});
