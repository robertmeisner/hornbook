// DH-988: hb release. Disposable copies of the source checkout, each with a local bare origin; the upgrade's validation is
// stubbed and the ledger's integration branch is injected, so no Archon, network, real release or real push is involved.
// The template (a copy of the source with its first release installed and committed) is built once and copied per test.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before } from 'node:test';
import { acquireHeavyCheckSync, lockDirectory, takenSlots } from '../components/backlog/lib/heavy-checks.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { loadManifest, validate } from '../src/manifest.mjs';
import { wayOut } from '../src/session.mjs';
import { restoreEnv } from './restore-env.mjs';

const nativeEnv = process.env;
const root = path.resolve(import.meta.dirname, '..');
const ACTOR = 'claude:test-coordinator';
let tmp, template, step, hang, count = 0;
const IDENTITY = { 'user.name': 't', 'user.email': 't@t' };
// Clone arguments that write the identity into the new repository's own configuration, with no Git command per setting.
const AS_TESTER = Object.entries(IDENTITY).flatMap(([key, value]) => ['-c', `${key}=${value}`]);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const read = (p, f) => fs.readFileSync(path.join(p, f), 'utf8');
const json = (p, f) => JSON.parse(read(p, f));
const put = (p, f, data) => { const file = path.join(p, f); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const writeJson = (p, f, data) => put(p, f, `${JSON.stringify(data, null, 2)}\n`);
const moduleOf = (p, f) => import(pathToFileURL(path.join(p, 'src', f)).href);
const ok = () => ({ ok: true, results: [] });
const passes = async () => ({ ok: true, output: '' });

after(restoreEnv('HB_HOME'));
before(async () => {
  tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-release-command-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  // The check scripts live outside every checkout: step appends a line to a file and exits with a code, hang outlasts the limit.
  step = path.join(tmp, 'step.mjs');
  hang = path.join(tmp, 'hang.mjs');
  put(tmp, 'step.mjs', "import fs from 'node:fs';\nconst [file, line, code = '0'] = process.argv.slice(2);\nfs.appendFileSync(file, `${line}\\n`);\nconsole.log(`ran ${line}`);\nprocess.exit(Number(code));\n");
  put(tmp, 'hang.mjs', 'setTimeout(() => {}, 8000);\n');
  const work = path.join(tmp, 'template-work');
  fs.mkdirSync(work);
  for (const name of ['bin', 'src', 'components', 'profiles', 'model-sets', 'docs', 'package.json', 'LICENSE']) fs.cpSync(path.join(root, name), path.join(work, name), { recursive: true });
  put(work, 'mine/skill/SKILL.md', '---\nname: skill\ndescription: test\n---\ntest\n');
  writeJson(work, 'harness.json', {
    name: 'hornbook', version: '1.2.3', agents: ['codex'], checks: { ok: 'node -e 0' },
    integration: { allow: [{ target: 'main', actors: [ACTOR] }] },
    release: { checks: { first: `node "${step}" order.log first`, second: `node "${step}" order.log second` }, include: ['docs/costs.md'] },
    components: { mine: { kind: 'skills', source: { type: 'local', path: 'mine' } }, policy: { kind: 'policy', source: { type: 'local', path: 'components/policy' } } },
  });
  writeJson(work, 'package-lock.json', { version: '0.1.0', packages: { '': { version: '0.1.0' } } });
  git(work, 'init', '-q', '-b', 'main');
  for (const [key, value] of Object.entries(IDENTITY)) git(work, 'config', key, value);
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'initial');
  fs.mkdirSync(path.join(work, '.harness'));
  const { buildRelease } = await moduleOf(work, 'build.mjs');
  const { install } = await moduleOf(work, 'project.mjs');
  install(work, (await buildRelease(work)).dir);
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'first release');
  // What a release is for: a change that landed after the active release was built.
  put(work, 'mine/skill/SKILL.md', '---\nname: skill\ndescription: test\n---\nlanded after the release\n');
  git(work, 'commit', '-qam', 'a change since the release');
  const bare = path.join(tmp, 'template-origin.git');
  // --no-local packs the history once, so each case's two clones link one pack instead of every loose object (DH-2557).
  git(tmp, 'clone', '-q', '--bare', '--no-local', work, bare);
  git(work, 'remote', 'add', 'origin', bare);
  git(work, 'fetch', '-q', 'origin');
  template = { work, bare };
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// A fresh copy of the template with its own bare origin (local clones: DH-1250).
function checkout(name) {
  const p = path.join(tmp, `${name}-${++count}`), bare = `${p}-origin.git`;
  // Local clones hardlink the object store, so a copy writes the working tree and refs, not the history again.
  git(tmp, 'clone', '-q', '--bare', template.bare, bare);
  git(tmp, 'clone', '-q', ...AS_TESTER, bare, p);
  // The template's branch has no upstream, so the copy's upstream section goes; editing the file saves a Git command.
  const config = read(p, '.git/config');
  put(p, '.git/config', config.replace(/^\[branch "main"\]\n(?:\t.*\n)+/m, ''));
  // The installed release folder is untracked and ignored, so a clone does not carry it.
  fs.cpSync(path.join(template.work, '.harness/releases'), path.join(p, '.harness/releases'), { recursive: true });
  return { p, bare };
}

// The release function of this copy, with its real upgrade (validation stubbed). go(opts) merges opts.io over the defaults.
async function load(p) {
  const { release, formatRelease } = await moduleOf(p, 'release.mjs');
  const { upgrade } = await moduleOf(p, 'upgrade.mjs');
  // No claimed task (DH-989): the stage after the push reads the ledger, which a disposable copy does not have.
  const io = { integration: () => 'main', claims: () => [], upgrade: (q, o) => upgrade(q, { ...o, validate: ok }) };
  const go = (opts = {}) => release(p, { actor: ACTOR, bump: 'patch', ...opts, io: { ...io, ...opts.io } });
  return { go, formatRelease };
}

// What a failed or refused release must leave as it was.
const RECORDS = ['harness.json', 'harness.lock.json', 'package.json', 'package-lock.json', 'docs/guide.md', '.harness/active.json', '.harness/ledger.json', '.harness/.gitignore'];
const snap = (p, bare) => {
  // One status call gives the head commit and the changed files.
  const status = git(p, 'status', '--porcelain=v2', '--branch', '--untracked-files=no');
  return {
    files: Object.fromEntries(RECORDS.map((f) => [f, fs.existsSync(path.join(p, f)) ? fs.readFileSync(path.join(p, f)) : null])),
    head: /^# branch\.oid (\w+)$/m.exec(status)[1], origin: git(bare, 'rev-parse', 'main'), active: json(p, '.harness/active.json').release, status,
  };
};
const states = (steps) => steps.map((s) => [s.step, s.status]);
// Sets the release settings of a copy, commits and pushes them, so the preflight sees a clean checkout level with origin.
function configure(p, release, extra = {}) {
  const m = json(p, 'harness.json');
  writeJson(p, 'harness.json', { ...m, ...extra, release: { ...m.release, ...release } });
  git(p, 'commit', '-qam', 'release settings');
  git(p, 'push', '-q', 'origin', 'main');
}
// Another clone of origin moves its main by one commit.
function moveOrigin(bare, name) {
  const other = path.join(tmp, `${name}-${++count}`);
  git(tmp, 'clone', '-q', ...AS_TESTER, bare, other);
  put(other, 'elsewhere.txt', 'moved\n');
  git(other, 'add', '.'); git(other, 'commit', '-qm', 'elsewhere');
  git(other, 'push', '-q', 'origin', 'main');
}
// An origin whose hook refuses every push.
const refusePushes = (bare) => fs.writeFileSync(path.join(bare, 'hooks/pre-receive'), '#!/bin/sh\necho no pushes today >&2\nexit 1\n', { mode: 0o755 });

// DH-2557: each Git start is slow on Windows, so a case is set up with two clones and nothing more.
test('a checkout takes two Git commands and shares no writable state with another checkout or the template', (t) => {
  const trace = path.join(tmp, 'setup-trace.json');
  t.after(restoreEnv('GIT_TRACE2_EVENT'));
  process.env.GIT_TRACE2_EVENT = trace;
  const one = checkout('isolated');
  delete process.env.GIT_TRACE2_EVENT;
  // A process Git starts itself carries its parent's id before a slash; only the fixture's own starts count.
  const starts = fs.readFileSync(trace, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((e) => e.event === 'start' && !e.sid.includes('/'));
  assert.deepEqual(starts.map((e) => e.argv[1]), ['clone', 'clone']);

  const two = checkout('isolated');
  const templateHead = git(template.work, 'rev-parse', 'HEAD');
  const config = (p) => read(p, '.git/config');
  const templateConfig = config(template.work);
  for (const { p, bare } of [one, two]) {
    assert.equal(git(p, 'rev-parse', 'HEAD'), templateHead);
    assert.equal(git(p, 'config', '--local', 'user.name'), 't');
    assert.equal(git(p, 'config', '--local', 'user.email'), 't@t');
    assert.equal(git(p, 'for-each-ref', '--format=%(refname:short)%(upstream)', 'refs/heads'), 'main', 'main has no upstream');
    assert.equal(path.resolve(git(p, 'remote', 'get-url', 'origin')), path.resolve(bare));
    assert.ok(fs.existsSync(path.join(p, '.harness/releases/hornbook-1.2.3/release.json')), 'the installed release is there');
    for (const objects of [path.join(p, '.git/objects'), path.join(bare, 'objects')]) assert.ok(!fs.existsSync(path.join(objects, 'info/alternates')), 'no borrowed object store');
  }

  // The first copy gets a refused push, a commit, a setting and an edited release record; nothing else sees them.
  const before = snap(two.p, two.bare), twoConfig = config(two.p);
  const record = '.harness/releases/hornbook-1.2.3/release.json', installed = read(template.work, record);
  refusePushes(one.bare);
  git(one.p, 'config', 'user.name', 'someone else');
  put(one.p, record, '{}\n');
  put(one.p, 'mine/skill/SKILL.md', 'changed in one copy\n');
  git(one.p, 'commit', '-qam', 'only here');
  assert.throws(() => git(one.p, 'push', '-q', 'origin', 'main'), /no pushes today/);
  assert.deepEqual(snap(two.p, two.bare), before);
  assert.equal(config(two.p), twoConfig);
  assert.equal(read(two.p, record), installed);

  // The other copy's push goes through, to its own origin only.
  put(two.p, 'mine/skill/SKILL.md', 'changed in the other copy\n');
  git(two.p, 'commit', '-qam', 'only there');
  git(two.p, 'push', '-q', 'origin', 'main');
  assert.equal(git(two.bare, 'rev-parse', 'main'), git(two.p, 'rev-parse', 'HEAD'));
  for (const repo of [one.bare, template.bare, template.work]) assert.equal(git(repo, 'rev-parse', 'main'), templateHead);
  assert.equal(config(template.work), templateConfig);
  assert.equal(read(template.work, record), installed);
  assert.equal(git(template.work, 'status', '--porcelain'), '');
});

// DH-2206: a release's checks take no slot, so they run at once while every slot is held, the kept short slot included;
// they still run as admitted, so the project's test command inside them takes no slot either.
for (const success of [true, false]) {
  const title = success ? 'release checks run at once while every slot is held' : 'a failed release check rolls back and leaves no slot';
  test(title, async (t) => {
    const { p } = checkout('admission');
    const { go, formatRelease } = await load(p);
    const home = path.join(tmp, `slots-${count}`);
    t.after(restoreEnv('HB_HOME', 'HB_HEAVY_CHECKS', 'HB_TEST_PROC_ROOT', 'HB_HEAVY_ADMITTED', 'HB_HEAVY_CUSTODY'));
    Object.assign(process.env, { HB_HOME: home, HB_HEAVY_CHECKS: '3', HB_TEST_PROC_ROOT: home });
    delete process.env.HB_HEAVY_ADMITTED;
    delete process.env.HB_HEAVY_CUSTODY;
    assert.ok(process.env === nativeEnv, 'release fixture must keep native process.env');
    const dir = lockDirectory();
    const held = [...['one', 'two'].map((run) => acquireHeavyCheckSync({ project: p, run })), acquireHeavyCheckSync({ project: p, run: 'three', short: true })];
    assert.equal(takenSlots(dir), 3);
    // A release that waits fails at once instead of hanging until a slot frees.
    t.mock.method(Atomics, 'wait', () => { throw new Error('the release waited for a slot'); });
    const report = console.error;
    t.mock.method(console, 'error', (message, ...args) => {
      assert.doesNotMatch(String(message), /waiting for a slot/);
      report(message, ...args);
    });
    // An inherited custody marker names another check's slot; the release's commands must not carry it.
    process.env.HB_HEAVY_CUSTODY = 'inherited-marker';
    const probe = path.join(home, 'probe.mjs');
    put(home, 'probe.mjs', `import fs from 'node:fs';
      const env = process.env;
      fs.writeFileSync(process.argv[2], JSON.stringify([env.HB_HEAVY_ADMITTED, env.HB_HEAVY_CUSTODY ?? null]));
      process.exitCode = Number(process.argv[3]);`);
    const check = (name, code) => `node "${probe}" "${path.join(home, name)}" ${code}`;
    configure(p, { checks: { first: check('first', 0), second: check('second', success ? 0 : 1) } });
    const steps = await go({ acceptReleaseCommands: true });
    Atomics.wait.mock.restore(); // the holders' own release waits for their custody to settle
    const reportText = formatRelease(steps);
    assert.equal(steps[2]?.step, 'checks', reportText);
    assert.equal(steps[2].status, success ? 'ok' : 'failed', reportText);
    assert.equal(steps.at(-1).step, success ? 'push' : 'rollback', reportText);
    assert.equal(steps.at(-1).status, 'ok', reportText);
    const detail = steps[2].detail;
    assert.doesNotMatch(detail, /waited/);
    assert.match(detail, success ? /^first [\d.]+ s, second [\d.]+ s$/ : /second .* exited 1 after [\d.]+ s/);
    assert.deepEqual(json(home, 'first'), ['1', null]);
    assert.deepEqual(json(home, 'second'), ['1', null]);
    assert.equal(takenSlots(dir), 3);
    for (const holder of held) holder.releaseSync();
    assert.equal(takenSlots(dir), 0);
  });
}

test('a release upgrades, runs each check in order, commits and pushes, one report line per step', async () => {
  const { p, bare } = checkout('ok');
  const { go, formatRelease } = await load(p);
  fs.appendFileSync(path.join(p, 'docs/costs.md'), '\nedited before the release\n'); // a release.include path may be dirty
  const before = git(p, 'rev-parse', 'HEAD');
  const steps = await go();
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'ok']]);
  assert.match(steps[1].detail, /^hornbook-1\.2\.4 is active; hornbook-1\.2\.3 was active$/);
  assert.match(steps[2].detail, /^first [\d.]+ s, second [\d.]+ s$/);
  assert.equal(read(p, 'order.log'), 'first\nsecond\n');
  assert.equal(git(p, 'rev-parse', 'HEAD~1'), before);
  assert.equal(git(p, 'log', '-1', '--format=%s'), 'Activate hornbook-1.2.4');
  assert.equal(git(bare, 'rev-parse', 'main'), git(p, 'rev-parse', 'HEAD'));
  const files = git(p, 'show', '--name-only', '--format=', 'HEAD').split('\n');
  for (const f of ['harness.json', 'package.json', 'package-lock.json', 'docs/guide.md', 'docs/costs.md', '.harness/active.json', '.harness/ledger.json', '.harness/releases/hornbook-1.2.4/release.json']) assert.ok(files.includes(f), `${f} is in the commit`);
  assert.deepEqual(files.filter((f) => !/^(\.harness\/|\.agents\/)/.test(f) && !['harness.json', 'harness.lock.json', 'package.json', 'package-lock.json', 'docs/guide.md', 'docs/costs.md'].includes(f)), []);
  assert.equal(git(p, 'status', '--porcelain'), '?? order.log');
  assert.match(steps[3].detail, /changed but not staged: order\.log$/);
  assert.equal(json(p, '.harness/active.json').release, 'hornbook-1.2.4');
  const lines = formatRelease(steps).split('\n');
  assert.equal(lines.length, 5);
  assert.deepEqual(lines.map((l) => l.split(':')[0]), ['preflight', 'upgrade', 'checks', 'commit', 'push']);
});

