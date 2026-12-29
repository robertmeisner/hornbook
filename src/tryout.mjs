// What hb itself does about a hornbook-tryout run (DH-3069): the check before it starts and the list `hb run --check` prints.
// The run's own scripts are in components/workflows/.shared/tryout.mjs, which a component keeps apart from src.
import path from 'node:path';
import { currentWorkflow } from './names.mjs';
import { exists, readJson } from './util.mjs';

export const TRYOUT = 'hornbook-tryout';

// Refuses a tryout that has nothing to try out, before any model step starts. `read` asks the task script for JSON.
export function checkTryoutStart(task, read) {
  if (!task) throw new Error(`${TRYOUT} needs --task: it tries out the reviewed change of one task; start it with hb run ${TRYOUT} --task <id> --as <host>:<name>`);
  const { stage } = read(['status', task, '--json']);
  if (['DONE', 'CLOSED'].includes(stage)) throw new Error(`${task} is finished (${stage}), so a tryout would come too late for it; put a fault you see now into a new task with hb task new`);
  if (!['VERIFY', 'ACCEPTANCE'].includes(stage)) throw new Error(`${task} has no reviewed change yet (it is at ${stage}), so there is nothing to try out; wait until its build passed the review and the task is at VERIFY, then start the tryout again`);
}

// Text a model wrote, on one line and without control characters.
const flat = (value) => String(value ?? '').replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const IN_BASE = { yes: 'the base has it too, so this change did not bring it', no: 'no, this change brought it', unknown: 'not known' };

// The list of a checked tryout in plain words; null for a run of another workflow or one that has not ended.
export function tryoutLines(r) {
  if (currentWorkflow(r?.workflow) !== TRYOUT || !r.artifacts) return null;
  const file = path.join(r.artifacts, 'proposal.json');
  if (r.gates?.['final-gate'] !== 'completed' || !exists(file)) return ['This tryout has no list: its last check did not pass. The problems above say why.'];
  const { task, title, counts, faults, leftOut, searchers } = readJson(file);
  const lines = [`Tryout of ${task}, ${flat(title)}: ${count(counts.listed, 'fault')} held up, ${count(leftOut.length, 'finding')} left out. This is advice; nothing is recorded.`];
  faults.forEach((f, i) => {
    const { patch, sha256, note, none } = f.repair;
    const baseNote = flat(f.baseNote);
    lines.push('', `${i + 1}. ${f.severity === 'blocker' ? 'blocker' : 'smaller fault'}: ${flat(f.title)} (${f.id}, ${flat(f.viewpoint)})`,
      `   Steps: ${f.steps.map((s, n) => `${n + 1}) ${flat(s)}`).join(' ')}`,
      `   Expected: ${flat(f.expected)}`,
      `   Happened: ${flat(f.happened)} (${f.seen === 'seen' ? 'seen while using it' : 'only read, not seen'})`,
      `   Before the change: ${IN_BASE[f.inBase]}${baseNote && `; ${baseNote}`}`,
      patch ? `   Repair tried: ${flat(note)} (${path.join(r.artifacts, patch)}, sha256 ${sha256})` : `   No repair: ${flat(none)}`);
  });
  if (leftOut.length) lines.push('', 'Left out:', ...leftOut.map((l) => `- ${flat(l.title)} (${l.id}): ${l.why === 'refuted' ? 'refuted, ' : ''}${flat(l.reason)}`));
  lines.push('', 'Points of view:', ...searchers.map((s) => `- ${flat(s.viewpoint)}: ${s.finished ? flat(s.used) || 'finished' : 'did not finish, so nothing is known from here'}`));
  return lines;
}
