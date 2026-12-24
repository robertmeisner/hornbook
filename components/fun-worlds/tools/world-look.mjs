// world-look.mjs: what is asked of the answers of a world that is being played. Each question adds its sentence to `must` or `better`.
import { axes, eye, fit } from '../stage/camera-pose.js';

const number = Number.isFinite, place = (p) => p && [p.x, p.y, p.z].every(number);
const LANDING = 'station:landing';
const some = (ids) => (ids.length === 1 ? `${ids[0]} is` : ids.length <= 3 ? `${ids.join(', ')} are`
  : `${ids.slice(0, 3).join(', ')} and ${ids.length - 3} more are`);

/** What index.js exports. Answers whether the world can be played at all. */
export function lookAtExports(def, { must }) {
  if (!def || typeof def.create !== 'function') {
    must.add('index.js must `export default { legend, create(given) { return new YourWorld(given); } }`.'); return false;
  }
  if (!Array.isArray(def.legend) || def.legend.length < 3) {
    must.add("`legend` must explain the signs of your world: at least three of `{ sign: '◆', means: 'A gem is an open task.' }`."); return true;
  }
  for (const { sign, means } of def.legend) {
    if (!sign || [...sign].length > 2 || !/^.{8,}\.$/s.test(means ?? '')) must.add(`The legend line “${sign}” needs one sign and one whole sentence.`);
  }
  return true;
}

/** One thing: it has a name of its own, a place and a size. */
function lookAtThing(t, ids, say) {
  if (ids.has(t.id)) say(`things() names ${t.id} twice. Each name stands for one thing.`);
  ids.add(t.id); if (t.hidden) return;
  const there = t.at ? place(t.at) : t.along?.length && t.along.every(place);
  if (!there) say(`${t.id} has no place. Give it \`at: { x, y, z }\` with real numbers, or \`along\`.`);
  if (!(t.size > 0)) say(`${t.id} has no size. Give its radius as \`size\`, so that a finger finds it.`);
  if (String(t.id).startsWith('extra:') && !t.words) say(`${t.id} is a surprise of your own: give it \`words: { head, text }\`.`);
}
/** Everything of the state has its thing, and every thing can be found. */
export function lookAtThings(live, { state, flows }, { must, better }, when) {
  const things = live.things(), ids = new Set(), say = (words) => must.add(`${when}: ${words}`);
  if (!Array.isArray(things)) { must.add('things() must answer a list.'); return; }
  for (const t of things) lookAtThing(t, ids, say);
  const names = (list) => list.map((x) => x.id), want = {
    stations: names(state.stations).filter((id) => id !== LANDING || !state.landing), tasks: names(state.tasks), agents: names(state.agents),
    landing: state.landing ? ['landing'] : [], needs: state.project.needsYou ? ['needs'] : [], others: state.others.map((p) => `project:${p.key}`),
  };
  for (const list of Object.values(want)) {
    const missing = list.filter((id) => !ids.has(id)); if (missing.length) say(`${some(missing)} missing in things(). Whatever is there must be found.`);
  }
  const ways = names(flows).filter((id) => !ids.has(id) && id !== 'way:done>version');
  if (ways.length) {
    better.add(`Work went along ${ways.join(', ')}, and nothing shows it. Give kit.streams a path for each way and add its things() to yours.`);
  }
}

function goodPose(v) {
  const aims = v.holds ? v.holds.length > 0 && v.holds.every((p) => p.every(number)) : v.at?.length === 3 && v.at.every(number) && v.dist > 0;
  return aims && number(v.az ?? 0) && number(v.el ?? 0);
}
const viewOf = (act) => { const ty = Math.tan(act.fov * Math.PI / 360); return { tx: ty * (act.tall ? 0.46 : 1.6), ty }; };
/** Where the eye stands for an answer of view(), with every number a pose has; null when the answer is none. */
export const poseOf = (act, answer) => (answer && goodPose(answer) ? fit(answer, answer.holds ?? [], viewOf(act), answer.room) : null);
/** The stations that lie outside of the picture when the eye stands at `pose`. */
function outside(act, pose) {
  const view = viewOf(act), p = poseOf(act, pose), from = eye(p), { right, up, back } = axes(p);
  return act.live.things().filter((t) => t.id.startsWith('station:') && t.at && !t.hidden).filter(({ at }) => {
    const d = [at.x - from[0], at.y - from[1], at.z - from[2]], along = (a) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2], deep = -along(back) * 1.02;
    return deep <= 0 || Math.abs(along(right)) > deep * view.tx || Math.abs(along(up)) > deep * view.ty;
  }).map((t) => t.id);
}
export function lookAtEye(act, { state, finished }, { must, better }, when) {
  const { live } = act, home = live.view(null);
  if (!home || !goodPose(home)) { must.add('view(null) must answer the first sight: `{ az, el, holds: [[x, y, z, radius], …] }`.'); return; }
  for (const id of [...live.things().map((t) => t.id), 'done', ...finished.days.slice(-2).map((d) => d.id), 'task:nobody', 'day:1999-01-01']) {
    const pose = live.view(id); if (!pose || goodPose(pose)) continue;
    must.add(`${when}: view('${id}') answers a pose without a real place. Answer null, and the stage flies there by itself.`);
  }
  // the first sight holds the way from idea to version; with nothing done yet a world may come nearer to the first task
  const lost = state.done.count ? outside(act, home) : []; if (!lost.length) return;
  better.add(`${act.tall ? 'On a phone' : 'On a wide page'} the first sight leaves out ${lost.join(', ')}. Name their places in \`holds\` of view(null).`);
}

export function lookAtFinished(live, { state }, { must }, when) {
  const f = live.finishedAt(), n = state.done.listed, say = (words) => must.add(`${when}: ${words}`); if (!n) return;
  if (!f) { say(`finishedAt() still answers null after two seconds, so nobody can find the ${n} finished tasks.`); return; }
  if (f.count !== n) say(`finishedAt() counts ${f.count} finished tasks, and ${n} are done. Answer state.done.listed.`);
  if (f.places.length < f.count * 3) { say(`finishedAt().places holds ${f.places.length} numbers; ${f.count} tasks need three each.`); return; }
  const bad = f.places.slice(0, f.count * 3).findIndex((x) => !number(x));
  if (bad >= 0) say(`finished task ${1 + Math.floor(bad / 3)} has no real place in finishedAt().places.`);
}
