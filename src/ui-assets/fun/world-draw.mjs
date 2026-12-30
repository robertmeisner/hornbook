// What stands over a 3D world of Fun mode (DH-2895), as HTML: the parts of the plain page (draw.mjs, flow.mjs) in another
// place, a list of everything the world shows for the keyboard and for screen readers, and the card (world-card.mjs). The
// server draws the choice of worlds with chooser(). page.mjs lays each drawing over what stands there, as it does alone.
import { FINISHED, attention, escape, folded, headline, known, minutes, rest, unbroken } from './draw.mjs';
import { strip } from './flow.mjs';
import { once } from './now.mjs';
import { joined } from './past.mjs';
import { drawCard } from './world-card.mjs';

const SHOWN = 12;
// The address of Live for a project, or for all without one; `world` null names none, so the last choice counts.
export const addressOf = (project, world = null) => `${project ? `/p/${encodeURIComponent(project)}` : ''}/live${world === null ? '' : `?world=${encodeURIComponent(world)}`}`;
export const PLAIN = 'plain';

// The choice in the head of the page: the plain page first, then each world with its picture, name and sentence, and where one that a project added
// comes from. Such a world is there only for the project that added it, so its link leads to that one;
// one of hb shows all projects too. The list ends with how to add a world: `prompts` are the texts for an agent (worldPrompts in src/agent-prompt.mjs), the commands those of the guide page (docs/guide/ui-fun-worlds.md). `off`: no project of the panel has the worlds of hb switched on.
const CUBE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l8.5 4.75v9.5L12 21.5l-8.5-4.75v-9.5zM3.5 7.25L12 12l8.5-4.75M12 12v9.5"/></svg>';
// Each word stands whole, so that no line ends inside `--git`.
const command = (text) => `<span class="fun-command"><code>${text.split(' ').map((word) => `<span>${escape(word)}</span>`).join(' ')}</code><button type="button" data-copy aria-label="Copy ${escape(text)}">Copy</button></span>`;
// The first line stands open with what the person fills in marked, and the rest is folded; the button copies both.
const prompt = ({ name, text, blanks }) => {
  const [first, ...rest] = text.split('\n'), marked = (s) => blanks.reduce((html, blank) => html.replaceAll(escape(blank), `<mark>${escape(blank)}</mark>`), escape(s));
  return `<div class="fun-prompt"><b>${escape(name)}</b><details><summary>${marked(first)}\n</summary>${marked(rest.join('\n'))}</details><button type="button" data-copy aria-label="Copy the text: ${escape(name)}">Copy</button></div>`;
};
const adding = (off, prompts) => `<li class="fun-add"><b>Add a world</b><span class="fun-quiet">Copy a text for your agent and fill in what is marked.</span>${prompts.map(prompt).join('')}`
  + `<details class="fun-typed"><summary>Type the commands yourself</summary><p>In the folder of a project:</p>${off ? `<p>Switch on the worlds that come with hb:</p>${command('hb component enable fun-worlds')}${command('hb upgrade')}` : ''}`
  + `<p>Add one from git, then run <b>hb upgrade</b>:</p>${command('hb component add pond worlds --git your-name/pond')}<p>Make your own and share it; the guide shows how:</p>${command('hb guide ui-fun-worlds')}</details></li>`;
export function chooser({ worlds, off }, project, prompts = []) {
  const entry = (id, href, picture, name, about, from) => `<li><a href="${escape(href)}" data-world="${escape(id)}">${picture}<span class="fun-words"><b>${escape(name)}</b><span class="fun-quiet">${escape(about)}</span>${from ? `<small class="fun-from">${escape(from)}</small>` : ''}</span></a></li>`;
  return `<details class="fun-worlds" id="fun-choice"><summary>${CUBE}<span>3D worlds</span><b id="fun-shown"></b></summary><ul>${entry(PLAIN, addressOf(project, PLAIN), '<span class="fun-plain" aria-hidden="true"><i></i><i></i><i></i></span>', 'Plain page', 'Everything in words and signs, without 3D.')}`
    + `${worlds.filter((w) => w.offered).map((w) => entry(w.id, addressOf(w.project ?? project, w.id), `<img src="${escape(w.picture)}" alt="" width="320" height="200" loading="lazy">`, w.name, w.about, w.from)).join('')}${adding(off, prompts)}</ul></details>`;
}
// The choice of project over a world, which hides the menu that holds it on the plain page.
export const projectChoice = (projects, project) => `<select id="fun-project" aria-label="Project">${[{ name: 'All projects' }, ...projects].map((p) => `<option value="${escape(addressOf(p.key))}"${p.key === project ? ' selected' : ''}>${escape(p.name)}</option>`).join('')}</select>`;

