// Numbered files on a lane (DH-2869): the order in which one call's tasks join, and the next number for a new file whose
// number comes too late. The rules are in components/backlog/lib/sequences.mjs; this module reads and writes git for them.
// Paths and texts are read as latin1, so every byte that is not a number survives, also a line ending and another encoding.
import fs from 'node:fs';
import { nextNumbers, numberedFiles, renamed, renumberer, sequencesOf } from '../components/backlog/lib/sequences.mjs';
import { git, run } from './util.mjs';

const bytes = (text) => Buffer.from(text, 'latin1');
const latin = (text) => Buffer.from(text).toString('latin1');
const reader = (cwd, env) => (args, input) => run('git', args, { cwd, encoding: 'latin1', ...(env && { env }), ...(input !== undefined && { input: bytes(input) }) }).stdout;
const list = (text) => text.split('\0').filter(Boolean);
const DIFF = ['diff', '-M', '-l0', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short'];

// The setting in the ledger commit a task was read from; none when it is not set.
export function sequencesAt(project, ledger) {
  const hb = git(project, 'show', `${ledger}:hb.json`);
  return hb.ok ? sequencesOf(JSON.parse(hb.stdout).parallel?.sequences) : [];
}

// The new numbered files that `range` brings to the tree `base`. A file it renames is not new.
function brought(g, sequences, base, range) {
  const landed = list(g(['ls-tree', '-r', '-z', '--name-only', base, '--', ...new Set(sequences.map((s) => s.folder))]));
  const added = list(g([...DIFF, '--diff-filter=A', '--name-only', '-z', range]));
  return numberedFiles(sequences.map((s) => ({ prefix: latin(s.prefix), folder: latin(s.folder), start: latin(s.start) })), landed, added);
}

// The first new file of a branch whose number does not stand above the landed ones, or null.
export function lateNumber(project, sequences, target, head) {
  if (!sequences.length) return null;
  const late = nextNumbers(brought(reader(project), sequences, target, `${target}...${head}`))?.find((x) => x.last && x.files.some((f) => f.to !== f.digits));
  if (!late) return null;
  const text = (s) => bytes(s).toString();
  return { file: text(late.files.find((f) => f.to !== f.digits).path), last: late.last.digits, folder: text(late.folder) };
}

// The order in which the tasks of one call join: from the lowest number each adds, compared only within a sequence both
// add to; two that disagree between sequences keep the order given, and so does every other task its place. A task whose
// branch holds another's comes after it, whatever the numbers. `heads` holds the branch head of each task that can join.
export function landingOrder(project, sequences, base, tasks, heads) {
  const g = reader(project);
  const lowest = new Map(tasks.map((t) => [t, new Map(!heads.has(t) ? [] : brought(g, sequences, base, `${base}...${heads.get(t)}`)
    .map((x) => [x.prefix, x.files.reduce((min, f) => (f.value < min ? f.value : min), x.files[0].value)]))]));
  const numbered = tasks.filter((t) => lowest.get(t).size);
  if (numbered.length < 2) return tasks;
  const holds = (t, u) => t !== u && heads.has(t) && heads.has(u) && heads.get(t) !== heads.get(u) && git(project, 'merge-base', '--is-ancestor', heads.get(u), heads.get(t)).ok;
  const under = new Map(tasks.map((t) => [t, tasks.filter((u) => holds(t, u))]));
  // A task counts with at least the number of the one it was started on, so a third task sorts against both alike.
  const low = (t, prefix) => [t, ...under.get(t)].map((x) => lowest.get(x).get(prefix)).filter((n) => n !== undefined).reduce((max, n) => (n > max ? n : max));
  const before = (t, u) => {
    const pairs = [...lowest.get(t).keys()].filter((prefix) => lowest.get(u).has(prefix)).map((prefix) => [low(t, prefix), low(u, prefix)]);
    return pairs.every(([a, b]) => a <= b) && pairs.some(([a, b]) => a < b);
  };
  const rest = [...numbered], sorted = [];
  while (rest.length) {
    // Three tasks can disagree in a circle; then the first one given goes on.
    const next = rest.find((t) => !rest.some((u) => u !== t && before(u, t))) ?? rest[0];
    sorted.push(...rest.splice(rest.indexOf(next), 1));
  }
  const order = new Set();
  const join = (t) => { if (order.has(t)) return; under.get(t).forEach(join); order.add(t); };
  tasks.map((t) => (numbered.includes(t) ? sorted.shift() : t)).forEach(join);
  return [...order];
}

// The files `base..HEAD` changes, each with the new-file line ranges the change added: [{ mode, oid, path, lines, added }].
function addedLines(g, base) {
  const range = ['--diff-filter=AMR', base, 'HEAD'];
  const raw = g([...DIFF, '--raw', '-z', '--no-abbrev', ...range]).split('\0');
  const files = [];
  while (raw.length > 1) {
    const [, mode, , oid, status] = raw.shift().split(' ');
    if (status.startsWith('R')) raw.shift();
    files.push({ mode, oid, path: raw.shift(), lines: [], added: [] });
  }
  // Without context a line of the file always follows a +, a - or a backslash, so these two starts are git's own.
  let at = -1;
  for (const line of g([...DIFF, '-U0', '--inter-hunk-context=0', ...range]).split('\n')) {
    if (line.startsWith('diff --git ')) at += 1;
    else if (line.startsWith('@@ ')) {
      const [, start, count = '1'] = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
      files[at].lines.push([Number(start) - 1, Number(start) - 1 + Number(count)]);
    } else if (line.startsWith('+') && files[at].lines.length) files[at].added.push(line.slice(1));
  }
  if (at !== files.length - 1) throw new Error(`git lists ${files.length} changed files and shows ${at + 1}`);
  return files.filter((f) => f.mode !== '160000');
}

// Gives the new files of the merge at HEAD of the lane worktree their next numbers, in their names and in the lines the
// task added, and puts the result into that merge commit. Returns null when every number stands above the landed ones,
// else { said, path } with the line for people and the new name of a path. A failure throws and leaves the caller to
// reset the worktree. `index` names a file for git's temporary index.
export function renumberMerge(wt, env, sequences, base, index) {
  const g = reader(wt, env);
  const groups = nextNumbers(brought(g, sequences, base, `${base}..HEAD`));
  if (!groups) return null;
  const moved = new Map(groups.flatMap((x) => x.files.filter((f) => f.to !== f.digits).map((f) => [f.path, renamed(x, f)])));
  const touched = new Map();
  const touch = (x, digits, file) => { const key = `${x.prefix}\0${digits}`; touched.set(key, (touched.get(key) ?? new Set()).add(file)); };
  for (const x of groups) for (const f of x.files) if (moved.has(f.path)) touch(x, f.digits, f.path);
  const gone = [], put = [];
  for (const f of addedLines(g, base)) {
    let { oid } = f;
    const renumber = renumberer(groups, f.path);
    const text = f.added.some((line) => renumber(line) !== line) && g(['cat-file', 'blob', oid]).split('\n');
    // A Git LFS pointer holds a size and a hash, no text of the task.
    if (text && !text[0].startsWith('version https://git-lfs')) {
      for (const [from, to] of f.lines) for (let i = from; i < to; i++) text[i] = renumber(text[i], (x, digits) => touch(x, digits, f.path));
      oid = g(['hash-object', '-w', '--stdin'], text.join('\n')).trim();
    }
    const to = moved.get(f.path) ?? f.path;
    if (oid === f.oid && to === f.path) continue;
    if (to !== f.path) gone.push(`0 ${'0'.repeat(oid.length)}\t${f.path}\0`);
    put.push(`${f.mode} ${oid}\t${to}\0`);
  }
  if (new Set(moved.values()).size !== moved.size) throw new Error('two new files would get the same name');
  try {
    const temporary = reader(wt, { ...env, GIT_INDEX_FILE: index });
    temporary(['read-tree', 'HEAD']);
    temporary(['update-index', '-z', '--index-info'], [...gone, ...put].join(''));
    g(['read-tree', '-m', '-u', 'HEAD', temporary(['write-tree']).trim()]);
  } finally {
    for (const file of [index, `${index}.lock`]) fs.rmSync(file, { force: true });
  }
  g(['commit', '--amend', '-q', '--no-edit']);
  const said = groups.map((x) => {
    const numbers = new Map(x.files.filter((f) => f.to !== f.digits).map((f) => [f.digits, f.to]));
    return numbers.size && `new number in ${bytes(x.folder)}: ${[...numbers].map(([from, to]) => {
      const count = touched.get(`${x.prefix}\0${from}`).size;
      return `${from} became ${to} in ${count} file${count === 1 ? '' : 's'}`;
    }).join(', ')}, because ${x.last.digits} was already there`;
  }).filter(Boolean).join('; ');
  return { said, path: (file) => bytes(moved.get(latin(file)) ?? latin(file)).toString() };
}
