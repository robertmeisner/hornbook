// hb retro (DH-1460): the numbered proposals of a passed hornbook-retro run, and one of them filed as an idea task
// through the project's task script. It never publishes: no gh, no network; filing a GitHub issue for an hb bug stays a
// person's approval in chat (the hb-coordinator skill).
// DH-3017: how each proposal was decided (filed, covered by a task or an optimisation entry, not wanted) is kept in a file
// of its own beside the run's proposals.json, on this computer only: no journal row, nothing in Git, nothing on the ledger.
import fs from 'node:fs';
import path from 'node:path';
import { appendNote } from '../components/backlog/lib/format.mjs';
import { taskScript } from './task-branch.mjs';
import { journalLines } from './verdict-recording.mjs';
import { git, writeJsonAtomic } from './util.mjs';

// The fields a filed proposal needs, as hornbook-retro's evidence check (components/workflows/.shared/retro-evidence.mjs
// KINDS) requires them; kept here because an hb host carries only bin, src and components/backlog/lib.
export const FIELDS = { task: ['title', 'description'], bug: ['title', 'rootCause', 'reproduction', 'evidence', 'release'] };
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const USAGE = 'hb retro <run-id> [--file <n> --as host:name | --decide <n> --covered-by <id>|--not-wanted --reason <text> --as host:name] [--json]';
const DECISIONS = 'proposal-decisions.json';
// Proposal text is a model's: a comment opener gets a space, so it cannot form a ledger section marker.
const breakOpeners = (text) => String(text).replaceAll('<!--', '< !--');
const oneLine = (text) => breakOpeners(text).replace(/\s+/g, ' ').trim();
const filled = (v) => (Array.isArray(v) ? v.some((x) => typeof x === 'string' && x.trim()) : typeof v === 'string' && v.trim() !== '');
const marker = (run, n) => `Filed by hb retro from run ${run}, proposal ${n}.`;

// The run's proposals, its artifacts folder and its decisions so far ({ <n>: { outcome, by, reason, actor, at } }); refuses a run
// that is not a passed hornbook-retro run. rows: the run journal, when it is read already.
export function readRetro(project, run, rows = journalLines(project)) {
  if (!RUN_ID.test(run ?? '')) throw new Error(`retro: give the run id of a hornbook-retro run; usage: ${USAGE}`);
  const facts = {};
  for (const row of rows) {
    if (row.run !== run) continue;
    for (const key of ['workflow', 'verdict', 'artifacts']) if (typeof row[key] === 'string') facts[key] = row[key];
  }
  if (!facts.workflow) throw new Error(`retro: run ${run} is not in this project's run journal`);
  if (facts.workflow !== 'hornbook-retro') throw new Error(`retro: run ${run} is a ${facts.workflow} run, not hornbook-retro`);
  if (facts.verdict !== 'passed') throw new Error(`retro: run ${run} has not passed (${facts.verdict ?? 'not checked'}); check it with hb run --check ${run} --as <you>`);
  if (!facts.artifacts || !facts.artifacts.replaceAll('\\', '/').replace(/\/+$/, '').endsWith(`artifacts/runs/${run}`)) throw new Error(`retro: run ${run} records no artifacts folder of its own`);
  const folder = path.resolve(project, facts.artifacts);
  const read = (name) => {
    try { return JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')); } catch (e) {
      if (name === DECISIONS && e.code === 'ENOENT') return {};
      throw new Error(`retro: cannot read run ${run}'s ${name}: ${e.message}`);
    }
  };
  const proposals = read('proposals.json');
  if (!Array.isArray(proposals)) throw new Error(`retro: run ${run}'s proposals.json is not a list`);
  const decisions = read(DECISIONS);
  if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions)) throw new Error(`retro: run ${run}'s ${DECISIONS} is not a record of decisions`);
  return { run, proposals, folder, decisions };
}

// Each proposal numbered from 1, with its kind and title (an optimisation's option stands for its title) and its decision, or null.
export function retroList(project, run, rows) {
  const { proposals, decisions } = readRetro(project, run, rows);
  return { run, proposals: proposals.map((p, i) => ({ n: i + 1, kind: String(p?.kind ?? ''), title: oneLine(p?.kind === 'optimisation' ? p.option ?? '' : p?.title ?? ''), decision: decisions[i + 1] ?? null })) };
}

