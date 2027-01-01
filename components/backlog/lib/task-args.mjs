import { STATUSES } from './format.mjs';
import { retype, writesIds } from './nearest.mjs';

export function parseTaskArgs(argv, older) {
  const opts = parse(argv, {}, older);
  // Only goals takes --answer and --add-to many times, evidence --file, and interpret --criterion and --answer (paired in order).
  if (opts._[0] === 'evidence') return parse(argv, { file: [] }, older);
  if (opts._[0] === 'interpret') return parse(argv, { criterion: [], answer: [] }, older);
  return opts._[0] === 'goals' ? parse(argv, { answer: [], addTo: [] }, older) : opts;
}

const SWITCHES = new Set(['json', 'noFetch', 'adopt', 'regrill', 'decline', 'dryRun', 'judge', 'short', 'help', 'full', 'noPush', 'clear', 'closed', 'all', 'related', 'drift', 'unlessHeld', 'yes', 'sameTree', 'prospective', 'preflight', 'takeBack']);

// The options as they were typed, for checkTaskArgs; a symbol, so code that lists the keys of opts does not meet it.
const TYPED = Symbol('typed');
// Where the words and the option values stand among the typed ones, for retypeTask: a word under its number, 0 for the
// command, and a value under the key of its option.
const PLACES = Symbol('places');

// `older` reads the words as a task script from before DH-2700 does: no equals sign and no double dash.
function parse(argv, lists, older = false) {
  const opts = { _: [], stage: [], claim: [], image: [], ...lists, [TYPED]: [], [PLACES]: {} };
  const word = (i) => { opts[PLACES][opts._.length] = i; opts._.push(argv[i]); };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--' && !older) { while (++i < argv.length) word(i); break; }
    if (!a.startsWith('--')) { word(i); continue; }
    const eq = older ? -1 : a.indexOf('=');
    const name = eq < 0 ? a : a.slice(0, eq);
    const key = name.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    opts[TYPED].push({ name, key, valued: eq >= 0 });
    // A switch given a value is left unset: checkTaskArgs refuses it, and no reader takes --dry-run=false for a dry run.
    if (SWITCHES.has(key)) { if (eq < 0) opts[key] = true; continue; }
    const value = eq < 0 ? argv[++i] : a.slice(eq + 1);
    if (key === 'confirm' && opts._[0] === 'handover' && (!value || value.startsWith('--'))) throw new Error('handover open needs a token after --confirm. Preview again with --dry-run');
    if (value === undefined) { checkTaskArgs(opts); throw new Error(`${name} needs a value`); }
    if (eq < 0 && typeof value === 'string' && value.startsWith('--')) opts[TYPED].at(-1).missingValue = true;
    opts[PLACES][key] = i;
    if (Array.isArray(opts[key])) opts[key].push(value); else opts[key] = value;
  }
  return opts;
}

