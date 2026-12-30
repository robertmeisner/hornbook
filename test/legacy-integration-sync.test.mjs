// DH-888: scripts/sync-legacy-integration.mjs compares origin's integration and legacyIntegration heads and, with --apply,
// moves the lagging branch by an ordinary push. Each case runs the script as a process in a clone with a local bare origin.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { targetLock } from '../src/integrate.mjs';
import { clone, fixtures, git, snapshot, task } from './backlog-helpers.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/sync-legacy-integration.mjs');
const COORD = 'claude:coord';
const MAIN = 'main';
const LEGACY = 'hb/task/DH-2';
const allow = (...entries) => `${JSON.stringify({ integration: { allow: entries } }, null, 2)}\n`;
const COORD_BOTH = allow({ target: MAIN, actors: [COORD] }, { target: LEGACY, actors: [COORD] });

// Both branches at one commit that names COORD in integration.allow; the ledger has legacyIntegration set.
const drainProject = () => snapshot('legacy sync', () => {
  const p = fixtures.tasks(2);
  fs.writeFileSync(path.join(p.project, 'harness.json'), COORD_BOTH);
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'integration.allow');
  git(p.project, 'push', '-q', 'origin', MAIN, `HEAD:refs/heads/${LEGACY}`);
  task(p.project, ['set', 'legacyIntegration', LEGACY], { as: 'human:robert' });
  return p;
});

const tip = (remote, branch) => git(remote, 'rev-parse', `refs/heads/${branch}`);
// A commit on top of `branch` made inside the bare remote, as another landing would leave it.
const commitOn = (remote, branch, message) => {
  const parent = tip(remote, branch);
  const commit = git(remote, '-c', 'user.name=other', '-c', 'user.email=other@example.com', 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message);
  git(remote, 'update-ref', `refs/heads/${branch}`, commit);
  return commit;
};
const originRefs = (remote) => git(remote, 'for-each-ref', '--format=%(refname) %(objectname)');
// Fetch bookkeeping: the tracking refs, origin/main with them (DH-3116), and hb's private fetch copy under refs/hb/fetched/
// (DH-1864) move on every ledger fetch.
const localRefs = (project) => git(project, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => !l.startsWith('refs/remotes/origin/hb/') && !l.startsWith(`refs/remotes/origin/${MAIN} `) && !l.startsWith('refs/hb/fetched/')).join('\n');
const lockDirOf = (project) => path.dirname(targetLock(project, MAIN));

const sync = (project, args = []) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: project, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '', HB_SESSION: '' }, windowsHide: true });
  return { status: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
};
const apply = (project, actor = COORD) => sync(project, ['--apply', '--as', actor]);

const hook = (remote, name, body) => {
  const file = path.join(remote, 'hooks', name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(file, 0o755);
};
// Runs `body` once per push of `branch`, with $new the pushed head.
const onPush = (remote, name, branch, body) => hook(remote, name, `while read old new ref; do\n  [ "$ref" = "refs/heads/${branch}" ] || continue\n${body}\ndone`);
const count = (remote, file) => (fs.existsSync(path.join(remote, file)) ? fs.readFileSync(path.join(remote, file), 'utf8').split('\n').filter(Boolean).length : 0);

test('without --apply it prints the heads and the plan and changes no ref and takes no lock', () => {
  const plans = [
    ['equal', (r) => r, /plan: equal/, 0],
    ['main ahead', (r) => commitOn(r, MAIN, 'ahead'), new RegExp(`plan: fast-forward ${LEGACY} from `), 1],
    ['legacy ahead', (r) => commitOn(r, LEGACY, 'ahead'), /plan: fast-forward main from /, 1],
    ['divergent', (r) => { commitOn(r, MAIN, 'a'); commitOn(r, LEGACY, 'b'); }, /^plan: divergent.*\nfinal state: unequal; plan only, nothing was changed$/m, 1],
  ];
  for (const [name, setup, plan, status] of plans) {
    const { project, remote } = drainProject();
    setup(remote);
    const originBefore = originRefs(remote), localBefore = localRefs(project);
    const r = sync(project);
    assert.equal(r.status, status, `${name}: ${r.all}`);
    assert.match(r.all, plan, name);
    assert.doesNotMatch(r.all, /stopped:/, `${name}: a plan is not a stop`);
    assert.ok(r.out.includes(tip(remote, MAIN)) && r.out.includes(tip(remote, LEGACY)), `${name}: both heads are printed`);
    assert.equal(originRefs(remote), originBefore, `${name}: origin`);
    assert.equal(localRefs(project), localBefore, `${name}: local refs outside the fetched ones`);
    assert.ok(!fs.existsSync(lockDirOf(project)), `${name}: no lock`);
  }
});

test('--apply makes equal heads a no-op', () => {
  const { project, remote } = drainProject();
  const before = originRefs(remote);
  const r = apply(project);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /final state: equal/);
  assert.doesNotMatch(r.out, /moved /);
  assert.equal(originRefs(remote), before);
  assert.deepEqual(fs.readdirSync(lockDirOf(project)), [], 'both locks are released');
});

