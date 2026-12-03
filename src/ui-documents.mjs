// The Documents view of hb ui (DH-1227): a read-only, searchable list of a project's committed Markdown.
// Documents come from the commit pinned when the page starts, read with git from the object store and never from the
// worktree. Markdown is data: raw HTML is escaped, and an external address is never a link or a fetched resource.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { badge, details, escapeHtml as escape, howLink } from './ui-components.mjs';

// The bounds: the page never indexes or reads more than this, and says so when it leaves documents out.
export const LIMITS = { documents: 1000, blobBytes: 256 * 1024, totalBytes: 32 * 1024 * 1024, results: 50, query: 200, paragraph: 20000, depth: 16 };

// Root Markdown files and Markdown anywhere under docs/. A path with a hidden or generated folder is never a document.
const IN_SCOPE = (p) => /\.md$/i.test(p) && (!p.includes('/') || p.startsWith('docs/'))
  && !p.split('/').some((part) => part.startsWith('.') || part === 'node_modules');

// Git is started in the project folder with its repository fixed by that folder, never by the caller's environment.
function git(dir, args, input) {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[name];
  const res = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: dir, env, input, maxBuffer: 1 << 28, windowsHide: true });
  if (res.error || res.status !== 0) {
    const why = String(res.stderr ?? '').trim().split('\n').at(-1) || res.error?.message || `git exited ${res.status}`;
    throw new Error(why);
  }
  return res.stdout;
}

// The committed Markdown at HEAD: one pinned commit and its regular in-scope blobs (symlinks and submodules are
// skipped by their mode). An unreadable tree returns the reason, never a partial list.
export function loadDocuments(dir) {
  try {
    const commit = git(dir, ['rev-parse', '--verify', 'HEAD^{commit}']).toString().trim();
    const files = new Map();
    let omitted = 0;
    let total = 0;
    for (const entry of git(dir, ['ls-tree', '-r', '-l', '-z', commit]).toString('utf8').split('\0')) {
      const m = /^(\d{6}) (\w+) ([0-9a-f]+) +(\d+|-)\t([\s\S]*)$/.exec(entry);
      if (!m || m[2] !== 'blob' || (m[1] !== '100644' && m[1] !== '100755') || !IN_SCOPE(m[5])) continue;
      const size = Number(m[4]);
      if (size > LIMITS.blobBytes || files.size >= LIMITS.documents || total + size > LIMITS.totalBytes) { omitted += 1; continue; }
      total += size;
      files.set(m[5], { sha: m[3], size });
    }
    return { dir, commit, files, omitted };
  } catch (e) {
    return { dir, error: e.message };
  }
}

