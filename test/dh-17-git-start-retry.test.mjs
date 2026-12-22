// DH-17: a git process the computer refused to start is tried again; a start that keeps failing stops with a clear
// message instead of reading as a git answer. The spawn and the sleep are injected: nothing here exhausts real
// resources or sleeps for real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { evidenceProblems } from '../components/backlog/lib/adjudicate.mjs';
import { documents, sources } from '../components/backlog/lib/documents.mjs';
import { absentAt, acceptanceSources, codePassages, resolveCommit } from '../components/backlog/lib/jev.mjs';
import { dirtyFiles, fetchLedger, git, gitEnv, setGitEnv, setGitSpawn, spawnGit } from '../components/backlog/lib/ledger.mjs';
import { originRoute, resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';

const repo = fs.mkdtempSync(path.join(TEST_TMP, 'dh17-'));
assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, windowsHide: true }).status, 0);
const startError = (code, syscall = 'spawnSync git') => ({ error: Object.assign(new Error(`${syscall} ${code}`), { code, syscall }), status: null, signal: null, stdout: null, stderr: null });

// A spawn that answers the queued results first and then starts git for real; it counts attempts and records sleeps.
function seam(...queued) {
  const seen = { attempts: 0, sleeps: [] };
  setGitSpawn({
    spawn: (cmd, args, options) => { seen.attempts += 1; return queued.length ? queued.shift() : spawnSync(cmd, args, { ...options, windowsHide: true }); },
    sleep: (ms) => seen.sleeps.push(ms),
  });
  return seen;
}
// A spawn that refuses the first start of each distinct git command line, so every call is refused once and retried.
function seamFirstEach() {
  const first = new Set();
  const seen = { attempts: 0, refused: [] };
  setGitSpawn({
    spawn: (cmd, args, options) => {
      seen.attempts += 1;
      const key = args.join(' ');
      if (!first.has(key)) { first.add(key); seen.refused.push(key); return startError('EAGAIN'); }
      return spawnSync(cmd, args, { ...options, windowsHide: true });
    },
    sleep: () => {},
  });
  return seen;
}
// A spawn that answers every start with the same result, so a caller making several calls fails each one.
const seamEvery = (result) => setGitSpawn({ spawn: () => result, sleep: () => {} });
afterEach(() => { setGitSpawn(); setGitEnv(); });

// A repository with one commit: a file codePassages reads and the nine sources documents copies.
function documentRepo() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'dh17-docs-'));
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir, windowsHide: true }).status, 0);
  git(dir, ['config', 'user.email', 't@t']);
  git(dir, ['config', 'user.name', 't']);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/a.mjs'), 'export const a = 1;\n');
  for (const [source] of sources) {
    fs.mkdirSync(path.dirname(path.join(dir, source)), { recursive: true });
    fs.writeFileSync(path.join(dir, source), `${source}: copied text\n`);
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'files']);
  return { dir, head: git(dir, ['rev-parse', 'HEAD']).out };
}
const documentCalls = (head) => [
  `rev-parse --verify ${head}^{commit}`,
  `ls-tree -z ${head} docs/guide/`,
  ...sources.flatMap(([source]) => [`show ${head}:${source}`, `log -1 --format=%H ${head} -- ${source}`]),
];

test('a refused start is tried again and the call returns its normal result', () => {
  for (const code of ['EAGAIN', 'ENOMEM']) {
    const seen = seam(startError(code));
    assert.equal(git(repo, ['rev-parse', '--is-inside-work-tree']).out, 'true');
    assert.deepEqual(seen, { attempts: 2, sleeps: [25] });
  }
  const seen = seam(startError('EAGAIN'));
  assert.deepEqual(dirtyFiles(repo), []);
  assert.equal(seen.attempts, 2);
});