test('the preflight refuses with its cause and writes nothing', async () => {
  const { p, bare } = checkout('refuse');
  const { go } = await load(p);
  const refuses = async (opts, pattern) => {
    const before = snap(p, bare);
    const steps = await go(opts);
    assert.deepEqual(states(steps), [['preflight', 'failed']]);
    assert.match(steps[0].detail, pattern);
    assert.deepEqual(snap(p, bare), before);
  };
  await refuses({ actor: 'claude:other' }, /integration\.allow does not name claude:other for main/);
  await refuses({ actor: undefined }, /--as/);
  await refuses({ bump: 'huge' }, /--bump must be patch, minor or major/);
  put(p, 'stray.txt', 'x\n');
  await refuses({}, /stray\.txt/);
  fs.rmSync(path.join(p, 'stray.txt'));
  fs.appendFileSync(path.join(p, 'docs/guide.md'), '\nedit\n');
  await refuses({}, /docs\/guide\.md/);
  git(p, 'checkout', '--', 'docs/guide.md');
  writeJson(p, 'harness.json', { ...json(p, 'harness.json'), jev: true });
  await refuses({}, /harness\.json/);
  git(p, 'checkout', '--', 'harness.json');
  git(p, 'checkout', '-q', '-b', 'other');
  await refuses({}, /HEAD is on other, not main/);
  git(p, 'checkout', '-q', 'main');
  moveOrigin(bare, 'second');
  await refuses({}, /main is at [0-9a-f]{12} here but at [0-9a-f]{12} on origin/);
});

