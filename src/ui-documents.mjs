// The Documents view of hb ui (DH-1227): a read-only, searchable list of a project's committed Markdown.
// Documents come from the commit pinned when the page starts, read with git from the object store and never from the
// worktree. Markdown is data: raw HTML is escaped, and an external address is never a link or a fetched resource.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { badge, details, escapeHtml as escape, howLink } from './ui-components.mjs';

// The bounds: the page never indexes or reads more than this, and says so when it leaves documents out.
export const LIMITS = { documents: 1000, blobBytes: 256 * 1024, totalBytes: 32 * 1024 * 1024, results: 50, query: 200, paragraph: 20000, depth: 16, imageBytes: 4 * 1024 * 1024, contentsWords: 3000 };

// Root files and files anywhere under docs/. A path with a hidden or generated folder is never read.
const IN_TREE = (p) => (!p.includes('/') || p.startsWith('docs/')) && !p.split('/').some((part) => part.startsWith('.') || part === 'node_modules');
const IN_SCOPE = (p) => /\.md$/i.test(p) && IN_TREE(p);
// DH-1736: the project's own images in the same tree, which a document shows and the view serves by their address.
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
const imageType = (p) => IMAGE_TYPES[/\.(\w+)$/.exec(p)?.[1].toLowerCase()];

// The blobs of the documents and images in `git ls-tree -r -z` output, for a store that fetches just these (DH-3071).
export function wantedDocuments(listing) {
  const found = listing.split('\0').map((l) => /^100(?:644|755) blob (\S+)\t([\s\S]*)$/.exec(l)).filter((m) => m && IN_TREE(m[2]));
  const some = (is) => found.filter((m) => is(m[2])).slice(0, LIMITS.documents).map((m) => m[1]);
  return [...new Set([...some(IN_SCOPE), ...some(imageType)])];
}