test('--apply fast-forwards the lagging branch in either direction and ends on a fresh equal comparison', () => {
  for (const [lead, lag] of [[MAIN, LEGACY], [LEGACY, MAIN]]) {
    const { project, remote } = drainProject();
    const before = tip(remote, lag);
    const head = commitOn(remote, lead, 'landing');
    const r = apply(project);
    assert.equal(r.status, 0, `${lead} ahead: ${r.all}`);
    assert.equal(tip(remote, lag), head, `${lead} ahead: ${lag} moved to the leading head`);
    assert.equal(tip(remote, lead), head);
    assert.match(r.out, new RegExp(`moved ${lag}: ${before} -> ${head}`));
    assert.match(r.out, /comparison 2 of 3: .*\n.*plan: equal\nfinal state: equal/s);
    git(remote, 'merge-base', '--is-ancestor', before, head); // throws unless the push was a fast-forward
    assert.deepEqual(fs.readdirSync(lockDirOf(project)), [], 'both locks are released');
  }
});

test('--apply needs --as, and no other argument is accepted', () => {
  const { project, remote } = drainProject();
  commitOn(remote, MAIN, 'ahead');
  const before = originRefs(remote);
  assert.match(sync(project, ['--apply']).err, /--apply needs --as/);
  assert.equal(sync(project, ['--apply']).status, 1);
  assert.match(sync(project, ['--force']).err, /usage:/);
  assert.equal(sync(project, ['--as']).status, 1);
  assert.equal(originRefs(remote), before);
});

test('--apply refuses an actor integration.allow does not name for the lagging branch', () => {
  const { project, remote } = drainProject();
  commitOn(remote, MAIN, 'ahead');
  const before = originRefs(remote);
  const r = apply(project, 'codex:unlisted');
  assert.equal(r.status, 1, r.all);
  assert.match(r.err, new RegExp(`codex:unlisted may not update ${LEGACY}: integration.allow does not name codex:unlisted for ${LEGACY}`));
  assert.equal(originRefs(remote), before);
});

test('--apply refuses while the target lock of either branch is held', () => {
  for (const held of [MAIN, LEGACY]) {
    const { project, remote } = drainProject();
    commitOn(remote, MAIN, 'ahead');
    const before = originRefs(remote);
    const file = targetLock(project, held);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() }));
    const r = apply(project);
    assert.equal(r.status, 1, `${held}: ${r.all}`);
    assert.match(r.err, /lock-held/, held);
    assert.equal(originRefs(remote), before, held);
    assert.deepEqual(fs.readdirSync(lockDirOf(project)), [path.basename(file)], `${held}: only the foreign lock is left`);
  }
});