export const waitingCount = ({ proposals }) => proposals.filter((p) => !p.decision).length;
const waits = (n) => `${n} wait${n === 1 ? 's' : ''} for a decision`;
export const decisionText = (d) => (!d ? 'waits for a decision'
  : `${{ filed: 'filed as', covered: 'covered by', 'not-wanted': 'not wanted' }[d.outcome] ?? d.outcome}${d.by ? ` ${d.by}` : ''}${d.reason ? `: ${d.reason}` : ''}`);

export function retroText(list) {
  const { run, proposals } = list, left = waitingCount(list);
  return [`run ${run}: ${proposals.length} proposal${proposals.length === 1 ? '' : 's'}${left ? `, ${waits(left)}` : ''}`,
    ...proposals.map((p) => `  ${p.n}. ${p.kind}: ${p.title} [${decisionText(p.decision)}]`),
    ...(left ? [`decide each with hb retro ${run} --file <n>, or --decide <n> with --covered-by <id> or --not-wanted and --reason <text>`] : [])].join('\n');
}

// The file is read again at the write, so a decision recorded meanwhile stays.
function record(project, run, n, decision) {
  const { folder, decisions } = readRetro(project, run);
  writeJsonAtomic(path.join(folder, DECISIONS), { ...decisions, [Number(n)]: { ...decision, at: new Date().toISOString() } });
}

const checkNumber = (n, proposals, option) => {
  if (!/^[1-9]\d*$/.test(String(n)) || Number(n) > proposals.length) throw new Error(`retro: ${option} takes a proposal number from 1 to ${proposals.length}, not ${JSON.stringify(n)}; nothing was written`);
};

// Records that proposal n is covered by a task (or, for an optimisation, by an entry of the optimisation log) or not wanted.
// A later decision replaces an earlier one. It writes no ledger; the task script only looks up what --covered-by names.
export function retroDecide(project, run, n, { coveredBy, notWanted, reason, actor, env = process.env, task = taskScript } = {}) {
  const refuse = (why) => { throw new Error(`retro: ${why}; nothing was written`); };
  if (env.HB_READONLY) refuse('--decide records a decision, which a workflow run may not (HB_READONLY is set)');
  if (!/^[a-z]+:\S+$/.test(actor ?? '')) refuse('name the actor with --as <host:name>');
  if ((coveredBy === undefined) === !notWanted) refuse('--decide takes one of --covered-by <id> and --not-wanted');
  const why = oneLine(reason ?? '');
  if (!why) refuse('--decide needs one short --reason <text>');
  let proposals;
  try { ({ proposals } = readRetro(project, run)); } catch (e) { refuse(e.message.replace(/^retro: /, '')); }
  checkNumber(n, proposals, '--decide');
  const { kind } = proposals[Number(n) - 1] ?? {};
  let by = null;
  if (!notWanted) {
    if (/^O\d+$/.test(coveredBy)) {
      if (kind !== 'optimisation') refuse(`${coveredBy} is an optimisation entry, and only an optimisation proposal is covered by one; name a task`);
      if (!task(project, ['optimise', 'list', '--json']).entries.some((e) => e.id === coveredBy)) refuse(`no active optimisation entry ${coveredBy}`);
      by = coveredBy;
    } else {
      if (!/^[A-Za-z0-9][\w.-]*$/.test(coveredBy)) refuse(`--covered-by takes a task id${kind === 'optimisation' ? ' or an optimisation entry such as O3' : ''}, not ${JSON.stringify(coveredBy)}`);
      try { by = task(project, ['show', coveredBy, '--json']).meta.id; } catch (e) { refuse(`--covered-by ${coveredBy}: ${e.message}`); }
    }
  }
  const decision = { outcome: notWanted ? 'not-wanted' : 'covered', by, reason: why, actor };
  record(project, run, n, decision);
  return { run, proposal: Number(n), kind: String(kind ?? ''), ...decision };
}