test('a changed release command is refused before any check; the flag runs it and the new release records it', async () => {
  const { p, bare } = checkout('commands');
  const { go } = await load(p);
  const first = `node "${step}" order.log first-changed`, second = `node "${step}" order.log second`, third = `node "${step}" order.log third`;
  configure(p, { checks: { first, second, third } });
  const before = snap(p, bare);
  const refused = await go();
  assert.deepEqual(states(refused), [['preflight', 'failed']]);
  assert.match(refused[0].detail, /--accept-release-commands/);
  assert.match(refused[0].detail, /changed check "first": .*first-changed.*\(was "first": /);
  assert.match(refused[0].detail, /new check "third": .*order\.log third/);
  assert.deepEqual(snap(p, bare), before);
  assert.ok(!fs.existsSync(path.join(p, 'order.log')), 'no check ran');
  const accepted = await go({ acceptReleaseCommands: true });
  assert.deepEqual(states(accepted), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'ok']]);
  assert.equal(read(p, 'order.log'), 'first-changed\nsecond\nthird\n');
  assert.deepEqual(json(p, '.harness/releases/hornbook-1.2.4/release.json').release, { checks: { first, second, third }, after: [] });
  // The next release compares against 1.2.4's record, so the same commands need no flag.
  fs.rmSync(path.join(p, 'order.log'));
  put(p, 'mine/skill/SKILL.md', '---\nname: skill\ndescription: test\n---\nafter the release\n');
  git(p, 'commit', '-qam', 'a component change after the release');
  git(p, 'push', '-q', 'origin', 'main');
  assert.deepEqual(states(await go()), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'ok']]);
});

