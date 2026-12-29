// A command that cannot be meant as typed gets one or two lines with the right command, before any gate, fetch or write
// (DH-3065). hb never runs the command it guesses. The words of `hb task` itself are the task script's
// (components/backlog/task.mjs), because the installed release decides which ones there are.
import fs from 'node:fs';
import path from 'node:path';
import { shellArg } from '../components/backlog/lib/format.mjs';
import { nearest, rightId } from '../components/backlog/lib/nearest.mjs';
import { noHarnessProject } from '../components/backlog/lib/no-harness.mjs';
import { loadManifest, readProjectManifest } from './manifest.mjs';
import { currentWorkflow, workflowFile } from './names.mjs';
import { readActive, releasePath } from './project.mjs';
import { git, readJson } from './util.mjs';

// These work in any folder, so a subfolder of a project is no wrong turn for them.
const ANYWHERE = ['version', 'projects', 'suggestions', 'help', 'trust', 'validate', 'world', 'metrics', 'profile', 'startup', 'slot', 'store', 'probe', 'shape'];
const ANYWHERE_FORMS = ['ui inspect', 'ablate report', 'bench-replay report'];
const anywhere = (cmd, args, opts) => ANYWHERE.includes(cmd) || ANYWHERE_FORMS.includes(`${cmd} ${args[0]}`) || (cmd === 'guide' && args.length)
  || (cmd === 'ui' && opts.remote) || (cmd === 'doctor' && opts.pointer);
const idHere = (project, id) => rightId(id, () => git(project, 'show', 'hb/backlog:config.yml').stdout);
export const LANE_WORDS = ['prep', 'check', 'land', 'status', 'drop', 'split', 'refresh', 'recheck'];
// A run is read or steered by its id: these forms name no workflow. The last line's options go with one of them, and
// hb run says with which.
const NO_WORKFLOW = ['cancel', 'retire', 'park', 'answer', 'wait', 'check', 'recover-launch', 'clear-route-hold', 'resume', 'adopt', 'handoff',
  'digest', 'reconcile', 'close', 'reverify', 'reason', 'release-custody'];

// The project a folder lies in: the nearest folder above it with hb set up, inside the same Git checkout. A repository of
// its own, or a folder outside Git, has none.
function projectAbove(dir) {
  const top = git(dir, 'rev-parse', '--show-toplevel');
  if (!top.ok) return null;
  const root = fs.realpathSync(top.stdout.trim());
  for (let at = fs.realpathSync(dir); at !== root && at !== path.dirname(at);) {
    at = path.dirname(at);
    if (!noHarnessProject(at)) return at;
  }
  return null;
}

function subfolder(project, cmd, typed) {
  if (!fs.existsSync(project) || !noHarnessProject(project)) return null;
  const root = projectAbove(project);
  if (!root) return null;
  // hb task reads the files its line names from the project's folder, so the line names each in full.
  const word = (text, i) => {
    const [, option, file] = /^(--[a-z-]+=)?(.*)$/s.exec(text), full = path.resolve(project, file);
    const named = cmd === 'task' && file && (['--file', '--out'].includes(typed[i - 1]) || /^--(file|out)=/.test(text) || fs.statSync(full, { throwIfNoEntry: false })?.isFile());
    return shellArg(named ? (option ?? '') + full : text);
  };
  return [`this folder lies inside the project ${root}; hb works from its top folder, and nothing was read or written`,
    `next: hb ${typed.map(word).join(' ')} --project ${shellArg(root)}${cmd === 'init' ? '; for a project of its own in this folder, add --project . instead' : ''}`];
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

// The typed command with each task id as the project writes it; `skip` holds the words of a message, which can be long.
const again = (typed, right, skip = []) => `hb ${typed.filter((word) => !skip.includes(word))
  .map((word) => { const [, option, id] = /^(--task=)?(.*)$/s.exec(word); return shellArg((option ?? '') + (right[id] ?? id)); }).join(' ')}`;

function runWorkflow(project, [workflow, ...rest], opts, typed) {
  if (NO_WORKFLOW.some((k) => opts[k] !== undefined)) return null;
  if (!workflow) return ['hb run needs a workflow; to build a task run hb run hornbook-task --task <id> --as <host>:<name>, and to read a run hb run --check <run-id>'];
  const id = idHere(project, opts.task);
  if (id) return [`this project writes the task id ${id}; run ${again(typed, { [opts.task]: id }, rest)}${rest.length ? ' with the same message' : ''}`];
  const folder = path.dirname(path.dirname(workflowFile(project, 'hornbook-task', 'installed')));
  if (currentWorkflow(workflow) !== workflow || !fs.existsSync(folder) || fs.existsSync(workflowFile(project, workflow, 'installed'))) return null;
  const near = nearest(workflow, fs.readdirSync(folder).filter((name) => !name.startsWith('.')));
  return near && [`this project has no workflow '${workflow}', and nothing was started; run hb run ${near} with the same arguments`];
}

function deliverIds(project, args, opts, typed) {
  const as = `--as ${opts.as ?? '<host>:<name>'}`;
  if (!args.length) return opts.batch ? null : [`hb deliver needs a task id; run hb deliver <id> ${as}, and hb task list shows the ids`];
  const right = Object.fromEntries(args.map((id) => [id, idHere(project, id)]).filter(([, id]) => id));
  const [wrong] = Object.values(right);
  return wrong ? [`this project writes the task id ${wrong}; run ${again(typed, right)}${opts.as ? '' : ` ${as}`}`] : null;
}

/** The lines to print in place of the command, or null. `typed` is what followed hb, for the command to repeat. */
export function wrongTurn({ project, cmd, args = [], opts = {}, typed }) {
  if (opts.help || opts.version || !cmd) return null;
  const inside = opts.project === undefined && !anywhere(cmd, args, opts) && subfolder(project, cmd, typed);
  if (inside) return inside;
  if (cmd === 'run') return runWorkflow(project, args, opts, typed);
  if (cmd === 'deliver') return deliverIds(project, args, opts, typed);
  if (cmd === 'component') return component(project, args);
  if (cmd === 'activate' && !args.length) return ['hb activate needs a release; run hb activate <release-id>, and hb doctor --all names the active and the previous one'];
  if (cmd === 'lane' && args[0] && !LANE_WORDS.includes(args[0])) {
    const near = nearest(args[0], LANE_WORDS);
    return near && [`hb lane has no word '${args[0]}'; run hb lane ${[near, ...args.slice(1)].map(shellArg).join(' ')}`];
  }
  return null;
}
