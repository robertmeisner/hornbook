// Node test reporter for run-suite.mjs --case (DH-2923): writes how many cases ran and how many were skipped as one JSON object.
// Node leaves a case the name pattern does not match out of the stream, and reports a file without any match as one passed
// test named by its path; that one and a group (describe) are no cases. Node built-ins only; keep it out of run-suite's imports.
import path from 'node:path';

export default async function* caseCount(source) {
  const count = { ran: 0, skipped: 0 };
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.details?.type === 'suite' || (data.nesting === 0 && data.file && path.resolve(data.name) === data.file)) continue;
    // Node sets skip to true or the reason, which may be empty, and only for a skipped case.
    count[data.skip === undefined ? 'ran' : 'skipped']++;
  }
  yield JSON.stringify(count);
}
