// What hb itself does about a hornbook-tryout run (DH-3069): the check before it starts and the list `hb run --check` prints.
// The run's own scripts are in components/workflows/.shared/tryout.mjs, which a component keeps apart from src.
import fs from 'node:fs';
import path from 'node:path';
import { currentWorkflow, manifestPath } from './names.mjs';
import { exists, readJson, run, sha256 as hash } from './util.mjs';

export const TRYOUT = 'hornbook-tryout';

// Refuses a tryout that has nothing to try out, before any model step starts. `read` asks the task script for JSON.
export function checkTryoutStart(task, read) {
  if (!task) throw new Error(`${TRYOUT} needs --task: it tries out the reviewed change of one task; start it with hb run ${TRYOUT} --task <id> --as <host>:<name>`);
  const { stage } = read(['status', task, '--json']);
  if (['DONE', 'CLOSED'].includes(stage)) throw new Error(`${task} is finished (${stage}), so a tryout would come too late for it; put a fault you see now into a new task with hb task new`);
  if (!['VERIFY', 'ACCEPTANCE'].includes(stage)) throw new Error(`${task} has no reviewed change yet (it is at ${stage}), so there is nothing to try out; wait until its build passed the review and the task is at VERIFY, then start the tryout again`);
}

// Whether `file` is `named` or lies in it, by whole names between slashes.
const within = (file, named) => { const p = named.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, ''); return file === p || file.startsWith(`${p}/`); };

// One line for the coordinator of a change whose build passed, when a tryout can pay: the task is large, or the change
// touches a path the project names in tryout.paths. Null when neither holds, the change was tried out already, or
// anything here cannot be read: it is advice, and nothing waits for it. `ref` is the integration branch's.
export function tryoutHint(project, { status, show, journal, ref, actor }) {
  try {
    const { id, meta, size } = show;
    const { stage, reviewedHead: head } = status;
    if (stage !== 'VERIFY' || !head) return null;
    let why = ['L', 'XL'].includes(size?.class) && `${id} is a large task (size ${size.class})`;
    const paths = readJson(manifestPath(project), {}).tryout?.paths ?? [];
    if (!why && paths.length) {
      const changed = run('git', ['diff', '--name-only', '--no-renames', '-z', `${ref(show.liveIntegration || meta?.integration || 'main')}...${head}`], { cwd: project }).stdout.split('\0').filter(Boolean);
      const hit = changed.find((file) => paths.some((p) => within(file, p)));
      why = hit && `${id} changes ${hit}, which tryout.paths names`;
    }
    if (!why) return null;
    const tried = journal().some((r) => {
      if (currentWorkflow(r?.workflow) !== TRYOUT || r.verdict !== 'passed' || !r.artifacts) return false;
      const list = readJson(path.join(r.artifacts, 'proposal.json'), {});
      return list.task === id && list.head === head;
    });
    // Not "hb: ": the pump reads the last such line as the reason of a deferral.
    return tried ? null : `note: ${why}, so a tryout beside its landing may find what the review did not: hb run ${TRYOUT} --task ${id} --as ${actor} (advice; nothing waits for it)`;
  } catch { return null; }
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
  if (r.recorded?.receipt) {
    const { receipt, stage, setAside, unchanged } = r.recorded;
    const aside = `${count(setAside, 'fault')} set aside`;
    return [`Tryout of ${task}, ${flat(title)}: ${unchanged ? 'already recorded' : 'recorded'} in ${receipt}, ${count(faults.length - setAside, 'fault')} confirmed and ${aside}. ${task} is at ${stage}.`];
  }
  const lines = [`Tryout of ${task}, ${flat(title)}: ${count(counts.listed, 'fault')} held up, ${count(leftOut.length, 'finding')} left out. ${r.adjudicated ? `Its confirmation is already recorded in ${r.adjudicated.receipt}, so there is nothing to confirm.` : 'This is advice; only your confirmation records it.'}`];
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
  if (r.verdict !== 'passed') lines.push('', `This run did not pass, so its list cannot be confirmed. For a fault that matters there are two ways: start the tryout again with hb run ${TRYOUT} --task ${task} --as <you>; `
    + `or its owner sends the task back with hb task reject ${task} --to REVIEW --reason "<the fault>" --channel "<the decision and where it was said>" --as <owner>, and then a reviewer who did not build the change records the fault with hb task record ${task} review --file <review.json> --as <reviewer>.`);
  else if (!r.adjudicated) lines.push('', `${faults.length ? `To hand the faults and the tried repairs to the next build of ${task}` : `To keep on ${task} that this tryout found nothing`}: hb run --check ${r.run} --digest ${hash(fs.readFileSync(file))} --as <coordinator>`,
    ...(faults.length ? [`A fault you do not want repaired: add --set-aside "${faults[0].id}: <reason>", once for each`] : []));
  return lines;
}
