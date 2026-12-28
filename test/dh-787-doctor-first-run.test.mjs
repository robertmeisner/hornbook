// DH-819 (part of DH-787): doctor and brief say nothing about tools a project does not use, report the origin it really
// has, and name the fix when Archon cannot list the project's runs. Offline: scratch projects, local bare repositories
// and an Archon client that is a plain object.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { importCommits, setup } from './backlog-helpers.mjs';
import { brief, briefText, recentRuns } from '../src/brief.mjs';
import { doctor, printDoctor, pushState } from '../src/doctor.mjs';
import { hostRelease } from '../src/host.mjs';
import { writeJson } from '../src/util.mjs';

const DIR = path.join(TEST_TMP, 'dh787-doctor');
fs.mkdirSync(DIR, { recursive: true });
let n = 0;
const fresh = (name) => path.join(DIR, `${name}-${++n}`);
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const GIT_ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];

// --- doctor: only the tools in use ----------------------------------------------------------------------------------

const pick = (provider, model) => ({ provider, model, effort: 'high' });
const release = (picks, over = {}) => ({
  id: 'fixture-1.0.0', components: {}, plugins: [], skills: {}, tools: {}, agents: ['claude', 'codex'],
  archon: { provider: 'claude', providers: ['claude'], models: { 'hornbook-task': { implement: picks } } },
  ...over,
});
const project = (rel) => {
  const dir = fresh('project');
  writeJson(path.join(dir, '.harness/active.json'), { release: rel.id });
  writeJson(path.join(dir, `.harness/releases/${rel.id}/release.json`), rel);
  return dir;
};
// A probe where Codex is installed but untrusted and has no hook, so a Codex step would show if one applied.
const probe = () => ({
  onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }),
  plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }], codexTrusted: () => false,
  claudeHook: () => ({ exe: 'rtk', bare: true, version: '1.1.0' }), local: () => ({ entries: [], skipped: [] }),
  toolInstalled: () => true, jevLauncher: () => '/launcher/jev.mjs',
});
const rtk = { components: { rtk: { kind: 'tool', enabled: true, version: '1.1.0' } }, tools: { rtk: { version: '1.1.0', bin: { [`${process.platform}-${process.arch}`]: 'rtk' } } } };
const report = (rel) => doctor(project(rel), {
  probe: probe(), env: { ...process.env, DEEPSEEK_API_KEY: 'x' }, external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] },
});
const text = (r) => {
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try { printDoctor(r); } finally { console.log = log; }
  return out.join('\n');
};

test('a claude-only project gets no DeepSeek probe line and no Codex step or Codex row', () => {
  const r = report(release(pick('claude', 'opus'), { ...rtk, components: { ...rtk.components, policy: { kind: 'policy', enabled: true, version: '1' } } }));
  assert.deepEqual(r.nextSteps.map((s) => s.id), []);
  const out = text(r);
  // The models line (DH-816) lists the deepseek-only set by name; that is a set, not a probe line, warning or step.
  assert.doesNotMatch(out, /^probe deepseek/im);
  assert.doesNotMatch(out, /^(warn|next:)[^\n]*deepseek/im);
  assert.doesNotMatch(out, /probe due/);
  assert.match(out, /probe archon never/);
  assert.match(r.components.find((c) => c.id === 'policy').active, /^claude: session hook$/);
});

test('a project that uses DeepSeek keeps its probe line, and one that uses Codex keeps its Codex steps', () => {
  const deepseek = text(report(release(pick('claude', 'deepseek-flash'))));
  assert.match(deepseek, /probe deepseek never/);
  assert.match(deepseek, /probe due: no successful DeepSeek observation/);
  const mixed = report(release(pick('codex', 'gpt-6.1-terra'), { ...rtk, archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: pick('codex', 'gpt-6.1-terra') } } } }));
  assert.deepEqual(mixed.nextSteps.map((s) => s.id), ['codex-rtk-hook', 'codex-trust']);
});

// --- doctor: the remote line ------------------------------------------------------------------------------------------

