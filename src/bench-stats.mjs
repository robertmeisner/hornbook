import { createHash } from 'node:crypto';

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
