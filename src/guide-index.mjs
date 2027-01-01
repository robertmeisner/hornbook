// DH-1783: the "## Topics" list of docs/guide.md is built from the topic pages (docs/guide/*.md) at every source release build
// (prepareSource), so a task that adds or changes a page edits only that page and never a hand-kept list.
import path from 'node:path';

const INTRO = 'The guide is this index and the topic pages. `hb guide <page>` prints a page, `hb guide <page>#<section>` one section of it. This list is generated from the pages when a release is built: each entry gives a page\'s opening summary and lists every section heading on it, so a change updates its own page and never edits this list by hand.';
const HEADING = /^(#{1,6}) +(.+?) *#* *$/;
const FENCE = /^\s*```/;
const ENTRY = /^- \[[^\]]*\]\(guide\/([^)#\s]+\.md)\)/;

// Each line with whether it lies outside a code fence (a fence line itself counts as inside).
function outside(lines) {
  let fence = false;
  return lines.map((line) => {
    if (FENCE.test(line)) { fence = !fence; return false; }
    return !fence;
  });
}

// GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens.
const slug = (title) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');

// A link target of a page, rewritten to resolve from docs/, where guide.md sits.
function fromDocs(target, page) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/')) return target;
  if (target.startsWith('#')) return `guide/${page}${target}`;
  const at = target.indexOf('#');
  const rel = at < 0 ? target : target.slice(0, at);
  return path.posix.normalize(`guide/${rel}`) + (at < 0 ? '' : target.slice(at));
}

// A code span, or a link: only the link is rewritten, so an example of a link stays as it is written.
const LINK = /(`+).*?\1|\[((?:`[^`]*`|[^[\]`])*)\]\(([^)#\s]+\.md)(#[^)\s]*)?\)/g;

// DH-3173: `text` with each link to a guide page written as the command that prints it, because the pages are read where only hb
// has them. `from` is the text's own place under docs/ (guide.md or guide/<page>), `pages` the file names in guide/. A place on the
// same page, a picture and any other file stay links.
export function linksAsCommands(text, from, pages) {
  const names = new Set(['guide.md', ...pages.map((page) => `guide/${page}`)]);
  const lines = text.split('\n');
  const ok = outside(lines);
  return lines.map((line, i) => (ok[i] ? line.replace(LINK, (all, code, title, target, anchor = '') => {
    const file = target && path.posix.join(path.posix.dirname(from), target);
    if (!names.has(file)) return all;
    const command = `\`hb guide ${path.posix.basename(file, '.md')}${anchor}\``;
    return file.endsWith(title.replaceAll('`', '')) ? command : `${title} (${command})`;
  }) : line)).join('\n');
}

// The page's first paragraph after its title line and before its first heading, as one line ('' when there is none).
export function pageSummary(text) {
  const lines = text.split(/\r?\n/);
  let i = HEADING.test(lines[0] ?? '') ? 1 : 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const out = [];
  for (; i < lines.length && lines[i].trim() && !HEADING.test(lines[i]) && !FENCE.test(lines[i]); i++) out.push(lines[i].trim());
  return out.join(' ');
}

// Each heading outside a code fence with its line, level, title and anchor; a repeated title's anchor gets a number.
function headingsOf(lines) {
  const seen = new Map();
  const found = [];
  outside(lines).forEach((ok, line) => {
    const m = ok && HEADING.exec(lines[line]);
    if (!m) return;
    const base = slug(m[2]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    found.push({ line, level: m[1].length, title: m[2], anchor: n ? `${base}-${n}` : base });
  });
  return found;
}

// The part of a page from the heading or named place (`<a id="...">`) with `anchor` to the next heading of the same or a
// higher rank; a named place ranks below every heading, so the next one ends it too. Null when the page has no such anchor.
export function guideSection(page, anchor) {
  const lines = page.split(/\r?\n/);
  const text = lines.join('\n');
  const starts = [];
  let at = 0;
  for (const line of lines) { starts.push(at); at += line.length + 1; }
  const ok = outside(lines);
  const marks = [
    ...headingsOf(lines).map((h) => ({ at: starts[h.line], rank: h.level, anchor: h.anchor })),
    ...lines.flatMap((line, i) => (ok[i] ? [...line.matchAll(/<a (?:id|name)="([^"]+)">/g)].map((m) => ({ at: starts[i] + m.index, rank: 7, anchor: m[1] })) : [])),
  ].sort((a, b) => a.at - b.at);
  const from = marks.findIndex((m) => m.anchor === anchor);
  if (from < 0) return null;
  const end = marks.slice(from + 1).find((m) => m.rank <= marks[from].rank);
  return `${text.slice(marks[from].at, end?.at).trimEnd()}\n`;
}

// One page's entry: the page link with its summary, then a link to each heading after the title, nested by level below
// the page's shallowest one.
function entry(page, text) {
  const summary = pageSummary(text).replace(/\]\(([^)\s]+)\)/g, (all, target) => `](${fromDocs(target, page)})`);
  const headings = headingsOf(text.split(/\r?\n/)).slice(1); // the first is the title line
  const top = Math.min(...headings.map((h) => h.level));
  return [
    `- [\`guide/${page}\`](guide/${page})${summary ? `: ${summary}` : ''}`,
    ...headings.map((h) => `${'  '.repeat(h.level - top + 1)}- [${h.title}](guide/${page}#${h.anchor})`),
  ];
}

// The guide with the body of its "## Topics" section rebuilt from `topics` (page name to text, as readGuideSources returns
// them). Pages keep the order of the section's own page entry lines; a page with none follows by file name; a page no longer
// in `topics` is dropped. Text before and after the section is kept byte for byte; a guide with no such section is returned as it is.
export function guideIndex(guide, topics) {
  const lines = guide.split('\n');
  const ok = outside(lines);
  const start = lines.findIndex((line, i) => ok[i] && /^## Topics\s*$/.test(line));
  if (start < 0) return guide;
  let end = lines.findIndex((line, i) => i > start && ok[i] && /^#{1,2} /.test(line));
  if (end < 0) end = lines.length;
  const order = [];
  for (const line of lines.slice(start + 1, end)) {
    const page = ENTRY.exec(line)?.[1];
    if (page && Object.hasOwn(topics, page) && !order.includes(page)) order.push(page);
  }
  order.push(...Object.keys(topics).filter((page) => !order.includes(page)).sort());
  const body = ['', INTRO, '', ...order.flatMap((page) => entry(page, topics[page])), ''];
  return [...lines.slice(0, start + 1), ...body, ...lines.slice(end)].join('\n');
}
