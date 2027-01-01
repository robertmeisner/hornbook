import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clone, git, ledgerTip, makeProject, makeReady, recordScript, refine, run, snapshot, task, writeJsonFile } from './backlog-helpers.mjs';
import { clearRefs, fetchLedger, git as ledgerGit, refs, setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { thisHb } from '../src/changes.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { projectArg } from './project-arg.mjs';
import { preloadEnv } from './runtime-fakes.cjs';

const REMOTE = 'hb-private';
const LEDGER = 'refs/heads/hb/backlog';
const BRANCH = 'refs/heads/hb/task/DH-1';
const INTEGRATION = 'release/stable';
const COORD = { as: 'claude:coord' };
const CLAIMANT = { as: 'codex:w1' };
const manifest = { name: 'routing-fixture', version: '1.0.0', checks: 'none', workflowRemote: REMOTE };
const hb = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const absent = (dir, ref) => assert.equal(git(dir, 'for-each-ref', '--format=%(refname)', ref), '');

const fixture = () => snapshot('workflow remotes', () => {
  const { root, project, remote: publicRepo } = makeProject();
  const privateRepo = path.join(root, 'private.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
  git(privateRepo, 'config', 'receive.autoGc', 'false');
  // Keep the URL unquoted in Git config so snapshot can relocate it on Windows.
  git(project, 'remote', 'add', REMOTE, privateRepo.split(path.sep).join('/'));
  git(project, 'push', '-q', REMOTE, 'main');
  writeJsonFile(project, 'hornbook.json', manifest);
  return { root, project, publicRepo, privateRepo };
});

const init = (project) => task(project, ['init', '--prefix', 'DH', '--json'], COORD);
const addTask = (project) => task(project, ['new', 'Private task', '--json'], COORD);
const claim = (project) => task(project, ['claim', 'DH-1', '--json'], CLAIMANT);

function trace(root, name) {
  const file = path.join(root, name);
  return {
    env: { GIT_TRACE: file },
    contacts: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n')
      .filter((line) => /run_command:.*git-(?:receive|upload)-pack/.test(line)),
  };
}

test('workflow copies fetch and push only inside their own roots', () => {
  const first = fixture();
  const second = fixture();
  assert.notEqual(first.root, second.root);
  for (const { root, project, publicRepo, privateRepo } of [first, second]) {
    assert.equal(path.dirname(project), root);
    assert.notEqual(publicRepo, privateRepo);
    for (const [name, repo] of [['origin', publicRepo], [REMOTE, privateRepo]]) {
      assert.equal(path.dirname(repo), root);
      assert.equal(path.normalize(git(project, 'remote', 'get-url', '--all', name)), repo);
      assert.equal(path.normalize(git(project, 'remote', 'get-url', '--push', '--all', name)), repo);
    }
  }

  const probe = 'refs/heads/copy-probe';
  git(first.project, 'push', '-q', REMOTE, `main:${probe}`);
  assert.equal(git(first.privateRepo, 'rev-parse', probe), git(first.project, 'rev-parse', 'main'));
  absent(first.publicRepo, probe);
  absent(second.privateRepo, probe);
  absent(second.publicRepo, probe);
});

test('a private fetch with an effective public push destination refuses before any endpoint contact', () => {
  const { root, project, privateRepo, publicRepo } = fixture();
  // The old origin-only writer would fetch the private ledger and push it to public origin.
  git(project, 'remote', 'set-url', 'origin', privateRepo);
  git(project, 'remote', 'set-url', '--push', 'origin', publicRepo);
  const aliasUrl = 'https://fixture.invalid/private.git';
  git(project, 'remote', 'set-url', REMOTE, aliasUrl);
  git(project, 'remote', 'set-url', '--push', REMOTE, 'https://user:fixture-password@fixture.invalid/public.git');
  git(project, 'config', `url.${privateRepo}.insteadOf`, aliasUrl);
  git(project, 'config', `url.${publicRepo}.insteadOf`, 'https://user:fixture-password@fixture.invalid/public.git');
  const evidence = trace(root, 'invalid-route.trace');
  const result = run(project, ['init', '--prefix', 'DH'], { ...COORD, env: evidence.env });
  assert.deepEqual(evidence.contacts(), []);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /workflowRemote routing refused.*same repository/);
  assert.doesNotMatch(result.stderr, /fixture-password/);
  absent(publicRepo, LEDGER);
  absent(privateRepo, LEDGER);
});

test('local aliases of origin and multiple push URLs are refused before any transfer', () => {
  const { root, project, privateRepo, publicRepo } = fixture();
  const evidence = trace(root, 'ambiguous-route.trace');
  git(project, 'config', '--add', `remote.${REMOTE}.pushurl`, privateRepo);
  git(project, 'config', '--add', `remote.${REMOTE}.pushurl`, publicRepo);
  assert.match(run(project, ['list'], { env: evidence.env }).stderr, /routing refused.*one fetch and one push/);
  git(project, 'config', '--unset-all', `remote.${REMOTE}.pushurl`);
  // The folder's literal name, with the space of TEST_TMP and with a letter outside plain English; %20 stays refused.
  const accented = path.join(root, 'für alle.git');
  fs.cpSync(publicRepo, accented, { recursive: true });
  for (const [repo, address, refusal] of [
    [publicRepo, decodeURI(pathToFileURL(publicRepo).href), /routing refused.*distinct from origin/],
    [accented, decodeURI(pathToFileURL(accented).href), /routing refused.*distinct from origin/],
    [publicRepo, pathToFileURL(publicRepo).href, /routing refused.*local Git endpoint for hb-private could not be resolved/],
  ]) {
    git(project, 'remote', 'set-url', 'origin', repo);
    git(project, 'remote', 'set-url', REMOTE, address);
    assert.match(run(project, ['list'], { env: evidence.env }).stderr, refusal, address);
  }
  const ambiguous = publicRepo.slice(0, -'.git'.length);
  fs.mkdirSync(ambiguous);
  git(project, 'remote', 'set-url', REMOTE, ambiguous);
  assert.match(run(project, ['list'], { env: evidence.env }).stderr, /routing refused.*local Git endpoint/);
  git(project, 'remote', 'set-url', REMOTE, privateRepo);
  git(project, 'config', `remote.${REMOTE}.receivepack`, 'fixture-receive-pack');
  assert.match(run(project, ['list'], { env: evidence.env }).stderr, /routing refused.*custom Git pack commands/);
  git(project, 'config', '--unset', `remote.${REMOTE}.receivepack`);
  git(project, 'remote', 'set-url', REMOTE, `${privateRepo}::ambiguous`);
  assert.match(run(project, ['list'], { env: evidence.env }).stderr, /routing refused.*hb-private.*ambiguous/);
  assert.deepEqual(evidence.contacts(), []);
});

test('the route rejects a symlinked gitfile that Git resolves to the private repository', { skip: process.platform === 'win32' }, () => {
  const { root, project, publicRepo, privateRepo } = fixture();
  const aliasDir = path.join(root, 'alias');
  const pointerDir = path.join(root, 'pointer');
  fs.mkdirSync(aliasDir);
  fs.mkdirSync(pointerDir);
  const pointer = path.join(pointerDir, 'gitfile');
  const alias = path.join(aliasDir, 'gitfile');
  fs.writeFileSync(pointer, 'gitdir: target.git\n');
  fs.symlinkSync(pointer, alias);
  fs.symlinkSync(privateRepo, path.join(aliasDir, 'target.git'));
  fs.symlinkSync(publicRepo, path.join(pointerDir, 'target.git'));
  git(project, 'push', '-q', REMOTE, 'main:refs/heads/private-probe');
  git(project, 'remote', 'set-url', 'origin', alias);
  assert.match(git(project, 'ls-remote', '--heads', 'origin'), /refs\/heads\/private-probe/);

  const evidence = trace(root, 'gitfile-alias.trace');
  const result = run(project, ['init', '--prefix', 'DH'], { ...COORD, env: evidence.env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /routing refused.*local Git endpoint for origin/);
  assert.deepEqual(evidence.contacts(), []);
  absent(publicRepo, LEDGER);
  absent(privateRepo, LEDGER);
});

test('the route rejects explicit origin even when Git has different fetch and push endpoints', () => {
  const { root, project, publicRepo, privateRepo } = fixture();
  writeJsonFile(project, 'hornbook.json', { ...manifest, workflowRemote: 'origin' });
  git(project, 'remote', 'set-url', '--push', 'origin', privateRepo);
  const evidence = trace(root, 'explicit-origin.trace');
  const result = run(project, ['init', '--prefix', 'DH'], { ...COORD, env: evidence.env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /routing refused.*omit workflowRemote.*origin/);
  assert.deepEqual(evidence.contacts(), []);
  absent(publicRepo, LEDGER);
  absent(privateRepo, LEDGER);
});

test('Git directory pointers preserve a trailing space when comparing local endpoints', { skip: process.platform === 'win32' }, () => {
  const { root, project, publicRepo, privateRepo } = fixture();
  const spaced = `${privateRepo} `;
  fs.renameSync(publicRepo, spaced);
  const checkout = path.join(root, 'public-checkout');
  fs.mkdirSync(checkout);
  fs.writeFileSync(path.join(checkout, '.git'), `gitdir: ${spaced}\n`);
  git(project, 'remote', 'set-url', 'origin', checkout);
  git(project, 'remote', 'set-url', REMOTE, spaced);
  const evidence = trace(root, 'spaced-endpoint.trace');
  const result = run(project, ['init', '--prefix', 'DH'], { ...COORD, env: evidence.env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /routing refused.*distinct from origin/);
  assert.deepEqual(evidence.contacts(), []);
  absent(spaced, LEDGER);
});

test('a file URL with a trailing space refuses before pushing to the repository origin reaches', { skip: process.platform === 'win32' }, () => {
  const { root, project, publicRepo, privateRepo } = fixture();
  const spaced = `${privateRepo} `;
  fs.renameSync(publicRepo, spaced);
  git(spaced, 'update-ref', 'refs/heads/origin-probe', 'main');
  git(project, 'remote', 'set-url', 'origin', `${decodeURI(pathToFileURL(privateRepo).href)} `);
  git(project, 'remote', 'set-url', REMOTE, spaced);
  assert.match(git(project, 'ls-remote', '--heads', 'origin'), /refs\/heads\/origin-probe/);

  const evidence = trace(root, 'file-url-space.trace');
  const result = run(project, ['init', '--prefix', 'DH'], { ...COORD, env: evidence.env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /routing refused.*local Git endpoint for origin/);
  assert.deepEqual(evidence.contacts(), []);
  absent(spaced, LEDGER);
  absent(privateRepo, LEDGER);
});

test('a non-UTF-8 origin path cannot be mistaken for a distinct local repository', {
  skip: process.platform === 'win32' || (process.platform === 'darwin' && 'APFS rejects non-UTF-8 symlink names with EILSEQ'),
}, (t) => {
  const { root, project, privateRepo, publicRepo } = fixture();
  const prefix = path.join(root, 'alias-');
  const bytePath = Buffer.concat([Buffer.from(prefix), Buffer.from([0xff])]);
  fs.symlinkSync(privateRepo, bytePath);
  t.after(() => fs.unlinkSync(bytePath));
  fs.symlinkSync(publicRepo, `${prefix}\uFFFD`);
  git(project, 'config', '--unset', 'remote.origin.url');
  fs.appendFileSync(path.join(project, '.git', 'config'), Buffer.concat([
    Buffer.from('[remote "origin"]\n\turl = '), bytePath, Buffer.from('\n'),
  ]));

  const evidence = trace(root, 'byte-path.trace');
  const result = run(project, ['init', '--prefix', 'DH'], { ...COORD, env: evidence.env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /routing refused.*origin.*UTF-8/);
  assert.deepEqual(evidence.contacts(), []);
  absent(publicRepo, LEDGER);
  absent(privateRepo, LEDGER);
});

test('a staged run never hydrates release blobs from a partial clone', () => {
  const { root, project, publicRepo, privateRepo } = fixture();
  const active = { release: 'fixture-old', builder: { version: '0.0.1', fingerprint: 'a'.repeat(64) } };
  writeJsonFile(path.join(project, '.harness'), 'active.json', active);
  git(project, 'add', '-f', '.harness/active.json');
  git(project, 'commit', '-qm', 'old release');
  git(project, 'push', '-q', 'origin', 'main');
  git(publicRepo, 'config', 'uploadpack.allowFilter', 'true');
  const partial = path.join(root, 'partial');
  git(root, 'clone', '-q', '--filter=blob:none', '--no-checkout', pathToFileURL(publicRepo).href, partial);
  fs.mkdirSync(path.join(partial, '.harness'));
  writeJsonFile(path.join(partial, '.harness'), 'active.json', active);
  writeJsonFile(partial, 'hornbook.json', manifest);
  git(partial, 'remote', 'add', REMOTE, privateRepo);
  const evidence = trace(root, 'partial-clone.trace');
  const result = spawnSync(process.execPath, [hb, 'run', 'hornbook-task', '--task', 'DH-1', '--as', CLAIMANT.as], {
    cwd: partial, encoding: 'utf8', env: { ...process.env, ...evidence.env }, windowsHide: true,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(evidence.contacts(), []);
});

test('a default-origin partial clone cannot land when newer activation evidence is missing', () => {
  const { root, project, remote } = makeProject();
  const active = { release: 'fixture-old', builder: { version: '0.0.1', fingerprint: 'a'.repeat(64) } };
  writeJsonFile(path.join(project, '.harness'), 'active.json', active);
  git(project, 'add', '-f', '.harness/active.json');
  git(project, 'commit', '-qm', 'old release');
  const older = git(project, 'rev-parse', 'HEAD');
  writeJsonFile(path.join(project, '.harness'), 'active.json', { release: 'fixture-new', builder: thisHb() });
  git(project, 'commit', '-qam', 'new release');
  const newer = git(project, 'rev-parse', 'HEAD');
  git(project, 'push', '-q', 'origin', 'main');
  git(remote, 'config', 'uploadpack.allowFilter', 'true');
  const partial = path.join(root, 'partial');
  git(root, 'clone', '-q', '--filter=blob:none', '--no-checkout', pathToFileURL(remote).href, partial);
  git(partial, 'show', `${older}:.harness/active.json`);
  git(partial, 'reset', '--soft', older);
  fs.mkdirSync(path.join(partial, '.harness'));
  writeJsonFile(path.join(partial, '.harness'), 'active.json', active);
  const evidence = trace(root, 'missing-activation.trace');
  const land = () => spawnSync(process.execPath, [hb, 'lane', 'land', '--as', COORD.as], {
    cwd: partial, encoding: 'utf8', env: { ...process.env, ...evidence.env }, windowsHide: true,
  });
  const result = land();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /cannot read activation from origin\/main|checkout check.*release fixture-new on origin\/main/);
  assert.deepEqual(evidence.contacts(), []);
  git(partial, 'show', `${newer}:.harness/active.json`);
  assert.match(land().stderr, /checkout check.*release fixture-new on origin\/main/);
});

test('a local transport uses the verified checkout path even if its common directory contains another repository', () => {
  const { root, project, privateRepo } = fixture();
  const checkout = path.join(root, 'private-worktree');
  git(privateRepo, 'worktree', 'add', '-q', '--detach', checkout, 'main');
  const nested = path.join(privateRepo, '.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', nested);
  git(project, 'remote', 'set-url', 'origin', nested);
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'remote', 'set-url', REMOTE, checkout);
  const { ledger } = init(project);
  absent(nested, LEDGER);
  assert.equal(git(root, `--git-dir=${privateRepo}`, 'rev-parse', LEDGER), ledger);
});

test('a public linked worktree administrative directory is an alias of origin', () => {
  const { root, project, publicRepo } = fixture();
  const linked = path.join(root, 'public-worktree');
  git(publicRepo, 'worktree', 'add', '-q', '--detach', linked, 'main');
  git(project, 'remote', 'set-url', REMOTE, git(linked, 'rev-parse', '--absolute-git-dir'));
  const evidence = trace(root, 'public-worktree.trace');
  const result = run(project, ['list'], { env: evidence.env });
  assert.match(result.stderr, /routing refused.*distinct from origin/);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(evidence.contacts(), []);
});

test('two clones adopt the same private ledger and keep public refs and snapshots separate', () => {
  const { root, project, privateRepo, publicRepo } = fixture();
  init(project);
  addTask(project);
  absent(publicRepo, LEDGER);

  // Give origin an unrelated ledger and cache it in the second clone before enabling its private route.
  const publicLedger = git(project, 'commit-tree', 'origin/main^{tree}', '-m', 'unrelated public ledger');
  git(project, 'push', '-q', 'origin', `${publicLedger}:${LEDGER}`);
  const other = clone(root, publicRepo, 'other');
  task(other, ['list', '--json']);
  git(publicRepo, 'update-ref', '-d', LEDGER, publicLedger);
  git(other, 'remote', 'add', REMOTE, privateRepo);
  writeJsonFile(other, 'harness.json', manifest);
  const adopted = task(other, ['init', '--adopt', '--json']);
  const tip = ledgerTip(privateRepo);
  assert.equal(adopted.ledger, tip);
  assert.equal(git(other, '-C', 'backlog', 'rev-parse', 'HEAD'), tip);
  const first = task(project, ['list', '--json']);
  const second = task(other, ['list', '--json'], { env: { HB_FETCH_WINDOW: '3600' } });
  assert.equal(first.ledger, tip);
  assert.deepEqual(second, first);
  assert.equal(second.tasks[0].id, 'DH-1');
  assert.equal(git(other, 'rev-parse', 'refs/remotes/origin/hb/backlog'), publicLedger);
  absent(publicRepo, LEDGER);
  assert.match(run(other, ['list', '--no-fetch', '--ref', publicLedger]).stderr, /snapshot is outside the history/);
});

test('the ledger reads a packed private integration ref with a non-breaking space', () => {
  const { project, privateRepo } = fixture();
  const branch = 'release/stable\u00a0';
  // A private route copies only the branches hb reads (DH-2250); the manifest names this one.
  writeJsonFile(project, 'hornbook.json', { ...manifest, integration: { allow: [{ target: branch, actors: [COORD.as] }] } });
  const route = resolveWorkflowRoute(project, workflowConfig(project, ledgerGit), ledgerGit);
  const ref = route.ref(branch);
  const head = git(privateRepo, 'rev-parse', 'main');
  git(privateRepo, 'update-ref', `refs/heads/${branch}`, head);
  fetchLedger(project, route);
  git(project, 'pack-refs', '--all');
  assert.equal(fs.existsSync(path.join(project, '.git', ref)), false);
  clearRefs();
  assert.equal(refs(project, route).get(ref), head);

  // A dangling tracking symref falls back to Git's listing, where the private ref now sorts last.
  git(project, 'update-ref', '-d', 'refs/heads/main');
  git(project, 'update-ref', '-d', 'refs/remotes/origin/main');
  git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  clearRefs();
  assert.equal(refs(project, route).get(ref), head);
});

test('private ledger initialization and settings preserve literal integration branch names', () => {
  const { project, privateRepo } = fixture();
  const initial = 'release/initial\u00a0';
  const next = 'release/next\u00a0branch\u00a0';
  const legacy = 'release/legacy\u00a0';
  const head = git(privateRepo, 'rev-parse', 'main');
  git(project, 'switch', '-qc', initial);
  for (const branch of [initial, next, legacy]) git(privateRepo, 'update-ref', `refs/heads/${branch}`, head);
  init(project);
  const settings = () => task(project, ['list', '--json']).settings;
  assert.equal(settings().integration, initial);

  const owner = { as: 'human:robert' };
  task(project, ['set', 'legacyIntegration', legacy], owner);
  task(project, ['set', 'integration', next], owner);
  assert.equal(settings().integration, next);
  assert.equal(settings().legacyIntegration, legacy);
  assert.match(task(project, ['set', 'legacyRetiredHead', head], { ...owner, fail: true }), /supply --min-release/);
});

function ready({ seedPublic = false } = {}) {
  const f = fixture();
  const old = (ref) => git(f.project, 'commit-tree', `${ref}^{tree}`, '-p', ref, '-m', 'branch tip');
  const publicTip = git(f.publicRepo, 'rev-parse', 'main');
  fs.mkdirSync(path.join(f.project, '.harness'), { recursive: true });
  const ledger = writeJsonFile(f.project, '.harness/ledger.json', { release: 'old', files: {} });
  git(f.project, 'add', ledger);
  git(f.project, 'commit', '-qm', 'private integration release');
  const privateTip = git(f.project, 'rev-parse', 'HEAD');
  git(f.project, 'push', '-q', REMOTE, `HEAD:refs/heads/${INTEGRATION}`);
  git(f.project, 'push', '-q', 'origin', `${old(publicTip)}:refs/heads/${INTEGRATION}`);
  // A matching ledger on origin lets the baseline claim run far enough to exercise the wrong atomic destination.
  const writer = seedPublic ? clone(f.root, f.privateRepo, 'ledger-source') : f.project;
  init(writer);
  addTask(writer);
  refine(writer, 'DH-1', COORD.as, { integration: INTEGRATION });
  makeReady(writer, 'DH-1');
  if (seedPublic) git(writer, 'push', '-q', f.publicRepo, `${ledgerTip(f.privateRepo)}:${LEDGER}`);
  return { ...f, privateTip, publicTip, ledger };
}

test('a claim uses the private integration tip and updates both private refs in one transaction', () => {
  const { root, project, privateRepo, publicRepo, privateTip } = ready({ seedPublic: true });
  const hook = (name, body) => fs.writeFileSync(path.join(privateRepo, 'hooks', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const before = ledgerTip(privateRepo);
  const transaction = path.join(root, 'transaction');
  git(privateRepo, 'config', 'fixture.transaction', transaction);
  hook('reference-transaction', 'if [ "$1" = committed ]; then cat >> "$(git config fixture.transaction)"; echo end >> "$(git config fixture.transaction)"; fi');
  hook('update', `if [ "$1" = "${BRANCH}" ]; then exit 1; fi`);
  assert.match(task(project, ['claim', 'DH-1'], { ...CLAIMANT, fail: true }), /push failed/);
  assert.equal(ledgerTip(privateRepo), before);
  absent(privateRepo, BRANCH);
  absent(publicRepo, BRANCH);
  assert.equal(ledgerTip(publicRepo), before);
  fs.unlinkSync(path.join(privateRepo, 'hooks', 'update'));

  // The branch under review omits the setting and cannot choose a destination.
  const worktree = path.join(root, 'claim-worktree');
  git(project, 'worktree', 'add', '-q', '--detach', worktree, 'origin/main');
  writeJsonFile(worktree, 'hornbook.json', { workflowRemote: 'origin' });
  const preview = trace(root, 'preview.trace');
  const plan = task(worktree, ['path-ownership', 'DH-1', 'book/p.txt', '--prospective', '--json'], { cli: true, env: { ...preview.env, HB_FETCH_WINDOW: '0' } });
  assert.equal(plan.ledger, before);
  assert.equal(plan.stage, 'READY');
  const contacts = preview.contacts();
  assert.equal(contacts.length, 1);
  assert.match(contacts[0], /git-upload-pack.*private\.git/);
  assert.equal(ledgerTip(privateRepo), before);
  claim(worktree);
  const after = ledgerTip(privateRepo);
  assert.equal(git(privateRepo, 'rev-parse', BRANCH), privateTip);
  assert.notEqual(after, before);
  assert.ok(fs.readFileSync(transaction, 'utf8').split('end\n').some((entry) =>
    entry.includes(`${before} ${after} ${LEDGER}`) && entry.includes(`${'0'.repeat(privateTip.length)} ${privateTip} ${BRANCH}`)));
  assert.equal(task(project, ['status', 'DH-1', '--json']).claim.baseline, privateTip);
  assert.equal(ledgerTip(publicRepo), before);
  absent(publicRepo, BRANCH);

  // A conflicting route configured just in a linked worktree must also stop a supported command.
  git(project, 'config', 'extensions.worktreeConfig', 'true');
  git(worktree, 'config', '--worktree', `remote.${REMOTE}.pushurl`, publicRepo);
  const evidence = trace(root, 'worktree.trace');
  assert.match(run(worktree, ['list'], { env: evidence.env }).stderr, /routing refused/);
  assert.deepEqual(evidence.contacts(), []);
});

function interceptGit(intercept, action) {
  setGitSpawn({ spawn(command, args, options) {
    intercept(args, options.cwd);
    return spawnSync(command, args, { ...options, windowsHide: true });
  } });
  try { return action(); } finally { setGitSpawn(); }
}

function withLegacyWorktreeListing(action) {
  setGitSpawn({ spawn(command, args, options) {
    if (args.join(' ') === 'worktree list --porcelain -z') {
      return { status: 129, stdout: '', stderr: 'unsupported worktree list option' };
    }
    return spawnSync(command, args, { ...options, windowsHide: true });
  } });
  try { return action(); } finally { setGitSpawn(); }
}

test('a linked worktree routes correctly with Git before NUL-delimited worktree listings', () => {
  const { root, project, publicRepo } = fixture();
  const worktree = path.join(root, 'legacy Git worktree');
  git(project, 'worktree', 'add', '-q', '--detach', worktree, 'HEAD');
  const ordinary = clone(root, publicRepo, 'ordinary');
  const ordinaryWorktree = path.join(root, 'ordinary legacy Git worktree');
  git(ordinary, 'worktree', 'add', '-q', '--detach', ordinaryWorktree, 'HEAD');
  const { ledger: privateLedger } = init(project);
  const { ledger: publicLedger } = init(ordinary);
  withLegacyWorktreeListing(() => {
    assert.equal(task(ordinaryWorktree, ['list', '--json']).ledger, publicLedger);
    assert.equal(task(worktree, ['list', '--json']).ledger, privateLedger);
  });
});

test('a linked worktree of a bare repository keeps the default route and refuses a private one', () => {
  const { root, remote: publicRepo } = makeProject();
  const bare = path.join(root, 'main.git');
  git(root, 'clone', '-q', '--bare', publicRepo, bare);
  for (const [key, value] of [['user.name', 'tester'], ['user.email', 'tester@example.com'], ['core.autocrlf', 'false']]) git(bare, 'config', key, value);
  const worktree = path.join(root, 'bare worktree');
  git(bare, 'worktree', 'add', '-q', worktree, 'main');
  const { ledger } = init(worktree);
  assert.equal(addTask(worktree).id, 'DH-1');
  assert.equal(ledgerTip(publicRepo), task(worktree, ['list', '--json']).ledger);
  assert.notEqual(ledgerTip(publicRepo), ledger);
  withLegacyWorktreeListing(() => assert.equal(task(worktree, ['list', '--json']).ledger, ledgerTip(publicRepo)));
  // No primary checkout exists, so the worktree's own manifest cannot choose a private destination.
  writeJsonFile(worktree, 'hornbook.json', manifest);
  const tip = ledgerTip(publicRepo);
  assert.match(task(worktree, ['new', 'Routed task'], { ...COORD, fail: true }), /routing refused: a linked worktree of a bare repository/);
  withLegacyWorktreeListing(() => assert.match(task(worktree, ['list'], { fail: true }), /bare repository/));
  assert.equal(ledgerTip(publicRepo), tip);
});

test('a CAS race cannot send its retry to a changed push URL', () => {
  const { root, project, privateRepo, publicRepo } = fixture();
  const { ledger: before } = init(project);
  const rival = git(project, 'commit-tree', `${before}^{tree}`, '-p', before, '-m', 'concurrent ledger write');
  const evidence = trace(root, 'race.trace');
  let first = true;
  const result = interceptGit((args, cwd) => {
    if (!first || args[0] !== 'push' || cwd !== project) return;
    first = false;
    git(project, 'push', '-q', REMOTE, `${rival}:${LEDGER}`);
    git(project, 'remote', 'set-url', '--push', REMOTE, publicRepo);
  }, () => run(project, ['new', 'Contested private task'], { ...COORD, env: evidence.env }));
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /routing refused/);
  assert.equal(ledgerTip(privateRepo), rival);
  assert.ok(evidence.contacts().some((line) => line.includes('git-receive-pack') && line.includes(privateRepo)));
  assert.ok(evidence.contacts().every((line) => !line.includes(publicRepo)));
  absent(publicRepo, LEDGER);
});

// DH-3186: hb remembers the answers about the checkout and the remotes while it starts the script; a write that has to
// push again reads the ledger and the route afresh.
test('a write typed as hb task that loses its first push builds on the new backlog, and never follows a changed address', () => {
  for (const moved of [false, true]) {
    const { root, project, privateRepo, publicRepo } = fixture();
    const { ledger: before } = init(project);
    recordScript(project);
    const rival = git(project, 'commit-tree', `${before}^{tree}`, '-p', before, '-m', 'concurrent ledger write');
    const steps = [['push', '-q', REMOTE, `${rival}:${LEDGER}`], ...(moved ? [['remote', 'set-url', '--push', REMOTE, publicRepo]] : [])];
    const done = path.join(root, 'rival-wrote');
    const preload = path.join(root, 'rival.cjs');
    // Another writer gets in right before the first push of the command, whichever process makes it.
    fs.writeFileSync(preload, `const cp = require('node:child_process'), fs = require('node:fs');
const { syncBuiltins } = require(${JSON.stringify(path.join(import.meta.dirname, 'runtime-fakes.cjs'))});
const real = cp.spawnSync;
cp.spawnSync = function (command, args, options) {
  if (command === 'git' && args.includes('push') && !fs.existsSync(${JSON.stringify(done)})) {
    fs.writeFileSync(${JSON.stringify(done)}, '');
    for (const step of ${JSON.stringify(steps)}) if (real('git', step, { cwd: ${JSON.stringify(project)}, windowsHide: true }).status) throw new Error('the rival failed: ' + step);
  }
  return real.call(this, command, args, options);
};
syncBuiltins();
`);
    const evidence = trace(root, 'typed-race.trace');
    const env = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_READONLY: '', HB_HOME: path.join(root, 'home'), NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.join(root, 'no-proc'), ...evidence.env };
    const result = spawnSync(process.execPath, [hb, 'task', 'new', 'Contested private task', '--as', COORD.as, '--project', project], { cwd: project, encoding: 'utf8', env: { ...env, ...preloadEnv(preload, env) }, windowsHide: true });
    assert.ok(fs.existsSync(done), 'the other writer came first');
    if (moved) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /routing refused/);
      assert.equal(ledgerTip(privateRepo), rival);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(privateRepo, 'rev-parse', `${LEDGER}^`), rival);
    }
    assert.ok(evidence.contacts().every((line) => !line.includes(publicRepo)));
    absent(publicRepo, LEDGER);
  }
});

test('refresh rechecks the merge worktree and review selects the private task head', (t) => {
  const { root, project, privateRepo, publicRepo, privateTip, publicTip, ledger } = ready();
  claim(project);
  git(project, 'push', '-q', 'origin', `${publicTip}:${BRANCH}`);
  writeJsonFile(path.dirname(ledger), 'ledger.json', { release: 'new', files: {} });
  git(project, 'commit', '-qam', 'activate new private release');
  const integration = git(project, 'rev-parse', 'HEAD');
  git(project, 'push', '-q', REMOTE, `HEAD:refs/heads/${INTEGRATION}`);
  writeJsonFile(path.dirname(ledger), 'active.json', { release: 'new' });

  // The merge worktree goes under TEST_TMP: os.tmpdir() follows these variables under Node and Bun, whose os.tmpdir cannot be mocked.
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) {
    const saved = process.env[key];
    process.env[key] = TEST_TMP;
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  }
  git(project, 'config', 'extensions.worktreeConfig', 'true');
  let mergeTree;
  const evidence = trace(root, 'refresh-refused.trace');
  const refused = interceptGit((args, cwd) => {
    if (args[0] !== 'merge' || !path.basename(cwd).startsWith('hb-refresh-')) return;
    mergeTree = cwd;
    git(cwd, 'config', '--worktree', `remote.${REMOTE}.pushurl`, publicRepo);
  }, () => run(project, ['refresh', 'DH-1', '--json'], { ...CLAIMANT, env: evidence.env }));
  try {
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /routing refused/);
    assert.equal(git(privateRepo, 'rev-parse', BRANCH), privateTip);
    assert.equal(git(publicRepo, 'rev-parse', BRANCH), publicTip);
    assert.ok(evidence.contacts().every((line) => !line.includes(publicRepo)));
  } finally {
    if (mergeTree) git(project, 'worktree', 'remove', '--force', mergeTree);
  }

  const refreshed = task(project, ['refresh', 'DH-1', '--json'], CLAIMANT);
  assert.equal(refreshed.outcome, 'pushed');
  assert.equal(git(privateRepo, 'rev-parse', BRANCH), integration);
  assert.equal(git(publicRepo, 'rev-parse', BRANCH), publicTip);
  assert.equal(task(project, ['recheck-target', 'DH-1', '--subject', 'code', '--json']).head, integration);
  assert.match(task(project, ['landed', 'DH-1', '--on', INTEGRATION, '--commit', integration, '--channel', 'fixture', '--dry-run'], { as: COORD.as, fail: true }), /not on origin/);
});

test('an unreadable route manifest allows ledger reads and dry runs but refuses ref writes', () => {
  const { root, project, remote } = makeProject();
  init(project);
  addTask(project);
  const before = git(remote, 'rev-parse', LEDGER);
  fs.writeFileSync(path.join(project, 'hornbook.json'), '{"workflowRemote": "secret-fixture"');

  assert.match(task(project, ['show', 'DH-1']), /Private task/);
  task(project, ['new', 'Dry-run task', '--dry-run'], COORD);

  const evidence = trace(root, 'unreadable-manifest.trace');
  for (const args of [['new', 'Refused task'], ['refresh', 'DH-1']]) {
    const result = run(project, args, { ...COORD, env: evidence.env });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /workflowRemote routing refused.*hornbook\.json.*invalid JSON/);
    assert.doesNotMatch(result.stderr, /secret-fixture/);
  }
  const landing = spawnSync(process.execPath, [hb, 'lane', 'land'], {
    cwd: project, encoding: 'utf8', env: { ...process.env, ...evidence.env }, windowsHide: true,
  });
  assert.equal(landing.status, 1, landing.stderr);
  assert.match(landing.stderr, /workflowRemote routing refused.*hornbook\.json.*invalid JSON/);
  assert.deepEqual(evidence.contacts(), []);
  assert.equal(git(remote, 'rev-parse', LEDGER), before);
});