// What each command reads: the most words after its name (after its subcommand for optimise, decision and goals), the
// options, and a usage line where the command has one for a wrong word. A command that gets a new option names it here.
const ANY = Infinity;
const DECIDED = 'person words summary source';
export const READS = {
  // setup
  docs: [1, 'commit'], init: [0, 'prefix initialPrefix adopt'], 'role-default': [ANY, `clear channel ${DECIDED}`],
  retarget: [ANY, 'from to expectLedger confirm reason'],
  set: [2, 'channel minRelease'], redact: [0, 'strings yes'], verify: [0, ''], rejoin: [0, 'trustedSource trustedDestination integration confirm'],
  // no word limit: the import line hb brief prints holds a literal ... for further --stage pairs
  migrate: [ANY, 'manifest stage claim po owner coordinator integration date'],
  // editing
  new: [ANY, 'batch sourceTask priority po owner coordinator implementer description ordinal channel'], split: [1, 'run'],
  improvement: [0, 'title body cause run sourceTask judge'], intake: [0, 'events'], lesson: [ANY, 'task sourceTask answers'],
  answer: [1, `question decision ${DECIDED}`], 'goal-fit': [ANY, ''], fixes: [ANY, ''], save: [1, 'channel'], edit: [1, 'file apply expectVersion'], paths: [ANY, ''], 'path-ownership': [ANY, 'prospective'],
  // grooming and review
  record: [2, 'file example role'], 'record-batch': [0, 'file'], findings: [1, 'subject'], 'jev-check': [1, 'for subject image'],
  adjudicate: [1, 'run subject proposal digest artifacts'], 'fast-lane': [1, 'full attest'], 'fast-lane-diff': [1, 'attest digest reason'],
  interpret: [1, 'run question criterion answer done widenScope'], 'recheck-target': [1, 'subject head covered expectVersion'],
  'confirm-recheck': [1, 'run subject target proposal digest artifacts node nodeHost nodeModel'],
  'confirm-tryout': [1, 'run proposal digest setAside nodeHost nodeModel'],
  ready: [1, `channel decline expectVersion unlessHeld ${DECIDED}`], 'scope-change': [1, 'reason regrill channel role'],
  'groom-hold': [1, 'reason clear'], override: [1, 'dependency reason channel role'], groom: [ANY, ''],
  // delivery
  claim: [1, 'on'], next: [0, 'parallel economyPlaces'], heartbeat: [1, ''], release: [1, 'reason'], refresh: [1, 'drift noPush'],
  direct: [ANY, 'range from implementer checks channel repo branch preflight', 'direct <id> --range <base>..<head> --implementer <actor> --checks <file> --channel "<words>" | direct --preflight <id>...'],
  'land-yes': [ANY, 'takeBack reason'], landed: [ANY, 'on commit pr channel sameTree'], pause: [1, 'reason role'], resume: [1, `channel role ${DECIDED}`], 'start-hold': [1, 'reason until clear'], 'still-waits': [1, 'reason'], 'accept-upgrade': [0, 'file'],
  'integration-fence': [0, 'base attempt'], 'integration-check': [1, 'base head batch'], evidence: [1, 'file show'],
  // closing
  close: [ANY, 'kind reason of'], reopen: [ANY, 'channel'], accept: [1, `batch expectVersion expectVerify expectIntegrated channel scope residuals ${DECIDED}`],
  'backfill-acceptance': [0, ''], reject: [1, `to reason channel ${DECIDED}`], handover: [ANY, 'authorization confirm'],
  'appoint-coordinator': [1, 'delegate channel'], delegate: [1, `role delegate channel ${DECIDED}`],
  // reading
  reads: [0, ''], brief: [0, 'short'], start: [0, ''], 'next-step': [ANY, ''], list: [0, 'closed all status'], sizes: [0, 'counts'], report: [0, 'since'],
  show: [1, 'related'], status: [1, ''], who: [0, ''], history: [1, 'task actor', 'history [<id> | --task <id>] [--actor A]'],
  // the optimisation log, decisions and goals; the bare names answer a missing or unknown subcommand
  optimise: [ANY, 'option effect evidence status rule date expectNext reason'], 'optimise add': [0, 'option effect evidence status rule date expectNext'],
  'optimise confirm': [1, 'evidence status effect rule date'], 'optimise archive': [1, 'reason'], 'optimise list': [0, ''],
  decision: [ANY, 'title status task supersedes partlySupersedes replaces context decision consequences'],
  'decision record': [0, 'title status task supersedes partlySupersedes replaces context decision consequences'], 'decision list': [0, ''], 'decision show': [1, ''],
  goals: [ANY, 'answer addTo'], 'goals show': [0, ''], 'goals review': [0, 'answer addTo'],
};
// The options every command reads.
const EVERY = ['as', 'json', 'dryRun', 'noFetch', 'ref', 'now', 'out', 'session', 'model', 'host', 'kind', 'help'];

const names = (...lists) => new Set(lists.flatMap((list) => list.split(', ').flatMap((entry) => {
  const [cmd, keys] = entry.includes(': ') ? entry.split(': ') : ['', entry];
  return keys.split(' ').map((key) => (cmd ? `${cmd} ${key}` : key));
})));
// Each option above is sorted by what it holds (DH-3178). A text somebody types is cleaned before hb compares or saves it
// (cleanTyped in task.mjs); an exact value is kept as it was given: an id, a commit, a digest, a date, a file, a setting, a
// person's own words. `<command>: <option>` sorts the option of one command and goes before the option's name alone. An
// option whose name says little about what it holds is sorted for its command only, so that a new command sorts its own.
const TEXTS = names('reason channel summary source description scope residuals',
  'optimise: option effect evidence rule, decision: title replaces, answer: decision, interpret: answer done, goals: answer');
