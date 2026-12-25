#!/usr/bin/env node
// Looks for private texts in everything a public copy adds to the published history, before anybody pushes it (DH-2919).
// Usage:
//   node scripts/scan-public-range.mjs --map <file> [--list <file>]... [--public <text>]... <copy> <published commit>
// It goes through each commit that main of the copy has and the published commit has not, so a file that came and went is
// seen too: added lines, new file names, the message, author and committer, and the bytes of added or changed binary
// files. For a merge only what none of its parents has counts. It looks for home folder paths and private e-mail addresses
// (src/private-material.mjs), the private texts of the map, the words of each list and the name of this computer.
//   --map     private text, tab, replacement: the file of scripts/export-public-history.mjs
//   --list    one word or phrase per line, as often as needed
//   --public  a text reviewed as not private, which is skipped
// Each match prints as commit, place and category, never the text. Each added or changed binary file is listed for a look
// by eye as well, because words in its compressed parts are not found. A word in a binary file also counts inside a longer
// one, so a very short word can match by chance. Exit 0 without a match, 1 with matches, 2 when something cannot be read or
// the published commit is not an ancestor of main.
import fs from 'node:fs';
import os from 'node:os';
import { hostMatcher, scanText, termMatcher } from '../src/private-material.mjs';
import { isMain } from '../src/util.mjs';
import { gitOut, objectReader, parseMap, Refusal } from './export-public-history.mjs';

const USAGE = 'usage: scan-public-range.mjs --map <file> [--list <file>]... [--public <text>]... <copy> <published commit>';

function parseArgs(argv) {
  const opts = { '--map': [], '--list': [], '--public': [], positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { opts.positional.push(a); continue; }
    if (!Object.hasOwn(opts, a)) throw new Refusal('unknown option');
    if (!argv[++i]) throw new Refusal(`${a} needs a value`);
    opts[a].push(argv[i]);
  }
  if (opts['--map'].length !== 1 || opts.positional.length !== 2) throw new Refusal(USAGE);
  return opts;
}

function read(file, what) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (e) { throw new Refusal(`cannot read the ${what} (${e.code ?? 'error'})`); }
}

const linesOf = (text) => text.split(/\r?\n/);

// The files a commit changes against all its parents: [{ name, isNew, oid, before }], `before` the parents' versions.
function changedFiles(git, commit) {
  const parts = git('diff-tree', '-r', '-z', '-c', '-M', '--root', '--raw', '--no-abbrev', '--no-commit-id', commit).split('\0');
  const files = [];
  for (let i = 0; parts[i]; i++) {
    const [, colons, facts] = /^(:+)(.*)$/.exec(parts[i]);
    const parents = colons.length;
    const fields = facts.split(' ');
    const [mode, oid, status] = [fields[parents], fields[2 * parents + 1], fields[2 * parents + 2]];
    // One parent: a renamed file gives its old name first. A merge gives the new name only.
    if (parents === 1 && /^[RC]/.test(status)) i++;
    const name = parts[++i];
    if (/^0+$/.test(mode)) continue; // deleted
    const before = fields.slice(parents + 1, 2 * parents + 1).filter((id) => !/^0+$/.test(id));
    files.push({ name, isNew: /^[ARC]+\d*$/.test(status), oid: mode === '160000' ? null : oid, before });
  }
  return files;
}