// DH-1076 enabled hb apply and hb ui on a private route: apply reads only the private endpoint and stops at this fixture's
// manifest, which has no components; a project below the checkout root is refused before any contact.
test('private-route host commands and unsupported task commands refuse before contacting the public endpoint', () => {
  const { root, project, publicRepo, privateRepo } = fixture();
  const evidence = trace(root, 'staged.trace');
  const host = (...args) => spawnSync(process.execPath, [hb, ...args], {
    encoding: 'utf8', cwd: project, env: { ...process.env, HB_ACTOR: undefined, ...evidence.env }, windowsHide: true,
  });
  const result = host('apply', '--project', project);
  assert.deepEqual(evidence.contacts().filter((line) => line.includes(publicRepo)), []);
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stderr, /routing refused/);
  assert.match(result.stderr, /a policy component is required/);
  const contacted = evidence.contacts().length;
  const belowRoot = (stderr, checkout) => assert.ok(stderr.includes(`workflowRemote routing refused: hb apply runs from the checkout root on a private workflow route; select it with --project ${projectArg(fs.realpathSync.native(checkout))}\n`), stderr);
  const emptyMarker = path.join(project, 'empty-marker');
  fs.mkdirSync(path.join(emptyMarker, '.git'), { recursive: true });
  belowRoot(host('apply', '--project', emptyMarker).stderr, project);
  const linked = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  const nested = path.join(linked, 'subdir');
  fs.mkdirSync(nested);
  const fromSubdir = host('apply', '--project', nested);
  assert.equal(fromSubdir.status, 1, fromSubdir.stderr);
  belowRoot(fromSubdir.stderr, linked);
  fs.mkdirSync(path.join(nested, '.git'));
  const deeper = path.join(nested, 'deeper');
  fs.mkdirSync(deeper);
  assert.equal(fs.realpathSync(git(deeper, 'rev-parse', '--show-toplevel')), fs.realpathSync(linked));
  const pastEmptyGit = host('apply', '--project', deeper);
  assert.equal(evidence.contacts().length, contacted);
  assert.equal(pastEmptyGit.status, 1, pastEmptyGit.stderr);
  belowRoot(pastEmptyGit.stderr, linked);
  const other = clone(root, publicRepo, 'ordinary');
  // hb ui is supported on a private route: the route guard passes both projects and the port is what refuses.
  assert.match(host('ui', '--project', project, '--project', other, '--port=65536').stderr, /usage: hb ui/);
  git(project, 'config', 'extensions.worktreeConfig', 'true');
  git(linked, 'config', '--worktree', 'core.worktree', other);
  assert.equal(fs.realpathSync(git(linked, 'rev-parse', '--show-toplevel')), fs.realpathSync(other));
  const common = (cwd) => fs.realpathSync(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const invokedCommon = common(linked);
  const checkoutCommon = common(other);
  assert.equal(invokedCommon, common(project));
  assert.notEqual(invokedCommon, checkoutCommon);
  const foreignRoot = host('apply', '--project', linked);
  assert.equal(evidence.contacts().length, contacted);
  assert.equal(foreignRoot.status, 1, foreignRoot.stderr);
  const foreignTask = run(linked, ['list'], { env: evidence.env });
  assert.equal(foreignTask.status, 1, foreignTask.stderr);
  for (const { stderr } of [foreignRoot, foreignTask]) {
    assert.match(stderr, /workflowRemote routing refused: the checkout root belongs to a different Git repository/);
    assert.ok(stderr.includes(JSON.stringify(invokedCommon)), stderr);
    assert.ok(stderr.includes(JSON.stringify(checkoutCommon)), stderr);
  }
  assert.match(run(project, ['direct'], { env: evidence.env }).stderr, /hb task direct is unavailable on the private workflow route hb-private/);
  assert.equal(evidence.contacts().length, contacted);
  absent(publicRepo, LEDGER);
  absent(privateRepo, LEDGER);

  const { workflowRemote, ...defaultManifest } = manifest;
  writeJsonFile(project, 'hornbook.json', defaultManifest);
  const { ledger } = init(project);
  assert.equal(task(linked, ['list', '--json']).ledger, ledger);
  git(linked, 'config', '--worktree', '--unset', 'core.worktree');
  assert.equal(task(linked, ['list', '--json']).ledger, ledger);
});

