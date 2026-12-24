// Word-level merge for prose that keeps a whole paragraph on one line: two tasks that each change a few words of the same
// paragraph conflict line by line although their changes do not touch. Each conflict block is merged word by word with
// git merge-file; a block whose two sides changed the same words stays a conflict. The merge proves nothing about
// meaning (two changed words may stand next to each other), so a word-merged commit always goes to an independent recheck.
// The lane (src/lane.mjs, through src/wordmerge.mjs) and the hornbook-conflict prepare gate share this module and its
// prose-file rule (DH-1785). components/workflows/.shared/wordmerge.mjs and components/backlog/lib/wordmerge.mjs are
// byte-identical copies, because a gate cannot import src and hb's host files cannot import a workflow component.
// A test keeps them equal; edit both together. Node built-ins only.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Word-level merging is for prose only (Markdown and YAML): a word merge of code can compile and still be wrong.
// shortcut: the file kinds are fixed; make them a project setting when a project needs others.
export const PROSE = /\.(md|ya?ml)$/i;

const git = (cwd, args, input) => {
  const r = spawnSync('git', args, { cwd, input, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? r.error?.message ?? '' };
};

// One token per line, whitespace runs kept as tokens, so joining the merged tokens gives the exact text back.
const tokens = (text) => (text.match(/\s+|\S+/g) ?? []).map((t) => `${JSON.stringify(t)}\n`).join('');

// Merges three versions of a block of whole lines. Returns the merged text, or null when the two sides overlap.
export function mergeWords(ours, base, theirs) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-wordmerge-'));
  try {
    const files = [ours, base, theirs].map((text, n) => { const f = path.join(d, String(n)); fs.writeFileSync(f, tokens(text)); return f; });
    const r = git(undefined, ['merge-file', '-p', ...files]);
    if (r.status !== 0) return null;
    const text = r.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)).join('');
    // The sides are whole lines, so a merge that lost the final line end is not one this function vouches for.
    return text && !text.endsWith('\n') ? null : text;
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

// A conflict marker anywhere: a marker line, or a start or end marker inside a line (a merge driver may write one there).
const MARKER = /^(\|{7} |={7}$)|<{7} |>{7} /m;

// Rewrites one conflicted file of a merge in progress in `cwd`: every block the words allow is merged, every other
// block keeps its markers (with the base part). Returns how many blocks were merged and how many are left. A result that
// still holds a marker outside the blocks left is never written: the file stays as git left it, and it counts as left.
export function wordMergeFile(cwd, file) {
  // The conflict again from the index stages with git's built-in merge, never the file's configured merge driver, so
  // every block has its markers on lines of their own. An add/add conflict has no base stage: its base is empty.
  // shortcut: the stages are written without the file's checkout filters or line-end conversion; add them if a prose file needs them.
  const stage = (n) => git(cwd, ['rev-parse', '-q', '--verify', `:${n}:${file}`]).stdout.trim();
  const [base, ours, theirs] = [1, 2, 3].map(stage);
  const empty = base ? null : git(cwd, ['hash-object', '-w', '-t', 'blob', '--stdin'], '').stdout.trim();
  const marked = ours && theirs && (base || empty)
    ? git(cwd, ['merge-file', '--object-id', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs', ours, base || empty, theirs])
    : { status: -1, stderr: `${file} lacks one side in the index` };
  // A git that broke off has no status (a signal) or an error status with no conflict block; its output is no merge (DH-2771).
  const shown = marked.status === 0 || (marked.status > 0 && marked.status < 128 && /^<{7} ours/m.test(marked.stdout));
  if (!shown) return { merged: 0, left: 1, note: `git cannot show the conflict with its base: ${marked.stderr.trim() || `git merge-file broke off (exit status ${marked.status ?? 'none'})`}` };
  const full = path.join(cwd, file);
  fs.writeFileSync(full, marked.stdout);
  const lines = marked.stdout.split('\n');
  const out = [], kept = [];
  let merged = 0, left = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('<<<<<<< ')) { out.push(lines[i]); continue; }
    const b = lines.findIndex((l, k) => k > i && l.startsWith('||||||| '));
    const m = lines.findIndex((l, k) => k > b && l === '=======');
    const e = lines.findIndex((l, k) => k > m && l.startsWith('>>>>>>> '));
    if (!(b > i && m > b && e > m)) return { merged: 0, left: 1, note: `malformed conflict block at line ${i + 1}` };
    const part = (from, to) => lines.slice(from, to).map((l) => `${l}\n`).join('');
    const text = mergeWords(part(i + 1, b), part(b + 1, m), part(m + 1, e));
    if (text === null) { out.push(...lines.slice(i, e + 1)); left++; kept.push(lines.slice(i, e + 1).join('\n')); } else { out.push(...(text ? text.slice(0, -1).split('\n') : [])); merged++; }
    i = e;
  }
  const result = out.join('\n');
  if (MARKER.test(kept.reduce((t, block) => t.replace(block, ''), result))) {
    return { merged: 0, left: left + 1, note: 'a conflict marker is left after the word merge, so the file stays as git left it' };
  }
  fs.writeFileSync(full, result);
  return { merged, left };
}
