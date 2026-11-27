import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARCHON_DISABLED, archonEnv } from './archon.mjs';
import { PROVIDER_CLI } from './provider-cli.mjs';
import { install, verify } from './project.mjs';
import { toolInstalled, toolPath } from './tools.mjs';
import { git, readJson, run } from './util.mjs';

// A program that could not be started has no output to show, so the step says what is missing and what to do.
function startFailure(program, error) {
  const { title, install } = PROVIDER_CLI[program];
  const what = error.code === 'ENOENT' ? `${program} was not found on the PATH` : `${program} could not be started (${error.message})`;
  return `${title}: ${what}; ${install}, or run hb from a shell that has ${program} on the PATH`;
}

// Plugins and SessionStart hooks run before authentication, so an empty config needs no account.
function loadInClaude(dir, release, runCommand) {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-claude-'));
  try {
    const trusted = fs.realpathSync.native(dir).replaceAll('\\', '/');
    fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify({ projects: { [trusted]: { hasTrustDialogAccepted: true } } }));
    const env = { ...process.env, CLAUDE_CONFIG_DIR: config };
    const res = runCommand('claude', ['-p', 'x', '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--max-turns', '1'], { cwd: dir, env, allowFail: true });
    if (res.error) {
      const cause = startFailure('claude', res.error);
      return { problems: [cause], cause };
    }
    const events = res.stdout.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    const loaded = events.find((e) => e.subtype === 'init')?.plugins?.map((p) => p.source) ?? [];
    const problems = release.plugins.filter((p) => !loaded.includes(`${p.name}@skills-dir`)).map((p) => `${p.name} not loaded`);
    for (const e of events) {
      if (e.subtype === 'hook_response' && e.exit_code) problems.push(`${e.hook_name} hook exited ${e.exit_code}: ${String(e.output).slice(0, 160)}`);
    }
    return { problems };
  } finally {
    fs.rmSync(config, { recursive: true, force: true });
  }
}

// Validates a candidate in a disposable project, so the active harness is never involved.
export function validateRelease(releaseDir, runCommand = run) {
  const release = readJson(path.join(releaseDir, 'release.json'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-validate-'));
  const results = [];
  const step = (name, ok, detail = '', cause) => results.push({ name, ok, detail: String(detail).trim().slice(-600), ...(cause && { cause }) });
  try {
    git(dir, 'init', '-q');
    // An ESM host is the harder case: plugin .js files inherit its module type.
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
    install(dir, releaseDir);
    const drift = verify(dir);
    step('install and verify', drift.length === 0, drift.join(', '));
    for (const plugin of release.plugins) {
      const res = runCommand('claude', ['plugin', 'validate', path.join(dir, '.claude/skills', plugin.dir)], { allowFail: true });
      const cause = res.error && startFailure('claude', res.error);
      step(`claude plugin validate ${plugin.dir}`, res.ok, cause || (res.ok ? '' : res.stdout + res.stderr), cause);
    }
    if (release.plugins.length) {
      const load = loadInClaude(dir, release, runCommand);
      step('claude session loads plugins and hooks', load.problems.length === 0, load.problems.join('; '), load.cause);
    }
    if (!release.tools?.archon) step('archon validate', false, 'the release pins no Archon tool; add an archon tool component to the manifest');
    else if (toolInstalled('archon', release.tools.archon)) {
      for (const workflow of Object.keys(release.gates)) {
        const res = run(toolPath('archon', release.tools.archon), ['validate', 'workflows', workflow, '--cwd', dir], { allowFail: true, env: archonEnv() });
        const clean = res.ok && !/\bWARN(ING)?\b/.test(res.stdout + res.stderr);
        step(`archon validate ${workflow}`, clean, clean ? '' : res.stdout + res.stderr);
      }
    } else step('archon validate', false, release.components?.archon?.enabled === false ? ARCHON_DISABLED : 'Archon is not installed; run hb tools');
  } catch (err) {
    step('validation', false, err.message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { release: release.id, ok: results.every((r) => r.ok), results };
}
