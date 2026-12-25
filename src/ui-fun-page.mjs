// Fun mode's own page (DH-2888): /fun with the first state drawn in it, its files and its answers. The files are read
// once at start, as the photos are (src/ui-photos.mjs), and served by name from FILES; the answers are the functions in
// ANSWERS. A later part of Fun mode adds a file and one name in its list.
import fs from 'node:fs';
import path from 'node:path';
import { draw } from './ui-assets/fun/draw.mjs';
import { chooser } from './ui-assets/fun/world-draw.mjs';
import { escapeHtml } from './ui-components.mjs';
import { nowReader } from './ui-fun-data.mjs';
import { doneReader } from './ui-fun-done.mjs';
import { historyReader } from './ui-fun-history.mjs';
import { builderRoot } from './identity.mjs';
import { barePage, releaseBanner } from './ui-shell.mjs';
import { funWorlds } from './ui-fun-worlds.mjs';

const BASE = '/hb-ui/fun/', TYPES = { '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const FILES = new Map(['fun.css', 'page.mjs', 'draw.mjs', 'now.mjs', 'ask.mjs', 'past.mjs', 'replay.mjs', 'place.mjs', 'flow.mjs', 'done.css', 'done-page.mjs', 'done.mjs', 'days.mjs', 'world.css', 'world-mode.mjs', 'world-choice.mjs', 'world-page.mjs', 'world-facts.mjs', 'world-draw.mjs', 'world-card.mjs'].flatMap((name) => {
  try { return [[name, fs.readFileSync(path.join(builderRoot, 'src', 'ui-assets', 'fun', name), 'utf8')]]; } catch { return []; }
}));
const ANSWERS = { 'now.json': nowReader, 'history.json': historyReader, 'done.json': doneReader };

const data = (id, value) => `<script type="application/json" id="${id}">${JSON.stringify(value).replace(/</g, '\\u003c')}</script>`;

function page(projects, chosen, state, { boot, notice, worlds }) {
  const link = (href, name, on) => `<a href="${escapeHtml(href)}"${on ? ' aria-current="page"' : ''}>${escapeHtml(name)}</a>`;
  const filter = projects.length < 2 ? '' : `<nav class="fun-filter" aria-label="Project">${link('/fun', 'All projects', !chosen)}${projects.map((p) => link(`/fun?project=${encodeURIComponent(p.key)}`, p.name, p === chosen)).join('')}</nav>`;
  return barePage({
    title: `Fun mode · ${chosen?.name ?? (projects.length > 1 ? 'All projects' : projects[0].name)}`, scene: 'figure', boot,
    head: [...FILES.keys()].filter((name) => name.endsWith('.css') && (worlds || name !== 'world.css')).map((name) => `<link rel="stylesheet" href="${BASE}${name}">`).join(''),
    body: `<div class="fun-page"><header class="fun-top"><a class="fun-back" href="/">Back to the panel</a>${worlds ? chooser(worlds, chosen?.key) : ''}${filter}</header>
${notice ? releaseBanner(notice) : ''}<p class="fun-lost" id="fun-lost" role="status" hidden></p>${worlds ? '<p class="fun-lost" id="fun-world-said" role="status" hidden></p>' : ''}
<main class="main" id="fun-stage">${draw(state)}</main></div>
<div class="fun-sky" id="fun-moments" aria-hidden="true"></div><p class="sr-only" id="fun-said" role="status"></p><div class="fun-about" id="fun-about" role="tooltip" hidden></div>
${data('fun-first', state)}${worlds ? data('fun-worlds', worlds) : ''}<script type="module" src="${BASE}page.mjs"></script>`,
  });
}

// `state` is the page server's; `notice` answers the newer-release banner's facts. An address that is none of Fun
// mode's, or names no project, answers null.
export function funAnswers(state, notice) {
  const answers = Object.fromEntries(Object.entries(ANSWERS).map(([name, reader]) => [name, reader(state)]));
  const worlds = funWorlds(state, { base: BASE, page: '/fun' });
  // `origin` is the address the browser asked under, as `localhost` and `127.0.0.1` are two places to it.
  return async ({ pathname, searchParams }, origin) => {
    const name = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : null;
    if (FILES.has(name)) return { body: FILES.get(name), type: TYPES[path.extname(name)] };
    const file = name && worlds.file(name, origin, searchParams.get('project'));
    if (file) return file;
    if (pathname !== '/fun' && !Object.hasOwn(answers, name ?? '')) return null;
    const key = searchParams.get('project'), chosen = key === null ? null : state.byKey.get(key);
    if (key !== null && !chosen) return null;
    const projects = chosen ? [chosen] : state.projects;
    if (name) return { body: JSON.stringify(await answers[name](projects, searchParams)), type: 'application/json; charset=utf-8' };
    const about = worlds.about(chosen);
    return {
      body: page(state.projects, chosen, await answers['now.json'](projects), { boot: state.boot, notice: notice(), worlds: about }), type: 'text/html; charset=utf-8',
      ...(about && { headers: worlds.pageHeaders(origin) }),
    };
  };
}