// Reads blobs by object id through one git process. Every id came from the pinned index, so no path is opened.
function readBlobs(docs, shas) {
  const out = git(docs.dir, ['cat-file', '--batch'], `${shas.join('\n')}\n`);
  const texts = [];
  let at = 0;
  for (const sha of shas) {
    const eol = out.indexOf(10, at);
    const head = out.toString('utf8', at, eol).split(' ');
    if (eol < 0 || head[0] !== sha || head[1] !== 'blob') throw new Error(`the committed text of ${sha.slice(0, 12)} cannot be read`);
    const size = Number(head[2]);
    texts.push(out.toString('utf8', eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return texts;
}

export const addressOf = (key, file) => `/p/${encodeURIComponent(key)}/docs/${file.split('/').map(encodeURIComponent).join('/')}`;

// ---- Markdown ----------------------------------------------------------------------------------------------------

export const slug = (text) => text.toLowerCase().replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/ +/g, '-');

// A link target resolved against the indexed tree: a path inside it, or null (external, outside, or not indexed).
function resolveTarget(target, ctx) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return null;
  let [file, fragment = ''] = target.split('#');
  file = file.split('?')[0];
  try { file = decodeURIComponent(file); } catch { return null; }
  if (!file) return null;
  const joined = file.startsWith('/') ? file.slice(1) : path.posix.join(path.posix.dirname(ctx.file), file);
  const resolved = path.posix.normalize(joined);
  if (resolved.startsWith('../') || resolved === '..' || !ctx.docs.files.has(resolved)) return null;
  return { file: resolved, fragment };
}

// A link or image: a label, then its address in parentheses with an optional title. A link's label may be one image
// (a badge); the second group is the address.
const LABEL = String.raw`(?:[^[\]\\]|\\.)*`;
const IMAGE = String.raw`!\[${LABEL}\]\(\s*(?:<[^>]*>|[^\s)]*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`;
const LINK = new RegExp(String.raw`!?\[(${LABEL}|${IMAGE})\]\(\s*(<[^>]*>|[^\s)]*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`, 'y');

function inline(src, ctx) {
  if (src.length > LIMITS.paragraph) return escape(src);
  let out = '';
  let i = 0;
  const at = (re) => { re.lastIndex = i; return re.exec(src); };
  while (i < src.length) {
    const c = src[i];
    let m;
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(src[i + 1] ?? '')) { out += escape(src[i + 1]); i += 2; continue; }
    if (c === '`' && (m = at(/(`+)([\s\S]*?[^`])\1(?!`)/y))) { out += `<code>${escape(m[2].trim())}</code>`; i += m[0].length; continue; }
    if ((c === '[' || (c === '!' && src[i + 1] === '['))
      && (m = at(LINK))) {
      const label = inline(m[1], ctx);
      const target = m[2].replace(/^<|>$/g, '');
      i += m[0].length;
      // An image is never fetched: it shows as its description, or nothing without one.
      if (m[0].startsWith('!')) { out += label && `<span class="doc-image">${label}</span>`; continue; }
      if (target.startsWith('#')) { out += `<a href="#${escape(encodeURIComponent(target.slice(1)))}">${label}</a>`; continue; }
      const found = resolveTarget(target, ctx);
      // An address that is not an indexed document stays inert text: the reader still sees it, nothing can open it.
      out += found
        ? `<a href="${escape((ctx.address ?? addressOf)(ctx.key, found.file))}${found.fragment ? `#${escape(encodeURIComponent(found.fragment))}` : ''}">${label}</a>`
        : m[1].startsWith('![') ? label : `${label} <span class="doc-unlinked">(${escape(target)})</span>`;
      continue;
    }
    if ((c === '*' || c === '_') && src[i + 1] === c && (m = at(c === '*' ? /\*\*(?=\S)([\s\S]*?\S)\*\*/y : /__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}])/yu))
      && (c === '*' || !/[\p{L}\p{N}]/u.test(src[i - 1] ?? ''))) { out += `<strong>${inline(m[1], ctx)}</strong>`; i += m[0].length; continue; }
    if ((c === '*' || c === '_') && (m = at(c === '*' ? /\*(?=[^\s*])([\s\S]*?[^\s*])\*/y : /_(?=[^\s_])([\s\S]*?[^\s_])_(?![\p{L}\p{N}])/yu))
      && (c === '*' || !/[\p{L}\p{N}]/u.test(src[i - 1] ?? ''))) { out += `<em>${inline(m[1], ctx)}</em>`; i += m[0].length; continue; }
    out += escape(c);
    i += 1;
  }
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_RULE = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
const startsBlock = (line, next) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || /^ {0,3}>/.test(line) || ITEM.test(line)
  || (line.includes('|') && next !== undefined && next.includes('-') && TABLE_RULE.test(next) && next.includes('|'));

const PRESENTATIONAL = /<\/?(?:p|div|span|center|br|img|em|strong|b|i|sub|sup)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gi;
const PRESENTATIONAL_LEAD = new RegExp(`^${PRESENTATIONAL.source}`, 'i');

// Blocks: fenced code, headings, rules, tables, quotes, nested lists and paragraphs. Anything else, including raw HTML
// and indented code, is a paragraph whose text is escaped (shortcut: no reference links or footnotes, add when a doc needs them).
function blocks(lines, ctx, depth = 0) {
  if (depth > LIMITS.depth) return `<p>${escape(lines.join('\n'))}</p>`;
  let out = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    let m = FENCE.exec(line);
    if (m) {
      const body = [];
      i += 1;
      while (i < lines.length && !(lines[i].trim().startsWith(m[1][0].repeat(m[1].length)) && /^[`~]+\s*$/.test(lines[i].trim()))) body.push(lines[i++]);
      i += 1;
      out += `<pre><code${m[2] ? ` class="language-${escape(m[2].replace(/[^\w+-]/g, ''))}"` : ''}>${escape(body.join('\n'))}</code></pre>\n`;
      continue;
    }
    if ((m = HEADING.exec(line))) {
      const level = m[1].length;
      const id = slug(m[2]);
      ctx.ids.set(id, (ctx.ids.get(id) ?? 0) + 1);
      const unique = ctx.ids.get(id) > 1 ? `${id}-${ctx.ids.get(id) - 1}` : id;
      out += `<h${level} id="${escape(unique)}">${inline(m[2], ctx)}</h${level}>\n`;
      i += 1;
      continue;
    }
    if (RULE.test(line)) { out += '<hr>\n'; i += 1; continue; }
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && TABLE_RULE.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(cells(lines[i++]));
      out += `<div class="doc-table"><table><thead><tr>${head.map((c) => `<th>${inline(c, ctx)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, n) => `<td>${inline(r[n] ?? '', ctx)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>\n`;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) quote.push(lines[i++].replace(/^ {0,3}> ?/, ''));
      out += `<blockquote>${blocks(quote, ctx, depth + 1)}</blockquote>\n`;
      continue;
    }
    if ((m = ITEM.exec(line))) {
      const base = m[1].length;
      const ordered = /\d/.test(m[2][0]);
      const items = [];
      while (i < lines.length) {
        const item = ITEM.exec(lines[i]);
        if (!item || item[1].length !== base || /\d/.test(item[2][0]) !== ordered) break;
        const inner = base + item[2].length + 1;
        const body = [item[3]];
        i += 1;
        while (i < lines.length) {
          const next = lines[i];
          const more = ITEM.exec(next);
          const indented = next.search(/\S/) > base;
          if (!next.trim()) {
            // A blank line stays in the item only when more of its content follows, indented under it.
            let ahead = i;
            while (ahead < lines.length && !lines[ahead].trim()) ahead += 1;
            if (ahead < lines.length && lines[ahead].search(/\S/) > base) { body.push(''); i += 1; continue; }
            break;
          }
          if (more && more[1].length <= base) break;
          if (!indented && startsBlock(next, lines[i + 1])) break;
          body.push(next.slice(Math.min(inner, next.search(/\S/))));
          i += 1;
        }
        const task = /^\[( |x|X)\]\s+/.exec(body[0]);
        if (task) body[0] = `${task[1] === ' ' ? '☐' : '☑'} ${body[0].slice(task[0].length)}`;
        const html = blocks(body, ctx, depth + 1);
        items.push(`<li>${/^<p>[\s\S]*<\/p>\n$/.test(html) && html.indexOf('<p>', 3) < 0 ? html.slice(3, -5) : html}</li>`);
      }
      const tag = ordered ? 'ol' : 'ul';
      out += `<${tag}>${items.join('')}</${tag}>\n`;
      continue;
    }
    const para = [];
    let level = 0;
    for (const start = i; i < lines.length && lines[i].trim(); i += 1) {
      if (i > start && /^ {0,3}=+\s*$/.test(lines[i])) { level = 1; i += 1; break; }
      if (i > start && /^ {0,3}-+\s*$/.test(lines[i])) { level = 2; i += 1; break; }
      if (i > start && startsBlock(lines[i], lines[i + 1])) break;
      // A line led by a presentational tag loses those tags and keeps its text; any other tag stays escaped text.
      const kept = PRESENTATIONAL_LEAD.test(lines[i].trim()) ? lines[i].replace(PRESENTATIONAL, '').trim() : lines[i].trim();
      if (kept) para.push(kept);
    }
    const text = para.join('\n');
    if (!text) continue;
    if (level) {
      const id = slug(text);
      ctx.ids.set(id, (ctx.ids.get(id) ?? 0) + 1);
      out += `<h${level} id="${escape(ctx.ids.get(id) > 1 ? `${id}-${ctx.ids.get(id) - 1}` : id)}">${inline(text, ctx)}</h${level}>\n`;
    } else out += `<p>${inline(text, ctx)}</p>\n`;
  }
  return out;
}

