// hb soak: whether a release has run enough real work, since its latest activation, to be offered to other projects. It
// reads the state folder's active.json, runs.jsonl and run records and the ledger's receipts, and writes nothing.
import { taskScript } from './task-branch.mjs';
import { currentWorkflow, stateRel } from './names.mjs';
import { readActive } from './project.mjs';
import { blockCause, isProbeBlock, readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';

const RUNS = 5;
const HOURS = 2;
const at = (s) => (typeof s === 'string' ? Date.parse(s) : NaN);

// The ledger's verify and direct receipts, each { task, at }, from the unfiltered history: `--task *` would keep only the
// ledger-wide receipts. The task script reads the ledger as every hb read does.
const landings = (project) => taskScript(project, ['history', '--json'], { env: { ...process.env, HB_FETCH_WINDOW: '0' } })
  .history.filter((r) => r.type === 'verify' || r.type === 'direct');

// The seven conditions for `release` (default: the active one) over the window from its latest activation to `now`, and the
// blocked runs the harness may have caused. Throws for a release with no activation or a --work-fault id that is not listed.
export function soak(project, { release, workFault = [], now = new Date() } = {}) {
  const active = readActive(project);
  const history = Array.isArray(active?.history) ? active.history : [];
  const id = release ?? active?.release;
  if (!id) throw new Error('no release is active here; name one: hb soak <release-id>');
  const activatedAt = history.filter((h) => h?.release === id && Number.isFinite(at(h.at))).map((h) => h.at).sort().at(-1);
  if (!activatedAt) throw new Error(`release ${id} has no activation in ${stateRel(project, 'active.json')}`);
  const since = at(activatedAt);
  const later = history.filter((h) => at(h?.at) >= since);
  const releases = new Set([id, ...later.map((h) => h.release)]);

  // Each run's last verdict line; it counts when it is dated after the activation and names this release or a later one.
  const last = new Map();
  for (const { row } of runJournalRows(readRunJournal(project))) if (typeof row?.run === 'string' && row.verdict) last.set(row.run, row);
  const readRecord = runRecordReader(project);
  const runs = [...last.values()].filter((r) => at(r.at) > since && releases.has(r.release)).map((row) => {
    const { status, record } = readRecord(row.artifacts);
    return { row, record: status === 'readable' && (!Object.hasOwn(record, 'run') || record.run === row.run) ? record : null, workflow: currentWorkflow(row.workflow ?? record?.workflow ?? '(unknown)') };
  });
  const passed = (workflow) => runs.filter((r) => r.row.verdict === 'passed' && r.workflow === workflow).map((r) => r.row.run);
  const probe = (r) => r.workflow === 'hornbook-selftest' && isProbeBlock(r.record, r.row.verdict);
  const finished = runs.filter((r) => (r.row.verdict === 'passed' || r.row.verdict === 'blocked') && !probe(r));
  const blocked = finished.filter((r) => r.row.verdict === 'blocked').map((r) => ({ r, cause: r.record ? blockCause(r.record) : 'unreadable' }))
    .filter(({ cause }) => cause !== 'task' && cause !== 'provider')
    .map(({ r, cause }) => ({ run: r.row.run, workflow: r.workflow, cause, problem: r.record ? (r.record.problems ?? []).find((p) => typeof p === 'string') ?? 'no problem recorded' : 'its run record cannot be read', named: workFault.includes(r.row.run) }));
  const stray = workFault.filter((w) => !blocked.some((b) => b.run === w));
  if (stray.length) throw new Error(`--work-fault names ${stray.join(', ')}, not a blocked run listed for ${id} since ${activatedAt}`);

  let landed, landError = null;
  try { landed = [...new Set(landings(project).filter((r) => at(r.at) > since).map((r) => r.task))]; }
  catch (e) { landed = []; landError = e.message.split('\n')[0]; }
  const groom = passed('hornbook-groom'), build = passed('hornbook-task');
  const rollbacks = later.filter((h) => h.action === 'rollback');
  const hours = (now - since) / 3_600_000;
  const unnamed = blocked.filter((b) => !b.named).length;
  const list = (ids) => (ids.length ? ids.join(', ') : 'none');
  const conditions = [
    { name: 'a passed hornbook-groom run', met: groom.length > 0, detail: list(groom) },
    { name: 'a passed hornbook-task run', met: build.length > 0, detail: list(build) },
    { name: 'a landed task', met: landed.length > 0, detail: landError ? `the ledger cannot be read: ${landError}` : list(landed) },
    { name: `${RUNS} finished runs`, met: finished.length >= RUNS, detail: `${finished.length} of ${RUNS}` },
    { name: 'no blocked run the harness may have caused', met: unnamed === 0, detail: blocked.length ? `${blocked.length} listed, ${unnamed} not named in --work-fault` : 'none listed' },
    { name: 'no rollback', met: rollbacks.length === 0, detail: rollbacks.length ? rollbacks.map((h) => `${h.release} at ${h.at}`).join(', ') : 'none' },
    { name: `${HOURS} hours since the activation`, met: hours >= HOURS, detail: `${hours.toFixed(1)} hours` },
  ];
  return { release: id, activatedAt, now: now.toISOString(), conditions, blocked, ok: conditions.every((c) => c.met) };
}

// The person's view: one line per condition, the listed blocked runs, and a last line naming each unmet condition.
export function soakLines(r) {
  const unmet = r.conditions.filter((c) => !c.met);
  return [
    `Soak of ${r.release} from its activation at ${r.activatedAt} to ${r.now}:`,
    ...r.conditions.map((c) => `  ${c.met ? 'met    ' : 'not met'}  ${c.name}: ${c.detail}`),
    ...(r.blocked.length ? ['Blocked runs the harness may have caused:', ...r.blocked.map((b) => `  ${b.workflow} ${b.run} (${b.cause}${b.named ? ', named as the work\'s fault' : ''}): ${b.problem}`)] : []),
    r.ok ? `${r.release} has soaked: all seven conditions are met.` : `${r.release} has not soaked; not met: ${unmet.map((c) => c.name).join('; ')}.`,
  ];
}
