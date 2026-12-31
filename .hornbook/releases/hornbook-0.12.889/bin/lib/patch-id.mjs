// The backlog's patch comparison (DH-1713): git's stable patch id of a..b outside backlog/. The diff goes through a
// temporary file, never a Node string, so no output buffer limits the size of a change that can be compared.
// Markdown files are diffed without context lines (DH-1781): one line is a paragraph there, so another task's edit to a
// neighbouring paragraph would otherwise make a clean merge differ from the reviewed patch. Other files keep git's context.
// `context` gives the earlier id, every file with git's context, which state.mjs samePatch also accepts as a match.
// Below, for a call with much to ask: the commit list and patch groups, one git process for many questions (DH-2780).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnGit } from './ledger.mjs';

// What one id covers: git's options and paths for each part of its text, in the order patch-id reads them.
const PARTS = [[[], ['.', ':(exclude)backlog', ':(exclude,glob)**/*.md']], [['-U0'], [':(glob)**/*.md', ':(exclude)backlog']]];
const CONTEXT_PARTS = [[[], ['.', ':(exclude)backlog']]];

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
    const [[, first], markdown] = context ? CONTEXT_PARTS : PARTS;
    const diff = run(['diff', '--no-color', '--binary', `--output=${file}`, a, b, '--', ...first], 'ignore');
    if (diff.error || diff.status !== 0) return failed(diff);
    if (markdown) {
      // The Markdown diff is appended to the same file, always after the others: git hashes a file without a hunk, such as
      // a mode change, together with the file that follows it, so another order can give another id.
      fd = fs.openSync(file, 'a');
      const md = run(['diff', '--no-color', '--binary', ...markdown[0], a, b, '--', ...markdown[1]], 'ignore', fd);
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

// --- one process for many questions (DH-2780) ---

const many = (repo, args, env, options) => {
  const res = spawnGit(args, { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, ...options }, { allowFail: true });
  return res.error || res.status !== 0 || /^(?:error|fatal):/m.test(res.stderr.toString()) ? null : res.stdout;
};

// The commits every ref reaches, read with one git process, or null when git cannot list them. Its answers are git's own;
// undefined is no answer, for a commit not in the list and for two commits with several merge bases, of which git picks one.
export function commitList(repo, env) {
  const rows = many(repo, ['rev-list', '--all', '--topo-order', '--parents'], env)?.split('\n').slice(0, -1).map((line) => line.split(' '));
  if (!rows) return null;
  const at = new Map(rows.map(([id], i) => [id, i]));
  const parents = rows.map(([, ...ids]) => ids.map((id) => at.get(id)));
  // Children come before their parents, so one pass down the list has met every child of a commit before the commit.
  if (parents.some((list, i) => list.some((p) => !(p > i)))) return null;
  // Visits what the seeds reach with the marks of all its children, until every open line carries the mark DROP.
  const DROP = 4;
  const walk = (seeds, visit) => {
    const marks = new Uint8Array(rows.length);
    let open = 0;
    const mark = (i, m) => {
      const was = marks[i];
      marks[i] |= m;
      open += (marks[i] > 0 && marks[i] < DROP) - (was > 0 && was < DROP);
    };
    for (const [i, m] of seeds) mark(i, m);
    for (let i = Math.min(...seeds.map(([s]) => s)); open > 0; i++) {
      if (!marks[i]) continue;
      if (marks[i] < DROP) open--;
      const pass = marks[i] < DROP ? visit(i, marks[i]) : DROP;
      for (const p of parents[i]) mark(p, pass);
    }
  };
  const has = (...ids) => ids.every((id) => at.has(id));
  const bases = (a, b) => {
    const found = [];
    walk([[at.get(a), 1], [at.get(b), 2]], (i, m) => (m === 3 ? (found.push(rows[i][0]), DROP) : m));
    return found;
  };
  return {
    has,
    isAncestor: (a, b) => (has(a, b) ? at.get(a) >= at.get(b) && bases(a, b)[0] === a : undefined),
    mergeBase: (a, b) => {
      const found = has(a, b) ? bases(a, b) : [undefined];
      return found.length > 1 ? undefined : found.length ? found[0] : null;
    },
    revCount: (a, b, not) => {
      if (!has(a, b, ...(not ? [not] : []))) return undefined;
      let n = 0;
      walk([[at.get(b), 1], [at.get(a), DROP], ...(not ? [[at.get(not), DROP]] : [])], (i, m) => { n++; return m; });
      return n;
    },
  };
}

// Whether a group sees the diff settings a single comparison sees. `git diff` reads every diff.* setting and an external
// diff program, `git diff-tree` only some, so any setting but these, which both read or which change no text, says no.
const SAME_DIFF = /^diff\.(?:renamelimit|color|colormoved|colormovedws|wserrorhighlight|tool|guitool|autorefreshindex|stat(?:name|graph)width|dirstat|trustexitcode|wordregex|.+\.(?:textconv|cachetextconv|binary|funcname|xfuncname|wordregex))$/s;
export function groupable(repo, env) {
  if (Object.keys(env).some((name) => name.toUpperCase() === 'GIT_EXTERNAL_DIFF')) return false;
  const res = spawnGit(['config', '--name-only', '-z', '--get-regexp', '^diff\\.'], { cwd: repo, env, encoding: 'utf8', windowsHide: true }, { allowFail: true });
  return !res.error && (res.status === 1 || (res.status === 0 && res.stdout.split('\0').every((name) => !name || SAME_DIFF.test(name))));
}

// For each of `ranges` the ranges among them that make the same change to the same files, by 'base:head': the same paths,
// modes and contents outside backlog/ on both sides, so the same text and the same id. One diff-tree lists them without
// reading a file. A map without entries when git cannot: each range then stands for itself.
export function sameChanges(repo, ranges, env) {
  const distinct = [...new Map(ranges.map((r) => [r.join(':'), r])).values()];
  if (distinct.length < 2) return new Map();
  const lines = many(repo, ['diff-tree', '--stdin', '--always', '-r', '--raw', '--no-abbrev', '--no-renames', '--no-color', '--', '.', ':(exclude)backlog'], env,
    { encoding: 'latin1', input: distinct.map(([a, b]) => `${b} ${a}\n`).join('') })?.split('\n').slice(0, -1) ?? [];
  const changes = [];
  for (const line of lines) {
    if (line.startsWith(':') && changes.length) changes.at(-1).push(line);
    else if (line === distinct[changes.length]?.[1]) changes.push([]);
    else return new Map();
  }
  if (changes.length !== distinct.length) return new Map();
  const byChange = Map.groupBy(distinct, (_, i) => changes[i].join('\n'));
  return new Map([...byChange.values()].flatMap((same) => same.map((r) => [r.join(':'), same])));
}

// The ids patchId gives for `ranges` ([base, head] pairs), from one diff-tree for each part of the text and one patch-id.
// A range without a sure id is undefined there; null when the group failed. The text stays bytes: it can be in any encoding.
export function patchGroup(repo, ranges, env, context) {
  const texts = ranges.map(() => []);
  // A comparison of two commits does not read the attributes in the index; diff-tree does, so it gets an index that is not there.
  const bare = { ...env, GIT_INDEX_FILE: path.join(os.tmpdir(), `hb-no-index-${process.pid}`) };
  for (const [options, paths] of context ? CONTEXT_PARTS : PARTS) {
    const out = many(repo, ['diff-tree', '--stdin', '--always', '-p', '--binary', '-M', '--textconv', '--no-color', ...options, '--', ...paths], bare,
      { encoding: 'buffer', input: Buffer.from(ranges.map(([a, b]) => `${b} ${a}\n`).join('')) });
    // Each range starts with a line of its head alone, which no line of a patch can be. Git leaves out a range it cannot read.
    if (!out?.subarray(0, ranges[0][1].length + 1).equals(Buffer.from(`${ranges[0][1]}\n`))) return null;
    let from = ranges[0][1].length + 1;
    for (let i = 0; i < ranges.length; i++) {
      const next = ranges[i + 1]?.[1];
      const end = next ? out.indexOf(`\n${next}\n`, from - 1) + 1 : out.length;
      if (!end) return null;
      texts[i].push(out.subarray(from, end));
      from = end + (next?.length ?? 0) + 1;
    }
  }
  // patch-id prints the name before each patch; a patch it splits goes on under a name of zeros.
  const name = (i) => (i + 1).toString(16).padStart(ranges[0][1].length, '0');
  const changed = (i) => texts[i].some((text) => text.length);
  const out = many(repo, ['patch-id', '--stable'], env, { input: Buffer.concat(texts.flatMap((text, i) => (changed(i) ? [Buffer.from(`${name(i)}\n`), ...text] : []))) });
  if (out === null) return null;
  const ids = new Map();
  let last;
  for (const line of out.split('\n').filter(Boolean)) {
    const [id, of] = line.split(' ');
    const split = /^0+$/.test(of) || ids.has(of);
    if (!split) last = of;
    ids.set(split ? last : of, split ? undefined : id);
  }
  return ranges.map((_, i) => (changed(i) ? ids.get(name(i)) : 'empty'));
}