const row = (id, name, more) => `<li data-key="${escape(id)}"><button type="button" class="fun-event" data-key="row:${escape(id)}" data-choose="${escape(id)}">${name} <span class="fun-quiet">${more}</span></button></li>`;
const rows = (all) => (all.length ? `<ul class="fun-events">${all.join('')}</ul>` : '');

function everything({ state, project }, quiet, legend, card) {
  const agents = [...state.agents].sort((a, b) => Boolean(b.stopped) - Boolean(a.stopped)).map((a) => row(a.id, `<b>${unbroken(escape(a.task ?? 'Agent'))}</b> ${escape(a.title)}`, escape(a.stopped ? 'has stopped' : [a.doing, a.stepMinutes !== null && `for ${minutes(a.stepMinutes)}`].filter(Boolean).join(' '))));
  const stations = state.stations.map((s) => row(s.id, `<b>${escape(s.name)}</b>`, s.key === 'version' ? escape(state.project.release ?? (project === null ? 'none that all use' : 'not known')) : s.known ? s.count.toLocaleString('en') : s.key === 'landing' ? 'switched off' : 'not on record'));
  return `<h3>Agents</h3>${agents.length ? folded('all-agents', agents, SHOWN, rows) : quiet('No agent is at work')}`
    + `<h3>Landing</h3>${state.landing ? rows([row('landing', `<b>${unbroken(escape(state.landing.tasks.join(', ')))}</b>`, escape(state.landing.failed.length ? 'has failed' : state.landing.stepName ?? 'under way'))]) : quiet('Nothing is landing')}`
    + `<h3>Stations</h3>${rows(stations)}`
    + `${legend.length || card.length ? `<details class="fun-more" data-key="more:legend"><summary>What the signs mean</summary><dl class="fun-signs-of">${legend.map((l) => `<div><dt>${escape(l.sign)}</dt><dd>${escape(l.means)}</dd></div>`).join('')}</dl>${card.map((line) => `<p>${escape(line)}</p>`).join('')}</details>` : ''}`;
}

// The sound button says what is true now; a browser that cannot make sound has none.
const SOUND = { off: 'Sound<span> is</span> off', waits: 'Sound waits<span> for a click</span>', on: 'Sound<span> is</span> on' };
const soundButton = (is) => (is ? `<button type="button" class="fun-play" data-key="sound" data-sound aria-pressed="${is === 'on'}">${SOUND[is]}</button>` : '');

/** `over` is what world-page.mjs shows: { told, about, open (`all`, `done` or null), folded, sound (the state of sound-switch.mjs), legend, card (the lines of card-name.mjs) }. */
export function drawOver(state, view, over) {
  const shown = once(known(state, view)), { told, about, open, legend, card } = over;
  const panel = (name, title, inner) => `<section class="fun-part part-${name}" data-key="part:${name}" aria-label="${title}"${open === name && !over.folded ? '' : ' hidden'}>${inner}</section>`;
  const tab = (name, title) => `<button type="button" class="fun-play" data-key="open:${name}" data-open="${name}" aria-expanded="${open === name}">${title}</button>`;
  return `<div class="fun-head" data-key="head">${headline(shown, view)}${attention(shown, view)}</div>${drawCard(about)}`
    + `<div class="fun-parts" data-key="parts"><div class="fun-tabs" data-key="tabs">${over.folded ? '' : tab('all', 'Everything<span> here</span>') + tab('done', 'Finished<span> work</span>')}${soundButton(over.sound)}<button type="button" class="fun-play" data-key="open:fold" data-open="fold">${over.folded ? 'Show the words' : 'Hide<span> the words</span>'}</button></div>`
    + `${panel('all', 'Everything here', everything(told, (none) => `<p class="fun-quiet">${rest(state, none)}</p>`, legend, card))}${panel('done', 'Finished work', FINISHED)}</div>${strip(view.history ? { ...view, history: joined(view.history, state.projects) } : view)}`;
}
