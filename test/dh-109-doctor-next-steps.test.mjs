import { aiPrograms } from './ai-programs.mjs';
import { noHbPath } from './path-tools.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseContent } from './release-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { doctor, doctorNext, nextSteps, printDoctor } from '../src/doctor.mjs';
import { shortDoctorLines } from '../src/doctor-short.mjs';
import { clone, git, setup } from './backlog-helpers.mjs';
import { unsavedSetup } from '../src/run-prepare.mjs';
import { routeOf } from '../src/release-target.mjs';
import { setupStep } from '../src/setup-saved.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

// Every case runs against a scratch project and an explicit environment: no provider, network, key or Archon call.
const CLI = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const POLICY = fileURLToPath(new URL('../components/policy', import.meta.url));
const PLAT = `${process.platform}-${process.arch}`;
// Keep provider tools off PATH. Darwin launch ownership also needs the system ps.
const GIT_BIN = path.join(TEST_TMP, 'git-bin');
const gitPath = noHbPath(GIT_BIN, { resolver: false });
if (process.platform === 'darwin') {
  fs.symlinkSync('/bin/ps', path.join(GIT_BIN, 'ps'));
  assert.deepEqual(fs.readdirSync(GIT_BIN).sort(), ['git', 'ps']);
}
const ENV = {
  ...process.env,
  PATH: gitPath,
  HB_HOME: path.join(TEST_TMP, 'hb-home'),
  LOCALAPPDATA: path.join(TEST_TMP, 'localappdata'),
  HB_JEV_LAUNCHER: '',
  DEEPSEEK_API_KEY: '',
  ARCHON_HOME: path.join(TEST_TMP, 'archon-home'),
};
const EXTERNAL = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };

const model = (provider, name = 'opus') => ({ provider, model: name, effort: 'high' });
const release = (over = {}) => ({
  id: 'fixture-1.0.0',
  components: {},
  plugins: [],
  skills: {},
  tools: {},
  agents: ['claude'],
  archon: { provider: 'claude', providers: ['claude'], models: { 'hornbook-task': { implement: model('claude') } } },
  ...over,
});
const deepseekRelease = (over = {}) => release({
  archon: { provider: 'claude', providers: ['claude'], models: { 'hornbook-task': { implement: model('claude', 'deepseek-flash') } } },
  ...over,
});
const codexRelease = (over = {}) => release({
  archon: { provider: 'codex', providers: ['codex'], models: { 'hornbook-task': { implement: model('codex', 'gpt-6.1-terra') } } },
  agents: ['codex'],
  ...over,
});

let n = 0;
function world(rel = release()) {
  const dir = path.join(TEST_TMP, `dh109-${++n}`);
  writeJson(path.join(dir, '.harness/active.json'), { release: rel.id });
  writeJson(path.join(dir, `.harness/releases/${rel.id}/release.json`), rel);
  return dir;
}
const jevOn = (dir, id = 'fixture-1.0.0') => writeJson(path.join(dir, `.harness/releases/${id}/archon/hornbook/.shared/jev.json`), { enabled: true });

// An all-satisfied probe; each case changes one field.
function probe(over = {}) {
  return {
    onPath: () => true,
    cli: () => ({ state: 'same' }),
    auth: () => ({ claude: true, codex: true }),
    plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }],
    codexTrusted: () => true,
    claudeHook: () => ({ exe: 'rtk', bare: true, version: '1.1.0' }),
    local: () => ({ entries: [], skipped: [] }),
    toolInstalled: () => true,
    jevLauncher: () => '/launcher/jev.mjs',
    ...over,
  };
}

const report = (dir, p = probe(), env = ENV) => doctor(dir, { probe: p, env, external: EXTERNAL });
const ids = (r) => r.nextSteps.map((i) => i.id);
const text = (r) => {
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try { printDoctor(r); } finally { console.log = log; }
  return out.join('\n');
};

