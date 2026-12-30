// The runs at work of one project for Fun mode (DH-2888): the run list the other pages keep, brought up to date by the
// run journal (a run that has just started, stopped or ended) and by each run's own log (the step it is at).
import path from 'node:path';
import { launchedText } from './run-effort.mjs';
import { runArtifactsOf } from './run-verify.mjs';
import { archonLogFile } from './metrics-tools.mjs';
import { currentWorkflow } from './names.mjs';
import { releasePath } from './project.mjs';
import { variantFile, variantText } from './provider-profiles.mjs';
import { runStep } from './run-step.mjs';
import { taskIdInRun } from './task-launch.mjs';
import { KEPT_MS, LATELY_MS, byStamp, journalReader, logReader, pauseReason } from './ui-fun-watch.mjs';
import { definitionsOf } from './ui-run-tracks.mjs';
import { NOUN, objectMeta } from './ui-workflows.mjs';
import { hashFile, readJson, sha256 } from './util.mjs';
import { parseDefinition } from './workflow-definitions.mjs';

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const SAYS = { passed: 'passed', blocked: 'ended blocked', interrupted: 'was interrupted', 'launch-failed': 'could not start', cancelled: 'was cancelled' };
// The list may be this much older than it seems, as reading it takes seconds: a journal line wins that long.
const MARGIN_MS = 2 * KEPT_MS;
// How long a look waits for the kept list while the last one still stands, and how old that one may be.
const PATIENCE_MS = 50, STALE_MS = 60000;
export const minutesSince = (at, now) => { const ms = now - (typeof at === 'number' ? at : Date.parse(at)); return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 60000)) : null; };

// The workflow a run was launched with, proved by the hash its launch recorded; an effort nothing proves is null.
function launchedDefinition(dir, workflow, { id, variant, source }, release) {
  if (![id, workflow, release].every((x) => typeof x === 'string' && SAFE.test(x))) return null;
  try {
    const folder = releasePath(dir, release);
    if (variant && hashFile(variantFile(folder, id, workflow)) !== variant) return null;
    const text = variantText(folder, id, workflow), from = text.match(/^effort:\s*(\S+)/m)?.[1];
    const proved = source && (sha256(text) === source ? text : from ? launchedText(text, { from, source }) : null);
    if (!proved && !variant) return null;
    const { nodes } = parseDefinition(proved || text, workflow);
    return proved ? nodes : nodes.map((n) => ({ ...n, effort: null }));
  } catch { return null; }
}

