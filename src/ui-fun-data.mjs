// What is going on now, as Fun mode shows it (DH-2888): GET /hb-ui/fun/now.json. Everything that takes longer to read
// comes from the readings the other pages keep (the run list, the backlog's task list, the report, the computer's load);
// the files a change stands in first are looked at by src/ui-fun-watch.mjs. A look starts no second reading of a source.
// What cannot be read is null and named in `unknown`; no log text, path, error text or cost is answered.
import { heavyCheckSettings, takenSlots } from '../components/backlog/lib/heavy-checks.mjs';
import { STATUSES } from '../components/backlog/lib/format.mjs';
import { listArgs } from './ui-backlog.mjs';
import { landingReader } from './ui-fun-landing.mjs';
import { runsReader } from './ui-fun-runs.mjs';
import { KEPT_MS, LATELY_MS, releaseReader, stepsReader } from './ui-fun-watch.mjs';

// How long the first look waits for a project that is still being read, and a later one while the last answer stands.
export const FIRST_MS = 2000, PATIENCE_MS = 50;
const WAITS = { Acceptance: 'accept its result', Decision: 'answer its question', 'PO approval': 'approve it as ready to build' };
// What a receipt on the backlog says happened to its task, by the kind in its file name.
const STEPS = {
  draft: 'a draft was written', grill: 'its text was examined', 'goal-fit': 'its goal was checked', 'po-decision': 'the product owner decided', 'owner-decision': 'a decision was made',
  claim: 'an agent took it', review: 'it was reviewed', recheck: 'it was checked again', adjudication: 'a disputed finding was settled', verify: 'it landed and was checked',
  close: 'it was closed', 'scope-change': 'its scope changed', answer: 'a question was answered', checkpoint: 'its work was saved', reopen: 'it was opened again',
};

export const within = (promise, ms) => { let timer; return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer)); };

// `state` is the page server's (src/ui.mjs). The reader answers the state of now for the projects given.
export function nowReader(state) {
  const now = () => state.now().getTime(), kept = new Map();
  let places = null;
  const readers = (project) => {
    if (!kept.has(project)) {
      const { dir } = project;
      kept.set(project, { runs: runsReader(project, { ownRuns: state.ownRuns, now }), landing: landingReader(project, { now }), steps: stepsReader(dir, now), release: releaseReader(dir, now), tasks: null });
    }
    return kept.get(project);
  };
  const placesNow = () => {
    if (!places || Math.abs(now() - places.at) >= KEPT_MS) {
      const { limit } = heavyCheckSettings(process.env, state.projects[0].dir), taken = takenSlots();
      places = { at: now(), value: limit > 0 && taken !== null ? { taken, limit } : null };
    }
    return places.value;
  };

  async function read(project) {
    const own = readers(project), unknown = [], at = now(), recent = (time) => at - Date.parse(time) <= LATELY_MS;
    const tryTo = async (fn, or, sentence) => { try { return await fn(); } catch { unknown.push(sentence); return or; } };
    if (state.starting.has(project)) await within(state.starting.get(project), FIRST_MS);
    const pending = state.starting.has(project);
    const { release, lately: versions } = own.release();
    const { runs, lately: ended } = await tryTo(() => own.runs(release ?? project.release), { runs: null, lately: [] }, 'some of its runs cannot be read');
    if (!runs) unknown.push('its runs are not known, as the run list cannot be read');
    const { landing, lately: landed, unknown: dark } = await tryTo(own.landing, { landing: null, lately: [] }, 'its landing is not known');
    if (dark) unknown.push(dark);
    const steps = await tryTo(own.steps, [], 'the steps of its tasks are not known');
    if (!project.error) {
      const list = await within(state.read(project, listArgs(project)).then((r) => r.tasks, () => null), own.tasks ? PATIENCE_MS : FIRST_MS);
      if (list) own.tasks = list;
    }
    const tasks = project.error ? null : own.tasks;
    if (!tasks) unknown.push(pending ? 'its backlog is still being read' : 'its backlog cannot be read');
    else if (pending) unknown.push('what waits for a person there is still being read');
    const titles = new Map((tasks ?? []).map((t) => [t.id, t.title]));
    const waits = (project.needsYou ?? []).map((i) => ({ task: i.id, what: WAITS[i.outcome] ?? i.outcome ?? 'look at it' }));
    return {
      key: project.key, name: project.name, release: release ?? project.release ?? null,
      waiting: project.error || pending ? null : waits.length, waits,
      stages: tasks && Object.fromEntries(STATUSES.filter((s) => s !== 'DONE').map((s) => [s, tasks.filter((t) => t.stage === s).length])),
      tasks: tasks && tasks.filter((t) => t.stage !== 'DONE').map((t) => ({ id: t.id, title: t.title ?? null, stage: t.stage, priority: t.priority ?? null, holder: t.claimant ?? null })),
      runs: runs?.map((r) => ({ ...r, title: titles.get(r.task) ?? null })) ?? null, landing,
      lately: [
        ...ended, ...landed, ...versions.map((v) => ({ kind: 'version', ...v })),
        ...steps.map((s) => ({ kind: 'step', ...s, says: STEPS[s.step] ?? `a step was recorded (${s.step.replaceAll('-', ' ')})` })),
        ...(project.done ?? []).filter((d) => d.outcome === 'accepted' && recent(d.at)).map((d) => ({ kind: 'accepted', task: d.id, at: d.at })),
      ].sort((a, b) => (a.at < b.at ? 1 : -1)),
      unknown,
    };
  }

  return async (projects) => {
    state.look(projects);
    const load = state.hostLoad?.latest();
    return { at: state.now().toISOString(), computer: { cpu: Number.isFinite(load?.cpu) ? load.cpu : null, places: placesNow() }, projects: await Promise.all(projects.map(read)) };
  };
}
