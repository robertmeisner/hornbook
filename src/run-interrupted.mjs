// DH-1191: a run Archon stopped from outside (Archon 0.14.0 writes `metadata.stop_reason.reason`
// `process_terminated` with a `signal` of SIGINT or SIGTERM) is recorded once in runs.jsonl as `interrupted`, with the
// signal and Archon's error text, so it is not verified or counted as a blocked build in a release's pass rate.
const NO_ERROR = 'Archon recorded no error text';

// The signal and error text of a run stopped from outside, or null for every other run detail.
export function interruptedOf(detail) {
  if (detail?.status !== 'failed' || detail.metadata?.stop_reason?.reason !== 'process_terminated') return null;
  const signal = typeof detail.metadata.stop_reason.signal === 'string' ? detail.metadata.stop_reason.signal : null;
  const error = [detail.terminal_record?.error, detail.metadata?.error, ...(Array.isArray(detail.reason) ? detail.reason : [])]
    .find((value) => typeof value === 'string' && value.trim()) ?? '';
  return { cause: error.replace(/\p{Cc}/gu, ' ').trim().slice(0, 1000) || NO_ERROR, signal };
}
