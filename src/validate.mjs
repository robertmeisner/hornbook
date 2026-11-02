import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { archonEnv } from './archon.mjs';
import { install, verify } from './project.mjs';
import { toolInstalled, toolPath } from './tools.mjs';
import { git, readJson, run } from './util.mjs';

// Validates a candidate in a disposable project, so the active harness is never involved.
export function validateRelease(releaseDir) {
  const release = readJson(path.join(releaseDir, 'release.json'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-validate-'));
  const results = [];
  const step = (name, ok, detail = '') => results.push({ name, ok, detail: String(detail).trim().slice(-600) });
  try {
    git(dir, 'init', '-q');
    install(dir, releaseDir);
    const drift = verify(dir);
    step('install and verify', drift.length === 0, drift.join(', '));
    for (const plugin of release.plugins) {
      const res = run('claude', ['plugin', 'validate', path.join(dir, '.claude/skills', plugin.dir)], { allowFail: true });
      step(`claude plugin validate ${plugin.dir}`, res.ok, res.ok ? '' : res.stdout + res.stderr);
    }
    if (toolInstalled('archon', release.tools.archon)) {
      for (const workflow of Object.keys(release.gates)) {
        const res = run(toolPath('archon', release.tools.archon), ['validate', 'workflows', workflow, '--cwd', dir], { allowFail: true, env: archonEnv() });
        step(`archon validate ${workflow}`, res.ok, res.ok ? '' : res.stdout + res.stderr);
      }
    } else step('archon validate', false, 'Archon is not installed; run hb tools');
  } catch (err) {
    step('validation', false, err.message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { release: release.id, ok: results.every((r) => r.ok), results };
}