test('a branch that moves after each push ends the run after three comparisons and two pushes', () => {
  // The hook advances main after each of the first `moves` pushes to the legacy branch.
  for (const [moves, status] of [[1, 0], [2, 1]]) {
    const { project, remote } = drainProject();
    commitOn(remote, MAIN, 'ahead');
    onPush(remote, 'post-receive', LEGACY, `  echo "$new" >> pushes\n  if [ "$(wc -l < pushes)" -le ${moves} ]; then\n    git update-ref refs/heads/${MAIN} "$(git -c user.name=hook -c user.email=hook@example.com commit-tree "${MAIN}^{tree}" -p ${MAIN} -m moved)"\n  fi`);
    const r = apply(project);
    assert.equal(r.status, status, `moves ${moves}: ${r.all}`);
    assert.equal(count(remote, 'pushes'), 2, `moves ${moves}: two pushes`);
    assert.equal((r.out.match(/^comparison /gm) ?? []).length, 3, `moves ${moves}: three comparisons`);
    if (status === 0) assert.equal(tip(remote, MAIN), tip(remote, LEGACY));
    else {
      assert.match(r.err, /still unequal after comparison 3/);
      assert.notEqual(tip(remote, MAIN), tip(remote, LEGACY));
    }
  }
});

test('--apply stops without a push on divergent heads', () => {
  const { project, remote } = drainProject();
  commitOn(remote, MAIN, 'a');
  commitOn(remote, LEGACY, 'b');
  const before = originRefs(remote);
  const r = apply(project);
  assert.equal(r.status, 1, r.all);
  assert.match(r.err, /have diverged/);
  assert.equal(originRefs(remote), before);
});

test('--apply stops without a push when a branch is missing on origin', () => {
  for (const missing of [MAIN, LEGACY]) {
    const { project, remote } = drainProject();
    commitOn(remote, missing === MAIN ? LEGACY : MAIN, 'ahead');
    git(remote, 'update-ref', '-d', `refs/heads/${missing}`);
    const before = originRefs(remote);
    const r = apply(project);
    assert.equal(r.status, 1, `${missing}: ${r.all}`);
    assert.match(r.err, new RegExp(`origin has no ${missing}`));
    assert.equal(originRefs(remote), before, missing);
  }
});

test('--apply stops without a push when origin or the ledger cannot be read', () => {
  const unreadable = [
    ['origin', (project) => git(project, 'remote', 'set-url', 'origin', path.join(project, 'no-such-remote.git')), /cannot read the ledger settings/],
    ['ledger', (project) => fs.rmSync(path.join(project, '.harness/bin/task.mjs')), /cannot read the ledger settings/],
  ];
  for (const [name, spoil, message] of unreadable) {
    const { project, remote } = drainProject();
    commitOn(remote, MAIN, 'ahead');
    const before = originRefs(remote);
    spoil(project);
    const r = apply(project);
    assert.equal(r.status, 1, `${name}: ${r.all}`);
    assert.match(r.err, message, name);
    assert.equal(originRefs(remote), before, name);
  }
});

test('--apply stops without a push when legacyIntegration is not set, with and without --apply', () => {
  const { project, remote } = fixtures.tasks(2);
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
  commitOn(remote, MAIN, 'ahead');
  const before = originRefs(remote);
  for (const args of [[], ['--apply', '--as', COORD]]) {
    const r = sync(project, args);
    assert.equal(r.status, 1, r.all);
    assert.match(r.err, /legacyIntegration is not set/);
  }
  assert.equal(originRefs(remote), before);
});

test('--apply stops when a setting changes from a second clone during the run', () => {
  const p = drainProject();
  const { project, remote, root } = p;
  const other = clone(root, remote, 'second');
  const head = commitOn(remote, MAIN, 'ahead');
  // A third branch level with the heads the first push leaves, so `hb task set integration` accepts it.
  git(remote, 'update-ref', 'refs/heads/third', head);
  onPush(remote, 'post-receive', LEGACY, `  [ -e ran ] && continue\n  : > ran\n  ( unset GIT_DIR; cd "${other}" && HB_FETCH_WINDOW=0 "${process.execPath}" .harness/bin/task.mjs set integration third --as human:robert >> hook.log 2>&1 )`);
  const r = apply(project);
  assert.equal(JSON.parse(git(remote, 'show', 'refs/heads/hb/backlog:hb.json')).integration, 'third', fs.existsSync(path.join(remote, 'hook.log')) ? fs.readFileSync(path.join(remote, 'hook.log'), 'utf8') : 'the hook did not run');
  assert.equal(r.status, 1, r.all);
  assert.match(r.err, /the settings changed during the run: integration main -> third/);
  assert.equal(tip(remote, LEGACY), head, 'the first push stands and no second one follows');
});