test('AC 1: next steps have exactly the documented keys, unique ids and non-empty text', () => {
  const dir = world(release({
    agents: ['claude'],
    archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: model('claude') } } },
    components: { rtk: { kind: 'tool', enabled: true, version: '1.1.0' } },
    tools: { rtk: { version: '1.1.0', bin: { [PLAT]: 'rtk' } } },
  }));
  const r = report(dir, probe({ onPath: (cmd) => cmd !== 'codex', toolInstalled: () => false }));
  assert.deepEqual(ids(r), ['codex-cli', 'tool-rtk']);
  for (const item of r.nextSteps) {
    assert.deepEqual(Object.keys(item), ['id', 'what', 'why', 'actor', 'step', 'check']);
    for (const key of ['what', 'why', 'step', 'check']) assert.equal(typeof item[key], 'string');
    for (const key of ['what', 'why', 'step', 'check']) assert.ok(item[key].length > 0, `${item.id}.${key}`);
    assert.ok(['person', 'agent'].includes(item.actor), `${item.id} actor ${item.actor}`);
  }
  assert.equal(new Set(ids(r)).size, r.nextSteps.length);
  const out = text(r);
  assert.match(out, /Next steps \(2\):/);
  assert.ok(out.includes('codex-cli — Codex CLI is not installed — the project runs AI steps on Codex'));
  assert.ok(out.includes('you: npm install -g @openai/codex'));
  assert.ok(out.includes('check: codex --version'));
  assert.ok(out.includes('tool-rtk — pinned tool rtk is not installed — the release pins rtk and its runs use it'));
  assert.ok(out.includes('agent: hb tools'));
  assert.ok(out.includes('check: the rtk row of hb doctor --all says installed=true'));

  const satisfiedReport = report(world());
  assert.deepEqual(satisfiedReport.nextSteps, []);
  assert.equal(satisfiedReport.nextStepsNote, null);
  assert.equal(text(satisfiedReport).includes('Next steps'), false);
});

test('AC 1: the items follow the documented order', () => {
  const dir = world(release({
    agents: ['claude', 'codex'],
    archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: model('claude') } } },
    plugins: [{ id: 'core', dir: 'hb-core', name: 'hb-core' }],
    components: { archon: { kind: 'tool', enabled: true, version: '0.13.2' }, rtk: { kind: 'tool', enabled: true, version: '1.1.0' } },
    tools: {
      archon: { version: '0.13.2', bin: { [PLAT]: 'archon' } },
      rtk: { version: '1.1.0', bin: { [PLAT]: 'rtk' } },
    },
  }));
  jevOn(dir);
  const p = probe({
    onPath: (cmd) => cmd !== 'claude',
    auth: () => ({ claude: false, codex: false }),
    plugins: () => [],
    claudeHook: () => null,
    local: () => ({ entries: [], skipped: [] }),
    toolInstalled: (name) => name !== 'archon',
    jevLauncher: () => null,
    codexTrusted: () => false,
  });
  assert.deepEqual(ids(report(dir, p)), [
    'claude-cli', 'codex-login', 'tool-archon', 'jev-launcher', 'claude-rtk-hook', 'codex-rtk-hook', 'codex-trust',
  ]);
  const login = report(world(release({
    archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: model('claude') } } },
  })), probe({ onPath: (cmd) => cmd === 'claude', auth: () => ({ claude: false, codex: true }) }));
  assert.deepEqual(ids(login), ['codex-cli', 'claude-login']);
});

test('AC 2: the report and the text agree, and doctor --json carries both fields without changing the exit code', () => {
  const dir = world(release({
    archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: model('claude') } } },
  }));
  const r = doctor(dir, { env: ENV, external: EXTERNAL });
  assert.deepEqual(ids(r), ['claude-cli', 'codex-cli']);
  assert.match(r.nextStepsNote, /No provider CLI this release needs is installed/);
  const out = text(r);
  const noteAt = out.indexOf('No provider CLI this release needs is installed.');
  const listAt = out.indexOf('Next steps (2):');
  assert.ok(noteAt >= 0 && listAt > noteAt, out);
  for (const id of ids(r)) assert.ok(out.includes(`${id} —`), out);

  const cli = spawnSync(process.execPath, [CLI, 'doctor', '--json', '--project', dir], { encoding: 'utf8', env: ENV, windowsHide: true });
  assert.equal(cli.error, undefined);
  assert.equal(cli.status, 0);
  const json = JSON.parse(cli.stdout);
  assert.deepEqual(json.nextSteps, r.nextSteps);
  assert.equal(json.nextStepsNote, r.nextStepsNote);
});

