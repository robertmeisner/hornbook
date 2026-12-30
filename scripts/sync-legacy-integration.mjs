// Repository-local helper for the temporary legacy-integration drain (DH-888); it is not part of the shipped package.
//   node scripts/sync-legacy-integration.mjs [--apply] [--unless-retired] [--as <actor>]
// Run from a project checkout. It compares origin's `integration` and `legacyIntegration` heads and prints the plan.
// With --apply --as <actor> it also moves the lagging branch forward by one ordinary push of the leading head, holding the
// target lock of both branches. It writes no ledger state and grants no permission: integration.allow still decides.
// Once legacyRetiredHead is recorded, or a settings read lacks that key as an older release prints it, it stops before
// any comparison or push; with --unless-retired a recorded retirement is a note and exit 0 instead of a stop, so a release
// after-step continues while a plain run keeps the DH-890 refusal. Exit 0 only when the two heads are equal at the end;
// every other stop exits 1.
import { taskScript } from '../src/task-branch.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { pushWorkflowRefs } from '../components/backlog/lib/remotes.mjs';
import { REFUSALS, journals, permission, targetLock, withLock } from '../src/integrate.mjs';
import { laneStatus } from '../src/lane.mjs';
import { git } from '../src/util.mjs';

const MAX_COMPARISONS = 3;
const USAGE = 'usage: node scripts/sync-legacy-integration.mjs [--apply] [--unless-retired] [--as <actor>]';

class Stop extends Error {}
const stop = (message) => { throw new Stop(message); };
const retiredNote = (head) => `note: the legacy branch is retired (legacyRetiredHead is recorded as ${head}); nothing is compared or pushed`;

function parse(argv) {
  const opts = { apply: false, unlessRetired: false, actor: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') opts.apply = true;
    else if (argv[i] === '--unless-retired') opts.unlessRetired = true;
    else if (argv[i] === '--as' && argv[i + 1] && !argv[i + 1].startsWith('-')) opts.actor = argv[++i];
    else stop(`${USAGE}; cannot use ${argv[i]}`);
  }
  if (opts.apply && !opts.actor) stop(`--apply needs --as <actor>; ${USAGE}`);
  return opts;
}

// A ledger read that is never answered from an earlier fetch (HB_FETCH_WINDOW=0). It may refresh refs/remotes/origin/hb/*
// and write FETCH_HEAD; the heads comparison never uses either.
function settings(project, unlessRetired = false) {
  let read;
  try { read = taskScript(project, ['list', '--json'], { env: { ...process.env, HB_FETCH_WINDOW: '0' } }).settings; } catch (e) { stop(`cannot read the ledger settings: ${e.message}`); }
  for (const key of ['integration', 'legacyIntegration']) if (typeof read?.[key] !== 'string' || !read[key]) stop(`${key} is not set in the ledger`);
  // An older active release does not print the key, so a missing key is unreadable, not "not retired": go on and the
  // helper could still move the frozen branch (DH-890).
  if (!Object.hasOwn(read ?? {}, 'legacyRetiredHead')) stop('the ledger settings do not report legacyRetiredHead (an older release); activate a release that carries the retirement reads, then retry');
  if (read.legacyRetiredHead != null && read.legacyRetiredHead !== '') {
    if (unlessRetired) return { retired: read.legacyRetiredHead };
    stop(`the legacy branch is retired (legacyRetiredHead is recorded as ${read.legacyRetiredHead}); the drain, the helper and the mirror rule are over, so nothing is compared or pushed`);
  }
  return { integration: read.integration, legacyIntegration: read.legacyIntegration, legacyRetiredHead: read.legacyRetiredHead ?? null };
}

// Origin's heads of the two branches now, from git ls-remote and never from a cached origin-tracking ref.
function remoteHeads(project, branches) {
  const listed = git(project, 'ls-remote', '--heads', 'origin', ...branches.map((b) => `refs/heads/${b}`));
  if (!listed.ok) stop(`cannot read origin: ${listed.stderr.trim() || `git exited ${listed.status}`}`);
  const found = new Map(listed.stdout.split(/\r?\n/).map((line) => line.split(/\s+/)).filter(([sha, ref]) => /^[0-9a-f]{40,64}$/.test(sha) && ref).map(([sha, ref]) => [ref, sha]));
  return branches.map((b) => found.get(`refs/heads/${b}`) ?? stop(`origin has no ${b}`));
}

