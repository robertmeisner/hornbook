#!/usr/bin/env node
// The groom's scripted context pack (DH-1053): a deterministic, model-free summary of the repository files a task names,
// the test-file naming convention and the project's check command, so the drafter starts from it instead of exploring
// freely. It always writes the pack, and a list it cannot fill says so in its own words.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST_NAMES, STATE_DIRS } from './names.mjs';

const MAX_FILES = 40;
const MAX_LINES = 3;
const MAX_LINE_CHARS = 200;
const MAX_STORED_LINES = 40;
const MAX_WORDS = 80;
const MAX_FILE_BYTES = 200_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.archon', ...STATE_DIRS]);
const SKIP_FILE = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|7z|rar|exe|dll|so|dylib|bin|woff2?|ttf|eot|mp[34]|avi|mov|lock)$/i;
const STOP = new Set(`a about above after again against all also an and any are as at be because been before being below
  between both but by can could did do does doing down during each few for from further had has have having he her here
  hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other our
  ours out over own same she should so some such than that the their them then there these they this those through to too
  under until up very was we were what when where which while who whom why will with would you your`.split(/\s+/));

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The task's distinctive words: its title first, then its sections, in the order they are read.
function taskWords(task) {
  const text = [task?.meta?.title, ...Object.values(task?.sections ?? {})].filter((v) => typeof v === 'string').join('\n');
  const words = [];
  const seen = new Set();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*/g)) {
    const word = m[0].toLowerCase();
    if (word.length >= 4 && !STOP.has(word) && !seen.has(word)) { seen.add(word); words.push(word); }
    if (words.length >= MAX_WORDS) break;
  }
  return words;
}

const taskPaths = (task) => (Array.isArray(task?.meta?.paths) ? task.meta.paths : []).filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim().toLowerCase());

// A file the pack may read: never hidden, a key, a binary or a generated harness path.
const KEY_FILE = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;
const readable = (rel) => {
  const parts = rel.split('/');
  const base = parts.at(-1);
  return !parts.some((p) => p.startsWith('.') || SKIP_DIRS.has(p)) && !SKIP_FILE.test(base) && !KEY_FILE.test(base);
};

// A regular file only: a tracked symbolic link could copy its target, even one outside the checkout, into the pack.
const regular = (root, rel) => { try { return fs.lstatSync(path.join(root, rel)).isFile(); } catch { return false; } };

// The files the project tracks, plus the untracked files git lists, but not those git ignores: a local env file or key is never read into the pack.
function tracked(root) {
  const res = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return res.status === 0 && typeof res.stdout === 'string' ? res.stdout.split('\0').filter(Boolean) : null;
}

function walk(root) {
  const out = [];
  const visit = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) visit(child); }
      else if (entry.isFile() && readable(child)) out.push(child);
    }
  };
  visit('');
  return out.sort();
}

// One read of every file: the words each file holds in its path or contents, and the lines that match, kept short.
function scan(root, files, words, needles) {
  const whole = words.length ? new RegExp(words.map(escape).join('|'), 'gi') : null;
  const frequency = new Map(words.map((w) => [w, 0]));
  const rows = [];
  for (const rel of files) {
    const lower = rel.toLowerCase();
    const pathWords = words.filter((w) => lower.includes(w));
    const pathHits = needles.filter((n) => lower.includes(n));
    const content = new Set();
    const lines = [];
    let text = '';
    try {
      const file = path.join(root, rel);
      if (fs.statSync(file).size <= MAX_FILE_BYTES) text = fs.readFileSync(file, 'utf8');
    } catch { /* an unreadable file matches by its path only */ }
    if (whole && text && !text.includes('\0')) {
      for (const [i, line] of text.split('\n').entries()) {
        const found = new Set([...line.matchAll(whole)].map((m) => m[0].toLowerCase()));
        for (const word of found) content.add(word);
        if (found.size && lines.length < MAX_STORED_LINES) lines.push({ n: i + 1, text: line.trim().slice(0, MAX_LINE_CHARS), words: found });
      }
    }
    for (const word of new Set([...pathWords, ...content])) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    rows.push({ rel, pathWords, pathHits, content, lines });
  }
  return { frequency, rows };
}

// A test file is named like one, not merely kept in a test folder: a helper under test/ has no naming convention to report.
const isTestFile = (rel) => {
  const base = rel.split('/').at(-1);
  return /\.(test|spec)\.[^.]+$/.test(base) || /^test[_-][^/]+$/.test(base) || /[_-]test\.[^.]+$/.test(base);
};

const patternOf = (rel) => {
  const base = rel.split('/').at(-1);
  const dotted = base.match(/\.(?:test|spec)\.[^.]+$/);
  if (dotted) return `*${dotted[0]}`;
  if (/^test[_-]/.test(base)) return `test_*${path.extname(base)}`;
  return `*_test${path.extname(base)}`;
};