const hbDoctor = (dir, env, ...args) => {
  const r = spawnSync(process.execPath, [CLI, 'doctor', ...args, '--project', dir], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(r.error, undefined);
  return { status: r.status, lines: r.stdout.trimEnd().split(/\r?\n/) };
};

test('DH-3065: hb doctor puts the verdict, every warning and every next step in a short screen, and hb doctor --all shows the rows', () => {
  // A project with an open step for the person, one for an agent, warnings and drift.
  const open = world(release({
    components: { rtk: { kind: 'tool', enabled: true, version: '1.1.0' } },
    tools: { rtk: { version: '1.1.0', bin: { [PLAT]: 'rtk' } } },
  }));
  writeJson(path.join(open, 'harness.json'), { name: 'fixture', version: '1.0.0', components: {} });
  const all = hbDoctor(open, ENV, '--all'), short = hbDoctor(open, ENV);
  assert.equal(short.status, all.status, 'the exit code stays');
  assert.match(short.lines[0], /^hb doctor: /, 'the verdict comes first');
  assert.ok(short.lines.length < all.lines.length, `${short.lines.length} lines beside ${all.lines.length}`);
  const said = short.lines.join('\n');
  const kept = all.lines.filter((l) => /^(warn |drift (?!none)|you: |next: )/.test(l)).map((l) => l.replace(/^warn +(\(new\) )?|^drift |^you: |^next: /, ''));
  assert.ok(all.lines.some((l) => l.startsWith('warn ')) && all.lines.some((l) => l.startsWith('you: ')), all.lines.join('\n'));
  for (const text of kept) assert.ok(said.includes(text), `the short screen leaves out: ${text}\n${said}`);
  assert.match(said, /hb doctor --all/);
  // Not anywhere in a line: without a saved record the warnings line itself holds "last check: ".
  assert.doesNotMatch(said, /exercised=|^ *check: /m);

  // Nothing open: both programs are there and signed in.
  const fine = hbDoctor(world(), { ...ENV, ...aiPrograms(path.join(TEST_TMP, 'dh109-ai'), { login: 'claude=in,codex=in' }), PATH: `${path.join(TEST_TMP, 'dh109-ai', 'ai-bin')}${path.delimiter}${gitPath}` });
  assert.ok(fine.lines.length <= 25, `${fine.lines.length} lines\n${fine.lines.join('\n')}`);
  assert.match(fine.lines[0], /^hb doctor: /);
});

test('DH-3065: hb doctor never says that nothing needs repair while the backlog cannot be read', () => {
  const { project } = setup(1);
  const rel = release();
  writeJson(path.join(project, '.harness/active.json'), { release: rel.id });
  writeJson(path.join(project, `.harness/releases/${rel.id}/release.json`), rel);
  const env = { ...ENV, ...aiPrograms(path.join(TEST_TMP, 'dh109-ai-backlog'), { login: 'claude=in,codex=in' }), PATH: `${path.join(TEST_TMP, 'dh109-ai-backlog', 'ai-bin')}${path.delimiter}${gitPath}` };
  assert.doesNotMatch(hbDoctor(project, env).lines.join('\n'), /the backlog cannot be read|unavailable/);
  // A card without front matter reaches the ledger, as an edit by hand or a bad merge would bring it there.
  const card = git(project, 'ls-tree', '-rz', '--name-only', 'origin/hb/backlog').split('\0').find((f) => /dh-1 /i.test(f));
  const editor = path.join(path.dirname(project), 'editor');
  git(project, 'worktree', 'add', '-q', '--detach', editor, 'origin/hb/backlog');
  fs.writeFileSync(path.join(editor, card), 'no front matter\n');
  git(editor, 'commit', '-qam', 'break the card');
  git(editor, 'push', '-q', 'origin', 'HEAD:hb/backlog');
  git(project, 'fetch', '-q', 'origin');
  const short = hbDoctor(project, env), all = hbDoctor(project, env, '--all');
  const reason = /unavailable: (.+)$/.exec(all.lines.find((l) => /^backlog .*unavailable/.test(l)) ?? '')?.[1];
  assert.ok(reason, all.lines.join('\n'));
  assert.match(short.lines[0], /^hb doctor: .*the backlog cannot be read/);
  assert.doesNotMatch(short.lines.join('\n'), /nothing needs repair/);
  assert.ok(short.lines.some((l) => l.includes(reason)), short.lines.join('\n'));
});

test('the first line of hb doctor names whatever is open, and a later line says what to do or why', () => {
  const said = (more) => shortDoctorLines({ active: 'r1', warnings: [], drift: [], components: [{ id: 'archon', installed: true }], ...more });
  const next = 'ask the coordinator to compare the activation with origin/main before updating it';
  const wrong = [];
  for (const [more, first, line] of [
    [{ nextSteps: [{ id: 'tool-archon', actor: 'agent', step: 'hb tools' }] }, '1 step for an agent', 'next: hb tools'],
    [{ release: { setup: { state: 'uncommitted', line: 'commit it' }, next } }, 'the setup is not saved yet', 'next: commit it'],
    [{ release: { setup: { state: 'unpushed', line: 'push it' }, next } }, 'the setup is not pushed yet', 'next: push it'],
    [{ release: { setup: { state: 'unfetched', line: 'fetch it' }, next } }, 'the integration branch is not fetched here yet', 'next: fetch it'],
    // An upgrade that never reached the integration branch: the line below says so, and the verdict agrees with it.
    [{ release: { id: 'r1', branch: 'main', committed: true, saved: 'r1', pushed: 'not pushed', target: { name: 'origin/main', release: 'r0', containsActivation: false }, next } }, 'the active release is not confirmed on the integration branch', next],
    [{ versions: { order: 'older' } }, 'this hb is older than the release', 'next: update hb itself'],
    [{ versions: { order: 'newer', merge: 'git merge origin/main' } }, 'this checkout is behind a newer release', 'git merge origin/main'],
    [{ versions: { order: 'newer', integrationError: 'origin/main holds no readable release' } }, 'the integration branch cannot be read', 'next: origin/main holds no readable release'],
    [{ damaged: true, project: TEST_TMP }, 'the active release is damaged', 'release r1 is damaged: some of its files are changed or missing'],
    [{ versions: { order: 'same', base: { order: 'newer', line: 'Hornbook versions differ: update hb first' } } }, 'this hb is older than the base that supplies the workflows', 'next: Hornbook versions differ: update hb first'],
    [{ archonProjects: { unavailable: 'database is locked' } }, "Archon's project list cannot be read", 'archon projects unavailable: database is locked'],
    [{ spend: { unavailable: 'no home' } }, "today's spend cannot be read", 'spend unavailable: no home'],
    [{ components: [{ id: 'delivery', active: 'error: invalid manifest' }] }, '1 plugin with an error', 'plugin delivery error: invalid manifest'],
    [{ remotes: { unavailable: 'two addresses' } }, 'the remotes cannot be read', 'remotes unavailable: two addresses'],
    [{ backlog: { state: 'ok', mismatches: [{ task: 'DH-1', field: 'integration', actual: 'dev', configured: 'main' }] } }, '1 branch mismatch', 'branch mismatch DH-1 integration: dev; configured main'],
  ]) {
    const [verdict, ...rest] = said(more);
    if (!verdict.includes(first) || verdict.includes('nothing needs repair')) wrong.push(`${verdict} (expected: ${first})`);
    if (!rest.some((l) => l.includes(line))) wrong.push(`no line says ${line}: ${rest.join(' / ')}`);
  }
  assert.deepEqual(wrong, []);
  // A healthy report, a release without Archon and a project before its first release: Archon has nothing to answer there.
  const unread = { archonProjects: { unavailable: 'x' }, spend: { unavailable: 'x' } };
  for (const more of [{}, { damaged: false }, { versions: { order: 'same', base: { order: 'older', line: 'x' } } }, { release: { next: null } }, { ...unread, components: [] }, { ...unread, active: null, components: undefined }]) assert.match(said(more)[0], /; nothing needs repair$/);
});

test('hb doctor calls the active release damaged when one of its workflow files is changed or missing', () => {
  const dir = world(), at = path.join(dir, '.harness/releases/fixture-1.0.0');
  const file = path.join(at, 'archon/hornbook/hornbook-task/hornbook-task.yaml');
  writeFile(file, 'name: hornbook-task\n');
  writeJson(path.join(at, 'release.json'), release({ content: releaseContent(at) }));
  // Without Git nothing holds another copy; test/doctor-repair-ends.test.mjs follows the steps of a project in Git.
  const step = () => doctorNext(report(dir)).find((l) => /keep .*restore .*original .*move .*aside.*then hb doctor again/i.test(l));
  assert.equal(report(dir).damaged, false);
  assert.equal(step(), undefined);
  for (const damage of [() => fs.appendFileSync(file, '# more\n'), () => fs.rmSync(file)]) {
    damage();
    assert.equal(report(dir).damaged, true);
    assert.ok(step());
    assert.match(shortDoctorLines(report(dir))[0], /; the active release is damaged/);
  }
});

test('AC 3: a missing provider CLI and a missing sign-in each yield one person item', () => {
  const claudeMissing = report(world(), probe({ onPath: (cmd) => cmd !== 'claude' }));
  assert.deepEqual(ids(claudeMissing), ['claude-cli']);
  assert.equal(claudeMissing.nextSteps[0].actor, 'person');
  assert.ok(claudeMissing.nextSteps[0].step.includes('npm install -g @anthropic-ai/claude-code'));

  const codexMissing = report(world(codexRelease()), probe({ onPath: (cmd) => cmd !== 'codex', codexTrusted: () => true }));
  assert.deepEqual(ids(codexMissing), ['codex-cli']);
  assert.equal(codexMissing.nextSteps[0].actor, 'person');

  const claudeLogin = report(world(), probe({ auth: () => ({ claude: false, codex: true }) }));
  assert.deepEqual(ids(claudeLogin), ['claude-login']);
  assert.equal(claudeLogin.nextSteps[0].actor, 'person');
  assert.ok(claudeLogin.nextSteps[0].step.includes('claude auth login'));
  assert.ok(claudeLogin.nextSteps[0].check.includes('"loggedIn": true'));

  const codexLogin = report(world(codexRelease()), probe({ auth: () => ({ claude: true, codex: false }), codexTrusted: () => true }));
  assert.deepEqual(ids(codexLogin), ['codex-login']);
  assert.equal(codexLogin.nextSteps[0].actor, 'person');
  assert.ok(codexLogin.nextSteps[0].step.includes('codex login'));
});

test('AC 4: DeepSeek asks for the key instead of a Claude login, in a release and in a manifest', () => {
  const dir = world(deepseekRelease());
  const missing = report(dir, probe({ auth: () => ({ claude: false, codex: false }) }));
  assert.deepEqual(ids(missing), ['deepseek-key']);
  assert.equal(missing.nextSteps[0].actor, 'person');
  assert.equal(missing.nextStepsNote, null);

  const set = report(dir, probe(), { ...ENV, DEEPSEEK_API_KEY: 'sk-test' });
  assert.deepEqual(ids(set), []);

  const manifest = path.join(TEST_TMP, 'manifest-deepseek');
  writeJson(path.join(manifest, 'harness.json'), { name: 'manifest-fixture', version: '1.0.0', archon: { provider: 'claude' }, modelSet: 'deepseek-only' });
  const steps = nextSteps(manifest, { probe: probe(), env: { ...ENV, DEEPSEEK_API_KEY: '' } });
  assert.deepEqual(steps.items.map((i) => i.id), ['deepseek-key']);
  assert.equal(steps.items[0].actor, 'person');
  assert.equal(steps.note, null);
});

test('AC 5: each enabled pinned tool that is missing yields one agent item; absent and disabled tools do not', () => {
  const tool = { version: '0.13.2', bin: { [PLAT]: 'archon' } };
  const enabled = release({ components: { archon: { kind: 'tool', enabled: true, version: '0.13.2' } }, tools: { archon: tool } });
  const missing = report(world(enabled), probe({ toolInstalled: () => false }));
  assert.deepEqual(ids(missing), ['tool-archon']);
  assert.equal(missing.nextSteps[0].actor, 'agent');
  assert.equal(missing.nextSteps[0].step, 'hb tools');
  assert.ok(missing.nextSteps[0].check.includes('installed=true'));

  assert.deepEqual(ids(report(world(enabled), probe())), []);
  const disabled = release({ components: { archon: { kind: 'tool', enabled: false, version: '0.13.2' } }, tools: { archon: tool } });
  assert.deepEqual(ids(report(world(disabled), probe({ toolInstalled: () => false }))), []);
  assert.deepEqual(ids(report(world(release()), probe({ toolInstalled: () => false }))), []);
});

test('AC 6: Jev asks for the shared launcher only when Jev is on and the launcher is missing', () => {
  const dir = world();
  jevOn(dir);
  const missing = report(dir, probe({ jevLauncher: () => null }));
  assert.deepEqual(ids(missing), ['jev-launcher']);
  const item = missing.nextSteps[0];
  assert.equal(item.actor, 'person');
  assert.ok(item.step.includes('HB_JEV_LAUNCHER'));
  assert.ok(item.step.includes('%LOCALAPPDATA%\\Jev\\bin\\jev.mjs'));
  assert.ok(item.check.includes('no jev-launcher'));

  assert.deepEqual(ids(report(dir, probe())), []);
  assert.deepEqual(ids(report(world(), probe({ jevLauncher: () => null }))), []);
});

test('AC 7: the Claude and Codex trust and RTK hook steps name their doctor output', () => {
  const rtkTool = { version: '1.1.0', bin: { [PLAT]: 'rtk' } };
  const rtkComponents = { rtk: { kind: 'tool', enabled: true, version: '1.1.0' } };

  const pluginsRelease = release({ plugins: [{ id: 'core', dir: 'hb-core', name: 'hb-core' }] });
  const trust = report(world(pluginsRelease), probe({ plugins: () => [] }));
  assert.deepEqual(ids(trust), ['claude-trust']);
  assert.equal(trust.nextSteps[0].actor, 'person');
  assert.ok(trust.nextSteps[0].check.includes('hb-* plugins are not loading'));
  assert.deepEqual(ids(report(world(pluginsRelease), probe({ plugins: () => null }))), []);

  const codex = report(world(codexRelease()), probe({ codexTrusted: () => false }));
  assert.deepEqual(ids(codex), ['codex-trust']);
  assert.equal(codex.nextSteps[0].actor, 'person');
  assert.ok(codex.nextSteps[0].step.includes('/hooks'));
  assert.ok(codex.nextSteps[0].check.includes('hb doctor --all no longer lists codex-trust'));

  const codexHook = report(world(codexRelease({ components: rtkComponents, tools: { rtk: rtkTool } })), probe());
  assert.deepEqual(ids(codexHook), ['codex-rtk-hook']);
  assert.equal(codexHook.nextSteps[0].actor, 'agent');
  assert.equal(codexHook.nextSteps[0].step, 'hb sync');
  assert.ok(codexHook.nextSteps[0].check.includes('codex: project hook'));
  const hooked = probe({ local: () => ({ entries: [{ kind: 'codex-hook' }], skipped: [] }) });
  assert.deepEqual(ids(report(world(codexRelease({ components: rtkComponents, tools: { rtk: rtkTool } })), hooked)), []);

  const claudeHook = report(world(release({ components: rtkComponents, tools: { rtk: rtkTool } })), probe({ claudeHook: () => null, plugins: () => [], onPath: (cmd) => cmd !== 'rtk' }));
  assert.deepEqual(ids(claudeHook), ['claude-rtk-hook']);
  assert.equal(claudeHook.nextSteps[0].actor, 'person');
  const short = shortDoctorLines({ ...claudeHook, nextSteps: [...claudeHook.nextSteps, { id: 'claude-trust-work', actor: 'person', step: 'trust profile' }, { id: 'codex-login', actor: 'person', step: 'codex login' }] });
  assert.ok(short.includes('you: codex login'));
  assert.ok(short.includes('Claude Code setup:'));
  assert.ok(short.indexOf('you: trust profile') > short.indexOf('Claude Code setup:'));
  assert.ok(short.indexOf('you: codex login') < short.indexOf('Claude Code setup:'));
  assert.ok(short.includes(`you: ${claudeHook.nextSteps[0].step}`));
  assert.equal(claudeHook.nextSteps[0].step, `"${toolPath('rtk', rtkTool, ENV)}" init -g --auto-patch`);
  assert.ok(claudeHook.nextSteps[0].check.includes('claude: no hook'));
  const onPathHook = report(world(release({ components: rtkComponents, tools: { rtk: rtkTool } })), probe({ claudeHook: () => null, plugins: () => [] }));
  assert.equal(onPathHook.nextSteps[0].step, 'rtk init -g --auto-patch');
  // DH-627: a hook that runs another rtk than the pinned one gets a step that names the pinned binary.
  const oldRtk = report(world(release({ components: rtkComponents, tools: { rtk: rtkTool } })), probe({ plugins: () => [], claudeHook: () => ({ exe: 'rtk', bare: true, version: '0.48.0' }) }));
  assert.deepEqual(ids(oldRtk), ['claude-rtk-version']);
  assert.ok(oldRtk.nextSteps[0].what.includes('runs rtk 0.48.0, not the pinned 1.1.0'));
  assert.ok(oldRtk.nextSteps[0].step.includes(`"${toolPath('rtk', rtkTool, ENV)}" hook claude`));
  // DH-627: a project that tracks its own .codex/hooks.json is not sent to hb sync, which cannot change that file.
  const trackedRelease = () => world(codexRelease({ components: rtkComponents, tools: { rtk: rtkTool } }));
  const trackedMissing = report(trackedRelease(), probe({ codexHookTracked: () => ({ present: false }) }));
  assert.deepEqual(ids(trackedMissing), ['codex-rtk-hook']);
  assert.notEqual(trackedMissing.nextSteps[0].step, 'hb sync');
  assert.ok(trackedMissing.nextSteps[0].step.includes('"command":"rtk hook codex"'));
  assert.ok(trackedMissing.nextSteps[0].check.includes('no longer lists codex-rtk-hook'));
  assert.deepEqual(ids(report(trackedRelease(), probe({ codexHookTracked: () => ({ present: true }) }))), []);
  assert.deepEqual(ids(report(world(release({ components: rtkComponents, tools: { rtk: rtkTool } })), probe({ plugins: () => [] }))), []);
  const notInstalled = report(world(release({ components: rtkComponents, tools: { rtk: rtkTool } })), probe({ toolInstalled: () => false, claudeHook: () => null }));
  assert.equal(ids(notInstalled).includes('claude-rtk-hook'), false);
});

test('AC 8: the note says what still works and what fails when no required provider CLI is installed', () => {
  const dir = world(release({
    archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: model('claude') } } },
  }));
  const r = report(dir, probe({ onPath: () => false }));
  assert.deepEqual(ids(r), ['claude-cli', 'codex-cli']);
  const note = r.nextStepsNote;
  for (const part of ['hb task ...', 'hb build', 'hb install', 'hb activate', "project's own checks", 'hb run', 'provider and agent steps']) {
    assert.ok(note.includes(part), part);
  }
  assert.equal(report(dir, probe({ onPath: (cmd) => cmd === 'claude' })).nextStepsNote, null);
});

