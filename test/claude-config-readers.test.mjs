// DH-795: doctor, the run preflight, user-skill reuse and transcript evidence read the Claude config folder a hb run uses
// (HB_CLAUDE_CONFIG_DIR, else the ambient CLAUDE_CONFIG_DIR, else the default), and never the default folder when another
// applies. A fake claude program answers from the CLAUDE_CONFIG_DIR it is started with and logs it, so a read of the wrong
// folder shows in the log.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fixtureEnv } from './fixture-program.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { agentAuth, claudeRtk, doctor, doctorProbe, nextSteps, skillWarnings } from '../src/doctor.mjs';
import { transcriptFolder, workflowEvidence } from '../src/evidence.mjs';
import { claudeSkillsRoot, install, verifyReused } from '../src/project.mjs';
import { claudeConfig, claudeLoginCommand, shellFolder } from '../src/claude-config.mjs';
import { builderIdentity } from '../src/build.mjs';
import { treeHash, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';
import { sealRelease } from './release-fixture.mjs';

const HB = 'HB_CLAUDE_CONFIG_DIR';
const PLAT = `${process.platform}-${process.arch}`;
const ROOT = fs.mkdtempSync(path.join(TEST_TMP, 'readers-'));
const HOME = path.join(ROOT, 'home');
const DEFAULT = path.join(HOME, '.claude');
const WORK = path.join(ROOT, 'work');
const AMBIENT = path.join(ROOT, 'ambient');
const LOG = path.join(ROOT, 'claude-calls.log');
for (const d of [DEFAULT, WORK, AMBIENT]) fs.mkdirSync(d, { recursive: true });

// The fake claude: `auth status` says loggedIn when the folder holds a file named login, `plugin list --json` lists the
// hb-core plugin when it holds one named trusted. Every call appends the folder it saw.
const FAKE_BIN = path.join(ROOT, 'bin');
fs.mkdirSync(FAKE_BIN, { recursive: true });
const FAKE = path.join(FAKE_BIN, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME, '.claude');
fs.appendFileSync(${JSON.stringify(LOG)}, dir + '\\n');
if (process.argv[2] === 'auth') console.log(JSON.stringify({ loggedIn: fs.existsSync(path.join(dir, 'login')) }));
else console.log(JSON.stringify(fs.existsSync(path.join(dir, 'trusted')) ? [{ id: 'hb-core@skills-dir', enabled: true }] : []));
`);
const HOOK = { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } };
const BASE_ENV = { ...fixtureEnv(FAKE_BIN, { claude: FAKE, codex: path.join(FAKE_BIN, 'absent') }), HOME: HOME, USERPROFILE: HOME, HB_HOME: HOME, HB_JEV_LAUNCHER: '', DEEPSEEK_API_KEY: '' };
delete BASE_ENV.CLAUDE_CONFIG_DIR;
// The runner switches the sign-in check off and names Node as the Claude program (test/run-suite.mjs); here the fake is asked.
delete BASE_ENV.HB_SIGN_IN_CHECK;
delete BASE_ENV.CLAUDE_BIN_PATH;
delete BASE_ENV[HB];
const env = (extra = {}) => ({ ...BASE_ENV, ...extra });
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean) : []);

// Each case sets what the folders hold: login and trusted markers and an RTK hook, per folder.
function setFolder(dir, { login = false, trusted = false, hook = false } = {}) {
  for (const [file, on] of [['login', login], ['trusted', trusted]]) { if (on) fs.writeFileSync(path.join(dir, file), ''); else fs.rmSync(path.join(dir, file), { force: true }); }
  if (hook) writeJson(path.join(dir, 'settings.json'), HOOK); else fs.rmSync(path.join(dir, 'settings.json'), { force: true });
}
const healthy = { login: true, trusted: true, hook: true };
const bare = {};

const pick = { provider: 'claude', model: 'opus', effort: 'high' };
const RELEASE = {
  id: 'readers-1.0.0', components: { rtk: { kind: 'tool', enabled: true, version: '1.1.0' } }, plugins: [{ id: 'core', dir: 'hb-core', name: 'hb-core' }], skills: {},
  tools: { rtk: { version: '1.1.0', bin: { [PLAT]: 'rtk' } } }, agents: ['claude'],
  archon: { provider: 'claude', providers: ['claude'], models: { 'hornbook-task': { implement: pick } } },
};
let n = 0;
function project({ release = RELEASE } = {}) {
  const dir = path.join(ROOT, `p${++n}`);
  if (release) {
    writeJson(statePath(dir, 'active.json'), { release: release.id });
    writeJson(statePath(dir, `releases/${release.id}/release.json`), release);
    sealRelease(statePath(dir, `releases/${release.id}`));
  } else writeJson(path.join(dir, 'harness.json'), { name: 'readers', version: '1.0.0', archon: { provider: 'claude' } });
  return dir;
}
const probeFor = (dir, e) => ({ ...doctorProbe(dir, e, { home: HOME, versionOf: () => '1.1.0' }), toolInstalled: () => true, jevLauncher: () => '/j', codexTrusted: () => true, cli: () => ({ state: 'same' }) });
const steps = (dir, e) => { fs.rmSync(LOG, { force: true }); return nextSteps(dir, { probe: probeFor(dir, e), env: e }).items; };
const byId = (items) => Object.fromEntries(items.map((i) => [i.id, i]));
const FOLDERS = [['the active release', () => project()], ['harness.json alone', () => project({ release: null })]];

for (const [where, make] of FOLDERS) {
  test(`AC 1 ${where}: HB_CLAUDE_CONFIG_DIR decides the login from that folder, whatever the default holds`, () => {
    const dir = make();
    setFolder(DEFAULT, healthy);
    setFolder(WORK, bare);
    const missing = byId(steps(dir, env({ [HB]: WORK })));
    assert.ok(missing['claude-login'], 'the folder has no login');
    assert.deepEqual([...new Set(calls())], [WORK], 'claude was only ever asked for the chosen folder');
    setFolder(DEFAULT, bare);
    setFolder(WORK, healthy);
    assert.equal(byId(steps(dir, env({ [HB]: WORK })))['claude-login'], undefined);
    assert.deepEqual([...new Set(calls())], [WORK]);
  });

  test(`AC 1 ${where}: an ambient CLAUDE_CONFIG_DIR decides the login when HB_CLAUDE_CONFIG_DIR is unset`, () => {
    const dir = make();
    setFolder(DEFAULT, healthy);
    setFolder(AMBIENT, bare);
    assert.ok(byId(steps(dir, env({ CLAUDE_CONFIG_DIR: AMBIENT })))['claude-login']);
    assert.deepEqual([...new Set(calls())], [AMBIENT]);
    setFolder(DEFAULT, bare);
    setFolder(AMBIENT, healthy);
    assert.equal(byId(steps(dir, env({ CLAUDE_CONFIG_DIR: AMBIENT })))['claude-login'], undefined);
    // HB_CLAUDE_CONFIG_DIR wins over the ambient one.
    setFolder(WORK, bare);
    assert.ok(byId(steps(dir, env({ CLAUDE_CONFIG_DIR: AMBIENT, [HB]: WORK })))['claude-login']);
    assert.deepEqual([...new Set(calls())], [WORK]);
  });
}

test('AC 1 and 2: trust and the RTK hook come from the chosen folder, and their fix texts name it', () => {
  const dir = project();
  setFolder(DEFAULT, healthy);
  setFolder(WORK, { login: true });
  const named = byId(steps(dir, env({ [HB]: WORK })));
  assert.deepEqual(Object.keys(named).sort(), ['claude-rtk-hook', 'claude-trust']);
  assert.ok(named['claude-trust'].step.includes(`CLAUDE_CONFIG_DIR=${shellFolder(WORK)}`));
  assert.ok(named['claude-rtk-hook'].step.includes(`CLAUDE_CONFIG_DIR=${shellFolder(WORK)}`));
  assert.ok(named['claude-rtk-hook'].step.includes(path.join(WORK, 'settings.json')));
  // A hook that runs another rtk is the version item, and it names the settings file of the folder.
  writeJson(path.join(WORK, 'settings.json'), { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } });
  const old = steps(dir, { ...env({ [HB]: WORK }) });
  assert.equal(byId(old)['claude-rtk-version'], undefined, 'the default folder has the same hook and the version matches');
  const stale = nextSteps(dir, { probe: { ...probeFor(dir, env({ [HB]: WORK })), claudeHook: () => claudeRtk(WORK, () => '0.1.0') }, env: env({ [HB]: WORK }) }).items;
  assert.ok(byId(stale)['claude-rtk-version'].step.includes(path.join(WORK, 'settings.json')));
});

test('AC 2: the login fix names the folder, for an ambient one too, and is unchanged for the default folder', () => {
  const dir = project();
  setFolder(WORK, bare);
  setFolder(AMBIENT, bare);
  setFolder(DEFAULT, { trusted: true, hook: true });
  const fix = (extra) => byId(steps(dir, env(extra)))['claude-login'].step;
  assert.equal(fix({ [HB]: WORK }), `CLAUDE_CONFIG_DIR=${shellFolder(WORK)} claude auth login`);
  assert.equal(fix({ CLAUDE_CONFIG_DIR: AMBIENT }), `CLAUDE_CONFIG_DIR=${shellFolder(AMBIENT)} claude auth login`);
  assert.equal(fix({}), 'claude auth login');
  const defaults = byId(steps(dir, env()));
  assert.equal(defaults['claude-login'].what, 'Claude Code is not signed in');
  assert.equal(defaults['claude-login'].check, 'claude auth status reports "loggedIn": true');
  setFolder(DEFAULT, { login: true, trusted: false });
  assert.equal(byId(steps(dir, env()))['claude-trust'].step, "accept Claude Code's workspace trust prompt in this folder");
  setFolder(DEFAULT, { login: true, trusted: true, hook: false });
  assert.match(byId(steps(dir, env()))['claude-rtk-hook'].step, /^"[^"]*rtk[^"]*" init -g --auto-patch$|^rtk init -g --auto-patch$/);
});

test('AC 1 and 3: an unusable HB_CLAUDE_CONFIG_DIR is a refusal in doctor and the preflight, and no folder is asked instead', () => {
  const dir = project();
  setFolder(DEFAULT, healthy);
  const items = steps(dir, env({ [HB]: path.join(ROOT, 'missing-folder') }));
  assert.equal(byId(items)['claude-login'].what, 'the Claude config folder of a run is unusable');
  assert.match(byId(items)['claude-login'].step, /HB_CLAUDE_CONFIG_DIR is .*missing-folder, which does not exist/);
  assert.deepEqual(Object.keys(byId(items)), ['claude-login'], 'no trust or hook item is decided from another folder');
  assert.deepEqual(calls(), []);
});

test('AC 1: the doctor rows describe the chosen folder', () => {
  const dir = project();
  const report = (e) => doctor(dir, { probe: probeFor(dir, e), env: e, home: HOME, external: { spend: () => ({}), projects: () => [] } });
  setFolder(DEFAULT, healthy);
  setFolder(WORK, bare);
  const archon = (r) => r.components.find((c) => c.id === 'rtk');
  const named = archon(report(env({ [HB]: WORK })));
  assert.match(named.active, /^claude: no hook, claude folder .*work/);
  assert.equal(archon(report(env())).active.startsWith('claude: user hook runs rtk 1.1.0'), true);
  assert.equal(archon(report(env())).active.includes('claude folder'), false);
});

function preflightWorld() {
  const dir = project();
  writeFile(path.join(dir, '.archon/workflows/hornbook/demo/demo.yaml'), 'name: demo\nnodes:\n  - id: plan\n    provider: claude\n    model: opus\n    prompt: plan\n');
  writeJson(statePath(dir, 'active.json'), { release: RELEASE.id, builder: builderIdentity() });
  return dir;
}

test('AC 3: the preflight judges the login of the effective folder, independent of the default login', () => {
  const dir = preflightWorld();
  const run = (e) => { fs.rmSync(LOG, { force: true }); return preflightReport(dir, 'demo', { env: e, auth: agentAuth }); };
  setFolder(DEFAULT, healthy);
  setFolder(WORK, bare);
  const missing = run(env({ [HB]: WORK }));
  assert.ok(missing.lines.includes('step plan: claude/opus; Claude login missing'));
  assert.ok(missing.lines.some((l) => l.startsWith(`unmet: Sign in first: Claude Code is signed out; run CLAUDE_CONFIG_DIR=${shellFolder(WORK)} claude auth login, `)), missing.lines.join('\n'));
  assert.equal(missing.ok, false);
  assert.deepEqual([...new Set(calls())], [WORK]);
  setFolder(DEFAULT, bare);
  setFolder(WORK, healthy);
  const present = run(env({ [HB]: WORK }));
  assert.ok(present.lines.includes('step plan: claude/opus; Claude login present'));
  assert.equal(present.lines.some((l) => l.startsWith('unmet:')), false);
  // The default folder, with nothing set, is judged as before.
  setFolder(DEFAULT, healthy);
  assert.ok(run(env()).lines.includes('step plan: claude/opus; Claude login present'));
});

test('AC 3: the preflight prints an unusable HB_CLAUDE_CONFIG_DIR as an unmet line and does not ask claude', () => {
  const dir = preflightWorld();
  setFolder(DEFAULT, healthy);
  fs.rmSync(LOG, { force: true });
  const report = preflightReport(dir, 'demo', { env: env({ [HB]: 'relative/folder' }), auth: agentAuth });
  assert.equal(report.ok, false);
  const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
  assert.equal(unmet.length, 1, report.lines.join('\n'));
  assert.match(unmet[0], /^unmet: HB_CLAUDE_CONFIG_DIR is relative\/folder, which is not an absolute path/);
  assert.deepEqual(calls(), []);
});

test('AC 3: an unusable HB_CLAUDE_CONFIG_DIR is unmet and not ok for a workflow with no Claude step, as the launch refuses it', () => {
  const dir = preflightWorld();
  writeFile(path.join(dir, '.archon/workflows/hornbook/codexonly/codexonly.yaml'), 'name: codexonly\nnodes:\n  - id: plan\n    provider: codex\n    model: gpt-5\n    prompt: plan\n');
  writeFile(path.join(dir, '.archon/workflows/hornbook/noai/noai.yaml'), 'name: noai\nnodes:\n  - id: go\n    bash: echo hi\n');
  for (const workflow of ['codexonly', 'noai']) {
    fs.rmSync(LOG, { force: true });
    const bad = preflightReport(dir, workflow, { env: env({ [HB]: 'relative/folder' }), auth: agentAuth });
    const unmet = bad.lines.filter((l) => l.startsWith('unmet: HB_CLAUDE_CONFIG_DIR'));
    assert.equal(bad.ok, false, `${workflow}: ${bad.lines.join('\n')}`);
    assert.equal(unmet.length, 1, bad.lines.join('\n'));
    assert.match(unmet[0], /^unmet: HB_CLAUDE_CONFIG_DIR is relative\/folder, which is not an absolute path/);
    assert.deepEqual(calls(), []);
    assert.equal(preflightReport(dir, workflow, { env: env({ [HB]: WORK }), auth: agentAuth }).lines.some((l) => l.startsWith('unmet: HB_CLAUDE')), false);
  }
});

test('the login command quotes a folder for the shell', () => {
  const odd = path.join(ROOT, "odd $HOME `x` 'q'");
  fs.mkdirSync(odd, { recursive: true });
  if (process.platform !== 'win32') {
    // The quoted word reaches the shell as the folder itself: no expansion of $ or backticks.
    const echoed = execFileSync('sh', ['-c', `printf %s ${shellFolder(odd)}`], { encoding: 'utf8', windowsHide: true });
    assert.equal(echoed, odd);
    assert.equal(claudeLoginCommand('/home/me/$work', 'linux'), "CLAUDE_CONFIG_DIR='/home/me/$work' claude auth login");
    assert.equal(claudeLoginCommand('/home/me/work', 'linux'), 'CLAUDE_CONFIG_DIR=/home/me/work claude auth login');
  }
  assert.equal(claudeLoginCommand('C:\\Users\\me\\my work', 'win32'), String.raw`CLAUDE_CONFIG_DIR='C:\Users\me\my work' claude auth login`);
});

test('Windows login folder is a literal shell word in Git Bash', () => {
  const dollar = 'C:/hb/$DH795_QUOTE';
  assert.equal(shellFolder(dollar, 'win32'), "'C:/hb/$DH795_QUOTE'");
  assert.equal(claudeLoginCommand(dollar, 'win32'), "CLAUDE_CONFIG_DIR='C:/hb/$DH795_QUOTE' claude auth login");
  if (process.platform !== 'win32') {
    // Git Bash follows Bash quoting. Exercise win32 output in a POSIX shell without claiming a native Windows run.
    for (const folder of [dollar, String.raw`C:\Users\me\my work`, "C:/hb/it's $DH795_QUOTE `printf wrong`"]) {
      const actual = execFileSync('sh', ['-c', `printf %s ${shellFolder(folder, 'win32')}`], {
        encoding: 'utf8', windowsHide: true, env: { ...process.env, DH795_QUOTE: 'expanded' },
      });
      assert.equal(actual, folder);
    }
  }
});

test('the doctor RTK row says the folder is unusable, not that the hook is missing', () => {
  const dir = project();
  const e = env({ [HB]: path.join(ROOT, 'missing-folder') });
  const row = doctor(dir, { probe: probeFor(dir, e), env: e, home: HOME, external: { spend: () => ({}), projects: () => [] } }).components.find((c) => c.id === 'rtk');
  assert.match(row.active, /^claude: hook not read, the Claude config folder is unusable/);
  assert.equal(row.active.includes('claude: no hook'), false);
});

const skill = (root, name, text) => writeFile(path.join(root, name, 'SKILL.md'), text);

test('AC 4: the personal-skill check and the reuse read the skills of the effective folder', () => {
  const p = path.join(ROOT, 'skills-project');
  skill(path.join(p, '.claude/skills'), 'mine', 'pinned\n');
  execFileSync('git', ['init', '-q'], { cwd: p, windowsHide: true });
  const ledger = { files: { '.claude/skills/mine/SKILL.md': 'x' }, reused: {} };
  skill(path.join(DEFAULT, 'skills'), 'mine', 'default copy\n');
  skill(path.join(WORK, 'skills'), 'mine', 'pinned\n');
  assert.deepEqual(skillWarnings(p, ledger, WORK), [], 'the chosen folder holds the pinned copy');
  assert.equal(skillWarnings(p, ledger, DEFAULT).length, 1);
  assert.equal(claudeSkillsRoot(RELEASE.archon, env({ [HB]: WORK })), path.join(WORK, 'skills'));
  assert.equal(claudeSkillsRoot(RELEASE.archon, env({ CLAUDE_CONFIG_DIR: AMBIENT })), path.join(AMBIENT, 'skills'));
  assert.equal(claudeSkillsRoot(RELEASE.archon, env()), path.join(HOME, '.claude', 'skills'));
  assert.equal(claudeSkillsRoot(RELEASE.archon, env({ [HB]: 'relative' })), null);
  assert.equal(claudeSkillsRoot({ provider: 'codex' }, env({ [HB]: 'relative' })), path.join(HOME, '.claude', 'skills'), 'a release with no Claude step ignores the variable');
  const reused = { reused: { 'claude:mine': treeHash(path.join(WORK, 'skills/mine')) } };
  assert.deepEqual(verifyReused(reused, path.join(WORK, 'skills')), []);
  assert.equal(verifyReused(reused, path.join(DEFAULT, 'skills')).length, 1);
  assert.equal(verifyReused(reused, null).length, 1);
});

test('AC 4: install reuses a skill copy from the chosen folder and not from the default one', () => {
  const src = path.join(ROOT, 'src', 'rel-1');
  const SKILL = 'shared skill\n';
  writeFile(path.join(src, 'skills/shared/SKILL.md'), SKILL);
  writeFile(path.join(src, 'claude/hb-x/SKILL.md'), 'x\n');
  writeJson(path.join(src, 'release.json'), {
    id: 'rel-1', content: treeHash(src), agents: ['claude'], tools: {}, gates: {},
    skills: { shared: { surfaces: ['claude'], reuse: true } },
    archon: { provider: 'claude' },
  });
  const reusedWith = (extra, folders) => {
    for (const d of [DEFAULT, WORK]) fs.rmSync(path.join(d, 'skills'), { recursive: true, force: true });
    for (const d of folders) skill(path.join(d, 'skills'), 'shared', SKILL);
    const p = path.join(ROOT, `install-${++n}`);
    fs.mkdirSync(p, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: p, windowsHide: true });
    const saved = { ...process.env };
    Object.assign(process.env, extra);
    try { install(p, src); } finally { for (const k of Object.keys(extra)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
    return Object.keys(JSON.parse(fs.readFileSync(statePath(p, 'ledger.json'), 'utf8')).reused);
  };
  const saved = { home: process.env.HB_HOME, ambient: process.env.CLAUDE_CONFIG_DIR };
  process.env.HB_HOME = HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    assert.deepEqual(reusedWith({ [HB]: WORK }, [WORK]), ['claude:shared']);
    assert.deepEqual(reusedWith({ [HB]: WORK }, [DEFAULT]), [], 'the default folder is not consulted');
    assert.deepEqual(reusedWith({}, [DEFAULT]), ['claude:shared'], 'unchanged for the default folder');
    assert.deepEqual(reusedWith({}, [WORK]), []);
  } finally {
    if (saved.home === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = saved.home;
    if (saved.ambient !== undefined) process.env.CLAUDE_CONFIG_DIR = saved.ambient;
  }
});

test('AC 5: transcript evidence reads the folder the record names, and the default folder for a record without one', () => {
  const WT = path.join(ROOT, 'wt');
  const ENC = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
  assert.equal(transcriptFolder(WT, WORK), path.join(WORK, 'projects', ENC(WT)));
  assert.equal(transcriptFolder(WT), path.join(os.homedir(), '.claude', 'projects', ENC(WT)));
  const transcript = (claudeDir, session, command) => {
    const rows = [{ type: 'assistant', uuid: 'u1', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] } }];
    writeFile(path.join(claudeDir, 'projects', ENC(WT), `${session}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  };
  const evidence = (record) => {
    const artifacts = path.join(ROOT, `art-${++n}`);
    writeJson(path.join(artifacts, 'run-record.json'), { run: 'r1', verdict: 'passed', workingPath: WT, steps: { implement: { sessionIds: ['S1'], provider: 'claude', origin: 'fresh', state: 'completed' } }, ...record });
    const lines = [{ run: 'r1', workflow: 'hornbook-task', release: 'rel', verdict: 'passed', artifacts, at: '2026-11-14T00:00:00Z' }];
    return workflowEvidence({ workflow: 'hornbook-task', release: 'rel', lines, malformed: 0, home: HOME }).steps?.[0];
  };
  transcript(WORK, 'S1', 'ls');
  const named = evidence({ claudeConfig: { dir: WORK, source: HB } });
  assert.notEqual(named?.code, 'transcript-missing', JSON.stringify(named));
  assert.equal(named?.boundary, 'known');
  assert.equal(named.counts.shell, 1);
  // A record without a folder reads the default folder, where the transcript is not.
  assert.equal(evidence({})?.code, 'transcript-missing');
  transcript(DEFAULT, 'S1', 'ls');
  transcript(DEFAULT, 'S1', 'ls && pwd');
  assert.equal(evidence({})?.boundary, 'known');
});

