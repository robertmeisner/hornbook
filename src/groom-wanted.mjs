// Whether a task still waits for a groom (DH-2241), read from its derived status (hb task status or show's derived):
// null when it does, else { kind, text } saying why not. The pump's re-read before a groom and the launch of a groom
// the pump started both ask it; `kind` lets the pump keep its own line for each reason.
export function groomUnwanted(s) {
  if (s?.stage !== 'REFINING' || s.condition) return { kind: 'stage', text: `it is ${s?.stage ?? 'of no known stage'}${s?.condition ? ` and ${s.condition}` : ''}` };
  if (s.groomHold) return { kind: 'hold', text: `it is held from grooming (${s.groomHold.reason})` };
  // A confirmed lane skips grooming when only the PO's approval is missing.
  const ready = s.gates?.find((gate) => gate.into === 'READY');
  if (s.fastLane?.selected && ready?.reasons.length === 1 && ready.reasons[0] === 'no PO approval for the current version') return { kind: 'fast-lane', text: "it is in the fast lane and waits only for its PO's approval" };
  return null;
}