test('AC 9: hb init --json keeps JSON on stdout and prints only the pre-release list on stderr', () => {
  const dir = path.join(TEST_TMP, 'init-project');
  fs.mkdirSync(dir, { recursive: true });
  const git = spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(git.status, 0);
  const cli = spawnSync(process.execPath, [CLI, 'init', '--json', '--project', dir], { encoding: 'utf8', env: ENV, windowsHide: true });
  assert.equal(cli.error, undefined);
  assert.equal(cli.status, 0);
  const json = JSON.parse(cli.stdout);
  assert.ok(Array.isArray(json.nextSteps));
  assert.ok(json.nextSteps.length > 0);
  assert.equal(typeof json.nextStepsNote, 'string');
  assert.ok(json.nextSteps.every((i) => Object.keys(i).join(',') === 'id,what,why,actor,step,check'));
  assert.ok(json.nextSteps.some((i) => i.id === 'codex-cli'));
  assert.equal(json.nextSteps.some((i) => /^(tool-|-trust|-hook)/.test(i.id)), false);
  assert.equal(json.nextSteps.some((i) => i.id === 'hb-cli'), false);
  assert.match(cli.stderr, /No provider CLI this release needs is installed/);
  assert.match(cli.stderr, /Next steps \(\d+\):/);
  assert.ok(cli.stderr.includes('codex-cli —'));
});

