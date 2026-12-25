// The hb ui manual (DH-1462): Markdown pages shipped in the hb package under docs/guide/manual/, read from this
// module's own package folder and never from a project's repository, served at /p/<project>/manual[/<page>] and
// rendered with the Documents view's renderer, its relative links pointed at the manual's own addresses.
import fs from 'node:fs';
import path from 'node:path';
import { NAV_ORDER, badge, escapeHtml as escape } from './ui-components.mjs';
import { renderMarkdown } from './ui-documents.mjs';

export const MANUAL_DIR = path.join(import.meta.dirname, '..', 'docs', 'guide', 'manual');

const PAGE = /^[a-z0-9][a-z0-9-]*$/;
// DH-1846: the side list reads the index, each view's page in the sidebar's order (NAV_ORDER) with the Tasks Links
// layout's page after Tasks, then Help and the Glossary; any other page follows by name. The Documents view's id is docs, and Live's page keeps its first file name.
const PAGE_ORDER = ['index', ...NAV_ORDER.flatMap((id) => (id === 'tasks' ? ['tasks', 'connections'] : [{ docs: 'documents', live: 'fun-mode' }[id] ?? id])), 'help', 'glossary']
  .map((page) => `${page}.md`);
const rank = (file) => (PAGE_ORDER.includes(file) ? PAGE_ORDER.indexOf(file) : PAGE_ORDER.length);
const addressOf = (key, file) => `/p/${encodeURIComponent(key)}/manual/${encodeURIComponent(file.replace(/\.md$/, ''))}`;

// One manual page by name (a file `<name>.md` in MANUAL_DIR), or null when there is no such page (the caller answers 404).
function manualPage(key, page) {
  if (!PAGE.test(page)) return null;
  const files = fs.readdirSync(MANUAL_DIR).filter((f) => f.endsWith('.md') && PAGE.test(f.slice(0, -3))).sort();
  const file = `${page}.md`;
  if (!files.includes(file)) return null;
  const texts = new Map(files.map((f) => [f, fs.readFileSync(path.join(MANUAL_DIR, f), 'utf8')]));
  const title = (f) => /^# +(.+)$/m.exec(texts.get(f))?.[1].trim() ?? f.slice(0, -3);
  const order = [...files].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
  // DH-2880: folded like the Documents reader's list, so a phone shows the chapter first; a wide window unfolds it (DOCS_STYLE).
  const nav = `<nav class="doc-nav" aria-label="Manual"><details class="doc-nav-fold"><summary>Chapters ${badge(order.length)}</summary><ul>${order.map((f) => `<li><a href="${escape(addressOf(key, f))}"${f === file ? ' aria-current="page"' : ''}>${escape(title(f))}</a></li>`).join('')}</ul></details></nav>`;
  const docs = { files: new Map(files.map((f) => [f, {}])) };
  return `<p class="crumb"><a href="/p/${encodeURIComponent(key)}/manual">Manual</a> / ${escape(title(file))}</p>
<div class="reader">${nav}
<article class="doc">${renderMarkdown(texts.get(file), { docs, key, file, address: addressOf })}</article></div>`;
}

// Left out of the main nav like Help: the page puts its link in the sidebar footer (src/ui-shell.mjs).
export const MANUAL_VIEW = {
  id: 'manual',
  label: 'Manual',
  manual: 'index',
  icon: '<svg class="icon manual" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.6C6.6 2.5 4.6 2.2 2 2.4v10.2c2.6-.2 4.6.1 6 1.2 1.4-1.1 3.4-1.4 6-1.2V2.4c-2.6-.2-4.6.1-6 1.2z"/><path d="M8 3.6v10.2"/></svg>',
  help: '<strong>Manual</strong> explains what each part of this page means, with a glossary of the words it uses.',
  keepOnSwitch: true,
  route: ({ project, parts }) => (parts[2] === 'manual' && parts.length <= 4 ? manualPage(project.key, parts[3] ?? 'index') : null),
};