test('staged dispatch refuses Git environment overrides before contacting either endpoint', () => {
  const { root, project, publicRepo } = fixture();
  const ordinary = clone(root, publicRepo, 'ordinary');
  const evidence = trace(root, 'git-context.trace');
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']) {
    const env = { ...process.env, HB_ACTOR: undefined, ...evidence.env, [key]: path.join(project, key === 'GIT_WORK_TREE' ? '' : '.git') };
    const host = spawnSync(process.execPath, [hb, 'clean', '--project', ordinary], {
      cwd: ordinary, env, encoding: 'utf8', windowsHide: true,
    });
    for (const result of [host, run(ordinary, ['list'], { env })]) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /workflowRemote routing refused/);
      assert.ok(result.stderr.includes(key), result.stderr);
    }
  }
  assert.deepEqual(evidence.contacts(), []);
});

test('task routing validates worktree settings before switching to a reported checkout', () => {
  const { root, project, publicRepo } = fixture();
  const linked = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  git(project, 'config', 'extensions.worktreeConfig', 'true');
  git(linked, 'config', '--worktree', 'core.worktree', project);
  git(linked, 'config', '--worktree', `remote.${REMOTE}.pushurl`, publicRepo);
  assert.equal(fs.realpathSync(git(linked, 'rev-parse', '--show-toplevel')), fs.realpathSync(project));
  assert.equal(git(linked, 'remote', 'get-url', '--push', REMOTE), publicRepo);
  const evidence = trace(root, 'initiating-worktree.trace');
  const result = run(linked, ['init', '--prefix', 'DH', '--dry-run'], { ...COORD, env: evidence.env });
  assert.match(result.stderr, /routing refused.*same repository/);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(evidence.contacts(), []);
});

