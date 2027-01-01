// What is going on now, as Fun mode shows it (DH-2888): GET /hb-ui/fun/now.json. Everything that takes longer to read
// comes from the readings the other pages keep (the run list, the backlog's task list, the report, the computer's load);
// the files a change stands in first are looked at by src/ui-fun-watch.mjs. A look starts no second reading of a source.
// What cannot be read is null and named in `unknown`; no log text, path, error text or cost is answered.
import { heavyCheckSettings, takenSlots } from '../components/backlog/lib/heavy-checks.mjs';
import { STATUSES } from '../components/backlog/lib/format.mjs';
import { ONLY_HERE, UNREADABLE, isAway } from './ui-assets/fun/now.mjs';
import { listArgs, needsText } from './ui-backlog.mjs';
import { repeatsBacklog } from './ui-components.mjs';
import { landingReader } from './ui-fun-landing.mjs';
import { othersOf, projectFacts, reportsReader, unlisted } from './ui-fun-projects.mjs';
import { runsReader } from './ui-fun-runs.mjs';
import { KEPT_MS, LATELY_MS, releaseReader, stepsReader } from './ui-fun-watch.mjs';
import { cut, waitingItems } from './ui-next.mjs';
import { actionOf, verbOf } from './ui-work-facts.mjs';
import { allArgs } from './ui-tasks.mjs';

// How long the first look waits in all for a project that is still being read, unless the page server sets its own limit
// (`startWaitMs`), and how long a later one waits while the last answer stands.
export const FIRST_MS = 2000, PATIENCE_MS = 50;
// What a receipt on the backlog says happened to its task, by the kind in its file name.
const STEPS = {
  draft: 'a draft was written', grill: 'its text was examined', 'goal-fit': 'its goal was checked', 'po-decision': 'the product owner decided', 'owner-decision': 'a decision was made',
  claim: 'an agent took it', review: 'it was reviewed', recheck: 'it was checked again', adjudication: 'a disputed finding was settled', verify: 'it landed and was checked',
  close: 'it was closed', 'scope-change': 'its scope changed', answer: 'a question was answered', checkpoint: 'its work was saved', reopen: 'it was opened again',
};

export const within = (promise, ms) => { let timer; return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer)); };

