#!/usr/bin/env node
// Finds home-folder paths, private e-mail addresses and listed private terms in files, printing only path, line and
// category, never the matched text (DH-1955). Usage:
//   node scripts/scan-private-material.mjs [--list <file>] [--exclude <prefix>]... <path>...
// A directory that is the root of a Git checkout is scanned by its tracked files; any other directory is walked. The exact
// path docs/costs.md (relative to each scanned directory) is never opened. Exit 1 on any match, 0 on none, 2 on an error.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const COSTS = 'docs/costs.md';
const SEP = String.raw`(?:\\+|/)`;
// Not preceded by a word character, `$`, `}`, `)`, `.` or `-`, so a relative path such as `$T/home/xdg` is no match; nor by
// `>`, so a path after a placeholder such as `<T>\home\x` is no match either.
const HOME = new RegExp(String.raw`(?<![\w$}).\->])(?:${SEP}home${SEP}|${SEP}Users${SEP}|[A-Za-z]:${SEP}Users${SEP})([<\w][\w.<>-]*)`, 'g');
const PLACEHOLDER_NAMES = new Set(['alice', 'bob', 'carol', 'me', 'u', 'x', 'someone', 'tester', 'user', 'you', 'bench', 'codex', 'ok']);
const EMAIL = /([\w.+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![\w.-]*\w)/g;
const PUBLIC_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$|\.(?:invalid|test)$/i;

const privateName = (raw) => {
  const name = raw.replace(/[.-]+$/, '');
  return !name.startsWith('<') && !PLACEHOLDER_NAMES.has(name.toLowerCase()) && !name.toLowerCase().startsWith('a-person');
};

function homePath(line) {
  for (const m of line.matchAll(HOME)) if (privateName(m[1])) return true;
  return false;
}

function email(line) {
  for (const m of line.matchAll(EMAIL)) {
    if (PUBLIC_DOMAIN.test(m[2])) continue;
    // The user part of a `<scheme>://user@host` URL, ssh://git@host/ included.
    const token = line.slice(0, m.index).split(/[\s'"`(<\[]/).pop();
    if (token.includes('://')) continue;
    // An SSH remote git@host:path, also in a rewrite key such as url.git@host:.
    if (/(?:^|\.)git$/.test(m[1]) && /^[:/]/.test(line[m.index + m[0].length] ?? '')) continue;
    return true;
  }
  return false;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function termMatcher(terms) {
  const words = terms.map((t) => t.trim()).filter(Boolean);
  if (!words.length) return () => false;
  const re = new RegExp(String.raw`(?<!\w)(?:${words.map(escape).join('|')})(?!\w)`, 'i');
  return (line) => re.test(line);
}

// Categories found per line of a text: [{ line, category }], no values.
export function scanText(text, term = () => false) {
  const found = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (homePath(line)) found.push({ line: i + 1, category: 'home-path' });
    if (email(line)) found.push({ line: i + 1, category: 'email' });
    if (term(line)) found.push({ line: i + 1, category: 'term' });
  });
  return found;
}

const posix = (p) => p.split(path.sep).join('/');
const skipped = (rel, display, excludes) => [rel, display].some((p) => p === COSTS || p.startsWith(COSTS + '/'))
  || excludes.some((x) => rel.startsWith(x) || display.startsWith(x));

function* walk(dir, rel, display, excludes) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + entry.name : entry.name;
    const d = posix(path.join(display, entry.name));
    if (entry.name === '.git' || skipped(r, d, excludes)) continue;
    if (entry.isDirectory()) yield* walk(path.join(dir, entry.name), r, d, excludes);
    else if (entry.isFile()) yield { file: path.join(dir, entry.name), display: d };
  }
}

function* files(arg, excludes) {
  const display = posix(path.normalize(arg));
  const st = fs.statSync(arg);
  if (!st.isDirectory()) {
    if (!skipped(display, display, excludes)) yield { file: arg, display };
    return;
  }
  if (!fs.existsSync(path.join(arg, '.git'))) return yield* walk(arg, '', display, excludes);
  const tracked = execFileSync('git', ['-C', arg, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  for (const rel of tracked.split('\0').filter(Boolean)) {
    const d = posix(path.join(display, rel));
    if (!skipped(rel, d, excludes)) yield { file: path.join(arg, rel), display: d };
  }
}

// Scans the named paths; returns findings (path, line, category), counts and per-file errors (path and code only).
export function scan(paths, { terms = [], excludes = [] } = {}) {
  const term = termMatcher(terms);
  const result = { findings: [], files: 0, binary: 0, errors: [] };
  for (const arg of paths) {
    for (const { file, display } of files(arg, excludes)) {
      let bytes;
      try {
        if (!fs.lstatSync(file).isFile()) continue; // tracked links and submodules are not followed
        bytes = fs.readFileSync(file);
      } catch (e) {
        if (e.code !== 'ENOENT') result.errors.push({ path: display, code: e.code ?? 'error' });
        continue;
      }
      if (bytes.includes(0)) { result.binary++; continue; }
      result.files++;
      for (const f of scanText(bytes.toString('utf8'), term)) result.findings.push({ path: display, ...f });
    }
  }
  return result;
}

function main(argv) {
  const paths = [];
  const excludes = [];
  let list = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list' || a === '--exclude') {
      const v = argv[++i];
      if (!v) throw new Error(`${a} needs a value`);
      if (a === '--list') list = v;
      else excludes.push(posix(path.normalize(v)).replace(/\/$/, ''));
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else paths.push(a);
  }
  if (!paths.length) throw new Error('usage: scan-private-material.mjs [--list <file>] [--exclude <prefix>]... <path>...');
  let terms = [];
  if (list) {
    try { terms = fs.readFileSync(list, 'utf8').split(/\r?\n/); }
    catch (e) { throw new Error(`cannot read the --list file (${e.code ?? 'error'})`); }
  }
  for (const p of paths) if (!fs.existsSync(p)) throw new Error(`no such path: ${p}`);
  const r = scan(paths, { terms, excludes });
  for (const f of r.findings) console.log(`${f.path}:${f.line}: ${f.category}`);
  for (const e of r.errors) console.error(`${e.path}: unreadable (${e.code})`);
  console.log(`private scan: ${r.files} files scanned, ${r.binary} binary skipped, ${r.findings.length} matches`);
  return r.errors.length ? 2 : r.findings.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error(`scan-private-material: ${e.message}`); process.exitCode = 2; }
}