// Replaces the ledger's task script with one that logs each call to `task-calls` in the remote and reports `integration: third` from its second call on.
const replaceTaskScript = (project, remote) => {
  const file = path.join(project, '.harness/bin/task.mjs');
  const calls = JSON.stringify(path.join(remote, 'task-calls'));
  fs.rmSync(file);
  fs.writeFileSync(file, `import fs from 'node:fs';\nfs.appendFileSync(${calls}, 'call\\n');\nconst n = fs.readFileSync(${calls}, 'utf8').split('\\n').filter(Boolean).length;\nconsole.log(JSON.stringify({ settings: { integration: n < 2 ? ${JSON.stringify(MAIN)} : 'third', legacyIntegration: ${JSON.stringify(LEGACY)}, legacyRetiredHead: null } }));\n`);
};

test('--apply reads the settings again after both locks are held and stops before the first comparison when they differ', () => {
  const { project, remote } = drainProject();
  commitOn(remote, MAIN, 'ahead');
  replaceTaskScript(project, remote);
  const before = originRefs(remote);
  const r = apply(project);
  assert.equal(r.status, 1, r.all);
  assert.match(r.err, /the settings changed during the run: integration main -> third/);
  assert.doesNotMatch(r.all, /comparison 1/);
  assert.equal(count(remote, 'task-calls'), 2, 'one read before the locks, one after');
  assert.equal(originRefs(remote), before);
  assert.deepEqual(fs.readdirSync(lockDirOf(project)), [], 'both locks are released');
});

test('without --apply the settings are read once', () => {
  const { project, remote } = drainProject();
  replaceTaskScript(project, remote);
  const r = sync(project);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /plan: equal/);
  assert.equal(count(remote, 'task-calls'), 1);
});

// DH-890: a recorded retirement ends the helper before any comparison or push, in either mode and whether the heads
// are equal or not. The retirement is recorded from a second clone, on a release carrying the retirement reads.
const active = (project) => fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'hornbook-1.2.0' }));
const headOf = (project, branch) => git(project, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s/)[0];
const retire = (project, head) => {
  active(project);
  task(project, ['set', 'maxRunChars', '100'], { as: 'human:robert' }); // the first ledger write on the release the retirement needs
  task(project, ['set', 'legacyRetiredHead', head, '--min-release', 'hornbook-1.2.0'], { as: 'human:robert' });
};

test('a recorded retirement stops the helper before any comparison or push, with and without --apply', () => {
  for (const equal of [true, false]) {
    const p = drainProject();
    const { project, remote, root } = p;
    const other = clone(root, remote, 'retiring');
    const frozen = headOf(project, MAIN);
    retire(other, frozen);
    if (!equal) commitOn(remote, MAIN, 'moved after retirement');
    const originBefore = originRefs(remote), localBefore = localRefs(project);
    for (const args of [[], ['--apply', '--as', COORD]]) {
      const r = sync(project, args);
      assert.equal(r.status, 1, `${equal ? 'equal' : 'unequal'} ${args.join(' ') || 'plan'}: ${r.all}`);
      assert.match(r.err, /retired.*legacyRetiredHead|legacyRetiredHead.*retired/, r.all);
      assert.doesNotMatch(r.all, /comparison 1/, 'no comparison runs');
      assert.equal(originRefs(remote), originBefore, `${equal ? 'equal' : 'unequal'} ${args.join(' ')}: origin`);
      assert.equal(localRefs(project), localBefore, `${equal ? 'equal' : 'unequal'} ${args.join(' ')}: local refs outside the fetched ones`);
      assert.ok(!fs.existsSync(lockDirOf(project)), 'no lock is taken');
    }
  }
});

