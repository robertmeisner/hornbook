import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sha256 } from '../../src/util.mjs';

export const datasetName = 'swe-bench/swe-bench-verified';
const adapter = 'harbor-swebench-v0.27.0';
const exportFiles = ['environment/Dockerfile', 'instruction.md', 'solution/solve.sh', 'task.toml', 'tests/config.json', 'tests/test.sh'];
const exportEntries = [...exportFiles, 'environment', 'solution', 'tests'].sort();
const commit = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
const instanceId = /^[\w.-]+__[\w.-]+-\d+$/;

const issueLines = text => text.trim().split(/\r?\n/).map(line => line.trimStart()).join('\n');

function trustedFile(root, name) {
  let path = root;
  for (const piece of name.split('/')) {
    path = join(path, piece);
    if (lstatSync(path).isSymbolicLink()) throw new Error(`Symbolic link in staged input: ${name}`);
  }
  if (!lstatSync(path).isFile()) throw new Error(`Expected a staged file: ${name}`);
  return readFileSync(path);
}

// Shared by the preview, local admission and the offline verifier handoff.
export function validateStagedInputs(config, plan, { initializePreview = false } = {}) {
  const { dataset } = config;
  if (!hash.test(dataset?.snapshotSha256 ?? '') || typeof dataset.snapshot !== 'string') {
    throw new Error('Expected an independently recorded dataset snapshot digest');
  }
  if (plan.mode === 'subscription-preview' && plan.dataset.snapshotSha256 !== dataset.snapshotSha256) {
    throw new Error('Dataset snapshot digest differs from the subscription preview');
  }
  const raw = readFileSync(dataset.snapshot);
  if (sha256(raw) !== dataset.snapshotSha256) throw new Error('Dataset snapshot digest mismatch');
  const snapshot = JSON.parse(raw);
  if (snapshot.dataset !== datasetName || snapshot.adapter !== adapter || snapshot.revision !== dataset.revision ||
      !snapshot.instances || Array.isArray(snapshot.instances)) throw new Error('Dataset snapshot identity mismatch');
  const staged = readdirSync(dataset.path, { withFileTypes: true }).filter(entry => instanceId.test(entry.name));
  const ids = Object.keys(snapshot.instances).sort();
  if (staged.some(entry => !entry.isDirectory()) || ids.join() !== staged.map(entry => entry.name).sort().join()) {
    throw new Error('Staged export does not match snapshot instance IDs');
  }
  if (plan.dataset.name !== datasetName || plan.dataset.revision !== dataset.revision ||
      !plan.ids.length || new Set(plan.ids).size !== plan.ids.length || plan.ids.some(id => !ids.includes(id))) {
    throw new Error('Plan selection does not match the staged snapshot');
  }
  if (!Number.isSafeInteger(plan.perArm.seconds) || plan.perArm.seconds < 1 || plan.perArm.seconds > 86_400 ||
      !Number.isSafeInteger(plan.perArm.cpus) || plan.perArm.cpus < 1 || !Number.isSafeInteger(plan.perArm.cpus * 1e9) ||
      !Number.isSafeInteger(plan.perArm.memoryMb) || plan.perArm.memoryMb < 1 ||
      !Number.isSafeInteger(plan.perArm.memoryMb * 1024 * 1024)) throw new Error('Invalid solver resource limits');
  const selected = new Map();
  for (const id of ids) {
    const root = join(dataset.path, id);
    const entries = readdirSync(root, { recursive: true }).map(name => name.replaceAll(sep, '/'));
    if (entries.sort().join('\0') !== exportEntries.join('\0') ||
        Object.keys(snapshot.instances[id] ?? {}).sort().join('\0') !== exportFiles.join('\0')) {
      throw new Error(`Staged export files do not match the snapshot for ${id}`);
    }
    const files = Object.fromEntries(exportFiles.map(path => [path, trustedFile(root, path)]));
    if (exportFiles.some(path => sha256(files[path]) !== snapshot.instances[id][path])) {
      throw new Error(`Staged export digest mismatch for ${id}`);
    }
    if (plan.ids.includes(id)) selected.set(id, files);
  }
  const instances = plan.ids.map(id => {
    const files = selected.get(id);
    const row = JSON.parse(files['tests/config.json']);
    const expected = { FAIL_TO_PASS: row.FAIL_TO_PASS, PASS_TO_PASS: row.PASS_TO_PASS };
    const instruction = new TextDecoder('utf-8', { fatal: true }).decode(files['instruction.md']);
    const source = config.sources?.[id];
    if (row.instance_id !== id || !commit.test(row.base_commit ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(row.repo ?? '') ||
        !instruction.trim() || typeof row.problem_statement !== 'string' ||
        issueLines(instruction) !== issueLines(row.problem_statement) || !expected.FAIL_TO_PASS?.length ||
        !Object.values(expected).every(tests => Array.isArray(tests) && tests.every(name => typeof name === 'string')) ||
        typeof source?.path !== 'string' || !imageId.test(source.verifierImage ?? '') ||
        !Number.isSafeInteger(source.verifierSeconds) || source.verifierSeconds <= 0 || source.verifierSeconds > 86_400) {
      throw new Error(`Invalid selected instance inputs for ${id}`);
    }
    return { id, repo: row.repo, base: row.base_commit, instruction, instructionSha256: sha256(files['instruction.md']),
      source, expected, testSha256: sha256(files['tests/test.sh']), configSha256: sha256(files['tests/config.json']) };
  });
  const instancePins = Object.fromEntries(instances.map(({ id, repo, base, instructionSha256, source }) =>
    [id, { repo, base, instructionSha256, verifierImage: source.verifierImage, verifierSeconds: source.verifierSeconds }]));
  if (plan.mode === 'subscription-preview' && !initializePreview && !isDeepStrictEqual(plan.instances, instancePins)) {
    throw new Error('Verifier inputs differ from the subscription preview');
  }
  Object.assign(plan.dataset, { adapter, snapshotSha256: dataset.snapshotSha256 });
  plan.instances = instancePins;
  return instances;
}