// The idea task's description: a task proposal's own text, or the whole bug draft.
function description(p, run, n) {
  if (p.kind === 'task') return breakOpeners(p.description);
  const evidence = [].concat(p.evidence).filter((e) => typeof e === 'string' && e.trim());
  return breakOpeners([
    `A defect in hb that hornbook-retro run ${run} found (proposal ${n}). hb retro does not publish it: the coordinator offers it to a person in chat and files the GitHub issue only on their approval, recording the link and the approval words here.`,
    '', `Title: ${p.title}`, '', `Root cause: ${p.rootCause}`, '', 'Reproduction:', p.reproduction, '', 'Evidence:', ...evidence.map((e) => `- ${e}`), '', `hb release: ${p.release}`,
  ].join('\n'));
}

// The id of the first task whose Implementation Notes hold proposal n's marker line, whatever its title and stage, or
// undefined. One git grep at the ledger commit of the task list finds the few files to open; a search that fails throws.
export function filedAs(project, run, n, task = taskScript) {
  const line = marker(run, n);
  const { ledger, tasks } = task(project, ['list', '--all', '--json']);
  const res = git(project, 'grep', '-l', '-z', '--no-color', '-F', '-e', line, ledger, '--', 'tasks');
  if (!res.ok && (res.status !== 1 || res.stderr.trim())) {
    throw new Error(`retro: cannot search the backlog for proposal ${n} of run ${run} (git grep: ${res.error?.message ?? (res.stderr.trim().split('\n')[0] || `exited ${res.status}`)}); no task was written`);
  }
  // Each hit is <commit>:tasks/<id in lower case> - <title>.md.
  const hits = new Set(res.stdout.split('\0').map((f) => f.slice(f.indexOf('/') + 1).split(' - ')[0].toLowerCase()));
  const holds = (l) => /^- \d{4}-\d\d-\d\d: /.test(l) && l.slice('- 2026-12-27: '.length) === line;
  return tasks.find((t) => hits.has(t.id.toLowerCase())
    && String(task(project, ['show', t.id, '--no-fetch', '--json']).sections.notes ?? '').split(/\r?\n/).some(holds))?.id;
}

// Files proposal n as one idea task: hb task new, then the marker note (and the hb-bug label) saved with hb task save.
// task(project, args) runs the project's task script and returns its parsed JSON; a test seam.
export function retroFile(project, run, n, { actor, env = process.env, task = taskScript } = {}) {
  if (env.HB_READONLY) throw new Error('retro: --file writes the backlog, which a workflow run may not (HB_READONLY is set); nothing was written');
  if (!actor) throw new Error(`retro: name the actor with --as <host:name>; usage: ${USAGE}`);
  const { proposals } = readRetro(project, run);
  checkNumber(n, proposals, '--file');
  const p = proposals[Number(n) - 1];
  if (p?.kind === 'optimisation') throw new Error(`retro: proposal ${n} is an optimisation; record it in the optimisation log yourself with hb task optimise (hb help task optimise); nothing was written`);
  if (!Object.hasOwn(FIELDS, String(p?.kind))) throw new Error(`retro: proposal ${n} has kind ${JSON.stringify(p?.kind)}, not task or bug; nothing was written`);
  const missing = FIELDS[p.kind].filter((f) => !filled(p[f]));
  if (missing.length) throw new Error(`retro: proposal ${n} (${p.kind}) has no ${missing.join(', ')}; nothing was written`);
  const title = oneLine(p.title);
  const line = marker(run, Number(n));
  const existing = filedAs(project, run, Number(n), task);
  const filed = (id, what) => {
    try { record(project, run, n, { outcome: 'filed', by: id, reason: null, actor }); } catch (e) {
      throw new Error(`retro: ${what} ${id}, but its decision could not be recorded (${e.message.replace(/^retro: /, '')}); once that is repaired, run the same command again to record it`);
    }
  };
  if (existing) {
    filed(existing, `proposal ${n} of run ${run} is already filed as`);
    throw new Error(`retro: proposal ${n} of run ${run} is already filed as ${existing}; no task was written`);
  }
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
  filed(id, 'created');
  return { run, proposal: Number(n), kind: p.kind, task: id, title, labels };
}
