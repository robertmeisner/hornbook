// Two gates every hb command passes in a project, in this order. Gate 1: the project's active release against the hb
// that runs. A project behind this hb keeps working on its active release and gets an update notice. An older hb or
// a checkout behind an integration-branch release made by this hb refuses every command but the way out.
// Gate 2 checks whether the agent session ran `hb start` on this hb and this release. An unoriented session can read
// with a notice, and writes refuse. Both gates use local files and Git refs.
import fs from 'node:fs';
import path from 'node:path';
import tty from 'node:tty';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { hbId, releaseOrder } from './changes.mjs';
import { unknownWhy } from './identity.mjs';
import { GUIDE_DIR, guideBody } from './guide.mjs';
import { git, run, sha256, storeDir, writeJsonAtomic } from './util.mjs';
import { showState, STATE_DIRS, stateRel, manifestName, OLD_WORKFLOW_LAYOUT, WORKFLOW_LAYOUT, workflowLayout, workflowMigration } from './names.mjs';
import { releasePath } from './project.mjs';

// HB_PROC_ROOT and HB_PROC_START point the process walk at a fake tree; they count only under the test runner.
const testRun = (env) => !!env.NODE_TEST_CONTEXT;

// The project's identity for marks and the pseudo-session: its git common dir, the same for every worktree.
export const projectKey = (project) => path.resolve(commonDir(project) ?? project);

// The value a workflow run gives HB_READONLY: the project's origin URL, or 1 without one, or on a private workflow route
// `hb-workflow:<route key>` (src/archon.mjs, readOnlyValue).
// Only that value exempts a command: anything else would skip the gates while the task script still writes.
export function workflowStep(project, env = process.env) {
  if (!env.HB_READONLY) return false;
  // A private route's run names the route by its opaque identity; only the route this project resolves exempts.
  if (env.HB_READONLY.startsWith('hb-workflow:')) {
    try { return env.HB_READONLY === `hb-workflow:${resolveWorkflowRoute(project, workflowConfig(project, routeGit), routeGit).key}`; } catch { return false; }
  }
  const origin = git(project, 'remote', 'get-url', 'origin');
  const url = origin.ok ? origin.stdout.trim() : '';
  return url ? env.HB_READONLY === url || path.resolve(project, env.HB_READONLY) === path.resolve(project, url) : env.HB_READONLY === '1';
}

// A person's name on a command is the proof that a person decided, so a command from an agent session under a
// Resolve task options as the pinned task parser does, including values that look like flags.
export function personNameRefusal({ actor, command, name, session, project, env = process.env }) {
  const task = name === 'task' ? command.indexOf('task') : -1;
  let selected;
  const args = task >= 0 ? command.slice(task + 1).filter((_, i, all) => all[i - 1] !== '--project' && all[i] !== '--project') : command;
  if (task >= 0) {
    const boolean = new Set(['json', 'no-fetch', 'adopt', 'regrill', 'decline', 'dry-run', 'judge', 'short', 'help', 'full', 'no-push', 'clear', 'closed', 'all', 'drift']);
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (!a.startsWith('--') || boolean.has(a.slice(2))) continue;
      const value = args[++i];
      if (a === '--as') selected = value;
      // The public CLI accepts this spelling even though the pinned task parser does not.
      if (a.startsWith('--as=') && selected === undefined && !actor) selected = a.slice(5);
    }
  } else {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--as') selected = args[++i];
      else if (args[i].startsWith('--as=')) selected = args[i].slice(5);
    }
  }
  const effective = selected || actor;
  const viaEnv = !selected && /^human:/.test(actor ?? '');
  if (!/^human:/.test(effective ?? '') || !(session?.pid || session?.pseudo) || workflowStep(project, env)) return null;
  const arg = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);
  const line = ['hb', ...command, ...(viaEnv ? ['--as', actor] : [])].map(arg).join(' ');
  return `hb: an agent session cannot act under a person's name; show the person this line to type: ${line}`;
}

// --- gate 1: the project's release against this hb ---