// Git is started in the project folder with its repository fixed by that folder, never by the caller's environment. In the
// store of a project opened by its address (`remote`, DH-3071) it downloads nothing for a page.
function git({ dir, remote }, args, input) {
  const env = { ...process.env, ...(remote && { GIT_NO_LAZY_FETCH: '1' }) };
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
// DH-3071: of a project opened by its address they are the copies its backlog holds until those of the code are there.
export function loadDocuments(project) {
  const { dir, remote = false } = project, at = (ref) => git(project, ['rev-parse', '--verify', `${ref}^{commit}`]).toString().trim();
  try {
    let commit, copies = false;
    try { commit = at('HEAD'); } catch (e) {
      if (!project.ledger || !remote) throw e;
      [commit, copies] = [at(project.ledger), true];
    }
    const files = new Map();
    const images = new Map();
    let omitted = 0;
    let total = 0;
    for (const entry of git(project, ['ls-tree', '-r', '-l', '-z', commit]).toString('utf8').split('\0')) {
      const m = /^(\d{6}) (\w+) ([0-9a-f]+) +(\d+|-)\t([\s\S]*)$/.exec(entry);
      if (!m || m[2] !== 'blob' || (m[1] !== '100644' && m[1] !== '100755')) continue;
      const size = Number(m[4]);
      if (imageType(m[5]) && IN_TREE(m[5])) {
        if (size <= LIMITS.imageBytes && images.size < LIMITS.documents) images.set(m[5], { sha: m[3], size });
        continue;
      }
      if (!IN_SCOPE(m[5])) continue;
      if (size > LIMITS.blobBytes || files.size >= LIMITS.documents || total + size > LIMITS.totalBytes) { omitted += 1; continue; }
      total += size;
      files.set(m[5], { sha: m[3], size });
    }
    return { dir, remote, commit, copies, files, images, omitted };
  } catch (e) {
    // Git's words can name the folder of the store.
    return { dir, error: remote ? 'the last reading brought none.' : e.message };
  }
}

// Reads blobs by object id through one git process. Every id came from the pinned index, so no path is opened.
function readBlobs(docs, shas) {
  const out = git(docs, ['cat-file', '--batch'], `${shas.join('\n')}\n`);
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

// A link target resolved against the indexed tree (`index`: documents, or images): a path inside it, or null (external,
// outside, or not indexed).
function resolveTarget(target, ctx, index = ctx.docs.files) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return null;
  let [file, fragment = ''] = target.split('#');
  file = file.split('?')[0];
  try { file = decodeURIComponent(file); } catch { return null; }
  if (!file) return null;
  const joined = file.startsWith('/') ? file.slice(1) : path.posix.join(path.posix.dirname(ctx.file), file);
  const resolved = path.posix.normalize(joined);
  if (resolved.startsWith('../') || resolved === '..' || !index?.has(resolved)) return null;
  return { file: resolved, fragment };
}

// A link or image: a label, then its address in parentheses with an optional title. A link's label may be one image
// (a badge); the second group is the address.
const LABEL = String.raw`(?:[^[\]\\]|\\.)*`;
const IMAGE = String.raw`!\[${LABEL}\]\(\s*(?:<[^>]*>|[^\s)]*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`;
const LINK = new RegExp(String.raw`!?\[(${LABEL}|${IMAGE})\]\(\s*(<[^>]*>|[^\s)]*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`, 'y');
// An HTML image tag and one attribute's value from its attributes.
const IMG_TAG = /<img\s((?:[^<>"']|"[^"]*"|'[^']*')*)\/?>/iy;
const attr = (attrs, name) => (new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs) ?? []).slice(1).find((v) => v !== undefined);

// A committed image of the indexed tree as an image element served from its own address; '' for any other address,
// which is never fetched.
function picture(target, alt, ctx, width) {
  const found = resolveTarget(target, ctx, ctx.docs.images);
  return found ? `<img class="doc-picture" src="${escape(addressOf(ctx.key, found.file))}" alt="${escape(alt)}"${/^\d{1,4}$/.test(width ?? '') ? ` width="${width}"` : ''}>` : '';
}
// An HTML image tag's element when its source is a committed image, else ''.
const pictureTag = (tag, ctx) => { const a = /^<img\s([\s\S]*?)\/?>$/i.exec(tag)?.[1] ?? ''; return picture(attr(a, 'src') ?? '', attr(a, 'alt') ?? '', ctx, attr(a, 'width')); };

function inline(src, ctx) {
  if (src.length > LIMITS.paragraph) return escape(src);
  let out = '';
  let i = 0;
  const at = (re) => { re.lastIndex = i; return re.exec(src); };
  while (i < src.length) {
    const c = src[i];
    let m;
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(src[i + 1] ?? '')) { out += escape(src[i + 1]); i += 2; continue; }
    if (c === '<' && (m = at(IMG_TAG))) {
      const shown = pictureTag(m[0], ctx);
      if (shown) { out += shown; i += m[0].length; continue; }
    }
    if (c === '`' && (m = at(/(`+)([\s\S]*?[^`])\1(?!`)/y))) { out += `<code>${escape(m[2].trim())}</code>`; i += m[0].length; continue; }
    if ((c === '[' || (c === '!' && src[i + 1] === '['))
      && (m = at(LINK))) {
      const label = inline(m[1], ctx);
      const target = m[2].replace(/^<|>$/g, '');
      i += m[0].length;
      // An image of the project's own tree shows; any other is never fetched: it shows as its description, or nothing.
      if (m[0].startsWith('!')) { out += picture(target, m[1].replace(/\\(.)/g, '$1'), ctx) || (label && `<span class="doc-image">${label}</span>`); continue; }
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

const PRESENTATIONAL = /<\/?(?:p|div|span|center|br|img|picture|source|em|strong|b|i|sub|sup)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gi;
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
      // DH-1736: a GitHub alert (`> [!NOTE]` and its kin) is a note box titled by its kind.
      const alert = /^\[!(note|tip|important|warning|caution)\]\s*$/i.exec(quote[0]);
      if (alert) {
        const kind = alert[1].toLowerCase();
        out += `<div class="doc-note doc-note-${kind}" role="note"><p class="doc-note-title">${kind[0].toUpperCase()}${kind.slice(1)}</p>${blocks(quote.slice(1), ctx, depth + 1)}</div>\n`;
        continue;
      }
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
      // A line led by a presentational tag loses those tags, but an image of a committed file, and keeps its text; any
      // other tag stays escaped text.
      const kept = PRESENTATIONAL_LEAD.test(lines[i].trim()) ? lines[i].replace(PRESENTATIONAL, (tag) => (/^<img\s/i.test(tag) && pictureTag(tag, ctx) ? tag : '')).trim() : lines[i].trim();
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
// DH-1831: a document's text without the YAML front matter block at its very top, which no view shows.
const FRONT_MATTER = /^---\n[\s\S]*?\n---(?:\n|$)/;
const withoutFrontMatter = (text) => String(text ?? '').replace(/\r\n?/g, '\n').replace(FRONT_MATTER, '');

export function renderMarkdown(text, ctx) {
  return blocks(uncomment(text.replace(/\r\n?/g, '\n').split('\n')), { ...ctx, ids: new Map() });
}

// The heading ids one indexed document renders with, or null when the pinned index lacks it, so another view links only
// to a heading that exists at the pinned commit (DH-1231).
export function headingIds(docs, file) {
  const entry = docs.files.get(file);
  if (!entry) return null;
  const [text] = readBlobs(docs, [entry.sha]);
  return new Set([...renderMarkdown(withoutFrontMatter(text), { docs, key: '', file }).matchAll(/<h[1-6] id="([^"]*)"/g)].map((m) => m[1]));
}

// ---- Titles and summaries (DH-1477) -------------------------------------------------------------------------------

// Markdown reduced to its words: links keep their label, images and code marks go, emphasis keeps its text.
const plain = (line) => line.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/(`+)(.+?)\1/g, '$2').replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2').replace(/\*(?=\S)(.+?)\*/g, '$1')
  .replace(/(?<![\p{L}\p{N}])_(?=\S)(.+?)_(?![\p{L}\p{N}])/gu, '$1').replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\s+/g, ' ').trim();

const SUMMARY_CHARS = 140;
// The first sentence of a text, cut at a word to about `cap` characters with an ellipsis when longer.
const sentence = (text, cap = SUMMARY_CHARS) => {
  const end = /[.!?]["')\]]*(?=\s+[\p{Lu}\p{N}"'(\[`]|$)/u.exec(text);
  const first = end ? text.slice(0, end.index + end[0].length) : text;
  if (first.length <= cap) return first;
  const cut = first.slice(0, cap);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : cut.length).replace(/[\s,;:]+$/, '')}…`;
};

// A Markdown text's first heading and the first sentence of the first paragraph under it (or of its first paragraph when
// none follows a heading), as plain text; '' when it has none. Front matter, comments, fences, headings, rules, tables,
// lists, quotes and lines of only images are skipped; a line led by a presentational tag loses its tags, as in the reader.
function outline(text, cap) {
  const lines = uncomment(withoutFrontMatter(text).split('\n'));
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
  return { title, summary: first ? sentence(first, cap) : '' };
}

// The first sentence of a Markdown text as plain text, for a one-line summary (DH-1477; the Decisions view uses it too,
// whole: `cap` Infinity, DH-1728).
export const firstSentence = (text, cap) => outline(text, cap).summary;

// Each listed document's title and summary, read once per page from the pinned blobs and kept on its index.
function outlines(docs, files) {
  docs.outlines ??= new Map();
  const missing = files.filter((f) => !docs.outlines.has(f));
  if (missing.length) {
    const texts = readBlobs(docs, missing.map((f) => docs.files.get(f).sha));
    missing.forEach((f, n) => docs.outlines.set(f, outline(texts[n])));
  }
  return docs.outlines;
}

// ---- Sections, for search and contents (DH-1736) ------------------------------------------------------------------

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const unescapeHtml = (text) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);
// Rendered HTML as the words a reader sees: block tags part words, inline tags do not.
const textOf = (html) => unescapeHtml(html.replace(/<\/?(?:p|h[1-6]|li|ul|ol|pre|blockquote|div|table|thead|tbody|tr|td|th|hr|br|details|summary)\b[^>]*>/g, ' ')
  .replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

// A rendered document cut at its headings: each section's heading id, heading text, words and the words under its
// heading; the text before the first heading has id ''.
const sectionsOf = (html) => html.split(/(?=<h[1-6] id=")/).map((part) => {
  const head = /^<h([1-6]) id="([^"]*)">([\s\S]*?)<\/h\1>/.exec(part);
  return { id: head ? head[2] : '', title: head ? textOf(head[3]) : '', text: textOf(part), under: textOf(part.slice(head ? head[0].length : 0)) };
});

// A document's sections, rendered once per page from the pinned blob and kept on its index.
function sections(docs, file, text) {
  docs.sections ??= new Map();
  if (!docs.sections.has(file)) docs.sections.set(file, sectionsOf(renderMarkdown(withoutFrontMatter(text), { docs, key: '', file })));
  return docs.sections.get(file);
}

// About 70 characters before a match and 90 after it, widened or narrowed to whole words, with an ellipsis where cut;
// without a match the text's opening words.
function snippet(text, hit) {
  hit ??= { index: 0, 0: '' };
  const end = hit.index + hit[0].length;
  let from = Math.max(0, hit.index - 70);
  let to = Math.min(text.length, end + 90);
  if (from > 0 && text[from - 1] !== ' ') {
    const space = text.indexOf(' ', from);
    from = space >= 0 && space < hit.index ? space + 1 : text.lastIndexOf(' ', hit.index - 1) + 1;
  }
  if (to < text.length && text[to] !== ' ') {
    const space = text.lastIndexOf(' ', to);
    const after = text.indexOf(' ', end);
    to = space >= end ? space : after < 0 ? text.length : after;
  }
  return `${from > 0 ? '…' : ''}${escape(text.slice(from, hit.index))}${hit[0] && `<mark>${escape(hit[0])}</mark>`}${escape(text.slice(end, to))}${to < text.length ? '…' : ''}`;
}

// The contents of a long document: its second- and third-level headings, after its title when it opens with one.
function withContents(html) {
  if (textOf(html).split(' ').length <= LIMITS.contentsWords) return html;
  const items = [...html.matchAll(/<h([23]) id="([^"]*)">([\s\S]*?)<\/h\1>/g)]
    .map((m) => `<li class="doc-toc-${m[1]}"><a href="#${escape(encodeURIComponent(unescapeHtml(m[2])))}">${escape(textOf(m[3]))}</a></li>`);
  if (!items.length) return html;
  const toc = `<details class="doc-toc" open><summary>Contents</summary><ol>${items.join('')}</ol></details>\n`;
  const title = /^<h1 id="[^"]*">[\s\S]*?<\/h1>\n/.exec(html);
  return title ? `${title[0]}${toc}${html.slice(title[0].length)}` : `${toc}${html}`;
}

// ---- Views -------------------------------------------------------------------------------------------------------

// DH-1857: Chromatic Motion. The index groups are glass under an eyebrow heading with a short chroma dash; the reader,
// which the Manual shares, is calm: the document on a near-opaque panel under a thin chroma hairline, its second-level
// headings marked by the same dash, the list beside it glass with the open document marked as the sidebar marks a view,
// and the shell's scroll effect on titles kept off the document's own headings. Search hits and the later index groups
// come into focus as they scroll in.
export const DOCS_STYLE = `
.docs-search{display:flex;gap:8px;margin:0 0 20px;max-width:640px}
.docs-search input{flex:1;min-width:0}
.docs-left-out{max-width:72ch;margin:0 0 18px;color:var(--muted);font-size:var(--text-sm)}
.docs-group{max-width:1200px;margin:0 0 16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi);overflow:hidden}
.docs-group h2{position:relative;margin:0;padding:10px 18px;background:var(--glass-2);border-bottom:1px solid var(--glass-line);font-size:var(--text-xs);font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.docs-group h2::after{content:"";position:absolute;left:18px;bottom:-1px;width:36px;height:2px;border-radius:var(--radius-sm);background:var(--chroma)}
.docs-list{list-style:none;margin:0;padding:0}
.docs-list{margin-bottom:-1px}
.doc-row{min-width:0;border-bottom:1px solid var(--glass-line)}
.doc-row a{display:flex;flex-direction:column;gap:2px;padding:10px 18px;color:var(--text);text-decoration:none;word-break:break-word;transition:background-color .2s}
.doc-row a:hover{background:var(--glass-2)}
.doc-row a:hover .doc-title{color:var(--accent)}
.doc-title{color:var(--text);font-weight:600}
.doc-summary{color:var(--muted);font-size:var(--text-sm);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.doc-path{color:var(--muted);font-size:var(--text-xs);font-family:var(--font-mono);opacity:.85}
@media (min-width:1000px){.docs-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.doc-row:nth-child(odd){border-right:1px solid var(--glass-line)}}
.docs-hits{list-style:none;margin:0;padding:0;max-width:960px}
.docs-hit{margin:0 0 10px;padding:12px 16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--shadow),var(--glass-hi);transition:border-color .25s,box-shadow .25s}
.docs-hit:hover{border-color:color-mix(in srgb,var(--accent) 35%,transparent);box-shadow:var(--glow)}
.docs-hit a{font-weight:600;text-decoration:none}
.docs-hit p{margin:4px 0 0;color:var(--muted);font-size:var(--text-sm)}
.docs-hit-section{color:var(--muted);font-weight:var(--weight-text)}
.docs-hit .doc-path{display:block;font-weight:400}
.docs-hit mark{background:var(--warn-bg);color:var(--text);border-radius:var(--radius-sm)}
.reader{display:grid;grid-template-columns:minmax(180px,240px) minmax(0,1fr);gap:20px;align-items:start}
.reader>.doc-nav{position:sticky;top:64px;max-height:calc(100vh - 84px);overflow:auto;padding:10px 8px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi);font-size:var(--text-sm)}
@media (max-width:900px){.reader{grid-template-columns:minmax(0,1fr);gap:12px}.reader>.doc-nav{position:static;max-height:none;padding:4px 8px}}
.doc-nav-fold>summary{cursor:pointer;margin:6px 8px;font-size:var(--text-xs);font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.doc-nav-fold[open]>summary{margin-bottom:8px}
@media (min-width:901px){.doc-nav-fold::details-content{content-visibility:visible}.doc-nav-fold>summary{pointer-events:none;list-style:none}.doc-nav-fold>summary::-webkit-details-marker{display:none}}
.doc-nav ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.doc-nav a{display:block;padding:5px 8px;border-radius:var(--radius);color:var(--muted);text-decoration:none;word-break:break-word;transition:background-color .2s,color .2s}
.doc-nav a:hover{background:var(--glass-2);color:var(--text)}
.doc-nav a[aria-current]{background:var(--chroma-soft);color:var(--text);font-weight:600;box-shadow:inset 2px 0 0 var(--chroma-2)}
.doc-nav .doc-nav-all{color:var(--accent);font-weight:var(--weight-strong)}
.doc{position:relative;max-width:86ch;min-width:0;padding:26px 32px;background:color-mix(in srgb,var(--panel) 95%,transparent);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi);line-height:1.65}
.doc::before{content:"";position:absolute;top:-1px;left:32px;right:32px;height:2px;border-radius:var(--radius-sm);background:linear-gradient(90deg,transparent,var(--chroma-1),var(--chroma-2),var(--chroma-3),transparent)}
.doc>:first-child{margin-top:0}
.doc h1,.doc h2,.doc h3,.doc h4{margin:1.6em 0 .5em;line-height:1.25}
.doc h1{font-size:var(--text-xl)}.doc h2{font-size:var(--text-lg)}.doc h3{font-size:var(--text-lg)}.doc h4,.doc h5,.doc h6{font-size:var(--text-md)}
.doc h2::after{content:"";display:block;width:32px;height:2px;margin-top:8px;border-radius:var(--radius-sm);background:var(--chroma)}
.doc p,.doc ul,.doc ol,.doc blockquote,.doc pre,.doc .doc-table{margin:0 0 14px}
.doc code{background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius-sm);padding:1px 6px;font:var(--text-sm) var(--font-mono)}
.doc pre{overflow:auto;padding:14px 16px;background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius);line-height:1.5}
.doc pre code{background:none;border:0;padding:0}
.doc blockquote{padding:2px 16px;border-left:3px solid var(--chroma-2);color:var(--muted)}
.doc .doc-table{overflow:auto}
.doc table{border-collapse:collapse;width:100%;line-height:1.5}
.doc th,.doc td{padding:8px 12px;border:1px solid var(--line);text-align:left;vertical-align:top}
.doc th{background:var(--panel-2);font-weight:600}
.doc hr{height:1px;margin:24px 0;border:0;background:linear-gradient(90deg,transparent,var(--line) 15%,var(--line) 85%,transparent)}
.doc-unlinked{color:var(--muted)}
.doc-picture{max-width:100%;height:auto;vertical-align:middle}
.doc-toc{margin:0 0 18px;padding:10px 16px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);font-size:var(--text-md)}
.doc-toc>summary{cursor:pointer;font-weight:600;color:var(--muted)}
.doc .doc-toc ol{margin:6px 0 0;padding-left:20px}
.doc-toc .doc-toc-3{margin-left:16px;list-style:circle}
.doc-note{margin:0 0 14px;padding:10px 16px;background:var(--panel-2);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:var(--radius)}
.doc .doc-note-title{margin:0 0 6px;font-weight:600;color:var(--accent)}
.doc .doc-note>:last-child{margin-bottom:0}
.doc-note-tip{border-left-color:var(--ok)}.doc .doc-note-tip .doc-note-title{color:var(--ok)}
.doc-note-warning,.doc-note-caution{border-left-color:var(--warn)}.doc .doc-note-warning .doc-note-title,.doc .doc-note-caution .doc-note-title{color:var(--warn)}
.doc-image{display:inline-block;padding:0 6px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--panel-2);color:var(--muted);font-size:var(--text-xs);line-height:1.6}
@keyframes docs-rise{from{opacity:0;transform:translate3d(0,28px,0)}}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){
.docs-hit{animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0px entry min(100px,100%)}
.docs-hit:nth-child(even){animation-range:entry min(24px,25%) entry min(124px,100%)}
.docs-group+.docs-group{animation:docs-rise linear both;animation-timeline:view();animation-range:entry 0px entry min(160px,100%)}
}}
`;

const GROUPS = [
  ['Start here', (p) => p === 'README.md' || p === 'docs/guide.md' || p === 'docs/goals.md'],
  ['Guide topics', (p) => p.startsWith('docs/guide/') && !p.startsWith('docs/guide/manual/')],
  ['Manual', (p) => p.startsWith('docs/guide/manual/')],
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

// DH-1831: a group's files in the order of the titles they are shown by, with those titles. A ": "-ended prefix that two
// or more titles of the group share (task-bound ones counted, so the index, the reader and search agree) is dropped and
// the rest capitalised, except a leading `hb`; a title that cannot be read is the file name. Start here keeps its order.
function shownGroup(docs, n) {
  const files = inGroup(docs, n);
  let known = new Map();
  // A read failure leaves the file names, and the next request reads again.
  try { known = outlines(docs, files); } catch {}
  const full = new Map(files.map((f) => [f, known.get(f)?.title || path.posix.basename(f)]));
  const prefixOf = (title) => /^.+?: /.exec(title)?.[0];
  const shared = new Map();
  for (const title of full.values()) if (prefixOf(title)) shared.set(prefixOf(title), (shared.get(prefixOf(title)) ?? 0) + 1);
  const titles = new Map([...full].map(([f, title]) => {
    const prefix = prefixOf(title);
    if (!(shared.get(prefix) > 1)) return [f, title];
    const rest = title.slice(prefix.length);
    return [f, /^hb\b/.test(rest) ? rest : rest.charAt(0).toUpperCase() + rest.slice(1)];
  }));
  if (n) files.sort((a, b) => titles.get(a).localeCompare(titles.get(b), undefined, { sensitivity: 'base' }) || (a < b ? -1 : 1));
  return { files, titles, known };
}

function notice(docs, bound) {
  const left = `${docs.omitted ? `${docs.omitted} larger or surplus documents are left out. ` : ''}${bound ? `${bound} task- and issue-bound documents are left out of this list; search and each document's address still reach them.` : ''}`.trim();
  return `${left ? `<p class="docs-left-out">${left}</p>\n` : ''}${details('Source', `<p>Committed Markdown at commit ${escape(docs.commit.slice(0, 12))}${docs.remote ? '' : ', read when this page started. Uncommitted edits are not shown'}.</p>`)}`;
}

// DH-3071: where the pages of a project opened by its address come from.
function sourceOf({ remote, reading }, { copies }) {
  if (!remote) return '';
  const why = reading.code === null ? 'This repository holds no code, so these are the copies of documents its backlog holds.'
    : reading.documents ? `${reading.documents} ${copies ? 'These are the copies its backlog holds.' : 'These are the ones read last.'}`
      : copies ? 'The documents of the default branch are still being read. Until then these are the copies the backlog holds.' : 'These are the documents of the default branch, as read last.';
  return `<p class="docs-left-out">${escape(why)}</p>`;
}

const unavailable = (project, docs) => `<h1>Documents</h1>
<div class="needs-you"><h2>Documents unavailable</h2><p>${escape(project.name)}'s committed documents cannot be read: ${escape(docs.error)}</p><p class="chat-note">The Backlog and the other views stay served.</p></div>`;

