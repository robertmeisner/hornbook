// Only a model step's own provider failure counts. A shell gate can quote that entire line.
const providerFailure = /^(?:(?:agent |loop )?node '[^']+' failed: |loop (?:'[^']+' )?iteration \d+ failed: ){1,2}provider reported [\w-]+: /i;
const rejection = /\brefresh_token_(?:expired|reused|invalidated)\b|\brefresh token (?:(?:was |has been |is )?(?:expired|revoked|invalidated|already used)|has expired|has already been used)\b/i;
// Older builds may lack bindings. Only these task steps ran a model.
const taskModel = /^(?:implement(?:-continue)?|(?:review|fix)-r\d+)$/;
const cause = 'Codex rejected the session refresh';
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
// Keep the provider attribution used by hb runs report.
const safeError = (step) => `Node '${step}' failed: provider reported auth: ${cause}`;

// Use the full error before the host shortens it, or the evidence left in an older record.
// Return a copy so reading a historical failure never changes the original.
export function codexRefresh(record) {
  const errors = Object.entries(record.nodeErrors ?? {});
  const accounts = record.profile?.accounts ?? record.provenance?.profile?.accounts;
  const excludesCodex = Array.isArray(accounts) && accounts.length && accounts.every((a) => a?.provider && a.provider !== 'codex');
  const rejected = errors.filter(([step, error]) => {
    const provider = record.bindings?.[step]?.provider ?? record.steps?.[step]?.provider;
    if (provider ? provider !== 'codex' : excludesCodex || !taskModel.test(step)) return false;
    if ((record.nodes?.[step] ?? record.steps?.[step]?.state ?? 'failed') !== 'failed' || typeof error !== 'string') return false;
    const message = oneLine(error);
    if (!providerFailure.test(message)) return false;
    if (message === safeError(step) || rejection.test(message)) return true;
    // A preview can complete a cut provider error only when it repeats the saved prefix.
    const preview = record.outputs?.[step];
    if (![300, 1000].includes(error.length) || typeof preview !== 'string') return false;
    const full = oneLine(preview);
    return full.startsWith(message) && rejection.test(full);
  });
  if (!rejected.length) return null;

  // failedNode in gate.mjs copies the first 300 characters, sometimes before the rejection itself.
  const prefixes = rejected.map(([step, error]) => [step, oneLine(error).slice(0, 300)]);
  const echoes = (text) => typeof text === 'string' && prefixes.some(([step, prefix]) =>
    text.includes(`${step} failed: `) || oneLine(text).includes(prefix));
  // These gates run implement-complete or rounds-ok and can retain only the tail of failedNode.
  const affected = new Map();
  for (const [step] of rejected) {
    affected.set(step, safeError(step));
    if (step === 'implement') affected.set('implement-result', cause).set('final-gate', cause);
    const round = /^(?:review|fix)-(r\d+)$/.exec(step);
    if (round) affected.set(`review-cycle-check-${round[1]}`, cause).set('review-cycle', cause).set('final-gate', cause);
  }
  const source = { ...record, nodeErrors: { ...record.nodeErrors } };
  for (const [step, error] of errors) {
    if (!affected.has(step) && echoes(error)) affected.set(step, cause);
    if (affected.has(step)) source.nodeErrors[step] = affected.get(step);
  }
  // A preview can be just the tail of a gate error, without the step or provider prefix.
  if (record.outputs) source.outputs = Object.fromEntries(Object.entries(record.outputs).map(([step, text]) =>
    [step, text && (affected.has(step) || echoes(text)) ? cause : text]));
  const id = record.profile?.id ?? record.provenance?.profile?.id;
  const profile = typeof id === 'string' && /^[a-z][a-z0-9-]*$/.test(id) ? `profile ${id}` : 'this run';
  return { source, reason: `${cause} at ${rejected[0][0]}`, nextAction: `Run codex login with CODEX_HOME set for ${profile} and sign in to the same account` };
}
