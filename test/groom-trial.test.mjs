// DH-2865: the writer of a refined task tries the change once in a throwaway copy and says in one `Trial:` line what it
// showed. The Git commands and the folder are taken from the draft prompt itself, so these cases run what the writer runs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const GUARD = path.join(root, 'components/hb-shell-guard/hooks/guard.mjs');

// The paragraphs of the draft node, from its id line to the next node, each on one line.
function draftParagraphs() {
  const text = fs.readFileSync(path.join(root, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\r\n/g, '\n');
  const from = text.indexOf('- id: draft\n');
  assert.ok(from >= 0, 'the draft node is in hornbook-groom.yaml');
  return text.slice(from, text.indexOf('- id: check-proposal\n', from)).split('\n\n').map((p) => p.replace(/\s+/g, ' ').trim());
}
function trialParagraph() {
  const found = draftParagraphs().filter((p) => p.includes('`Trial:`'));
  assert.equal(found.length, 1, 'one paragraph of the draft prompt asks for the trial');
  return found[0];
}

test('the draft prompt asks for one Trial line, bounds the trial and exempts only the copy from the ban on editing', () => {
  const trial = trialParagraph();
  const none = trial.split(/(?<=\.) /).find((s) => s.includes('`Trial: none (<why>)`')) ?? '';
  for (const reason of ['only reading', 'split', 'budget', 'copy cannot be made', 'files other than its own', 'installation', 'network', 'paid or model call', 'another platform', 'data you may not touch']) {
    assert.ok(none.includes(reason), `Trial: none names the reason: ${reason}`);
  }
  for (const rule of ['never a whole suite', 'no hb command that writes', '$ARTIFACTS_DIR/step-evidence/draft-r{{round}}/', 'a later round tries again only what its repair changed', 'no code of it goes into the Implementation Plan']) {
    assert.ok(trial.includes(rule), `the trial paragraph says: ${rule}`);
  }
  const bans = draftParagraphs().filter((p) => /do not edit the repository/i.test(p));
  assert.equal(bans.length, 1, 'one paragraph bans editing');
  assert.match(bans[0], /^Outside the trial copy, do not edit the repository or the backlog\/ folder\./);
});

test('the Git commands of the prompt make a copy at the worktree\'s commit from which nothing reaches the project', () => {
  const commands = [...trialParagraph().matchAll(/`(git [^`]*<copy>[^`]*)`/g)].map((m) => m[1]);
  assert.ok(commands.length, 'the prompt gives the Git commands of the copy');

  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  const [project, remote, worktree] = ['project', 'private.git', 'worktree'].map((n) => path.join(dir, n));
  const copy = path.join(dir, 'hb-trial-x').replaceAll('\\', '/');
  const args = (cwd, rest) => ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...rest];
  const git = (cwd, ...rest) => execFileSync('git', args(cwd, rest), { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
  git(dir, 'init', '-q', '--bare', remote);
  git(dir, 'init', '-q', '-b', 'main', project);
  git(project, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(project, 'worktree', 'add', '-q', '-b', 'task', worktree);
  git(project, 'commit', '-q', '--allow-empty', '-m', 'two');
  git(project, 'remote', 'add', 'private', remote);
  git(project, 'push', '-q', 'private', 'main');
  const state = () => ({
    status: git(worktree, 'status', '--porcelain'),
    refs: git(project, 'for-each-ref'),
    worktrees: git(project, 'worktree', 'list', '--porcelain'),
    remote: git(remote, 'for-each-ref'),
  });
  const before = state();
  const head = git(worktree, 'rev-parse', 'HEAD');
  assert.notEqual(head, git(project, 'rev-parse', 'main'), 'the worktree is behind main');

  // Run as given from the worktree; only <copy> is filled in.
  for (const command of commands) {
    execFileSync('git', command.split(' ').slice(1).map((a) => a.replace('<copy>', copy)), { cwd: worktree, windowsHide: true, stdio: 'pipe' });
  }
  assert.equal(git(copy, 'rev-parse', 'HEAD'), head, 'the copy holds the worktree\'s commit');
  fs.writeFileSync(path.join(copy, 'tried.txt'), 'x\n');
  git(copy, 'add', 'tried.txt');
  git(copy, 'commit', '-q', '-m', 'tried');
  for (const push of [['push'], ['push', 'origin', 'HEAD:refs/heads/reached'], ['push', 'private', 'HEAD:refs/heads/reached']]) {
    assert.notEqual(spawnSync('git', args(copy, push), { windowsHide: true }).status, 0, `git ${push.join(' ')} from the copy reaches nothing`);
  }
  assert.deepEqual(state(), before, 'the project is as it was');
});

test('hb\'s shell guard lets the writer delete the copy in the place the prompt names', () => {
  const expression = /`node -p "([^"`]+)"`/.exec(trialParagraph())?.[1];
  assert.ok(expression, 'the prompt says how to find the temporary folder');
  const temp = execFileSync(process.execPath, ['-p', expression], { encoding: 'utf8', windowsHide: true }).trim().replaceAll('\\', '/');
  const guard = (command) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8', windowsHide: true }).stdout;
  assert.equal(guard(`rm -rf "${temp}/hb-trial-x"`), '', 'the delete is allowed');
  assert.match(guard(`rm -rf "${temp}/trial-x"`), /"permissionDecision":"deny"/, 'the guard judged the command');
});
