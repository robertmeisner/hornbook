// A command that cannot be meant as typed gets one or two lines with the right command, before any gate, fetch or write
// (DH-3065). hb never runs the command it guesses. The words of `hb task` itself are the task script's
// (components/backlog/task.mjs), because the installed release decides which ones there are.
import fs from 'node:fs';
import path from 'node:path';
import { shellArg } from '../components/backlog/lib/format.mjs';
import { nearest, retype, rightId, writesIds } from '../components/backlog/lib/nearest.mjs';
import { noHarnessProject } from '../components/backlog/lib/no-harness.mjs';
import { hostRelease } from './host.mjs';
import { loadManifest, readProjectManifest } from './manifest.mjs';
import { currentWorkflow, workflowFile } from './names.mjs';
import { readActive, releasePath } from './project.mjs';
import { localGit, routeOf } from './release-target.mjs';
import { git, readJson } from './util.mjs';

// These work in any folder, so a subfolder of a project is no wrong turn for them.
const ANYWHERE = ['version', 'projects', 'suggestions', 'help', 'trust', 'validate', 'world', 'metrics', 'profile', 'startup', 'slot', 'store', 'probe', 'shape'];
const ANYWHERE_FORMS = ['ui inspect', 'ablate report', 'bench-replay report'];
const anywhere = (cmd, args, opts) => ANYWHERE.includes(cmd) || ANYWHERE_FORMS.includes(`${cmd} ${args[0]}`) || (cmd === 'guide' && args.length)
  || (cmd === 'ui' && opts.remote) || (cmd === 'doctor' && opts.pointer);
// The id as the project writes it, from the ref its workflow remote keeps here; nothing is fetched for it.
const idHere = (project, id) => rightId(id, () => {
  const { route } = routeOf(project);
  return route && localGit(project)('show', `${route.ref('hb/backlog')}:config.yml`).stdout;
});
const TASK_ID = /^[A-Za-z][A-Za-z0-9]*-\d+(\.\d+)*$/;
export const LANE_WORDS = ['prep', 'check', 'land', 'status', 'drop', 'split', 'refresh', 'recheck'];
// A run is read or steered by its id: these forms name no workflow. The last line's options go with one of them, and
// hb run says with which.
const NO_WORKFLOW = ['cancel', 'retire', 'park', 'answer', 'wait', 'check', 'recover-launch', 'clear-route-hold', 'resume', 'adopt', 'handoff',
  'digest', 'reconcile', 'close', 'reverify', 'reason', 'release-custody'];

// The project a folder lies in: the nearest folder above it with hb set up, inside the same Git checkout. A repository of
// its own, or a folder outside Git, has none.
export function projectAbove(dir) {
  const top = git(dir, 'rev-parse', '--show-toplevel');
  if (!top.ok) return null;
  const root = fs.realpathSync(top.stdout.trim());
  for (let at = fs.realpathSync(dir); at !== root && at !== path.dirname(at);) {
    at = path.dirname(at);
    if (!noHarnessProject(at)) return at;
  }
  return null;
}

// The typed command is never repeated here: a path in it counts from another folder than the one it was typed in, and hb
// cannot tell a path from a title (DH-3072).
function subfolder(project, cmd) {
  if (!fs.existsSync(project) || !noHarnessProject(project)) return null;
  const root = projectAbove(project);
  if (!root) return null;
  return [`this folder lies inside the project ${root}; hb works from its top folder, and nothing was read or written`,
    `next: run cd ${shellArg(root)}, then the same command again; a file or folder in it then counts from there${cmd === 'init' ? '. For a project of its own in this folder, add --project . instead' : ''}`];
}

