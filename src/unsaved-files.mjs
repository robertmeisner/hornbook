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

// { own, readable, files, ignored, unread, safe } of the existing worktree wt. ignored holds what cannot be made again, the
// largest first, as { path, folder, files, bytes, atLeast }; unread names what could not be looked at. own is a run in the
// project's own folder, which no abandon removes, so its ignored files are not looked for. Links are neither followed nor
// counted. shortcut: Git lists no ignored file inside a submodule, look into submodules when a run loses one there.
export function unsavedFiles(project, wt, { timeout, limit = ENTRY_LIMIT } = {}) {
  const ask = (...args) => run('git', args, { cwd: wt, allowFail: true, timeout, env: withLongPaths(process.env) });
  const [prefix, gitDir, common] = ask('rev-parse', '--path-format=absolute', '--show-prefix', '--git-dir', '--git-common-dir').stdout.split('\n');
  const same = fs.realpathSync(wt) === fs.realpathSync(project);
  const own = same || (prefix === '' && !!gitDir && gitDir === common);
  const status = ask('status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', `--ignored=${own ? 'no' : 'matching'}`);
  // Below another repository's top folder Git answers for that repository, so the worktree itself was not read.
  const { readable, files, ignored: rows, unread } = statusRows({ ...status, ok: status.ok && (own || prefix === '') });
  const made = madeAgain(project, wt);
  let left = limit;
  const measure = (row) => {
    const found = { path: row, folder: row.endsWith('/'), files: 0, bytes: 0, atLeast: false };
    const look = (rel, fn) => {
      try { return fn(path.join(wt, rel)); } catch (e) {
        unread.push(`${rel} (${e.code ?? e.message})`);
        found.atLeast = true;
        return null;
      }
    };
    const folders = [];
    // False when the limit is reached.
    const count = (rel) => {
      if (left <= 0) { found.atLeast = true; return false; }
      left -= 1;
      if (made(rel)) return true;
      const entry = look(rel, (file) => fs.lstatSync(file));
      if (entry?.isDirectory()) folders.push(rel);
      else if (entry?.isFile()) { found.files += 1; found.bytes += entry.size; }
      return true;
    };
    if (!count(row.replace(/\/$/, ''))) return found;
    while (folders.length) {
      const folder = folders.pop();
      const whole = look(folder, (file) => {
        const dir = fs.opendirSync(file);
        try {
          for (let entry = dir.readSync(); entry; entry = dir.readSync()) if (!count(`${folder}/${entry.name}`)) return false;
          return true;
        } finally { dir.closeSync(); }
      });
      if (whole === false) break;
    }
    return found;
  };
  const ignored = rows.filter((row) => !made(row.replace(/\/$/, ''))).map(measure).filter((e) => e.files || e.atLeast)
    .sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1));
  return { own, readable, files, ignored, unread, safe: readable && !files.length && !ignored.length && !unread.length };
}

const list = (names, shown) => names.slice(0, shown).map((name) => name.replace(/[\x00-\x1f\x7f]/g, '?')).join(', ')
  + (names.length > shown ? `, and ${names.length - shown} more` : '');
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
const listsOf = ({ files, ignored, unread }) => [list(files, FILES_SHOWN), list(ignored.map(measured), IGNORED_SHOWN), list(unread, IGNORED_SHOWN)];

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
