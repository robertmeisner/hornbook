import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { archonProjects, todaySpend } from './archon.mjs';
import { personalFiles, staleSafeDirectories } from './archon-gitconfig.mjs';
import { readRuns, rtkExercised, workflowEvidence } from './evidence.mjs';
import { spendLine } from './limits.mjs';
import { readActive, readLedger, readLocal, releasePath, verify } from './project.mjs';
import { toolInstalled, toolPath } from './tools.mjs';
import { exists, git, hashFile, readJson, run, treeHash, userHome } from './util.mjs';

const onPath = (cmd) => run(process.platform === 'win32' ? 'where' : 'which', [cmd], { allowFail: true }).ok;

function backlogReport(project) {
  const script = path.resolve(project, '.harness/bin/task.mjs');
  if (!exists(script)) return { state: 'not installed' };
  const calls = [['list', '--json'], ['who', '--json', '--no-fetch'], ['verify', '--ref', 'origin/hb/backlog', '--json']];
  const results = [];
  for (const args of calls) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd: project, encoding: 'utf8', env: { ...process.env, HB_PROJECT: path.resolve(project) }, windowsHide: true });
    const error = (result.stderr || result.error?.message || '').trim().split(/\r?\n/)[0];
    if (args[0] === 'list' && result.status !== 0 && /no ledger:/i.test(error)) return { state: 'no ledger' };
    if (result.error || (result.status !== 0 && args[0] !== 'verify')) return { state: 'unavailable', reason: error || `process failed: ${args[0]}` };
    let data;
    try { data = JSON.parse(result.stdout); } catch { return { state: 'unavailable', reason: error || `invalid JSON from ${args[0]}` }; }
    const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
    const valid = data && typeof data.ledger === 'string' && data.ledger.length > 0 && (args[0] === 'list'
      ? Array.isArray(data.tasks) && data.tasks.every((t) => t && typeof t.stage === 'string')
      : args[0] === 'who' ? Array.isArray(data.claims) && data.claims.every((c) => c && typeof c.task === 'string' && typeof c.actor?.id === 'string' && (c.expires === null || typeof c.expires === 'string') && typeof c.expired === 'boolean')
        : typeof data.ok === 'boolean' && strings(data.problems) && strings(data.warnings));
    if (!valid) return { state: 'unavailable', reason: `invalid output from ${args[0]}` };
    if (result.status !== 0 && args[0] === 'verify' && !data.problems.length) return { state: 'unavailable', reason: error || 'process failed: verify' };
    results.push(data);
  }
  const [list, who, verifyResult] = results;
  if (results.some((r) => r.ledger !== list.ledger)) return { state: 'unavailable', reason: 'backlog ledger tips differ' };
  const counts = new Map();
  // Parents are not work: their stage follows their children. A row without `children` (an older script) is a leaf.
  const leaves = list.tasks.filter((t) => !t.children?.length);
  for (const task of leaves) counts.set(task.stage, (counts.get(task.stage) ?? 0) + 1);
  const stages = Object.fromEntries(counts);
  const claims = who.claims.map((c) => ({ task: c.task, actor: c.actor.id, expires: c.expires, expired: c.expired }));
  return { state: 'ok', ledger: list.ledger, stages, parents: list.tasks.length - leaves.length, claims, verify: verifyResult };
}

function agentAuth() {
  const claude = run('claude', ['auth', 'status'], { allowFail: true });
  let loggedIn = false;
  try { loggedIn = JSON.parse(claude.stdout).loggedIn; } catch {}
  const codex = run('codex', ['login', 'status'], { allowFail: true });
  return { claude: loggedIn, codex: codex.ok && /logged in/i.test(codex.stdout + codex.stderr) };
}

function claudePlugins(project) {
  const res = run('claude', ['plugin', 'list', '--json'], { allowFail: true, cwd: project });
  try { return JSON.parse(res.stdout); } catch { return null; }
}