// `ownRuns` is the page's kept reader of Archon's run list. The reader answers { runs, lately }; `runs` is null when the
// list cannot be read.
export function runsReader(project, { ownRuns, now }) {
  const { dir } = project;
  const journal = journalReader(dir), files = byStamp(), logs = new Map(), plans = new Map(), folders = new Set();
  let list = null, installed = { release: undefined };

  // The last list stands while a newer one is read, so no look waits for Archon.
  async function kept(patience) {
    const read = Promise.resolve(ownRuns(project)).then((answer) => {
      if (answer.error) { list = null; return; }
      const at = now() - (answer.ageMs ?? 0);
      if (list?.runs !== answer.runs) list = { runs: answer.runs, at };
    });
    let timer;
    if (list && now() - list.at < STALE_MS) await Promise.race([read, new Promise((resolve) => { timer = setTimeout(resolve, patience); })]);
    else await read;
    clearTimeout(timer);
    return list;
  }

  const folderOf = (artifacts, id) => (typeof artifacts === 'string' && path.basename(path.resolve(dir, artifacts)) === id ? path.dirname(path.resolve(dir, artifacts)) : null);
  // The log of a run whose own folder is not on record yet lies beside the logs of the project's other runs.
  function logOf(id, own) {
    if (!logs.has(id)) {
      const file = [own, ...folders].filter(Boolean).map((folder) => archonLogFile(path.join(folder, id), id).file).find(Boolean);
      if (!file) return null;
      logs.set(id, logReader(file));
    }
    return logs.get(id)();
  }
  function planOf(id, workflow, said, folder, release) {
    const profile = said?.profile, key = `${profile?.source ?? ''}:${folder ?? ''}`;
    if (plans.get(id)?.key !== key) {
      let from = said?.launch?.release ?? said?.launch?.deliveryLaunch?.release;
      if (!from && folder) from = files(path.join(folder, id, 'provenance.json'), (file) => { try { return readJson(file).release; } catch { return null; } });
      plans.set(id, { key, nodes: profile && launchedDefinition(dir, workflow, profile, from) });
    }
    if (installed.release !== release) installed = { release, of: definitionsOf(dir) };
    return { nodes: plans.get(id).nodes, steps: (plans.get(id).nodes ?? installed.of(workflow)?.nodes ?? []).map((n) => n.id) };
  }

  // `left` is what the look may still wait in all.
  return async (release, left = PATIENCE_MS) => {
    const at = now(), said = journal(), answer = await kept(Math.min(PATIENCE_MS, left));
    const lately = [...said].filter(([, r]) => r.state === 'ended' && r.verdict && at - Date.parse(r.at) <= LATELY_MS).map(([id, r]) => {
      const workflow = currentWorkflow(r.launch?.workflow ?? '');
      return { kind: 'run', id, task: r.launch?.task ?? r.launch?.deliveryLaunch?.task ?? null, workflow, name: NOUN[workflow] ?? (workflow || 'A run'), verdict: r.verdict, says: SAYS[r.verdict] ?? `ended ${r.verdict}`, at: r.at };
    });
    if (!answer) return { runs: null, lately };
    const listed = new Map(answer.runs.map((r) => [r.id, r]));
    // The journal is later than the list where its line is newer than the reading of the list, or as good as.
    const later = (r) => Date.parse(r.at) >= answer.at - MARGIN_MS;
    const started = [...said].filter(([id, r]) => !listed.has(id) && r.launch && r.state !== 'ended' && later(r)).map(([id]) => id);
    const ids = [...listed.keys(), ...started];
    const own = new Map(ids.map((id) => [id, folderOf((listed.has(id) && runArtifactsOf(listed.get(id), id)) || said.get(id)?.artifacts, id)]));
    for (const folder of own.values()) if (folder) folders.add(folder);
    if (!folders.size) for (const [id, r] of said) { const folder = folderOf(r.artifacts, id); if (folder) folders.add(folder); }
    for (const id of logs.keys()) if (!own.has(id)) { logs.delete(id); plans.delete(id); }
    const runs = ids.flatMap((id) => {
      const row = listed.get(id), r = said.get(id), log = logOf(id, own.get(id));
      // A step that began after the journal's last word means that the run goes on.
      const word = r && later(r) && !(Date.parse(log?.at) > Date.parse(r.at)) ? r : null;
      if (word?.state === 'ended' || log?.ended) return [];
      const workflow = currentWorkflow(row?.workflow_name ?? r?.launch?.workflow ?? ''), begun = row?.started_at ?? r?.launch?.at ?? null;
      const stopped = word?.state === 'stopped' ? word.reason : row?.status === 'paused' && !(word?.state === 'work') ? (r?.reason ?? pauseReason({ metadata: objectMeta(row) })) : null;
      const step = log?.step ?? (row ? runStep(row) : null), { nodes, steps } = planOf(id, workflow, r, own.get(id), release);
      const node = nodes?.find((n) => step?.split(', ').includes(n.id) && n.model);
      return [{
        id, workflow, kind: NOUN[workflow] ?? (workflow || 'Run'), task: r?.launch?.task ?? r?.launch?.deliveryLaunch?.task ?? taskIdInRun(row?.user_message ?? '') ?? null,
        steps, step, stepMinutes: minutesSince(log?.at ?? NaN, at), begun, minutes: minutesSince(begun ?? NaN, at), quietMinutes: minutesSince(log?.seen ?? NaN, at),
        model: node?.model ?? null, effort: node?.effort ?? null, stopped,
      }];
    }).sort((a, b) => (Date.parse(a.begun) - Date.parse(b.begun)) || (a.id < b.id ? -1 : 1));
    return { runs, lately };
  };
}
