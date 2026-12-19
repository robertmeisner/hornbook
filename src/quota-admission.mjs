import { pacedAccounts } from './launch-admission.mjs';
import { chargeMode } from './limits.mjs';
import { pacingOf, readQuota, recoveryLine, workflowAccounts } from './quota.mjs';

// Use the steps and environment of the actual launch, not the conventional release map.
export function quotaStop(release, selection, steps, env, now = Date.now()) {
  const modelSource = selection ? null : release.archon?.modelSource;
  const { launch } = workflowAccounts({ modelSource, models: { launch: steps } });
  const accounts = pacedAccounts(selection?.accounts, launch).filter((name) =>
    name !== 'claude' || chargeMode(['claude'], env) !== 'charged');
  if (!accounts.length) return null;
  const { rows } = readQuota({ env, now });
  const stop = pacingOf(rows, accounts, now);
  if (stop?.level !== 'stop') return null;
  const allowed = release.providerProfiles?.profiles.map(({ id }) => id) ?? [];
  return `quota ${stop.reading}\n${recoveryLine(stop, { allowed, default: selection?.id ?? allowed[0] })}\n--override-quota bypasses only this local quota check for this invocation`;
}
