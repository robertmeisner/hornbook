// Word-level merge for prose that keeps a whole paragraph on one line: two tasks that each change a few words of the same
// paragraph conflict line by line although their changes do not touch. Each conflict block is merged word by word with
// git merge-file; a block whose two sides changed the same words stays a conflict. The merge proves nothing about
// meaning (two changed words may stand next to each other), so a word-merged commit always goes to an independent recheck.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, run } from './util.mjs';

// One token per line, whitespace runs kept as tokens, so joining the merged tokens gives the exact text back.
const tokens = (text) => (text.match(/\s+|\S+/g) ?? []).map((t) => `${JSON.stringify(t)}\n`).join('');

// Merges three versions of a block of whole lines. Returns the merged text, or null when the two sides overlap.
export function mergeWords(ours, base, theirs) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-wordmerge-'));
  try {
    const files = [ours, base, theirs].map((text, n) => { const f = path.join(d, String(n)); fs.writeFileSync(f, tokens(text)); return f; });
    const r = spawnSync('git', ['merge-file', '-p', ...files], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 });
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
  const stage = (n) => git(cwd, 'rev-parse', '-q', '--verify', `:${n}:${file}`).stdout.trim();
  const [base, ours, theirs] = [1, 2, 3].map(stage);
  const empty = base ? null : run('git', ['hash-object', '-w', '-t', 'blob', '--stdin'], { cwd, input: '', allowFail: true }).stdout.trim();
  const marked = ours && theirs && (base || empty)
    ? git(cwd, 'merge-file', '--object-id', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs', ours, base || empty, theirs)
    : { status: -1, stderr: `${file} lacks one side in the index` };
  if (!(marked.status >= 0 && marked.status < 128)) return { merged: 0, left: 1, note: `git cannot show the conflict with its base: ${marked.stderr.trim()}` };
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

const words = (s) => s.trim().split(/\s+/);

// The changed runs between two word lists (longest common subsequence), each with a few words of context.
function wordDiff(a, b) {
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const runs = [];
  let i = 0, j = 0, cur = null;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { cur = null; i++; j++; continue; }
    if (!cur) { cur = { before: b.slice(Math.max(0, j - 6), j).join(' '), del: [], add: [] }; runs.push(cur); }
    if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) cur.add.push(b[j++]); else cur.del.push(a[i++]);
    cur.after = b.slice(j, j + 6).join(' ');
  }
  return runs.map((r) => `      ...${r.before} [-${r.del.join(' ')}-]{+${r.add.join(' ')}+} ${r.after}...`).join('\n') || '      (identical)';
}

// Material for a reviewer: every line of `file` at the merge commit that exists on neither parent, so the merge itself
// composed it, with its word-level difference against the nearest line of each parent. Read only.
export function composedLines(cwd, commit, file) {
  const show = (rev) => { const r = git(cwd, 'show', `${rev}:${file}`); return r.ok ? r.stdout.split('\n') : []; };
  const merged = show(commit), lane = show(`${commit}^1`), task = show(`${commit}^2`);
  const inLane = new Set(lane), inTask = new Set(task);
  const nearest = (line, side) => {
    const w = words(line);
    let best = '', score = -1;
    for (const s of side) {
      if (s.length < 40) continue;
      const v = words(s), set = new Set(v);
      const sc = w.filter((x) => set.has(x)).length / Math.max(w.length, v.length);
      if (sc > score) { score = sc; best = s; }
    }
    return words(best);
  };
  const made = merged.map((line, k) => [line, k + 1]).filter(([line]) => line.trim() && !inLane.has(line) && !inTask.has(line));
  return [`--- ${file}: ${made.length} line(s) composed by the merge`, ...made.flatMap(([line, k]) => [
    `  line ${k}, ${words(line).length} words, starts: ${line.trim().slice(0, 90)}`,
    `    what the merged line has that the task's line lacks ([-task only-]{+merged only+}); these should be the integration side's changes:\n${wordDiff(nearest(line, task), words(line))}`,
    `    what the merged line has that the integration side's line lacks; these should be the task's changes:\n${wordDiff(nearest(line, lane), words(line))}`,
  ])].join('\n');
}
