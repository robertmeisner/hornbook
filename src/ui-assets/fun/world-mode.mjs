// A 3D world behind Fun mode in the browser (DH-2895). page.mjs loads this only where a shown project has the worlds on.
// It keeps a person's choice, opens the chosen world in its frame and hands on what they point at, press and choose; what
// both sides show is world-page.mjs. The stage of the worlds is loaded only when one is opened.
import { choiceOf } from './world-choice.mjs';
import { addressOf } from './world-draw.mjs';
import { closedWords, worldPage } from './world-page.mjs';

const KEPT = 'hb-fun-world', STAGE = '/hb-ui/fun/stage/';
const byId = (id) => document.getElementById(id);
// A browser that keeps nothing still opens a world for this visit.
const kept = () => { try { return localStorage.getItem(KEPT); } catch { return null; } };
const keep = (id) => { try { localStorage.setItem(KEPT, id); } catch { /* see above */ } };

/** Answers with the world of this page (world-page.mjs), or null for the plain page. */
export async function worldMode({ stage, changed }) {
  const told = JSON.parse(byId('fun-worlds').textContent), query = new URLSearchParams(location.search), project = query.get('project');
  const choice = byId('fun-choice'), said = byId('fun-world-said');
  const mark = (id) => { for (const a of choice.querySelectorAll('[data-world]')) if (a.dataset.world === id) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); };
  choice.addEventListener('click', (e) => { const id = e.target.closest('[data-world]')?.dataset.world; if (id) keep(id); });
  document.addEventListener('click', (e) => { if (!choice.contains(e.target)) choice.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && choice.open) { e.preventDefault(); choice.open = false; choice.querySelector('summary').focus(); } });

  const { world, to } = choiceOf({ asked: query.get('world'), kept: kept(), told, project });
  if (to) { location.replace(to); return null; }
  mark('plain');
  if (!world) return null;
  const closed = (words) => { said.textContent = words; said.hidden = false; document.documentElement.classList.remove('over-world'); mark('plain'); };
  let door, finished;
  try { [door, finished] = await Promise.all([import(`${STAGE}door.js`), import(`${STAGE}finished.js`)]); } catch (error) { console.error(error); closed(closedWords(world.name, 'missing')); return null; }
  if (!door.hasWebGL()) { closed(closedWords(world.name, 'without')); return null; }

  mark(world.id);
  // The other projects keep the world; all projects together have none.
  for (const a of document.querySelectorAll('.fun-filter a')) { const key = new URL(a.href).searchParams.get('project'); a.setAttribute('href', addressOf(key, key ? world.id : 'plain')); }
  const system = matchMedia('(prefers-color-scheme: light)'), theme = () => document.documentElement.dataset.theme;
  const look = () => (['light', 'dark'].includes(theme()) ? theme() : system.matches ? 'light' : 'dark');
  const over = worldPage({
    world, project, makeDoor: door.makeDoor, finishedWork: finished.finishedWork, changed, closed,
    door: { address: told.frame, look: look(), still: matchMedia('(prefers-reduced-motion: reduce)').matches, walls: '.fun-top>*,.fun-lost,.fun-head,.fun-card,.fun-tabs,.fun-part,.fun-time' },
    frame() {
      const frame = document.createElement('iframe');
      for (const [name, value] of Object.entries({ id: 'fun-world', title: `The world ${world.name}`, tabindex: '-1', 'aria-hidden': 'true', referrerpolicy: 'no-referrer' })) frame.setAttribute(name, value);
      document.body.prepend(frame);
      document.documentElement.classList.add('over-world');
      return frame;
    },
  });
  const worn = () => over.look(look());
  system.addEventListener('change', worn);
  new MutationObserver(worn).observe(document.documentElement, { attributeFilter: ['data-theme'] });

  const named = (target) => { const did = target.closest?.('[data-key^="did:"]'); return target.closest?.('[data-choose]')?.dataset.choose ?? (did && `task:${did.dataset.key.slice(`did:${project}:`.length)}`); };
  stage.addEventListener('click', (e) => {
    if (!over.shown || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const id = named(e.target), open = e.target.closest('[data-open]')?.dataset.open;
    if (id === undefined || id === null) { if (['all', 'done', 'fold'].includes(open)) over.show(open); return; }
    e.preventDefault();
    const from = over.chosen;
    over.choose(id || null, { go: true });
    // The focus goes into the card, and back to what it was about.
    (byId('fun-card-name') ?? [...stage.querySelectorAll('[data-choose]')].find((b) => b.dataset.choose === from && b.checkVisibility()) ?? byId('fun-now-said')).focus({ preventScroll: true });
  });
  for (const type of ['pointerover', 'focusin']) stage.addEventListener(type, (e) => { if (over.shown) over.point(named(e.target) || null); });
  stage.addEventListener('pointerleave', () => over.point(null));
  return over;
}
