// DH-455: hb doctor reads the hb on PATH through the real resolution, spawn and parse, warns when it is not the
// running builder, and lists the person's update step first. A stand-in on PATH is the only hb each case sees.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { nodeByPath } from './path-tools.mjs';
import { builderIdentity, builderRoot } from '../src/build.mjs';
import { doctor, doctorProbe, nextSteps, printDoctor } from '../src/doctor.mjs';
import { writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/hb.mjs');
const NODE = process.execPath;
const POLICY = fileURLToPath(new URL('../components/policy', import.meta.url));
const PROJECT = path.join(TEST_TMP, 'project');
fs.mkdirSync(PROJECT, { recursive: true });

// Keep provider tools off PATH. Darwin launch ownership also needs the system ps.
const TOOLS = path.join(TEST_TMP, 'tools');
fs.mkdirSync(TOOLS, { recursive: true });
const findOnPath = (name) => {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  return (process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, exe)).find((file) => fs.existsSync(file));
};
const linkInto = (dir, name) => {
  const found = findOnPath(name);
  assert.ok(found, `${name} is on PATH for this test`);
  try { fs.symlinkSync(found, path.join(dir, path.basename(found))); }
  catch { fs.copyFileSync(found, path.join(dir, path.basename(found))); }
};
linkInto(TOOLS, 'git');
linkInto(TOOLS, process.platform === 'win32' ? 'where' : 'which');

if (process.platform === 'darwin') {
  fs.symlinkSync('/bin/ps', path.join(TOOLS, 'ps'));
  assert.deepEqual(fs.readdirSync(TOOLS).sort(), ['git', 'ps', 'which']);
}
const ENV = {
  ...process.env,
  PATH: TOOLS,
  HB_HOME: path.join(TEST_TMP, 'hb-home'),
  LOCALAPPDATA: path.join(TEST_TMP, 'localappdata'),
  HB_JEV_LAUNCHER: '',
  DEEPSEEK_API_KEY: '',
  ARCHON_HOME: path.join(TEST_TMP, 'archon-home'),
};
delete ENV.HB_TEST_READY_FILE;
const EXTERNAL = { spend: () => ({}), projects: () => [] };

let n = 0;
// A folder whose `hb` runs node with target (this checkout's CLI when target is null), plus the env that puts it first.
function hbOnPath(target = null) {
  const dir = path.join(TEST_TMP, `path ${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = target === null ? CLI : path.join(dir, 'stand-in.mjs');
  if (target !== null) fs.writeFileSync(file, target);
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'hb.cmd'), `@echo off\r\n"${NODE}" "${file}" %*\r\n`);
  else {
    fs.writeFileSync(path.join(dir, 'hb'), `#!/bin/sh\nexec "${NODE}" "${file}" "$@"\n`);
    fs.chmodSync(path.join(dir, 'hb'), 0o755);
  }
  return { dir, env: { ...ENV, PATH: [dir, TOOLS].join(path.delimiter) } };
}

const identityJson = (builder) => `console.log(JSON.stringify({ builder: ${JSON.stringify(builder)}, activeHarness: null }));`;
const DIFFERENT = identityJson({ version: '0.0.1', revision: 'a'.repeat(40), fingerprint: 'b'.repeat(64) });
const NO_REVISION = identityJson({ version: '0.0.2', revision: null, fingerprint: 'c'.repeat(64) });
const UNREADABLE = `console.log('not a builder identity');`;
const REFUSED = `process.exit(3);`;
const HANG = `
  import fs from 'node:fs';
  setTimeout(() => { fs.writeFileSync(new URL('./expired', import.meta.url), '1'); process.exit(3); }, 15000);
`;

const cliWarnings = (r) => r.warnings.filter((w) => w.startsWith('the hb on PATH'));
const captured = (fn) => {
  const out = [];
  const log = console.log;
  console.log = (...args) => out.push(args.join(' '));
  try { fn(); } finally { console.log = log; }
  return out.join('\n');
};

// The probe and the report share one memoized cli read, as doctor does.
function report(env, cliTimeout) {
  const probe = doctorProbe(PROJECT, env, { cliTimeout });
  const cli = probe.cli();
  return { cli, r: doctor(PROJECT, { probe, env, external: EXTERNAL }) };
}

test('AC 4: an hb on PATH with the running builder fingerprint gives no warning and no step', () => {
  const { dir, env } = hbOnPath();
  const { cli, r } = report(env);
  assert.equal(cli.state, 'same');
  assert.ok(cli.command.startsWith(dir), cli.command);
  assert.deepEqual(cliWarnings(r), []);
  assert.equal(r.nextSteps.some((i) => i.id === 'hb-cli'), false);
});

