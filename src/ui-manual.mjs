// The hb ui manual (DH-1462): Markdown pages shipped in the hb package under docs/guide/manual/, read from this
// module's own package folder and never from a project's repository, served at /p/<project>/manual[/<page>] and
// rendered with the Documents view's renderer, its relative links pointed at the manual's own addresses.
import fs from 'node:fs';
import path from 'node:path';
import { escapeHtml as escape } from './ui-components.mjs';
import { renderMarkdown } from './ui-documents.mjs';

export const MANUAL_DIR = path.join(import.meta.dirname, '..', 'docs', 'guide', 'manual');

const PAGE = /^[a-z0-9][a-z0-9-]*$/;
const addressOf = (key, file) => `/p/${encodeURIComponent(key)}/manual/${encodeURIComponent(file.replace(/\.md$/, ''))}`;

// One manual page by name (a file `<name>.md` in MANUAL_DIR), or null when there is no such page (the caller answers 404).
function manualPage(key, page) {
  if (!PAGE.test(page)) return null;
  const files = fs.readdirSync(MANUAL_DIR).filter((f) => f.endsWith('.md') && PAGE.test(f.slice(0, -3))).sort();
  const file = `${page}.md`;
  if (!files.includes(file)) return null;
  const texts = new Map(files.map((f) => [f, fs.readFileSync(path.join(MANUAL_DIR, f), 'utf8')]));
  const title = (f) => /^# +(.+)$/m.exec(texts.get(f))?.[1].trim() ?? f.slice(0, -3);
  const order = ['index.md', ...files.filter((f) => f !== 'index.md')];
  const nav = `<nav class="doc-nav" aria-label="Manual"><ul>${order.map((f) => `<li><a href="${escape(addressOf(key, f))}"${f === file ? ' aria-current="page"' : ''}>${escape(title(f))}</a></li>`).join('')}</ul></nav>`;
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
  // DH-1463: a link follows its heading as a sibling, so the heading shrinks to its text and the link sits beside it;
  // the task pane's title keeps its line clamp and the link takes the next row of its header.
  style: '.how-link{margin-left:8px;font-size:var(--text-xs);font-weight:var(--weight-text);letter-spacing:0;vertical-align:middle;white-space:nowrap}:is(h1,h2,h3):not(.pane-title):has(+.how-link){display:inline-block}.pane-head>.how-link{margin-left:0;align-self:flex-start}',
  keepOnSwitch: true,
  route: ({ project, parts }) => (parts[2] === 'manual' && parts.length <= 4 ? manualPage(project.key, parts[3] ?? 'index') : null),
};