test('AC 9: hb apply keeps JSON on stdout and prints the list on stderr', () => {
  const dir = path.join(TEST_TMP, 'apply-project');
  writeJson(path.join(dir, 'harness.json'), {
    name: 'apply-fixture',
    version: '0.1.0',
    archon: { provider: 'claude', model: 'opus', effort: 'high' },
    checks: { test: 'true' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: POLICY } } },
  });
  const remote = path.join(TEST_TMP, 'apply-remote.git');
  assert.equal(spawnSync('git', ['init', '--bare', '-q', remote], { windowsHide: true }).status, 0);
  assert.equal(spawnSync('git', ['init', '-q', dir], { windowsHide: true }).status, 0);
  assert.equal(spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', remote], { windowsHide: true }).status, 0);
  const cli = spawnSync(process.execPath, [CLI, 'apply', '--json', '--project', dir], { encoding: 'utf8', env: ENV, windowsHide: true });
  assert.equal(cli.error, undefined);
  assert.equal(cli.status, 0, cli.stderr);
  const json = JSON.parse(cli.stdout);
  assert.ok(Array.isArray(json.nextSteps));
  assert.deepEqual(json.nextSteps.map((i) => i.id), ['claude-cli']);
  assert.equal(typeof json.nextStepsNote, 'string');
  assert.equal(json.nextSteps.some((i) => /^(tool-|-trust|-hook)/.test(i.id)), false);
  assert.match(cli.stderr, /Next steps \(1\):/);
  assert.ok(cli.stderr.includes('claude-cli —'));
  assert.match(cli.stderr, /No provider CLI this release needs is installed/);
});

