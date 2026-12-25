#!/usr/bin/env node
// Writes main's history and its release tags into a new bare repository with each private text of a map file replaced,
// then scans what it wrote and prints each match's place and category, never a value (DH-2384). Usage:
//   node scripts/export-public-history.mjs --map <file> [--public <text>]... <source> <destination>
// The map file holds one `<private text><TAB><replacement>` pair per line; a private text is replaced in any letter case
// (A to Z, even inside longer words) and with each slash written as a slash, a backslash or a run of backslashes (see
// replacer). docs/costs.md is left out and its file versions are never read. Exit 0 when the scan finds nothing, 1 when
// it finds matches, 2 on a refusal or error.
//
// With --continue the history that is already public goes on instead (DH-2919). Usage:
//   node scripts/export-public-history.mjs --continue <published commit> --commits <file> --commits-out <new file>
//     --map <file> [--leave-out <file>] [--public-files <file>] [--messages <file>] <source> <public clone> <destination>
// It writes a new bare repository whose main is the published history and one public commit for each private commit that
// is not public yet, merges included. Each carries the change its private commit made to its first parent, merged three
// ways onto the public first parent, so an edit made only in public stays. The lists are private text files, one entry
// per line, parts separated by a tab, and files they name are read from the folder of the list:
//   --commits       private commit id, public commit id; --commits-out is the new file for the longer list
//   --map           private text, replacement
//   --leave-out     a path, or a folder with everything in it when it ends in a slash; docs/costs.md always stays out
//   --public-files  path, file that holds its public version, which every new commit then has
//   --messages      private commit id, file that holds the whole new message
// The state file .hornbook/active.json needs no entry: a new commit that changes it gets its private version without when
// this computer activated which release (`previous` null, `history` empty). A version that --public-files names still wins.
// docs/guide/maintainers.md says how to find what --leave-out has to name and how to complete a --commits file.
// This mode does not scan: scripts/scan-public-range.mjs does. Exit 0 when the copy is finished or nothing is new, 2 with
// the reason and no copy on a refusal, a merge conflict or an error. Each list must lie outside the private repository.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain } from '../src/util.mjs';
import { scanText, termMatcher } from './scan-private-material.mjs';

const COSTS = 'docs/costs.md';
const STATE = '.hornbook/active.json';
const RELEASE = /^refs\/tags\/v?\d+\.\d+\.\d+$/;
const SOURCE_ENV = { ...process.env, GIT_NO_LAZY_FETCH: '1' };
const USAGE = `usage: export-public-history.mjs --map <file> [--public <text>]... <source> <destination>
       export-public-history.mjs --continue <published commit> --commits <file> --commits-out <new file> --map <file>
         [--leave-out <file>] [--public-files <file>] [--messages <file>] <source> <public clone> <destination>`;
const CONTINUE_ONLY = ['--commits', '--commits-out', '--leave-out', '--public-files', '--messages'];

export class Refusal extends Error {}

function parseArgs(argv) {
  const opts = { map: null, publics: [], positional: [], lists: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--map', '--public', '--continue', ...CONTINUE_ONLY].includes(a)) {
      const v = argv[++i];
      if (!v) throw new Refusal(`${a} needs a value`);
      if (a === '--public') opts.publics.push(v);
      else if (a === '--map') opts.map = v;
      else if (a === '--continue') opts.published = v;
      else opts.lists[a] = v;
    } else if (a.startsWith('--')) throw new Refusal(`unknown option ${a}`);
    else opts.positional.push(a);
  }
  if (!opts.map || opts.positional.length !== (opts.published ? 3 : 2)) throw new Refusal(USAGE);
  if (opts.published ? opts.publics.length || !opts.lists['--commits'] || !opts.lists['--commits-out'] : Object.keys(opts.lists).length) throw new Refusal(USAGE);
  return opts;
}

// Pairs in file order; a malformed line is named by its number only, never its text.
export function parseMap(text) {
  const pairs = new Map();
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    if (!line) return;
    const parts = line.split('\t');
    if (parts.length !== 2 || !parts[0] || pairs.has(parts[0])) {
      throw new Refusal(`map file line ${i + 1} is not "<private text><TAB><replacement>" or repeats a private text`);
    }
    pairs.set(parts[0], parts[1]);
  });
  return pairs;
}

