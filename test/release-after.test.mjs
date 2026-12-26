// DH-989: the stage of hb release after the push: the project's release.after commands, then hb task refresh for each claimed
// task with no live run. Disposable copies of the source checkout, each with a local bare origin; the upgrade is stubbed (it
// only edits docs/costs.md), so no Archon, network, real release or real push is involved. The ledger and the run list are
// read through io, except in the one test that stands a task script in for the checkout's own to prove the commands hb sends.
// The template (the source copied once, with its first commit) is built once and copied per test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after as afterAll, before } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { validate } from '../src/manifest.mjs';

const root = path.resolve(import.meta.dirname, '..');
const ACTOR = 'claude:test-coordinator';
let tmp, template, probe, hang, count = 0;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const read = (p, f) => fs.readFileSync(path.join(p, f), 'utf8');
const json = (p, f) => JSON.parse(read(p, f));
const put = (p, f, data) => { const file = path.join(p, f); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const writeJson = (p, f, data) => put(p, f, `${JSON.stringify(data, null, 2)}\n`);
const states = (steps) => steps.map((s) => [s.step, s.status]);
const PUSHED = [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'ok']];

// What a task script answers for `hb task refresh` of each task, and which tasks the brief lists as claimed.
const STAND_IN = `import fs from 'node:fs';
const args = process.argv.slice(2);
const id = args[1];
const say = (o) => console.log(JSON.stringify({ id, stage: 'IMPLEMENTING', integration: 'main', ...o }));
const refuse = (text) => { console.error(text); process.exit(1); };
if (args[0] === 'brief') console.log(JSON.stringify({ claims: ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-1'].map((task) => ({ task })) }));
else {
  fs.appendFileSync(process.env.HB_TEST_LOG, \`\${args.join(' ')}\\n\`);
  if (id === 'DH-1') say({ outcome: 'pushed', release: { from: 'hornbook-1.2.3', to: 'hornbook-1.2.4' } });
  else if (id === 'DH-2') refuse('merging origin/main into hb/task/DH-2 conflicts in src/a.mjs, src/b.mjs; nothing was pushed and hb/task/DH-2 is unchanged. Resolve it by hand:\\n  git merge');
  else if (id === 'DH-4') refuse('claude:other may not push hb/task/DH-4: only claude:x may. Run hb task refresh DH-4 --no-push; nothing was merged.');
  else if (id === 'DH-5') say({ outcome: 'no-op', release: 'hornbook-1.2.4' });
  else say({ outcome: 'ineligible', stage: 'IDEA' });
}
`;

before(() => {
  tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-release-after-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  // The command scripts live outside every checkout. probe appends what a post-release command sees, and what origin holds
  // at that moment, to a file; it exits with the code it is given. hang outlasts the limit.
  probe = path.join(tmp, 'probe.mjs');
  hang = path.join(tmp, 'hang.mjs');
  put(tmp, 'probe.mjs', `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const [file, label, code = '0'] = process.argv.slice(2);
const origin = execFileSync('git', ['ls-remote', '--heads', 'origin', 'main'], { encoding: 'utf8', windowsHide: true }).split(/\\s+/)[0];
const facts = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('HB_RELEASE')));
fs.appendFileSync(file, \`\${JSON.stringify({ label, origin, cwd: process.cwd(), ...facts })}\\n\`);
console.log(\`ran \${label}\`);
process.exit(Number(code));
`);
  put(tmp, 'hang.mjs', 'setTimeout(() => {}, 8000);\n');
  const work = path.join(tmp, 'template-work');
  fs.mkdirSync(work);
  for (const name of ['bin', 'src', 'components', 'profiles', 'model-sets', 'package.json']) fs.cpSync(path.join(root, name), path.join(work, name), { recursive: true });
  writeJson(work, 'harness.json', { name: 'hornbook', version: '1.2.3', integration: { allow: [{ target: 'main', actors: [ACTOR] }] }, release: { include: ['docs/costs.md'] }, components: {} });
  writeJson(work, '.harness/active.json', { release: 'hornbook-1.2.3' });
  put(work, '.harness/bin/task.mjs', STAND_IN);
  put(work, 'docs/costs.md', 'costs\n');
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'config', 'user.email', 't@t'); git(work, 'config', 'user.name', 't');
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'initial');
  const bare = path.join(tmp, 'template-origin.git');
  git(tmp, 'clone', '-q', '--bare', work, bare);
  git(work, 'remote', 'add', 'origin', bare);
  git(work, 'fetch', '-q', 'origin');
  template = { work, bare };
});
afterAll(() => removeFolder(tmp));

