// The Documents view of hb ui (DH-1227): a read-only, searchable list of a project's committed Markdown.
// Documents come from the commit pinned when the page starts, read with git from the object store and never from the
// worktree. Markdown is data: raw HTML is escaped, and an external address is never a link or a fetched resource.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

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
      && (m = at(/!?\[((?:[^[\]\\]|\\.)*)\]\(\s*(<[^>]*>|[^\s)]*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/y))) {
      const label = inline(m[1], ctx);
      const target = m[2].replace(/^<|>$/g, '');
      i += m[0].length;
      if (m[0].startsWith('!')) { out += `<span class="doc-image">[image: ${label || 'no description'}]</span>`; continue; }
      if (target.startsWith('#')) { out += `<a href="#${escape(encodeURIComponent(target.slice(1)))}">${label}</a>`; continue; }
      const found = resolveTarget(target, ctx);
      // An address that is not an indexed document stays inert text: the reader still sees it, nothing can open it.
      out += found
        ? `<a href="${escape(addressOf(ctx.key, found.file))}${found.fragment ? `#${escape(encodeURIComponent(found.fragment))}` : ''}">${label}</a>`
        : `${label} <span class="doc-unlinked">(${escape(target)})</span>`;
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
    while (i < lines.length && lines[i].trim()) {
      if (para.length && /^ {0,3}=+\s*$/.test(lines[i])) { level = 1; i += 1; break; }
      if (para.length && /^ {0,3}-+\s*$/.test(lines[i])) { level = 2; i += 1; break; }
      if (para.length && startsBlock(lines[i], lines[i + 1])) break;
      para.push(lines[i++].trim());
    }
    const text = para.join('\n');
    if (level) {
      const id = slug(text);
      ctx.ids.set(id, (ctx.ids.get(id) ?? 0) + 1);
      out += `<h${level} id="${escape(ctx.ids.get(id) > 1 ? `${id}-${ctx.ids.get(id) - 1}` : id)}">${inline(text, ctx)}</h${level}>\n`;
    } else out += `<p>${inline(text, ctx)}</p>\n`;
  }
  return out;
}

export function renderMarkdown(text, ctx) {
  return blocks(text.replace(/\r\n?/g, '\n').split('\n'), { ...ctx, ids: new Map() });
}

