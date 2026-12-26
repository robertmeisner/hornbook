// DH-2995: what a run's worktree holds that goes with it when `workflow abandon` removes it: the files not committed, and
// the files Git ignores, which git status is silent about. It reads names and sizes only, never what a file contains.
import fs from 'node:fs';
import path from 'node:path';
import { withLongPaths } from './git-longpaths.mjs';
import { installedIn } from './ignored-media.mjs';
import { size } from './lfs-setup.mjs';
import { readProjectManifest, rebuildableProblem } from './manifest.mjs';
import { STATE_DIRS } from './names.mjs';
import { run } from './util.mjs';

// The entries one look counts before it stops and says "at least": well under a second on a local disk.
const ENTRY_LIMIT = 20000;
const IGNORED_SHOWN = 10;
const FILES_SHOWN = 20;

// What git status answered: { readable, files, ignored, unread }. Git leaves out a folder it cannot open, ends with exit
// code 0 and only warns, so every warning is something this look has not seen.
export function statusRows({ ok, stdout, stderr }) {
  const rows = ok ? stdout.split('\0').filter(Boolean) : [];
  const named = (ignored) => rows.filter((row) => row.startsWith('!! ') === ignored).map((row) => row.slice(3));
  const unread = ok ? stderr.split('\n').map((line) => line.trim().replace(/^warning: /, '')).filter(Boolean) : [];
  return { readable: ok, files: named(false), ignored: named(true), unread };
}

// Whether an ignored path of worktree wt can be made again: installed packages, hb's own state, or a path run.rebuildable
// declares. The project's own hornbook.json decides, never the worktree's, which the run could have changed; a setting that
// is wrong or cannot be read declares nothing.
function madeAgain(project, wt) {
  let declared = [];
  try {
    const list = readProjectManifest(project).run?.rebuildable;
    if (list && !rebuildableProblem(list)) declared = list;
  } catch { /* nothing is declared */ }
  const installed = installedIn(wt);
  return (rel) => STATE_DIRS.includes(rel.split('/')[0]) || installed(rel)
    || declared.some((entry) => (entry.includes('/') ? `${rel}/`.startsWith(`${entry}/`) : rel.split('/').includes(entry)));
}

// Each row measured with a part of limit, the entries one look counts. Rows that fit together are all counted in full. When
// they do not, every row starts again with an equal part, and what the finished ones leave goes to the others, until no
// more of them finishes. That takes few rounds: what is left over shrinks quickly from one to the next.
function shareLimit(rows, limit, measure) {
  let left = limit;
  const found = rows.map((row) => {
    const one = measure(row, left);
    left -= one.used;
    return one;
  });
  if (!found.some((one) => one.cut)) return found;
  let open = rows.map((_, at) => at);
  left = limit;
  for (let before = Infinity; open.length && open.length < before;) {
    before = open.length;
    const share = Math.floor(left / before);
    const extra = left % before;
    open.forEach((at, i) => { found[at] = measure(rows[at], share + (i < extra ? 1 : 0)); });
    open = open.filter((at) => found[at].cut);
    left = limit - found.reduce((sum, one) => sum + (one.cut ? 0 : one.used), 0);
  }
  return found;
}

