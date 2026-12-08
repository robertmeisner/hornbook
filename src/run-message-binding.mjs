// The task, subject and (for a recheck) target a digest confirmation reads from Archon's recorded run message (DH-1574).
// A launch with a provider profile appends one `Provider profile: <id> <variant>` line; it is accepted only when it names
// the profile the run record was admitted on. A one-line message reads as before, profile or not.
const SHAPES = {
  recheck: { re: /^(\S+) (task|code) (\S+)$/, name: '<task> <subject> <target>' },
  adjudicate: { re: /^(\S+) (task|code)$/, name: '<task> <subject>' },
};
// The shape the provenance gate reads (components/workflows/.shared/gate.mjs).
const PROFILE_LINE = /^Provider profile: ([a-z][a-z0-9-]*) ([0-9a-f]{64})$/;

export function boundRunMessage(message, record, shape) {
  const { re, name } = SHAPES[shape];
  const [first, ...rest] = String(message ?? '').trim().split(/\r?\n/);
  const m = first.match(re);
  if (!m) throw new Error(`run ${record.run} has no "${name}" message; nothing recorded`);
  if (rest.length > 1) throw new Error(`run ${record.run}'s message has more than the "${name}" line and one provider profile line; nothing recorded`);
  if (rest.length) {
    const p = rest[0].match(PROFILE_LINE);
    if (!p) throw new Error(`run ${record.run}'s message line 2 is not "Provider profile: <id> <variant>"; nothing recorded`);
    const admitted = record.profile;
    if (!admitted) throw new Error(`run ${record.run}'s message names provider profile ${p[1]}, but its run record has none; nothing recorded`);
    if (p[1] !== admitted.id || p[2] !== admitted.variant) {
      throw new Error(`run ${record.run}'s message names provider profile ${p[1]} ${p[2].slice(0, 12)}, but the run was admitted on ${admitted.id} ${String(admitted.variant).slice(0, 12)}; nothing recorded`);
    }
  }
  return { task: m[1], subject: m[2], ...(m[3] && { target: m[3] }) };
}