// A bare origin holding `branches`, each with a ledger naming release r1; a local repository that may add it as origin.
function originWith(branches) {
  const bare = fresh('origin.git');
  git(DIR, 'init', '-q', '--bare', bare);
  const seed = fresh('seed');
  git(DIR, 'init', '-q', '-b', branches[0], seed);
  writeJson(path.join(seed, '.harness/ledger.json'), { release: 'r1' });
  git(seed, 'add', '.');
  git(seed, ...GIT_ID, 'commit', '-q', '-m', 'ledger');
  for (const b of branches) git(seed, 'push', '-q', bare, `HEAD:refs/heads/${b}`);
  return bare;
}
function checkout(bare) {
  const dir = fresh('local');
  git(DIR, 'init', '-q', '-b', 'local', dir);
  if (bare) git(dir, 'remote', 'add', 'origin', bare);
  return dir;
}

test('pushState: a sole branch without a backlog ledger is only a local fallback', () => {
  const dir = checkout(originWith(['hb/task/DH-2']));
  git(dir, 'fetch', '-q', 'origin');
  assert.match(pushState(dir, 'r1'), /integration branch is unavailable.*local fallback origin\/hb\/task\/DH-2 has r1/);
  assert.match(pushState(dir, 'r2'), /integration branch is unavailable.*local fallback origin\/hb\/task\/DH-2 has r1/);
});