// { own, readable, files, ignored, unread, safe } of the existing worktree wt. ignored holds what cannot be made again, the
// largest first, as { path, folder, files, bytes, atLeast }; unread names what could not be looked at. own is a run in the
// project's own folder, which no abandon removes, so its ignored files are not looked for. Links are neither followed nor
// counted. Git tells the worktree nothing about ignored files in a submodule, nor about uncommitted ones its ignore setting
// hides, so every checked-out submodule, nested ones too, is asked itself; paths start at the worktree's top. Of one that is
// not checked out Git reports no file at all, so whatever lies in its folder counts as ignored.
export function unsavedFiles(project, wt, { timeout, limit = ENTRY_LIMIT } = {}) {
  // No optional locks: the run may be going on in this worktree.
  const askIn = (cwd, ...args) => run('git', ['--no-optional-locks', ...args], { cwd, allowFail: true, timeout, env: withLongPaths(process.env) });
  const statusIn = (cwd, ignored) => askIn(cwd, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', `--ignored=${ignored}`);
  const [prefix, gitDir, common] = askIn(wt, 'rev-parse', '--path-format=absolute', '--show-prefix', '--git-dir', '--git-common-dir').stdout.split('\n');
  const top = fs.realpathSync(wt);
  const own = top === fs.realpathSync(project) || (prefix === '' && !!gitDir && gitDir === common);
  const status = statusIn(wt, own ? 'no' : 'matching');
  // Below another repository's top folder Git answers for that repository, so the worktree itself was not read.
  const { readable, files, ignored: rows, unread } = statusRows({ ...status, ok: status.ok && (own || prefix === '') });
  const attempt = (rel, problems, fn) => {
    try { return fn(path.join(wt, rel)); } catch (e) {
      problems.push(`${rel} (${e.code ?? e.message})`);
      return null;
    }
  };
  const seen = new Set([top]);
  // base is a repository's path from the worktree's top, '' or with a slash at its end.
  const submodulesOf = (base) => {
    const index = askIn(path.join(wt, base), 'ls-files', '--stage', '-z');
    if (!index.ok) unread.push(`${base || './'} (its submodules cannot be listed)`);
    // An entry reads `<mode> <hash> <stage>\t<path>`, and mode 160000 is a submodule.
    const names = index.ok ? index.stdout.split('\0').filter((row) => row.startsWith('160000 ')).map((row) => row.slice(row.indexOf('\t') + 1)) : [];
    for (const rel of new Set(names.map((name) => `${base}${name}/`))) {
      const real = attempt(rel, unread, (dir) => (fs.statSync(dir, { throwIfNoEntry: false }) ? fs.realpathSync(dir) : null));
      const inside = real && path.relative(top, real);
      // Gone, or a link in its place.
      if (!real || seen.has(real) || path.isAbsolute(inside) || inside.split(path.sep)[0] === '..') continue;
      seen.add(real);
      const problems = [];
      const checkedOut = attempt(rel, problems, (dir) => fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false }));
      unread.push(...problems);
      if (problems.length) continue;
      if (!checkedOut) { rows.push(rel); continue; }
      const place = askIn(real, 'rev-parse', '--show-prefix');
      const answer = statusIn(real, 'matching');
      const inner = statusRows({ ...answer, ok: answer.ok && place.ok && place.stdout.trim() === '' });
      if (!inner.readable) { unread.push(`${rel} (its git status cannot be read)`); continue; }
      files.push(...inner.files.map((name) => rel + name));
      rows.push(...inner.ignored.map((name) => rel + name));
      unread.push(...inner.unread.map((warning) => `${rel}: ${warning}`));
      submodulesOf(rel);
    }
  };
  if (readable && !own) submodulesOf('');
  const made = madeAgain(project, wt);
  // One row counted within room entries: cut when there are more, used is what it took.
  const measure = (row, room) => {
    const found = { path: row, folder: row.endsWith('/'), files: 0, bytes: 0, atLeast: false, used: 0, cut: false, problems: [] };
    const folders = [];
    // False when the room is used up.
    const count = (rel) => {
      if (found.used >= room) { found.cut = true; return false; }
      found.used += 1;
      if (made(rel)) return true;
      const entry = attempt(rel, found.problems, (file) => fs.lstatSync(file));
      if (entry?.isDirectory()) folders.push(rel);
      else if (entry?.isFile()) { found.files += 1; found.bytes += entry.size; }
      return true;
    };
    count(row.replace(/\/$/, ''));
    while (folders.length && !found.cut) {
      const folder = folders.pop();
      attempt(folder, found.problems, (file) => {
        const dir = fs.opendirSync(file);
        try {
          for (let entry = dir.readSync(); entry && count(`${folder}/${entry.name}`);) entry = dir.readSync();
        } finally { dir.closeSync(); }
      });
    }
    found.atLeast = found.cut || found.problems.length > 0;
    return found;
  };
  const counted = shareLimit(rows.filter((row) => !made(row.replace(/\/$/, ''))), limit, measure);
  unread.push(...counted.flatMap((one) => one.problems));
  const ignored = counted.filter((e) => e.files || e.atLeast)
    .sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1));
  return { own, readable, files, ignored, unread, safe: readable && !files.length && !ignored.length && !unread.length };
}

