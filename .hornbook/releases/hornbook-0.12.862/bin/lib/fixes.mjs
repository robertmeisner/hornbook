// A repair linked to the accepted work it fixes (DH-1960): `hb task fixes <repair> <repaired> "<what>"` records a `fixes`
// receipt on the repair task and one dated line in its Implementation Notes. The receipt is what hb metrics counts; the
// line is what a reader sees, so a line typed in by hand counts nothing and hb task lesson refuses the marker.

export const FOUND = ['acceptance', 'after'];
export const REPAIR_MARKER = /Repair of \S+ \(found/i;
export const fixesHow = (repair = '<repair id>', repaired = '<repaired id>') => `hb task fixes ${repair} ${repaired} "<what was found>" --as <coordinator>`;
export const repairLine = (date, repaired, found, what) => `- ${date}: Repair of ${repaired} (found ${found === 'acceptance' ? 'at' : 'after'} acceptance): ${what}`;

// A minute as `created_date` writes it ("YYYY-MM-DD HH:MM", UTC); an ISO time is cut to the same form.
const minute = (value) => String(value ?? '').trim().replace('T', ' ').slice(0, 16);

// Found at the acceptance look while the repaired task still waits at ACCEPTANCE, or when the repair task was created no
// later than the minute of the owner's acceptance (created_date has minute precision); otherwise found after acceptance.
export function foundWhen({ stage, acceptedAt, created }) {
  if (stage === 'ACCEPTANCE') return 'acceptance';
  return acceptedAt && minute(created) && minute(created) <= minute(acceptedAt) ? 'acceptance' : 'after';
}

// Why a link cannot be recorded, or null: the repair and the repaired task differ, and the repaired one was handed over
// for acceptance (ACCEPTANCE) or accepted (DONE). A repair at any stage may be linked, a DONE one included.
export function fixesRefusal(repair, repaired, stage) {
  if (repair === repaired) return `${repair} cannot repair itself; name the accepted task it repairs`;
  if (!['ACCEPTANCE', 'DONE'].includes(stage)) return `${repaired} is at ${stage}; a repair links only to work at ACCEPTANCE or DONE`;
  return null;
}