test('an explicitly selected nested project with a private route refuses before dispatch', () => {
  const { root, project } = fixture();
  const { workflowRemote, ...defaultManifest } = manifest;
  writeJsonFile(project, 'hornbook.json', defaultManifest);
  const nested = path.join(project, 'nested');
  fs.mkdirSync(nested);
  writeJsonFile(nested, 'hornbook.json', manifest);
  const evidence = trace(root, 'nested-project.trace');
  const host = spawnSync(process.execPath, [hb, 'apply', '--project', nested], {
    cwd: project, encoding: 'utf8', env: { ...process.env, ...evidence.env, HB_ACTOR: undefined }, windowsHide: true,
  });
  for (const result of [host, run(nested, ['list'], { env: evidence.env })]) {
    assert.match(result.stderr, /workflowRemote routing refused:.*nested project/);
    assert.equal(result.status, 1, result.stderr);
  }
  assert.deepEqual(evidence.contacts(), []);
});

test('private task verification resolves a relative remote from the worktree root', () => {
  const { project, privateRepo } = fixture();
  fs.renameSync(privateRepo, path.join(project, 'private.git'));
  git(project, 'remote', 'set-url', REMOTE, './private.git');
  init(project);
  const nested = path.join(project, 'nested');
  fs.mkdirSync(nested);
  assert.deepEqual(task(nested, ['verify', '--json']), task(project, ['verify', '--json']));
});

