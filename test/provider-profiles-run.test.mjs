// DH-1170: a fresh run selects one of the release's compiled provider profiles, runs its variant on the selected
// account, refuses an explicit profile a roster-only host cannot use, proves the profiled launch on settlement, and
// continues only on the account the run was admitted on. No real account is touched: every credential is synthetic and
// every home is disposable.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { ARCHON, project, standIn, variant, WORK_MODEL } from './profile-run-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { answerAccount, answerRun } from '../src/run-answer.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { agentAuth } from '../src/doctor.mjs';
import { parseNodes, providerProfileFacts } from '../src/models.mjs';
import { continuationProfile, profileEnv, profileRecord, resolveAccounts, resolveRunProfile, variantFile } from '../src/provider-profiles.mjs';
import { toolPath } from '../src/tools.mjs';
import { hashFile, readJson, treeHash, writeFile, writeJson } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { sealRelease } from './release-fixture.mjs';

const RUN = 'run-profile';
const START = '0123456789abcdef0123456789abcdef01234567';
const env = (extra = {}) => ({ ...process.env, WORK_CLAUDE_KEY: 'synthetic-work-key', ...extra });
const auth = () => ({ claude: true });
const setters = [];
function withEnv(values) {
  const previous = {};
  for (const [k, v] of Object.entries(values)) { previous[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  setters.push(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
}
afterEach(() => { while (setters.length) setters.pop()(); });

test('profile selection: the CLI takes the release default and explicit profiles, and refuses the rest before Archon', () => {
  const { p, root } = project();
  withEnv({ WORK_CLAUDE_KEY: 'synthetic-work-key', HB_HOME: path.join(root, 'home'), ARCHON_HOME: path.join(root, 'archon-home') });
  const report = (extra) => preflightReport(p, 'demo', { noWorktree: true, env: env(), auth, ...extra });
  const defaulted = report({});
  assert.ok(defaulted.lines.includes('profile: sub (variant ' + hashFile(variantFile(path.join(p, '.harness/releases/test'), 'sub', 'demo')).slice(0, 12) + '; accounts claude ' + path.join(root, 'claude-sub') + ')'), defaulted.lines.join('\n'));
  assert.equal(defaulted.ok, true, defaulted.lines.join('\n'));
  const explicit = report({ profile: 'work' });
  assert.ok(explicit.lines.some((l) => l.startsWith('profile: work (')), explicit.lines.join('\n'));
  assert.equal(explicit.ok, true, explicit.lines.join('\n'));
  // Unknown and disallowed ids refuse with the allowed list.
  const unknown = report({ profile: 'nope' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.lines.find((l) => l.startsWith('unmet:')), /provider profile "nope" is not allowed by release test; allowed profiles: sub, work/);
  // An explicit profile on a model-free workflow, and on a protected recheck, is refused rather than silently ignored.
  const noai = preflightReport(p, 'noai', { noWorktree: true, env: env(), auth, profile: 'sub' });
  assert.equal(noai.ok, false);
  assert.match(noai.lines.find((l) => l.startsWith('unmet:')), /workflow noai has no AI step, so it takes no --profile/);
  const protectedReport = report({ profile: 'sub', requireStepBoundary: true });
  assert.equal(protectedReport.ok, false);
  assert.match(protectedReport.lines.find((l) => l.startsWith('unmet:')), /protected recheck uses its own dedicated account and takes no --profile/);
});

test('profile account: the run environment carries the selected account, never the launcher-wide one', (t) => {
  const { p, root, sub, rel, roster } = project();
  const stand = standIn(root);
  withEnv({ WORK_CLAUDE_KEY: 'synthetic-work-key', ANTHROPIC_API_KEY: 'launcher-wide-key', HB_HOME: stand.home, ARCHON_HOME: process.env.ARCHON_HOME });
  const prep = prepareRun(p, 'demo', '', { noWorktree: true, profile: 'work' });
  assert.equal(prep.profile.id, 'work');
  assert.equal(prep.env.ANTHROPIC_API_KEY, 'synthetic-work-key', 'the selected account key reaches the run');
  assert.notEqual(prep.env.ANTHROPIC_API_KEY, 'launcher-wide-key');
  assert.deepEqual(prep.profile.accounts.find((a) => a.provider === 'claude'), { provider: 'claude', mode: 'api-key', reference: 'WORK_CLAUDE_KEY', accountId: prep.profile.accounts.find((a) => a.provider === 'claude').accountId });
  assert.match(prep.profile.accounts[0].accountId, /^[a-f0-9]{64}$/);
  // The selection and its evidence carry references and a digest only.
  assert.doesNotMatch(JSON.stringify(prep.profile), /synthetic-work-key|launcher-wide-key/);
  assert.match(prep.warnings.join('\n'), /^profile: work \(variant [a-f0-9]{12}; accounts claude WORK_CLAUDE_KEY\)$/m);
  // The compiled variant, not the installed default, is the workflow source, and its bytes are the recorded variant.
  const source = prep.where[prep.where.indexOf('--workflow-source') + 1];
  assert.equal(fs.readFileSync(path.join(source, '.archon/workflows/hornbook/demo/demo.yaml'), 'utf8'), variant(WORK_MODEL));
  assert.equal(prep.profile.variant, hashFile(variantFile(path.join(p, '.harness/releases/test'), 'work', 'demo')));
  removeFolder(source);

  // The installed workflow still uses Claude. Only this profile's compiled variant needs Codex.
  const selected = path.join(root, 'codex-x');
  const ambient = path.join(root, 'ambient');
  fs.mkdirSync(ambient);
  writeJson(path.join(selected, 'auth.json'), { tokens: { account_id: 'fixture' } });
  sub.accounts = { codex: { codexHome: '~/codex-x' } };
  sub.providers = ['codex'];
  sub.models.demo.plan = { provider: 'codex', model: 'gpt-5-codex', effort: 'high' };
  const file = variantFile(rel, sub.id, 'demo');
  writeFile(file, variant(sub.models.demo.plan));
  sub.variants.demo = hashFile(file);
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  writeJson(path.join(rel, 'release.json'), { ...readJson(path.join(rel, 'release.json')), providerProfiles: roster });
  sealRelease(rel);
  withEnv({ HOME: root, USERPROFILE: root, CODEX_HOME: ambient, CODEX_SQLITE_HOME: undefined });
  const options = { noWorktree: true, profile: sub.id };
  const launch = prepareRun(p, 'demo', '', options);
  removeFolder(launch.where[launch.where.indexOf('--workflow-source') + 1]);
  assert.equal(launch.env.CODEX_HOME, selected);
  const calls = stand.calls();
  const logins = [], directories = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(cmd, args, opts) {
    if (!['claude', 'codex'].includes(cmd)) return original.call(this, cmd, args, opts);
    assert.equal(opts.windowsHide, true);
    logins.push([cmd, args, opts.env.CODEX_HOME]);
    return cmd === 'codex' && opts.env.CODEX_HOME === selected
      ? { status: 0, stdout: '', stderr: 'Logged in using ChatGPT' }
      : { status: 1, stdout: '', stderr: 'Not logged in' };
  };
  t.after(() => { cp.spawnSync = original; syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  const access = fs.accessSync;
  t.mock.method(fs, 'accessSync', (dir, mode) => {
    if (mode & fs.constants.W_OK) directories.push(dir);
    return access(dir, mode);
  });
  const report = preflightReport(p, 'demo', { ...options, auth: agentAuth });
  assert.deepEqual(stand.calls(), calls);
  assert.equal(process.env.CODEX_HOME, ambient);
  assert.deepEqual(logins.filter(([cmd]) => cmd === 'codex'), [['codex', ['login', 'status'], launch.env.CODEX_HOME]]);
  assert.equal(logins.length, 1);
  assert.deepEqual(directories, [launch.env.CODEX_HOME]);
  assert.equal(report.ok, true, report.lines.join('\n'));
  assert.ok(report.lines.includes(`Codex state directory: ${process.platform === 'win32' ? 'unknown' : 'writable'}`));
});

// DH-2626: a second workflow of the release whose one step runs a saved command. No profile records a model for it.
function addSavedCommand({ p, rel, roster }) {
  const text = 'name: saved\nnodes:\n  - id: review\n    provider: claude\n    model: opus\n    command: my-review\n';
  for (const def of roster.profiles) {
    writeFile(variantFile(rel, def.id, 'saved'), text);
    def.variants.saved = hashFile(variantFile(rel, def.id, 'saved'));
  }
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  const release = { ...readJson(path.join(rel, 'release.json')), providerProfiles: roster };
  writeJson(path.join(rel, 'release.json'), release);
  sealRelease(rel);
  writeFile(path.join(p, '.archon/workflows/hornbook/saved/saved.yaml'), text);
  return release;
}

test('DH-2626: a release built with a saved command that names its own model is still accepted', () => {
  const made = project();
  const release = addSavedCommand(made);
  assert.deepEqual(providerProfileFacts(release, made.rel, { parseNodes }), made.roster);
});

test('DH-2626: a workflow whose only model step runs a saved command launches on a profile, with the spend mode of its account', () => {
  const made = project();
  addSavedCommand(made);
  const stand = standIn(made.root);
  withEnv({ WORK_CLAUDE_KEY: 'synthetic-work-key', HB_HOME: stand.home, ARCHON_HOME: process.env.ARCHON_HOME });
  for (const [profile, billing] of [['sub', 'estimate'], ['work', 'charged']]) {
    const prep = prepareRun(made.p, 'saved', '', { noWorktree: true, profile });
    removeFolder(prep.where[prep.where.indexOf('--workflow-source') + 1]);
    assert.equal(prep.profile.id, profile);
    assert.equal(prep.billing, billing);
  }
});

test('profile preflight: a roster-only release refuses an explicit profile in both CLI forms with the same diagnostic', () => {
  const { p, root } = project({ capable: false });
  const stand = standIn(root);
  withEnv({ WORK_CLAUDE_KEY: 'synthetic-work-key', HB_HOME: stand.home, ARCHON_HOME: process.env.ARCHON_HOME });
  const report = preflightReport(p, 'demo', { noWorktree: true, env: env(), auth, profile: 'sub' });
  assert.equal(report.ok, false);
  const preflightUnmet = report.lines.find((l) => l.startsWith('unmet:'));
  assert.match(preflightUnmet, /carries a provider profile roster but its launch host cannot select a profile at runtime \(roster-only\), so --profile "sub" is refused/);
  // The launch form refuses before any Archon read, as the pre-spawn check.
  fs.rmSync(stand.log, { force: true });
  assert.throws(() => prepareRun(p, 'demo', '', { noWorktree: true, profile: 'sub' }), /roster-only/);
  assert.deepEqual(stand.calls(), [], 'no Archon process was asked anything');
  // An omitted flag keeps the release's existing launch behaviour.
  const omitted = preflightReport(p, 'demo', { noWorktree: true, env: env(), auth });
  assert.equal(omitted.lines.some((l) => l.startsWith('profile:')), false);
  assert.equal(omitted.ok, true, omitted.lines.join('\n'));
  // A supported host reports the same profile for preflight and the launch preparation.
  const supported = project();
  const supportedStand = standIn(supported.root);
  withEnv({ WORK_CLAUDE_KEY: 'synthetic-work-key', HB_HOME: supportedStand.home, ARCHON_HOME: process.env.ARCHON_HOME });
  const good = preflightReport(supported.p, 'demo', { noWorktree: true, env: env(), auth, profile: 'work' });
  assert.equal(good.ok, true, good.lines.join('\n'));
  assert.ok(good.lines.some((l) => l.startsWith('profile: work (')));
  const launched = prepareRun(supported.p, 'demo', '', { noWorktree: true, profile: 'work' });
  assert.equal(launched.profile.id, 'work');
  assert.equal(launched.profile.variant, hashFile(variantFile(path.join(supported.p, '.harness/releases/test'), 'work', 'demo')));
  removeFolder(launched.where[launched.where.indexOf('--workflow-source') + 1]);
});

// A fake Archon that prints one run detail, as test/models-run.test.mjs does for verifyRun.
function verifySetup(root, p, detail, runLines) {
  process.env.HB_HOME = path.join(root, 'home');
  process.env.ARCHON_HOME = path.join(root, 'archon-home');
  const tool = toolPath('archon', ARCHON);
  placeStandIn(tool);
  const detailFile = path.join(root, 'detail.json');
  writeJson(detailFile, detail);
  const shim = path.join(root, 'verify-shim.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detailFile)}, 'utf8')); process.exit(0);`);
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  writeFile(path.join(p, '.harness/runs.jsonl'), runLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt, { recursive: true });
  const art = path.join(root, 'artifacts/runs', RUN);
  fs.mkdirSync(art, { recursive: true });
  return { wt, art };
}

test('profile proof: a profiled run settles only with both proof sources, and the legacy contract still passes without them', () => {
  const { root, p } = project();
  const art = verifySetup(root, p, {
    events: [], status: 'completed', working_path: path.join(root, 'wt'), transcript_path: path.join(root, 'logs', `${RUN}.jsonl`),
    checkout_baseline: { commit: START },
    nodes: [
      { nodeId: 'provenance', state: 'completed' },
      { nodeId: 'plan', state: 'completed', execution: { binding: { provider: 'claude', model: { requested: 'opus' } } } },
      { nodeId: 'final-gate', state: 'completed' },
    ],
  }, []);
  const profileEntry = { id: 'sub', variant: hashFile(variantFile(path.join(p, '.harness/releases/test'), 'sub', 'demo')) };
  const provenance = { run: RUN, workflow: 'demo', baseline: START, profile: profileEntry };
  writeJson(path.join(art.art, 'provenance.json'), provenance);
  const hostLine = { run: RUN, workflow: 'demo', profile: profileEntry };
  const verifyWith = (host) => {
    writeFile(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify(host)}\n`);
    return verifyRun(p, RUN, 'demo', { surfaces: false });
  };
  // Intact proof against the starting variant passes, with model bindings that match the conventional render too.
  const intact = verifyWith(hostLine);
  assert.equal(intact.verdict, 'passed', intact.problems.join('\n'));
  assert.deepEqual(intact.profile, profileEntry);
  // Remove both the host profile entry and the provenance profile fields, keeping identical model bindings: blocked.
  writeJson(path.join(art.art, 'provenance.json'), { run: RUN, workflow: 'demo', baseline: START });
  const removed = verifyWith({ run: RUN, workflow: 'demo' });
  assert.equal(removed.verdict, 'blocked');
  assert.match(removed.problems.join('\n'), /neither its provenance nor its host launch evidence records one; the provider profile proof is missing/);
  // A roster-only release has no runtime selection, so the original contract still accepts the same run.
  const legacy = project({ capable: false });
  const legacyArt = verifySetup(legacy.root, legacy.p, {
    events: [], status: 'completed', working_path: path.join(legacy.root, 'wt'), transcript_path: path.join(legacy.root, 'logs', `${RUN}.jsonl`),
    checkout_baseline: { commit: START },
    nodes: [
      { nodeId: 'provenance', state: 'completed' },
      { nodeId: 'plan', state: 'completed', execution: { binding: { provider: 'claude', model: { requested: 'opus' } } } },
      { nodeId: 'final-gate', state: 'completed' },
    ],
  }, [{ run: RUN, workflow: 'demo' }]);
  writeJson(path.join(legacyArt.art, 'provenance.json'), { run: RUN, workflow: 'demo', baseline: START });
  const legacyRun = verifyRun(legacy.p, RUN, 'demo', { surfaces: false });
  assert.equal(legacyRun.verdict, 'passed', legacyRun.problems.join('\n'));
});

test('profile recovery: a continuation holds before authentication when its reference names another account', () => {
  const { rel, subFolder } = project();
  const release = readJson(path.join(rel, 'release.json'));
  const steps = [{ node: 'plan' }];
  // The admitted api-key selection, as a launch records it: references and account ids only, never a value.
  const admitted = profileRecord(resolveRunProfile(release, rel, { workflow: 'demo', requested: 'work', steps, env: env() }), 'sha256-source');
  assert.doesNotMatch(JSON.stringify(admitted), /synthetic-work-key/);
  // With no profile recorded, a run keeps the old behaviour.
  assert.equal(continuationProfile(release, rel, null, env()), null);
  // The same reference resolving the same account authenticates as that account.
  const same = continuationProfile(release, rel, admitted, env());
  assert.equal(same.env.ANTHROPIC_API_KEY, 'synthetic-work-key');
  // The same reference resolving a different account holds the run before authentication, naming no value.
  assert.throws(() => continuationProfile(release, rel, admitted, env({ WORK_CLAUDE_KEY: 'another-key' })),
    (e) => /run is held: the claude reference WORK_CLAUDE_KEY now resolves to a different account/.test(e.message) && !/another-key|synthetic-work-key/.test(e.message));
  // A reference that cannot be established holds too.
  assert.throws(() => continuationProfile(release, rel, admitted, { ...env(), WORK_CLAUDE_KEY: '' }),
    /run is held: .*the variable WORK_CLAUDE_KEY it reads for ANTHROPIC_API_KEY is not set/);
  // A folder whose login changed behind the same path also holds: the folder name alone is not the account.
  const folder = profileRecord(resolveRunProfile(release, rel, { workflow: 'demo', requested: 'sub', steps, env: env() }), 'src');
  assert.equal(folder.accounts[0].reference, subFolder);
  // The same account keeps its id when the CLI restarts or refreshes its token: only the account itself is compared.
  writeFile(path.join(subFolder, '.claude.json'), JSON.stringify({ numStartups: 9, projects: { x: 1 }, oauthAccount: { accountUuid: 'uuid-sub-account' } }));
  writeFile(path.join(subFolder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'synthetic-token-2' } }));
  assert.ok(continuationProfile(release, rel, folder, env()));
  // A Codex home keeps its id across a token refresh too, and a missing account id cannot establish an account.
  const home = path.join(path.dirname(subFolder), 'codex-home');
  const codex = (token, accountId) => writeFile(path.join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: token, ...(accountId && { account_id: accountId }) } }));
  const codexId = () => resolveAccounts('x', { accounts: { codex: { codexHome: home } } })[0].accountId;
  codex('a', 'acct-1');
  const first = codexId();
  codex('b', 'acct-1');
  assert.equal(codexId(), first);
  codex('b', 'acct-2');
  assert.notEqual(codexId(), first);
  codex('b', null);
  assert.throws(codexId, /cannot be established/);
  writeFile(path.join(subFolder, '.claude.json'), JSON.stringify({ numStartups: 10, oauthAccount: { accountUuid: 'uuid-someone-else' } }));
  assert.throws(() => continuationProfile(release, rel, folder, env()),
    /run is held: the claude reference .* now resolves to a different account/);
});

// --answer runs every node after the decision wait in its own Archon process, so a profiled run answered there gets
// the selected account's environment, or holds with nothing recorded when that account changed (DH-1170).
test('profile recovery: --answer continues a profiled run as its selected account or holds before starting Archon', async () => {
  const { root, p, rel } = project();
  const stand = standIn(root);
  withEnv({ WORK_CLAUDE_KEY: 'synthetic-work-key', HB_HOME: stand.home, ARCHON_HOME: process.env.ARCHON_HOME });
  const release = readJson(path.join(rel, 'release.json'));
  fs.rmSync(path.join(rel, 'release.json'));
  writeJson(path.join(rel, 'release.json'), { ...release, improvement: null, content: treeHash(rel) });
  const uuid = '01234567-89ab-4def-8123-456789abcdef';
  const art = path.join(root, 'artifacts/runs', uuid);
  fs.mkdirSync(art, { recursive: true });
  writeJson(path.join(art, 'provenance.json'), { run: uuid, workflow: 'hornbook-task', release: 'test', criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345' } });
  writeJson(path.join(art, 'implement-stop.json'), { coordinatorItems: ['coordinator: pick'] });
  const admitted = profileRecord(resolveRunProfile(readJson(path.join(rel, 'release.json')), rel, { workflow: 'demo', requested: 'work', steps: [{ node: 'plan' }], env: env() }), 'sha256-source');
  writeFile(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run: uuid, workflow: 'hornbook-task', profile: admitted })}\n`);
  // The launcher-wide key is another account than the selected profile's.
  const launcher = { ANTHROPIC_API_KEY: 'launcher-wide-key', WORK_CLAUDE_KEY: 'synthetic-work-key' };
  withEnv(launcher);
  const account = answerAccount(p, uuid, readJson(path.join(rel, 'release.json')), {});
  assert.equal(account.env.ANTHROPIC_API_KEY, 'synthetic-work-key');
  // The same reference resolving another account holds the answer before Archon starts and before anything is written.
  withEnv({ WORK_CLAUDE_KEY: 'another-key' });
  const started = [];
  const detail = { id: uuid, workflow_name: 'hornbook-task', status: 'paused', transcript_path: path.join(root, 'logs', `${uuid}.jsonl`), metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1' } } };
  await assert.rejects(answerRun(p, uuid, 'claude:coord', { read: () => detail, exec: (...a) => { started.push(a); }, bin: 'fake-archon', sleep: async () => {} }),
    (e) => /run is held: the claude reference WORK_CLAUDE_KEY now resolves to a different account/.test(e.message) && /nothing recorded/.test(e.message) && !/another-key|synthetic-work-key/.test(e.message));
  assert.deepEqual(started, []);
  assert.equal(fs.existsSync(path.join(art, 'run-input.json')), false);
});

test('portable folders launch and continue on the same full paths and identities', () => {
  const { root, rel, subFolder, sub, roster } = project();
  const codexHome = path.join(root, 'codex-x');
  writeJson(path.join(codexHome, 'auth.json'), { tokens: { account_id: 'fixture' } });
  sub.accounts = { claude: { claudeConfigDir: '~/claude-sub' }, codex: { codexHome: '~/codex-x' } };
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  const release = { ...readJson(path.join(rel, 'release.json')), providerProfiles: roster };
  const env = { HOME: root };
  const selection = resolveRunProfile(release, rel, { workflow: 'demo', steps: ['plan'], env });
  const record = profileRecord(selection);
  assert.deepEqual(record.accounts, resolveAccounts('sub', { accounts: {
    claude: { claudeConfigDir: subFolder }, codex: { codexHome },
  } }, env));
  const resumed = continuationProfile(release, rel, record, env);
  for (const launch of [{ selection, ...profileEnv(selection, env) }, resumed]) {
    assert.equal(launch.selection.configDir, subFolder);
    assert.equal(launch.env.CLAUDE_CONFIG_DIR, subFolder);
    assert.equal(launch.env.CODEX_HOME, codexHome);
  }
  const HOME = path.join(root, 'other');
  const resume = () => continuationProfile(release, rel, record, { HOME });
  assert.throws(resume, e => e.message.includes(path.join(HOME, 'claude-sub') + ' does not exist'));
  for (const folder of [subFolder, codexHome]) fs.cpSync(folder, path.join(HOME, path.basename(folder)), { recursive: true });
  assert.throws(resume, /run is held: .*different folder/);
  writeJson(path.join(codexHome, 'auth.json'), { tokens: { account_id: 'changed' } });
  assert.throws(() => continuationProfile(release, rel, record, env), /run is held: .*codex .*different account/);
});