// Substring replacement in one pass, longest private text first (file order among equal lengths). A private text also
// matches its other letter cases (A to Z only, even inside longer words), and each run of backslashes or a slash in it
// matches any run of backslashes or a slash. Each separator of the replacement is written as the matched text's first
// separator run; a private text without one keeps its replacement as given. Works on bytes (latin1 strings), so text
// that is not UTF-8 keeps its bytes.
const SEPARATOR = /\\+|\//g;
const bytes = (s) => Buffer.from(s, 'utf8').toString('latin1');
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[A-Za-z]/g, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
const pattern = (k) => k.split(SEPARATOR).map(literal).join(String.raw`(?:\\+|\/)`);
const replacement = (k, v, m) => /[\\/]/.test(k) ? v.replace(SEPARATOR, m.match(/\\+|\//)[0]) : v;
export function replacer(pairs) {
  const table = [...pairs].map(([k, v]) => [bytes(k), bytes(v)]).sort((a, b) => b[0].length - a[0].length);
  if (!table.length) return (s) => s;
  const re = new RegExp(table.map(([k]) => `(${pattern(k)})`).join('|'), 'g');
  return (s) => s.replace(re, (m, ...groups) => {
    const [k, v] = table[groups.slice(0, table.length).findIndex((g) => g !== undefined)];
    return replacement(k, v, m);
  });
}

// The same replacement for text that may be public already: the replacements themselves are matched too, and the longest
// match wins. So with `kit` -> `kit-public` a text that is already `kit-public` stays, while with `acme-tool` -> `tool`
// the longer private text wins over the replacement inside it.
export function publicReplacer(pairs) {
  const table = [...pairs].map(([k, v]) => ({ re: new RegExp(pattern(bytes(k)), 'g'), text: (m) => replacement(bytes(k), bytes(v), m) }));
  const kept = [...new Set(pairs.values())].filter(Boolean).map((v) => ({ re: new RegExp(pattern(bytes(v)), 'g'), text: (m) => m }));
  return (s) => {
    if (!table.some(({ re }) => s.search(re) >= 0)) return s;
    // A private text comes first among equal lengths: the sort is stable.
    const matches = [...table, ...kept].flatMap(({ re, text }) => [...s.matchAll(re)].map((m) => ({ at: m.index, end: m.index + m[0].length, text: () => text(m[0]) })));
    matches.sort((a, b) => (b.end - b.at) - (a.end - a.at));
    const used = new Uint8Array(s.length);
    const chosen = matches.filter(({ at, end }) => !used.subarray(at, end).includes(1) && used.fill(1, at, end));
    let out = '', from = 0;
    for (const { at, end, text } of chosen.sort((a, b) => a.at - b.at)) { out += s.slice(from, at) + text(); from = end; }
    return out + s.slice(from);
  };
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export function gitOut(cwd, args) {
  const r = spawnSync('git', ['--no-replace-objects', ...args], { cwd, encoding: 'utf8', env: SOURCE_ENV, windowsHide: true, maxBuffer: 1 << 26 });
  return r.status === 0 ? r.stdout : null;
}

function prepare(opts) {
  const [sourceArg, destArg] = opts.positional;
  const pairs = parseMap(readFileOr(opts.map, 'cannot read the map file'));
  if (!fs.existsSync(sourceArg)) throw new Refusal('the source does not exist');
  const dirs = gitOut(sourceArg, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  if (!dirs) throw new Refusal('the source is not a Git repository');
  const top = gitOut(sourceArg, ['rev-parse', '--show-toplevel'])?.trim();
  const sourceDirs = [...dirs.trim().split('\n'), top].filter(Boolean).map((d) => fs.realpathSync(d));
  if (!gitOut(sourceArg, ['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}'])) throw new Refusal('the source has no main branch');
  if (sourceDirs.some((d) => inside(fs.realpathSync(opts.map), d))) throw new Refusal('the map file is inside the source; keep it outside the repository');
  const dest = path.resolve(destArg);
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw new Refusal('the destination already exists');
  let parent;
  try { parent = fs.realpathSync(path.dirname(dest)); }
  catch { throw new Refusal("the destination's parent folder does not exist"); }
  if (sourceDirs.some((d) => inside(path.join(parent, path.basename(dest)), d))) throw new Refusal('the destination is inside the source');
  const format = gitOut(sourceArg, ['rev-parse', '--show-object-format'])?.trim() || 'sha1';
  const tags = (gitOut(sourceArg, ['for-each-ref', '--merged', 'refs/heads/main', '--format=%(refname)', 'refs/tags']) ?? '')
    .split('\n').filter((r) => RELEASE.test(r));
  return { source: sourceArg, dest, pairs, format, tags };
}

const quietly = (f) => { try { return f(); } catch { return null; } };

// Reads lines and counted bytes from a stream.
class Reader {
  constructor(stream) { this.it = stream[Symbol.asyncIterator](); this.buf = Buffer.alloc(0); }
  async fill() {
    const r = await this.it.next();
    if (r.done) return false;
    this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value;
    return true;
  }
  async line() {
    let i;
    while ((i = this.buf.indexOf(10)) < 0) {
      if (!await this.fill()) {
        if (this.buf.length) throw new Error('a Git stream ended inside a line');
        return null;
      }
    }
    const line = this.buf.subarray(0, i).toString('latin1');
    this.buf = this.buf.subarray(i + 1);
    return line;
  }
  async bytes(n) {
    const parts = [];
    for (let need = n; need > 0;) {
      if (!this.buf.length && !await this.fill()) throw new Error('a Git stream ended early');
      const take = this.buf.subarray(0, need);
      parts.push(take);
      need -= take.length;
      this.buf = this.buf.subarray(take.length);
    }
    return Buffer.concat(parts, n);
  }
}

// Reads objects of a repository one after the other through one Git process.
export function objectReader(cwd) {
  const child = spawn('git', ['--no-replace-objects', 'cat-file', '--batch'], { cwd, stdio: ['pipe', 'pipe', 'ignore'], env: SOURCE_ENV, windowsHide: true });
  child.on('error', () => {}); // a spawn failure shows as a stream that ends
  child.stdin.on('error', () => {});
  const closed = new Promise((resolve) => { child.once('close', resolve); });
  const out = new Reader(child.stdout);
  return {
    child,
    async read(oid) {
      child.stdin.write(oid + '\n');
      const head = /^\S+ blob (\d+)$/.exec(await out.line() ?? '');
      if (!head) throw new Refusal('cannot read a file version');
      const content = await out.bytes(Number(head[1]));
      await out.bytes(1);
      return content;
    },
    // Settles once the process has ended: Windows cannot remove the working folder of a running one (DH-2981).
    async close() {
      child.stdin.end();
      child.stdout.destroy(); // Git would wait for ever to write an answer nobody reads
      await closed;
    },
  };
}

function unquote(p) {
  if (!p.startsWith('"')) return p;
  const map = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', '\\': '\\' };
  return p.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, c) => c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : map[c] ?? c);
}
const quote = (p) => '"' + p.replace(/[\\"\x00-\x1f\x7f]/g, (c) => c === '\\' || c === '"' ? '\\' + c : '\\' + c.charCodeAt(0).toString(8).padStart(3, '0')) + '"';
const excluded = (p) => p === COSTS || p.startsWith(COSTS + '/');

async function exportHistory({ source, dest, pairs, format, tags }, publics) {
  const rewrite = replacer(pairs);
  const term = termMatcher([...pairs.keys()]);
  const findings = [];
  const counts = { commits: 0, tags: 0, names: 0, texts: 0, binary: 0 };
  const scan = (place, latin1, { withLines = true } = {}) => {
    let text = Buffer.from(latin1, 'latin1').toString('utf8');
    for (const p of publics) text = text.split(p).join('');
    for (const f of scanText(text, term)) findings.push(withLines ? `${place}:${f.line}: ${f.category}` : `${place}: ${f.category}`);
  };

  const children = [];
  const start = (args, cwd, stdio, env) => {
    const child = spawn('git', args, { cwd, stdio, env, windowsHide: true });
    child.on('error', () => {}); // a spawn failure shows as a non-zero close below
    children.push(child);
    return child;
  };
  const exporter = start(['--no-replace-objects', 'fast-export', '--no-data', '--show-original-ids', '--signed-tags=strip',
    '--signed-commits=strip', '--reencode=yes', '--use-done-feature', 'refs/heads/main', ...tags], source, ['ignore', 'pipe', 'ignore'], SOURCE_ENV);
  const blobs = objectReader(source);
  children.push(blobs.child);
  const importer = start(['fast-import', '--quiet'], dest, ['pipe', 'ignore', 'ignore'], process.env);
  const exportClosed = once(exporter, 'close');
  const importClosed = once(importer, 'close');
  importer.stdin.on('error', () => {});
  const input = new Reader(exporter.stdout);
  const write = async (chunk) => {
    if (!importer.stdin.write(typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk)) await once(importer.stdin, 'drain');
  };

  const written = new Map(); // source blob id -> id of its rewritten version in the copy
  const names = new Map(); // rewritten path -> whether it is safe to print
  let place = '';
  let pendingTag = null;
  try {
    for (let line; (line = await input.line()) !== null;) {
      let m;
      if (line.startsWith('commit ')) { counts.commits++; place = ''; pendingTag = null; await write(line + '\n'); }
      else if ((m = /^tag (.+)$/.exec(line))) { counts.tags++; pendingTag = m[1]; place = `tag ${m[1]}`; await write(line + '\n'); }
      else if ((m = /^original-oid (\S+)$/.exec(line))) { if (!pendingTag) place = m[1]; await write(line + '\n'); }
      else if ((m = /^(author|committer|tagger) (.*)( \d+ [+-]\d{4})$/.exec(line))) {
        const ident = rewrite(m[2]);
        scan(`${place} ${m[1]}`, ident, { withLines: false });
        await write(`${m[1]} ${ident}${m[3]}\n`);
      } else if ((m = /^data (\d+)$/.exec(line))) {
        const message = rewrite((await input.bytes(Number(m[1]))).toString('latin1'));
        scan(`${place} message`, message);
        const bytes = Buffer.from(message, 'latin1');
        await write(`data ${bytes.length}\n`);
        await write(bytes); // the stream's own next line follows, as fast-export wrote it
      } else if ((m = /^M (\d+) (\S+) (.+)$/.exec(line))) {
        const [, mode, oid, rawPath] = m;
        const name = unquote(rawPath);
        if (excluded(name)) continue;
        const newName = rewrite(name);
        if (!names.has(newName)) {
          counts.names++;
          const before = findings.length;
          scan(`${place} file name`, newName, { withLines: false });
          names.set(newName, findings.length === before);
        }
        const shown = names.get(newName) ? Buffer.from(newName, 'latin1').toString('utf8') : '(file with a private name)';
        if (mode === '160000') { await write(`M ${mode} ${oid} ${quote(newName)}\n`); continue; }
        if (written.has(oid)) { await write(`M ${mode} ${written.get(oid)} ${quote(newName)}\n`); continue; }
        let bytes = await blobs.read(oid);
        if (bytes.includes(0)) counts.binary++;
        else {
          counts.texts++;
          const text = rewrite(bytes.toString('latin1'));
          scan(`${place} ${shown}`, text);
          bytes = Buffer.from(text, 'latin1');
        }
        written.set(oid, createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest('hex'));
        await write(`M ${mode} inline ${quote(newName)}\ndata ${bytes.length}\n`);
        await write(bytes);
        await write('\n');
      } else if ((m = /^D (.+)$/.exec(line))) {
        const name = unquote(m[1]);
        if (!excluded(name)) await write(`D ${quote(rewrite(name))}\n`);
      } else if (line === '' || /^(mark|from|merge|reset|feature|done)\b/.test(line) || line === 'deleteall') await write(line + '\n');
      else throw new Error('unexpected command in the fast-export stream');
    }
    await blobs.close();
    importer.stdin.end();
    const [[exported], [imported]] = await Promise.all([exportClosed, importClosed]);
    if (exported !== 0) throw new Error('git fast-export failed');
    if (imported !== 0) throw new Error('git fast-import failed');
  } catch (e) {
    for (const child of children) if (child.exitCode === null) child.kill();
    await blobs.close();
    throw e;
  }
  return { findings, counts, tags: tags.length };
}

// The entries of a list with their line numbers. A line that does not fit is named by its number only, never its text.
function readList(option, file, parts) {
  const text = readFileOr(file, `cannot read the ${option} file`);
  const seen = new Set();
  const rows = text.split('\n').map((raw, i) => ({ line: i + 1, parts: raw.replace(/\r$/, '').split('\t') })).filter((r) => r.parts.join(''));
  for (const { line, parts: p } of rows) {
    if (p.length !== parts || p.some((v) => !v) || seen.has(p[0])) throw new Refusal(`${option} file line ${line} does not have ${parts} part${parts > 1 ? 's separated by a tab' : ''} or repeats an entry`);
    seen.add(p[0]);
  }
  return { text, rows };
}

// Everything the continuing mode needs, read and checked before anything is written.
function prepareContinue({ map, lists, published: publishedArg, positional: [source, clone, destArg] }) {
  const absolute = (cwd, ...args) => gitOut(cwd, ['rev-parse', '--path-format=absolute', ...args])?.trim().split('\n') ?? [];
  for (const [repo, what] of [[source, 'source'], [clone, 'public clone']]) {
    if (!fs.existsSync(repo) || !gitOut(repo, ['rev-parse', '--git-dir'])) throw new Refusal(`the ${what} is not a Git repository`);
    if (gitOut(repo, ['rev-parse', '--is-shallow-repository'])?.trim() !== 'false') throw new Refusal(`the ${what} does not hold its whole history; fetch it with --unshallow`);
  }
  const worktrees = (gitOut(source, ['worktree', 'list', '--porcelain', '-z']) ?? '').split('\0').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
  const privateDirs = [...absolute(source, '--git-dir', '--git-common-dir'), ...absolute(source, '--show-toplevel'), ...worktrees].flatMap((d) => quietly(() => fs.realpathSync(d)) ?? []);
  // The real place of a file, also of one that is still to be written.
  const real = (file) => quietly(() => fs.realpathSync(file)) ?? path.join(quietly(() => fs.realpathSync(path.dirname(path.resolve(file)))) ?? path.dirname(path.resolve(file)), path.basename(file));
  const isPrivate = (file) => privateDirs.some((d) => inside(real(file), d));
  for (const [option, file] of [['--map', map], ...Object.entries(lists)]) {
    if (isPrivate(file)) throw new Refusal(`the ${option} file is inside the private repository; keep it outside`);
  }
  const dest = path.resolve(destArg);
  if (isPrivate(dest)) throw new Refusal('the destination is inside the source');
  for (const [file, what] of [[dest, 'destination'], [path.resolve(lists['--commits-out']), '--commits-out file']]) {
    if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new Refusal(`the ${what} already exists`);
    if (!fs.existsSync(path.dirname(file))) throw new Refusal(`the parent folder of the ${what} does not exist`);
  }

  const pairs = parseMap(readFileOr(map, 'cannot read the --map file'));
  const optional = (option, parts) => lists[option] ? readList(option, lists[option], parts).rows : [];
  // A file that a list names, read from the folder of the list.
  const named = (option, { line, parts: [key, file] }) => [key, readFileOr(path.resolve(path.dirname(lists[option]), file), `${option} file line ${line}: cannot read the file it names`, null), line];
  const leaveOut = optional('--leave-out', 1).map(({ line, parts: [p] }) => ({ line, path: listedPath('--leave-out', line, p) }));
  const publicFiles = optional('--public-files', 2).map((row) => named('--public-files', row)).map(([p, content, line]) => ({ path: listedPath('--public-files', line, p), content }));
  const commits = readList('--commits', lists['--commits'], 2);
  for (const { line, parts } of commits.rows) if (!parts.every((id) => /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(id))) throw new Refusal(`--commits file line ${line} does not hold two whole commit ids`);
  const twin = new Map(commits.rows.map((r) => r.parts));

  // What is public already, and what is new.
  const ids = (cwd, ...args) => {
    const out = gitOut(cwd, ['rev-list', '--topo-order', '--reverse', ...args, '--']);
    if (out === null) throw new Refusal('cannot read the history');
    return out.split('\n').filter(Boolean);
  };
  const main = gitOut(source, ['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}'])?.trim(); // read once: a landing may move it meanwhile
  if (!main) throw new Refusal('the source has no main branch');
  const published = gitOut(clone, ['rev-parse', '--verify', '--quiet', `${publishedArg}^{commit}`])?.trim();
  if (!published) throw new Refusal('the public clone does not hold the published commit');
  const twins = [...twin].filter(([, id]) => id === published).map(([id]) => id);
  if (!twins.length) throw new Refusal('the published commit is not in the commit map');
  const all = new Set(ids(source, main));
  for (const id of twins) if (!all.has(id)) throw new Refusal(`${id}, the private commit of the published one, is not on the private main`);
  const isPublic = new Set(ids(clone, published));
  for (const id of ids(source, ...twins)) if (!isPublic.has(twin.get(id))) throw new Refusal(`${id} should be public already and has no place in the commit map that leads into the published history`);
  const news = ids(source, main, ...twins.map((id) => `^${id}`));
  const messages = new Map(optional('--messages', 2).map((row) => named('--messages', row)).map(([id, content, line]) => {
    if (!all.has(id) && !twin.has(id)) throw new Refusal(`--messages file line ${line} names no commit of the private main`);
    return [id, content];
  }));
  const objects = [source, clone].map((repo) => absolute(repo, '--git-path', 'objects')[0]);
  return { dest, pairs, leaveOut, publicFiles, messages, commits, twin, published, news, objects, out: lists['--commits-out'], format: gitOut(source, ['rev-parse', '--show-object-format'])?.trim() || 'sha1' };
}

function readFileOr(file, reason, encoding = 'utf8') {
  try { return fs.readFileSync(file, encoding); }
  catch (e) { throw new Refusal(`${reason} (${e.code ?? 'error'})`); }
}

// A path as Git writes it. Another spelling would match nothing and publish the file without a word.
function listedPath(option, line, p) {
  if (/^\/|\\|(^|\/)\.{0,2}\/|(^|\/)\.\.?$/.test(p) || (option === '--public-files' && p.endsWith('/'))) throw new Refusal(`${option} file line ${line} is not a path as Git writes it, from the top folder and with forward slashes`);
  return bytes(p);
}

async function continueHistory(job, scratch) {
  const env = { ...SOURCE_ENV, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_INDEX_FILE: path.join(scratch, 'index-now') };
  // The settings and merge rules of this computer stay out, so the same input gives the same ids everywhere.
  const run = (args, input = '', cwd = scratch) => spawnSync('git', ['--no-replace-objects', '-c', 'merge.directoryRenames=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args],
    { cwd, env, input: Buffer.from(input, 'latin1'), encoding: 'latin1', windowsHide: true, maxBuffer: 1 << 30 });
  const git = (args, input, cwd) => {
    const r = run(args, input, cwd);
    if (r.status !== 0) throw new Refusal(`git ${args[0]} failed`);
    return r.stdout.trim();
  };
  const created = (dir) => git(['init', '--quiet', '--bare', '--initial-branch=main', `--object-format=${job.format}`, dir], '', os.tmpdir());
  created(scratch);
  fs.writeFileSync(path.join(scratch, 'objects/info/alternates'), job.objects.map((d) => d + '\n').join(''));
  const store = (type, content) => git(['hash-object', '-t', type, '-w', '--stdin'], content);
  const empty = git(['mktree']);
  if (run(['merge-tree', '--write-tree', `--merge-base=${empty}`, empty, empty]).status !== 0) throw new Refusal('this mode needs Git 2.45 or newer');

  const rewrite = publicReplacer(job.pairs);
  const names = new Map();
  const nameOf = (p) => { if (!names.has(p)) names.set(p, rewrite(p)); return names.get(p); };
  const leaveOut = job.leaveOut.map((l) => ({ ...l, name: rewrite(l.path) }));
  const under = (entry, p) => entry.endsWith('/') ? p.startsWith(entry) : p === entry;
  // Both spellings count: a private text that reaches over a folder's slash gives its files a name outside that folder.
  const listedOut = (file, name) => {
    const hits = leaveOut.filter((l) => under(l.path, file) || under(l.name, name));
    for (const l of hits) l.used = true;
    return hits.length > 0;
  };
  const publicFiles = new Map(job.publicFiles.map((f) => [rewrite(f.path), store('blob', f.content)]));

  const versions = new Map(); // file version -> its public one
  const version = async (oid) => {
    if (!versions.has(oid)) {
      const content = await blobs.read(oid);
      const text = content.toString('latin1');
      const next = content.includes(0) ? text : rewrite(text);
      versions.set(oid, next === text ? oid : store('blob', next));
    }
    return versions.get(oid);
  };
  const stateVersion = async (commit, oid) => {
    const content = await blobs.read(oid);
    let state;
    try { state = JSON.parse(content.toString('utf8')); }
    catch { throw new Refusal(`${commit}: ${STATE} is not JSON; give it a public version with --public-files`); }
    return store('blob', rewrite(bytes(JSON.stringify({ ...state, previous: null, history: [] }, null, 2) + '\n')));
  };
  const writeTree = (entries, base) => {
    fs.rmSync(env.GIT_INDEX_FILE, { force: true });
    if (base) git(['read-tree', base]);
    git(['update-index', '-z', '--index-info'], entries.map(([mode, oid, name]) => `${mode} ${oid}\t${name}\0`).join(''));
    return git(['write-tree']);
  };
  // A tree with the lists applied and without the files that have a public version: those join after the merge.
  const trees = new Map();
  // `gone`: the public names left out on the private side, which a public tree cannot tell from its own names.
  const publicTree = async (commit, tree, gone) => {
    if (!trees.has(tree)) {
      const entries = new Map();
      const programs = new Set();
      const left = new Set();
      for (const line of git(['ls-tree', '-r', '-z', tree]).split('\0').filter(Boolean)) {
        const [, mode, oid, file] = /^(\d+) \w+ (\w+)\t([^]*)$/.exec(line);
        const name = nameOf(file);
        if (publicFiles.has(name)) { if (mode === '100755') programs.add(name); continue; }
        if (gone?.has(name) || listedOut(file, name) || excluded(file) || excluded(name)) { left.add(name); continue; }
        if (entries.has(name)) throw new Refusal(`${commit}: two files would get the public name ${shown(name)}`);
        entries.set(name, [mode, mode === '160000' ? oid : name === nameOf(STATE) ? await stateVersion(commit, oid) : await version(oid), name, oid]);
      }
      trees.set(tree, { tree: entries.size ? writeTree([...entries.values()]) : empty, programs, left, state: entries.get(nameOf(STATE)) });
    }
    return trees.get(tree);
  };
  const shown = (name) => Buffer.from(name, 'latin1').toString('utf8');
  const merge = (commit, base, ours, theirs) => {
    if (base === theirs || ours === theirs) return ours;
    if (base === ours) return theirs;
    const r = run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', `--merge-base=${base}`, ours, theirs]);
    const [tree, ...files] = r.stdout.split('\0').filter(Boolean);
    if (r.status === 1) throw new Refusal(`${commit}: merge conflict in ${files.map(shown).join(', ')}; give the file a public version with --public-files, or change the private main`);
    if (r.status !== 0) throw new Refusal('git merge-tree failed');
    return tree;
  };

  const FIELDS = ['%H', '%T', '%P', '%an <%ae>', '%ad', '%cn <%ce>', '%cd', '%B'];
  const facts = git(['rev-list', '--stdin', '--no-walk=unsorted', '--no-commit-header', '--encoding=UTF-8', '--date=raw', `--format=${FIELDS.join('%x00')}%x00`], job.news.join('\n') + '\n').split('\0');
  const twin = new Map(job.twin);
  const bare = new Map(); // new public commit -> its tree before the public versions join
  const lines = [];
  const blobs = objectReader(scratch);
  try {
    for (let i = 0; i < job.news.length; i++) {
      const [head, tree, parentList, author, authored, committer, committed, message] = facts.slice(i * FIELDS.length, (i + 1) * FIELDS.length);
      const commit = head.trim();
      if (commit !== job.news[i]) throw new Refusal('git rev-list gave another order');
      const parents = parentList.split(' ').filter(Boolean);
      const treeOf = (id) => git(['rev-parse', `${id}^{tree}`]);
      const theirs = await publicTree(commit, tree);
      let result = theirs.tree;
      if (parents.length) {
        const first = twin.get(parents[0]);
        const base = await publicTree(commit, treeOf(parents[0]));
        let ours = bare.get(first) ?? (await publicTree(commit, treeOf(first), base.left)).tree;
        // The private state file is taken whole: a public one that was written by hand would conflict.
        if (theirs.state && theirs.state[3] !== base.state?.[3]) ours = writeTree([theirs.state], ours);
        result = merge(commit, base.tree, ours, theirs.tree);
      }
      const full = publicFiles.size ? writeTree([...publicFiles].map(([name, oid]) => [theirs.programs.has(name) ? '100755' : '100644', oid, name]), result) : result;
      const text = job.messages.has(commit) ? job.messages.get(commit).toString('latin1') : rewrite(message);
      const id = store('commit', [`tree ${full}`, ...parents.map((p) => `parent ${twin.get(p)}`), `author ${rewrite(author)} ${authored}`, `committer ${rewrite(committer)} ${committed}`, '', text].join('\n'));
      twin.set(commit, id);
      bare.set(id, result);
      lines.push(`${commit}\t${id}\n`);
    }
  } finally { await blobs.close(); }

  const tip = twin.get(job.news.at(-1)); // parents come first, so the last one is main
  git(['update-ref', 'refs/heads/main', tip]);
  try {
    // Only what main reaches goes over, so the copy cannot hold a private commit or file version.
    created(job.dest);
    git(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', scratch, 'refs/heads/main:refs/heads/main'], '', job.dest);
    if (git(['rev-parse', 'refs/heads/main'], '', job.dest) !== tip) throw new Refusal('the copy does not hold the new main');
    const { text } = job.commits;
    fs.writeFileSync(job.out, text + (!text || text.endsWith('\n') ? '' : '\n') + lines.join(''), { flag: 'wx' });
  } catch (e) {
    fs.rmSync(job.dest, { recursive: true, force: true, maxRetries: 3 }); // this run made it: prepareContinue saw that nothing was there
    throw e;
  }
  for (const { line, used } of leaveOut) if (!used) console.log(`note: --leave-out file line ${line} matches no file`);
  console.log(`copy: ${lines.length} new commits after ${job.published}\nmain: ${tip}`);
}

async function mainContinue(opts) {
  const job = prepareContinue(opts);
  if (!job.news.length) {
    console.log('nothing new: the private main is public already; nothing was written');
    return 0;
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-export-'));
  try { await continueHistory(job, scratch); }
  finally { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }); }
  return 0;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.published) return mainContinue(opts);
  const job = prepare(opts);
  const init = spawnSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', `--object-format=${job.format}`, job.dest], { windowsHide: true });
  if (init.status !== 0) throw new Refusal('cannot create the destination repository');
  let result;
  try { result = await exportHistory(job, opts.publics); }
  catch (e) {
    console.error(`export-public-history: ${e.message}; the destination is incomplete and was left in place`);
    return 2;
  }
  const { findings, counts } = result;
  const copied = gitOut(job.dest, ['rev-list', '--count', 'refs/heads/main'])?.trim();
  for (const f of findings) console.log(f);
  console.log(`copy: ${copied} commits, ${result.tags} release tags`);
  console.log(`private scan: ${counts.commits} commits, ${counts.tags} tags, ${counts.names} file names, ${counts.texts} text file versions scanned, ${counts.binary} binary skipped, ${findings.length} matches`);
  return findings.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error(`export-public-history: ${e instanceof Refusal ? e.message : `unexpected error (${e.code ?? e.name})`}`);
    process.exitCode = 2;
  });
}