// A fresh copy of the template with its own bare origin; release is the one setting that changes what the release does.
function checkout(name, release = {}, extra = {}) {
  const p = path.join(tmp, `${name}-${++count}`), bare = `${p}-origin.git`;
  fs.cpSync(template.work, p, { recursive: true });
  fs.cpSync(template.bare, bare, { recursive: true });
  git(p, 'remote', 'set-url', 'origin', bare);
  const m = json(p, 'harness.json');
  writeJson(p, 'harness.json', { ...m, ...extra, release: { ...m.release, ...release } });
  git(p, 'commit', '-qam', 'release settings', '--allow-empty');
  git(p, 'push', '-q', 'origin', 'main');
  return { p, bare };
}

// The release function of this copy, with a stubbed upgrade and, by default, no claimed task. io merges over the defaults;
// ownClaims leaves the claims to the release's own reader, which asks the checkout's task script.
async function go(p, { ownClaims, io, ...opts } = {}) {
  const { release, formatRelease } = await import(pathToFileURL(path.join(p, 'src/release.mjs')).href);
  const upgrade = async (q) => { fs.appendFileSync(path.join(q, 'docs/costs.md'), 'released\n'); return { activated: true, release: 'hornbook-1.2.4', setup: { commands: [] } }; };
  const steps = await release(p, { actor: ACTOR, bump: 'patch', ...opts, io: { integration: () => 'main', upgrade, ...(ownClaims ? {} : { claims: () => [] }), ...io } });
  return { steps, text: formatRelease(steps) };
}
const logged = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

test('after the push each release.after command runs in order in the checkout with the release facts, one line each', async () => {
  const log = path.join(tmp, 'order.log');
  const after = [`node "${probe}" "${log}" first`, `node "${probe}" "${log}" second`];
  const { p, bare } = checkout('commands', { after });
  const { steps, text } = await go(p);
  assert.deepEqual(states(steps), [...PUSHED, ['after', 'ok'], ['after', 'ok']]);
  const sha = git(p, 'rev-parse', 'HEAD');
  assert.equal(git(bare, 'rev-parse', 'main'), sha);
  // origin held the release commit when each command ran, and each saw the same four facts in its environment.
  const seen = { origin: sha, cwd: fs.realpathSync(p), HB_RELEASE: 'hornbook-1.2.4', HB_RELEASE_COMMIT: sha, HB_RELEASE_BRANCH: 'main', HB_RELEASE_ACTOR: ACTOR };
  assert.deepEqual(logged(log), [{ label: 'first', ...seen }, { label: 'second', ...seen }]);
  const lines = text.split('\n');
  assert.equal(lines.length, 7);
  assert.match(lines[5], /^after: ok - node .*first \([\d.]+ s\)$/);
  assert.match(lines[6], /^after: ok - node .*second \([\d.]+ s\)$/);
});

test('the first command that exits non-zero or runs past its limit stops the list and the refresh; the pushed release stays', async () => {
  for (const [name, bad, extra, why] of [
    ['exit', (log) => `node "${probe}" "${log}" bad 3`, {}, /^exited 3 after [\d.]+ s; end of its output:\nran bad\nnot run: /],
    ['limit', () => `node "${hang}"`, { checkLimitSeconds: 1 }, /^ran past its limit of 1 s after [\d.]+ s; end of its output:\n\nnot run: /],
  ]) {
    const log = path.join(tmp, `${name}.log`);
    const never = `node "${probe}" "${log}" never`;
    const command = bad(log);
    const { p, bare } = checkout(name, { after: [`node "${probe}" "${log}" first`, command, never, `node "${probe}" "${log}" last`] }, extra);
    const refreshed = [];
    const { steps, text } = await go(p, { io: { claims: () => ['DH-1'], runs: () => [], refresh: (...call) => { refreshed.push(call); } } });
    assert.deepEqual(states(steps), [...PUSHED, ['after', 'ok'], ['after', 'failed']], name);
    const failed = steps.at(-1).detail;
    assert.ok(failed.startsWith(`${command} `), `${name}: names the failed command`);
    assert.match(failed.slice(command.length + 1), why);
    assert.ok(failed.includes(`not run: ${never}; node "${probe}" "${log}" last, and no claimed task branch was refreshed; the pushed release stays`), `${name}: names the commands not run`);
    assert.deepEqual(logged(log).map((l) => l.label), name === 'exit' ? ['first', 'bad'] : ['first']);
    assert.deepEqual(refreshed, [], `${name}: no refresh after a failed command`);
    assert.equal(git(bare, 'rev-parse', 'main'), git(p, 'rev-parse', 'HEAD'), `${name}: the pushed release stays`);
    assert.ok(text.includes(`\nafter: failed - ${command} `), `${name}: the report has the failed line`);
  }
});