test('missing integration recovery presents the literal branch as data', () => {
  const { project, privateRepo } = fixture();
  const branch = 'release/$branch';
  git(project, 'switch', '-qc', branch);
  git(project, 'push', '-q', REMOTE, branch);
  init(project);
  git(privateRepo, 'update-ref', '-d', `refs/heads/${branch}`);
  const result = run(project, ['new', 'Missing integration'], COORD);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /local branch "release\/\$branch"/);
});

test('a separate Git directory preserves the verified primary route and refuses an unknown route', () => {
  const { root, project, publicRepo } = fixture();
  git(project, 'init', '-q', '--separate-git-dir', path.join(root, 'git-data'));
  const linked = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  const evidence = trace(root, 'separate.trace');
  const host = (cwd) => spawnSync(process.execPath, [hb, 'apply', '--project', cwd], {
    cwd, encoding: 'utf8', env: { ...process.env, ...evidence.env, HB_ACTOR: undefined }, windowsHide: true,
  });
  // hb apply is supported from the primary checkout of a separate Git directory: routing passes and the manifest stops it.
  const fromPrimary = host(project);
  assert.equal(fromPrimary.status, 1, fromPrimary.stderr);
  assert.doesNotMatch(fromPrimary.stderr, /routing refused/);
  assert.match(fromPrimary.stderr, /a policy component is required/);
  const contacted = evidence.contacts().length;
  const assertUnknownRoute = (result) => {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /workflowRemote routing refused: .*linked worktree.*--separate-git-dir/);
    assert.match(result.stderr, /^Run hb from the primary checkout\.$/m);
  };
  assertUnknownRoute(host(linked));
  assertUnknownRoute(run(linked, ['list'], { env: evidence.env }));
  withLegacyWorktreeListing(() => {
    const unknown = run(linked, ['list'], { env: evidence.env });
    assert.equal(unknown.status, 1, unknown.stderr);
    assert.match(unknown.stderr, /the primary checkout could not be identified/);
  });

  const { workflowRemote, ...defaultManifest } = manifest;
  writeJsonFile(project, 'hornbook.json', defaultManifest);
  writeJsonFile(linked, 'hornbook.json', manifest);
  assertUnknownRoute(run(linked, ['list'], { env: evidence.env }));
  assert.equal(evidence.contacts().length, contacted);

  const created = init(clone(root, publicRepo, 'donor'));
  const nested = path.join(project, 'nested');
  git(project, 'worktree', 'add', '-q', '--detach', nested, 'HEAD');
  writeJsonFile(nested, 'hornbook.json', manifest);
  assert.equal(task(nested, ['list', '--json']).ledger, created.ledger);
  assert.equal(fs.existsSync(path.join(project, 'backlog')), false);

  assert.equal(task(project, ['init', '--adopt', '--json']).ledger, created.ledger);
  assert.throws(() => git(project, 'config', '--local', '--get', 'core.worktree'), { status: 1 });
  let identityChecks = 0;
  const originList = interceptGit((args) => {
    if (args.includes('--git-common-dir')) identityChecks++;
  }, () => task(linked, ['list', '--json']));
  assert.equal(originList.ledger, created.ledger);
  assert.equal(identityChecks, 0);

  writeJsonFile(project, 'hornbook.json', manifest);
  assert.match(run(linked, ['list']).stderr, /hb\/backlog does not exist on hb-private/);
  git(project, 'config', '--local', 'core.worktree', project);
  const split = run(linked, ['list'], { env: evidence.env });
  assert.match(split.stderr, /hb\/backlog does not exist on hb-private/);
  assert.match(withLegacyWorktreeListing(() => run(linked, ['list'])).stderr, /hb\/backlog does not exist on hb-private/);
  writeJsonFile(project, 'hornbook.json', defaultManifest);
  assert.equal(task(linked, ['list', '--json']).ledger, created.ledger);
  assert.equal(withLegacyWorktreeListing(() => task(linked, ['list', '--json'])).ledger, created.ledger);

  git(project, 'config', '--local', 'core.worktree', linked);
  assert.match(run(linked, ['list']).stderr, /the primary checkout could not be identified/);
  assert.match(withLegacyWorktreeListing(() => run(linked, ['list'])).stderr, /the primary checkout could not be identified/);
});