test('a new release.after command is refused like a changed check, naming it and the flag', async () => {
  const { p } = checkout('after');
  const { go } = await load(p);
  configure(p, { after: [`node "${step}" order.log after`] });
  const steps = await go();
  assert.deepEqual(states(steps), [['preflight', 'failed']]);
  assert.match(steps[0].detail, /changed release\.after command 1: .*order\.log after \(new\)/);
  assert.match(steps[0].detail, /--accept-release-commands/);
});

test('an active release that records no release section lets the release run, with one line saying the record is absent', async () => {
  const { p } = checkout('norecord');
  const { go } = await load(p);
  const record = json(p, '.harness/releases/hornbook-1.2.3/release.json');
  delete record.release;
  writeJson(p, '.harness/releases/hornbook-1.2.3/release.json', record);
  const steps = await go({ push: false });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'skipped']]);
  assert.match(steps[0].detail, /hornbook-1\.2\.3 is active but records no release commands, so the manifest's were not compared$/);
  assert.equal(read(p, 'order.log'), 'first\nsecond\n');
  const manifest = json(p, 'harness.json').release;
  assert.deepEqual(json(p, '.harness/releases/hornbook-1.2.4/release.json').release, { checks: manifest.checks, after: [] });
});

test('a shared hb names its source checkout\'s own command and writes nothing', () => {
  const { p, bare } = checkout('shared');
  const before = snap(p, bare);
  const cli = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'release', '--bump', 'patch', '--no-push', '--as', ACTOR, '--project', p], { cwd: tmp, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(tmp, 'home') } });
  assert.equal(cli.status, 1);
  const own = path.join(p, 'bin/hb.mjs');
  assert.equal(cli.stderr.trimEnd(), `hb: source checkout must use its own hb; nothing written. Run: node '${own}' release --project '${p}' '--bump=patch' '--no-push' '--as=${ACTOR}'`);
  assert.deepEqual(snap(p, bare), before);
});