function component(project, [sub, id, key, value]) {
  const forms = { add: 'add <id> <kind> --git <owner>/<repo> or --local <folder>', remove: 'remove <id>', enable: 'enable <id>', disable: 'disable <id>', set: 'set <id> <key> <json>' };
  if (!Object.hasOwn(forms, sub ?? '')) {
    const near = sub && nearest(sub, Object.keys(forms));
    return [`hb component ${sub ? `has no word '${sub}'` : 'needs a word'}; run ${near ? `hb component ${forms[near]}` : 'hb component add, remove, enable, disable or set; hb component --help shows each form'}`];
  }
  if (!id || (sub === 'add' && !key) || (sub === 'set' && value === undefined)) return [`hb component ${sub} needs ${id ? 'more words' : 'the id of a component'}; run hb component ${forms[sub]}`];
  if (sub === 'set') {
    try { JSON.parse(value); } catch { return [`${shellArg(value)} is not JSON; run hb component set ${id} ${key} <json>, a text in double quotes inside single quotes: '"text"'`]; }
  }
  if (sub === 'add' || sub === 'set') return null;
  // Settings hb cannot read in full tell nothing about the name, so the command answers for itself.
  let known;
  try {
    known = new Set([...Object.keys(readProjectManifest(project).components ?? {}), ...Object.keys(loadManifest(project, { locked: true, offline: true }).components)]);
    const active = readActive(project).release;
    if (active) for (const name of Object.keys(readJson(path.join(releasePath(project, active), 'release.json'), {}).components ?? {})) known.add(name);
  } catch { return null; }
  if (known.has(id)) return null;
  // No guess here: the guessed command would switch off or remove a component nobody named.
  return [`this project has no component '${id}', and nothing was changed; its components: ${[...known].sort().join(', ') || 'none'}; run hb component ${sub} <id>`];
}

// The places of the typed words that are no options, the command first, and of the values of one option. `tokens` is what
// parseArgs read, so a word that only has the text of an id is told from one (DH-3085).
const wordsAt = (tokens) => tokens.filter((t) => t.kind === 'positional').map((t) => t.index);
const valuesAt = (tokens, name) => tokens.filter((t) => t.kind === 'option' && t.name === name).map((t) => (t.inlineValue ? t.index : t.index + 1));
// The id this project writes, for each of these places that holds one in other letters.
const idsAt = (project, typed, places) => Object.fromEntries(places.map((i) => [i, idHere(project, typed[i].replace(/^--[^=]+=/, ''))]).filter(([, id]) => id));
// The command to type instead; without the -- when more follows, which would be read as words behind it.
const command = (typed, tokens, at, more = '') => `hb ${retype(typed, more ? { ...at, ...Object.fromEntries(tokens.filter((t) => t.kind === 'option-terminator').map((t) => [t.index, null])) } : at)}${more}`;
const asOption = (opts) => (opts.as ? '' : ' --as <host>:<name>');

// An upgrade brings the workflow only where the settings take every shipped one and the release itself lacks it. A release
// hb run refuses, as a damaged one, gets that refusal, and one that holds the workflow gets the answer of hb run.
function shippedLater(project, workflow) {
  if (!fs.existsSync(path.join(import.meta.dirname, '../components/workflows', workflow, `${workflow}.yaml`))) return false;
  try {
    const { workflows } = loadManifest(project, { locked: true, offline: true }).components;
    return Boolean(workflows) && workflows.enabled !== false && !workflows.include && !fs.existsSync(workflowFile(hostRelease(project).dir, workflow));
  } catch { return false; }
}

function runWorkflow(project, [workflow, ...rest], opts, typed, tokens) {
  if (NO_WORKFLOW.some((k) => opts[k] !== undefined)) return null;
  if (!workflow) return ['hb run needs a workflow; to build a task run hb run hornbook-task --task <id> --as <host>:<name>, and to read a run hb run --check <run-id>'];
  const id = idHere(project, opts.task), message = rest.join(' ').trim();
  // A message can be long, so the answer then names only the id to correct.
  if (id) return [`${writesIds([id])}; run ${rest.length ? `the same command with --task ${id}` : command(typed, tokens, idsAt(project, typed, valuesAt(tokens, 'task')), asOption(opts))}`];
  // Only a current name gets the next two answers: hb run answers a renamed workflow with its new name.
  // A refinement also takes its task as the first word of the message (groomRunTarget in archon.mjs).
  if (!opts.task && workflow === 'hornbook-groom') {
    const [word] = message.split(/\s/), own = idHere(project, word);
    if (own) return [`${writesIds([own])}; run ${message === word ? command(typed, tokens, { [wordsAt(tokens)[2]]: own }, asOption(opts)) : `the same command with ${own} in place of ${word}`}`];
  }
  // A build of nothing would only cost money. An empty --task, as from a variable that is not set, names no task either.
  if (workflow === 'hornbook-task' && !opts.task && !message && opts['message-file'] === undefined && !opts.preflight) {
    const empty = tokens.flatMap((t) => (t.kind === 'positional' && !t.value.trim() ? [t.index] : t.kind === 'option' && t.name === 'task' ? [t.index, ...(t.inlineValue ? [] : [t.index + 1])] : []));
    const form = (more) => command(typed, tokens, Object.fromEntries(empty.map((i) => [i, null])), more);
    return [`hb run ${workflow} needs a task or an instruction, and nothing was started; for a task of the backlog run ${form(` --task <id>${asOption(opts)}`)}`,
      `for a build without a task, whose work stays unpublished, run ${form(' "<what to build>"')}`];
  }
  const folder = path.dirname(path.dirname(workflowFile(project, 'hornbook-task', 'installed')));
  if (currentWorkflow(workflow) !== workflow || !fs.existsSync(folder) || fs.existsSync(workflowFile(project, workflow, 'installed'))) return null;
  if (shippedLater(project, workflow)) {
    return [`the release of this project has no workflow '${workflow}' yet, and nothing was started; run hb upgrade --bump patch --as ${opts.as ?? '<host>:<name>'}${opts.project ? ` --project ${shellArg(opts.project.at(-1))}` : ''}, do the steps it names, then run the same command again`];
  }
  const near = nearest(workflow, fs.readdirSync(folder).filter((name) => !name.startsWith('.')));
  return near && [`this project has no workflow '${workflow}', and nothing was started; run hb run ${near} with the same arguments`];
}

