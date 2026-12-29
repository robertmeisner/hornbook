// What hb says in a folder that is no project yet, shared by hb brief, the `hb task` forwarder and the task script itself.
import fs from 'node:fs';
import { manifestPath, statePath } from './names.mjs';

// None of the files an installation writes exists, so there is nothing to read and no script to run.
export const noHarnessProject = (project) => !fs.existsSync(manifestPath(project))
  && !fs.existsSync(statePath(project, 'active.json')) && !fs.existsSync(statePath(project, 'bin/task.mjs'));

// The install question comes first, where an agent meets hb in a project that has none: the person decides.
const SETUP = 'first ask the person whether this project uses the hb shared on this machine (one update moves every project to a new hb) or keeps its own (npm install --save-dev <the hornbook folder>, run as npx hb; it changes only when this project updates it), and install nothing before the answer; then run hb init (--local-remote if there is no origin), then hb apply --as <host>:<name>';
// migrate writes the people of the old list into roles, so the person runs it as themselves (RECORDING).
const IMPORT = 'a project with its own backlog: a non-empty backlog/ folder is moved aside before hb apply (it is not imported); the person then imports a Markdown task list one time, as themselves, since it writes their names into roles (an agent shows them the line): hb task migrate <file> --stage <ID>=<status> ... --po <po> --coordinator <coordinator> --as human:<name>';

// `hb brief` prints the block; the `hb task` forwarder and the task script print the same route as one line.
export const NO_HARNESS_TEXT = `no harness yet\n  ${SETUP}\n  ${IMPORT}`;
export const NO_HARNESS_LINE = `hb: this project has no harness yet; ${SETUP}; ${IMPORT}`;
