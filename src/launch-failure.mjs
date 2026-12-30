// DH-1128: a run Archon failed before any step started (Archon 0.14.0 marks it `metadata.stop_reason.reason`
// `launch_failed`, such as one whose workspace it could not create) has no provenance to check. hb run --check and --wait
// record it once in runs.jsonl as `launch-failed`, with Archon's cause and the incomplete workspace Archon names, and
// report the command that removes that workspace. hb deletes nothing: Archon asks for the folder to be inspected first.
import { appendRunsLine, journalLines, settledRunLine, withRecordLock } from './verdict-recording.mjs';
import { INTEGRATE, closeIntegrate } from './integrate.mjs';
import { currentWorkflow } from './names.mjs';

const NO_ERROR = 'Archon recorded no error text';
const LEFT = /The incomplete workspace at (.+?) was left behind \(/;

// The cause and workspace of a launch failure, or null for every other run detail.
export function launchFailureOf(detail) {
  if (detail?.status !== 'failed' || detail.metadata?.stop_reason?.reason !== 'launch_failed') return null;
  const error = typeof detail.metadata.error === 'string' ? detail.metadata.error : '';
  const cause = error.replace(/\p{Cc}/gu, ' ').trim().slice(0, 1000) || NO_ERROR;
  return { cause, workspace: error.match(LEFT)?.[1] ?? null };
}

export const removeCommand = (workspace) => `git -c core.longpaths=true worktree remove --force --force "${workspace}"`;

export function launchFailureReport(runId, { cause, workspace }) {
  return [
    `run ${runId} launch-failed: ${cause}`,
    workspace
      ? `Archon left the incomplete workspace ${workspace}; inspect it, preserve any changes, then remove it with: ${removeCommand(workspace)}`
      : 'Archon named no incomplete workspace',
    'recorded in runs.jsonl; hb deleted nothing',
  ].join('\n');
}

// A merge run that failed at launch changed nothing, so its open integration is closed under the rules of --close and the
// task can start again (DH-2711). The news is an added line; an integration not here or already finished adds none.
function closedLine(project, runId, actor) {
  try {
    const { task } = closeIntegrate(project, runId, actor);
    return `the integration of ${task} is closed and the task is free; start it again with: hb run ${INTEGRATE} --task ${task} --as ${actor}`;
  } catch (e) {
    return ['no-journal', 'already-finished'].includes(e.code) ? null : e.message;
  }
}

// Appends the run's launch-failed line under its record lock unless a line already settles the run; returns the report.
export async function recordLaunchFailure(project, runId, detail, actor) {
  const failure = launchFailureOf(detail);
  if (!failure) return null;
  if (!actor) throw new Error(`run ${runId} failed at launch; name the recorder with --as host:name; nothing recorded`);
  await withRecordLock(project, runId, () => {
    if (journalLines(project).some((row) => row.run === runId && settledRunLine(row))) return;
    appendRunsLine(project, { run: runId, workflow: detail.workflow_name ?? null, verdict: 'launch-failed', ...failure, by: actor, at: new Date().toISOString() });
  });
  const closed = currentWorkflow(detail.workflow_name) === INTEGRATE ? closedLine(project, runId, actor) : null;
  return [launchFailureReport(runId, failure), closed].filter(Boolean).join('\n');
}
