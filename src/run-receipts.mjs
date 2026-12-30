// The receipts of finished builds on the workflow ledger, for a report on a computer that did not run them (DH-2863).
import { runRoute } from './task-branch.mjs';
import { readReceipts } from './cut.mjs';
import { run } from './util.mjs';

const LEDGER = 'hb/backlog';
// receipts/<TASK>/<UTC stamp>-run-<hash>.json; the stamp is the time the receipt was written.
const BUILD_RECEIPT = /^receipts\/[^/]+\/((\d{4})(\d\d)(\d\d)T\d+Z-run-[^/]+\.json)$/;

// The newest receipt of each build written on `first` (a UTC day) or later, from the ledger as last fetched on the project's
// own route; no fetch. A build that ended after the window has its receipt after it, so there is no last day here.
// { receipts, unavailable? }: a ledger that cannot be read is named and never an error.
export function buildReceipts(project, first) {
  const none = (why) => ({ receipts: [], unavailable: `ledger ${LEDGER} not read (${why})` });
  let ref;
  try { ref = runRoute(project).ref(LEDGER); } catch { return none('its workflow remote could not be resolved'); }
  const git = (...args) => run('git', args, { cwd: project, allowFail: true });
  const tip = git('rev-parse', '-q', '--verify', `${ref}^{commit}`);
  if (!tip.ok) return none(tip.error ? 'git could not be started' : 'not fetched on this computer');
  // Names only, about 100 bytes for each receipt, so this list stays small.
  const listed = git('ls-tree', '-r', '-z', '--name-only', '--full-tree', tip.stdout.trim(), 'receipts/');
  if (!listed.ok) return none('git could not list its receipts');
  const files = listed.stdout.split('\0').map((file) => ({ file, m: BUILD_RECEIPT.exec(file) })).filter(({ m }) => m && `${m[2]}-${m[3]}-${m[4]}` >= first)
    .sort((a, b) => (a.m[1] < b.m[1] ? -1 : 1)).map(({ file }) => file);
  let read;
  try { read = readReceipts(project, tip.stdout.trim(), files); } catch (e) { return none(e.message); }
  if (files.length && !read.some(Boolean)) return none('git could not read its receipts');
  const newest = new Map();
  for (const r of read) if (r?.type === 'run' && r.node === 'run' && typeof r.run === 'string' && typeof r.verdict === 'string') newest.set(r.run, r);
  return { receipts: [...newest.values()] };
}