function codexTrusted(project) {
  const file = path.join(userHome(), '.codex/config.toml');
  if (!exists(file)) return false;
  const key = project.replaceAll('\\', '\\\\').toLowerCase();
  const text = fs.readFileSync(file, 'utf8').toLowerCase();
  return text.includes(`[projects.'${project.toLowerCase()}']`) || text.includes(`[projects."${key}"]`);
}

// The RTK that the user's Claude hook runs: its executable (a bare rtk resolves on PATH) and its version.
export function claudeRtk(home, versionOf) {
  const file = path.join(home, '.claude/settings.json');
  if (!exists(file)) return null;
  let settings;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { unreadable: true }; }
  const hooks = [];
  const visit = (v) => {
    if (typeof v === 'string') { if (/\brtk(\.exe)?"?\s+hook claude/.test(v)) hooks.push(v); }
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  visit(settings);
  if (!hooks.length) return null;
  const exe = hooks[0].match(/^(.*?)\s*hook claude/)[1].trim().replace(/^"(.*)"$/, '$1') || 'rtk';
  return { exe, bare: !/[\\/]/.test(exe), version: versionOf(exe) };
}

export function rtkVersion(exe) {
  return run(exe, ['--version'], { allowFail: true, timeout: 10000 }).stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null;
}

// The row's text and warnings for the RTK the Claude hook runs, against the pinned version.
export function rtkHookReport(hook, pinned) {
  if (!hook) return { active: 'claude: no hook', warnings: [] };
  if (hook.unreadable) return { active: 'claude: user settings unreadable', warnings: ['the user Claude settings are not valid JSON; the RTK the Claude hook runs is unknown'] };
  const where = hook.bare ? 'PATH' : hook.exe;
  if (!hook.version) return { active: `claude: user hook runs rtk of unknown version (${where})`, warnings: [`could not read the version of the RTK the Claude hook runs (${where})`] };
  const warnings = hook.version === pinned ? [] : [`the Claude hook runs rtk ${hook.version} (${where}); the pinned version is ${pinned}`];
  return { active: `claude: user hook runs rtk ${hook.version} (${where})`, warnings };
}

// One line per Claude step, with counts only.
export function stepLine(s) {
  const head = `${s.node} (${s.provider ?? 'provider unknown'})`;
  if (s.boundary === 'not-measured') return `${head}: not measured: ${s.reason}.`;
  if (s.boundary === 'not-run') return `${head}: not run (${s.reason}).`;
  if (s.boundary === 'unknown') return `${head}: boundary unknown: ${s.reason}.`;
  const c = s.counts;
  const align = c.alignmentUnknown ? `; alignment unknown ${c.alignmentUnknown}` : '';
  const other = c.otherSkillCalls ? `, other skill calls ${c.otherSkillCalls}` : '';
  return `${head}: shell ${c.shell}, rewritten ${c.rewritten}, piped ${c.piped} (rewritten part ${c.rewrittenPart}, of which partly ${c.partly}; raw ${c.raw}${align}), unmatched hook ${c.unmatchedHook}, skills ${c.skills.length ? c.skills.join(', ') : 'none'}${other}.`;
}

function pushState(project, id) {
  const base = git(project, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').stdout.trim()
    || (git(project, 'rev-parse', '--verify', 'origin/main').ok ? 'origin/main' : '');
  if (!base) return 'no git remote: worktree runs need one (or --no-worktree)';
  const shown = git(project, 'show', `${base}:.harness/ledger.json`);
  if (!shown.ok) return `not pushed: ${base} has no ledger`;
  return JSON.parse(shown.stdout).release === id ? `pushed to ${base}` : `not pushed: ${base} has ${JSON.parse(shown.stdout).release}`;
}

export function skillWarnings(project, ledger) {
  const warnings = [];
  const root = path.join(project, '.claude/skills');
  const owned = new Set(Object.keys(ledger.files).map((file) => /^\.claude\/skills\/([^/]+)\//.exec(file)?.[1]).filter(Boolean));
  const repo = git(project, 'rev-parse', '--is-inside-work-tree');
  if (!repo.ok && !/not a git repository/i.test(repo.stderr)) throw new Error(`git rev-parse failed: ${repo.stderr}`);
  if (repo.ok && repo.stdout.trim() === 'true' && exists(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || owned.has(entry.name)) continue;
      const tracked = git(project, 'ls-files', '--', `:(literal).claude/skills/${entry.name}/`);
      if (!tracked.ok) throw new Error(`git ls-files failed: ${tracked.stderr}`);
      if (!tracked.stdout.trim()) warnings.push(`untracked project skill ${entry.name} will be missing from git worktrees: a tracked .claude/skills directory stops Claude Code reading through to untracked skills in the main checkout`);
    }
  }
  for (const name of owned) {
    if (name.startsWith('hb-')) continue;
    const local = path.join(root, name);
    const personal = path.join(userHome(), '.claude/skills', name);
    if (exists(local) && exists(personal) && treeHash(local) !== treeHash(personal)) warnings.push(`personal skill ${name} takes precedence over the pinned project copy and has different content`);
  }
  return warnings;
}

export function instructionWarnings(project) {
  const names = ['AGENTS.md', 'CLAUDE.md'];
  const present = names.filter((name) => exists(path.join(project, name)));
  const noFile = 'no project instruction file: commit an AGENTS.md (and a CLAUDE.md that imports it) so every agent, machine and workflow worktree sees the project\'s rules';
  const notCommitted = `project instruction file not committed: ${present.join(', ')} exist only in this checkout; workflow worktrees and other machines do not see them`;
  const repo = git(project, 'rev-parse', '--is-inside-work-tree');
  if (!repo.ok && !/not a git repository/i.test(repo.stderr)) throw new Error(`git rev-parse failed: ${repo.stderr}`);
  if (!(repo.ok && repo.stdout.trim() === 'true')) return present.length ? [] : [noFile];
  if (!present.length) return [noFile];
  const tracked = git(project, 'ls-files', '--', ...names.map((name) => `:(literal)${name}`));
  if (!tracked.ok) throw new Error(`git ls-files failed: ${tracked.stderr}`);
  const trackedNames = new Set(tracked.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  return present.some((name) => trackedNames.has(name)) ? [] : [notCommitted];
}

const LEFTOVER = ': remove it in the Archon Web UI; agents: find the probe or scratch run that registered it and give it its own ARCHON_HOME';

// One warning for each Archon project whose folder is gone or lies in one of the temporary roots. A root matches
// by path prefix ending at a separator, and case-insensitively on Windows.
export function projectWarnings(projects, { roots, exists: present }) {
  const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const inside = (dir, root) => {
    const d = key(dir);
    const r = key(root);
    return d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  };
  return projects.flatMap((p) => {
    const folder = p.default_cwd;
    if (typeof folder !== 'string' || !present(folder)) return [`Archon project ${p.name} at ${folder} has no folder${LEFTOVER}`];
    if (roots.some((root) => inside(folder, root))) return [`Archon project ${p.name} at ${folder} is in a temporary folder${LEFTOVER}`];
    return [];
  });
}

// One warning per file that lists Archon worktree entries whose folder is gone. hb reports them and never edits the file.
export function gitConfigWarnings(counts) {
  return counts.filter((c) => c.count > 0).map(({ origin, count }) => `${count} stale Archon worktree entr${count === 1 ? 'y' : 'ies'} in ${origin}; hb never edits this file, remove those lines yourself`);
}

// `home`, `versionOf` and `external` are injected by tests: the user's home, the RTK version reader, and the Archon, Claude
// and Codex queries that would start those programs.
export function doctor(project, { home = os.homedir(), versionOf = rtkVersion, external = {} } = {}) {
  const { spend = () => todaySpend(project), projects = () => archonProjects(project), auth = agentAuth, plugins = () => claudePlugins(project) } = external;
  const active = readActive(project);
  const ledger = readLedger(project);
  const report = { project, active: active.release, previous: active.previous ?? null, components: [], warnings: [], drift: verify(project), backlog: backlogReport(project) };
  try { report.spend = spend(); } catch (e) { report.spend = { unavailable: e.message.split('\n')[0].trim() }; }
  if (report.backlog.state === 'ok') report.warnings.push(...report.backlog.verify.problems.map((p) => `backlog: ${p}`));
  report.warnings.push(...skillWarnings(project, ledger));
  report.warnings.push(...instructionWarnings(project));
  // Probe and scratch runs leave projects in temporary folders; the person's Archon home is the one listed here.
  try {
    const roots = [os.tmpdir(), process.env.HB_TEST_TMP, path.join(userHome(), '.dev-harness', 'test-tmp'), path.join(os.homedir(), '.dev-harness', 'test-tmp')];
    report.warnings.push(...projectWarnings(projects(), { roots: roots.filter(Boolean), exists }));
  } catch (e) { report.archonProjects = { unavailable: e.message.split('\n')[0].trim() }; }
  try { report.warnings.push(...gitConfigWarnings(staleSafeDirectories(personalFiles(process.env)))); }
  catch (e) { report.warnings.push(`the Git settings could not be read for Archon worktree entries: ${e.message.split('\n')[0].trim()}`); }
  if (!active.release) return report;
  if (!exists(path.join(releasePath(project, active.release), 'release.json'))) {
    report.warnings.push(`active release ${active.release} is missing; rebuild required`);
    return report;
  }
  const release = readJson(path.join(releasePath(project, active.release), 'release.json'));
  const checks = readJson(path.join(releasePath(project, active.release), 'archon/harness/.shared/checks.json'), {});
  if (!Object.keys(checks).length) report.warnings.push('set checks in harness.json');
  const local = readLocal(project);
  const authState = auth();
  const pluginList = plugins();
  const exercised = new Set();
  const { lines, malformed } = readRuns(path.join(project, '.harness/runs.jsonl'));
  const passed = lines.filter((r) => r.release === release.id && r.verdict === 'passed');
  if (passed.length) ['archon', 'workflows', 'policy'].forEach((c) => exercised.add(c));
  if (passed.some((r) => r.workflow === 'harness-task')) ['ds', 'ponytail', 'egm'].forEach((c) => exercised.add(c));
  // The latest passed harness-task and harness-groom runs on this release: their Claude steps, read from transcripts.
  report.evidence = ['harness-task', 'harness-groom'].map((workflow) => workflowEvidence({ workflow, release: release.id, lines, malformed, home }));
  for (const e of report.evidence) {
    if (e.steps) e.steps = e.steps.map((s) => ({ ...s, line: stepLine(s) }));
    report.warnings.push(...(e.steps ?? []).flatMap((s) => s.warnings.map((w) => `${e.workflow} ${s.node}: ${w}`)));
  }
  const rtk = rtkExercised(report.evidence);

  for (const [id, c] of Object.entries(release.components)) {
    const row = { id, kind: c.kind, version: c.version, enabled: c.enabled, installed: 'n/a', authenticated: 'n/a', active: 'n/a', exercised: exercised.has(id) && ['plugin', 'skills'].includes(c.kind) ? 'workflow (codex)' : exercised.has(id) };
    if (c.kind === 'tool') {
      row.installed = toolInstalled(id, release.tools[id]);
      if (id === 'rtk') {
        const hook = rtkHookReport(claudeRtk(home, versionOf), release.tools?.rtk?.version);
        row.active = hook.active;
        report.warnings.push(...hook.warnings);
        row.exercised = rtk.reason ? `${rtk.value} (${rtk.reason})` : rtk.value;
        row.active += local.entries.some((e) => e.kind === 'codex-hook') ? ', codex: project hook (needs /hooks trust)' : ', codex: no hook';
      }
      if (id === 'archon') row.authenticated = `codex ${authState.codex}, claude ${authState.claude}`;
    } else if (c.kind === 'plugin' && c.enabled) {
      const plugin = release.plugins.find((p) => p.id === id);
      if (!plugin) { report.components.push(row); continue; }
      row.installed = Object.keys(ledger.files).some((f) => f.startsWith(`.claude/skills/${plugin.dir}/`));
      const seen = pluginList?.find((p) => p.id === `${plugin.name}@skills-dir`);
      row.active = pluginList === null ? 'unknown' : seen ? (seen.errors?.length ? `error: ${seen.errors[0]}` : `claude: ${seen.enabled ? 'loaded' : 'disabled'}`) : 'claude: not loaded';
      const other = pluginList?.find((p) => p.id.startsWith(`${plugin.name}@`) && !p.id.endsWith('@skills-dir'));
      if (other) report.warnings.push(`${other.id} has the same name as hb-${id} and takes precedence over it`);
    } else if (c.kind === 'skills' && c.enabled) {
      const names = Object.keys(release.skills).filter((s) => release.skills[s].component === id);
      const reused = Object.keys(ledger.reused).length;
      row.installed = `${names.length} skills, ${reused} surface copies reused from user`;
      for (const [key, hash] of Object.entries(ledger.reused)) {
        const [surface, name] = key.split(':');
        const dir = path.join(userHome(), surface === 'claude' ? '.claude/skills' : '.agents/skills', name);
        if (!exists(dir) || treeHash(fs.realpathSync(dir)) !== hash) report.warnings.push(`user copy of ${name} (${surface}) no longer matches the lock`);
      }
    } else if (!c.enabled) {
      const missing = (c.blockedBy ?? []).filter((b) => !onPath(b));
      row.active = missing.length ? `blocked: missing ${missing.join(', ')}` : 'disabled';
    } else if (c.kind === 'workflows') {
      row.installed = exists(path.join(project, '.archon/workflows/harness/harness-task/harness-task.yaml'));
      row.active = pushState(project, release.id);
    } else if (c.kind === 'policy') {
      row.active = `claude: ${pluginList?.some((p) => p.id === 'hb-core@skills-dir') ? 'session hook' : 'not loaded'}, codex: ${codexTrusted(project) ? 'config block' : 'project not trusted'}`;
    }
    if (c.kind === 'backlog' && report.backlog.state === 'ok') row.active = `ledger ${report.backlog.ledger.slice(0, 12)}`;
    report.components.push(row);
  }
  if (pluginList && !pluginList.some((p) => p.id === 'hb-core@skills-dir')) {
    report.warnings.push('hb-* plugins are not loading: accept the Claude Code workspace trust dialog in this folder');
  }
  report.warnings.push(...(local.skipped ?? []));
  return report;
}

export function printDoctor(r) {
  console.log(`project ${r.project}\nactive  ${r.active ?? 'none'}  previous ${r.previous ?? 'none'}`);
  console.log(r.spend.unavailable ? `spend unavailable: ${r.spend.unavailable}` : spendLine(r.spend, r.spend));
  if (r.archonProjects) console.log(`archon projects unavailable: ${r.archonProjects.unavailable}`);
  console.log(r.backlog.state === 'ok' ? `backlog ledger ${r.backlog.ledger} stages ${JSON.stringify(r.backlog.stages)} parents ${r.backlog.parents} claims ${r.backlog.claims.length}` : `backlog ${r.backlog.state}${r.backlog.reason ? `: ${r.backlog.reason}` : ''}`);
  if (r.backlog.state === 'ok') for (const c of r.backlog.claims) console.log(`claim ${c.task} ${c.actor} expires=${c.expires ?? 'none'} expired=${c.expired}`);
  for (const c of r.components) {
    console.log(`${c.id.padEnd(11)} ${String(c.version).padEnd(20)} enabled=${c.enabled} installed=${c.installed} auth=${c.authenticated} active=${c.active} exercised=${c.exercised}`);
  }
  for (const e of r.evidence ?? []) {
    if (e.problem) console.log(`${e.workflow}: ${e.problem}; no step lines`);
    else {
      console.log(`${e.workflow}: run ${e.run} (passed ${e.at})`);
      for (const s of e.steps) console.log(s.line);
    }
  }
  for (const w of r.warnings) console.log(`warn  ${w}`);
  for (const d of r.drift) console.log(`drift ${d}`);
  if (!r.drift.length) console.log('drift none');
}