// The heading ids one indexed document renders with, or null when the pinned index lacks it, so another view links only
// to a heading that exists at the pinned commit (DH-1231).
export function headingIds(docs, file) {
  const entry = docs.files.get(file);
  if (!entry) return null;
  const [text] = readBlobs(docs, [entry.sha]);
  return new Set([...renderMarkdown(text, { docs, key: '', file }).matchAll(/<h[1-6] id="([^"]*)"/g)].map((m) => m[1]));
}

// ---- Views -------------------------------------------------------------------------------------------------------

export const DOCS_STYLE = `
.docs-search{display:flex;gap:8px;margin:0 0 22px;max-width:640px}
.docs-search input{flex:1;min-width:0;padding:10px 14px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--text);box-shadow:var(--shadow);font:inherit}
.docs-search button{padding:10px 18px;border:1px solid var(--line);border-radius:10px;background:var(--accent-soft);color:var(--accent);font:inherit;font-weight:650;cursor:pointer}
.docs-group{margin:0 0 24px;padding:16px 20px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.docs-group h2{margin-bottom:8px}
.docs-list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:2px 16px}
.docs-list a{display:block;padding:6px 10px;border-radius:8px;text-decoration:none;word-break:break-word}
.docs-list a:hover{background:var(--panel-2)}
.docs-hits{list-style:none;margin:0;padding:0}
.docs-hit{margin:0 0 12px;padding:12px 16px;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}
.docs-hit a{font-weight:650;text-decoration:none}
.docs-hit p{margin:4px 0 0;color:var(--muted);font-size:14px}
.docs-hit mark{background:var(--warn-bg);color:var(--text);border-radius:3px;padding:0 2px}
.doc{max-width:86ch;padding:22px 28px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.doc>:first-child{margin-top:0}
.doc h1,.doc h2,.doc h3,.doc h4{margin:1.6em 0 .5em;line-height:1.25}
.doc h1{font-size:28px}.doc h2{font-size:21px}.doc h3{font-size:17px}.doc h4,.doc h5,.doc h6{font-size:15px}
.doc p,.doc ul,.doc ol,.doc blockquote,.doc pre,.doc .doc-table{margin:0 0 14px}
.doc code{background:var(--panel-2);border:1px solid var(--line);border-radius:6px;padding:1px 6px;font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
.doc pre{overflow:auto;padding:14px 16px;background:var(--panel-2);border:1px solid var(--line);border-radius:10px}
.doc pre code{background:none;border:0;padding:0}
.doc blockquote{padding:2px 16px;border-left:3px solid var(--line);color:var(--muted)}
.doc .doc-table{overflow:auto}
.doc table{border-collapse:collapse;width:100%}
.doc th,.doc td{padding:8px 12px;border:1px solid var(--line);text-align:left;vertical-align:top}
.doc th{background:var(--panel-2)}
.doc hr{border:0;border-top:1px solid var(--line);margin:22px 0}
.doc-unlinked,.doc-image{color:var(--muted)}
`;

const GROUPS = [
  ['Start here', (p) => p === 'README.md' || p === 'docs/guide.md'],
  ['Guide topics', (p) => p.startsWith('docs/guide/')],
  ['Other documents in docs/', (p) => p.startsWith('docs/')],
  ['Root documents', () => true],
];

function notice(docs) {
  return `<p class="lead">Committed Markdown at commit ${escape(docs.commit.slice(0, 12))}, read when this page started. Uncommitted edits are not shown.${docs.omitted ? ` ${docs.omitted} larger or surplus documents are left out.` : ''}</p>`;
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
  const head = `<h1>Documents <span class="badge">${docs.files.size}</span></h1>\n${notice(docs)}\n${searchForm(project, q)}`;
  if (q) {
    if (q.length > LIMITS.query) return `${head}<p class="empty">The search is limited to ${LIMITS.query} characters.</p>`;
    let found;
    try { found = hits(project, docs, q); } catch (e) { return unavailable(project, { error: e.message }); }
    if (!found.length) return `${head}<p class="empty">No document matches &ldquo;${escape(q)}&rdquo;.</p>`;
    const shown = found.slice(0, LIMITS.results);
    return `${head}<p class="lead">${found.length} ${found.length === 1 ? 'document matches' : 'documents match'} &ldquo;${escape(q)}&rdquo;${found.length > shown.length ? `; the first ${shown.length} are shown` : ''}.</p>\n<ul class="docs-hits">${shown.join('')}</ul>`;
  }
  if (!docs.files.size) return `${head}<p class="empty">This commit holds no Markdown documents.</p>`;
  const left = new Set(docs.files.keys());
  const groups = GROUPS.map(([title, take]) => {
    const files = [...left].filter(take).sort();
    files.forEach((f) => left.delete(f));
    return files.length ? `<section class="docs-group"><h2>${title}</h2><ul class="docs-list">${files.map((f) => `<li><a href="${escape(addressOf(project.key, f))}">${escape(f)}</a></li>`).join('')}</ul></section>` : '';
  }).join('');
  return `${head}\n${groups}`;
}

// One document by its indexed path; null when the path is not in the pinned index (the caller answers 404).
export function documentView(project, file) {
  const docs = project.docs;
  if (!docs || docs.error) return unavailable(project, docs ?? { error: 'the page has no committed read for this project' });
  const entry = docs.files.get(file);
  if (!entry) return null;
  const key = encodeURIComponent(project.key);
  const crumb = `<p class="crumb"><a href="/p/${key}/docs">Documents</a> / ${escape(file)}</p>`;
  let text;
  try { [text] = readBlobs(docs, [entry.sha]); } catch (e) { return `${crumb}${unavailable(project, { error: e.message })}`; }
  return `${crumb}
<p class="stable">Stable link: <a class="stable-link" href="${escape(addressOf(project.key, file))}">${escape(addressOf(project.key, file))}</a> &middot; committed at ${escape(docs.commit.slice(0, 12))}</p>
<article class="doc">${renderMarkdown(text, { docs, key: project.key, file })}</article>`;
}

// DH-1256: the Documents view's descriptor, which src/ui-views.mjs registers.
// A document address is an indexed project-relative path; it is looked up in the pinned index only, never on disk.
export const DOCUMENTS_VIEW = {
  id: 'docs',
  label: 'Documents',
  icon: '<svg class="icon docs" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.75 1.75h5.5l3 3v9.5h-8.5z"/><path d="M9.25 1.75v3h3M6 8h4M6 10.6h4"/></svg>',
  help: "<strong>Documents</strong> lists and searches the project's committed Markdown, read-only.",
  style: DOCS_STYLE,
  keepOnSwitch: true,
  load: (project) => { project.docs = loadDocuments(project.dir); },
  route({ project, parts, query }) {
    if (parts[2] !== 'docs') return null;
    if (parts.length === 3) return documentsView(project, query.get('q') ?? '');
    return parts.slice(3).some((p) => p.includes('/') || p.includes('\0')) ? null : documentView(project, parts.slice(3).join('/'));
  },
};
