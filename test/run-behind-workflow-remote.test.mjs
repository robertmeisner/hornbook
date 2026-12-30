// DH-2420: the launch's behind check compares this checkout with the integration branch of the workflow route. On a
// private route (workflowRemote) that is the route's tracking ref, not origin's main, which holds an older published
// release with history of its own until the owner publishes; on origin the check reads what it read before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { activation, groomCli } from './groom-preflight-fixture.mjs';
import { git, makeProject, refine, task, writeJsonFile } from './backlog-helpers.mjs';
import { runRoute } from '../src/task-branch.mjs';
import { releaseOrder } from '../src/changes.mjs';
// A namespace, so the reproduction reaches its assertions on code that lacks the new check.
import * as session from '../src/session.mjs';

const REMOTE = 'hb-private';
// This hb and the builder of every fixture release: the same identity, so the rule refuses another release (not 'newer').
const ME = { version: '1.0.0', fingerprint: 'fixture-hb' };

// Commits an activation of `release` on the checkout's current branch and returns its commit.
function activate(p, release) {
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release, builder: ME }));
  git(p, 'add', '.harness/active.json');
  git(p, 'commit', '-qm', `Activate ${release}`);
  return git(p, 'rev-parse', 'HEAD');
}

// A commit outside this checkout's history whose activation names `release`, as origin's published main is.
function unrelated(p, release) {
  const fed = (input, ...args) => execFileSync('git', args, { cwd: p, input, encoding: 'utf8', windowsHide: true }).trim();
  const blob = fed(JSON.stringify({ release, builder: ME }), 'hash-object', '-w', '--stdin');
  const harness = fed(`100644 blob ${blob}\tactive.json\n`, 'mktree');
  const tree = fed(`040000 tree ${harness}\t.harness\n`, 'mktree');
  return git(p, 'commit-tree', tree, '-m', `Publish ${release}`);
}

// The checkout on main holding release r1; with `routed`, a private remote named by workflowRemote.
function fixture({ routed }) {
  const { root, project: p } = makeProject();
  if (routed) {
    const privateRepo = path.join(root, 'private.git');
    git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
    git(p, 'remote', 'add', REMOTE, privateRepo);
    writeJsonFile(p, 'hornbook.json', { name: 'behind-fixture', version: '1.0.0', checks: 'none', workflowRemote: REMOTE });
  }
  const r1 = activate(p, 'r1');
  return { p, r1, route: runRoute(p) };
}

// The old launch rule, on the refs it reads: a release this checkout lacks, other than its own, not older than this hb.
const oldBehind = (p) => session.upstreamReleases(p, 'main').find((u) =>
  !u.contained && u.release !== 'r1' && releaseOrder(ME, u) !== 'newer')?.name ?? null;

test('private route admits: origin holds an older release with unrelated history, the private main this one', () => {
  const { p, r1, route } = fixture({ routed: true });
  assert.ok(route.key, 'the manifest selects the private route');
  git(p, 'update-ref', 'refs/remotes/origin/main', unrelated(p, 'r0'));
  git(p, 'update-ref', route.ref('main'), r1);
  const compared = session.upstreamReleases(p, 'main', route).map((u) => [u.name, u.release, u.contained]);
  assert.deepEqual(compared, [['main', 'r1', true], [`${REMOTE}/main`, 'r1', true]]);
  const check = session.integrationRelease(p, 'main', 'r1', ME, route);
  assert.equal(check.behind, null);
  assert.match(check.line, /^integration release: this checkout holds r1 and is not behind hb-private\/main \(r1 at [0-9a-f]{7,}\)$/);

  const preview = groomCli(p, 'r1', { privateRoute: true });
  git(p, 'push', '-q', REMOTE, 'main');
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'Private task'], { as: 'claude:coord' });
  git(p, 'checkout', '-qb', 'target');
  activation(p, 'private');
  git(p, 'push', '-q', REMOTE, 'target');
  git(p, 'push', '-q', 'origin', 'main:refs/heads/target');
  git(p, 'checkout', '-q', 'main');
  refine(p, 'DH-1', 'claude:coord', { integration: 'target' });
  const admitted = preview();
  git(p, 'checkout', '-qb', 'next');
  activation(p, 'r2');
  git(p, 'push', '-q', REMOTE, 'next:refs/heads/main');
  git(p, 'checkout', '-q', 'main');
  const behind = preview({ json: true, ok: false });
  assert.match(behind, /unmet: integration release: this checkout is behind hb-private\/main.*r2/);
  assert.match(admitted, /integration release: .*hb-private\/main/);
  assert.match(admitted, /groom source: hb-private\/target .*release private .*verified/);
});

test('private route behind: the private main is one activation ahead, and the refusal says where and what', () => {
  const { p, r1, route } = fixture({ routed: true });
  git(p, 'update-ref', 'refs/remotes/origin/main', unrelated(p, 'r0'));
  const r2 = activate(p, 'r2');
  git(p, 'reset', '-q', '--hard', r1);
  git(p, 'update-ref', route.ref('main'), r2);
  const ahead = session.upstreamReleases(p, 'main', route).find((u) => u.name === `${REMOTE}/main`);
  assert.deepEqual(ahead && [ahead.release, ahead.contained], ['r2', false], 'the private main is read and is ahead');
  const short = git(p, 'rev-parse', '--short', r2);
  const { behind, line } = session.integrationRelease(p, 'main', 'r1', ME, route);
  for (const part of [`${REMOTE}/main`, 'r1', 'r2', short]) assert.ok(behind?.includes(part), `${part} in: ${behind}`);
  assert.equal(line, `unmet: integration release: ${behind}`);
});

test('origin route: origin one activation ahead is refused naming origin/main, a checkout holding it is admitted', () => {
  const { p, r1, route } = fixture({ routed: false });
  assert.equal(route.alias, 'origin');
  const r2 = activate(p, 'r2');
  git(p, 'reset', '-q', '--hard', r1);
  git(p, 'update-ref', 'refs/remotes/origin/main', r2);
  const refused = session.integrationRelease(p, 'main', 'r1', ME, route);
  assert.equal(oldBehind(p), 'origin/main', 'the old check refuses the same refs');
  assert.match(refused.behind, new RegExp(`^this checkout is behind origin/main; it holds release r1, origin/main holds r2 at ${git(p, 'rev-parse', '--short', r2)}`));
  git(p, 'merge', '-q', '--ff-only', r2);
  assert.equal(oldBehind(p), null, 'the old check admits the checkout that holds it');
  const admitted = session.integrationRelease(p, 'main', 'r2', ME, route);
  assert.equal(admitted.behind, null);
  assert.match(admitted.line, /not behind origin\/main \(r2 at /);
});