test('AC 3: a different fingerprint gives one warning and one person step, first in the list', () => {
  const { env } = hbOnPath(DIFFERENT);
  const { cli, r } = report(env);
  const running = builderIdentity();
  assert.equal(cli.state, 'different');
  const warnings = cliWarnings(r);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(cli.command), warnings[0]);
  assert.ok(warnings[0].includes('version 0.0.1'), warnings[0]);
  assert.ok(warnings[0].includes(`revision ${'a'.repeat(40)}`), warnings[0]);
  assert.ok(warnings[0].includes(`version ${running.version}`), warnings[0]);
  assert.ok(warnings[0].includes(`revision ${running.revision ?? 'unknown'}`), warnings[0]);
  const step = r.nextSteps[0];
  assert.equal(step.id, 'hb-cli');
  assert.equal(step.actor, 'person');
  assert.equal(step.step, `npm install -g "${builderRoot}"`);
  assert.ok(step.check.includes('hb --version'), step.check);
  assert.ok(step.check.includes(`hb ${running.version} revision ${running.revision ?? 'unknown'}`), step.check);
  assert.ok(r.warnings.includes(warnings[0]));
});

test('AC 3: a stand-in with no revision names that revision unknown', () => {
  const { env } = hbOnPath(NO_REVISION);
  const { cli, r } = report(env);
  assert.equal(cli.state, 'different');
  assert.equal(cli.revision, null);
  assert.match(cliWarnings(r)[0], /version 0\.0\.2 revision unknown/);
});

test('AC 4: no hb on PATH gives no warning and no step', () => {
  const { cli, r } = report(ENV);
  assert.equal(cli.state, 'absent');
  assert.deepEqual(cliWarnings(r), []);
  assert.equal(r.nextSteps.some((i) => i.id === 'hb-cli'), false);
});

test('AC 4: a resolver that cannot be spawned is absent and throws nothing', () => {
  const onlyGit = path.join(TEST_TMP, 'git-only');
  fs.mkdirSync(onlyGit, { recursive: true });
  linkInto(onlyGit, 'git');
  const env = { ...ENV, PATH: onlyGit };
  const { cli, r } = report(env);
  assert.equal(cli.state, 'absent');
  assert.deepEqual(cliWarnings(r), []);
  assert.equal(r.nextSteps.some((i) => i.id === 'hb-cli'), false);
});

test('AC 5: a non-zero exit gives one warning with unknown version and revision and the step', () => {
  const { env } = hbOnPath(REFUSED);
  const { cli, r } = report(env);
  assert.equal(cli.state, 'unverified');
  const warnings = cliWarnings(r);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(cli.command), warnings[0]);
  assert.match(warnings[0], /version unknown revision unknown/);
  assert.equal(r.nextSteps[0].id, 'hb-cli');
  assert.equal(r.nextSteps[0].actor, 'person');
});

test('AC 5: an unreadable identity gives one warning with unknown version and revision', () => {
  const { env } = hbOnPath(UNREADABLE);
  const { cli, r } = report(env);
  assert.equal(cli.state, 'unverified');
  assert.match(cliWarnings(r)[0], /version unknown revision unknown/);
  assert.equal(r.nextSteps[0].id, 'hb-cli');
});

test('AC 5: a stalled stand-in is ended by the bound and still warns', () => {
  const { dir, env } = hbOnPath(HANG);
  const began = performance.now();
  const { cli, r } = report(env, 300);
  assert.equal(fs.existsSync(path.join(dir, 'expired')), false, 'worker reached its safety limit');
  assert.equal(cli.state, 'unverified');
  assert.match(cliWarnings(r)[0], /version unknown revision unknown/);
  assert.ok(performance.now() - began < 60000, 'the probe returns within its bound');
});

if (process.platform === 'win32') test('DH-2556: doctor returns with the ready worker and its shell gone', () => {
  const ready = path.join(TEST_TMP, 'worker-ready');
  const { env } = hbOnPath(`
    import fs from 'node:fs';
    const file = process.env.HB_TEST_READY_FILE;
    fs.writeFileSync(file + '.tmp', JSON.stringify([process.pid, process.ppid]));
    fs.renameSync(file + '.tmp', file);
    setTimeout(() => { fs.writeFileSync(file + '.expired', '1'); process.exit(3); }, 15000);
  `);
  const probe = doctorProbe(PROJECT, { ...env, HB_TEST_READY_FILE: ready });
  const cli = probe.cli();
  assert.ok(fs.existsSync(ready), 'worker did not start before the outer deadline');
  const [worker, shell] = JSON.parse(fs.readFileSync(ready, 'utf8'));
  for (const [name, pid] of Object.entries({ worker, shell })) {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, name + ' still alive at probe return');
  }
  assert.equal(fs.existsSync(ready + '.expired'), false, 'worker reached its safety limit');
  assert.equal(cli.state, 'unverified');
  const r = doctor(PROJECT, { probe, env, external: EXTERNAL });
  assert.match(cliWarnings(r)[0], /version unknown revision unknown/);
});