test('a sibling worktree finds the primary checkout enclosing its separate Git directory', () => {
  const { root, project, publicRepo } = fixture();
  const { workflowRemote, ...defaultManifest } = manifest;
  writeJsonFile(project, 'hornbook.json', defaultManifest);
  git(project, 'init', '-q', '--separate-git-dir', path.join(project, 'git-data'));
  const linked = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  const { ledger } = init(clone(root, publicRepo, 'donor'));
  assert.equal(task(linked, ['list', '--json']).ledger, ledger);
  assert.equal(fs.existsSync(path.join(project, 'backlog')), false);
});

test('a primary checkout can use a separate Git directory ending in a space', { skip: process.platform === 'win32' }, () => {
  const { root, project, privateRepo } = fixture();
  git(project, 'init', '-q', '--separate-git-dir', path.join(root, 'git-data '));
  const { ledger } = init(project);
  assert.equal(ledgerTip(privateRepo), ledger);
});

test('a linked worktree with a symlinked Git directory still uses the primary manifest', () => {
  const { root, project, publicRepo, privateRepo } = fixture();
  const linked = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  const pointer = path.join(linked, '.git');
  const admin = git(linked, 'rev-parse', '--absolute-git-dir');
  fs.renameSync(pointer, path.join(linked, 'original-git-pointer'));
  // A Git that fails here names its cause at the end of the refusal, and one that was ended names the signal.
  fs.writeFileSync(pointer, 'gitdir: gone\n');
  const cause = ledgerGit(linked, ['rev-parse', '--show-toplevel', '--absolute-git-dir'], { allowFail: true }).err.trim().split(/\r?\n/).at(-1);
  assert.match(cause, /^fatal: \S/);
  assert.ok(run(linked, ['list']).stderr.trimEnd().endsWith(`checkout root could not be identified: ${cause}`), cause);
  const ended = () => ledgerGit(linked, ['rev-parse'], { allowFail: true, ended: true });
  setGitSpawn({ spawn: () => ({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }) });
  try { assert.throws(() => workflowConfig(linked, ledgerGit), { message: new RegExp(`checkout root could not be identified: ${ended().ended}$`) }); } finally { setGitSpawn(); }
  // DH-3105: Git names a folder of another owner first and the command that settles it last, so all it said is shown, and
  // the signal that ended it after that.
  const owner = "fatal: detected dubious ownership in repository at '/shop'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /shop";
  for (const [signal, more] of [[null, ''], ['SIGKILL', '\nGit was ended by signal SIGKILL']]) {
    setGitSpawn({ spawn: () => ({ status: signal ? null : 128, signal, stdout: '', stderr: `${owner}\n` }) });
    try { assert.throws(() => workflowConfig(linked, ledgerGit), { message: `workflowRemote routing refused: the checkout root could not be identified: ${owner}${more}` }); } finally { setGitSpawn(); }
  }
  fs.unlinkSync(pointer);
  fs.symlinkSync(admin, pointer, 'junction');
  writeJsonFile(linked, 'hornbook.json', { ...manifest, workflowRemote: 'origin' });
  // Some Git for Windows versions reject a junction in place of a gitfile.
  const probe = spawnSync('git', ['rev-parse', '--show-toplevel', '--absolute-git-dir'],
    { cwd: linked, encoding: 'utf8', windowsHide: true });
  if (probe.status !== 0) {
    assert.equal(probe.status, 128, probe.stderr);
    const refsBefore = [publicRepo, privateRepo].map((repo) => git(repo, 'for-each-ref'));
    const result = run(linked, ['init', '--prefix', 'DH'], COORD);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /checkout root could not be identified/);
    assert.deepEqual([publicRepo, privateRepo].map((repo) => git(repo, 'for-each-ref')), refsBefore);
    fs.unlinkSync(pointer);
    fs.renameSync(path.join(linked, 'original-git-pointer'), pointer);
  }
  const { ledger } = init(linked);
  absent(publicRepo, LEDGER);
  assert.equal(ledgerTip(privateRepo), ledger);
});

