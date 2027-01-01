// Two gates every hb command passes in a project, in this order. Gate 1: the project's active release against the hb
// that runs. A project behind this hb keeps working on its active release and gets an update notice. An older hb or
// a checkout behind an integration-branch release made by this hb refuses every command but the way out.
// Gate 2 checks whether the agent session ran `hb start` on this hb and this release. An unoriented session can read
// with a notice, and writes refuse. Both gates use local files and Git refs.
import fs from 'node:fs';
import path from 'node:path';
import tty from 'node:tty';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
import { taskWritesWorkflowRefs } from '../components/backlog/lib/task-args.mjs';
import { agentSession, testRun, workflowStep } from './agent-session.mjs';
export { agentSession, cutOffFromChat, personNameRefusal, workflowStep } from './agent-session.mjs';
import { hbId, releaseOrder } from './changes.mjs';
import { unknownWhy } from './identity.mjs';
import { GUIDE_DIR, guideBody } from './guide.mjs';
import { bashQuote, powershellQuote } from '../components/backlog/lib/git-objects.mjs';
import { localGit, releaseTarget, runRoute, verifyTarget } from './release-target.mjs';
import { git, sha256, storeDir, writeJsonAtomic } from './util.mjs';
import { showState, STATE_DIRS, stateRel, manifestName, OLD_WORKFLOW_LAYOUT, WORKFLOW_LAYOUT, workflowLayout, workflowMigration } from './names.mjs';
import { printedArg, releasePath, sharedUpdate } from './project.mjs';
import { ownCheckout, sourceCheckout } from './source-release.mjs';

// The project's identity for marks and the pseudo-session: its git common dir, the same for every worktree.
export const projectKey = (project) => path.resolve(commonDir(project) ?? project);

// --- gate 1: the project's release against this hb ---

// The way out of gate 1: the commands that bring the project up to date, or only read where it stands. diff and
// validate look at release folders an update brings (build, validate, activate is the update by hand); neither writes
// the project. hb tools --validation-only fills hb's own store for hb validate --domain.
const WAY_OUT = new Set(['apply', 'upgrade', 'release', 'install', 'activate', 'rollback', 'build', 'validate', 'diff', 'sync', 'doctor', 'changes', 'help', 'version', 'projects', 'suggestions', 'start']);
// Those of them that make a release of the hb that runs. In an hb source checkout another hb writes nothing anyway: there
// the command itself refuses and names the checkout's own hb (refuseShared).
const MAKES_RELEASE = new Set(['build', 'apply', 'upgrade', 'release']);
const makesRelease = (project, cmd, opts) => MAKES_RELEASE.has(cmd) && !opts.help && !opts.version && (!sourceCheckout(project) || ownCheckout(project));
// hb run forms that act on a run that exists: finishing or cancelling a run is what unblocks an update, and a run
// finishes on the release it started on.
const RUN_FLAGS = ['wait', 'check', 'cancel', 'resume', 'adopt', 'recover-launch', 'retire'];
const onRun = (cmd, opts) => cmd === 'run' && RUN_FLAGS.some((k) => opts[k] !== undefined);
export const wayOut = (cmd, args = [], opts = {}) => WAY_OUT.has(cmd) || !!opts.help || !!opts.version
  || (cmd === 'task' && (!args[0] || args[0] === 'help')) || (cmd === 'tools' && !!opts['validation-only']) || onRun(cmd, opts);
const startsRun = (cmd, opts) => (cmd === 'run' && !onRun(cmd, opts)) || cmd === 'deliver' || cmd === 'pump';

// A person's one override of gate 1, for when the update itself is what fails: exactly 1, printed and recorded.
export const PASS_VAR = 'HB_PASS_OLD_RELEASE';

// The override's record, in the clone's machine-local state: the file, or null when it cannot be written.
export function recordOverride(project, row) {
  const file = path.join(commonDir(project) ?? path.join(project, '.git'), 'hb-overrides.jsonl');
  try { fs.appendFileSync(file, `${JSON.stringify(row)}\n`); return file; } catch { return null; }
}