test('pushState: the fetched ledger wins over an unset or misleading default and upstream', () => {
  const dir = checkout(originWith(['dev', 'feature']));
  git(dir, 'fetch', '-q', 'origin');
  assert.match(pushState(dir, 'r1'), /integration branch is unavailable;.*inspect the ledger/);
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/missing');
  assert.match(pushState(dir, 'r1'), /integration branch is unavailable/);
  git(dir, 'checkout', '--orphan', 'hb/backlog');
  writeJson(path.join(dir, 'hb.json'), { integration: 'feature' });
  git(dir, 'add', 'hb.json');
  git(dir, ...GIT_ID, 'commit', '-q', '-m', 'backlog');
  git(dir, 'update-ref', 'refs/remotes/origin/hb/backlog', 'refs/heads/hb/backlog');
  git(dir, 'checkout', '-q', '--orphan', 'local');
  git(dir, 'update-ref', '-d', 'refs/heads/hb/backlog');
  assert.match(pushState(dir, 'r1'), /origin\/feature has r1.*activation unknown/);
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/missing');
  assert.match(pushState(dir, 'r1'), /origin\/feature has r1.*activation unknown/);
  git(dir, 'checkout', '-q', '-b', 'hb/backlog', 'origin/hb/backlog');
  writeJson(path.join(dir, 'hb.json'), { integration: 'other' });
  git(dir, 'add', 'hb.json');
  git(dir, ...GIT_ID, 'commit', '-q', '-m', 'change integration');
  git(dir, 'checkout', '-q', '--orphan', 'local');
  assert.match(pushState(dir, 'r1'), /origin\/feature has r1.*activation unknown/);
  git(dir, 'update-ref', 'refs/remotes/origin/hb/backlog', 'refs/heads/hb/backlog');
  assert.match(pushState(dir, 'r1'), /git fetch origin 'refs\/heads\/other:refs\/remotes\/origin\/other'/);
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/dev');
  assert.match(pushState(dir, 'r1'), /origin\/other.*git fetch origin/);
  git(dir, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
  git(dir, 'checkout', '-q', '-b', 'tracking', 'origin/dev');
  assert.match(pushState(dir, 'r1'), /origin\/other.*git fetch origin/);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  const ledger = 'refs/remotes/origin/hb/backlog';
  importCommits(dir, ledger, [{ files: { 'hb.json': '{"integration":"hb/integration"}' } }]);
  importCommits(dir, 'refs/remotes/origin/hb/integration', [{ files: { '.harness/ledger.json': '{"release":"r0"}', '.harness/active.json': '{"release":"r0"}' } }]);
  assert.match(pushState(dir, 'r1'), /origin\/hb\/integration has r0/);
  importCommits(dir, ledger, [{ files: { 'hb.json': '{' } }]);
  assert.match(pushState(dir, 'r1'), /integration branch is unavailable.*local fallback origin\/main has r1/);
});

test('pushState quotes an integration branch with an apostrophe for both Bash and PowerShell', () => {
  const branch = "feat'oops";
  const dir = checkout(originWith(['dev', 'feature', branch]));
  git(dir, 'fetch', '-q', 'origin');
  git(dir, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
  git(dir, 'checkout', '--orphan', 'hb/backlog');
  writeJson(path.join(dir, 'hb.json'), { integration: branch });
  git(dir, 'add', 'hb.json');
  git(dir, ...GIT_ID, 'commit', '-q', '-m', 'backlog');
  git(dir, 'update-ref', 'refs/remotes/origin/hb/backlog', 'refs/heads/hb/backlog');
  const result = pushState(dir, 'r1');
  const commands = result.match(/Bash: (.+); PowerShell: (.+)$/);
  assert.ok(commands, result);
  assert.doesNotMatch(result, /remote set-head/);
  assert.ok(commands[2].includes("'refs/heads/feat''oops:refs/remotes/origin/feat''oops'"), commands[2]);
  if (process.platform !== 'win32') {
    const bash = spawnSync('sh', ['-c', commands[1]], { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(bash.status, 0, bash.stderr);
    assert.equal(git(dir, 'rev-parse', `origin/${branch}`), git(dir, 'rev-parse', 'origin/dev'));
  }
});

test('pushState: origin is configured but nothing is fetched', () => {
  const dir = checkout(originWith(['main']));
  assert.match(pushState(dir, 'r1'), /^integration unknown: origin is configured but none of its branches is fetched; run git fetch origin$/);
});

test('pushState: no origin at all is the only case that says no git remote', () => {
  assert.match(pushState(checkout(null), 'r1'), /^no git remote: /);
});

// --- a start before the changed release is committed ------------------------------------------------------------------

test('a start before the changed release is committed says to commit it', () => {
  const dir = checkout(null);
  for (const name of ['active', 'ledger']) writeJson(path.join(dir, `.harness/${name}.json`), { release: 'fixture-1.0.0' });
  git(dir, 'add', '-f', '.harness');
  git(dir, ...GIT_ID, 'commit', '-qm', 'activate fixture-1.0.0');
  // What hb apply, hb upgrade and hb rollback leave: another active release that nobody has committed.
  writeJson(path.join(dir, '.harness/active.json'), { release: 'fixture-1.0.1' });
  assert.throws(() => hostRelease(dir), (e) => {
    assert.match(e.message, /^active release differs from the project baseline; .*not committed here.*git status.*commit and push/);
    assert.doesNotMatch(e.message, /restore|origin/);
    assert.equal(e.launchDeferred, true);
    return true;
  });
});

// --- brief: the unregistered project --------------------------------------------------------------------------------

test('hb brief names the command that registers the project when Archon falls back to another scope', () => {
  const { project: dir } = setup(0);
  const unknown = { runs: () => ({ runs: [], scopeFallback: true }), get: () => ({}) };
  const broken = { runs: () => { throw new Error('archon exploded'); }, get: () => ({}) };
  const result = brief(dir, { fetch: false, archon: unknown });
  assert.equal(result.runs.active.unavailable, "Archon's run list fell back to another scope");
  assert.match(result.runs.active.fix, /uses no AI model: hb run hornbook-selftest --as <you>$/);
  assert.match(briefText(result), /runs in progress\nunavailable: Archon's run list fell back to another scope\n {2}fix: Archon does not list this project yet; any first run registers it, and the self-test uses no AI model: hb run hornbook-selftest --as <you>\n/);
  const other = brief(dir, { fetch: false, archon: broken });
  assert.equal('fix' in other.runs.active, false);
  // hb runs recent stops with the same step, and without one when the list fails for another reason.
  assert.throws(() => recentRuns(dir, { archon: unknown }), /^Error: Archon's run list fell back to another scope; Archon does not list this project yet; any first run registers it, and the self-test uses no AI model: hb run hornbook-selftest --as <you>$/);
  assert.throws(() => recentRuns(dir, { archon: broken }), /^Error: archon exploded$/);
});