// The way out of gate 1: the commands that bring the project up to date, or only read where it stands. diff and
// validate look at release folders an update brings (build, validate, activate is the update by hand); neither writes
// the project.
const WAY_OUT = new Set(['apply', 'upgrade', 'release', 'install', 'activate', 'rollback', 'build', 'validate', 'diff', 'sync', 'doctor', 'changes', 'help', 'version', 'projects', 'suggestions', 'start']);
// hb run forms that act on a run that exists: finishing or cancelling a run is what unblocks an update, and a run
// finishes on the release it started on.
const RUN_FLAGS = ['wait', 'check', 'cancel', 'resume', 'adopt', 'recover-launch', 'retire'];
const onRun = (cmd, opts) => cmd === 'run' && RUN_FLAGS.some((k) => opts[k] !== undefined);
export const wayOut = (cmd, args = [], opts = {}) => WAY_OUT.has(cmd) || !!opts.help || !!opts.version
  || (cmd === 'task' && (!args[0] || args[0] === 'help')) || onRun(cmd, opts);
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

// The project's release on that branch, from the local branch and from origin's as of the last fetch (nothing is
// fetched): [{ name, release, builder, activatedBy, contained, fetched }]. contained: this checkout has that commit.
export function upstreamReleases(project, branch) {
  if (!branch) return [];
  const localGit = (...args) => run('git', args, {
    cwd: project, allowFail: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
  });
  const out = [];
  const files = STATE_DIRS.map((dir) => `${dir}/active.json`);
  for (const [ref, name, fetched] of [[`refs/heads/${branch}`, branch, false], [`refs/remotes/origin/${branch}`, `origin/${branch}`, true]]) {
    const unavailable = () => new Error(`cannot read activation from ${name}; make its Git objects available locally and retry; nothing was written`);
    const tree = localGit('ls-tree', '--full-tree', ref, '--', ...files);
    if (!tree.ok) {
      if (localGit('show-ref', '--verify', '--quiet', ref).status === 1) continue;
      throw unavailable();
    }
    // A path in the tree can still name an object that a partial clone has never downloaded.
    const entries = new Map(tree.stdout.trimEnd().split('\n').filter(Boolean).map((line) => {
      const [object, file] = line.split('\t');
      return [file, object.split(' ').at(-1)];
    }));
    const blob = files.map((file) => entries.get(file)).find(Boolean);
    if (!blob) continue;
    const shown = localGit('cat-file', 'blob', blob);
    if (!shown.ok) throw unavailable();
    let a = null;
    try { a = shown.ok ? JSON.parse(shown.stdout) : null; } catch { a = null; }
    if (!a?.release) continue;
    out.push({ name, release: a.release, builder: a.builder ?? null, activatedBy: a.activatedBy ?? null, fetched, contained: localGit('merge-base', '--is-ancestor', ref, 'HEAD').ok });
  }
  return out;
}

export function pendingIntegrationRelease(project, branch, release, me) {
  return upstreamReleases(project, branch).find((upstream) =>
    !upstream.contained && upstream.release !== release && releaseOrder(me, upstream) === 'same');
}

