// The short screen of hb doctor (DH-3065): the verdict, then every warning, drift and next step. The rows behind them
// stand in printDoctor (src/doctor.mjs), which hb doctor --all prints.
import { doctorNext } from './doctor.mjs';
import { warningLines } from './doctor-warnings.mjs';
import { comparisonLine } from './release-target.mjs';

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function verdict(r, mine) {
  const open = [
    r.warnings.length && count(r.warnings.length, 'warning'),
    r.drift.length && `${count(r.drift.length, 'installed file or setting', 'installed files or settings')} not as the release has it`,
    mine.length && `${count(mine.length, 'step')} for a person`,
  ].filter(Boolean);
  const release = r.active ? `release ${r.active} is active` : 'no release is active yet';
  return `hb doctor: ${release}; ${open.length ? open.join(', ') : 'nothing needs repair'}`;
}

export function shortDoctorLines(r) {
  const mine = (r.nextSteps ?? []).filter((i) => i.actor === 'person');
  const mismatches = r.backlog?.state === 'ok' ? r.backlog.mismatches : [];
  return [
    verdict(r, mine),
    ...warningLines(r),
    ...mismatches.map((m) => `branch mismatch ${m.task} ${m.field}: ${m.actual}; configured ${m.configured}`),
    ...r.drift.map((d) => `drift ${d}`),
    ...(r.manual ?? []),
    ...(r.nextStepsNote ? [r.nextStepsNote] : []),
    ...(r.release?.next && !r.release.setup ? [comparisonLine(r.release)] : []),
    // Before the steps: the last line of hb doctor is what to do next.
    'every row, with the reason and the check of each step: hb doctor --all',
    ...mine.map((i) => `you: ${i.step}`),
    ...doctorNext(r).map((line) => `next: ${line}`),
  ];
}