// DH-1010: a DeepSeek release's steps run as Claude steps, so Claude Code writes their transcripts into the ambient folder
// (or the default one); a run record naming that folder must have its step evidence read there, which is what hb doctor and
// its rtk row read.
test('AC 5: a DeepSeek run records the ambient folder, and its step evidence is read there', () => {
  const deepseek = { archon: { provider: 'claude', models: { 'hornbook-task': { implement: { provider: 'claude', model: 'deepseek-flash', effort: 'high' } } } } };
  const resolved = claudeConfig(deepseek.archon, env({ CLAUDE_CONFIG_DIR: AMBIENT, DEEPSEEK_API_KEY: 'd' }));
  assert.deepEqual(resolved, { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
  const WT = path.join(ROOT, 'wt-deepseek');
  const ENC = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
  const rows = [
    { type: 'assistant', uuid: 'u1', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git status' } }] } },
    { type: 'attachment', uuid: 'u2', attachment: { type: 'hook_success', hookEvent: 'PreToolUse', toolUseID: 't1', stdout: JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: 'RTK auto-rewrite', updatedInput: { command: 'rtk git status' } } }) } },
  ];
  writeFile(path.join(AMBIENT, 'projects', ENC(WT), 'S1.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const artifacts = path.join(ROOT, `art-deepseek-${++n}`);
  writeJson(path.join(artifacts, 'run-record.json'), { run: 'r1', verdict: 'passed', workingPath: WT, claudeConfig: resolved, steps: { implement: { sessionIds: ['S1'], provider: 'claude', origin: 'fresh', state: 'completed' } } });
  const lines = [{ run: 'r1', workflow: 'hornbook-task', release: 'rel', verdict: 'passed', claudeConfig: resolved, artifacts, at: '2026-11-14T00:00:00Z' }];
  const read = workflowEvidence({ workflow: 'hornbook-task', release: 'rel', lines, malformed: 0, home: HOME }).steps?.[0];
  assert.notEqual(read?.code, 'transcript-missing', JSON.stringify(read));
  assert.equal(read?.boundary, 'known');
  assert.equal(read.counts.rewritten, 1, 'the rtk row reads the rewrites of that folder');
});

test('AC 2: a folder whose path holds a space is quoted as one word in every command the fix texts print, and the settings path is shown plain', () => {
  const dir = project();
  const SPACED = path.join(ROOT, 'my claude');
  fs.mkdirSync(SPACED, { recursive: true });
  const quoted = shellFolder(SPACED);
  setFolder(SPACED, bare);
  const items = byId(steps(dir, env({ [HB]: SPACED })));
  assert.equal(items['claude-login'].step, `CLAUDE_CONFIG_DIR=${quoted} claude auth login`);
  assert.ok(items['claude-login'].check.includes(`CLAUDE_CONFIG_DIR=${quoted},`));
  assert.ok(items['claude-trust'].step.includes(`CLAUDE_CONFIG_DIR=${quoted} and`));
  assert.ok(items['claude-rtk-hook'].step.includes(`CLAUDE_CONFIG_DIR=${quoted} `));
  assert.ok(items['claude-rtk-hook'].step.includes(`holds the hook`) && items['claude-rtk-hook'].step.includes(`check that ${path.join(SPACED, 'settings.json')} holds`));
});