test('DH-3065: an unsaved setup or a damaged release is the one step hb doctor names, also while a newer hb is installed', () => {
  const line = 'the Hornbook setup is committed but not pushed to origin/main yet: run git push origin main';
  const versions = { order: 'newer', differs: true };
  assert.deepEqual(doctorNext({ warnings: [], versions, release: { setup: { line } } }), [line]);
  assert.deepEqual(doctorNext({ warnings: [], versions, release: {}, damage: { step: 'restore it' } }), ['restore it']);
  assert.match(doctorNext({ warnings: [], versions }).join('\n'), /^the project's coordinator can plan hb upgrade/);
});

// A printed command, run as printed in the folder it was printed for.
const runPrinted = (dir, command) => {
  const r = spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `${command}\n${r.stderr}`);
};

// A new project whose first setup is committed. hb apply pushed the backlog branch, and nobody has pushed main yet.
function committedSetup() {
  const { root, remote, project } = setup(0);
  const id = 'fixture-1.0.0', at = path.join(project, `.harness/releases/${id}`);
  writeJson(path.join(project, '.harness/active.json'), { release: id });
  writeJson(path.join(project, '.harness/ledger.json'), { release: id, files: {}, preexisting: {}, reused: {} });
  writeJson(path.join(at, 'release.json'), release({ content: releaseContent(at) }));
  git(project, 'add', '-f', '.harness');
  git(project, 'commit', '-qm', 'Set up Hornbook');
  git(remote, 'update-ref', '-d', 'refs/heads/main');
  git(project, 'update-ref', '-d', 'refs/remotes/origin/main');
  return { root, remote, project };
}
// Somebody else's clone after the push: it holds the setup from another branch and the backlog, never the integration branch.
// `alias` is the workflow remote: origin, or the private one its manifest names.
function narrowClone({ root, remote }, alias) {
  const dir = clone(root, remote, `clone-${alias}`, ['--single-branch', '--branch', 'topic']);
  if (alias !== 'origin') {
    git(dir, 'remote', 'rename', 'origin', alias);
    git(root, 'init', '-q', '--bare', 'public.git');
    git(dir, 'remote', 'add', 'origin', path.join(root, 'public.git'));
    writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', workflowRemote: alias, components: {} });
  }
  const { route, error } = routeOf(dir);
  assert.equal(error, undefined);
  git(dir, 'fetch', '-q', alias, `refs/heads/hb/backlog:${route.ref('hb/backlog')}`);
  return { dir, main: route.ref('main') };
}
const PUSH = 'the Hornbook setup is committed but not pushed to origin/main yet: run git push origin main';