const EXACT = names('commit prefix initialPrefix from to expectLedger confirm minRelease strings trustedSource trustedDestination integration manifest stage claim',
  'po owner coordinator implementer delegate person words authorization role date batch sourceTask priority ordinal run events task file apply expectVersion',
  'subject proposal digest artifacts image head covered node nodeHost nodeModel dependency on parallel economyPlaces range checks repo branch pr until base attempt',
  'expectVerify expectIntegrated status counts since actor expectNext supersedes partlySupersedes addTo ref now out session model host kind as',
  // Files that hold a text, the question an answer belongs to, and the number of one.
  'improvement: body, decision: context decision consequences, interpret: question criterion widenScope, answer: question',
  'record: example, jev-check: for, fast-lane: attest, fast-lane-diff: attest, confirm-recheck: target, evidence: show, close: of, lesson: answers',
  // Cleaned by the command itself, which saves a private address as <email> (improvement) or reads JSON first (confirm-tryout).
  'improvement: title cause, confirm-tryout: setAside');

// Whether this option of the command holds a text somebody typed.
export const isTypedText = (cmd, key) => TEXTS.has(`${cmd} ${key}`) || (TEXTS.has(key) && !EXACT.has(`${cmd} ${key}`));

// The options no list sorts, as `<command> --<option>`: none, or the next text reaches the ledger uncleaned.
export function unsortedOptions(reads = READS) {
  const sorted = (cmd, key) => SWITCHES.has(key) || [TEXTS, EXACT].some((set) => set.has(key) || set.has(`${cmd} ${key}`));
  return Object.entries(reads).flatMap(([name, [, own]]) => [...own.split(' ').filter(Boolean), ...EVERY]
    .filter((key) => !sorted(name.split(' ')[0], key)).map((key) => `${name} ${flags([key])}`));
}

