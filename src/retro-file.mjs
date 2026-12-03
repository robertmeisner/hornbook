// hb retro (DH-1460): the numbered proposals of a passed hornbook-retro run, and one of them filed as an idea task
// through the project's task script. It never publishes: no gh, no network; filing a GitHub issue for an hb bug stays a
// person's approval in chat (the hb-coordinator skill).
import fs from 'node:fs';
import path from 'node:path';
import { appendNote } from '../components/backlog/lib/format.mjs';
import { taskScript } from './archon.mjs';
import { statePath } from './names.mjs';

// The fields a filed proposal needs, as hornbook-retro's evidence check (components/workflows/.shared/retro-evidence.mjs
// KINDS) requires them; kept here because an hb host carries only bin, src and components/backlog/lib.
export const FIELDS = { task: ['title', 'description'], bug: ['title', 'rootCause', 'reproduction', 'evidence', 'release'] };
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const USAGE = 'hb retro <run-id> [--file <n> --as host:name] [--json]';
// Proposal text is a model's: a comment opener gets a space, so it cannot form a ledger section marker.
const breakOpeners = (text) => String(text).replaceAll('<!--', '< !--');
const oneLine = (text) => breakOpeners(text).replace(/\s+/g, ' ').trim();
const filled = (v) => (Array.isArray(v) ? v.some((x) => typeof x === 'string' && x.trim()) : typeof v === 'string' && v.trim() !== '');
const marker = (run, n) => `Filed by hb retro from run ${run}, proposal ${n}.`;

// The run's journal facts and its proposals; refuses a run that is not a passed hornbook-retro run.
export function readRetro(project, run) {
  if (!RUN_ID.test(run ?? '')) throw new Error(`retro: give the run id of a hornbook-retro run; usage: ${USAGE}`);
  let text;
  try { text = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); } catch { text = ''; }
  const facts = {};
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.run !== run) continue;
    for (const key of ['workflow', 'verdict', 'artifacts']) if (typeof row[key] === 'string') facts[key] = row[key];
  }
  if (!facts.workflow) throw new Error(`retro: run ${run} is not in this project's run journal`);
  if (facts.workflow !== 'hornbook-retro') throw new Error(`retro: run ${run} is a ${facts.workflow} run, not hornbook-retro`);
  if (facts.verdict !== 'passed') throw new Error(`retro: run ${run} has not passed (${facts.verdict ?? 'not checked'}); check it with hb run --check ${run} --as <you>`);
  if (!facts.artifacts || !facts.artifacts.replaceAll('\\', '/').replace(/\/+$/, '').endsWith(`artifacts/runs/${run}`)) throw new Error(`retro: run ${run} records no artifacts folder of its own`);
  let proposals;
  try { proposals = JSON.parse(fs.readFileSync(path.join(path.resolve(project, facts.artifacts), 'proposals.json'), 'utf8')); } catch (e) { throw new Error(`retro: cannot read run ${run}'s proposals.json: ${e.message}`); }
  if (!Array.isArray(proposals)) throw new Error(`retro: run ${run}'s proposals.json is not a list`);
  return { run, proposals };
}

// Each proposal numbered from 1, with its kind and title (an optimisation's option stands for its title).
export function retroList(project, run) {
  const { proposals } = readRetro(project, run);
  return { run, proposals: proposals.map((p, i) => ({ n: i + 1, kind: String(p?.kind ?? ''), title: oneLine(p?.kind === 'optimisation' ? p.option ?? '' : p?.title ?? '') })) };
}

export const retroText = ({ run, proposals }) => [`run ${run}: ${proposals.length} proposal${proposals.length === 1 ? '' : 's'}`,
  ...proposals.map((p) => `  ${p.n}. ${p.kind}: ${p.title}`)].join('\n');

