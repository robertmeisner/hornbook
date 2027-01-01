// The model of Fun mode (DH-2888): what the state of now (src/ui-fun-data.mjs) says in one sentence, what of it a person
// must see first, at which station each open task stands, and which moments lie between two states. Pure and without a
// page: the server, the page and the tests use the same answers. A later theme of the model is a file beside this one.

import { BUILD_AND_REVIEW, stageName } from './stage-names.mjs';

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
const sum = (projects, of) => projects.reduce((n, p) => n + of(p), 0);
// Every length of time on the page in one form.
export function minutes(n) {
  if (n === null || n === undefined) return null;
  if (n < 1) return 'under 1 min';
  if (n < 60) return `${n} min`;
  return n < 1440 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${Math.floor(n / 1440)} d ${Math.floor((n % 1440) / 60)} h`;
}
const about = (event) => `${event.name ?? 'Work'}${event.task ? ` of ${event.task}` : ''}`;

// For each project the one that tells its backlog: itself, or for a second checkout (`sameAs`) the first, where that is shown too.
export const homes = (projects) => projects.map((p) => (p.sameAs && projects.find((q) => !q.sameAs && q.name === p.sameAs)) || p);
// All projects with each backlog told once: a second checkout of the same one keeps its runs and its landing, and what
// waits and what stands in the backlog is told by the first. What the first does not know is no zero in the second either.
// `landed` is what stands at Landing: a task there is told by the first, in whichever checkout its landing runs.
export function once(state) {
  const { projects } = state, home = homes(projects);
  if (home.every((h, i) => h === projects[i])) return state;
  return { ...state, projects: projects.map((p, i) => {
    const h = home[i], others = projects.filter((q, j) => q !== h && home[j] === h);
    if (p === h) return others.length ? { ...p, landed: [p, ...others].flatMap((q) => q.landing?.tasks ?? []) } : p;
    // A run, a landing or an event on record in two checkouts is one.
    const before = [h, ...others.slice(0, others.indexOf(p))], told = new Set(before.flatMap((q) => q.lately.map((e) => JSON.stringify(e))));
    return { ...p, waiting: h.waiting === null ? null : 0, waits: [], tasks: h.tasks && [], landed: [], runs: p.runs && p.runs.filter((r) => !before.some((q) => q.runs?.some((x) => x.id === r.id))),
      landing: before.some((q) => q.landing && q.landing.id === p.landing?.id) ? null : p.landing, lately: p.lately.filter((e) => !['step', 'accepted'].includes(e.kind) && !told.has(JSON.stringify(e))) };
  }) };
}

// What stands in `unknown` for a project whose backlog cannot be read; its Tasks page names the reason.
export const UNREADABLE = 'its backlog cannot be read';
// Whether another computer builds there is not known then (DH-3104).
export const unread = (project) => project.unknown.includes(UNREADABLE);
// `the backlog of a` or `the backlogs of a and b`, those that cannot be read; '' without one.
export const unreadOf = ({ projects }) => { const names = projects.filter(unread).map((p) => p.name); return names.length ? `the ${names.length === 1 ? 'backlog' : 'backlogs'} of ${list(names)}` : ''; };

// A project in remote mode (DH-3077) is worked on from another computer, so its state holds `remote`: { fetched }, when its
// backlog was last read, and nothing of this computer; what is built there is what the backlog says (`elsewhere`). These words are used wherever hb ui says so.
export const SWITCHED_OFF = 'Switched off in remote mode.';
export const REMOTE = 'Landings and the steps of a run are switched off in remote mode: hb ui cannot watch another computer.';
// A project opened by its address (DH-3071) is always in this mode. Its pages show what the backlog recorded, so its
// `remote` holds `recorded` too, `fetched` is null before the first reading, and `failed` says why the last one brought nothing.
export const RECORDED = 'The runs shown are those the backlog recorded, on whichever computer. Landings and the steps of a run are known only on the computer that runs them.';
export const ONLY_THERE = 'Known only on the computer that runs it.';
export const isAway = (mode) => Boolean(mode && !mode.unclear);
export const remoteWords = (modes) => [modes.some((m) => m.recorded) && RECORDED, modes.some((m) => !m.recorded) && REMOTE].filter(Boolean).join(' ');
export const remoteLine = (mode, at) => [
  mode.fetched ? `The backlog was read ${minutes(Math.max(0, Math.floor((new Date(at) - new Date(mode.fetched)) / 60000)))} ago.` : 'The backlog has not been read yet.',
  mode.failed && `The last reading failed: ${mode.failed}`, remoteWords([mode])].filter(Boolean).join(' ');
export const allRemote = ({ projects }) => projects.length > 0 && projects.every((p) => p.remote);
// What stands in `unknown` for a project of which this computer cannot tell whether another one works on it.
export const ONLY_HERE = 'only the runs of this computer are known';

// The tasks being built on another computer (DH-3081, src/ui-elsewhere.mjs) in the form of runs. The backlog tells the task,
// who holds it and since when, and nothing else of them is known. DH-3104: one of which nothing was heard for hours is no
// agent at work; `quiet` gives those.
export const quiet = (project) => (project.elsewhere ?? []).filter((b) => b.quiet !== undefined);
export const elsewhere = (project) => (project.elsewhere ?? []).filter((b) => b.quiet === undefined).map((b) => ({ ...b, elsewhere: true, kind: 'Build', workflow: 'hornbook-task', steps: [], step: null, stepMinutes: null, quietMinutes: null, stopped: null }));
export const ELSEWHERE = 'being built on another computer';
export const working = (project) => [...(project.runs ?? []).filter((r) => !r.stopped), ...elsewhere(project)];
export const stopped = (project) => (project.runs ?? []).filter((r) => r.stopped);

// The runs that ended without passing and that nobody has taken up again: neither a run at work, here or begun
// since on another computer, nor a later pass of the same task answers them.
const failedRuns = ({ lately, runs, elsewhere: away }) => lately.filter((e) => e.kind === 'run' && !['passed', 'cancelled'].includes(e.verdict)
  && !(e.task && ((runs ?? []).some((r) => r.task === e.task) || away?.some((b) => b.task === e.task && b.at > e.at) || lately.some((l) => l.kind === 'run' && l.task === e.task && l.at > e.at))));

// The open landing. One that holds no task yet, or no more, is told nowhere (DH-2935).
export const landingNow = ({ landing }) => (landing?.tasks.length ? landing : null);

// DH-3105: of several projects it only counts, or it grows with each of them. Which are not known stands under Not known,
// and which are in remote mode in their rows.
export function sentence({ projects }) {
  const agents = sum(projects, (p) => working(p).length), landings = projects.filter(landingNow).length;
  const files = sum(projects, (p) => landingNow(p)?.failures.length ?? 0), checks = projects.filter((p) => landingNow(p)?.failed && !p.landing.failures.length).length;
  const ended = sum(projects, (p) => failedRuns(p).length), still = sum(projects, (p) => stopped(p).length), waiting = sum(projects, (p) => p.waiting ?? 0);
  const work = [agents && `${count(agents, 'agent')} ${agents === 1 ? 'is' : 'are'} at work`, landings && `${count(landings, 'landing')} ${landings === 1 ? 'is' : 'are'} under way`].filter(Boolean);
  const ready = work.length ? 0 : sum(projects, (p) => stations(p).find((s) => s.name === 'Ready').tasks?.length ?? 0);
  const more = [ready && `${count(ready, 'task')} ${ready === 1 ? 'is' : 'are'} ready to be built`,
    files && `${count(files, 'test file')} ${files === 1 ? 'has' : 'have'} failed`, checks && `${count(checks, 'landing check')} ${checks === 1 ? 'has' : 'have'} failed`,
    ended && `${count(ended, 'run')} ${ended === 1 ? 'has' : 'have'} failed`, still && `${count(still, 'agent')} ${still === 1 ? 'has' : 'have'} stopped`,
    waiting && `${count(waiting, 'thing')} ${waiting === 1 ? 'waits' : 'wait'} for a person`].filter(Boolean);
  const name = projects[0]?.name, dark = projects.filter((p) => p.runs === null), blind = projects.filter(unread), missing = new Set([...dark, ...blind]).size;
  const all = allRemote({ projects }), partly = missing || projects.some((p) => p.unknown.includes(ONLY_HERE));
  const lead = work.length ? list(work) : all ? `Remote mode: ${projects.length > 1 ? 'all projects are' : `${name} is`} worked on from another computer`
    : `No workflow is running${partly ? ' that hb ui knows of' : projects.some((p) => p.remote) ? ' on this computer' : ''}`;
  const rest = projects.length > 1 ? (missing ? `; ${count(missing, 'project')} ${missing === 1 ? 'is' : 'are'} not fully known` : '')
    : `${dark.length ? `; the runs of ${name} are not known` : ''}${blind.length ? `; builds of ${name} on another computer are not known` : ''}`;
  return `${lead}${more.length ? `${more.length === 1 ? ', and ' : ', '}${list(more)}` : ''}${rest}.`;
}

// What must be seen before everything else, over all projects: failures, then stopped agents, then what waits for a
// person, then what is not known. Each { kind, project (its key), key, text } and the run, landing or task it is about.
export function first({ projects }) {
  const each = (of) => projects.flatMap((p) => of(p).map((item) => ({ project: p.key, ...item })));
  return [
    ...each((p) => (landingNow(p) ? p.landing.failures.map((file) => ({ kind: 'failed', key: `failed:${p.key}:${file}`, landing: p.landing.id, text: `${file} failed in the landing of ${list(p.landing.tasks)}` })) : [])),
    ...each((p) => (landingNow(p)?.failed && !p.landing.failures.length ? [{ kind: 'failed', key: `failed:${p.landing.id}`, landing: p.landing.id, text: `The check of the landing of ${list(p.landing.tasks)} failed` }] : [])),
    ...each((p) => failedRuns(p).map((e) => ({ kind: 'failed', key: `failed:${e.id}`, run: e.id, text: `${about(e)} ${e.says}` }))),
    ...each((p) => stopped(p).map((r) => ({ kind: 'stopped', key: `run:${r.id}`, run: r.id, text: `${r.kind}${r.task ? ` of ${r.task}` : ''} has stopped. ${r.stopped}` }))),
    ...each((p) => p.waits.map((w) => ({ kind: 'waits', key: `waits:${p.key}:${w.task}:${w.what}`, task: w.task, action: w.action, check: Boolean(w.says), text: `${w.task} ${w.says ?? `waits for a person: ${w.what}`}`, media: w.media }))),
    ...each((p) => p.unknown.map((text, i) => ({ kind: 'unknown', key: `unknown:${p.key}:${i}`, project: p.key, text: `${p.name}: ${text}`, ...(text === UNREADABLE && { page: 'tasks' }) }))),
  ];
}

// The stations of a task's life in order: the stages that stand there, what a task does there and what comes next.
export const STATIONS = [
  { name: stageName('IDEA'), stages: ['IDEA'], what: 'somebody has written it down', next: 'it is refined into a task that can be built' },
  { name: stageName('REFINING'), stages: ['REFINING'], what: 'its goal, limits and checks are being worked out', next: 'a person or the product owner approves it' },
  { name: stageName('READY'), stages: ['READY'], what: 'it is approved and nobody builds it yet', next: 'an agent takes it and builds it' },
  { name: BUILD_AND_REVIEW, stages: ['IMPLEMENTING', 'REVIEW'], what: 'it is being built and reviewed', next: 'it waits to land with others' },
  { name: stageName('VERIFY'), stages: ['VERIFY'], what: 'it is built and reviewed', next: 'a landing brings it into the project' },
  { name: 'Landing', stages: [], what: 'it is being brought into the project and checked with everything else', next: 'its result is looked at and accepted' },
  { name: stageName('ACCEPTANCE'), stages: ['ACCEPTANCE'], what: 'it is in the project', next: 'a person looks at the result and accepts it' },
];

// Each station with its open tasks; `tasks` is null where the backlog is not known, and at Landing in remote mode.
export function stations({ tasks, landing, remote, landed: inLandings = landing?.tasks }) {
  const landed = new Set(inLandings), known = new Map((tasks ?? []).map((t) => [t.id, t]));
  return STATIONS.map(({ name, stages }) => ({
    name,
    tasks: tasks && (name === 'Landing' ? (remote && !landed.size ? null : [...landed].map((id) => known.get(id) ?? { id, title: null, stage: null, priority: null, holder: null }))
      : tasks.filter((t) => stages.includes(t.stage) && !landed.has(t.id))),
  }));
}
export const stationOf = (project, task) => stations(project).find((s) => s.tasks?.some((t) => t.id === task))?.name ?? null;

// A landing that held no task brought nothing and gave nothing up, so nothing tells of it (DH-2908).
export const worthTelling = (event) => event.tasks?.length !== 0;

// Of the events, the newest first, the records of one task as one, the newest. With `apart`, in milliseconds, an event of a
// task that is less than that away from the last one kept of it goes too, so the end of a run and a record beside it are
// one line. It counts from event to event and never from now, or a line would come and go as the clock runs (DH-2935).
export function newest(events, apart = 0) {
  const steps = new Set(), kept = new Map();
  return events.filter((e) => {
    if (!e.task) return true;
    const time = Date.parse(e.at), step = ['step', 'accepted'].includes(e.kind);
    if ((step && steps.has(e.task)) || Math.abs(kept.get(e.task) - time) < apart) return false;
    if (step) steps.add(e.task);
    kept.set(e.task, time);
    return true;
  });
}

const LANDED = { failed: ['landing-failed', 'failed its check'], 'given up': ['landing-given-up', 'was given up'], 'landed in part': ['landing-passed', 'landed in part'], landed: ['landing-passed', 'landed'] };
// What a thing that lately ended or moved is called: { kind, key (where it happens), text }.
export function told(event, project) {
  if (event.kind === 'run') return { kind: event.verdict === 'passed' ? 'run-passed' : 'run-stopped', key: `run:${event.id}`, task: event.task, text: `${about(event)} ${event.says}` };
  if (event.kind === 'landing') {
    const [kind, says] = LANDED[event.outcome];
    return { kind, key: `landing:${project.key}`, text: `${kind === 'landing-passed' ? '' : 'The landing of '}${list(event.tasks)} ${says}` };
  }
  if (event.kind === 'version') return { kind: 'version', key: `version:${project.key}`, text: `${project.name} now runs ${event.release}` };
  if (event.kind === 'accepted') return { kind: 'accepted', key: `task:${project.key}:${event.task}`, task: event.task, text: `${event.task} is accepted` };
  return { kind: 'task-step', key: `task:${project.key}:${event.task}`, task: event.task, text: `${event.task}: ${event.says}` };
}

// The moments between two states of the same projects, each { kind, project, key, text }. An ending is told from what is
// on record lately, never from something being gone, and a list that was not known before starts nothing.
export function moments(before, after) {
  return after.projects.flatMap((now) => {
    const old = before.projects.find((p) => p.key === now.key);
    if (!old) return [];
    const out = [], runs = new Map((old.runs ?? []).map((r) => [r.id, r]));
    for (const run of old.runs && now.runs ? now.runs : []) {
      const was = runs.get(run.id), key = `run:${run.id}`, name = `${run.kind}${run.task ? ` of ${run.task}` : ''}`;
      if (!was) out.push({ kind: 'run-started', key, text: `${name} started` });
      if (run.stopped && !was?.stopped) out.push({ kind: 'run-stopped', key, text: `${name} has stopped. ${run.stopped}` });
      else if (was && run.step && run.step !== was.step) out.push({ kind: 'run-step', key, text: `${name} goes on to ${run.step.replaceAll('-', ' ')}` });
    }
    const joined = (now.landing?.tasks ?? []).filter((id) => old.landing?.id !== now.landing.id || !old.landing.tasks.includes(id));
    if (joined.length && !old.unknown.length) out.push({ kind: 'landing-tasks', key: `landing:${now.key}`, text: `${list(joined)} ${joined.length === 1 ? 'goes' : 'go'} into a landing` });
    const seen = new Set(old.lately.map((e) => JSON.stringify(e))), fresh = now.lately.filter((e) => worthTelling(e) && !seen.has(JSON.stringify(e)));
    return [...out, ...newest(fresh).map((e) => told(e, now))].map((m) => ({ project: now.key, ...m }));
  });
}
