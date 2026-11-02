import fs from 'node:fs';
import path from 'node:path';
import { diffLocks } from './resolve.mjs';
import { exists, readJson, walk } from './util.mjs';

export function diffReleases(a, b) {
  const releases = [a, b].map((dir) => readJson(path.join(dir, 'release.json')));
  const text = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  const workflowDir = 'archon/harness';
  const files = [...new Set([a, b].flatMap((dir) => walk(path.join(dir, workflowDir)).filter((f) => /\.ya?ml$/.test(f))))].sort();
  const workflows = Object.fromEntries(files.map((f) => {
    const file = `${workflowDir}/${f}`;
    return [f, !exists(path.join(a, file)) ? 'added' : !exists(path.join(b, file)) ? 'removed' : text(a, file) === text(b, file) ? 'unchanged' : 'changed'];
  }));
  const checks = [a, b].map((dir) => readJson(path.join(dir, workflowDir, '.shared/checks.json'), {}));
  return {
    components: diffLocks(...[a, b].map((dir) => readJson(path.join(dir, 'harness.lock.json')).components)),
    policy: text(a, 'policy.md') === text(b, 'policy.md') ? 'unchanged' : 'changed',
    workflows,
    checks: Object.fromEntries([...new Set([...Object.keys(checks[0]), ...Object.keys(checks[1])])].sort().filter((key) => checks[0][key] !== checks[1][key]).map((key) => [key, { from: checks[0][key] ?? null, to: checks[1][key] ?? null }])),
    archon: Object.fromEntries(['provider', 'model', 'effort'].map((key) => [key, { from: releases[0].archon[key] ?? null, to: releases[1].archon[key] ?? null }])),
  };
}

export function printDiff(diff) {
  console.log(`Components:\n${diff.components.join('\n') || '(unchanged)'}\nPolicy: ${diff.policy}\nWorkflows:`);
  for (const [file, status] of Object.entries(diff.workflows)) console.log(`  ${file}: ${status}`);
  console.log('Checks:');
  for (const [key, value] of Object.entries(diff.checks)) console.log(`  ${key}: ${JSON.stringify(value.from)} -> ${JSON.stringify(value.to)}`);
  console.log('Archon:');
  for (const [key, value] of Object.entries(diff.archon)) console.log(`  ${key}: ${JSON.stringify(value.from)} -> ${JSON.stringify(value.to)}`);
}
