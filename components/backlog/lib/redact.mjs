// hb task redact (DH-2191): the backlog branch's history rewritten with each listed string replaced by <private-n>, and
// every fingerprint that cited the old text carried into the records that cite it, so the rewritten ledger reads the
// same. Receipt file names, authors, committers and dates stay. Nothing here moves a ref: the caller checks the
// rewritten head and pushes it.
import { NORMATIVE_SECTIONS, canonical, parseTask, sectionHashes, sha256, taskVersion } from './format.mjs';
import { git } from './ledger.mjs';

export const MIN_STRING = 6;
export const placeholder = (n) => `<private-${n}>`;
// A whole 40- or 64-character lowercase hex token: a commit id or a sha256 fingerprint.
const TOKEN = /(?<![0-9a-zA-Z])([0-9a-f]{64}|[0-9a-f]{40})(?![0-9a-zA-Z])/g;
const HEX64 = /^[0-9a-f]{64}$/;
// Blobs and commits are handled as latin1 strings, one character per byte, so a replacement keeps every other byte.
const bin = (text) => Buffer.from(text, 'utf8').toString('latin1');
const utf8 = (latin) => Buffer.from(latin, 'latin1').toString('utf8');
const digest = (latin) => sha256(Buffer.from(latin, 'latin1'));

// The strings file: one string per line, line n becoming <private-n>. Refusals never quote a string.
export function readStrings(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length) throw new Error('the strings file is empty; nothing was changed');
  lines.forEach((s, i) => {
    if (s.length < MIN_STRING) throw new Error(`line ${i + 1} of the strings file is under ${MIN_STRING} characters, which would replace common text; nothing was changed`);
    if (/^[0-9a-fA-F]+$/.test(s)) throw new Error(`line ${i + 1} of the strings file is hex digits only, which would rewrite commit ids and fingerprints; nothing was changed`);
  });
  return lines;
}

// Each string's forms (as written, and JSON-escaped when that differs), longest first so a string inside another is
// replaced after it. `latin` gives byte forms for blobs, otherwise text forms for decoded values.
function formsOf(strings, latin) {
  const forms = [];
  strings.forEach((s, i) => {
    const to = placeholder(i + 1);
    const escaped = JSON.stringify(s).slice(1, -1);
    for (const f of new Set([s, escaped])) forms.push([latin ? bin(f) : f, to]);
  });
  return forms.sort((a, b) => b[0].length - a[0].length);
}

// Replaces the strings, then the fingerprints `lookup` maps, in one text; counts the string occurrences.
function replacer(forms, lookup) {
  return (text) => {
    let count = 0;
    let next = text;
    for (const [from, to] of forms) {
      if (!next.includes(from)) continue;
      const parts = next.split(from);
      count += parts.length - 1;
      next = parts.join(to);
    }
    next = next.replace(TOKEN, (t) => lookup(t) ?? t);
    return { text: next, count };
  };
}

// The same transform for a decoded value (a status, a finding), as the head check compares them.
export function valueMapper(strings, map) {
  const swap = replacer(formsOf(strings, false), (t) => map.get(t));
  return (value) => (value === undefined ? value : JSON.parse(swap(JSON.stringify(value)).text));
}

// Objects by id through one `git cat-file --batch` per chunk, as latin1 strings.
function readObjects(repo, ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += 2000) {
    const chunk = ids.slice(i, i + 2000);
    const out = git(repo, ['cat-file', '--batch'], { input: Buffer.from(`${chunk.join('\n')}\n`), bytes: true }).out;
    let at = 0;
    for (const id of chunk) {
      const eol = out.indexOf(10, at);
      const header = out.subarray(at, eol).toString('latin1').split(' ');
      if (header[1] === 'missing' || header.length < 3) throw new Error(`git cat-file: object ${id} is missing`);
      const size = Number(header[2]);
      found.set(id, out.subarray(eol + 1, eol + 1 + size).toString('latin1'));
      at = eol + 1 + size + 1;
    }
  }
  return found;
}

// The changed paths of every commit, from one `git diff-tree --stdin`: { mode, sha, path, deleted }. Paths stay latin1,
// one character per byte, so a non-ASCII name reaches fast-import with its exact bytes.
function changesOf(repo, commits) {
  const out = git(repo, ['diff-tree', '--stdin', '-r', '--root', '--always', '--no-renames', '-z'], { input: Buffer.from(`${commits.join('\n')}\n`), bytes: true }).out.toString('latin1');
  const changes = new Map();
  const parts = out.split('\0');
  let current = null;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (part.startsWith(':')) {
      const [, mode, , sha, status] = part.slice(1).split(' ');
      changes.get(current).push({ mode, sha, path: parts[++i], deleted: status === 'D' });
    } else {
      current = part.trim();
      changes.set(current, []);
    }
  }
  return changes;
}