test('an unfinished integration or an open lane for the branch refuses; others do not', async () => {
  const { p, bare } = checkout('open');
  const { go } = await load(p);
  const stub = { upgrade: async () => ({ upToDate: true, message: 'stub' }) }; // a preflight that passes stops here
  const journal = '.harness/integration/L1.json', lane = '.harness/integration/lane/current.json';
  const refuses = async (pattern) => {
    const before = snap(p, bare);
    const steps = await go({ io: stub });
    assert.deepEqual(states(steps), [['preflight', 'failed']]);
    assert.match(steps[0].detail, pattern);
    assert.deepEqual(snap(p, bare), before);
  };
  const accepts = async () => assert.deepEqual(states(await go({ io: stub })), [['preflight', 'ok'], ['upgrade', 'unchanged']]);
  writeJson(p, journal, { v: 1, task: 'DH-1', integration: 'main', phase: 'launched' });
  await refuses(/an integration for DH-1 into main is unfinished/);
  writeJson(p, journal, { v: 1, task: 'DH-1', integration: 'main', phase: 'done' });
  await accepts();
  writeJson(p, journal, { v: 1, task: 'DH-1', integration: 'other', phase: 'launched' });
  await accepts();
  fs.rmSync(path.join(p, journal));
  const base = git(p, 'rev-parse', 'HEAD');
  writeJson(p, lane, { id: 'lane-1', integration: 'main', base, steps: [] });
  await refuses(/lane lane-1 for main is open/);
  writeJson(p, lane, { id: 'lane-1', integration: 'main', base, steps: [], recorded: { at: 'then' } });
  await accepts();
  writeJson(p, lane, { id: 'lane-2', integration: 'other', base, steps: [] });
  await accepts();
});