test('non-object manifest roots refuse ledger writes', () => {
  const { project, remote } = makeProject();
  init(project);
  const before = ledgerTip(remote);
  for (const value of [null, [], 'origin', 42, true]) {
    writeJsonFile(project, 'hornbook.json', value);
    const result = run(project, ['new', 'Refused task'], COORD);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /workflowRemote routing refused.*hornbook\.json.*JSON object/);
    assert.equal(ledgerTip(remote), before);
  }
});

test('ambiguous SSH paths are refused before invoking the transport', () => {
  const { project } = fixture();
  let contacted = false;
  setGitSpawn({ spawn(command, args, options) {
    if (args[0] === 'fetch') {
      contacted = true;
      return { status: 1, stdout: '', stderr: 'fixture stops before transport' };
    }
    return spawnSync(command, args, { ...options, windowsHide: true });
  } });
  try {
    for (const [fetch, push] of [
      ['ssh://fixture.invalid/team/repo.git', 'ssh://fixture.invalid/team/links/../repo.git'],
      ['ssh://fixture.invalid/team/repo.git', 'ssh://fixture.invalid/team/links/%2e%2e/repo.git'],
      ['fixture.invalid:/team/links/../repo.git', 'fixture.invalid:/team/links/../repo.git'],
      ['ssh://fixture.invalid/team/repo.git', 'ssh://fixture.invalid/team/repo.git#'],
      ['ssh://fixture.invalid/team/repo.git', 'ssh://fixture.invalid/team/repo.git?'],
    ]) {
      git(project, 'remote', 'set-url', REMOTE, fetch);
      git(project, 'config', `remote.${REMOTE}.pushurl`, push);
      const refused = run(project, ['list']);
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /routing refused: an SSH Git endpoint has an ambiguous path/);
      assert.equal(contacted, false);
    }
  } finally { setGitSpawn(); }
});