// partly is how many of the unnamed rest were not counted in full.
const list = (names, shown, partly = 0) => names.slice(0, shown).map((name) => name.replace(/[\x00-\x1f\x7f]/g, '?')).join(', ')
  + (names.length > shown ? `, and ${names.length - shown} more${partly ? ` (${partly} of them not fully counted)` : ''}` : '');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function measured({ path: name, folder, files, bytes, atLeast }) {
  if (atLeast && !files) return `${name} (not counted)`;
  const least = atLeast ? 'at least ' : '';
  return `${name} (${folder ? `${least}${plural(files, 'file')}, ` : ''}${least}${size(bytes) ?? `${bytes} B`})`;
}

// The three lists cut to fit room characters together: a short one stays whole and leaves its room to the longer ones.
function shares(lists, room) {
  const cut = [...lists];
  lists.map((text, i) => ({ text, i })).sort((a, b) => a.text.length - b.text.length).forEach(({ text, i }, n) => {
    const share = Math.max(1, Math.floor(room / (lists.length - n)));
    if (text.length > share) cut[i] = `${text.slice(0, share - 1)}…`;
    room -= cut[i].length;
  });
  return cut;
}
const listsOf = ({ files, ignored, unread }) => [list(files, FILES_SHOWN), list(ignored.map(measured), IGNORED_SHOWN, ignored.slice(IGNORED_SHOWN).filter((e) => e.atLeast).length), list(unread, IGNORED_SHOWN)];

// The sentences of an advice about worktree wt: the lead, what the look found, then the closing sentence whole, at most
// limit characters. The lists give way first, then the lead; the folder and the closing sentence always stay.
export function adviceOf(lead, look, wt, closing, limit) {
  const LIST_LEAST = 300;
  const lists = look ? listsOf(look) : [];
  const where = `the run's worktree ${wt}`;
  const sentences = ([files, ignored, unread]) => (look ? [
    !look.readable && `hb could not read the git status of ${where}, so it cannot tell what is uncommitted.`,
    files && `Uncommitted in ${where} (${plural(look.files.length, 'file')}): ${files}. hb does not save these: copy them out of that worktree, do not commit them by hand, before you run the command, because workflow abandon deletes them with it.`,
    ignored && `Ignored by Git in ${files ? 'that worktree' : where}, so in no commit: ${ignored}. hb does not save these: copy out what you need before you run the command, because workflow abandon deletes them with it.`,
    unread && `hb could not read everything in ${files || ignored ? 'that worktree' : where}: ${unread}. Look there yourself first, because workflow abandon deletes what it holds.`,
  ].filter(Boolean) : []);
  const text = (head, shown) => [head, ...sentences(shown), closing].filter(Boolean).join(' ');
  const empty = lists.map((l) => l && '…');
  const least = lists.reduce((sum, l) => sum + Math.min(l.length, LIST_LEAST), 0);
  let head = lead.join(' ');
  const room = limit - text('', empty).length - least - 1;
  if (head.length > room) head = room > 1 ? `${head.slice(0, room - 1)}…` : '';
  const used = text(head, empty).length - empty.join('').length;
  return text(head, shares(lists, limit - used));
}

// What an abandon would delete, for a refusal in one line: null when nothing, else "holds …" or why hb cannot tell.
export function lossOf(look) {
  if (!look.readable) return 'has a git status that cannot be read, so its uncommitted files are unknown';
  const [files, ignored, unread] = shares(listsOf(look), 3000);
  const parts = [
    files && `${plural(look.files.length, 'uncommitted file')} (${files})`,
    ignored && `files Git ignores (${ignored})`,
    unread && `parts hb cannot read (${unread})`,
  ].filter(Boolean);
  return parts.length ? `holds ${parts.join(' and ')}, which workflow abandon would delete` : null;
}
