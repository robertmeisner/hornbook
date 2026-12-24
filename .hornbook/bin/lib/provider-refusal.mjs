// A provider's content-policy refusal, told from a failed step's one-line error text by the providers' own wordings
// (DH-1721). Only these exact substrings count; a broad pattern would call ordinary failures refusals.
export const REFUSAL_WORDINGS = [
  'This content was flagged for possible', // Codex (issue #180)
  'appears to violate our Usage Policy', // Claude Code
  'safeguards flagged this ', // Claude Code 2.1.354, "this message" or "this session" (DH-2824)
  '400 Content Exists Risk', // DeepSeek
];

// The first step whose error text holds a refusal wording, as { step, iteration, message }, or null.
export function refusalOf(nodeErrors) {
  for (const [step, message] of Object.entries(nodeErrors ?? {})) {
    if (typeof message !== 'string' || !REFUSAL_WORDINGS.some((w) => message.includes(w))) continue;
    const n = message.match(/Loop iteration (\d+) failed/)?.[1];
    return { step, iteration: n ? Number(n) : null, message };
  }
  return null;
}

// The ways forward after a refusal, in the order to try them, on one line.
export function refusalRoutes({ task, actor, workflow = 'hornbook-task' } = {}) {
  const id = task || '<ID>';
  return [
    `retry once: hb run ${workflow} --task ${id} --as ${actor || '<you>'}`,
    `if it refuses again, rephrase the task (hb task scope-change ${id})`,
    'or run it on another model set ("modelSet" in hornbook.json or workflow-models.yaml, then hb build --bump patch and hb apply)',
    "the account's content policy tier is the owner's decision",
  ].join('; ');
}