test('each claimed task with no live run is refreshed once with the hb task refresh command, one line each, and the release does not fail', async () => {
  const { p } = checkout('refresh');
  const calls = path.join(tmp, 'refresh-calls.log');
  process.env.HB_TEST_LOG = calls;
  // The checkout's own default readers: the claims come from the brief of the stand-in task script, which lists DH-1 twice.
  const live = (task, status) => ({ id: `run-${task}`, workflow: 'hornbook-task', task, status, live: status === 'running' });
  const { steps, text } = await go(p, { ownClaims: true, io: { runs: () => [live('DH-3', 'running'), live('DH-4', 'completed')] } });
  delete process.env.HB_TEST_LOG;
  assert.deepEqual(states(steps), [...PUSHED, ['refresh', 'pushed'], ['refresh', 'conflict'], ['refresh', 'skipped'], ['refresh', 'refused'], ['refresh', 'no-op'], ['refresh', 'ineligible']]);
  assert.ok(!steps.some((s) => s.status === 'failed'), 'no refresh outcome fails the release, so the exit status stays 0');
  // DH-2980: the pump keeps the line under the task the step names.
  const conflicts = steps.filter((s) => s.needs);
  assert.deepEqual(conflicts.map((s) => [s.task, s.detail]), [['DH-2', `NEEDS COORDINATOR: ${conflicts[0]?.needs}`]]);
  // DH-3 has a live run: it is not refreshed. Every other claimed task is, once, in the claims' order, after the commands.
  assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), ['DH-1', 'DH-2', 'DH-4', 'DH-5', 'DH-6'].map((id) => `refresh ${id} --as ${ACTOR} --json`));
  const [, , , , , one, conflict, running, refused, noop, ineligible] = text.split('\n');
  assert.equal(one, 'refresh: pushed - DH-1 (IMPLEMENTING): hornbook-1.2.3 -> hornbook-1.2.4');
  assert.match(conflict, /^refresh: conflict - NEEDS COORDINATOR: DH-2 stays claimed .*: merging origin\/main into hb\/task\/DH-2 conflicts in src\/a\.mjs, src\/b\.mjs; hb task refresh DH-2 --as claude:test-coordinator prints the steps/);
  assert.match(running, /^refresh: skipped - DH-3: a run is live, so its branch was not refreshed; when the run ends, run hb task refresh DH-3 --as claude:test-coordinator$/);
  assert.match(refused, /^refresh: refused - DH-4: claude:other may not push hb\/task\/DH-4: only claude:x may/);
  assert.equal(noop, 'refresh: no-op - DH-5 (IMPLEMENTING): its branch already names the active release');
  assert.equal(ineligible, 'refresh: ineligible - DH-6 (IDEA)');
  assert.equal(text.split('\n').length, 11, 'one line for each of the six tasks');
  assert.ok(!text.includes('NEEDS COORDINATOR: DH-4'), 'only a conflict asks for the coordinator');
});