function searchForm(project, query) {
  return `<form class="docs-search" method="get" action="/p/${encodeURIComponent(project.key)}/docs" role="search"><input type="search" name="q" value="${escape(query)}" maxlength="${LIMITS.query}" placeholder="Search documents" aria-label="Search documents" class="control"><button type="submit" class="control">Search</button></form>`;
}

// DH-2880: the matching documents in ranks: the words are the whole title (DH-2898), in the title, in another heading, or only in
// the text (or the name). Inside a rank the files keep their path order.
function hits(project, docs, query) {
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const files = [...docs.files.keys()].sort();
  const texts = readBlobs(docs, files.map((f) => docs.files.get(f).sha));
  const found = [];
  const groups = new Map();
  files.forEach((file, n) => {
    const body = re.test(texts[n]);
    if (!body && !re.test(file)) return;
    const group = groupOf(file);
    if (!groups.has(group)) groups.set(group, shownGroup(docs, group));
    const { titles, known } = groups.get(group);
    const title = known.get(file)?.title;
    // The section whose heading matches, or else the first one whose rendered words do, read as plain text and opened at
    // its heading; a match only in the Markdown source (an address, a comment) or in the name opens the document's top.
    const parts = body ? sections(docs, file, texts[n]) : [];
    const inTitle = re.test(titles.get(file)) || re.test(title ?? '');
    const isTitle = [titles.get(file), title].some((t) => t?.toLowerCase() === query.toLowerCase());
    const headed = inTitle ? undefined : parts.find((part) => part.title !== title && re.test(part.title));
    const shown = headed ?? parts.find((part) => re.test(part.text));
    const at = shown?.id ? `#${escape(encodeURIComponent(unescapeHtml(shown.id)))}` : '';
    // The document's own title heading is not named again as its section: the shown title stands for it.
    const section = shown?.title && shown.title !== title ? ` <span class="docs-hit-section">› ${escape(shown.title)}</span>` : '';
    // The link shows the heading, so the excerpt is the text under it.
    const under = shown?.under;
    found.push([isTitle ? -1 : inTitle ? 0 : headed ? 1 : 2, `<li class="docs-hit"><a href="${escape(addressOf(project.key, file))}${at}">${escape(titles.get(file))}${section}<span class="doc-path">${escape(file)}</span></a>${under ? `<p>${snippet(under, re.exec(under))}</p>` : ''}</li>`]);
  });
  return found.sort(([a], [b]) => a - b).map(([, html]) => html);
}

