// Only a model step's own provider failure counts. A shell gate can quote that entire line.
const providerFailure = /^(?:(?:Agent |Loop )?Node '[^']+'|Loop iteration \d+|Loop '[^']+' iteration \d+) failed: (?:Loop '[^']+' iteration \d+ failed: )?provider reported [\w-]+: /i;
const rejection = /\brefresh_token_(?:expired|reused|invalidated)\b|\brefresh token (?:has expired|(?:was|has been|is) (?:expired|revoked|invalidated|already used)|has already been used)\b/i;
const cause = 'Codex rejected the session refresh';
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

// Use the full error before the host shortens it, or the evidence left in an older record.
// Return a copy so reading a historical failure never changes the original.
export function codexRefresh(record) {
  const errors = Object.entries(record.nodeErrors ?? {});
  const rejected = errors.filter(([step, error]) => {
    const binding = record.bindings?.[step] ?? record.steps?.[step];
    if (binding && binding.provider !== 'codex') return false;
    if ((record.nodes?.[step] ?? binding?.state ?? 'failed') !== 'failed' || typeof error !== 'string') return false;
    const message = oneLine(error);
    return providerFailure.test(message) && (message === safeError(step) || rejection.test(message));
  });
  if (!rejected.length) return null;

  // failedNode in gate.mjs copies the first 300 characters, sometimes before the rejection itself.
  const echoes = rejected.map(([step, error]) => [step, oneLine(error).slice(0, 300)]);
  const clean = ([id, text]) => {
    for (const [step, prefix] of echoes) {
      if (id === step) return [id, safeError(step)];
      if (typeof text === 'string' && (text.includes(`${step} failed: `) || oneLine(text).includes(prefix))) return [id, cause];
    }
    return [id, text];
  };
  const source = { ...record, nodeErrors: Object.fromEntries(errors.map(clean)) };
  if (record.outputs) source.outputs = Object.fromEntries(Object.entries(record.outputs).map(clean));
  const id = record.profile?.id ?? record.provenance?.profile?.id;
  const profile = typeof id === 'string' && /^[a-z][a-z0-9-]*$/.test(id) ? `profile ${id}` : 'this run';
  return { source, reason: `${cause} at ${rejected[0][0]}`, nextAction: `Run codex login with CODEX_HOME set for ${profile} and sign in to the same account` };
}

// Keep the provider attribution used by hb runs report.
const safeError = (step) => `Node '${step}' failed: provider reported auth: ${cause}`;
