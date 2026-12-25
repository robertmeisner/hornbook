import { pacedAccounts } from './launch-admission.mjs';
import { chargeMode } from './limits.mjs';
import path from 'node:path';
import { codexApiLogin } from './provider-profiles.mjs';
import { codexSessionsDir, pacingOf, readQuota, recoveryLine, workflowAccounts } from './quota.mjs';

// The usage limit that stops a launch (pacingOf's 'stop'), or null; hb brief passes the `rows` it already read (DH-2944).
// Use the steps and environment of the actual launch, not the conventional release map.
export function launchStop(release, selection, steps, env, now = Date.now(), rows = null) {
  const modelSource = selection ? null : release.archon?.modelSource;
  const { launch } = workflowAccounts({ modelSource, models: { launch: steps } });
  const accounts = pacedAccounts(selection?.accounts, launch).filter((name) =>
    name !== 'claude' || chargeMode(['claude'], env) !== 'charged');
  if (!accounts.length) return null;
  rows ??= readQuota({ env, now }).rows;
  let stop = pacingOf(rows, accounts, now);
  if (!selection && stop?.level === 'stop' && stop.account === 'codex' && codexApiLogin(path.dirname(codexSessionsDir(env)))) {
    stop = pacingOf(rows, accounts.filter((name) => name !== 'codex'), now);
  }
  return stop?.level === 'stop' ? stop : null;
}

export function quotaStop(release, selection, steps, env, now = Date.now()) {
  const stop = launchStop(release, selection, steps, env, now);
  if (!stop) return null;
  const allowed = release.providerProfiles?.profiles.map(({ id }) => id) ?? [];
  return `quota ${stop.reading}\n${recoveryLine(stop, { allowed, default: selection?.id ?? allowed[0] })}\n--override-quota bypasses only this local quota check for this invocation`;
}