// An HTML comment outside fenced code and code spans; a comment alone on its lines takes its line ending with it.
// Escapes and code spans match first so they are kept; a code span never crosses a blank line, as in a paragraph.
const COMMENT = /\\[\s\S]|(`+)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\1(?!`)|^[ \t]*<!--(?:(?!-->)[\s\S])*-->[ \t]*(?:\n|$)|<!--(?:(?!-->)[\s\S])*-->/gm;

// The lines without their HTML comments. Fences are found on lines stripped of indentation and quote marks, so a
// comment inside a fence in a list or quote stays code (shortcut: a fence inside a comment ends the comment's reach).
function uncomment(lines) {
  const out = [];
  let prose = [];
  const flush = () => { out.push(...prose.join('\n').replace(COMMENT, (m) => (/^[\\`]/.test(m) ? m : '')).split('\n')); prose = []; };
  for (let i = 0; i < lines.length; i += 1) {
    const m = FENCE.exec(lines[i].replace(/^[\s>]*/, ''));
    if (!m) { prose.push(lines[i]); continue; }
    if (prose.length) flush();
    out.push(lines[i]);
    while (++i < lines.length) {
      out.push(lines[i]);
      const bare = lines[i].replace(/^[\s>]*/, '').trim();
      if (bare.startsWith(m[1][0].repeat(m[1].length)) && /^[`~]+$/.test(bare)) break;
    }
  }
  if (prose.length) flush();
  return out;
}

// `ctx.address`, optional `(key, file)` -> the address a resolved relative link opens; Documents leaves it unset (addressOf).
export function renderMarkdown(text, ctx) {
  return blocks(uncomment(text.replace(/\r\n?/g, '\n').split('\n')), { ...ctx, ids: new Map() });
}

// The heading ids one indexed document renders with, or null when the pinned index lacks it, so another view links only
// to a heading that exists at the pinned commit (DH-1231).
export function headingIds(docs, file) {
  const entry = docs.files.get(file);
  if (!entry) return null;
  const [text] = readBlobs(docs, [entry.sha]);
  return new Set([...renderMarkdown(text, { docs, key: '', file }).matchAll(/<h[1-6] id="([^"]*)"/g)].map((m) => m[1]));
}

// ---- Titles and summaries (DH-1477) -------------------------------------------------------------------------------

// Markdown reduced to its words: links keep their label, images and code marks go, emphasis keeps its text.
const plain = (line) => line.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/(`+)(.+?)\1/g, '$2').replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2').replace(/\*(?=\S)(.+?)\*/g, '$1')
  .replace(/(?<![\p{L}\p{N}])_(?=\S)(.+?)_(?![\p{L}\p{N}])/gu, '$1').replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\s+/g, ' ').trim();

const SUMMARY_CHARS = 140;
// The first sentence of a text, cut at a word to about 140 characters with an ellipsis when longer.
const sentence = (text) => {
  const end = /[.!?]["')\]]*(?=\s+[\p{Lu}\p{N}"'(\[`]|$)/u.exec(text);
  const first = end ? text.slice(0, end.index + end[0].length) : text;
  if (first.length <= SUMMARY_CHARS) return first;
  const cut = first.slice(0, SUMMARY_CHARS);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : cut.length).replace(/[\s,;:]+$/, '')}…`;
};

// A Markdown text's first heading and the first sentence of the first paragraph under it (or of its first paragraph when
// none follows a heading), as plain text; '' when it has none. Front matter, comments, fences, headings, rules, tables,
// lists, quotes and lines of only images are skipped; a line led by a presentational tag loses its tags, as in the reader.
function outline(text) {
  const lines = uncomment(String(text ?? '').replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').split('\n'));
  let title = '';
  let first = '';
  let para = [];
  // A paragraph ends; true when it is the one under the title, which ends the scan.
  const close = () => {
    const words = para.join(' ');
    para = [];
    if (!words) return false;
    if (title) first = words;
    else first ||= words;
    return Boolean(title);
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      if (close()) break;
      while (++i < lines.length && !(lines[i].trim().startsWith(fence[1][0].repeat(fence[1].length)) && /^[`~]+\s*$/.test(lines[i].trim())));
      continue;
    }
    const heading = HEADING.exec(line);
    // A line under-lined with = or - that starts no paragraph is a heading too.
    const setext = !heading && !para.length && line.trim() && /^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1] ?? '') ? line : null;
    if (heading || setext) {
      if (close()) break;
      title ||= plain(heading ? heading[2] : setext);
      if (setext) i += 1;
      continue;
    }
    if (line.includes('|') && (lines[i + 1] ?? '').includes('-') && TABLE_RULE.test(lines[i + 1] ?? '')) {
      if (close()) break;
      while (i + 1 < lines.length && lines[i + 1].includes('|')) i += 1;
      continue;
    }
    const words = !line.trim() || RULE.test(line) || ITEM.test(line) || /^ {0,3}>/.test(line) ? '' : plain(PRESENTATIONAL_LEAD.test(line.trim()) ? line.replace(PRESENTATIONAL, '') : line);
    if (words) para.push(words);
    else if (close()) break;
  }
  close();
  return { title, summary: first ? sentence(first) : '' };
}