test('DH-3084: a setup that was never pushed names the push, and a run in a clone fetches the integration branch by itself', () => {
  const s = committedSetup();
  assert.equal(report(s.project).release.setup.line, PUSH);
  assert.equal(unsavedSetup(s.project).line, PUSH, 'also after a run looked for the branch on the remote');
  runPrinted(s.project, PUSH.split(': run ')[1]);
  assert.equal(report(s.project).release.setup, null);
  git(s.project, 'push', '-q', 'origin', 'main:topic');
  for (const alias of ['origin', 'hb-private']) {
    const { dir, main } = narrowClone(s, alias);
    assert.equal(unsavedSetup(dir), null, alias);
    // The remote has no such branch any more: a fetch cannot help, so the run names the push.
    git(dir, 'update-ref', '-d', main);
    git(s.remote, 'update-ref', '-d', 'refs/heads/main');
    assert.match(unsavedSetup(dir).step, new RegExp(`git push ${alias} main$`), alias);
    git(s.project, 'push', '-q', 'origin', 'main');
  }
});

test('DH-3084: a clone without the integration branch names the fetch, after which the pushed setup reads as pushed', () => {
  const s = committedSetup();
  git(s.project, 'push', '-q', 'origin', 'main', 'main:topic');
  const fetchLine = (alias, main) => `this clone has not fetched ${alias}/main yet, so hb cannot tell whether the Hornbook setup is on it: run git fetch ${alias} 'refs/heads/main:${main}'`;
  for (const alias of ['origin', 'hb-private']) {
    const { dir, main } = narrowClone(s, alias);
    const { line } = setupStep(dir);
    assert.equal(line, fetchLine(alias, main));
    // On a private route hb doctor fetches the workflow branches itself with the backlog, so only origin needs the step there.
    const said = shortDoctorLines(report(dir));
    assert.doesNotMatch(said.join('\n'), /not pushed|run git push/, alias);
    assert.equal(said.at(-1) === `next: ${line}`, alias === 'origin', said.at(-1));
    assert.equal(said[0].includes('; the integration branch is not fetched here yet'), alias === 'origin', said[0]);
    if (alias !== 'origin') git(dir, 'update-ref', '-d', main);
    runPrinted(dir, line.split(': run ')[1]);
    assert.equal(setupStep(dir), null, alias);
    assert.equal(report(dir).release.setup, null, alias);
  }
});