test('a claimed task whose newest build ended within a day with no recorded verdict is not refreshed, its result not yet published', async () => {
  const { p } = checkout('unpublished');
  const now = 1_800_000_000_000, hour = 3600000, refreshed = [];
  const run = (task, id, started, ended, status = 'completed') => ({ id, workflow: 'hornbook-task', task, status, live: false, started, ended });
  const runs = () => [
    run('DH-7', 'old-7', now - 5 * hour, now - 4 * hour), run('DH-7', 'new-7', now - 2 * hour, now - hour, 'failed'),
    run('DH-8', 'new-8', now - 2 * hour, now - hour), run('DH-9', 'new-9', now - 50 * hour, now - 49 * hour),
  ];
  const { steps, text } = await go(p, { io: { claims: () => ['DH-7', 'DH-8', 'DH-9'], runs, recorded: () => new Set(['old-7', 'new-8']), now: () => now, refresh: (_, id) => { refreshed.push(id); return { outcome: 'no-op', stage: 'REVIEW' }; } } });
  // DH-7's newest build has no verdict yet; DH-8's has one; DH-9's ended past the day in which hb pump records a run.
  assert.deepEqual(refreshed, ['DH-8', 'DH-9']);
  assert.deepEqual(states(steps), [...PUSHED, ['refresh', 'skipped'], ['refresh', 'no-op'], ['refresh', 'no-op']]);
  assert.equal(text.split('\n')[5], `refresh: skipped - DH-7: a run is live, so its branch was not refreshed; when the run ends, run hb task refresh DH-7 --as ${ACTOR}`);
});

test('a paused claimed task is not refreshed', async () => {
  const { p } = checkout('paused');
  const refreshed = [];
  const { steps, text } = await go(p, { io: { claims: () => ['DH-1', 'DH-2'], paused: () => ['DH-1'], runs: () => [], refresh: (_, id) => { refreshed.push(id); return { outcome: 'no-op', stage: 'IMPLEMENTING' }; } } });
  // DH-1 was paused to keep its branch as it is; DH-2 is refreshed as before.
  assert.deepEqual(refreshed, ['DH-2']);
  assert.deepEqual(states(steps), [...PUSHED, ['refresh', 'skipped'], ['refresh', 'no-op']]);
  assert.equal(text.split('\n')[5], `refresh: skipped - DH-1: it is paused, so its branch was left as it is; after it is resumed, run hb task refresh DH-1 --as ${ACTOR}`);
});

test('a claimed task with a paused run is not refreshed', async () => {
  const { p } = checkout('paused-run');
  const refreshed = [];
  const runs = () => [{ id: 'run-DH-1', workflow: 'hornbook-task', task: 'DH-1', status: 'paused', live: false, started: 1, ended: 1 }];
  const { steps, text } = await go(p, { io: { claims: () => ['DH-1', 'DH-2'], paused: () => [], runs, refresh: (_, id) => { refreshed.push(id); return { outcome: 'no-op', stage: 'IMPLEMENTING' }; } } });
  // The paused run resumes on DH-1's branch and publishes it when it ends; DH-2 has no run and is refreshed as before.
  assert.deepEqual(refreshed, ['DH-2']);
  assert.deepEqual(states(steps), [...PUSHED, ['refresh', 'skipped'], ['refresh', 'no-op']]);
  assert.equal(text.split('\n')[5], `refresh: skipped - DH-1: run run-DH-1 is paused, so its branch was left as it is; after the run is resumed and has ended, run hb task refresh DH-1 --as ${ACTOR}`);
});