test('nothing newer: no commit, no push, nothing released, no failure', async () => {
  const { p, bare } = checkout('newer');
  const { go, formatRelease } = await load(p);
  git(p, 'revert', '--no-edit', 'HEAD'); // back to the content of the active release
  git(p, 'push', '-q', 'origin', 'main');
  const before = snap(p, bare);
  const steps = await go();
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'unchanged']]);
  assert.match(formatRelease(steps), /^upgrade: unchanged - nothing was released: nothing newer/m);
  assert.deepEqual(snap(p, bare), before);
  assert.ok(!fs.existsSync(path.join(p, 'order.log')), 'no check ran');
});

test('a failed check puts the previous release and the saved files back; the retry with the version set releases', async () => {
  const { p, bare } = checkout('fail');
  const { go } = await load(p);
  configure(p, { checks: { bad: `node "${step}" order.log bad 3` } });
  const before = snap(p, bare);
  const steps = await go({ acceptReleaseCommands: true });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'failed'], ['rollback', 'ok']]);
  assert.match(steps[2].detail, /^bad \(node .*step\.mjs.* order\.log bad 3\) exited 3 after [\d.]+ s; end of its output:\nran bad$/);
  assert.match(steps[3].detail, /^hornbook-1\.2\.3 is active again; restored /);
  for (const f of RECORDS) assert.ok(steps[3].detail.includes(f), `the report names ${f}`);
  assert.match(steps[3].detail, /set "version" in harness\.json to 1\.2\.4 \(hornbook-1\.2\.4 keeps its ID and its retained folders\), then run hb release --bump patch$/);
  assert.deepEqual(snap(p, bare), before);
  assert.ok(fs.existsSync(path.join(p, '.harness/releases/hornbook-1.2.4/release.json')), 'the failed candidate keeps its folders');
  // The failed check left a file behind, which the preflight names; the retry waits for it to go, then takes the one edit it accepts.
  const retry = async () => go({ acceptReleaseCommands: true, io: { check: passes } });
  assert.match((await retry())[0].detail, /order\.log/);
  fs.rmSync(path.join(p, 'order.log'));
  writeJson(p, 'harness.json', { ...json(p, 'harness.json'), version: '1.2.4' });
  const again = await retry();
  assert.deepEqual(states(again), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'ok']], JSON.stringify(again));
  assert.equal(json(p, '.harness/active.json').release, 'hornbook-1.2.5');
  assert.equal(json(p, 'harness.json').version, '1.2.5');
  assert.equal(git(p, 'log', '-1', '--format=%s'), 'Activate hornbook-1.2.5');
  assert.equal(git(bare, 'rev-parse', 'main'), git(p, 'rev-parse', 'HEAD'));
});

test('a check past its limit is ended and fails like a non-zero exit', async () => {
  const { p, bare } = checkout('limit');
  const { go } = await load(p);
  configure(p, { checks: { slow: `node "${hang}"` } }, { checkLimitSeconds: 1 });
  const before = snap(p, bare);
  const steps = await go({ acceptReleaseCommands: true });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'failed'], ['rollback', 'ok']]);
  assert.match(steps[2].detail, /^slow \(node .*hang\.mjs"\) ran past its limit of 1 s after [\d.]+ s; end of its output:/);
  assert.deepEqual(snap(p, bare), before);
});