// `state` is the page server's (src/ui.mjs). The reader answers the state of now for the projects given.
export function nowReader(state) {
  const now = () => state.now().getTime(), kept = new Map(), reports = reportsReader(state, now);
  let places = null;
  const readers = (project) => {
    if (!kept.has(project)) {
      const { dir } = project;
      kept.set(project, { runs: runsReader(project, { ownRuns: state.ownRuns, now }), landing: landingReader(project, { now }), steps: stepsReader(dir, now), release: releaseReader(dir, now), facts: projectFacts(state, project, now), list: null, tasks: null, whole: false, failed: false });
    }
    return kept.get(project);
  };
  const placesNow = () => {
    if (!places || Math.abs(now() - places.at) >= KEPT_MS) {
      const { limit } = heavyCheckSettings(process.env, state.local[0].dir), taken = takenSlots();
      places = { at: now(), value: limit > 0 && taken !== null ? { taken, limit } : null };
    }
    return places.value;
  };

  // `alone` says that the page is about this project: only then it asks for the pump and tells the pace.
  async function read(project, sources, alone, shown) {
    const own = readers(project), unknown = [], at = now(), recent = (time) => at - Date.parse(time) <= LATELY_MS;
    const tryTo = async (fn, or, sentence) => { try { return await fn(); } catch { unknown.push(sentence); return or; } };
    // DH-3004: the start report and the first task list share one limit, as this is the first page a person sees.
    const until = performance.now() + (state.startWaitMs ?? FIRST_MS), left = () => Math.max(0, until - performance.now());
    if (state.starting.has(project)) await within(state.starting.get(project), left());
    const pending = state.starting.has(project), mode = await state.remoteMode(project), away = isAway(mode), off = away && !mode.recorded;
    if (mode?.unclear) unknown.push(ONLY_HERE);
    // In remote mode nothing of this computer is read, as it would stand there as the state of the project (DH-3077). The
    // runs of a project opened by its address are those its backlog recorded, so they are told (DH-3071).
    const { release, lately: versions } = away ? { release: null, lately: [] } : own.release();
    const { runs, lately: ended } = off ? { runs: [], lately: [] } : await tryTo(() => own.runs(release ?? project.release, left()), { runs: null, lately: [] }, 'some of its runs cannot be read');
    if (!runs) unknown.push('its runs are not known, as the run list cannot be read');
    const { landing, lately: landed, unknown: dark } = away ? { landing: null, lately: [] } : await tryTo(own.landing, { landing: null, lately: [] }, 'its landing is not known');
    if (dark) unknown.push(dark);
    // DH-3104: what follows from a backlog that cannot be read is not named beside it.
    const steps = project.error ? [] : await tryTo(own.steps, [], 'the steps of its tasks are not known');
    const { facts } = own, attempts = off ? null : await tryTo(() => facts.attempts(runs ?? []), null, 'its failed runs cannot be read');
    // A failed attempt is settled once its task is done or closed, which only the list of all tasks says.
    const whole = Boolean(attempts?.some((a) => a.task));
    if (!project.error) {
      // DH-3122: a late list is no failed one. A reading that fails after this look is remembered for the next.
      const reading = state.read(project, whole ? allArgs(project) : listArgs(project)).then((r) => { own.failed = false; return r.tasks; }, () => { own.failed = true; return null; });
      const list = await within(reading, own.tasks ? Math.min(PATIENCE_MS, left()) : left());
      if (list && list !== own.list) Object.assign(own, { list, whole, tasks: list.filter((t) => t.stage !== 'DONE' && t.stage !== 'CLOSED') });
    }
    const tasks = project.error ? null : own.tasks;
    if (!tasks) unknown.push(!project.error && (pending || !own.failed) ? 'its backlog is still being read' : UNREADABLE);
    else if (pending) unknown.push('what waits for a person there is still being read');
    const ready = pending ? null : tasks; // the history of a project that is still being read is not asked for
    // DH-3122: a claim tells the title of its task before the list is there; one of an older task script tells none.
    const titles = new Map([...(project.claims ?? []), ...(tasks ? own.list : [])].map((t) => [t.id, t.title]));
    // DH-2984: a delivered task that waits for a check says so, and nobody holds it: the agent that built it is done.
    const checks = new Map(waitingItems(project).filter((i) => i.check || i.until).map((i) => [i.id, cut(needsText(i))]));
    // DH-3081: the backlog tells them, so they are known also in remote mode and where the run list is not.
    const elsewhere = await tryTo(() => state.elsewhere(project, shown), [], 'what is built on another computer is not known');
    const waits = (project.needsYou ?? []).map((i) => ({ task: i.id, what: actionOf(i) ?? 'look at it', action: verbOf(i), media: facts.media(i.id), ...(i.check && { says: checks.get(i.id) }) }));
    return {
      key: project.key, name: project.name, release: away ? null : release ?? project.release ?? null, remote: away ? mode : null,
      // The first checkout of the same backlog, which tells what stands in it.
      sameAs: (repeatsBacklog(project, state.projects) && state.projects.find((p) => !p.error && p.backlog === project.backlog)?.name) || null,
      waiting: project.error || pending ? null : waits.length, waits,
      stages: tasks && Object.fromEntries(STATUSES.filter((s) => s !== 'DONE').map((s) => [s, tasks.filter((t) => t.stage === s).length])),
      tasks: tasks && tasks.map((t) => ({ id: t.id, title: t.title ?? null, stage: t.stage, priority: t.priority ?? null, holder: checks.has(t.id) ? null : t.claimant ?? null, ...(checks.has(t.id) && { wait: checks.get(t.id) }) })),
      runs: runs?.map(({ begun, ...r }) => ({ ...r, title: titles.get(r.task) ?? null, over: facts.over({ ...r, begun }) })) ?? null,
      elsewhere: elsewhere.map((b) => ({ ...b, title: titles.get(b.task) ?? null })), landing,
      facts: {
        done: project.error || pending ? null : (project.done ?? []).length, pile: facts.pile(ready), others: othersOf(project, sources),
        open: attempts && (!whole || own.whole || !tasks) ? facts.open(attempts, own.list ?? [], state.takenElsewhere(project)) : null, ...(alone && { flow: facts.flow(ready), pump: away ? null : facts.pump() }),
      },
      lately: [
        ...ended, ...landed, ...versions.map((v) => ({ kind: 'version', ...v })),
        ...steps.filter((s) => STEPS[s.step]).map((s) => ({ kind: 'step', ...s, says: STEPS[s.step] })),
        ...(project.done ?? []).filter((d) => d.outcome === 'accepted' && recent(d.at)).map((d) => ({ kind: 'accepted', task: d.id, at: d.at })),
      ].sort((a, b) => (a.at < b.at ? 1 : -1)),
      unknown,
    };
  }

  // `about` names the project the page is about when it asks for all of them, as a page with a 3D world does.
  return async (projects, query) => {
    state.look(projects);
    const load = state.hostLoad?.latest(), sources = reports(), about = query?.get('about'), alone = (p) => (about ? p.key === about : projects.length === 1);
    const told = await Promise.all(projects.map((p) => read(p, sources, alone(p), projects))), here = told.some((p) => !p.remote && (!about || p.key === about));
    return { at: state.now().toISOString(), computer: { cpu: here && Number.isFinite(load?.cpu) ? load.cpu : null, places: here ? placesNow() : null },
      // The other systems whose reports are connected, or null; the projects reported there that have no row of their own.
      systems: sources === undefined ? null : { usable: sources !== null, unlisted: projects === state.projects && !about ? unlisted(projects, sources) : [] },
      projects: told };
  };
}