function upstreamHasCurrentWorkflows(project, target) {
  const ref = target.fetched ? `refs/remotes/${target.name}` : `refs/heads/${target.name}`;
  const shown = showState((spec) => git(project, 'show', spec), ref, 'ledger.json');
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
    const defaults = /^role_defaults:\n((?:[ \t]+.*\n?)*)/m.exec(fs.readFileSync(path.join(dir, 'config.yml'), 'utf8'))?.[1] ?? '';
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

// A blocked command cannot use hb guide. Read the active installation's copy directly, without updating it.
function localGuideAdvice(project, release) {
  const candidates = ['.claude/skills/hb-guide/SKILL.md', '.agents/skills/hb-guide/SKILL.md'];
  if (/^[\w+-][\w.+-]*$/.test(release)) candidates.unshift(stateRel(project, `releases/${release}/${GUIDE_DIR}SKILL.md`));
  for (const rel of candidates) {
    try {
      const file = path.join(project, rel);
      if (fs.statSync(file).isFile() && guideBody(fs.readFileSync(file, 'utf8')).trim()) {
        return `local guide for active ${release}: ${rel}; read this installed copy in full and follow applicable references; it is not authenticated historical change evidence`;
      }
    } catch { /* try the other installed surface, without changing or rebuilding anything */ }
  }
  return `local guide for active ${release} is missing, empty or unreadable; keep the supported update and start sequence above`;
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
  const out = wayOut(cmd, args, opts) ? { state: 'way-out', lines: [] } : null;
  // Let agents orient before consuming the notice on their next command.
  if (out && cmd === 'start' && agent()) return out;
  const order = releaseOrder(me, active);
  if (out && order !== 'newer') return out;
  if (order === 'same') return { state: 'current', lines: [] };
  const rel = active.release;
  if (order === 'unknown') {
    return { state: 'unknown', lines: [!me?.version
      ? `hb: this hb has no readable version (no package.json beside its bin/), so hb cannot tell whether this project's release ${rel} is older than it; nothing is refused`
      : active.builder?.version
        ? `hb: this project's release ${rel} was built by hb ${hbId(active.builder)} and this hb is ${hbId(me)}: ${unknownWhy(me, active.builder)}, so hb cannot tell which is newer; nothing is refused (hb doctor shows the versions)`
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
      how = `${o.path && fs.existsSync(path.join(o.path, '.git')) ? `git -C ${o.path} pull, then ` : ''}npm install -g ${o.path ?? '<the newer hornbook folder>'}; hb --version checks it`;
      who = 'the person who installed hb on this machine (a central install changes the machine: ask them)';
    }
    state = 'ahead';
    lines = [head, `hb: this hb is older than the hb that built the release, so it does not know the release's skills, workflows and task script: nothing runs until hb itself is updated; nothing was written. The update: ${how}`,
      `hb: who: ${who}; then ${restart}`];
  } else {
    const branch = integrationBranch(project, env);
    // Only a release this very hb built or activated is the way forward for this checkout; anything else is behind too.
    let newer;
    try { newer = pendingIntegrationRelease(project, branch, rel, me); }
    catch (e) { return out ?? { state: 'refused', refuse: true, lines: [`hb: ${e.message}`] }; }
    if (newer) {
      if (out) return out;
      state = 'branch';
      lines = [`hb: this checkout is at release ${rel}, built by hb ${hbId(active.builder)}; the hb you called is ${hbId(me)}; the project is at release ${newer.release} on ${newer.name}${newer.fetched ? ' (as of the last fetch)' : ''}`,
        `hb: this branch's skills, workflows and task script are older than the project's, so nothing runs here until the branch has them; nothing was written. Bring it up to date: git merge ${newer.name} (do not build or activate a release here: that would make a second release)`,
        `hb: who: whoever works on this branch (on a task branch, its claimant); then hb start --as ${you}`];
    } else {
      state = out?.state ?? (cmd === 'lane' && args[0] === 'land' ? 'landing' : 'behind');
      const key = projectKey(project);
      if (!writeFree && (agent() || terminal()) && alreadyToldBehind(key, me, rel, env)) return { state, lines: [] };
      const linked = path.resolve(project, git(project, 'rev-parse', '--git-dir').stdout.trim()) !== key;
      const holder = coordinatorOf(project);
      lines = [head, `hb: a newer hb is available. The project keeps working on its active release. The project's coordinator${holder ? ` (${holder})` : ''} can run hb upgrade --bump patch${linked ? ` in the project's main checkout${branch ? ` on ${branch}` : ''}` : ''} when ready.`];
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

// Programs between the agent and hb that do not end the walk: shells and wrappers an agent runs commands through.
const PASS = /^(?:bash|sh|dash|zsh|fish|env|timeout|rtk|sudo|nohup|xargs|script|pwsh|powershell)(?:\.exe)?$/;
const NPM = /^(?:npx|npm|npm-cli\.js|npx-cli\.js)$/;
const base = (p) => String(p ?? '').split(/[\\/]/).pop();
// The program a process runs: argv[0], or the script node runs. Only that is matched, never the rest of the command
// line, so a word such as claude or codex in an argument, a folder name or a quoted message is not an agent.
const programOf = (argv) => (/^node(?:\.exe)?$/.test(base(argv[0])) ? argv[1] ?? argv[0] : argv[0]) ?? '';
const isAgent = (program) => /^(?:claude|codex)(?:\.exe)?$/.test(base(program)) || /[\\/]@anthropic-ai[\\/]claude-code[\\/]|[\\/]@openai[\\/]codex[\\/]/.test(program);
// A relay that carries a command from a program elsewhere, positively identified: WSL's relay for a `wsl ... bash` that
// a Windows program started (its name Relay(<pid>), its parent's SessionLeader), or an ssh server's process for a
// session without a terminal (sshd: <user>@notty). Matched by process name, never by a command's words.
const isRelay = (p, parentName) => (/^Relay\(\d+\)$/.test(p.name) && parentName() === 'SessionLeader') || /^sshd(?:-session)?: \S+@notty\b/.test(p.argv[0] ?? '');

// The agent session a command was called from:
// - { pid, start }: the first ancestor past shells and wrappers runs Claude Code or Codex;
// - { pseudo: true }: the walk passes only shells and ends at a relay, and neither stdin nor stdout is a terminal: an
//   agent elsewhere, kept per project (a lost context is not seen on this route); a command an agent started in the
//   background under the WSL relay is adopted by that relay and gets the same one;
// - null: no session found, and gate 2 does not ask: a script or test runner (its walk stops at node), a person at a
//   terminal, and a walk that reaches the top of the tree (pid 1, or 0 under docker exec) or any other program. A
//   background command whose shell has exited (nohup hb ... &) is adopted at the top, and so are system services;
// - { unknown: true }: the process tree cannot be read here (no /proc).
export function agentSession({ env = process.env, start, isTty = () => tty.isatty(0) || tty.isatty(1) } = {}) {
  const proc = (testRun(env) && env.HB_PROC_ROOT) || '/proc';
  let pid = start ?? ((testRun(env) && Number(env.HB_PROC_START)) || process.ppid);
  if (proc === '/proc' && !fs.existsSync('/proc/self')) return { unknown: true };
  const read = (at) => {
    const stat = fs.readFileSync(path.join(proc, String(at), 'stat'), 'utf8');
    return {
      argv: fs.readFileSync(path.join(proc, String(at), 'cmdline'), 'utf8').split('\0').filter(Boolean),
      name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')),
      fields: stat.slice(stat.lastIndexOf(') ') + 2).split(' '),
    };
  };
  for (let i = 0; i < 32 && pid > 1; i++) {
    let p;
    try { p = read(pid); } catch { return { unknown: true }; }
    const program = programOf(p.argv);
    // The pass list first: a shell whose command text names an agent is still only a shell.
    if (PASS.test(base(p.argv[0])) || NPM.test(base(program))) { pid = Number(p.fields[1]); continue; }
    if (isAgent(program)) return { pid, start: p.fields[19] ?? '0' };
    if (isRelay(p, () => { try { return read(p.fields[1]).name; } catch { return null; } })) return isTty() ? null : { pseudo: true };
    return null;
  }
  return null;
}

const dirOf = (env) => path.join(storeDir(env), 'sessions');
const fileOf = (session, project, env) => path.join(dirOf(env), session.pseudo ? `pseudo-${sha256(projectKey(project)).slice(0, 24)}.json` : `${session.pid}-${session.start}.json`);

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
    sweep(env);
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

// Removes the records of sessions whose process is gone or was replaced (another start time on the same pid).
function sweep(env) {
  const proc = (testRun(env) && env.HB_PROC_ROOT) || '/proc';
  if (!fs.existsSync(proc)) return;
  let names = [];
  try { names = fs.readdirSync(dirOf(env)); } catch { return; }
  for (const name of names) {
    const m = /^(\d+)-(\d+)\.json$/.exec(name);
    if (!m) continue;
    let alive = false;
    try { const stat = fs.readFileSync(path.join(proc, m[1], 'stat'), 'utf8'); alive = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19] === m[2]; } catch { alive = false; }
    if (!alive) try { fs.rmSync(path.join(dirOf(env), name), { force: true }); } catch { /* another sweep took it */ }
  }
}

// Commands that only read, and the run forms that wait for, check or cancel a run: they run unoriented, after the
// notice. Every other command writes and refuses, among them a check that confirms a proposal (--digest), settles or
// closes an integration (--reconcile, --close), and the forms that resume, adopt or recover a run: hb start, which
// orients the session, is always allowed. hb events counts as a read: it writes only its consumer's own bookmark.
// hb monitor status reads too (DH-1610); hb monitor start and stop write.
const READS = new Set(['brief', 'watch', 'events', 'start', 'report', 'doctor', 'guide', 'help', 'version', 'diff', 'extract', 'validate', 'outdated', 'runs', 'metrics', 'profile', 'ui', 'changes', 'projects', 'suggestions', 'update', 'promote', 'soak', 'cut']);
const TASK_READS = new Set(['list', 'show', 'status', 'who', 'history', 'groom', 'brief', 'start', 'next-step', 'help', 'sizes', 'report', 'path-ownership', 'findings', 'integration-check', 'jev-check', 'recheck-target', 'verify', 'reads']);
export function readsOnly(cmd, args, opts = {}) {
  if (cmd === 'task') {
    const [sub, ...rest] = args;
    return !sub || opts.help || TASK_READS.has(sub) || (sub === 'record' && rest.includes('--example')) || (sub === 'next' && rest.includes('--parallel')) || (sub === 'evidence' && !rest.includes('--file')) || rest.includes('--dry-run');
  }
  if (READS.has(cmd) || opts.help || opts.version) return true;
  if (cmd === 'run') return !!opts.preflight || opts.wait !== undefined || opts.cancel !== undefined || (opts.check !== undefined && !opts.digest && !opts.reconcile && !opts.close);
  if (cmd === 'lane') return args[0] === 'status';
  if (cmd === 'monitor') return args[0] === 'status';
  if (cmd === 'clean') return !opts.yes;
  if (cmd === 'retro') return opts.file === undefined;
  if (cmd === 'uninstall') return !!opts.all && !opts.yes;
  return false;
}

// When the active release was last made active (activate, apply, upgrade, rollback), from active.json's history.
export const activatedAt = (active) => (Array.isArray(active?.history) ? active.history : [])
  .filter((h) => h?.release === active.release && typeof h?.at === 'string').map((h) => h.at).sort().at(-1) || null;

// The check every command of an agent session makes. Returns { state, lines, refuse }: nothing to say when the session
// is oriented on this hb and release, or not an agent's, or a workflow step's. A pair counts only when it was marked
// after the release's last activation (activated): after a rollback to a release the session knew, it learnt newer
// rules since, so it reads this release's again.
export function orientation({ project, release, hb, reads, as, activated = null, env = process.env, session = agentSession({ env }) }) {
  if (!release || !session || workflowStep(project, env)) return { state: 'exempt', lines: [] };
  const steps = (who) => [
    `  1. hb start --as ${who}: your role card, what changed for agents and your next command; it marks this session as knowing this release`,
    '  2. hb changes: the policy rules and skills that changed for agents',
    '  3. hb guide (or the hb-guide skill): how the harness works now',
    '  4. the skill of each role you hold, again (hb start names them)',
  ];
  if (session.unknown) {
    // Without a process tree there is no session to remember: the notice is said, nothing is refused.
    return { state: 'unknown', lines: reads ? [] : [`hb: this hb cannot tell which agent session calls it here; if you have not run hb start --as <you> on ${release} with hb ${hb}, do it now`] };
  }
  const record = readSession(session, project, env);
  const here = record.projects?.[projectKey(project)]?.[release];
  const stale = !!activated && String(here?.at ?? '') < activated;
  if (here?.hb === hb && !stale) return { state: 'oriented', lines: [] };
  const mark = here ?? lastMark(record, project);
  const why = here?.hb === hb ? `${release} was made active again, by a rollback or an activation, after this session's hb start on it`
    : here ? `hb changed from ${here.hb}`
      : !mark ? 'it has not run hb start here' : mark.hb !== hb ? `hb changed from ${mark.hb}` : `the active release changed from ${mark.release}`;
  // The caller's own actor, as the release gate takes it: a shared session's earlier mark may be another agent's (DH-1628).
  const who = [as, env.HB_ACTOR].find((a) => /^[a-z]+:\S+$/.test(a ?? '')) ?? '<host>:<name>';
  const notice = [`hb: this agent session does not know this project's harness at ${release} with hb ${hb} (${why}); what you remember about hb may be out of date. Before you go on:`, ...steps(who)];
  if (reads) return { state: 'stale', lines: [...notice, '  until step 1, commands that write refuse'] };
  if (!recordable(env)) return { state: 'unrecordable', lines: [...notice, `  hb cannot record hb start in ${dirOf(env)}, so this write is not refused`] };
  return { state: 'refused', refuse: true, lines: [`hb: this agent session has not read how the harness works at ${release} with hb ${hb} (${why}); nothing was written. Run hb start --as ${who} first; it shows your role card and what changed. Then:`, ...steps(who).slice(1)] };
}