export const flags = (keys) => keys.map((key) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`).join(', ');

const TASK_ID = /^[A-Z][A-Z0-9]*-\d+(\.\d+)*$/;
// What to type instead of a word too many, where there is a way (DH-2857); '' elsewhere.
function wayOn(name, most, words) {
  const stage = words[0].toUpperCase();
  if (name === 'list') return `; for one stage run hb task list --status ${[...STATUSES, 'CLOSED'].includes(stage) ? stage : '<stage>'}`;
  return most === 1 && words.every((word) => TASK_ID.test(word)) ? `; run hb task ${name} once for each task` : '';
}

// evidence keeps its files with every task named (DH-3186); it lists and prints those of one.
const severalTasks = (cmd, opts) => cmd === 'evidence' && opts[TYPED].some((o) => o.key === 'file');

// Refuses the first option or word the command does not read. A name that is no command has no row and is left to its caller.
export function checkTaskArgs(opts) {
  const [cmd, sub] = opts._;
  const group = Object.hasOwn(READS, `${cmd} ${sub}`);
  const name = group ? `${cmd} ${sub}` : cmd;
  if (!Object.hasOwn(READS, name ?? '')) return;
  const [limit, own, usage] = READS[name];
  const keys = own.split(' ').filter(Boolean);
  const refuse = (text) => { throw new Error(`${text}; nothing was written${usage ? `; usage: ${usage}` : ''}`); };
  for (const o of opts[TYPED]) {
    if (!keys.includes(o.key) && !EVERY.includes(o.key)) {
      refuse(`${name} has no option ${o.name}; it takes ${keys.length ? `${flags(keys)} and, as every command, ` : ''}${flags(EVERY.filter((key) => !keys.includes(key)))}; a text that begins with dashes goes after a separate --`);
    }
    if (o.valued && SWITCHES.has(o.key)) refuse(`${o.name} is a switch and takes no value`);
    if (cmd === 'retarget' && o.missingValue) refuse(`${o.name} needs a value before the next option`);
  }
  const words = opts._.slice(group ? 2 : 1);
  const most = severalTasks(name, opts) ? ANY : limit;
  if (words.length > most) refuse(`${name} takes ${['no word', 'one word', 'two words'][most]} after its name, so it does not read ${words.slice(most).join(' ')}${wayOn(name, most, words)}`);
}

// The commands that work on the one task named first; without a usage line of their own they would look for a task
// `undefined`. The words of the others may be free text, a file or nothing.
const FIRST_ID = new Set(['save', 'findings', 'fast-lane', 'fast-lane-diff', 'claim', 'heartbeat', 'pause', 'resume', 'accept', 'scope-change', 'delegate', 'override', 'show', 'status']);

// The option that names a task: a dependency of the first one, or the task a lesson is for.
const TASK_OPTION = { claim: 'on', override: 'dependency', lesson: 'task' };

// The command to type instead: `typed` with a new text for some words, by number, and option values, by key (PLACES).
export const retypeTask = (opts, typed, change) => `hb task ${retype(typed, Object.fromEntries(Object.entries(change).map(([key, text]) => [opts[PLACES][key], text])))}`;

// Whether these words only ask for the help; a --help that is the value of another option does not.
export function asksHelp(args) {
  try { const opts = parseTaskArgs(args); return Boolean(opts.help) || opts._[0] === 'help'; } catch { return false; }
}

// Refuses a missing task id, and one in the wrong case with the command that works, before a task is read (DH-3065). A
// batch names its tasks in its file. `right` gives the id as the project writes it (rightId in nearest.mjs), or null;
// `typed` are all words after hb task, so that the corrected command keeps every option (DH-3072).
export function checkTaskId([cmd, id, ...more], opts, right, typed) {
  if (id === undefined && opts.batch === undefined && FIRST_ID.has(cmd)) throw new Error(`${cmd} needs a task id: hb task ${cmd} <id>; hb task list shows the ids`);
  const ids = {};
  if (Object.hasOwn(READS, cmd) && READS[cmd][0] === 1) ids[1] = right(id);
  if (severalTasks(cmd, opts)) more.forEach((other, i) => { ids[i + 2] = right(other); });
  if (Object.hasOwn(TASK_OPTION, cmd)) ids[TASK_OPTION[cmd]] = right(opts[TASK_OPTION[cmd]]);
  const wrong = Object.entries(ids).filter(([, as]) => as);
  if (wrong.length) throw new Error(`${writesIds(wrong.map(([, as]) => as))}; run ${retypeTask(opts, typed, Object.fromEntries(wrong))}`);
}

const LEDGER_WRITES = new Set([
  'accept', 'accept-upgrade', 'adjudicate', 'answer', 'appoint-coordinator', 'backfill-acceptance', 'claim', 'close', 'confirm-recheck', 'confirm-tryout',
  'delegate', 'direct', 'edit', 'fast-lane', 'fixes', 'goal-fit', 'handover', 'heartbeat', 'improvement', 'intake', 'interpret',
  'land-yes', 'landed', 'lesson', 'migrate', 'new', 'override', 'paths', 'pause', 'ready', 'record-batch', 'reject',
  'release', 'reopen', 'resume', 'role-default', 'save', 'scope-change', 'set', 'split',
]);

// The host also forwards to older pinned task scripts, so do not rely on their write guards, and count a call that only
// they would read as a write: they take the word after --task=APP-1 as its value, a --dry-run included.
export const taskWritesWorkflowRefs = (args) => writes(args, false) || writes(args, true);

function writes(args, older) {
  let opts;
  try { opts = parseTaskArgs(args, older); } catch { return false; }
  const [cmd, sub] = opts._;
  if (opts.help || opts.dryRun) return false;
  if (cmd === 'retarget') return !older && opts.confirm !== undefined;
  if (cmd === 'rejoin') return opts.confirm !== undefined;
  if (cmd === 'init') return !opts.adopt || opts.prefix !== undefined;
  if (cmd === 'refresh') return !opts.noPush;
  // A script from before --preflight never records without --checks.
  if (cmd === 'direct' && opts.preflight) return opts.checks !== undefined;
  if (cmd === 'next') return opts.parallel === undefined;
  if (cmd === 'record') return opts.example === undefined;
  if (cmd === 'fast-lane-diff') return opts.attest !== undefined || opts.digest !== undefined;
  if (cmd === 'optimise') return sub === 'add' || sub === 'confirm' || sub === 'archive';
  if (cmd === 'decision') return sub === 'record';
  if (cmd === 'docs') return sub === 'refresh';
  if (cmd === 'goals') return sub === 'review';
  if (cmd === 'evidence') return opts.file.length > 0;
  if (cmd === 'redact') return !!opts.yes;
  return LEDGER_WRITES.has(cmd);
}