// The first sentence of a Markdown text as plain text, for a one-line summary (DH-1477; the Decisions view uses it too).
export const firstSentence = (text) => outline(text).summary;

// Each listed document's title and summary, read once per page from the pinned blobs and kept on its index.
function outlines(docs, files) {
  if (!docs.outlines) {
    const texts = readBlobs(docs, files.map((f) => docs.files.get(f).sha));
    docs.outlines = new Map(files.map((f, n) => [f, outline(texts[n])]));
  }
  return docs.outlines;
}

// ---- Views -------------------------------------------------------------------------------------------------------

export const DOCS_STYLE = `
.docs-search{display:flex;gap:8px;margin:0 0 20px;max-width:640px}
.docs-search input{flex:1;min-width:0;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);font:inherit}
.docs-search input:focus{border-color:var(--accent)}
.docs-search button{padding:8px 16px;border:1px solid var(--accent);border-radius:8px;background:var(--accent);color:var(--panel);font:inherit;font-weight:600;cursor:pointer}
.docs-group{max-width:1200px;margin:0 0 16px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);overflow:hidden}
.docs-group h2{margin:0;padding:9px 16px;background:var(--panel-2);border-bottom:1px solid var(--line);font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.docs-list{list-style:none;margin:0;padding:0}
.docs-list{margin-bottom:-1px}
.doc-row{min-width:0;border-bottom:1px solid var(--line)}
.doc-row a{display:flex;flex-direction:column;gap:2px;padding:10px 16px;color:var(--text);text-decoration:none;word-break:break-word}
.doc-row a:hover{background:var(--panel-2)}
.doc-row a:hover .doc-title{color:var(--accent)}
.doc-title{color:var(--text);font-weight:600}
.doc-summary{color:var(--muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.doc-path{color:var(--muted);font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;opacity:.85}
@media (min-width:1000px){.docs-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.doc-row:nth-child(odd){border-right:1px solid var(--line)}}
.docs-hits{list-style:none;margin:0;padding:0;max-width:960px}
.docs-hit{margin:0 0 10px;padding:12px 16px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.docs-hit a{font-weight:600;text-decoration:none}
.docs-hit p{margin:4px 0 0;color:var(--muted);font-size:13px}
.docs-hit mark{background:var(--warn-bg);color:var(--text);border-radius:3px;padding:0 2px}
.reader{display:grid;grid-template-columns:minmax(180px,240px) minmax(0,1fr);gap:20px;align-items:start}
.reader>.doc-nav{position:sticky;top:64px;max-height:calc(100vh - 84px);overflow:auto;padding:10px 8px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);font-size:13px}
@media (max-width:900px){.reader{grid-template-columns:minmax(0,1fr)}.reader>.doc-nav{position:static;max-height:none}}
.doc-nav h2{margin:10px 8px 6px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.doc-nav ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.doc-nav a{display:block;padding:5px 8px;border-radius:8px;color:var(--muted);text-decoration:none;word-break:break-word}
.doc-nav a:hover{background:var(--panel-2);color:var(--text)}
.doc-nav a[aria-current]{background:var(--accent-soft);color:var(--accent);font-weight:600}
.doc-nav .doc-nav-all{color:var(--accent);font-weight:550}
.doc{max-width:86ch;min-width:0;padding:22px 28px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.doc>:first-child{margin-top:0}
.doc h1,.doc h2,.doc h3,.doc h4{margin:1.6em 0 .5em;line-height:1.25}
.doc h1{font-size:24px}.doc h2{font-size:19px}.doc h3{font-size:16px}.doc h4,.doc h5,.doc h6{font-size:14px}
.doc p,.doc ul,.doc ol,.doc blockquote,.doc pre,.doc .doc-table{margin:0 0 14px}
.doc code{background:var(--panel-2);border:1px solid var(--line);border-radius:6px;padding:1px 6px;font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
.doc pre{overflow:auto;padding:14px 16px;background:var(--panel-2);border:1px solid var(--line);border-radius:8px}
.doc pre code{background:none;border:0;padding:0}
.doc blockquote{padding:2px 16px;border-left:3px solid var(--accent);color:var(--muted)}
.doc .doc-table{overflow:auto}
.doc table{border-collapse:collapse;width:100%}
.doc th,.doc td{padding:8px 12px;border:1px solid var(--line);text-align:left;vertical-align:top}
.doc th{background:var(--panel-2);font-weight:600}
.doc hr{border:0;border-top:1px solid var(--line);margin:22px 0}
.doc-unlinked{color:var(--muted)}
.doc-image{display:inline-block;padding:0 6px;border:1px solid var(--line);border-radius:6px;background:var(--panel-2);color:var(--muted);font-size:12px;line-height:1.6}
`;

