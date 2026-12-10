// Word-level merge for prose that keeps a whole paragraph on one line: two tasks that each change a few words of the same
// paragraph conflict line by line although their changes do not touch. Each conflict block is merged word by word with
// git merge-file; a block whose two sides changed the same words stays a conflict. The merge proves nothing about
// meaning (two changed words may stand next to each other), so a word-merged commit always goes to an independent recheck.
// The merge itself is shipped beside the gates (components/workflows/.shared/wordmerge.mjs), which the hornbook-conflict
// prepare gate runs too (DH-1785); this module re-exports it and keeps the reviewer's material.
import { git } from './util.mjs';

export { mergeWords, PROSE, wordMergeFile } from '../components/workflows/.shared/wordmerge.mjs';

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
