import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest();
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export function selectTasks(ids, count, seed) {
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !idPattern.test(id))) {
    throw new Error('Expected unique benchmark task IDs');
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > ids.length || typeof seed !== 'string' || !seed) {
    throw new Error('Expected a sample size within the dataset and a nonempty seed');
  }
  return ids.map(id => ({ id, rank: hash('selection', seed, id) }))
    .sort((a, b) => Buffer.compare(a.rank, b.rank))
    .slice(0, count).map(({ id }) => id);
}

const outcome = (attempt) => {
  if (attempt?.status === 'scored' && typeof attempt.success === 'boolean') return Number(attempt.success);
  if (['agent-failure', 'gate-failure', 'timeout'].includes(attempt?.status)) return 0;
  return null;
};

export function comparePairs(ids, attempts, seed, { plumbing = false } = {}) {
  const excluded = [];
  const differences = [];
  for (const id of ids) {
    const pair = attempts[id];
    const plain = outcome(pair?.plain);
    const harness = outcome(pair?.harness);
    if (plain === null || harness === null) {
      const reason = arm => arm ? arm.reason ?? arm.status : 'missing attempt';
      excluded.push({ id, ...(plain === null && { plain: reason(pair?.plain) }), ...(harness === null && { harness: reason(pair?.harness) }) });
    } else {
      differences.push(harness - plain);
    }
  }

  const completed = differences.length;
  const mean = completed ? differences.reduce((sum, value) => sum + value, 0) / completed : null;
  const samples = [];
  if (completed >= 2) {
    for (let i = 0; i < 10_000; i++) {
      let sum = 0;
      for (let j = 0; j < completed; j++) {
        const index = Math.floor(hash('bootstrap', seed, i, j).readUIntBE(0, 6) / 2 ** 48 * completed);
        sum += differences[index];
      }
      samples.push(sum / completed);
    }
    samples.sort((a, b) => a - b);
  }
  const interval95 = samples.length ? [samples[249], samples[9749]] : null;
  return {
    selected: ids.length, completed, excludedCount: excluded.length, excluded,
    potentialBias: excluded.length > 0, insufficientEvidence: completed < 2,
    mean, interval95,
    inconclusive: plumbing || excluded.length > 0 || !interval95 || (interval95[0] <= 0 && interval95[1] >= 0),
    plumbing,
  };
}

const statuses = ['scored', 'agent-failure', 'gate-failure', 'timeout', 'infrastructure-failure'];
const reasons = ['accounting', 'authorization', 'isolation', 'launch', 'groom', 'READY', 'claim', 'build', 'patch', 'verifier',
  'verifier-setup', 'verifier-report', 'oracle-reply-missing', 'oracle-reply-invalid', 'oracle-reply-binding', 'cleanup'];

function reportAttempt(attempt) {
  if (!attempt || !statuses.includes(attempt.status)) throw new Error('Invalid benchmark attempt status');
  if (attempt.status === 'scored' && typeof attempt.success !== 'boolean') throw new Error('Expected a binary verifier result');
  const out = { status: attempt.status };
  if (attempt.status === 'scored') out.success = attempt.success;
  if (reasons.includes(attempt.reason)) out.reason = attempt.reason;
  if (/^[a-f0-9]{64}$/.test(attempt.reportSha256 ?? '')) out.reportSha256 = attempt.reportSha256;
  for (const key of ['wallMs', 'inputTokens', 'outputTokens', 'nanoUsd']) {
    const value = attempt[key];
    out[key] = Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  return out;
}

export function saveComparison(scorecards, runId, plan, attempts) {
  if (!idPattern.test(plan.release?.id ?? '') || !/^[a-f0-9]{64}$/.test(plan.release?.content ?? '') || !idPattern.test(runId)) {
    throw new Error('Expected an identified release and run for the score card');
  }
  const root = join(scorecards, plan.release.id, plan.release.content);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, `heavy-${runId}.json`);
  const results = Object.fromEntries(plan.ids.filter(id => Object.hasOwn(attempts, id)).map(id => [id,
    Object.fromEntries(['plain', 'harness'].filter(arm => Object.hasOwn(attempts[id], arm))
      .map(arm => [arm, reportAttempt(attempts[id][arm])])),
  ]));
  const analysis = comparePairs(plan.ids, results, plan.seed, { plumbing: plan.mode === 'local' });
  const scratch = join(root, `.heavy-${randomUUID()}.tmp`);
  try {
    writeFileSync(scratch, JSON.stringify({ schema: 1, plan, attempts: results, analysis }, null, 2) + '\n',
      { flag: 'wx', mode: 0o600, flush: true });
    linkSync(scratch, file);
  } finally {
    rmSync(scratch, { force: true });
  }
  return file;
}