test('an upgrade that throws after it switched the active release is rolled back like a failed check', async () => {
  const { p, bare } = checkout('thrown');
  const { go } = await load(p);
  const before = snap(p, bare);
  const switchThenThrow = async (q, o) => { await (await moduleOf(p, 'upgrade.mjs')).upgrade(q, { ...o, validate: ok }); throw new Error('injected failure after the switch'); };
  const steps = await go({ io: { upgrade: switchThenThrow } });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'failed'], ['rollback', 'ok']]);
  assert.match(steps[1].detail, /injected failure after the switch/);
  assert.match(steps[2].detail, /^hornbook-1\.2\.3 is active again; restored .*set "version" in harness\.json to 1\.2\.4 /);
  assert.deepEqual(snap(p, bare), before);
});

test('when the rollback itself fails nothing is restored and the report names the hand rollback', async () => {
  const { p, bare } = checkout('stuck');
  const { go } = await load(p);
  const before = snap(p, bare);
  const steps = await go({ io: { check: async () => ({ ok: false, exitCode: 1, output: 'nope' }), rollback: () => { throw new Error('activation refused, nothing written'); } } });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'failed'], ['rollback', 'failed']]);
  assert.match(steps[3].detail, /^activation refused, nothing written\nhornbook-1\.2\.4 stays active with its records and nothing was restored\. Run hb rollback --to hornbook-1\.2\.3 by hand/);
  const after = snap(p, bare);
  assert.equal(after.active, 'hornbook-1.2.4');
  assert.equal(json(p, 'harness.json').version, '1.2.4');
  assert.notDeepEqual(after.files['.harness/active.json'], before.files['.harness/active.json']);
  assert.equal(after.head, before.head);
  assert.equal(after.origin, before.origin);
});

test('an upgrade that restored its own records is only reported, with no rollback', async () => {
  const { p, bare } = checkout('unswitched');
  const { go } = await load(p);
  const before = snap(p, bare);
  for (const [upgrade, pattern] of [
    [async () => ({ release: 'hornbook-1.2.4', activated: false, message: 'hornbook-1.2.4 failed validation; nothing was activated' }), /failed validation; nothing was activated/],
    [async () => { throw new Error('refused before the switch'); }, /refused before the switch/],
  ]) {
    const steps = await go({ io: { upgrade } });
    assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'failed']]);
    assert.match(steps[1].detail, pattern);
    assert.deepEqual(snap(p, bare), before);
  }
});

test('--no-push stops after the commit and says how to finish it', async () => {
  const { p, bare } = checkout('nopush');
  const { go } = await load(p);
  const origin = git(bare, 'rev-parse', 'main');
  const steps = await go({ push: false, io: { check: passes } });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'skipped']]);
  const sha = git(p, 'rev-parse', 'HEAD');
  assert.notEqual(sha, origin);
  assert.equal(git(bare, 'rev-parse', 'main'), origin);
  assert.match(steps[4].detail, new RegExp(`^--no-push; commit ${sha.slice(0, 12)} stays on main and hornbook-1\\.2\\.4 stays active\\. To finish:\\n  git push origin main$`));
  assert.equal(json(p, '.harness/active.json').release, 'hornbook-1.2.4');
});

test('a push git refuses leaves the commit and the release, and names the commands', async () => {
  const { p, bare } = checkout('hook');
  const { go } = await load(p);
  refusePushes(bare);
  const origin = git(bare, 'rev-parse', 'main');
  const steps = await go({ io: { check: passes } });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'failed']]);
  const sha = git(p, 'rev-parse', 'HEAD');
  assert.match(steps[4].detail, /^git push origin main was refused: [\s\S]*no pushes today/);
  assert.match(steps[4].detail, new RegExp(`commit ${sha.slice(0, 12)} stays on main and hornbook-1\\.2\\.4 stays active\\. To finish:\\n  git push origin main$`));
  assert.equal(git(bare, 'rev-parse', 'main'), origin);
  assert.equal(git(p, 'log', '-1', '--format=%s'), 'Activate hornbook-1.2.4');
  assert.equal(json(p, '.harness/active.json').release, 'hornbook-1.2.4');
});

test('an origin that moved during the checks refuses the push and the report adds the fetch and merge', async () => {
  const { p, bare } = checkout('moved');
  const { go } = await load(p);
  let moved = false; // the stand-in runs once per check; origin moves once
  const steps = await go({ io: { check: async () => { if (!moved) moveOrigin(bare, 'racer'); moved = true; return { ok: true, output: '' }; } } });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'failed']]);
  assert.match(steps[4].detail, /^git push origin main was refused: /);
  assert.match(steps[4].detail, /To finish:\n  git fetch origin\n  git merge origin\/main\n  git push origin main$/);
  assert.notEqual(git(bare, 'rev-parse', 'main'), git(p, 'rev-parse', 'HEAD'));
});

