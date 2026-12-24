import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { isatty } from 'node:tty';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// Claude Code passes on at most 10,000 characters of additionalContext; a longer one is saved to a file and the session sees only
// a 2,000-character preview. So the hook prints the policy part the build's plan holds (policy-core-parts.json): the core whole, less
// the policy.append lines that do not fit, with one line naming the file that holds them. A release built before DH-1011 has no plan, so
// the hook prints policy-core.md as before and never falls back to the whole policy; the rules are never cut, and the backlog summary
// below is trimmed to what is left.
const LIMIT = 10000;
let additionalContext = '';
try {
  const parts = JSON.parse(readFileSync(join(root, 'policy-core-parts.json'), 'utf8'));
  if (typeof parts?.text === 'string') additionalContext = parts.text;
} catch { /* a release built before the plan, or an unreadable plan */ }
if (!additionalContext) try { additionalContext = readFileSync(join(root, 'policy-core.md'), 'utf8'); } catch { /* a hook never blocks a session */ }

// A summarised or cleared context forgets what hb start put into it. Claude Code runs this hook with --forget for those
// two sources only (hooks.json, matcher "compact|clear"). The session's orientation mark is removed, so the next hb command
// asks for hb start again. Helper agents share the mark of their lead, so a helper's own compaction keeps it: only its input
// names an agent_id (a lead started under a named agent has an agent_type too). No or unreadable input clears the mark, and
// a terminal is not read, so a run by hand never waits. A plain session start reads nothing. The agent session is the
// first ancestor past shells whose program (argv[0], or the script node runs) is Claude Code or Codex, as in
// src/session.mjs; the test seams count only under the test runner.
const has = (file) => { try { lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
function storePath(home) {
  const current = join(home, '.hornbook'), old = join(home, '.dev-harness');
  return has(current) || !has(old) ? current : old;
}

// Links are resolved before their '..' components, also when the target does not exist yet.
function real(file) {
  try { return realpathSync.native(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const absolute = resolve(file), root = parse(absolute).root;
  const parts = (value) => value.split(process.platform === 'win32' ? /[\\/]+/ : /\/+/).filter(Boolean);
  let dir = root, pending = parts(absolute.slice(root.length)), links = 0;
  while (pending.length) {
    const part = pending.shift();
    if (part === '.') continue;
    if (part === '..') { dir = dirname(dir); continue; }
    const next = join(dir, part);
    let stat;
    try { stat = lstatSync(next); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!stat?.isSymbolicLink()) { dir = next; continue; }
    if (++links > 40) throw new Error(`too many links resolving ${file}`);
    const target = readlinkSync(next);
    if (isAbsolute(target)) dir = parse(target).root;
    pending = [...parts(isAbsolute(target) ? target.slice(parse(target).root.length) : target), ...pending];
  }
  return dir;
}

// Project state, as guardProject in bin/hb.mjs counts it. Removing a mark creates nothing, so a settings file alone puts nothing at risk.
const holdsProject = (project) => ['.harness', ...['active.json', 'ledger.json', 'releases', 'build'].map((name) => join('.hornbook', name))].some((name) => has(join(project, name)));

function assertSeparate(project, home) {
  const inside = (a, b) => { const rel = relative(b, a); return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); };
  const state = join(project, stateFolder(project)), store = storePath(home), legacy = join(project, '.harness');
  const pairs = [[store, state], [store, join(project, '.hornbook')], [join(home, '.hornbook'), state]];
  try { lstatSync(legacy); pairs.push([store, legacy], [join(home, '.hornbook'), legacy]); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const [storeFile, stateFile] of pairs) {
    const resolved = real(storeFile), projectState = real(stateFile);
    if (inside(projectState, resolved) || inside(resolved, projectState)) throw new Error(`user store ${storeFile} and project state overlap`);
  }
}

function forgetOrientation() {
  const test = !!process.env.NODE_TEST_CONTEXT;
  const proc = (test && process.env.HB_PROC_ROOT) || '/proc';
  let pid = (test && Number(process.env.HB_PROC_START)) || process.ppid;
  const base = (p) => String(p ?? '').split(/[\\/]/).pop();
  for (let i = 0; i < 32 && pid > 1; i++) {
    let argv, fields;
    try {
      argv = readFileSync(join(proc, String(pid), 'cmdline'), 'utf8').split('\0').filter(Boolean);
      const stat = readFileSync(join(proc, String(pid), 'stat'), 'utf8');
      fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
    } catch { return; }
    const program = /^node(?:\.exe)?$/.test(base(argv[0])) ? argv[1] ?? '' : argv[0] ?? '';
    // The same agent rule as isAgent in src/agent-session.mjs, including the desktop app's remote/ccd-cli program.
    if (/^(?:claude|codex)(?:\.exe)?$/.test(base(program)) || /[\\/]@anthropic-ai[\\/]claude-code[\\/]|[\\/]@openai[\\/]codex[\\/]|(?:^|[\\/])remote[\\/]ccd-cli[\\/][^\\/]+$/.test(program)) {
      const home = process.env.HB_HOME ?? homedir(), project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
      // Removing the session's own mark writes no project state: the home folder itself, holding no hb project, has none to protect.
      if (real(project) !== real(home) || holdsProject(project)) assertSeparate(project, home);
      rmSync(join(storePath(home), 'sessions', `${pid}-${fields[19]}.json`), { force: true });
      return;
    }
    if (!/^(?:bash|sh|dash|zsh|fish|env|timeout|rtk|sudo|nohup|flock|setsid|xargs|script|pwsh|powershell)(?:\.exe)?$/.test(base(argv[0]))) return;
    pid = Number(fields[1]);
  }
}
function helperContext() {
  if (isatty(0)) return false; // not process.stdin, which can make a pipe non-blocking and the read below fail
  try {
    const id = JSON.parse(readFileSync(0, 'utf8'))?.agent_id;
    return typeof id === 'string' && id !== '';
  } catch { return false; }
}
if (process.argv.includes('--forget')) {
  if (!helperContext()) try { forgetOrientation(); } catch (e) { console.error(`hb: session mark not cleared: ${e.message}`); }
  process.exit(0);
}

class NameCollision extends Error {}

// The project's state folder, as the lookup in names.mjs answers it (a hook cannot import it): .hornbook, or .harness when
// only that exists; both is refused, and the line below shows the refusal.
function stateFolder(project) {
  const state = ['.hornbook', '.harness'];
  for (const [current, old] of [state, ['hornbook.json', 'harness.json'], ['hornbook.lock.json', 'harness.lock.json']]) {
    if (has(join(project, current)) && has(join(project, old))) {
      const park = (source) => {
        const base = `${source}.backup`;
        let dest = base;
        for (let n = 1; has(join(project, dest)); n++) dest = `${base}.${n}`;
        return `git ls-files -- ${source}\nTracked: vacant ${dest} && git mv -- ${source} ${dest}\nElse: vacant ${dest} && mv -- ${source} ${dest}`;
      };
      throw new NameCollision([
        `both ${current} and ${old} exist. Park only the non-authoritative entry.`,
        'Project root (Git Bash on Windows):',
        ...(current === state[0] ? ['Confirm it belongs to this project and source and destination are separate from the user store, including through links. If you cannot confirm separation, resolve it before moving anything. Pause admissions and settle runs and launches.'] : []),
        'vacant() { test ! -e "$1" && test ! -L "$1"; }',
        park(old),
        park(current),
        'Run hb upgrade --bump patch then hb doctor.',
      ].join('\n'));
    }
  }
  return has(join(project, state[1])) ? state[1] : state[0];
}

// The live backlog read, or null when the project has no task script.
function brief(project, timeout) {
  const script = join(project, stateFolder(project), 'bin/task.mjs');
  if (!existsSync(script)) return null;
  return spawnSync(process.execPath, [script, 'brief', '--no-fetch', '--short'], { cwd: project, encoding: 'utf8', timeout, windowsHide: true });
}
const linesOf = (res) => String(res.stdout ?? '').replace(/\r?\n$/, '').split('\n').slice(0, 25);

// The last good summary, saved in the user store (never in project state) so a live read that times out on a busy machine
// still shows one, with its age (DH-1345). A failed save, read or refresh never changes the hook's output or exit status.
const REFRESH_GAP = 5 * 60000, REFRESH_CAP = 10 * 60000;
// A warm read took 7.4 to 9.3 s at load 19 to 23, and a first read on a new ledger commit adds its snapshot (DH-2303).
const LIVE_LIMIT = 20000;
function savedFile(project) {
  const home = process.env.HB_HOME ?? homedir();
  assertSeparate(project, home); // the home folder as the project, or a store inside project state: nothing is saved there
  return join(storePath(home), 'brief', `${createHash('sha256').update(real(project)).digest('hex')}.json`);
}
function save(project, lines) {
  let temp;
  try {
    const file = savedFile(project);
    mkdirSync(dirname(file), { recursive: true });
    temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ at: new Date().toISOString(), lines }));
    renameSync(temp, file);
  } catch { if (temp) rmSync(temp, { force: true }); }
}
function saved(project) {
  try {
    const { at, lines } = JSON.parse(readFileSync(savedFile(project), 'utf8'));
    const age = Date.now() - Date.parse(at);
    if (Number.isFinite(age) && Array.isArray(lines) && lines.every((line) => typeof line === 'string')) return { lines: lines.slice(0, 25), minutes: Math.max(0, Math.floor(age / 60000)) };
  } catch { /* no saved summary */ }
  return null;
}
// One detached refresh, so the next session finds a fresh summary; a stamp under 5 minutes old means one already started.
function startRefresh(project) {
  try {
    const stamp = savedFile(project).replace(/\.json$/, '.refresh');
    try { if (Date.now() - statSync(stamp).mtimeMs < REFRESH_GAP) return; } catch (e) { if (e.code !== 'ENOENT') throw e; }
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(stamp, '');
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--refresh'], { cwd: project, detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  } catch { /* the next timed-out session tries again */ }
}

// The compact backlog summary: one line per part, offline and time-bounded. A workflow node skips it, as the policy says.
// It is { lines, tail }: the closing line always stays, whole lines are dropped from the end to fit the limit (bytes are never fewer than characters).
function summary() {
  if (process.env.HB_READONLY !== undefined) return null; // before stateFolder: a node needs no summary, so no refusal either
  const project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const res = brief(project, (process.env.NODE_TEST_CONTEXT && Number(process.env.HB_BRIEF_TIMEOUT_MS)) || LIVE_LIMIT);
  if (!res) return null;
  if (res.status === 0) {
    const lines = linesOf(res);
    save(project, lines);
    return { lines, tail: 'Backlog summary only; run hb brief for runs, releases and changes, and hb start --as <host>:<name> for your role and your next command.' };
  }
  const reason = String(res.stderr ?? '').split('\n').find((line) => line.trim())?.trim() ?? res.error?.message ?? 'the script failed';
  // A timeout or a spawn error falls back to the saved summary; a refusal the task script prints is shown as it is.
  if (res.error) {
    const timedOut = res.error.code === 'ETIMEDOUT';
    if (timedOut) startRefresh(project);
    const last = saved(project);
    if (last) return { lines: last.lines, tail: `hb brief: the live read ${timedOut ? 'timed out' : 'failed'} (${reason}), so the lines above are the saved summary from ${last.minutes} min ago; run hb brief for the current state.` };
  }
  return { lines: [], tail: `hb brief: summary unavailable (${reason}); run hb brief` };
}

function withSummary(rules, { lines, tail }) {
  const compose = (kept) => `${rules}${rules && !rules.endsWith('\n') ? '\n' : ''}${[...kept, tail].join('\n')}`;
  for (let n = lines.length; n >= 0; n--) if (Buffer.byteLength(compose(lines.slice(0, n))) <= LIMIT) return compose(lines.slice(0, n));
  return rules;
}

// The background refresh startRefresh launches: the same read with a generous cap, saved for the next session, printing nothing.
if (process.argv.includes('--refresh')) {
  try {
    const project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const res = brief(project, REFRESH_CAP);
    if (res?.status === 0) save(project, linesOf(res));
  } catch { /* the next timed-out session tries again */ }
  process.exit(0);
}

try {
  const text = summary();
  if (text) additionalContext = withSummary(additionalContext, text);
} catch (e) {
  if (e instanceof NameCollision) {
    const combined = withSummary(additionalContext, { lines: [], tail: e.message });
    // Keep the whole refusal if the policy and advice cannot fit together. The full policy stays available on disk.
    additionalContext = combined === additionalContext
      ? `Read the full policy in .claude/skills/hb-core/policy.md before moving either entry or making any other changes to files, Git state or the backlog.\n${e.message}`
      : combined;
  } else {
    additionalContext = withSummary(additionalContext, { lines: [], tail: `hb brief: summary unavailable (${e.message}); run hb brief` });
  }
}
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
