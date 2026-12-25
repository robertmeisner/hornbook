// ring.js: which blade of the ring stands for which test file of a landing. Pure: the facts of a landing in, numbers of blades out.
import { hash } from '../../stage/kit/ease.js';

const MOST = 6000, UNKNOWN = 480;                                    // shortcut: blades at most, beyond it one stands for several files; and
//                                                                      blades where nobody knows how many files there are
const FIRST = [0.05, 0.22];                                          // a failure stands early in the ring, at its upper right: free of names there

/**
 * landing: of the state; before: the files of the landing before, for one whose files are not on record.
 * Answers { files, blades, passed, known, failed, ran }: failed holds a blade for each failed test, and the blades below `ran` that are not among
 * them have passed. Which file a blade is, is on no record: a failed one keeps a steady place among those that ran.
 */
export function bladesOf(landing, before = null) {
  const { tests, share, failed } = landing, files = tests?.total || before || UNKNOWN, blades = Math.min(files, MOST), each = blades / files,
    passed = tests ? tests.done : Math.round((share ?? 0) * files), known = Boolean(tests) || share !== null,
    ran = Math.min(blades, Math.max(failed.length, Math.round((passed + failed.length) * each))), taken = new Set();
  const among = known ? Math.max(1, ran) : blades;
  for (const name of failed.slice(0, among)) {
    let i = Math.floor((FIRST[0] + FIRST[1] * hash(name)) * among); while (taken.has(i)) i = (i + 1) % among; taken.add(i);
  }
  return { files, blades, passed, known, failed: [...taken], ran: known ? ran : 0 };
}