// The branch the project integrates on: the run's, else the branch of its main worktree (the first worktree git lists).
export function integrationBranch(project, env = process.env) {
  if (env.HB_INTEGRATION_BRANCH) return env.HB_INTEGRATION_BRANCH;
  const list = git(project, 'worktree', 'list', '--porcelain');
  return list.ok ? /^branch refs\/heads\/(.+)$/m.exec(list.stdout.split(/\n\s*\n/)[0])?.[1] ?? null : null;
}

// The project's release on that branch, from the local branch and from the route's tracking ref as of the last fetch
// (origin's by default; nothing is fetched): [{ name, ref, commit, release, builder, activatedBy, contained, fetched }].
// contained: this checkout has that commit. route null: the local branch alone.
export function upstreamReleases(project, branch, route = originRoute) {
  if (!branch) return [];
  const read = localGit(project);
  const out = [];
  const files = STATE_DIRS.map((dir) => `${dir}/active.json`);
  for (const [ref, name, fetched] of [[`refs/heads/${branch}`, branch, false], ...(route ? [[route.ref(branch), `${route.alias}/${branch}`, true]] : [])]) {
    const unavailable = () => new Error(`cannot read activation from ${name}; make its Git objects available locally and retry; nothing was written`);
    const tree = read('ls-tree', '--full-tree', ref, '--', ...files);
    if (!tree.ok) {
      if (read('show-ref', '--verify', '--quiet', ref).status === 1) continue;
      throw unavailable();
    }
    // A path in the tree can still name an object that a partial clone has never downloaded.
    const entries = new Map(tree.stdout.trimEnd().split('\n').filter(Boolean).map((line) => {
      const [object, file] = line.split('\t');
      return [file, object.split(' ').at(-1)];
    }));
    const blob = files.map((file) => entries.get(file)).find(Boolean);
    if (!blob) continue;
    const shown = read('cat-file', 'blob', blob);
    if (!shown.ok) throw unavailable();
    let a = null;
    try { a = shown.ok ? JSON.parse(shown.stdout) : null; } catch { a = null; }
    if (!a?.release) continue;
    const commit = read('rev-parse', '--short', ref).stdout.trim();
    out.push({ name, ref, commit, release: a.release, builder: a.builder ?? null, activatedBy: a.activatedBy ?? null, fetched, contained: read('merge-base', '--is-ancestor', ref, 'HEAD').ok });
  }
  return out;
}

// The launch's behind check (DH-2420): the integration branch, locally and at the route's tracking ref, against this
// checkout's active release. behind: the first of them holding another release this checkout lacks, made by this hb
// or an older one, else null; line: the preflight's line for the ref it compared, or null when it compared none.
export function integrationRelease(project, branch, release, me, route = originRoute) {
  const upstream = upstreamReleases(project, branch, route);
  const newer = upstream.find((u) => !u.contained && u.release !== release && releaseOrder(me, u) !== 'newer');
  if (newer) {
    const why = `this checkout is behind ${newer.name}; it holds release ${release ?? 'none'}, ${newer.name} holds ${newer.release} at ${newer.commit}, which this checkout lacks; bring it up to date and retry`;
    return { behind: why, line: `unmet: integration release: ${why}` };
  }
  const shown = upstream.find((u) => u.fetched) ?? upstream[0];
  return { behind: null, line: shown ? `integration release: this checkout holds ${release ?? 'none'} and is not behind ${shown.name} (${shown.release} at ${shown.commit})` : null };
}

// The release this hb made on the integration branch that this checkout lacks, looked for on the local branch and on
// the project's workflow route. The release gate, hb doctor and a pump's hand-over all ask here, so they agree where
// the route can be verified (DH-3195). route null: the local branch alone. With no route given it is looked up here; when
// that fails, its error is thrown only after the local branch held no such release either (DH-3200).
export function pendingIntegrationRelease(project, branch, release, me, route) {
  let unverified;
  if (route === undefined) {
    try { route = runRoute(project); } catch (e) { route = null; unverified = e; }
  }
  const pending = upstreamReleases(project, branch, route).find((upstream) =>
    !upstream.contained && upstream.release !== release && releaseOrder(me, upstream) === 'same');
  if (!pending && unverified) throw unverified;
  return pending;
}

// The checkout gate and a new task may read different refs.
export function checkoutMerge({ ref, commit }) {
  return `git merge ${bashQuote(ref) === powershellQuote(ref) ? bashQuote(ref) : commit}`;
}