// The idea task's description: a task proposal's own text, or the whole bug draft.
function description(p, run, n) {
  if (p.kind === 'task') return breakOpeners(p.description);
  const evidence = [].concat(p.evidence).filter((e) => typeof e === 'string' && e.trim());
  return breakOpeners([
    `A defect in hb that hornbook-retro run ${run} found (proposal ${n}). hb retro does not publish it: the coordinator offers it to a person in chat and files the GitHub issue only on their approval, recording the link and the approval words here.`,
    '', `Title: ${p.title}`, '', `Root cause: ${p.rootCause}`, '', 'Reproduction:', p.reproduction, '', 'Evidence:', ...evidence.map((e) => `- ${e}`), '', `hb release: ${p.release}`,
  ].join('\n'));
}

// The task that already holds this proposal's marker note, found among the tasks with its title, or undefined.
function filedAs(project, task, title, line) {
  const same = task(project, ['list', '--all', '--json']).tasks.filter((t) => t.title === title);
  return same.find((t) => String(task(project, ['show', t.id, '--no-fetch', '--json']).sections.notes ?? '').split('\n').some((l) => l.endsWith(line)))?.id;
}

// Files proposal n as one idea task: hb task new, then the marker note (and the hb-bug label) saved with hb task save.
// task(project, args) runs the project's task script and returns its parsed JSON; a test seam.
export function retroFile(project, run, n, { actor, env = process.env, task = taskScript } = {}) {
  if (env.HB_READONLY) throw new Error('retro: --file writes the backlog, which a workflow run may not (HB_READONLY is set); nothing was written');
  if (!actor) throw new Error(`retro: name the actor with --as <host:name>; usage: ${USAGE}`);
  const { proposals } = readRetro(project, run);
  if (!/^[1-9]\d*$/.test(String(n)) || Number(n) > proposals.length) throw new Error(`retro: --file takes a proposal number from 1 to ${proposals.length}, not ${JSON.stringify(n)}; nothing was written`);
  const p = proposals[Number(n) - 1];
  if (p?.kind === 'optimisation') throw new Error(`retro: proposal ${n} is an optimisation; record it in the optimisation log yourself with hb task optimise (hb help task optimise); nothing was written`);
  if (!Object.hasOwn(FIELDS, String(p?.kind))) throw new Error(`retro: proposal ${n} has kind ${JSON.stringify(p?.kind)}, not task or bug; nothing was written`);
  const missing = FIELDS[p.kind].filter((f) => !filled(p[f]));
  if (missing.length) throw new Error(`retro: proposal ${n} (${p.kind}) has no ${missing.join(', ')}; nothing was written`);
  const title = oneLine(p.title);
  const line = marker(run, Number(n));
  const existing = filedAs(project, task, title, line);
  if (existing) throw new Error(`retro: proposal ${n} of run ${run} is already filed as ${existing}; nothing was written`);
  const { id } = task(project, ['new', title, '--description', description(p, run, n), '--json', '--as', actor]);
  // The checkout copy that hb task new just wrote; the save records the marker and label in one more ledger write.
  const file = path.join(project, 'backlog', task(project, ['show', id, '--no-fetch', '--json']).file);
  const raw = fs.readFileSync(file, 'utf8');
  const labels = p.kind === 'bug' ? ['hb-bug'] : [];
  // hb task new writes `labels: []`; a bug's front matter gets its one label in its place.
  const labelled = labels.length ? raw.replace(/^labels: \[\]$/m, "labels: ['hb-bug']") : raw;
  const edited = appendNote(labelled, `- ${new Date().toISOString().slice(0, 10)}: ${line}`);
  fs.writeFileSync(file, edited);
  try { task(project, ['save', id, '--json', '--as', actor]); } catch (e) {
    fs.writeFileSync(file, raw);
    throw new Error(`retro: created ${id}, but saving its note${labels.length ? ' and hb-bug label' : ''} failed (${e.message}); add them with hb task save ${id} before filing again`);
  }
  return { run, proposal: Number(n), kind: p.kind, task: id, title, labels };
}