// { state: 'equal' } | { state: 'divergent' } | { state: 'forward', lead, lag } where each side is { branch, head }.
// The fetch brings the objects only: --refmap= stores no ref and --no-write-fetch-head leaves FETCH_HEAD alone.
function compare(project, branches) {
  const [a, b] = remoteHeads(project, branches).map((head, i) => ({ branch: branches[i], head }));
  if (a.head === b.head) return { state: 'equal', a, b };
  const fetched = git(project, 'fetch', '--no-tags', '--refmap=', '--no-write-fetch-head', 'origin', ...branches.map((x) => `refs/heads/${x}`));
  if (!fetched.ok) stop(`cannot fetch ${branches.join(' and ')}: ${fetched.stderr.trim() || `git exited ${fetched.status}`}`);
  const ancestor = (x, y) => {
    const r = git(project, 'merge-base', '--is-ancestor', x.head, y.head);
    if (r.status > 1) stop(`cannot test whether ${x.branch} is an ancestor of ${y.branch}: ${r.stderr.trim() || `git exited ${r.status}`}`);
    return r.status === 0;
  };
  if (ancestor(a, b)) return { state: 'forward', lead: b, lag: a, a, b };
  if (ancestor(b, a)) return { state: 'forward', lead: a, lag: b, a, b };
  return { state: 'divergent', a, b };
}

// A landing that has launched or prepared but not finished pins origin's head of its branch, and its finish then refuses
// target-moved for good, so no push goes while one is open for either branch.
// shortcut: the journal test copies finished() in src/integrate.mjs, which is not exported; share it if that file changes.
function openWork(project, branches) {
  const unfinished = journals(project).filter(({ j }) => branches.includes(j.integration) && !(j.phase === 'done' || (j.phase === 'refused' && REFUSALS[j.refusal?.code] === 'final')));
  if (unfinished.length) stop(`an integration for ${unfinished.map(({ j }) => `${j.task} into ${j.integration}`).join(', ')} is unfinished; finish or close it first`);
  const lane = laneStatus(project);
  if (lane.lane && !lane.recorded && branches.includes(lane.integration)) stop(`lane ${lane.lane} for ${lane.integration} is open; land or drop it first`);
}

function advance(project, { lead, lag }, actor, branches) {
  const allowed = permission(project, lag.head, lag.branch, actor);
  if (!allowed.ok) stop(`${actor} may not update ${lag.branch}: ${allowed.reason}`);
  openWork(project, branches);
  const pushed = pushWorkflowRefs(project, routeGit, [], [`${lead.head}:refs/heads/${lag.branch}`]);
  if (!pushed.ok) stop(`push of ${lead.head} to ${lag.branch} failed: ${pushed.err || `git exited ${pushed.status}`}`);
  console.log(`moved ${lag.branch}: ${lag.head} -> ${lead.head}`);
}

// Up to three comparisons; a push follows only the first two, so a run makes at most two.
function drain(project, first, { apply, actor, unlessRetired }) {
  const branches = [first.integration, first.legacyIntegration];
  for (let n = 1; n <= MAX_COMPARISONS; n++) {
    // Apply mode reads the settings again at every comparison, the first included, which runs after both locks are held; plan mode takes no lock and keeps its one read.
    const now = apply ? settings(project, unlessRetired) : first;
    if (now.retired) { console.log(retiredNote(now.retired)); return 0; }
    if (now.integration !== first.integration || now.legacyIntegration !== first.legacyIntegration) {
      stop(`the settings changed during the run: integration ${first.integration} -> ${now.integration}, legacyIntegration ${first.legacyIntegration} -> ${now.legacyIntegration}`);
    }
    const c = compare(project, branches);
    console.log(`comparison ${n} of ${MAX_COMPARISONS}: ${c.a.branch} ${c.a.head}, ${c.b.branch} ${c.b.head}`);
    if (c.state === 'equal') { console.log('plan: equal\nfinal state: equal'); return 0; }
    if (c.state === 'divergent') {
      if (apply) stop(`${c.a.branch} and ${c.b.branch} have diverged; neither is an ancestor of the other`);
      console.log(`plan: divergent; ${c.a.branch} and ${c.b.branch} have diverged and neither is an ancestor of the other\nfinal state: unequal; plan only, nothing was changed`);
      return 1;
    }
    console.log(`plan: fast-forward ${c.lag.branch} from ${c.lag.head} to ${c.lead.head}`);
    if (!apply) { console.log('final state: unequal; plan only, nothing was changed'); return 1; }
    if (n === MAX_COMPARISONS) stop(`the heads are still unequal after comparison ${n}`);
    advance(project, c, actor, branches);
  }
}

function main(argv) {
  try {
    const opts = parse(argv);
    const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
    if (!top.ok) stop('run this from a Git checkout of the project');
    const project = top.stdout.trim();
    const first = settings(project, opts.unlessRetired);
    if (first.retired) { console.log(retiredNote(first.retired)); return 0; }
    // Locks in branch-name order, so two runs never wait for each other in opposite orders.
    const sorted = [first.integration, first.legacyIntegration].sort();
    const run = () => drain(project, first, opts);
    return (opts.apply ? withLock(targetLock(project, sorted[0]), () => withLock(targetLock(project, sorted[1]), run)) : run());
  } catch (e) {
    console.error(`stopped: ${e.message}`);
    console.log('final state: stopped');
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