// The naming convention most of the repository's own test files follow, and where they sit.
function convention(files) {
  const patterns = new Map();
  for (const rel of files.filter(isTestFile)) {
    const pattern = patternOf(rel);
    const entry = patterns.get(pattern) ?? { pattern, dirs: new Map(), count: 0 };
    entry.count++;
    const dir = path.posix.dirname(rel);
    entry.dirs.set(dir, (entry.dirs.get(dir) ?? 0) + 1);
    patterns.set(pattern, entry);
  }
  if (!patterns.size) return { line: "The repository's test-file naming convention is unknown: no test file named in a common pattern was found.", pattern: null };
  const best = [...patterns.values()].sort((a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern))[0];
  const [dir] = [...best.dirs].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const where = dir === '.' ? 'at the repository root' : `under \`${dir}/\``;
  return { line: `Test files are named \`${best.pattern}\` ${where} (${best.count} found).`, pattern: best.pattern };
}

// The check command the project's manifest names; the quick tier's command stands in when the plain one is absent.
function checkCommand(root) {
  for (const name of MANIFEST_NAMES) {
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')); } catch { continue; }
    const found = [[manifest?.checks?.test, 'checks.test'], [manifest?.checkTiers?.quick?.test, 'checkTiers.quick.test'],
      [manifest?.checkTiers?.full?.test, 'checkTiers.full.test']].find(([command]) => typeof command === 'string' && command.trim());
    if (found) return { line: `\`${found[0].trim()}\` (${found[1]} in ${name})`, text: found[0].trim() };
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (typeof pkg?.scripts?.test === 'string' && pkg.scripts.test.trim()) return { line: '`npm test` (scripts.test in package.json)', text: 'npm test' };
  } catch { /* no package.json */ }
  return { line: "The project's manifest names no check command.", text: null };
}

const outDir = process.argv[2];
if (!outDir) {
  console.error('context-pack: usage: node context-pack.mjs <artifacts folder>');
  process.exit(2);
}
const artifacts = path.resolve(outDir);
const root = process.cwd();
let task = null;
try { task = JSON.parse(fs.readFileSync(path.join(artifacts, 'task.json'), 'utf8')); } catch { /* reported in the pack */ }

const words = task ? taskWords(task) : [];
const needles = task ? taskPaths(task) : [];
const files = (tracked(root) ?? walk(root)).filter((rel) => readable(rel) && regular(root, rel)).sort();
const { frequency, rows } = scan(root, files, words, needles);
// A word most files hold is not distinctive; one no file holds matches nothing.
const common = Math.max(20, Math.ceil(files.length / 20));
const keep = new Set(words.filter((w) => frequency.get(w) >= 1 && frequency.get(w) <= common));
const scored = rows.map((row) => {
  const content = [...row.content].filter((w) => keep.has(w));
  return { ...row, content, score: row.pathHits.length * 5 + row.pathWords.filter((w) => keep.has(w)).length * 2 + content.length };
}).filter((row) => row.score > 0).sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
const picked = scored.slice(0, MAX_FILES);
const filesText = picked.length ? picked.map((row) => {
  const shown = row.lines.filter((l) => [...l.words].some((w) => keep.has(w))).slice(0, MAX_LINES);
  const body = shown.length ? shown.map((l) => `  - ${l.n}: ${l.text}`).join('\n') : '  - matched by its path';
  return `- \`${row.rel}\`\n${body}`;
}).join('\n') : "No repository file matches the task's distinctive words.";
const tests = convention(files);
const check = checkCommand(root);
// The product owner's declines no later approval answered (DH-2256), quoted as recorded, newest first.
const declines = Array.isArray(task?.declines) ? task.declines : [];
const quote = (words) => String(words).split('\n').map((l) => `> ${l}`).join('\n');
const declinesText = declines.length ? `
## Product owner declines

The product owner declined an earlier version of this task ${declines.every((d) => d.summary === undefined) ? 'with these words' : 'as follows; a text marked as a summary is the account of whoever recorded the decision'}. The new version must follow them and must not bring back what a decline refused.

${declines.map((d) => `- Version ${String(d.version ?? 'unknown').slice(0, 12)}, ${d.at ?? 'date unknown'}${d.person ? `, ${d.person}` : ''}${d.source ? `, ${d.source}` : ''}${d.summary === undefined ? '' : ', a summary of the decision'}:\n\n${quote(d.summary ?? d.words)}`).join('\n\n')}
` : '';

const pack = `# Context pack${typeof task?.meta?.id === 'string' ? ` for ${task.meta.id}` : ''}

Written by \`context-pack.mjs\` with no model call, before the drafter starts. Read it first; exploring outside it needs a reason in the draft's Implementation Notes.
${task ? '' : '\nNo readable `task.json` was found in the artifacts folder, so no distinctive word could be taken from the task.\n'}${declinesText}
## Matching files${scored.length ? ` (${picked.length} of ${scored.length})` : ''}

${filesText}

## Test-file naming convention

${tests.line}

## Check command

${check.line}
`;
fs.mkdirSync(artifacts, { recursive: true });
fs.writeFileSync(path.join(artifacts, 'context-pack.md'), pack);
console.log(`context-pack: ${picked.length} of ${scored.length} file(s), tests ${tests.pattern ?? 'unknown'}, check ${check.text ?? 'unknown'}`);
