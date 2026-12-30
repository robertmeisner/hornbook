// What happened in the last three days, as the flow and the time machine of Fun mode need it (DH-2889): GET
// /hb-ui/fun/history.json, and with ?since=<time> only what came after. The events come from the records themselves: the
// run journal, the closed landings, the activated versions and the names of the receipts, of which none is opened; the
// titles and stages of the tasks from the list the panel keeps. What cannot be read is named in `unknown`, without a
// path or an error text.
import path from 'node:path';
import { closedLanes } from './lane.mjs';
import { landedTasks } from './metrics-landings.mjs';
import { currentWorkflow, statePath } from './names.mjs';
import { runJournalRows } from './runs.mjs';
import { UNREADABLE, isAway } from './ui-assets/fun/now.mjs';
import { FIRST_MS, PATIENCE_MS, within } from './ui-fun-data.mjs';
import { OUTCOME, tasksOf } from './ui-fun-landing.mjs';
import { SAYS } from './ui-fun-runs.mjs';
import { addedLines, byStamp, releaseReader, stampOf, startsRun, stepsReader } from './ui-fun-watch.mjs';
import { allArgs } from './ui-tasks.mjs';
import { NOUN } from './ui-workflows.mjs';
import { readJson } from './util.mjs';

const KEPT = 3 * 24 * 3600000;

// The runs that started, stopped and ended, from the lines of the run journal. A damaged line is left out.
function runEvents(dir) {
  const runs = new Map();
  let events = [];
  const look = addedLines(statePath(dir, 'runs.jsonl'), {
    begin: () => { runs.clear(); events = []; },
    line: (text) => {
      for (const { row, invalid } of runJournalRows(text)) {
        if (invalid || typeof row?.run !== 'string') continue;
        const run = runs.get(row.run) ?? { id: row.run, task: null, workflow: null };
        runs.set(row.run, run);
        run.task ??= row.task ?? row.deliveryLaunch?.task ?? null;
        run.workflow ??= row.workflow ? currentWorkflow(row.workflow) : null;
        const tell = (kind, at = row.at, more = {}) => events.push({ kind: `run-${kind}`, ...run, name: NOUN[run.workflow] ?? run.workflow ?? 'A run', ...more, at });
        const wait = row.decisionWait;
        if (wait) { tell('stopped', wait.startedAt); if (wait.answeredAt) tell('started', wait.answeredAt); }
        if (startsRun(row)) tell('started');
        if (row.quotaStop || row.verdict === 'paused') tell('stopped');
        else if (row.verdict || row.cancelLaunch || row.retired) {
          const verdict = row.verdict && !row.cancelledBy ? row.verdict : 'cancelled';
          tell('ended', row.at, { verdict, says: SAYS[verdict] ?? `ended ${verdict}` });
        }
      }
    },
  });
  return (from) => { look(); return (events = events.filter((e) => Date.parse(e.at) > from)); };
}

// The landings that ended, each with the time it began and the tasks it brought in, and the open one.
function landingEvents(dir) {
  const current = statePath(dir, 'integration/lane/current.json'), files = byStamp();
  let closed = { key: null, list: [] };
  return () => {
    const key = `${stampOf(path.dirname(current))} ${stampOf(current)}`;
    if (closed.key !== key) {
      closed = { key, list: closedLanes(dir).filter((l) => typeof l?.id === 'string' && OUTCOME[l.outcome] && tasksOf(l).length)
        .map((l) => ({ kind: 'landing-ended', id: l.id, tasks: tasksOf(l), outcome: OUTCOME[l.outcome], brought: l.outcome === 'dropped' ? [] : landedTasks(l), begun: l.at ?? null, at: l.closed })) };
    }
    const lane = files(current, (file) => readJson(file));
    return { events: closed.list, landing: lane?.id ? { id: lane.id, tasks: tasksOf(lane), begun: lane.at ?? null } : null };
  };
}

// `state` is the page server's (src/ui.mjs). The reader answers the projects given; a `since` that is no time asks for
// everything.
export function historyReader(state) {
  const now = () => state.now().getTime(), kept = new Map();

  async function read(project, since) {
    if (!kept.has(project)) kept.set(project, { runs: runEvents(project.dir), landings: landingEvents(project.dir), steps: stepsReader(project.dir, now, KEPT), release: releaseReader(project.dir, now, KEPT), tasks: null });
    const own = kept.get(project), unknown = [], begin = now() - KEPT, from = Math.max(begin, since || 0);
    const tryTo = (fn, or, sentence) => { try { return fn(); } catch { unknown.push(sentence); return or; } };
    if (state.starting.has(project)) await within(state.starting.get(project), FIRST_MS);
    // Nothing of this computer is told of a project that is worked on from another one (DH-3077).
    const mode = await state.remoteMode(project), away = isAway(mode);
    const runs = away && !mode.recorded ? [] : tryTo(() => own.runs(begin), [], 'its earlier runs are not known, as the record of its runs cannot be read');
    const { events: landings, landing } = away ? { events: [], landing: null } : tryTo(own.landings, { events: [], landing: null }, 'its earlier landings are not known, as their records cannot be read');
    // DH-3104: a backlog that cannot be read is named once, as on the page, and not what follows from it.
    if (project.error) unknown.push(UNREADABLE);
    const steps = project.error ? [] : tryTo(own.steps, [], 'the earlier steps of its tasks are not known');
    const list = project.error ? null : await within(state.read(project, allArgs(project)).then((r) => r.tasks, () => null), own.tasks ? PATIENCE_MS : FIRST_MS);
    if (list) own.tasks = list;
    if (!own.tasks && !project.error) unknown.push('what its tasks are called and where they stand is not known yet');
    const events = [...runs, ...landings, ...(away ? [] : own.release().lately).map((v) => ({ kind: 'version', ...v })), ...steps.map((s) => ({ kind: 'step', ...s }))]
      .filter((e) => Date.parse(e.at) > from).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const named = new Set([...events.flatMap((e) => e.tasks ?? e.task ?? []), ...(landing?.tasks ?? [])]);
    return {
      key: project.key, name: project.name, events, landing, unknown,
      tasks: Object.fromEntries((own.tasks ?? []).filter((t) => named.has(t.id) || Date.parse(t.stageSince) > from).map((t) => [t.id, { title: t.title ?? null, stage: t.stage, since: t.stageSince ?? null }])),
    };
  }

  return async (projects, params) => {
    const since = Date.parse(params?.get('since') ?? '');
    return { at: state.now().toISOString(), projects: await Promise.all(projects.map((p) => read(p, since))) };
  };
}