const GROUPS = [
  ['Start here', (p) => p === 'README.md' || p === 'docs/guide.md'],
  ['Guide topics', (p) => p.startsWith('docs/guide/')],
  ['Other documents in docs/', (p) => p.startsWith('docs/')],
  ['Root documents', () => true],
];
// DH-1395: task- and issue-bound historical documents. The index does not list them; search and their address still
// reach them, since they stay in the pinned index.
const TASK_BOUND = (p) => /^docs\/(?:upstream|investigations|incidents|designs)\//.test(p) || /^docs\/(?:issue|dh)-\d[^/]*$/i.test(p)
  || p === 'docs/archon-node-facts-proposal.md';
// A document's group: the first one that takes it.
const groupOf = (file) => GROUPS.findIndex(([, take]) => take(file));
const inGroup = (docs, n) => [...docs.files.keys()].filter((f) => groupOf(f) === n).sort();

function notice(docs, bound) {
  return `<p class="lead">The project's committed Markdown, read-only.${docs.omitted ? ` ${docs.omitted} larger or surplus documents are left out.` : ''}${bound ? ` ${bound} task- and issue-bound documents are left out of this list; search and each document's address still reach them.` : ''}</p>
${details('Source', `<p>Committed Markdown at commit ${escape(docs.commit.slice(0, 12))}, read when this page started. Uncommitted edits are not shown.</p>`)}`;
}

const unavailable = (project, docs) => `<h1>Documents</h1>
<div class="needs-you"><h2>Documents unavailable</h2><p>${escape(project.name)}'s committed documents cannot be read: ${escape(docs.error)}</p><p class="chat-note">The Backlog and the other views stay served.</p></div>`;

function searchForm(project, query) {
  return `<form class="docs-search" method="get" action="/p/${encodeURIComponent(project.key)}/docs" role="search"><input type="search" name="q" value="${escape(query)}" maxlength="${LIMITS.query}" placeholder="Search document names and text" aria-label="Search documents"><button type="submit">Search</button></form>`;
}

function hits(project, docs, query) {
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const files = [...docs.files.keys()].sort();
  const texts = readBlobs(docs, files.map((f) => docs.files.get(f).sha));
  const found = [];
  files.forEach((file, n) => {
    const name = re.test(file);
    const body = re.exec(texts[n]);
    if (!name && !body) return;
    let snippet = '';
    if (body) {
      const from = Math.max(0, body.index - 70);
      const clip = texts[n].slice(from, body.index + body[0].length + 90).replace(/\s+/g, ' ');
      const hit = re.exec(clip);
      snippet = hit ? `${escape(clip.slice(0, hit.index))}<mark>${escape(hit[0])}</mark>${escape(clip.slice(hit.index + hit[0].length))}` : escape(clip);
    }
    found.push(`<li class="docs-hit"><a href="${escape(addressOf(project.key, file))}">${escape(file)}</a>${snippet ? `<p>${snippet}</p>` : ''}</li>`);
  });
  return found;
}

export function documentsView(project, query = '') {
  const docs = project.docs;
  if (!docs || docs.error) return unavailable(project, docs ?? { error: 'the page has no committed read for this project' });
  const q = query.trim();
  const bound = [...docs.files.keys()].filter(TASK_BOUND).length;
  // The title links the manual's section for what the page shows: a search's results or the index.
  const head = `<h1>Documents ${badge(docs.files.size - bound)}</h1>${howLink(project.key, 'documents', q ? 'search' : 'the-index')}\n${notice(docs, bound)}\n${searchForm(project, q)}`;
  if (q) {
    if (q.length > LIMITS.query) return `${head}<p class="empty">The search is limited to ${LIMITS.query} characters.</p>`;
    let found;
    try { found = hits(project, docs, q); } catch (e) { return unavailable(project, { error: e.message }); }
    if (!found.length) return `${head}<p class="empty">No document matches &ldquo;${escape(q)}&rdquo;.</p>`;
    const shown = found.slice(0, LIMITS.results);
    return `${head}<p class="lead">${found.length} ${found.length === 1 ? 'document matches' : 'documents match'} &ldquo;${escape(q)}&rdquo;${found.length > shown.length ? `; the first ${shown.length} are shown` : ''}.</p>\n<ul class="docs-hits">${shown.join('')}</ul>`;
  }
  if (!docs.files.size) return `${head}<p class="empty">This commit holds no Markdown documents.</p>`;
  const listed = GROUPS.map((_, n) => inGroup(docs, n).filter((f) => !TASK_BOUND(f)));
  let known = new Map();
  // A read failure leaves the rows with their file name and path, and the next request reads again.
  try { known = outlines(docs, listed.flat()); } catch {}
  const docRow = (f) => {
    const { title, summary } = known.get(f) ?? {};
    return `<li class="doc-row"><a href="${escape(addressOf(project.key, f))}"><span class="doc-title">${escape(title || path.posix.basename(f))}</span>${summary ? `<span class="doc-summary">${escape(summary)}</span>` : ''}<span class="doc-path">${escape(f)}</span></a></li>`;
  };
  const groups = GROUPS.map(([title], n) => (listed[n].length ? `<section class="docs-group"><h2>${title}</h2><ul class="docs-list">${listed[n].map(docRow).join('')}</ul></section>` : '')).join('');
  return `${head}\n${groups}`;
}

// One document by its indexed path; null when the path is not in the pinned index (the caller answers 404).
export function documentView(project, file) {
  const docs = project.docs;
  if (!docs || docs.error) return unavailable(project, docs ?? { error: 'the page has no committed read for this project' });
  const entry = docs.files.get(file);
  if (!entry) return null;
  const key = encodeURIComponent(project.key);
  const crumb = `<p class="crumb"><a href="/p/${key}/docs">Documents</a> / ${escape(file)}${howLink(project.key, 'documents', 'a-document')}</p>`;
  let text;
  try { [text] = readBlobs(docs, [entry.sha]); } catch (e) { return `${crumb}${unavailable(project, { error: e.message })}`; }
  // The reader lists only the open document's group, so the page does not grow with the whole index.
  const group = groupOf(file);
  const nav = `<nav class="doc-nav" aria-label="Documents"><a class="doc-nav-all" href="/p/${key}/docs">All documents</a><h2>${GROUPS[group][0]}</h2><ul>${inGroup(docs, group).map((f) => `<li><a href="${escape(addressOf(project.key, f))}"${f === file ? ' aria-current="page"' : ''}>${escape(f)}</a></li>`).join('')}</ul></nav>`;
  return `${crumb}
${details('Link and commit', `<p class="stable">Stable link: <a class="stable-link" href="${escape(addressOf(project.key, file))}">${escape(addressOf(project.key, file))}</a> &middot; committed at ${escape(docs.commit.slice(0, 12))}</p>`)}
<div class="reader">${nav}
<article class="doc">${renderMarkdown(text, { docs, key: project.key, file })}</article></div>`;
}

// DH-1256: the Documents view's descriptor, which src/ui-views.mjs registers.
// A document address is an indexed project-relative path; it is looked up in the pinned index only, never on disk.
export const DOCUMENTS_VIEW = {
  id: 'docs',
  label: 'Documents',
  manual: 'documents',
  icon: '<svg class="icon docs" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.75 1.75h5.5l3 3v9.5h-8.5z"/><path d="M9.25 1.75v3h3M6 8h4M6 10.6h4"/></svg>',
  help: "<strong>Documents</strong> lists the project's committed reference Markdown, leaving out task- and issue-bound documents, and searches all of it, read-only.",
  style: DOCS_STYLE,
  keepOnSwitch: true,
  load: (project) => { project.docs = loadDocuments(project.dir); },
  route({ project, parts, query }) {
    if (parts[2] !== 'docs') return null;
    if (parts.length === 3) return documentsView(project, query.get('q') ?? '');
    return parts.slice(3).some((p) => p.includes('/') || p.includes('\0')) ? null : documentView(project, parts.slice(3).join('/'));
  },
};