function deliverIds(project, args, opts, typed, tokens) {
  if (!args.length) return opts.batch ? null : [`hb deliver needs a task id; run hb deliver <id> --as ${opts.as ?? '<host>:<name>'}, and hb task list shows the ids`];
  const [cmdAt, ...at] = wordsAt(tokens), right = idsAt(project, typed, at);
  // Several ids beside other words are no batch; the usage line answers those.
  if (args.length > 1 && args.every((id) => TASK_ID.test(id))) {
    if (opts.digest !== undefined) {
      const one = { ...Object.fromEntries(at.map((i) => [i, null])), [at[0]]: '<id>', ...Object.fromEntries(valuesAt(tokens, 'digest').map((i) => [i, '<digest>'])) };
      for (const t of tokens) if (t.kind === 'option' && t.name === 'batch') one[t.index] = null;
      return [`a digest confirms the weighing of one task, and this names ${at.map((i) => right[i] ?? typed[i]).join(' and ')}; for the task the digest belongs to run ${command(typed, tokens, one, asOption(opts))}`];
    }
    if (!opts.batch) return [`hb deliver takes one task; to build several and land them together run ${command(typed, tokens, { ...right, [cmdAt]: 'deliver --batch' }, asOption(opts))}`];
  }
  const wrong = Object.values(right);
  return wrong.length ? [`${writesIds(wrong)}; run ${command(typed, tokens, right, asOption(opts))}`] : null;
}

function lane(project, [word], typed, tokens) {
  const near = LANE_WORDS.includes(word) ? word : nearest(word, LANE_WORDS);
  if (!near) return null;
  const [, wordAt, ...at] = wordsAt(tokens), right = ['prep', 'split'].includes(near) ? idsAt(project, typed, at) : {};
  if (near !== word) return [`hb lane has no word '${word}'; run ${command(typed, tokens, { ...right, [wordAt]: near })}`];
  const wrong = Object.values(right);
  return wrong.length ? [`${writesIds(wrong)}; run ${command(typed, tokens, right)}`] : null;
}

/** The lines to print in place of the command, or null. `typed` is what followed hb, for the command to repeat, and
 * `tokens` what parseArgs read in it. */
export function wrongTurn({ project, cmd, args = [], opts = {}, typed, tokens }) {
  if (opts.help || opts.version || !cmd) return null;
  const inside = opts.project === undefined && !anywhere(cmd, args, opts) && subfolder(project, cmd);
  if (inside) return inside;
  if (cmd === 'run') return runWorkflow(project, args, opts, typed, tokens);
  if (cmd === 'deliver') return deliverIds(project, args, opts, typed, tokens);
  if (cmd === 'component') return component(project, args);
  if (cmd === 'activate' && !args.length) return ['hb activate needs a release; run hb activate <release-id>, and hb doctor --all names the active and the previous one'];
  if (cmd === 'lane' && args[0]) return lane(project, args, typed, tokens);
  return null;
}