test('a start that stays refused makes five attempts and then says git could not run, also for a caller that allows failures', () => {
  for (const allowFail of [false, true]) {
    const seen = seam(...Array.from({ length: 5 }, () => startError('EAGAIN')));
    assert.throws(() => git(repo, ['merge-base', '--is-ancestor', 'a', 'b'], { allowFail }), /^Error: git merge-base --is-ancestor a b: Git could not run \(EAGAIN: /);
    assert.deepEqual(seen, { attempts: 5, sleeps: [25, 50, 100, 200] });
  }
});

test('another start error is not retried: it throws with its code, or goes back to a caller that allows failures', () => {
  let seen = seam(startError('ENOENT'));
  assert.throws(() => git(repo, ['status']), /Git could not run \(ENOENT: /);
  assert.deepEqual(seen, { attempts: 1, sleeps: [] });
  seen = seam(startError('ENOENT'));
  assert.equal(git(repo, ['status'], { allowFail: true }).ok, false);
  assert.deepEqual(seen, { attempts: 1, sleeps: [] });
  // An error that is not a failed start (the output buffer ran over) is named as not completed.
  seam({ ...startError('ENOBUFS'), status: 0 });
  assert.throws(() => spawnGit(['log'], { cwd: repo }), /Git did not complete \(ENOBUFS: /);
  seam(startError('ENOENT'));
  assert.throws(() => dirtyFiles(repo), /git status .*Git could not run \(ENOENT: /);
});

test('a process that started is never run again, and an exit with nothing printed names how it ended', () => {
  let seen = seam({ status: 3, signal: null, stdout: '', stderr: '' });
  assert.throws(() => git(repo, ['status']), /^Error: git status: Git printed nothing; exit status 3$/);
  assert.deepEqual(seen, { attempts: 1, sleeps: [] });
  seen = seam({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' });
  assert.throws(() => dirtyFiles(repo), /Git printed nothing; it was ended by signal SIGKILL$/);
  assert.equal(seen.attempts, 1);
  seen = seam({ status: 1, signal: null, stdout: '', stderr: '' });
  assert.deepEqual(git(repo, ['merge-base', '--is-ancestor', 'a', 'b'], { allowFail: true }), { ok: false, status: 1, out: '', err: '' });
  assert.equal(seen.attempts, 1);
});

test('Git children pin C after locale merging without changing caller objects or other inputs', () => {
  const ambient = Object.freeze({ LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de', HOME: 'fixture-home', HB_SAMPLE: 'ambient' });
  const perCall = Object.freeze({ LC_ALL: 'fr_FR.UTF-8', LANG: 'pl_PL.UTF-8', LANGUAGE: 'fr', GIT_INDEX_FILE: 'fixture-index', HB_SAMPLE: 'override' });
  const calls = [];
  setGitEnv(ambient);
  setGitSpawn({ spawn: (command, args, options) => {
    calls.push({ command, args, options });
    return { status: 0, signal: null, stdout: '', stderr: '' };
  } });
  git(repo, ['status'], { env: perCall, input: 'unchanged input' });
  const input = Buffer.from('binary input');
  const options = Object.freeze({ cwd: repo, input, env: ambient, maxBuffer: 1234 });
  spawnGit(['cat-file', '--batch'], options);
  dirtyFiles(repo);
  for (const { options: child } of calls) {
    for (const name of ['LC_ALL', 'LANG', 'LANGUAGE']) assert.equal(child.env[name], 'C', name);
    assert.equal(child.env.HOME, 'fixture-home');
  }
  assert.equal(calls[0].options.env.GIT_INDEX_FILE, 'fixture-index');
  assert.equal(calls[0].options.env.HB_SAMPLE, 'override');
  assert.equal(calls[0].options.input, 'unchanged input');
  assert.equal(calls[1].options.input, input);
  assert.equal(calls[1].options.maxBuffer, 1234);
  assert.equal(options.env, ambient);
  assert.equal(ambient.LC_ALL, 'de_DE.UTF-8');
  assert.equal(perCall.LC_ALL, 'fr_FR.UTF-8');
  assert.equal(gitEnv(), ambient);
});

test('only the first start of each call refused: the backlog library callers retry and answer as without a refusal', () => {
  const { dir, head } = documentRepo();
  const finding = { head, text: 'src/a.mjs:1 is wrong' };
  const proposal = { findings: [{ receipt: 'r', finding: 'f', evidence: [`${head}:src/a.mjs`] }] };
  const verify = { ref: 'verify', receipt: { range: { base: head, head }, checks: [] } };
  const now = '2025-01-01T00:00:00Z';
  const quiet = {
    passages: codePassages(dir, [finding]),
    problems: evidenceProblems(proposal, { artifacts: TEST_TMP, repo: dir }),
    docs: documents(dir, head, [], now),
  };
  assert.deepEqual(quiet.passages[0].map((p) => [p.ref, p.startLine, p.text]), [[`${head}:src/a.mjs`, 1, 'export const a = 1;\n']]);
  let seen = seamFirstEach();
  assert.deepEqual(codePassages(dir, [finding]), quiet.passages, 'the passage of the file the finding names at its head');
  assert.deepEqual(seen.refused.sort(), [`ls-tree -r --name-only ${head}`, `show ${head}:src/a.mjs`]);
  assert.equal(seen.attempts, 4, 'both the ls-tree and the show start were retried');
  seen = seamFirstEach();
  assert.deepEqual(evidenceProblems(proposal, { artifacts: TEST_TMP, repo: dir }), quiet.problems);
  assert.deepEqual(seen.refused, [`cat-file blob ${head}:src/a.mjs`]);
  assert.equal(seen.attempts, 2);
  seen = seamFirstEach();
  assert.deepEqual(documents(dir, head, [], now), quiet.docs);
  assert.deepEqual(seen.refused.sort(), documentCalls(head).sort());
  assert.equal(seen.attempts, 2 * documentCalls(head).length, 'every documents call was retried once');
  // acceptanceSources reads two git answers, the test titles and the paths
  seen = seamFirstEach();
  const sourcesSeen = acceptanceSources({ repo: dir, verify, reviews: [] });
  assert.deepEqual([sourcesSeen.tests, sourcesSeen.paths.length > 0], [[], true]);
  assert.equal(seen.attempts, 4);
  assert.equal(seen.refused.length, 2);
});

test('a start that stays refused for every caller is never read as a git answer', () => {
  const { dir, head } = documentRepo();
  const refuseFive = () => seam(...Array.from({ length: 5 }, () => startError('EAGAIN')));
  const fiveRefusals = { attempts: 5, sleeps: [25, 50, 100, 200] };
  let seen = refuseFive();
  assert.throws(() => codePassages(dir, [{ head, text: 'src/a.mjs:1 is wrong' }]), /Git could not run \(EAGAIN: /);
  assert.deepEqual(seen, fiveRefusals);
  seen = refuseFive();
  assert.throws(() => acceptanceSources({ repo: dir, verify: { ref: 'verify', receipt: { range: { base: head, head }, checks: [] } } }), /Git could not run \(EAGAIN: /);
  assert.deepEqual(seen, fiveRefusals);
  seen = refuseFive();
  assert.throws(() => evidenceProblems({ findings: [{ receipt: 'r', finding: 'f', evidence: [`${head}:src/a.mjs`] }] }, { artifacts: TEST_TMP, repo: dir }), /Git could not run \(EAGAIN: /);
  assert.deepEqual(seen, fiveRefusals);
  seen = refuseFive();
  assert.throws(() => documents(dir, head, [], '2025-01-01T00:00:00Z'), /Git could not run \(EAGAIN: /);
  assert.deepEqual(seen, fiveRefusals);
  seen = refuseFive();
  const resolved = resolveCommit(dir, head);
  assert.equal(resolved.ok, false);
  assert.match(resolved.cause, /Git could not run \(EAGAIN: /);
  assert.deepEqual(seen, fiveRefusals);
  seen = refuseFive();
  const absent = absentAt(dir, head, 'src/a.mjs');
  assert.equal(absent.ok, false);
  assert.match(absent.cause, /Git could not run \(EAGAIN: /);
  assert.deepEqual(seen, fiveRefusals);
});

test('a documents show whose start stays refused says Git could not run, not missing source', () => {
  const { dir, head } = documentRepo();
  let refused = 0;
  const seen = { attempts: 0 };
  setGitSpawn({
    spawn: (cmd, args, options) => {
      seen.attempts += 1;
      if (args[0] === 'show' && refused < 5) { refused += 1; return startError('EAGAIN'); }
      return spawnSync(cmd, args, { ...options, windowsHide: true });
    },
    sleep: () => {},
  });
  let error;
  try { documents(dir, head, [], '2025-01-01T00:00:00Z'); } catch (e) { error = e; }
  assert.equal(seen.attempts, 7, 'the rev-parse and the ls-tree started once each, then five refusals of one show');
  assert.match(error?.message ?? '', /Git could not run \(EAGAIN: /);
  assert.doesNotMatch(error.message, /missing source/);
});

test('a start error that is not a refusal keeps each caller outcome as it was', () => {
  const { dir, head } = documentRepo();
  const finding = { head, text: 'src/a.mjs:1 is wrong' };
  const proposal = { findings: [{ receipt: 'r', finding: 'f', evidence: [`${head}:src/a.mjs`] }] };
  seamEvery(startError('ENOENT'));
  assert.deepEqual(codePassages(dir, [finding]), [[]], 'a missing git reads as an empty tree');
  seamEvery(startError('ENOENT'));
  const unread = acceptanceSources({ repo: dir, verify: { ref: 'verify', receipt: { range: { base: head, head }, checks: [] } } });
  assert.deepEqual([unread.tests, unread.paths], [[], []], 'a missing git reads as no test titles and no paths');
  seamEvery(startError('ENOENT'));
  assert.deepEqual(evidenceProblems(proposal, { artifacts: TEST_TMP, repo: dir }), [`r#f: evidence ${head}:src/a.mjs does not resolve in the project`]);
  seamEvery(startError('ENOENT'));
  assert.deepEqual(resolveCommit(dir, head), { ok: false, cause: `reviewed head ${head} is not available` });
  seamEvery(startError('ENOENT'));
  assert.deepEqual(absentAt(dir, head, 'src/a.mjs'), { ok: false, cause: 'git ls-tree failed for src/a.mjs' });
  seamEvery(startError('ENOENT'));
  assert.throws(() => documents(dir, head, [], '2025-01-01T00:00:00Z'), /Git could not run \(ENOENT: /, 'documents lets a start error through, never unknown commit or missing source');
  // A start that happened but whose output buffer ran over is not a refusal either.
  seamEvery({ ...startError('ENOBUFS'), status: 0, stdout: '' });
  assert.throws(() => documents(dir, head, [], '2025-01-01T00:00:00Z'), /Git did not complete \(ENOBUFS: /);
});

// DH-2578: a failed backlog fetch on origin and on a private workflow remote. Only the fetches are answered by the
// injected spawn; every other git command runs for real against two empty local remotes.
function fetchRoutes() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'dh17-fetch-'));
  const dir = path.join(root, 'project');
  for (const args of [['init', '-q', dir], ['init', '-q', '--bare', path.join(root, 'public.git')], ['init', '-q', '--bare', path.join(root, 'secret.git')],
    ['-C', dir, 'remote', 'add', 'origin', path.join(root, 'public.git')], ['-C', dir, 'remote', 'add', 'hb-private', path.join(root, 'secret.git')]]) {
    assert.equal(spawnSync('git', args, { windowsHide: true }).status, 0);
  }
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ workflowRemote: 'hb-private' }));
  return { dir, origin: originRoute, secret: resolveWorkflowRoute(dir, workflowConfig(dir, git), git) };
}
const { dir: fetchDir, origin, secret } = fetchRoutes();
const HIDDEN = 'cannot fetch hb/backlog from hb-private: Git did not complete the request to hb-private; check its access and repository hooks';
// The message of a backlog fetch whose every `git fetch` ends as `result`, the fetches started and the waits between them.
function failedFetch(route, result) {
  const seen = { fetches: 0, waits: [] };
  setGitSpawn({
    spawn: (cmd, args, options) => {
      if (args[0] !== 'fetch') return spawnSync(cmd, args, { ...options, windowsHide: true });
      seen.fetches += 1;
      return result;
    },
    sleep: (ms) => seen.waits.push(ms),
  });
  try { fetchLedger(fetchDir, route); } catch (e) { return { message: e.message, ...seen }; }
  return assert.fail('the fetch did not fail');
}

for (const [how, result, ending] of [
  ['stopped by a signal', { status: null, signal: 'SIGKILL', stdout: '', stderr: '' }, 'Git printed nothing; it was ended by signal SIGKILL'],
  ['that ended with a status', { status: 128, signal: null, stdout: '', stderr: '' }, 'Git printed nothing; exit status 128'],
  ['that could not start', startError('ENOENT'), 'Git could not run (ENOENT: spawnSync git ENOENT)'],
]) {
  test(`a backlog fetch by a silent Git ${how} says so, on origin and on a private remote`, () => {
    assert.deepEqual(failedFetch(origin, result), { message: `cannot fetch hb/backlog from origin: ${ending}`, fetches: 1, waits: [] });
    // A private route fetches a second time after it asked the remote for its branches.
    assert.deepEqual(failedFetch(secret, result), { message: `${HIDDEN}; ${ending}`, fetches: 2, waits: [] });
  });
}

test('a backlog fetch whose start stays refused names the system error, on origin and on a private remote', () => {
  const ending = 'Git could not run (EAGAIN: spawnSync git EAGAIN)';
  const tries = { fetches: 5, waits: [25, 50, 100, 200] };
  const { message, ...seen } = failedFetch(origin, startError('EAGAIN'));
  assert.ok(message.endsWith(`: ${ending}`), message);
  assert.deepEqual(seen, tries);
  assert.deepEqual(failedFetch(secret, startError('EAGAIN')), { message: `workflowRemote routing refused: Git could not run the bound request to hb-private; ${ending}`, ...tries });
});

test("a backlog fetch that fails with Git's own words keeps its message and its tries, on origin and on a private remote", () => {
  const says = (stderr) => ({ status: 128, signal: null, stdout: '', stderr: `${stderr}\n` });
  const denied = 'fatal: Authentication failed';
  assert.deepEqual(failedFetch(origin, says(denied)), { message: `cannot fetch hb/backlog from origin: ${denied}`, fetches: 1, waits: [] });
  assert.deepEqual(failedFetch(secret, says(denied)), { message: HIDDEN, fetches: 2, waits: [] });
  const reset = 'fatal: Connection reset by peer';
  const waits = [1000, 2000, 4000];
  assert.deepEqual(failedFetch(origin, says(reset)), { message: `cannot fetch hb/backlog from origin: ${reset}`, fetches: 4, waits });
  assert.deepEqual(failedFetch(secret, says(reset)), { message: HIDDEN, fetches: 8, waits: [...waits, ...waits] });
});
