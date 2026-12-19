// The backlog's patch comparison (DH-1713): git's stable patch id of a..b outside backlog/. The diff goes through a
// temporary file, never a Node string, so no output buffer limits the size of a change that can be compared.
// Markdown files are diffed without context lines (DH-1781): one line is a paragraph there, so another task's edit to a
// neighbouring paragraph would otherwise make a clean merge differ from the reviewed patch. Other files keep git's context.
// `context` gives the earlier id, every file with git's context, which state.mjs samePatch also accepts as a match.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnGit } from './ledger.mjs';

const failed = (res) => ({
  value: null,
  keep: false,
  cause: (res.stderr ?? '').trim().replace(/\s*\n\s*/g, '; ') || res.error?.message || `git exit status ${res.status}`,
});

// { value: the id, or 'empty' for no change, or null when git cannot compute it; keep: whether the answer may be
// remembered; cause: git's error text for a null }. `env` is the git environment of the caller.
export function patchId(repo, a, b, env, context = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-patch-'));
  let fd = null;
  try {
    const file = path.join(dir, 'diff');
    const run = (args, stdin, stdout = 'pipe') => spawnGit(args, { cwd: repo, env, encoding: 'utf8', stdio: [stdin, stdout, 'pipe'], windowsHide: true }, { allowFail: true });
    const diff = run(['diff', '--no-color', '--binary', `--output=${file}`, a, b, '--', '.', ':(exclude)backlog', ...(context ? [] : [':(exclude,glob)**/*.md'])], 'ignore');
    if (diff.error || diff.status !== 0) return failed(diff);
    if (!context) {
      // The Markdown diff is appended to the same file; the stable id sums its files' ids, so their order does not matter.
      fd = fs.openSync(file, 'a');
      const md = run(['diff', '--no-color', '--binary', '-U0', a, b, '--', ':(glob)**/*.md', ':(exclude)backlog'], 'ignore', fd);
      fs.closeSync(fd);
      fd = null;
      if (md.error || md.status !== 0) return failed(md);
    }
    if (!fs.statSync(file).size) return { value: 'empty', keep: true };
    fd = fs.openSync(file, 'r');
    const res = run(['patch-id', '--stable'], fd);
    if (res.error || res.status !== 0) return failed(res);
    return { value: res.stdout.split(' ')[0] || 'empty', keep: true };
  } finally {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