test('an unreadable claim or run list skips every refresh, is reported in one line and does not fail the release', async () => {
  for (const [name, io] of [
    ['claims', { claims: () => { throw new Error('task brief: no backlog'); } }],
    ['runs', { claims: () => ['DH-1', 'DH-2'], runs: () => { throw new Error("Archon's run list for this project is incomplete"); } }],
  ]) {
    const { p } = checkout(name);
    const refreshed = [];
    const { steps, text } = await go(p, { io: { ...io, refresh: (...call) => { refreshed.push(call); } } });
    assert.deepEqual(states(steps), [...PUSHED, ['refresh', 'skipped']], name);
    assert.match(steps.at(-1).detail, /^the claimed tasks or the runs could not be read \((task brief: no backlog|Archon's run list for this project is incomplete)\); no task branch was refreshed\. Run hb task refresh <id> --as claude:test-coordinator for each claimed task with no live run$/);
    assert.deepEqual(refreshed, [], name);
    assert.equal(text.split('\n').length, 6);
  }
});

test('a release that stopped before the push runs neither release.after nor a refresh and says they are still to be run by hand', async () => {
  const log = path.join(tmp, 'stopped.log');
  const command = `node "${probe}" "${log}" never`;
  for (const [name, opts] of [['nopush', { push: false }], ['refused', {}]]) {
    const { p, bare } = checkout(name, { after: [command] });
    if (name === 'refused') fs.writeFileSync(path.join(bare, 'hooks/pre-receive'), '#!/bin/sh\necho no pushes today >&2\nexit 1\n', { mode: 0o755 });
    const refreshed = [];
    const { steps } = await go(p, { ...opts, io: { claims: () => ['DH-1', 'DH-2'], paused: () => [], runs: () => [], refresh: (...call) => { refreshed.push(call); } } });
    assert.deepEqual(states(steps), [...PUSHED.slice(0, 4), ['push', name === 'refused' ? 'failed' : 'skipped'], ['after', 'skipped']], name);
    assert.deepEqual(logged(log), [], `${name}: no command ran`);
    assert.deepEqual(refreshed, [], `${name}: no refresh ran`);
    const sha = git(p, 'rev-parse', 'HEAD');
    assert.equal(steps.at(-1).detail, `release.after and the refresh of claimed task branches need the push, so neither ran. After the push by hand, run them by hand:\nwith HB_RELEASE=hornbook-1.2.4 HB_RELEASE_COMMIT=${sha} HB_RELEASE_BRANCH=main HB_RELEASE_ACTOR=${ACTOR} set, in the checkout, in order:\n  ${command}\nhb task refresh <id> --as ${ACTOR} for each claimed task with no live run: DH-1, DH-2`, name);
  }
});

test('a release that stopped before the push leaves a paused task off the refresh list it prints and names it on its own line', async () => {
  const { p } = checkout('stopped-paused');
  const refreshed = [];
  const { steps } = await go(p, { push: false, io: { claims: () => ['DH-1', 'DH-2'], paused: () => ['DH-1'], runs: () => [], refresh: (...call) => { refreshed.push(call); } } });
  assert.deepEqual(states(steps), [...PUSHED.slice(0, 4), ['push', 'skipped'], ['after', 'skipped']]);
  assert.deepEqual(refreshed, [], 'no refresh ran');
  // DH-1 was paused to keep its branch as it is (DH-1639), so following the printed line must not move it.
  assert.deepEqual(steps.at(-1).detail.split('\n').slice(-2), [
    `hb task refresh <id> --as ${ACTOR} for each claimed task with no live run: DH-2`,
    `DH-1: it is paused, so its branch was left as it is; after it is resumed, run hb task refresh DH-1 --as ${ACTOR}`,
  ]);
  // An unread paused list names no task to refresh, as an unread claims list does.
  const { p: q } = checkout('stopped-paused-unread');
  const { steps: unread } = await go(q, { push: false, io: { claims: () => ['DH-1', 'DH-2'], paused: () => { throw new Error('task brief: no backlog'); }, runs: () => [], refresh: (...call) => { refreshed.push(call); } } });
  assert.deepEqual(refreshed, [], 'no refresh ran');
  assert.deepEqual(unread.at(-1).detail.split('\n').slice(-2), [
    `hb task refresh <id> --as ${ACTOR} for each claimed task with no live run`,
    'the paused tasks could not be read (task brief: no backlog); leave every paused task as it is until it is resumed',
  ]);
});

test('a release that stopped before the push says nothing more when no command is set and no task is claimed', async () => {
  const { p } = checkout('quiet');
  const { steps } = await go(p, { push: false });
  assert.deepEqual(states(steps), [...PUSHED.slice(0, 4), ['push', 'skipped']]);
});

test('a malformed release.after is refused with its key named', () => {
  const base = { name: 'hornbook', version: '1.0.0', components: {} };
  const refused = (after) => assert.throws(() => validate({ ...base, release: { after } }, 'harness.json'), /^Error: harness\.json: release\.after must be a nonempty array of nonempty command strings$/, JSON.stringify(after));
  for (const after of ['npm run mirror', {}, null, 3, [], [''], ['  '], [3], [null], ['ok', ''], ['ok', { run: 'x' }]]) refused(after);
  for (const after of [['npm run mirror'], ['node a.mjs', 'git status']]) assert.doesNotThrow(() => validate({ ...base, release: { after, checks: { a: 'npm test' } } }, 'harness.json'));
  assert.throws(() => validate({ ...base, release: { later: [] } }, 'harness.json'), /harness\.json: release\.later is not a setting; use release\.checks, release\.include or release\.after/);
});