function parseCommit(text) {
  const end = text.indexOf('\n\n');
  const head = (end < 0 ? text : text.slice(0, end)).split('\n');
  const field = (name) => head.filter((l) => l.startsWith(`${name} `)).map((l) => l.slice(name.length + 1));
  return { parents: field('parent'), author: field('author')[0], committer: field('committer')[0], encoding: field('encoding')[0], message: end < 0 ? '' : text.slice(end + 2) };
}

export class RedactRefusal extends Error {}

// Rewrites the history of `head` and returns { head, map, counts }. `map` holds each old fingerprint and commit id
// with its new value. Throws RedactRefusal when two old fingerprints would become one.
export function rewriteHistory(repo, head, strings) {
  const forms = formsOf(strings, true);
  const map = new Map();
  const reverse = new Map();
  const kinds = new Map();
  const seen = new Set();
  // This commit's own fingerprints, settled before they join the map: a receipt can cite a version its task file gives.
  let local = new Map();
  const lookup = (t) => local.get(t)?.[0] ?? map.get(t);
  const swap = replacer(forms, lookup);
  const swapStrings = replacer(forms, () => undefined);
  const refuse = (kind) => new RedactRefusal(`two distinct old ${kind}s would become one after the replacement; nothing was changed`);
  const add = (a, b, kind) => {
    seen.add(a);
    if (a === b) return;
    const prior = map.get(a);
    if (prior !== undefined) { if (prior !== b) throw refuse(kind); return; }
    if (reverse.has(b) && reverse.get(b) !== a) throw refuse(kind);
    map.set(a, b);
    reverse.set(b, a);
    kinds.set(a, kind);
  };
  const commits = git(repo, ['rev-list', '--reverse', '--topo-order', head]).out.split('\n').filter(Boolean);
  const objects = readObjects(repo, commits);
  const changes = changesOf(repo, commits);
  const blobs = readObjects(repo, [...new Set([...changes.values()].flat().filter((c) => !c.deleted && c.mode !== '160000').map((c) => c.sha))]);
  const counts = { strings: strings.length, files: new Set(), commits: new Set(), replacements: 0 };
  // The new tree as it stands after the last commit, path to latin1 content, for the final check.
  const tree = new Map();
  const pathOwner = new Map();
  const renamed = (p) => {
    // fast-import would need these paths quoted; the ledger never writes them.
    if (p.startsWith('"') || /[\n\0]/.test(p)) throw new Error('redact: the ledger holds a path git fast-import cannot take unquoted; nothing was changed');
    const next = swapStrings(p).text;
    if (pathOwner.has(next) && pathOwner.get(next) !== p) throw refuse('path');
    pathOwner.set(next, p);
    return next;
  };

  // The fingerprints one changed file gives: its own hash, a task's version and section digests, a version snapshot's
  // version, a content-named file's name.
  const derive = (entry, before, after, into) => {
    const add = (a, b, kind) => { seen.add(a); if (a !== b) into.set(a, [b, kind]); };
    const p = entry.path;
    if (p.startsWith('receipts/')) add(digest(before), digest(after), 'receipt hash');
    else if (/^tasks\/[^/]+\.md$/.test(p)) {
      let a, b;
      try { a = parseTask(utf8(before)); b = parseTask(utf8(after)); } catch { return; }
      add(taskVersion(a), taskVersion(b), 'task version');
      const [sa, sb] = [sectionHashes(a), sectionHashes(b)];
      for (const k of NORMATIVE_SECTIONS) add(sa[k], sb[k], 'section digest');
    } else if (/^versions\/[0-9a-f]{64}\.json$/.test(p)) {
      const v = p.slice('versions/'.length, -'.json'.length);
      let a, b;
      try { a = JSON.parse(utf8(before)); b = JSON.parse(utf8(after)); } catch { return; }
      if (a?.version !== v || !a.values || sha256(canonical(a.values)) !== v || !b?.values) return;
      add(v, sha256(canonical(b.values)), 'task version');
      for (const k of NORMATIVE_SECTIONS) add(sha256(canonical(a.values[k])), sha256(canonical(b.values[k])), 'section digest');
    } else {
      const name = p.split('/').at(-1).replace(/\.json$/, '');
      if (HEX64.test(name) && digest(before) === name) add(name, digest(after), 'stored list');
    }
  };

  let segment = [];
  const inSegment = new Set();
  let parentNew = null;
  // One git fast-import for the commits gathered so far; their new ids join the map before a later commit cites them.
  const flush = () => {
    if (!segment.length) return;
    const ref = `refs/hb/redact-${process.pid}`;
    const parts = [];
    const text = (t) => parts.push(Buffer.from(t, 'latin1'));
    const data = (latin) => { text(`data ${Buffer.byteLength(latin, 'latin1')}\n`); text(latin); text('\n'); };
    segment.forEach((s, k) => {
      text(`commit ${ref}\nmark :${k + 1}\n`);
      text(`author ${s.author}\ncommitter ${s.committer}\n`);
      if (s.encoding) text(`encoding ${s.encoding}\n`);
      data(s.message);
      if (k) text(`from :${k}\n`);
      else if (parentNew) text(`from ${parentNew}\n`);
      for (const op of s.ops) {
        if (op.deleted) text(`D ${op.path}\n`);
        else if (op.content === null) text(`M ${op.mode} ${op.sha} ${op.path}\n`);
        else { text(`M ${op.mode} inline ${op.path}\n`); data(op.content); }
      }
    });
    segment.forEach((_, k) => text(`get-mark :${k + 1}\n`));
    text(`reset ${ref}\nfrom ${'0'.repeat(head.length)}\n\ndone\n`);
    const ids = git(repo, ['fast-import', '--quiet', '--done'], { input: Buffer.concat(parts) }).out.split('\n').map((l) => l.trim());
    if (ids.length !== segment.length || !ids.every((id) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id))) throw new Error(`git fast-import printed ${JSON.stringify(ids)}`);
    segment.forEach((s, k) => add(s.old, ids[k], 'commit'));
    parentNew = ids.at(-1);
    segment = [];
    inSegment.clear();
  };

  for (const c of commits) {
    const commit = parseCommit(objects.get(c));
    if (commit.parents.length > 1) throw new RedactRefusal(`the ledger has a merge commit (${c.slice(0, 12)}); nothing was changed`);
    const entries = changes.get(c) ?? [];
    // A commit cited by this one must have its new id first.
    const cites = (latin) => (latin.match(TOKEN) ?? []).some((t) => inSegment.has(t));
    if (cites(commit.message) || entries.some((e) => !e.deleted && e.mode !== '160000' && cites(blobs.get(e.sha)))) flush();
    // Until this commit's fingerprints settle, each pass reading the last pass's.
    local = new Map();
    let ops;
    for (let pass = 0; ; pass++) {
      const next = new Map();
      ops = entries.map((e) => {
        const target = renamed(e.path);
        if (e.deleted || e.mode === '160000') return { ...e, path: target, content: null, count: 0 };
        const before = blobs.get(e.sha);
        const { text, count } = swap(before);
        derive(e, before, text, next);
        return { ...e, path: target, content: text === before ? null : text, count };
      });
      const settled = next.size === local.size && [...next].every(([a, [b]]) => local.get(a)?.[0] === b);
      local = next;
      if (settled) break;
      if (pass > entries.length + 2) throw new Error(`redact: the fingerprints of commit ${c.slice(0, 12)} do not settle`);
    }
    for (const [a, [b, kind]] of local) add(a, b, kind);
    local = new Map();
    // A content-named file or a version snapshot moves to its new name.
    for (const op of ops) {
      const rename = op.path.replace(TOKEN, (t) => map.get(t) ?? t);
      if (rename === op.path) continue;
      if (pathOwner.has(rename) && pathOwner.get(rename) !== op.path) throw refuse('path');
      pathOwner.set(rename, op.path);
      op.path = rename;
    }
    const message = swap(commit.message);
    const pathHits = entries.map((e) => swapStrings(e.path).count);
    entries.forEach((e, k) => { if (ops[k].count || pathHits[k]) counts.files.add(e.path); });
    const here = message.count + ops.reduce((n, op) => n + op.count, 0) + pathHits.reduce((n, h) => n + h, 0);
    if (here) counts.commits.add(c);
    counts.replacements += here;
    for (const op of ops) {
      if (op.deleted) tree.delete(op.path);
      else if (op.mode !== '160000') tree.set(op.path, op.content ?? blobs.get(op.sha));
    }
    inSegment.add(c);
    segment.push({ old: c, author: commit.author, committer: commit.committer, encoding: commit.encoding, message: message.text, ops });
  }
  flush();

  // No file of the new head may still cite an old value the map replaced, or hold a string.
  const values = new Set(map.values());
  for (const [p, content] of tree) {
    const stale = (content.match(TOKEN) ?? []).find((t) => map.has(t) && !values.has(t));
    if (stale) throw new Error(`redact: ${p} still cites an old ${kinds.get(stale)} after the rewrite; nothing was changed`);
    if (forms.some(([f]) => content.includes(f))) throw new Error(`redact: ${p} still holds a listed string after the rewrite; nothing was changed`);
  }
  for (const [a, b] of map) if (seen.has(b) && !map.has(b)) throw refuse(kinds.get(a));
  return { head: map.get(head) ?? head, map, counts: { strings: counts.strings, files: counts.files.size, commits: counts.commits.size, replacements: counts.replacements } };
}
