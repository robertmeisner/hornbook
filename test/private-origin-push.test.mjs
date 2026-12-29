// DH-2683: on a private workflow route hb gives the public origin a push address that leads nowhere, so a hasty push
// publishes nothing. The real hb and Git run on one project, built once; the cases run in order, and each puts back
// what the next one needs. Git may use only the file transport here, so a push to hb's https address fails at once and
// asks no network.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './backlog-helpers.mjs';
import { useArchon } from './integrate-helpers.mjs';
import { configure, COORD, hb, ok, plainProject, publicPushes, publicRefs, REMOTE, saveSetup } from './private-project-fixture.mjs';

const OURS = /^https:\/\/[\w-]*owner-publishes-to-origin\.invalid\/\S+$/;
// The one line of the command that sets the address: where to push instead, and how the owner publishes.
const NOTICE = /^.*pushing to origin is now off.*git push hb-private.*git push "\$\(git remote get-url origin\)" <commit>:refs\/heads\/<branch>.*$/gm;

let s, applied, worktree;
const pushurl = () => spawnSync('git', ['config', '--get-all', 'remote.origin.pushurl'], { cwd: s.project, encoding: 'utf8', windowsHide: true }).stdout.trim();
const setPushurl = (url) => git(s.project, 'config', '--replace-all', 'remote.origin.pushurl', url);
const unset = () => { if (pushurl()) git(s.project, 'config', '--unset-all', 'remote.origin.pushurl'); };
const notices = (r) => `${r.stdout}\n${r.stderr}`.match(NOTICE)?.length ?? 0;
const originLine = () => hb(s, ['doctor', '--all']).stdout.split('\n').find((line) => line.startsWith('origin: '));
const manifest = () => path.join(s.project, 'hornbook.json');

before(() => {
  s = plainProject();
  useArchon({});
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  git(s.project, 'push', '-q', REMOTE, 'main');
  applied = ok(hb(s, ['apply', '--as', COORD]));
  saveSetup(s, applied.stdout, 'Set up Hornbook');
  worktree = path.join(s.root, 'wt');
  git(s.project, 'worktree', 'add', '-q', '-b', 'side', worktree, 'main');
  git(s.project, 'branch', '-q', '--set-upstream-to=origin/main', 'side');
});

test('a plain git push and git push origin main send nothing to the public repository, from a linked worktree too', () => {
  const refs = publicRefs(s);
  const env = { ...process.env, GIT_TRACE: s.trace, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' };
  const run = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env, windowsHide: true });
  const pushes = [[s.project, 'push'], [s.project, 'push', 'origin', 'main'], [worktree, '-c', 'push.default=upstream', 'push'], [worktree, 'push', 'origin', 'main']]
    .map(([cwd, ...args]) => run(cwd, ...args).status);
  assert.deepEqual(publicPushes(s), []);
  assert.ok(pushes.every((status) => status !== 0), `each push fails: ${pushes}`);
  assert.equal(publicRefs(s), refs);
  const fetched = run(s.project, 'fetch', 'origin');
  assert.equal(fetched.status, 0, fetched.stderr);
  // hb apply runs the local setup twice and says once that it set the address.
  assert.equal(notices(applied), 1, `${applied.stdout}\n${applied.stderr}`);
  assert.ok(!`${applied.stdout}${applied.stderr}`.includes(s.publicRepo), 'the address of origin is not shown');
});

test('doctor says for this clone whether a push to origin is off', () => {
  assert.match(originLine(), /^origin: pushing to origin is off in this clone/);
  unset();
  const open = originLine();
  assert.match(open, /^origin: pushing to origin is not off in this clone.*hb sync/);
  assert.ok(!open.includes(s.publicRepo));
  const synced = ok(hb(s, ['sync']));
  assert.match(pushurl(), OURS);
  assert.equal(notices(synced), 1, synced.stderr);
  JSON.parse(synced.stdout);
  assert.equal(notices(ok(hb(s, ['sync']))), 0, 'a sync that sets nothing says nothing');
  // An upgrade that finds nothing newer activates nothing, and still protects the clone.
  unset();
  const upgraded = ok(hb(s, ['upgrade', '--locked', '--no-probe', '--as', COORD]));
  assert.match(upgraded.stdout, /nothing newer/);
  assert.match(pushurl(), OURS);
  assert.equal(notices(upgraded), 1, upgraded.stderr);
});

test('a push address somebody else set stays, and hb takes its own away', () => {
  const ours = pushurl();
  assert.match(ours, OURS);
  const sync = () => hb(s, ['sync']);

  const foreign = path.join(s.root, 'elsewhere.git');
  setPushurl(foreign);
  ok(sync());
  assert.equal(pushurl(), foreign);
  const line = originLine();
  assert.match(line, /^origin: pushing to origin is not off in this clone.*its own push address/);
  assert.doesNotMatch(line, /hb sync|elsewhere/);

  // A manifest that cannot be read or is missing says nothing about the route.
  setPushurl(ours);
  const text = fs.readFileSync(manifest(), 'utf8');
  fs.writeFileSync(manifest(), '{ not JSON');
  sync();
  assert.equal(pushurl(), ours, 'invalid JSON');
  fs.rmSync(manifest());
  sync();
  assert.equal(pushurl(), ours, 'no manifest');
  fs.writeFileSync(manifest(), text);

  // A clone without the private remote, such as an outside contributor's, is left as it is.
  unset();
  git(s.project, 'remote', 'remove', REMOTE);
  ok(sync());
  assert.equal(pushurl(), '');
  assert.match(originLine(), /^origin: pushing to origin is not off in this clone.*private remote/);
  git(s.project, 'remote', 'add', REMOTE, s.privateRepo);
  setPushurl(ours);

  // The worktrees share the setting, so only the primary checkout's uninstall takes it away.
  ok(spawnHb(worktree, 'uninstall'));
  assert.equal(pushurl(), ours, 'uninstall in a linked worktree');

  // The project leaves the private route: hb apply takes the address away before it creates the ledger on origin.
  const { workflowRemote, ...rest } = JSON.parse(text);
  assert.equal(workflowRemote, REMOTE);
  fs.writeFileSync(manifest(), `${JSON.stringify(rest, null, 2)}\n`);
  git(s.project, 'worktree', 'move', 'backlog', path.join(s.root, 'backlog-aside'));
  fs.renameSync(path.join(s.publicRepo, 'hooks/pre-receive'), path.join(s.publicRepo, 'hooks/pre-receive.off'));
  ok(hb(s, ['apply', '--as', COORD]));
  assert.equal(pushurl(), '');
  assert.match(publicRefs(s), /^refs\/heads\/hb\/backlog /m);

  setPushurl(ours);
  ok(hb(s, ['uninstall']));
  assert.equal(pushurl(), '');
});

const spawnHb = (project, ...args) => hb({ ...s, project }, args);
