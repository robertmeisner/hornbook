import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectTasks } from './analysis.mjs';
import { inspectRelease } from './model.mjs';

export function makePlan(project, config) {
  const { dataset, releaseId, provider, model, gateway, count, seed, mode, perArm } = config;
  if (!['local', 'comparison', 'production'].includes(mode) || !/^[a-zA-Z0-9._-]+$/.test(model ?? '')) {
    throw new Error('Expected a benchmark mode and an exact model name');
  }
  if (!/^[a-f0-9]{40}$/.test(dataset?.revision ?? '') || typeof dataset?.path !== 'string') {
    throw new Error('Expected a Harbor SWE-bench Verified export and its immutable Git revision');
  }
  for (const key of ['nanoUsd', 'tokens', 'seconds', 'cpus', 'memoryMb']) {
    if (!Number.isSafeInteger(perArm?.[key]) || perArm[key] < (key === 'nanoUsd' && mode === 'local' ? 0 : 1)) {
      throw new Error(`Invalid per-arm limit: ${key}`);
    }
  }
  if (mode === 'local' && perArm.nanoUsd !== 0) throw new Error('Local plumbing must have no provider charge');
  const candidates = readdirSync(dataset.path, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[\w.-]+__[\w.-]+-\d+$/.test(entry.name))
    .map(entry => entry.name);
  for (const name of candidates) {
    for (const file of ['task.toml', 'instruction.md']) {
      if (!statSync(join(dataset.path, name, file), { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`Harbor export is missing ${file} for ${name}`);
      }
    }
  }
  const ids = selectTasks(candidates, count, seed);
  const estimatedMaxNanoUsd = perArm.nanoUsd * ids.length * 2;
  if (!Number.isSafeInteger(estimatedMaxNanoUsd)) throw new Error('Benchmark estimate is out of range');
  return {
    dataset: { name: 'swe-bench/swe-bench-verified', revision: dataset.revision },
    release: inspectRelease(project, releaseId, { provider, model, gateway }),
    seed, ids, provider, model, mode,
    perArm: Object.fromEntries(['nanoUsd', 'tokens', 'seconds', 'cpus', 'memoryMb'].map(key => [key, perArm[key]])),
    estimatedMaxUsd: estimatedMaxNanoUsd / 1e9,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [, , project, config] = process.argv;
    if (!project || !config || process.argv.length !== 4) {
      throw new Error('Usage: node benchmarks/heavy/plan.mjs <project> <plan.json>');
    }
    console.log(JSON.stringify(makePlan(project, JSON.parse(readFileSync(config, 'utf8'))), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