test('an integration opened during the checks stops the push inside the lock', async () => {
  const { p, bare } = checkout('landing');
  const { go } = await load(p);
  const origin = git(bare, 'rev-parse', 'main');
  const opens = async () => { writeJson(p, '.harness/integration/L9.json', { v: 1, task: 'DH-9', integration: 'main', phase: 'launched' }); return { ok: true, output: '' }; };
  const steps = await go({ io: { check: opens } });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'failed']]);
  assert.match(steps[4].detail, /^an integration for DH-9 into main is unfinished; finish or close it first\ncommit /);
  assert.equal(git(bare, 'rev-parse', 'main'), origin);
  assert.equal(git(p, 'log', '-1', '--format=%s'), 'Activate hornbook-1.2.4');
});

test('the command reads the ledger through the task script, prints the report and exits 1 on a failed step', () => {
  const { p } = checkout('cli');
  // A stand-in task script that answers the settings read; the checkout's own exclude file keeps it out of the preflight's paths.
  put(p, '.harness/bin/task.mjs', "console.log(JSON.stringify({ settings: { integration: 'main' } }));\n");
  fs.appendFileSync(path.join(p, '.git/info/exclude'), '.harness/bin/\n');
  git(p, 'checkout', '-q', '-b', 'other');
  const run = (...args) => spawnSync(process.execPath, [path.join(p, 'bin/hb.mjs'), 'release', '--as', ACTOR, '--project', p, ...args], { cwd: tmp, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(tmp, 'home') } });
  const text = run();
  assert.equal(text.status, 1);
  assert.match(text.stdout, /^preflight: failed - HEAD is on other, not main, the ledger's integration branch; check main out first$/m);
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(`${help.stdout}${help.stderr}`, /^usage: hb release .*--accept-release-commands/m);
  for (const [arg, pattern] of [['--no-activate', /--no-activate does not apply to hb release; nothing written/], ['--locked', /--locked does not apply/], ['extra', /takes no arguments/]]) {
    const refused = run(arg);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, pattern);
    assert.doesNotMatch(refused.stdout, /preflight/);
  }
  const asJson = run('--json', '--no-push');
  assert.equal(asJson.status, 1);
  const report = JSON.parse(asJson.stdout);
  assert.equal(report.ok, false);
  assert.deepEqual(report.steps.map((s) => [s.step, s.status]), [['preflight', 'failed']]);
});

test('a malformed release setting is refused with its key named', () => {
  const base = { name: 'hornbook', version: '1.0.0', components: {} };
  const refused = (release, pattern) => assert.throws(() => validate({ ...base, release }, 'harness.json'), pattern, JSON.stringify(release));
  for (const release of [[], 'checks', null, 3]) refused(release, /harness\.json: release must be an object/);
  refused({ post: {} }, /harness\.json: release\.post is not a setting/);
  for (const checks of [[], 'npm test', {}, { a: '' }, { a: '  ' }, { a: 3 }, { '': 'npm test' }]) refused({ checks }, /harness\.json: release\.checks must be a nonempty map/);
  for (const include of ['docs', {}, [3], [''], ['/etc/passwd'], ['../x'], ['a/../b'], ['a\\b'], ['C:/x'], ['a//b'], ['./a'], ['a/']]) refused({ include }, /harness\.json: release\.include must be an array of repo-relative paths/);
  for (const release of [{}, { checks: { a: 'npm test' } }, { include: [] }, { checks: { a: 'npm test', b: 'node x.mjs' }, include: ['docs/costs.md', 'a/b'] }]) assert.doesNotThrow(() => validate({ ...base, release }, 'harness.json'));
});

test('release is a way out of a behind project, and this repository\'s own setting names test files that exist', () => {
  assert.equal(wayOut('release'), true);
  const { release } = loadManifest(root, { offline: true });
  const files = Object.values(release.checks).flatMap((command) => command.match(/test\/\S+\.test\.mjs/g) ?? []);
  assert.ok(files.length >= 8, 'the release-sensitive check names its test files');
  for (const f of files) assert.ok(fs.existsSync(path.join(root, f)), `${f} exists`);
  assert.deepEqual(release.include, ['docs/costs.md']);
});