export function documentsView(project, query = '') {
  const docs = project.docs;
  if (!docs || docs.error) return unavailable(project, docs ?? { error: 'the page has no committed read for this project' });
  const q = query.trim();
  const bound = [...docs.files.keys()].filter(TASK_BOUND).length;
  // The title links the manual's section for what the page shows: a search's results or the index.
  const head = `<h1>Documents ${badge(docs.files.size - bound)}</h1>${howLink(project.key, 'documents', q ? 'search' : 'the-index')}\n${sourceOf(project, docs)}${notice(docs, bound)}\n${searchForm(project, q)}`;
  if (q) {
    if (q.length > LIMITS.query) return `${head}<p class="empty">The search is limited to ${LIMITS.query} characters.</p>`;
    let found;
    try { found = hits(project, docs, q); } catch (e) { return unavailable(project, { error: e.message }); }
    if (!found.length) return `${head}<p class="empty">No document matches &ldquo;${escape(q)}&rdquo;.</p>`;
    const shown = found.slice(0, LIMITS.results);
    return `${head}<p class="lead">${found.length} ${found.length === 1 ? 'document matches' : 'documents match'} &ldquo;${escape(q)}&rdquo;${found.length > shown.length ? `; the first ${shown.length} are shown` : ''}.</p>\n<ul class="docs-hits">${shown.join('')}</ul>`;
  }
  if (!docs.files.size) return `${head}<p class="empty">This commit holds no Markdown documents.</p>`;
  // A read failure leaves the rows with their file name and path, and the next request reads again.
  try { outlines(docs, [...docs.files.keys()]); } catch {}
  const groups = GROUPS.map(([heading], n) => {
    const { files, titles, known } = shownGroup(docs, n);
    const rows = files.filter((f) => !TASK_BOUND(f)).map((f) => {
      const summary = known.get(f)?.summary;
      return `<li class="doc-row"><a href="${escape(addressOf(project.key, f))}"><span class="doc-title">${escape(titles.get(f))}</span>${summary ? `<span class="doc-summary">${escape(summary)}</span>` : ''}<span class="doc-path">${escape(f)}</span></a></li>`;
    });
    return rows.length ? `<section class="docs-group"><h2>${heading}</h2><ul class="docs-list">${rows.join('')}</ul></section>` : '';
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
  const crumb = `<p class="crumb"><a href="/p/${key}/docs">Documents</a> / ${escape(file)}${howLink(project.key, 'documents', 'a-document')}</p>`;
  let text;
  try { [text] = readBlobs(docs, [entry.sha]); } catch (e) { return `${crumb}${unavailable(project, { error: e.message })}`; }
  // The reader lists only the open document's group, so the page does not grow with the whole index. DH-1736: the list
  // is folded so a phone shows the document first; a wide window unfolds it (DOCS_STYLE). Rows show titles.
  const group = groupOf(file);
  const { files: listed, titles } = shownGroup(docs, group);
  const rows = listed.map((f) => `<li><a href="${escape(addressOf(project.key, f))}"${f === file ? ' aria-current="page"' : ''}>${escape(titles.get(f))}</a></li>`).join('');
  const nav = `<nav class="doc-nav" aria-label="Documents"><details class="doc-nav-fold"><summary>${GROUPS[group][0]} ${badge(listed.length)}</summary><a class="doc-nav-all" href="/p/${key}/docs">All documents</a><ul>${rows}</ul></details></nav>`;
  return `${crumb}
${details('Link and commit', `<p class="stable">Stable link: <a class="stable-link" href="${escape(addressOf(project.key, file))}">${escape(addressOf(project.key, file))}</a> &middot; committed at ${escape(docs.commit.slice(0, 12))}</p>`)}
<div class="reader">${nav}
<article class="doc">${withContents(renderMarkdown(withoutFrontMatter(text), { docs, key: project.key, file }))}</article></div>`;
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
  load: (project) => { project.docs = loadDocuments(project); project.guideIds = null; },
  route({ project, parts, query }) {
    if (parts[2] !== 'docs') return null;
    if (parts.length === 3) return documentsView(project, query.get('q') ?? '');
    if (parts.slice(3).some((p) => p.includes('/') || p.includes('\0'))) return null;
    const file = parts.slice(3).join('/');
    // DH-1736: a committed image of the document tree answers as its own bytes, from the pinned commit.
    const image = project.docs?.images?.get(file);
    if (image) return { type: imageType(file), bytes: git(project.docs, ['cat-file', 'blob', image.sha]) };
    return documentView(project, file);
  },
};