for (const [label, scp, ssh] of [
  ['expanded IPv6', 'git@[2001:0db8:1:2:3:4:5:6]:/repo.git', 'ssh://git@[2001:db8:1:2:3:4:5:6]/repo.git'],
  ['compressed IPv6', 'git@[2001:db8::1]:/repo.git', 'ssh://git@[2001:db8::1]/repo.git'],
  ['literal percent escape', 'git@fixture.invalid:/repo%2Fone.git', 'ssh://git@fixture.invalid/repo%252Fone.git'],
]) {
  test(`the route rejects equivalent SSH endpoints with ${label}`, () => {
    const { project } = fixture();
    git(project, 'remote', 'set-url', 'origin', ssh);
    git(project, 'remote', 'set-url', REMOTE, scp);
    let contacted = false;
    setGitSpawn({ spawn(command, args, options) {
      if (['fetch', 'push', 'ls-remote'].includes(args[0])) {
        contacted = true;
        return { status: 1, stdout: '', stderr: 'fixture stops before transport' };
      }
      return spawnSync(command, args, { ...options, windowsHide: true });
    } });
    try {
      const result = run(project, ['init', '--prefix', 'DH'], COORD);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /routing refused.*distinct from origin/);
      assert.equal(contacted, false);
    } finally { setGitSpawn(); }
  });
}

test('landed suppresses URL tracing for both public reachability requests in split mode', () => {
  const { project } = fixture();
  const commit = git(project, 'rev-parse', 'HEAD');
  const placeholder = 'placeholder-public-password';
  git(project, 'remote', 'set-url', 'origin', `https://git:${placeholder}@example.invalid/public.git`);
  const inherited = { GIT_TRACE: '1', GIT_TRACE_CURL: '1', GIT_CURL_VERBOSE: '1', GIT_TRACE2_EVENT: '1' };
  const requests = [];
  setGitSpawn({ spawn(command, args, options) {
    if (args.includes('origin') && ['ls-remote', 'fetch'].includes(args[0])) {
      requests.push([args[0], ...Object.keys(inherited).map((key) => options.env[key])]);
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${commit}\trefs/heads/main\n` };
      return { status: 1, stderr: `fixture transport error with ${placeholder}` };
    }
    return spawnSync(command, args, { ...options, windowsHide: true });
  } });
  try {
    const result = run(project, ['landed', 'DH-1', '--on', 'main', '--commit', commit, '--channel', 'fixture', '--dry-run'], { ...COORD, env: inherited });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /check origin access/);
    assert.ok(!result.stderr.includes(placeholder));
    assert.deepEqual(requests, [
      ['ls-remote', '0', '0', undefined, '0'],
      ['fetch', '0', '0', undefined, '0'],
    ]);
  } finally { setGitSpawn(); }
});

test('a local URL containing a parent segment cannot bypass repository identity checks', () => {
  const { root, project, privateRepo } = fixture();
  const dir = path.join(root, 'parent');
  fs.mkdirSync(path.join(dir, 'child'), { recursive: true });
  fs.symlinkSync(path.join(dir, 'child'), path.join(root, 'link'), 'junction');
  git(root, 'init', '-q', '--bare', path.join(dir, 'private.git'));
  git(project, 'remote', 'set-url', 'origin', `${root}/link/../private.git`);
  git(project, 'remote', 'set-url', REMOTE, path.join(dir, 'private.git'));
  const evidence = trace(root, 'parent.trace');
  assert.match(run(project, ['init', '--prefix', 'DH'], { ...COORD, env: evidence.env }).stderr, /workflowRemote routing refused/);
  assert.deepEqual(evidence.contacts(), []);
  absent(privateRepo, LEDGER);
  absent(path.join(dir, 'private.git'), LEDGER);
});

test('save refuses before reading a private backlog checkout with the origin route selected', () => {
  const { root, project, publicRepo } = fixture();
  init(project);
  addTask(project);
  const { workflowRemote, ...defaultManifest } = manifest;
  writeJsonFile(project, 'hornbook.json', defaultManifest);
  const evidence = trace(root, 'checkout-route.trace');
  const result = run(project, ['save', 'DH-1'], { ...COORD, env: evidence.env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /backlog\/ is checked out for a different ledger route/);
  assert.deepEqual(evidence.contacts(), []);
  absent(publicRepo, LEDGER);
});

test('a bound HTTPS operation overrides inherited redirects and keeps URL credentials out of Trace2', () => {
  const { root, project } = fixture();
  const placeholder = 'placeholder-fixture-password';
  const url = `https://git:${placeholder}@example.invalid/team/private.git`;
  git(project, 'remote', 'set-url', REMOTE, url);
  const traceFile = path.join(root, 'events.json');
  const env = {
    GIT_CONFIG_PARAMETERS: `'http.${url}.followRedirects=true'`,
    GIT_TRACE2_EVENT: traceFile,
    GIT_TRACE2_CONFIG_PARAMS: 'http.*,url.*',
  };
  let redirectSetting;
  setGitSpawn({ spawn(command, args, options) {
    if (args[0] !== 'fetch') return spawnSync(command, args, { ...options, windowsHide: true });
    // Query the exact Git configuration of the bound invocation without contacting a hosted repository.
    const query = spawnSync(command, ['config', '--get-urlmatch', 'http.followRedirects', url], { ...options, windowsHide: true });
    redirectSetting = query.stdout.trim();
    return { status: 1, stdout: '', stderr: 'fixture stops before transport' };
  } });
  try { assert.equal(run(project, ['list'], { env }).status, 1); }
  finally { setGitSpawn(); }
  const credentialTraced = fs.existsSync(traceFile) && fs.readFileSync(traceFile, 'utf8').includes(placeholder);
  assert.deepEqual({ redirectSetting, credentialTraced }, { redirectSetting: 'false', credentialTraced: false });
});