// DH-1023: --unless-retired turns a recorded retirement into a note and exit 0, so the release after-step continues;
// nothing is compared, pushed or locked. A run without the flag keeps the DH-890 refusal above.
test('--unless-retired notes a recorded retirement and exits 0, with and without --apply', () => {
  const p = drainProject();
  const { project, remote, root } = p;
  const other = clone(root, remote, 'retiring-flag');
  retire(other, headOf(project, MAIN));
  for (const equal of [true, false]) {
    if (!equal) commitOn(remote, MAIN, 'moved after retirement');
    const originBefore = originRefs(remote), localBefore = localRefs(project);
    for (const args of [['--unless-retired'], ['--apply', '--as', COORD, '--unless-retired']]) {
      const r = sync(project, args);
      const label = `${equal ? 'equal' : 'unequal'} ${args.join(' ')}`;
      assert.equal(r.status, 0, `${label}: ${r.all}`);
      assert.match(r.out, /note: the legacy branch is retired .*legacyRetiredHead/);
      assert.doesNotMatch(r.all, /comparison 1|plan:/, `${label}: no comparison runs`);
      assert.equal(originRefs(remote), originBefore, `${label}: origin`);
      assert.equal(localRefs(project), localBefore, `${label}: local refs outside the fetched ones`);
      assert.ok(!fs.existsSync(lockDirOf(project)), `${label}: no lock`);
    }
  }
});

// DH-890 decision S1: a release older than the retirement reads prints no legacyRetiredHead key, which is unreadable
// rather than "not retired", so the helper stops before it could move a frozen branch.
test('a settings read without the legacyRetiredHead key stops the helper as unreadable, with and without --apply', () => {
  const { project, remote } = drainProject();
  commitOn(remote, MAIN, 'ahead');
  fs.rmSync(path.join(project, '.harness/bin/task.mjs'));
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `console.log(JSON.stringify({ settings: { integration: ${JSON.stringify(MAIN)}, legacyIntegration: ${JSON.stringify(LEGACY)} } }));\n`);
  const before = originRefs(remote);
  for (const args of [[], ['--apply', '--as', COORD]]) {
    const r = sync(project, args);
    assert.equal(r.status, 1, `${args.join(' ') || 'plan'}: ${r.all}`);
    assert.match(r.err, /legacyRetiredHead/);
    assert.doesNotMatch(r.all, /comparison 1/);
    assert.equal(originRefs(remote), before);
  }
});

test('--apply stops after a push is refused and tries no second push', () => {
  const { project, remote } = drainProject();
  const head = commitOn(remote, MAIN, 'ahead');
  const legacyBefore = tip(remote, LEGACY);
  onPush(remote, 'pre-receive', LEGACY, '  echo "$new" >> attempts\n  exit 1');
  const r = apply(project);
  assert.equal(r.status, 1, r.all);
  assert.match(r.err, new RegExp(`push of ${head} to ${LEGACY} failed`));
  assert.equal(count(remote, 'attempts'), 1);
  assert.equal(tip(remote, LEGACY), legacyBefore);
});

test('--apply stops without a push while an integration is unfinished or a lane is open for either branch', () => {
  const stateDir = (project) => path.join(project, '.harness/integration');
  const cases = [
    ['an unfinished integration', (project) => ({ file: path.join(stateDir(project), 'run1.json'), json: { v: 1, task: 'DH-1', integration: MAIN, phase: 'running', run: 'run1' } }), /integration for DH-1 into main is unfinished/],
    ['a retryable refusal', (project) => ({ file: path.join(stateDir(project), 'run1.json'), json: { v: 1, task: 'DH-1', integration: LEGACY, phase: 'refused', refusal: { code: 'check-failed' } } }), /integration for DH-1 into hb\/task\/DH-2 is unfinished/],
    ['an open lane', (project) => ({ file: path.join(stateDir(project), 'lane/current.json'), json: { id: 'L1', integration: LEGACY, base: 'a'.repeat(40), steps: [] } }), /lane L1 for hb\/task\/DH-2 is open/],
  ];
  for (const [name, make, message] of cases) {
    const { project, remote } = drainProject();
    commitOn(remote, MAIN, 'ahead');
    const before = originRefs(remote);
    const { file, json } = make(project);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(json));
    const r = apply(project);
    assert.equal(r.status, 1, `${name}: ${r.all}`);
    assert.match(r.err, message, name);
    assert.equal(originRefs(remote), before, name);
    // The same work, finished, no longer blocks.
    fs.writeFileSync(file, JSON.stringify({ ...json, phase: 'done', recorded: new Date().toISOString(), refusal: null }));
    assert.equal(apply(project).status, 0, `${name}, once finished`);
  }
});
