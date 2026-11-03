import fs from 'node:fs';
import path from 'node:path';
import { readActive, readLedger, readLocal, releasePath, verify } from './project.mjs';
import { toolInstalled, toolPath } from './tools.mjs';
import { exists, git, hashFile, readJson, run, treeHash, userHome } from './util.mjs';

const onPath = (cmd) => run(process.platform === 'win32' ? 'where' : 'which', [cmd], { allowFail: true }).ok;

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

function userHookHasRtk() {
  const file = path.join(userHome(), '.claude/settings.json');
  return exists(file) && /rtk hook claude/.test(fs.readFileSync(file, 'utf8'));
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

export function doctor(project) {
  const active = readActive(project);
  const ledger = readLedger(project);
  const report = { project, active: active.release, previous: active.previous ?? null, components: [], warnings: [], drift: verify(project) };
  report.warnings.push(...skillWarnings(project, ledger));
  if (!active.release) return report;
  if (!exists(path.join(releasePath(project, active.release), 'release.json'))) {
    report.warnings.push(`active release ${active.release} is missing; rebuild required`);
    return report;
  }
  const release = readJson(path.join(releasePath(project, active.release), 'release.json'));
  const checks = readJson(path.join(releasePath(project, active.release), 'archon/harness/.shared/checks.json'), {});
  if (!Object.keys(checks).length) report.warnings.push('set checks in harness.json');
  const local = readLocal(project);
  const auth = agentAuth();
  const plugins = claudePlugins(project);
  const exercised = new Set();
  const runs = path.join(project, '.harness/runs.jsonl');
  const lines = exists(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  const passed = lines.filter((r) => r.release === release.id && r.verdict === 'passed');
  if (passed.length) ['archon', 'workflows', 'policy'].forEach((c) => exercised.add(c));
  if (passed.some((r) => r.workflow === 'harness-task')) ['ds', 'ponytail', 'egm'].forEach((c) => exercised.add(c));

  for (const [id, c] of Object.entries(release.components)) {
    const row = { id, kind: c.kind, version: c.version, enabled: c.enabled, installed: 'n/a', authenticated: 'n/a', active: 'n/a', exercised: exercised.has(id) && ['plugin', 'skills'].includes(c.kind) ? 'workflow (codex)' : exercised.has(id) };
    if (c.kind === 'tool') {
      row.installed = toolInstalled(id, release.tools[id]);
      if (id === 'rtk') {
        row.active = userHookHasRtk() ? 'claude: user-level hook' : 'claude: no hook';
        row.active += local.entries.some((e) => e.kind === 'codex-hook') ? ', codex: project hook (needs /hooks trust)' : ', codex: no hook';
      }
      if (id === 'archon') row.authenticated = `codex ${auth.codex}, claude ${auth.claude}`;
    } else if (c.kind === 'plugin' && c.enabled) {
      const plugin = release.plugins.find((p) => p.id === id);
      if (!plugin) { report.components.push(row); continue; }
      row.installed = Object.keys(ledger.files).some((f) => f.startsWith(`.claude/skills/${plugin.dir}/`));
      const seen = plugins?.find((p) => p.id === `${plugin.name}@skills-dir`);
      row.active = plugins === null ? 'unknown' : seen ? (seen.errors?.length ? `error: ${seen.errors[0]}` : `claude: ${seen.enabled ? 'loaded' : 'disabled'}`) : 'claude: not loaded';
      const other = plugins?.find((p) => p.id.startsWith(`${plugin.name}@`) && !p.id.endsWith('@skills-dir'));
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
      row.active = `claude: ${plugins?.some((p) => p.id === 'hb-core@skills-dir') ? 'session hook' : 'not loaded'}, codex: ${codexTrusted(project) ? 'config block' : 'project not trusted'}`;
    }
    report.components.push(row);
  }
  if (plugins && !plugins.some((p) => p.id === 'hb-core@skills-dir')) {
    report.warnings.push('hb-* plugins are not loading: accept the Claude Code workspace trust dialog in this folder');
  }
  report.warnings.push(...(local.skipped ?? []));
  return report;
}

export function printDoctor(r) {
  console.log(`project ${r.project}\nactive  ${r.active ?? 'none'}  previous ${r.previous ?? 'none'}`);
  for (const c of r.components) {
    console.log(`${c.id.padEnd(11)} ${String(c.version).padEnd(20)} enabled=${c.enabled} installed=${c.installed} auth=${c.authenticated} active=${c.active} exercised=${c.exercised}`);
  }
  for (const w of r.warnings) console.log(`warn  ${w}`);
  for (const d of r.drift) console.log(`drift ${d}`);
  if (!r.drift.length) console.log('drift none');
}
