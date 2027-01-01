// What Live shows (DH-2888) inside the frame of every view (DH-2947): the page with the first state drawn in it, its files
// and its answers. The files are read once at start, as the photos are (src/ui-photos.mjs), and served by name from FILES;
// the answers are the functions in ANSWERS. A later part of Live adds a file and one name in its list.
import fs from 'node:fs';
import path from 'node:path';
import { BLANKS, worldPrompts } from './agent-prompt.mjs';
import { draw } from './ui-assets/fun/draw.mjs';
import { PLAIN, addressOf, chooser, projectChoice } from './ui-assets/fun/world-draw.mjs';
import { escapeHtml } from './ui-components.mjs';
import { nowReader } from './ui-fun-data.mjs';
import { dayReader } from './ui-fun-day.mjs';
import { doneReader } from './ui-fun-done.mjs';
import { historyReader } from './ui-fun-history.mjs';
import { builderRoot } from './identity.mjs';
import { funWorlds } from './ui-fun-worlds.mjs';

const BASE = '/hb-ui/fun/', TYPES = { '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const FILES = new Map(['fun.css', 'page.mjs', 'old-places.mjs', 'draw.mjs', 'now.mjs', 'stage-names.mjs', 'ask.mjs', 'past.mjs', 'replay.mjs', 'place.mjs', 'flow.mjs', 'projects.mjs', 'media-icons.mjs', 'done.css', 'done-page.mjs', 'done.mjs', 'days.mjs', 'world.css', 'world-mode.mjs', 'copy.mjs', 'world-choice.mjs', 'world-page.mjs', 'world-facts.mjs', 'world-draw.mjs', 'world-card.mjs', 'card-name.mjs', 'sound-switch.mjs', 'sound-choice.mjs', 'sound.mjs'].flatMap((name) => {
  try { return [[name, fs.readFileSync(path.join(builderRoot, 'src', 'ui-assets', 'fun', name), 'utf8')]]; } catch { return []; }
}));
const ANSWERS = { 'now.json': nowReader, 'history.json': historyReader, 'done.json': doneReader, 'day.json': dayReader };

const data = (id, value) => `<script type="application/json" id="${id}">${JSON.stringify(value).replace(/</g, '\\u003c')}</script>`;

// `worlds` is what funWorlds tells, null for an hb without them, and `projects` are all of the panel.
// The empty live part lets the frame's refresh follow the counters and the marks of the menu and leaves the rest to page.mjs.
function page(chosen, state, worlds, projects) {
  const css = [...FILES.keys()].filter((name) => name.endsWith('.css') && (worlds || name !== 'world.css')).map((name) => `<link rel="stylesheet" href="${BASE}${name}">`).join('');
  return `${css}<div data-live="live"></div><div class="fun-page">${worlds ? `<header class="fun-top"><a class="fun-back" href="${escapeHtml(addressOf(chosen?.key, PLAIN))}" data-world="${PLAIN}">Back to Live</a>${chooser(worlds, chosen?.key, worldPrompts(chosen?.remote ? undefined : chosen?.name).map((p) => ({ ...p, blanks: Object.values(BLANKS) })))}${projectChoice(projects, chosen?.key)}</header>` : ''}
<p class="fun-lost" id="fun-lost" role="status" hidden></p>${worlds ? '<p class="fun-lost" id="fun-world-said" role="status" hidden></p>' : ''}
<div class="fun-stage" id="fun-stage">${draw(state)}</div></div>
<div class="fun-sky" id="fun-moments" aria-hidden="true"></div><p class="sr-only" id="fun-said" role="status"></p><div class="fun-about" id="fun-about" role="tooltip" hidden></div>
${data('fun-first', state)}${worlds?.frame || worlds?.elsewhere.length ? data('fun-worlds', worlds) : ''}<script type="module" src="${BASE}page.mjs"></script>`;
}

// `state` is the page server's. `answer` gives a file or what is going on now, or null for an address that is none of
// them or names no project; `page` what stands in the frame for the project `chosen` (null for all), with the headers a
// page with 3D worlds needs. `origin` is the address the browser asked under, as `localhost` and `127.0.0.1` are two
// places to it.
export function funAnswers(state) {
  const answers = Object.fromEntries(Object.entries(ANSWERS).map(([name, reader]) => [name, reader(state)]));
  const worlds = funWorlds(state, { base: BASE, page: '/live' });
  return {
    async answer({ pathname, searchParams }, origin) {
      const name = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : '', key = searchParams.get('project');
      if (FILES.has(name)) return { body: FILES.get(name), type: TYPES[path.extname(name)] };
      const file = name && worlds.file(name, origin, key);
      if (file) return file;
      if (!Object.hasOwn(answers, name) || (key !== null && !state.byKey.has(key))) return null;
      return { body: JSON.stringify(await answers[name](key === null ? state.projects : [state.byKey.get(key)], searchParams)), type: 'application/json; charset=utf-8' };
    },
    async page(chosen, origin) {
      const about = worlds.about(chosen);
      const now = await answers['now.json'](chosen ? [chosen] : state.projects);
      return { body: page(chosen, now, about, state.projects), headers: about?.frame ? worlds.pageHeaders(origin) : {}, projects: now.projects };
    },
  };
}