async function main(argv) {
  const opts = parseArgs(argv);
  const words = [...parseMap(read(opts['--map'][0], 'map file')).keys(),
    ...opts['--list'].flatMap((file, i) => linesOf(read(file, `--list file number ${i + 1}`)))].map((w) => w.trim()).filter(Boolean);
  const [copy, publishedArg] = opts.positional;
  if (!fs.existsSync(copy) || !gitOut(copy, ['rev-parse', '--git-dir'])) throw new Refusal('the copy is not a Git repository');
  const git = (...args) => {
    const out = gitOut(copy, args);
    if (out === null) throw new Refusal(`git ${args[0]} failed`);
    return out;
  };
  const commitOf = (name) => gitOut(copy, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])?.trim();
  const [published, tip] = [commitOf(publishedArg), commitOf('refs/heads/main')];
  if (!published) throw new Refusal('the copy has no such commit as the published one');
  if (!tip) throw new Refusal('the copy has no main branch');
  if (gitOut(copy, ['merge-base', '--is-ancestor', published, tip]) === null) throw new Refusal('the published commit is not an ancestor of main in the copy');

  const [term, host] = [termMatcher(words), hostMatcher(os.hostname())];
  const reviewed = (text) => opts['--public'].reduce((s, p) => s.replaceAll(p, ''), text);
  const scan = (text) => scanText(reviewed(text), term, host);
  // In a binary file any byte may stand beside a word, so a word counts there inside a longer one too.
  const within = (list) => { const small = list.map((w) => w.toLowerCase()); return (line) => { const l = line.toLowerCase(); return small.some((w) => l.includes(w)); }; };
  const label = os.hostname().split('.')[0];
  const [termWithin, hostWithin] = [within(words), within(host(label) ? [label] : [])];
  // Without its zero bytes a text of two bytes a letter reads as plain text.
  const scanBinary = (text) => [...new Set([text, text.replaceAll('\0', '')].flatMap((t) => scanText(reviewed(t), termWithin, hostWithin)).map((f) => f.category))];

  const counts = { commits: 0, names: 0, versions: 0, binary: 0, matches: 0 };
  const report = (place, category) => { counts.matches++; console.log(`${place}: ${category}`); };
  const blobs = objectReader(copy);
  try {
    for (const commit of git('rev-list', '--reverse', '--topo-order', `${published}..${tip}`).split('\n').filter(Boolean)) {
      counts.commits++;
      const raw = git('cat-file', 'commit', commit);
      const end = raw.indexOf('\n\n');
      for (const line of raw.slice(0, end).split('\n')) {
        const [, key, value] = /^(\S*) (.*)$/.exec(line) ?? [null, '', line];
        if (key === 'tree' || key === 'parent') continue;
        for (const f of scan(value)) report(`${commit} ${['author', 'committer'].includes(key) ? key : 'header'}`, f.category);
      }
      for (const f of scan(raw.slice(end + 2))) report(`${commit} message:${f.line}`, f.category);
      for (const { name, isNew, oid, before } of changedFiles(git, commit)) {
        const inName = scan(name);
        if (isNew) {
          counts.names++;
          for (const category of new Set(inName.map((f) => f.category))) report(`${commit} file name`, category);
        }
        const place = `${commit} ${inName.length ? '(file with a private name)' : name.replace(/[\x00-\x1f\x7f]/g, '?')}`;
        counts.versions++;
        if (!oid || before.includes(oid)) continue;
        const bytes = await blobs.read(oid);
        const text = bytes.toString('utf8');
        if (bytes.includes(0)) {
          for (const category of scanBinary(text)) report(place, category);
          counts.binary++;
          console.log(`${place}: binary file, look at it`);
          continue;
        }
        const found = scan(text);
        if (!found.length) continue;
        const lines = linesOf(text);
        const old = new Set();
        for (const id of before) for (const line of linesOf((await blobs.read(id)).toString('utf8'))) old.add(line);
        for (const f of found) if (!old.has(lines[f.line - 1])) report(`${place}:${f.line}`, f.category);
      }
    }
  } finally { await blobs.close(); }
  console.log(`range scan: ${counts.commits} commits, ${counts.names} file names, ${counts.versions} file versions, ${counts.binary} binary files to look at, ${counts.matches} matches`);
  return counts.matches ? 1 : 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error(`scan-public-range: ${e instanceof Refusal ? e.message : `unexpected error (${e.code ?? e.name})`}`);
    process.exitCode = 2;
  });
}
