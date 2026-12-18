#!/usr/bin/env node
// Writes main's history and its release tags into a new bare repository with each private text of a map file replaced,
// then scans what it wrote and prints each match's place and category, never a value (DH-2384). Usage:
//   node scripts/export-public-history.mjs --map <file> [--public <text>]... <source> <destination>
// The map file holds one `<private text><TAB><replacement>` pair per line; a private text is replaced in any letter case
// (A to Z, even inside longer words) and with each slash written as a slash, a backslash or a run of backslashes (see
// replacer). docs/costs.md is left out and its file versions are never read. Exit 0 when the scan finds nothing, 1 when
// it finds matches, 2 on a refusal or error.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanText, termMatcher } from './scan-private-material.mjs';

const COSTS = 'docs/costs.md';
const RELEASE = /^refs\/tags\/v?\d+\.\d+\.\d+$/;
const SOURCE_ENV = { ...process.env, GIT_NO_LAZY_FETCH: '1' };
const USAGE = 'usage: export-public-history.mjs --map <file> [--public <text>]... <source> <destination>';

class Refusal extends Error {}

function parseArgs(argv) {
  const opts = { map: null, publics: [], positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--map' || a === '--public') {
      const v = argv[++i];
      if (!v) throw new Refusal(`${a} needs a value`);
      if (a === '--map') opts.map = v;
      else opts.publics.push(v);
    } else if (a.startsWith('--')) throw new Refusal(`unknown option ${a}`);
    else opts.positional.push(a);
  }
  if (!opts.map || opts.positional.length !== 2) throw new Refusal(USAGE);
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
export function replacer(pairs) {
  const bytes = (s) => Buffer.from(s, 'utf8').toString('latin1');
  const table = [...pairs].map(([k, v]) => [bytes(k), bytes(v)]).sort((a, b) => b[0].length - a[0].length);
  if (!table.length) return (s) => s;
  const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[A-Za-z]/g, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
  const pattern = (k) => k.split(SEPARATOR).map(literal).join(String.raw`(?:\\+|\/)`);
  const re = new RegExp(table.map(([k]) => `(${pattern(k)})`).join('|'), 'g');
  return (s) => s.replace(re, (m, ...groups) => {
    const [k, v] = table[groups.slice(0, table.length).findIndex((g) => g !== undefined)];
    return /[\\/]/.test(k) ? v.replace(SEPARATOR, m.match(/\\+|\//)[0]) : v;
  });
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

function gitOut(cwd, args) {
  const r = spawnSync('git', ['--no-replace-objects', ...args], { cwd, encoding: 'utf8', env: SOURCE_ENV, windowsHide: true, maxBuffer: 1 << 26 });
  return r.status === 0 ? r.stdout : null;
}

function prepare(opts) {
  const [sourceArg, destArg] = opts.positional;
  let mapText;
  try { mapText = fs.readFileSync(opts.map, 'utf8'); }
  catch (e) { throw new Refusal(`cannot read the map file (${e.code ?? 'error'})`); }
  const pairs = parseMap(mapText);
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
  const cat = start(['--no-replace-objects', 'cat-file', '--batch'], source, ['pipe', 'pipe', 'ignore'], SOURCE_ENV);
  const importer = start(['fast-import', '--quiet'], dest, ['pipe', 'ignore', 'ignore'], process.env);
  const exportClosed = once(exporter, 'close');
  const importClosed = once(importer, 'close');
  for (const s of [cat.stdin, importer.stdin]) s.on('error', () => {});
  const input = new Reader(exporter.stdout);
  const blobs = new Reader(cat.stdout);
  const write = async (chunk) => {
    if (!importer.stdin.write(typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk)) await once(importer.stdin, 'drain');
  };
  const readBlob = async (oid) => {
    cat.stdin.write(oid + '\n');
    const head = /^\S+ blob (\d+)$/.exec(await blobs.line() ?? '');
    if (!head) throw new Error('cannot read a file version from the source');
    const bytes = await blobs.bytes(Number(head[1]));
    await blobs.bytes(1);
    return bytes;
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
        let bytes = await readBlob(oid);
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
    cat.stdin.end();
    importer.stdin.end();
    const [[exported], [imported]] = await Promise.all([exportClosed, importClosed]);
    if (exported !== 0) throw new Error('git fast-export failed');
    if (imported !== 0) throw new Error('git fast-import failed');
  } catch (e) {
    for (const child of children) if (child.exitCode === null) child.kill();
    throw e;
  }
  return { findings, counts, tags: tags.length };
}

async function main(argv) {
  const opts = parseArgs(argv);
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error(`export-public-history: ${e instanceof Refusal ? e.message : `unexpected error (${e.code ?? e.name})`}`);
    process.exitCode = 2;
  });
}