test('DH-3084: before the first hb apply the first line of hb doctor names what hb apply would refuse for, with its step', () => {
  const hb = (dir, ...args) => spawnSync(process.execPath, [CLI, ...args, '--project', dir], { encoding: 'utf8', env: ENV, windowsHide: true });
  const remote = path.join(TEST_TMP, 'before-apply-remote.git');
  git(TEST_TMP, 'init', '-q', '--bare', remote);
  const rows = { check: (dir) => git(dir, 'remote', 'add', 'origin', remote), remote: (dir) => writeJson(path.join(dir, 'package.json'), { scripts: { test: 'node --test' } }) };
  for (const [missing, prepare] of Object.entries(rows)) {
    const dir = path.join(TEST_TMP, `before-apply-${missing}`);
    fs.mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    prepare(dir);
    assert.equal(hb(dir, 'init').status, 0, missing);
    const lines = hb(dir, 'doctor').stdout.trimEnd().split('\n');
    const refusal = hb(dir, 'apply', '--as', 'claude:coord');
    assert.equal(refusal.status, 1, missing);
    const why = refusal.stderr.trimEnd().split('\n').at(-1).replace(/^hb: /, '');
    assert.match(why, missing === 'check' ? /^no checks were found/ : /^no origin remote/);
    assert.ok(lines[0].startsWith(`hb doctor: no release is active yet; hb apply would refuse: ${why}`), `${lines[0]}\n${why}`);
    assert.ok(lines.at(-1).startsWith('next: ') && why.includes(lines.at(-1).slice('next: '.length)), lines.at(-1));
  }
  // The named step for a missing remote, and a project judged elsewhere: nothing is missing any more.
  const dir = path.join(TEST_TMP, 'before-apply-remote');
  assert.equal(hb(dir, 'init', '--local-remote').status, 0);
  const file = path.join(dir, 'hornbook.json');
  writeJson(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), checks: 'none' });
  const ready = hb(dir, 'doctor').stdout.trimEnd().split('\n');
  assert.doesNotMatch(ready[0], /would refuse/);
});
