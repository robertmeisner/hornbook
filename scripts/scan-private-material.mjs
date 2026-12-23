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
import { scanText, termMatcher } from '../src/private-material.mjs';

export { scanText, termMatcher };

const COSTS = 'docs/costs.md';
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

// Node resolves links in import.meta.url but not in argv[1], so compare resolved paths; one that does not resolve is no direct start.
const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error(`scan-private-material: ${e.message}`); process.exitCode = 2; }
}
