// DH-2212: the test files a task's acceptance criteria name and one command each, for its integrated commit. hb deliver's
// acceptance packet lists them (DH-1348) and hb acceptance prints them without a delivery: it takes no lock, writes nothing
// and runs no test.
import { markedCheck } from '../components/backlog/lib/after-landing-wait.mjs';
import { criterionTests } from '../components/backlog/lib/criterion-tests.mjs';
import { taskScript } from './task-branch.mjs';
import { singleTestOf } from './integrate.mjs';
import { readActive, shellArg } from './project.mjs';
import { resolveTestFiles } from './packet-commands.mjs';
import { git } from './util.mjs';

export const NOTE = 'The build ran the quick and changed tiers and the lane ran the whole suite, so acceptance runs only the files named here; never run the whole suite again.';

// The named files, the bare names that resolve to no one tracked path, and the release's singleTest command for each file.
export function acceptanceFiles(project, { criteria, singleTest, integrated }) {
  const texts = Array.isArray(criteria) ? criteria.map((c) => c?.text ?? '') : [String(criteria ?? '')];
  const named = [...new Set(texts.flatMap(criterionTests))];
  // DH-1716: a bare name becomes the one path the integrated commit tracks with it, or goes to unresolved.
  const { files, unresolved } = resolveTestFiles(project, named, integrated);
  return {
    files,
    unresolved,
    commands: singleTest ? files.map((file) => singleTest.map((x) => (x === '{test}' ? file : x)).map(shellArg).join(' ')) : [],
    note: NOTE,
  };
}

const receiptAt = (project, ledger, file) => {
  const res = git(project, 'show', `${ledger}:${file}`);
  if (!res.ok) throw new Error(`cannot read receipt ${file}`);
  return JSON.parse(res.stdout);
};

// DH-2864: what the last build's review answered for each criterion that names no test file, the open ones first, for hb
// acceptance and hb deliver's packet. receipts: the task's counted code reviews and rechecks in ledger order. Only the rounds
// of the last review's run count, and a later round's answer replaces an earlier one. null: that review was not asked.
const ORDER = ['not met', 'cannot tell from here', 'no answer', 'met'];
export function reviewAnswers(criteria, receipts) {
  const last = receipts.findLast((r) => r.type === 'review');
  const rounds = receipts.filter((r) => last && r.run === last.run && r.attempt === last.attempt);
  if (!rounds.some((r) => Array.isArray(r.criteria))) return null;
  const given = new Map(rounds.flatMap((r) => (Array.isArray(r.criteria) ? r.criteria : []).filter((c) => ORDER.includes(c?.answer))
    .map((c) => [c.criterion, { answer: c.answer, place: c.place || null, commit: r.head }])));
  return (Array.isArray(criteria) ? criteria : []).map((c, i) => ({ criterion: i + 1, text: String(c?.text ?? '').trim() }))
    .filter(({ text }) => markedCheck(text) === null && !criterionTests(text).length)
    .map(({ criterion }) => ({ criterion, ...(given.get(criterion) ?? { answer: 'no answer', place: null, commit: rounds.at(-1).head }) }))
    .sort((a, b) => ORDER.indexOf(a.answer) - ORDER.indexOf(b.answer));
}

// The task's last counted verify receipt and the active release's command per named file; a result with `reason` has
// no command to print. It reads only the task's show, status and history.
export function acceptanceLookup(project, id, { task = taskScript, readReceipt = receiptAt, active = readActive } = {}) {
  const out = { task: id, version: null, stage: null, verify: null, integrated: null, files: null, unresolved: null, commands: [], note: NOTE, reviewAnswers: null };
  const refuse = (reason) => ({ ...out, commands: [], reason });
  try {
    const show = task(project, ['show', id, '--json']);
    const status = task(project, ['status', id, '--json']);
    out.version = show?.version ?? null;
    out.stage = status?.stage ?? null;
    const h = task(project, ['history', '--task', id, '--json']);
    if (!Array.isArray(h?.history) || !h.ledger) return refuse(`cannot read the history of ${id}`);
    // Only the verify the ledger itself counts: a receipt the derivation ignored is not evidence (as hb deliver's packet).
    const ignored = new Set((status?.ignored ?? []).map((r) => r.receipt));
    const counted = h.history.filter((r) => !ignored.has(r.receipt));
    try {
      out.reviewAnswers = reviewAnswers(show?.sections?.acceptance, counted.filter((r) => r.type === 'review' || (r.type === 'recheck' && r.subject === 'code'))
        .map((r) => readReceipt(project, h.ledger, r.receipt)));
    } catch { /* a review receipt that cannot be read leaves the list out and takes no command away */ }
    const row = counted.filter((r) => r.type === 'verify').at(-1);
    if (!row) return refuse(`${id} has no counted verify receipt, so nothing was integrated to check yet`);
    out.verify = row.receipt;
    const verify = readReceipt(project, h.ledger, row.receipt);
    out.integrated = verify?.integrated ?? null;
    if (!out.integrated) return refuse(`verify receipt ${row.receipt} names no integrated commit`);
    const release = (() => { try { return active(project).release ?? null; } catch { return null; } })();
    const singleTest = release ? singleTestOf(project, release) : null;
    Object.assign(out, acceptanceFiles(project, { criteria: show?.sections?.acceptance, singleTest, integrated: out.integrated }));
    if (!out.files.length && !out.unresolved.length) return refuse(`the acceptance criteria of ${id} name no test file`);
    if (!singleTest) return refuse(`the active release (${release ?? 'none'}) configures no singleTest command in check-tiers.json`);
    if (!out.files.length) return refuse(`no named test file resolves at ${out.integrated}`);
    return out;
  } catch (e) {
    return refuse(e.message);
  }
}

// Standard output holds only the commands, one per line, or with json the whole result; the rest goes to standard error.
export function acceptanceOutput(r, { json = false } = {}) {
  const code = r.reason ? 1 : 0;
  if (json) return { stdout: `${JSON.stringify(r, null, 2)}\n`, stderr: '', code };
  const err = [
    ...(r.integrated ? [`integrated commit: ${r.integrated}`] : []),
    ...(r.unresolved ?? []).map((u) => `unresolved: ${u.name}: ${u.reason}${u.matches?.length ? ` (${u.matches.join(', ')})` : ''}`),
    ...(r.reviewAnswers?.length ? ['answers of the build review for the criteria without a test file, the open ones first:'] : []),
    ...(r.reviewAnswers ?? []).map((a) => `  #${a.criterion} ${a.answer}${a.place ? `: ${a.place}` : ''} (reviewed ${String(a.commit).slice(0, 12)})`),
    r.reason ? `hb: ${r.reason}; nothing to run` : r.note,
  ];
  return { stdout: r.commands.map((c) => `${c}\n`).join(''), stderr: `${err.join('\n')}\n`, code };
}
