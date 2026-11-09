import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { ACTIVE, archonJson, runWorkflow, taskScript } from './archon.mjs';
import { journals, REFUSALS } from './integrate.mjs';

export async function deliver(project, id, actor, { task = taskScript, runs = archonJson, launch = runWorkflow, readJournals = journals } = {}) {
  if (!id || !/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('deliver needs a task id and --as <host>:<name>');
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory; nothing launched');
  const lock = path.join(common, 'hb', 'delivery.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try {
    fs.writeFileSync(lock, `pid ${process.pid}\n`, { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') return { outcome: 'blocked', task: id, reason: `delivery already running or its lock needs inspection: ${lock}` };
    throw e;
  }
  try {
    const read = () => {
      const show = task(project, ['show', id, '--json']);
      const status = task(project, ['status', id, '--json']);
      if (show.ledger !== status.ledger || show.version !== status.version) throw new Error(`${id} changed while reading it; inspect its status`);
      return { show, status };
    };
    const stop = (reason, state, extra = {}) => ({ outcome: 'blocked', task: id, reason, status: state.status, ...extra });
    const pending = () => {
      const open = readJournals(project).filter(({ j }) => j.task === id && j.phase !== 'done' && !(j.phase === 'refused' && REFUSALS[j.refusal?.code] === 'final'));
      if (open.length) return `unfinished integration: ${open.map(({ j }) => j.run ?? j.launch).join(', ')}; inspect its journal and use the existing recovery commands`;
      const listing = runs(project, ['workflow', 'runs', '--limit', '1000']);
      if (!Array.isArray(listing.runs)) throw new Error('cannot read live Archon runs; nothing launched');
      const active = listing.runs.filter((r) => [...ACTIVE, 'paused'].includes(r.status) && ((r.workflow_name === 'harness-task' && String(r.user_message ?? '').startsWith(`Backlog task ${id} `)) || (r.workflow_name === 'harness-integrate' && String(r.user_message ?? '').split(' ')[0] === id)));
      return active.length ? `unfinished run: ${active.map((r) => r.id).join(', ')}; inspect and wait or recover it before another launch` : null;
    };
    let state = read();
    if (state.status.condition === 'PAUSED') return stop('task is paused', state);
    if (state.status.children?.length) return stop('parent task: deliver its children separately', state);
    if (state.status.claim?.actor?.id !== actor) return stop('actor does not hold the task claim', state);
    if (actor === 'pool:agents' || ![state.show.meta.coordinator, state.show.meta.po].includes(actor)) return stop('actor is not the task coordinator or PO', state);
    if (!['IMPLEMENTING', 'VERIFY'].includes(state.status.stage)) return stop('task needs a different action before delivery', state);
    if ((state.status.open?.task?.length ?? 0) || (state.status.open?.code?.length ?? 0)) return stop('material findings need coordinator adjudication', state);
    let source = null;
    if (state.status.stage === 'IMPLEMENTING') {
      const busy = pending();
      if (busy) return stop(busy, state);
      source = await launch(project, 'harness-task', '', { task: id, actor });
      state = read();
      if (source.verdict !== 'passed' || !['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome) || state.status.stage !== 'VERIFY') return stop('source run did not produce a reviewed task ready for integration', state, { source });
    }
    if (state.status.condition === 'PAUSED') return stop('task is paused', state, { source });
    if (state.status.claim?.actor?.id !== actor || ![state.show.meta.coordinator, state.show.meta.po].includes(actor)) return stop('claim or integration authority changed', state, { source });
    if ((state.status.open?.task?.length ?? 0) || (state.status.open?.code?.length ?? 0)) return stop('material findings need coordinator adjudication', state, { source });
    const busy = pending();
    if (busy) return stop(busy, state, { source });
    const integration = await launch(project, 'harness-integrate', '', { task: id, actor });
    state = read();
    if (integration.verdict !== 'passed' || integration.recorded?.status !== 'ACCEPTANCE' || state.status.stage !== 'ACCEPTANCE') return stop('host integration did not reach acceptance', state, { source, integration });
    return { outcome: 'acceptance-required', task: id, source, integration, status: state.status, taskDetails: state.show, nextAction: `The owner or an existing authorized delegate assesses the integrated result and records the decision with hb task accept ${id} or reject.` };
  } finally {
    fs.unlinkSync(lock);
  }
}