test('AC 5: an hb that cannot be run gives one warning and returns normally', { skip: process.platform === 'win32' ? 'a missing shebang interpreter is a POSIX failure' : false }, () => {
  const dir = path.join(TEST_TMP, `path-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'hb'), '#!/nonexistent/interpreter\n');
  fs.chmodSync(path.join(dir, 'hb'), 0o755);
  const { cli, r } = report({ ...ENV, PATH: [dir, TOOLS].join(path.delimiter) });
  assert.equal(cli.state, 'unverified');
  assert.match(cliWarnings(r)[0], /version unknown revision unknown/);
  assert.equal(r.nextSteps[0].id, 'hb-cli');
});

test('AC 1/AC 2: a by-path doctor, for both mismatch states, keeps the warning with both identities and no hb-cli step', () => {
  const project = path.join(TEST_TMP, 'no-release');
  fs.mkdirSync(project, { recursive: true });
  const running = builderIdentity();
  for (const [standIn, identity] of [[DIFFERENT, /version 0\.0\.1 revision a{40}/], [UNREADABLE, /version unknown revision unknown/]]) {
    const { dir, env } = hbOnPath(standIn);
    const run = spawnSync(nodeByPath(TEST_TMP), [CLI, 'doctor', '--json', '--project', project], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(run.error, undefined);
    assert.equal(run.status, 0, run.stderr);
    const json = JSON.parse(run.stdout);
    assert.deepEqual(json.drift, []);
    // A clone run by path still warns about the other hb: the resolved command and both identities, unknown where unreadable.
    const warnings = json.warnings.filter((w) => w.startsWith('the hb on PATH'));
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes(dir), warnings[0]);
    assert.match(warnings[0], identity);
    assert.ok(warnings[0].includes(`version ${running.version}`), warnings[0]);
    // The clone updates by tag, so the shared global-install step is not offered.
    assert.equal(json.nextSteps.some((i) => i.id === 'hb-cli'), false);
    const text = captured(() => printDoctor(json));
    assert.ok(text.includes(`warn  ${warnings[0]}`), text);
    assert.equal(text.includes('hb-cli —'), false, text);
  }
});

test('AC 6: with an active release the step comes before the provider steps, and manifestOnly leaves it out', () => {
  const project = path.join(TEST_TMP, 'release-project');
  writeJson(path.join(project, '.harness/active.json'), { release: 'fixture-1.0.0' });
  writeJson(path.join(project, '.harness/releases/fixture-1.0.0/release.json'), {
    id: 'fixture-1.0.0', components: {}, plugins: [], skills: {}, tools: {}, agents: ['claude'],
    archon: { provider: 'claude', providers: ['claude'], models: {} },
  });
  const probe = {
    onPath: (cmd) => cmd !== 'claude',
    cli: () => ({ state: 'different', command: '/stale/hb', version: '0.0.1', revision: null }),
    auth: () => ({ claude: true, codex: true }),
    plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }],
    codexTrusted: () => true,
    claudeHook: () => null,
    local: () => ({ entries: [], skipped: [] }),
    toolInstalled: () => true,
    jevLauncher: () => '/launcher/jev.mjs',
  };
  const r = doctor(project, { probe, env: ENV, external: EXTERNAL });
  assert.deepEqual(r.nextSteps.map((i) => i.id), ['hb-cli', 'claude-cli']);
  assert.equal(cliWarnings(r).length, 1);
  assert.equal(nextSteps(project, { probe, env: ENV, manifestOnly: true }).items.some((i) => i.id === 'hb-cli'), false);
});

test('AC 5: a by-path hb apply --json lists no hb-cli step; plain hb apply and hb init never list it', () => {
  const { env } = hbOnPath(DIFFERENT);
  const project = path.join(TEST_TMP, 'apply-project');
  writeJson(path.join(project, 'harness.json'), {
    name: 'apply-fixture',
    version: '0.1.0',
    archon: { provider: 'claude', model: 'opus', effort: 'high' },
    checks: { test: 'true' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: POLICY } } },
  });
  const remote = path.join(TEST_TMP, 'apply-remote.git');
  assert.equal(spawnSync('git', ['init', '--bare', '-q', remote], { windowsHide: true }).status, 0);
  assert.equal(spawnSync('git', ['init', '-q', project], { windowsHide: true }).status, 0);
  assert.equal(spawnSync('git', ['-C', project, 'remote', 'add', 'origin', remote], { windowsHide: true }).status, 0);

  const json = spawnSync(nodeByPath(TEST_TMP), [CLI, 'apply', '--json', '--project', project], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(json.error, undefined);
  assert.equal(json.status, 0, json.stderr);
  const applied = JSON.parse(json.stdout);
  // This apply ran by path from the project's own clone, so its next steps leave out the shared global-install step.
  assert.equal(applied.nextSteps.some((i) => i.id === 'hb-cli'), false);

  const plain = spawnSync(nodeByPath(TEST_TMP), [CLI, 'apply', '--project', project], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(plain.error, undefined);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout.includes('hb-cli'), false);
  assert.equal(plain.stdout.includes('Next steps'), false);

  const initProject = path.join(TEST_TMP, 'init-project');
  fs.mkdirSync(initProject, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', initProject], { windowsHide: true }).status, 0);
  const init = spawnSync(nodeByPath(TEST_TMP), [CLI, 'init', '--project', initProject], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(init.error, undefined);
  assert.equal(init.status, 0, init.stderr);
  const initialised = JSON.parse(init.stdout);
  assert.equal(initialised.nextSteps.some((i) => i.id === 'hb-cli'), false);
  assert.equal(init.stderr.includes('hb-cli'), false);
});