function taskBase(project) {
  const target = releaseTarget(project);
  if (!target.name) return `${target.unavailable}; ${verifyTarget(target)}`;
  return `default tasks use ${target.name} (cached${target.release ? ', release ' + target.release : ''})` +
    (target.unavailable ? `, ${target.unavailable}; ${verifyTarget(target)}` : '');
}

function upstreamHasCurrentWorkflows(project, target) {
  const read = localGit(project);
  const shown = showState((spec) => read('show', spec), target.ref, 'ledger.json');
  if (!shown.ok) return false;
  try {
    const ledger = JSON.parse(shown.stdout);
    return ledger?.release === target.release && Object.keys({ ...ledger.files, ...ledger.preexisting })
      .some((file) => file.startsWith(`${WORKFLOW_LAYOUT.installed}/`));
  } catch { return false; }
}

// Who runs the update: the coordinator the local backlog checkout names (the default of new tasks, else the open tasks).
export function coordinatorOf(project) {
  const dir = path.join(project, 'backlog');
  try {
    const defaults = /^role_defaults:\r?\n((?:[ \t]+.*(?:\r?\n)?)*)/m.exec(fs.readFileSync(path.join(dir, 'config.yml'), 'utf8'))?.[1] ?? '';
    const named = /^\s+coordinator:\s*['"]?([^'"\s]+)/m.exec(defaults)?.[1];
    if (named) return named;
  } catch { /* no checkout here */ }
  try {
    const names = new Set();
    for (const f of fs.readdirSync(path.join(dir, 'tasks')).filter((n) => n.endsWith('.md')).slice(0, 500)) {
      const m = /^coordinator:\s*['"]?([^'"\s]+)/m.exec(fs.readFileSync(path.join(dir, 'tasks', f), 'utf8'));
      if (m) names.add(m[1]);
    }
    return [...names].slice(0, 3).join(', ') || null;
  } catch { return null; }
}

// A refused session cannot use hb guide for the release's short guide: it reads the installed copy directly, without updating it. The
// pages come from the hb that is called, so hb guide <page> prints them here too.
function localGuideAdvice(project, release) {
  const pages = 'hb guide <page> prints a page of the user guide of the hb you called';
  const candidates = ['.claude/skills/hb-guide/SKILL.md', '.agents/skills/hb-guide/SKILL.md'];
  if (/^[\w+-][\w.+-]*$/.test(release)) candidates.unshift(stateRel(project, `releases/${release}/${GUIDE_DIR}SKILL.md`));
  for (const rel of candidates) {
    try {
      const file = path.join(project, rel);
      if (fs.statSync(file).isFile() && guideBody(fs.readFileSync(file, 'utf8')).trim()) {
        return `local guide for active ${release}: ${rel}; read this installed copy in full and follow applicable references; it is not authenticated historical change evidence; ${pages}`;
      }
    } catch { /* try the other installed surface, without changing or rebuilding anything */ }
  }
  return `local guide for active ${release} is missing, empty or unreadable; keep the supported update and start sequence above; ${pages}`;
}

// Exclusive creation lets only one concurrent command claim the notice.
function alreadyToldBehind(key, me, release, env) {
  try {
    const dir = path.join(storeDir(env), 'release-notices');
    const file = path.join(dir, sha256(JSON.stringify([fs.realpathSync(key), me.version, me.source ?? me.fingerprint, release])));
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(file, '', { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST' || !fs.lstatSync(file).isFile()) return false;
      fs.accessSync(file, fs.constants.R_OK);
      return true;
    }
  } catch { /* Show the notice when the record is unavailable. */ }
  return false;
}

// Gate 1. Only 'ahead' and 'branch' reject a known release mismatch. 'behind' passes with an update notice
// ('landing' preserves the checked lane's host route). 'unknown' still prints a notice and runs. A person's
// PASS_VAR=1 override needs a terminal and is printed and recorded when bypassing a refusal.
export function releaseGate({ project, active, cmd, args = [], opts = {}, me, env = process.env, as, origin = () => null, agent = () => null,
  terminal = () => tty.isatty(0) || tty.isatty(1), record = (row) => recordOverride(project, row), writeFree = false }) {
  if (!active?.release) return { state: 'exempt', lines: [] };
  const step = workflowStep(project, env);
  const pass = env[PASS_VAR];
  if (pass !== undefined) {
    const why = writeFree ? `${PASS_VAR} cannot be used with hb ${cmd}`
      : pass !== '1' ? `${PASS_VAR} takes exactly 1` : step ? `${PASS_VAR} cannot be used inside a workflow run` : startsRun(cmd, opts) ? `${PASS_VAR} cannot be used with a command that starts a run (its steps would inherit it)`
      : agent() ? `${PASS_VAR} is a person's override; this command comes from an agent session`
        : !terminal() ? `${PASS_VAR} is a person's override and needs a terminal; this command has none (a person runs it in an interactive shell)` : null;
    if (why) return { state: 'refused', refuse: true, lines: [`hb: ${why}; nothing was written`] };
  }
  // A bounded step runs on the release its run started on.
  if (step) return { state: 'exempt', lines: [] };
  // A guide page is this hb's own text, so it passes; hb guide without one prints the release's.
  const out = wayOut(cmd, args, opts) || (cmd === 'guide' && args.length > 0) ? { state: 'way-out', lines: [] } : null;
  // Let agents orient before consuming the notice on their next command.
  if (out && cmd === 'start' && agent()) return out;
  const order = releaseOrder(me, active);
  // With an older hb the commands that make a release are no way out: they would put its old version over the newer one.
  if (out && order !== 'newer' && !(order === 'older' && makesRelease(project, cmd, opts))) return out;
  if (order === 'same') return { state: 'current', lines: [] };
  const rel = active.release;
  if (order === 'unknown') {
    return { state: 'unknown', lines: [!me?.version
      ? `hb: this hb has no readable version (no package.json beside its bin/), so hb cannot tell whether this project's release ${rel} is older than it; nothing is refused`
      : active.builder?.version
        ? `hb: this project's release ${rel} was built by hb ${hbId(active.builder)} and this hb is ${hbId(me)}: ${unknownWhy(me, active.builder)}, so hb cannot tell which is newer; nothing is refused (hb doctor --all shows the versions)`
        : `hb: this project's release ${rel} does not record which hb built it, so hb cannot tell whether it is older than this hb ${hbId(me)}; nothing is refused (hb upgrade --bump patch records it)`] };
  }
  const you = as || env.HB_ACTOR || '<host>:<name>';
  const head = `hb: this project's harness is release ${rel}, built by hb ${hbId(active.builder)}; the hb you called is ${hbId(me)}`;
  let state, lines;
  if (order === 'older') {
    const o = origin() ?? {};
    let how, who;
    let restart = `hb start --as ${you}`;
    if (o.kind === 'path') {
      const entry = path.join(o.path, 'bin', 'hb.mjs');
      const tag = String(active.builder.version);
      const commands = (apostrophe) => {
        const quote = (value) => `'${value.replaceAll("'", apostrophe)}'`;
        const folder = quote(o.path);
        const hb = `node ${quote(entry)}`;
        return {
          how: `git -C ${folder} fetch --tags, then git -C ${folder} checkout ${quote(tag)} (or a newer version tag). Check with ${hb} --version`,
          restart: `${hb} start --as ${you}`,
        };
      };
      ({ how, restart } = commands("'\\''"));
      if (process.platform === 'win32' && (o.path.includes("'") || tag.includes("'"))) {
        const powershell = commands("''");
        how = `In Git Bash, ${how}. In PowerShell, ${powershell.how}`;
        restart = `in Git Bash, ${restart}, or in PowerShell, ${powershell.restart}`;
      }
      who = `whoever keeps the clone at ${o.path}`;
    } else if (o.chosen === 'project') {
      how = `in the project, npm install --save-dev <the newer hornbook folder, or git+<its URL>#<commit>> moves its pin (package.json: hornbook ${o.pinned}), then run hb as npx hb`;
      who = 'whoever changes this project, since its package.json pins hb';
    } else {
      how = `${o.path && fs.existsSync(path.join(o.path, '.git')) ? sharedUpdate(o.path, active.builder.version) : `npm install -g ${o.path ? printedArg(o.path) : '<the newer hornbook folder>'}`}; hb --version checks it`;
      who = 'the person who installed hb on this machine (a central install changes the machine: ask them)';
    }
    state = 'ahead';
    lines = [head, `hb: this hb is older than the hb that built the release, so it does not know the release's skills, workflows and task script: nothing runs until hb itself is updated; nothing was written. The update: ${how}`,
      `hb: who: ${who}; then ${restart}`];
  } else {
    const branch = integrationBranch(project, env);
    // Only a release this very hb built or activated is the way forward for this checkout; anything else is behind too.
    // Without a verified route only the local integration branch is compared, and when it holds no such release the usual
    // notice follows; each command that needs the route refuses by itself (DH-3195, DH-3200).
    let route = null, newer;
    try { route = runRoute(project); } catch { /* the local branch alone */ }
    try { newer = pendingIntegrationRelease(project, branch, rel, me, route); }
    catch (e) { return out ?? { state: 'refused', refuse: true, lines: [`hb: ${e.message}`] }; }
    if (newer) {
      if (out) return out;
      state = 'branch';
      lines = [`hb: this checkout is at release ${rel}, built by hb ${hbId(active.builder)}; the hb you called is ${hbId(me)}; checkout check found release ${newer.release} on ${newer.name}${newer.fetched ? ' (as of the last fetch)' : ''}; ${taskBase(project)}`,
        `hb: this checkout needs ${newer.release} from ${newer.name} to pass that check. Nothing was written. Confirm the checkout update with the coordinator before running ${checkoutMerge(newer)} (do not build or activate a release here: that would make a second release)`,
        `hb: who: whoever works on this branch (on a task branch, its claimant); then hb start --as ${you}`];
    } else {
      state = out?.state ?? (cmd === 'lane' && args[0] === 'land' ? 'landing' : 'behind');
      const key = projectKey(project);
      // The next-step remedy stays available after the once-per-release notice.
      const id = /^[\w-]+-\d+$/.test(args[1]) ? args[1] : '<id>';
      const recovery = cmd === 'task' && args[0] === 'next-step' && !opts.help && !opts.json && !args.includes('--json')
        ? [`hb: If a role seems missing after handover, compare meta with roles.<role>.holder in hb task show ${id} --json and the gates in hb task status ${id} --json. If the holder is present, keep the original fields and run hb doctor. An older installed task script (READY) or retained host or workflow (grooming) may check saved names. Ask the coordinator to verify the task base and run hb upgrade --bump patch with a fixed builder from the main checkout, then recheck before retrying.`]
        : [];
      if (!writeFree && (agent() || terminal()) && alreadyToldBehind(key, me, rel, env)) return { state, lines: recovery };
      const holder = coordinatorOf(project);
      lines = [head, `hb: a newer hb is available. The project keeps working on its active release. The checkout check uses ${branch ?? 'no branch'}; ${taskBase(project)}. The project's coordinator${holder ? ` (${holder})` : ''} should verify that target before planning hb upgrade --bump patch.`, ...recovery];
    }
    const cutover = !newer || upstreamHasCurrentWorkflows(project, newer);
    let oldLayout;
    try {
      oldLayout = cutover && (workflowLayout(releasePath(project, rel)) === OLD_WORKFLOW_LAYOUT || workflowLayout(project, 'installed') === OLD_WORKFLOW_LAYOUT);
    } catch (e) {
      if (!out) throw e;
    }
    if (oldLayout) {
      const migration = workflowMigration(manifestName(project));
      if (newer) migration[migration.length - 1] = `Follow the merge step above to bring in the new release. Update project-owned references on this branch before retrying.`;
      lines.push(...migration);
    }
    if (!newer) return { state, lines };
  }
  lines[2] += `. Before updating, ${localGuideAdvice(project, rel)}.`;
  if (pass !== '1') return { state, refuse: true, lines };
  const where = record({ at: new Date().toISOString(), command: [cmd, ...args].join(' '), hb: hbId(me), release: rel, state });
  if (!where) return { state: 'refused', refuse: true, lines: [`hb: ${PASS_VAR} is used only when it can be recorded, and its record could not be written; nothing was written`, ...lines] };
  return { state: 'passed', lines: [`hb: ${PASS_VAR}=1 passes this one command although the project is not up to date; recorded in ${where}:`, ...lines.map((l) => `  ${l}`)] };
}

// --- gate 2: orientation per agent session ---

const dirOf = (env) => path.join(storeDir(env), 'sessions');
const fileOf = (session, project, env) => path.join(dirOf(env), session.chat ? `chat-${session.chat}.json` : session.pseudo ? `pseudo-${sha256(projectKey(project)).slice(0, 24)}.json` : `${session.pid}-${session.start}.json`);

// Whether hb start can mark this session: a found one, or a chat known by its id where there is no process table.
export const markable = (session) => !!session && (!session.unknown || !!session.chat);

// The session's record: per project (its git common dir), each release it ran hb start on, with that hb:
// { projects: { <key>: { <release>: { hb, actor, at } } } }. A session can work in several checkouts of one project at
// different releases (a subagent shares its parent's session), so each pair is kept and none overwrites another.
export function readSession(session, project, env = process.env) {
  try { return JSON.parse(fs.readFileSync(fileOf(session, project, env), 'utf8')); } catch { return { projects: {} }; }
}

// The pair this session marked last in the project, as { release, hb, actor, at }; null when it marked none.
export function lastMark(record, project) {
  const [release, mark] = Object.entries(record.projects?.[projectKey(project)] ?? {}).sort((a, b) => String(b[1]?.at).localeCompare(String(a[1]?.at)))[0] ?? [];
  return release ? { release, ...mark } : null;
}

// hb start marks the session oriented on this project, this hb and this release; records of gone sessions are removed
// on the way. Returns { before, error }: before is the pair marked last; an unwritable hb home is reported, never thrown.
export function markOriented(session, { project, hb, release, actor, env = process.env, now = new Date().toISOString() }) {
  try {
    const record = readSession(session, project, env);
    const before = lastMark(record, project);
    const key = projectKey(project);
    record.projects = { ...record.projects, [key]: { ...record.projects?.[key], [release]: { hb, actor: actor ?? null, at: now } } };
    fs.mkdirSync(dirOf(env), { recursive: true });
    writeJsonAtomic(fileOf(session, project, env), record);
    if (session.chat) sweepChats(env, Date.parse(now));
    else sweep(env);
    return { before, error: null };
  } catch (e) { return { before: null, error: e.message.split('\n')[0] }; }
}

// A summarised or cleared context forgets what hb start put in it: the session's marks go, every pair of every project.
export function clearSession(session, env = process.env) {
  try { fs.rmSync(path.join(dirOf(env), `${session.pid}-${session.start}.json`), { force: true }); } catch { /* nothing to clear */ }
}

// Whether a mark can be written here; where it cannot, a refusal could never be lifted, so the notice is said instead.
function recordable(env) {
  try { fs.mkdirSync(dirOf(env), { recursive: true }); fs.accessSync(dirOf(env), fs.constants.W_OK); return true; } catch { return false; }
}

const procRoot = (env) => (testRun(env) && env.HB_PROC_ROOT) || '/proc';

// Whether process pid still runs with this start time (a reused pid has another); false when the table cannot be read.
function alive(pid, start, env) {
  try { const stat = fs.readFileSync(path.join(procRoot(env), String(pid), 'stat'), 'utf8'); return stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19] === String(start); } catch { return false; }
}

// Removes the records of sessions whose process is gone or was replaced (another start time on the same pid).
function sweep(env) {
  if (!fs.existsSync(procRoot(env))) return;
  let names = [];
  try { names = fs.readdirSync(dirOf(env)); } catch { return; }
  for (const name of names) {
    const m = /^(\d+)-(\d+)\.json$/.exec(name);
    if (!m) continue;
    if (!alive(m[1], m[2], env)) try { fs.rmSync(path.join(dirOf(env), name), { force: true }); } catch { /* another sweep took it */ }
  }
}

// Nothing shows when a chat known by its id ends, so its record goes 30 days after its last hb start.
function sweepChats(env, now) {
  for (const name of fs.readdirSync(dirOf(env)).filter((n) => /^chat-[0-9a-f]+\.json$/.test(n))) {
    const file = path.join(dirOf(env), name);
    try { if (now - fs.statSync(file).mtimeMs > 30 * 24 * 3600 * 1000) fs.rmSync(file, { force: true }); } catch { /* another sweep took it */ }
  }
}

// DH-2272: the first live agent session, as `<pid>:<start>`, whose own record holds an hb start mark of `actor` on this
// project, release and hb, made no earlier than `activated` (null: any time, as orientation() takes it); else null.
// Reads only; the pseudo record is never counted, since hb start copies every session's mark into it and nothing ends it.
export function actorOriented({ project, release, hb, actor, activated = null, env = process.env }) {
  if (!actor) return null;
  for (const session of liveRecords(env)) {
    const mark = readSession(session, project, env).projects?.[projectKey(project)]?.[release];
    if (mark?.hb === hb && mark.actor === actor && !(activated && String(mark.at ?? '') < activated)) return `${session.pid}:${session.start}`;
  }
  return null;
}

// The `<pid>-<start>` records whose process still runs with that start time, as [{ pid, start }]; the pseudo record is no
// process's. Empty where the records or the process table cannot be read.
function liveRecords(env) {
  let names = [];
  try { names = fs.readdirSync(dirOf(env)).sort(); } catch { return []; }
  return names.map((name) => /^(\d+)-(\d+)\.json$/.exec(name)).filter((m) => m && alive(m[1], m[2], env))
    .map((m) => ({ pid: Number(m[1]), start: m[2] }));
}

// DH-2273: the other live agent sessions whose record holds an hb start mark of `actor` on this project, as
// [{ pid, actor, folder, at }]: folder is the process's current directory (null when it cannot be read), at its newest such
// mark. Reads only. `own` ({ pid, start }) is the caller's session and is left out; a caller without one (a person at a
// terminal, a script) gets every live session of the actor.
export function liveSessions({ project, actor, own = null, env = process.env }) {
  if (!actor) return [];
  const key = projectKey(project);
  const out = [];
  for (const session of liveRecords(env)) {
    if (own?.pid === session.pid && String(own.start) === session.start) continue;
    const marks = Object.values(readSession(session, project, env).projects?.[key] ?? {}).filter((m) => m?.actor === actor);
    if (!marks.length) continue;
    let folder = null;
    try { folder = fs.readlinkSync(path.join(procRoot(env), String(session.pid), 'cwd')); } catch { /* another user's process, or gone */ }
    out.push({ pid: session.pid, actor, folder, at: marks.map((m) => String(m.at ?? '')).sort().at(-1) || null });
  }
  return out;
}

// The lines hb start and hb brief print for liveSessions' answer: one per session, then how to hand over; none for none.
export function liveSessionLines(sessions) {
  if (!sessions?.length) return [];
  return [...sessions.map((s) => `another live agent session acts as ${s.actor} on this project: process ${s.pid}, ${s.folder ? `folder ${s.folder}` : 'folder unknown'}, hb start at ${s.at ?? 'unknown'}`),
    'to hand over: ask the person which chat goes on; the other chat writes nothing more and stops the watches it started'];
}

// Commands that only read, and the run forms that wait for, check or cancel a run: they run unoriented, after the
// notice. Every other command writes and refuses, among them a check that confirms a proposal (--digest), settles or
// closes an integration (--reconcile, --close), and the forms that resume, adopt or recover a run: hb start, which
// orients the session, is always allowed. Except for listener changes, hb events counts as a read: it writes only its consumer's own bookmark.
// hb monitor status reads too (DH-1610); hb monitor start and stop write.
const READS = new Set(['brief', 'watch', 'events', 'start', 'report', 'doctor', 'guide', 'help', 'version', 'diff', 'extract', 'validate', 'outdated', 'runs', 'metrics', 'profile', 'ui', 'changes', 'projects', 'suggestions', 'update', 'promote', 'soak', 'cut', 'acceptance']);
const TASK_READS = new Set(['list', 'show', 'status', 'who', 'history', 'groom', 'brief', 'start', 'next-step', 'help', 'sizes', 'report', 'path-ownership', 'findings', 'integration-check', 'jev-check', 'recheck-target', 'verify', 'reads']);
export function readsOnly(cmd, args, opts = {}) {
  if (cmd === 'task') {
    const [sub, ...rest] = args;
    if (sub === 'retarget') return !taskWritesWorkflowRefs(args);
    // An option with a value is written --file x or --file=x; --dry-run takes none.
    const has = (name) => rest.some((a) => a === name || String(a).startsWith(`${name}=`));
    return !sub || opts.help || TASK_READS.has(sub) || (sub === 'record' && has('--example')) || (sub === 'next' && has('--parallel')) || (sub === 'direct' && !taskWritesWorkflowRefs(args)) || (sub === 'evidence' && !has('--file')) || rest.includes('--dry-run');
  }
  if (cmd === 'events' && args[0] === 'listen') return args[1] === 'status' || !!opts.help;
  if (READS.has(cmd) || opts.help || opts.version) return true;
  if (cmd === 'run') return !!opts.preflight || opts.wait !== undefined || opts.cancel !== undefined || (opts.check !== undefined && !opts.digest && !opts.reconcile && !opts.close);
  if (cmd === 'lane') return args[0] === 'status';
  if (cmd === 'startup') return !opts.yes;
  if (cmd === 'monitor') return args[0] === 'status';
  if (cmd === 'note') return args[0] === 'list';
  if (cmd === 'clean') return !opts.yes;
  if (cmd === 'retro') return opts.file === undefined && opts.decide === undefined;
  if (cmd === 'uninstall') return !!opts.all && !opts.yes;
  return false;
}

// When the active release was last made active (activate, apply, upgrade, rollback), from active.json's history.
export const activatedAt = (active) => (Array.isArray(active?.history) ? active.history : [])
  .filter((h) => h?.release === active.release && typeof h?.at === 'string').map((h) => h.at).sort().at(-1) || null;

// Set by an hb that passes its command on to the active release's own copy, to its own process id: that copy, its child,
// does not repeat the notice; a later command that inherits the variable has another parent.
export const REMINDED_BY = 'HB_REMINDED_BY';

// The check every command of an agent session makes. Returns { state, lines, refuse }: nothing to say when the session
// is oriented on this hb and release, or not an agent's, or a workflow step's. A pair counts only when it was marked
// after the release's last activation (activated): after a rollback to a release the session knew, it learnt newer
// rules since, so it reads this release's again.
export function orientation({ project, release, hb, reads, as, activated = null, env = process.env, session = agentSession({ env }) }) {
  if (!release || !session || workflowStep(project, env)) return { state: 'exempt', lines: [] };
  const steps = (who) => [
    `  1. hb start --as ${who}: your next command, what changed for agents, the files to read in full and the rules of a role whose file is not among them; it marks this session as knowing this release`,
    '  2. hb changes: the policy rules and skills that changed for agents',
    '  3. hb guide (or the hb-guide skill): how the harness works now',
    '  4. each file the list of hb start names, in full',
  ];
  const record = markable(session) ? readSession(session, project, env) : { projects: {} };
  const here = record.projects?.[projectKey(project)]?.[release];
  const stale = !!activated && String(here?.at ?? '') < activated;
  if (here?.hb === hb && !stale) return { state: 'oriented', lines: [] };
  if (session.unknown) {
    // Without a process tree the notice is said and nothing is refused. An hb that passed this command on has asked already.
    return { state: 'unknown', lines: reads || env[REMINDED_BY] === String(process.ppid) ? [] : [`hb: this hb cannot tell which agent session calls it here; if you have not run hb start --as <you> on ${release} with hb ${hb}, do it now`] };
  }
  const mark = here ?? lastMark(record, project);
  const why = here?.hb === hb ? `${release} was made active again, by a rollback or an activation, after this session's hb start on it`
    : here ? `hb changed from ${here.hb}`
      : !mark ? 'it has not run hb start here' : mark.hb !== hb ? `hb changed from ${mark.hb}` : `the active release changed from ${mark.release}`;
  // The caller's own actor, as the release gate takes it: a shared session's earlier mark may be another agent's (DH-1628).
  const who = [as, env.HB_ACTOR].find((a) => /^[a-z]+:\S+$/.test(a ?? '')) ?? '<host>:<name>';
  const notice = [`hb: this agent session does not know this project's harness at ${release} with hb ${hb} (${why}); what you remember about hb may be out of date. Before you go on:`, ...steps(who)];
  if (reads) return { state: 'stale', lines: [...notice, '  until step 1, commands that write refuse'] };
  if (!recordable(env)) return { state: 'unrecordable', lines: [...notice, `  hb cannot record hb start in ${dirOf(env)}, so this write is not refused`] };
  return { state: 'refused', refuse: true, lines: [`hb: this agent session has not read how the harness works at ${release} with hb ${hb} (${why}); nothing was written. Run hb start --as ${who} first; it shows your next command, what changed and the files to read in full. Then:`, ...steps(who).slice(1)] };
}
