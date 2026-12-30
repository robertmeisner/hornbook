// DH-1075: turns a built single-remote fixture into a private workflow route. The private bare remote named by
// workflowRemote gets every branch (code, ledger and task branches); the public origin keeps its code only. The private
// main adds one commit whose manifest names the route; `allow: false` also drops integration.allow there, so only the
// public copy of the same branch keeps it. Helper module, not a test file.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './backlog-helpers.mjs';
import { runRoute } from '../src/task-branch.mjs';

export const PRIVATE = 'hb-private';

export function privateRoute(p, { allow = true } = {}) {
  const { root, remote: publicRepo, project } = p;
  const privateRepo = path.join(root, 'private.git');
  git(root, 'clone', '-q', '--bare', publicRepo, privateRepo);
  for (const dir of [privateRepo, publicRepo]) for (const key of ['maintenance.auto', 'receive.autoGc']) git(dir, 'config', key, 'false');
  for (const ref of git(publicRepo, 'for-each-ref', '--format=%(refname)', 'refs/heads/hb').split('\n').filter(Boolean)) git(publicRepo, 'update-ref', '-d', ref);
  // The origin ledger's checkout and tracking refs go; the private route keeps its own.
  if (fs.existsSync(path.join(project, 'backlog'))) git(project, 'worktree', 'remove', '--force', 'backlog');
  for (const ref of git(project, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/hb', 'refs/heads/hb/backlog').split('\n').filter(Boolean)) git(project, 'update-ref', '-d', ref);
  git(project, 'remote', 'add', PRIVATE, privateRepo);
  const file = path.join(project, 'harness.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!allow) delete manifest.integration?.allow;
  fs.writeFileSync(file, `${JSON.stringify({ ...manifest, workflowRemote: PRIVATE }, null, 2)}\n`);
  git(project, 'commit', '-qm', 'route to the private remote', 'harness.json');
  git(project, 'push', '-q', PRIVATE, 'main');
  const route = runRoute(project);
  if (!route.key) throw new Error('the manifest did not select the private route');
  return { ...p, publicRepo, privateRepo, route };
}

export const privateMain = (p) => git(p.privateRepo, 'rev-parse', 'refs/heads/main');
// Every Hornbook branch the public origin holds: none, on a private route.
export const publicHb = (p) => git(p.publicRepo, 'for-each-ref', '--format=%(refname)', 'refs/heads/hb');
