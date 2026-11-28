import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comparePairs, selectTasks } from '../../src/bench-stats.mjs';

export { comparePairs, selectTasks };

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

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
