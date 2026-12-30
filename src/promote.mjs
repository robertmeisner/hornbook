// hb promote: the pull request that carries accepted tasks from their integration branch to another branch. It reads
// origin and the ledger and prints the title, the body, the command that opens it and the command that records the
// landing. It creates no branch, receipt or file and starts no hosting program; its fetches move only origin's
// remote-tracking refs, as every hb read does. A refusal names every cause and prints no command to run.
import { fetchBranch, taskScript } from './task-branch.mjs';
import { statePath } from './names.mjs';
import { exists, git } from './util.mjs';

const ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const short = (sha) => String(sha).slice(0, 12);
// An argument a POSIX shell reads as one word as it is, or else in single quotes with each embedded quote as '\''.
export const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

// true, false, or git's own text when it cannot tell (a commit this clone does not hold).
export function holds(project, ref, commit) {
  const r = git(project, 'merge-base', '--is-ancestor', commit, ref);
  return r.status <= 1 ? r.status === 0 : r.stderr.trim() || `git exited ${r.status}`;
}

// Every verify or direct receipt the ledger lists for a task, each as { receipt, v }: v is the receipt, or null when it cannot
// be read. Which of them the owner accepted is the task script's to say (`accepted` of its `show`), not the last one's.
function receiptsOf(project, id, ledger) {
  const { history } = taskScript(project, ['history', '--task', id, '--json', '--ref', ledger]);
  return history.filter((r) => r.type === 'verify' || r.type === 'direct').map(({ receipt }) => {
    const shown = git(project, 'show', `${ledger}:${receipt}`);
    let v;
    try { v = shown.ok ? JSON.parse(shown.stdout) : null; } catch { v = null; }
    const readable = v && typeof v.integration === 'string' && /^[0-9a-f]{40,64}$/.test(v.integrated) && /^[0-9a-f]{40,64}$/.test(v.range?.base) && /^[0-9a-f]{40,64}$/.test(v.range?.head);
    return { receipt, v: readable ? v : null };
  });
}

// { ok: true, lines } for a pull request that can be opened, or { ok: false, causes } naming every reason it cannot.
export function promote(project, { tasks, to }) {
  const ids = [...new Set(tasks)];
  const badId = ids.find((id) => !ID.test(id));
  if (badId) throw new Error(`${badId} is not a task id`);
  const validBranch = (b) => git(project, 'check-ref-format', `refs/heads/${b}`).ok;
  if (!validBranch(to)) throw new Error(`--to is a branch name, not ${to}`);
  if (!exists(statePath(project, 'bin/task.mjs'))) throw new Error('this project has no harness backlog to read; run hb apply');

  // One fresh read of the ledger (the ledger-wide history is the cheapest); every later read is pinned to that commit.
  const { ledger } = taskScript(project, ['history', '--task', '*', '--json'], { env: { ...process.env, HB_FETCH_WINDOW: '0' } });
  const causes = [];
  const reason = (e) => e.message.replace(/^(task( \w+)?: )+/, '').split('\n')[0];
  // Each task's verify and direct receipts; a task the ledger lacks is reported by name here.
  const read = ids.map((id) => {
    try { return { id, rows: receiptsOf(project, id, ledger) }; } catch (e) { causes.push(`${id}: ${reason(e)}`); return null; }
  }).filter(Boolean);

  // Every branch a receipt names is fetched before any `show`: whether a task is DONE, and so which receipt its owner accepted,
  // depends on origin's copy of its integration branch. A failed fetch is a cause only once `need` says the branch matters.
  const refs = new Map();
  const fetched = (b) => {
    if (!refs.has(b)) {
      const f = validBranch(b) ? fetchBranch(project, b) : { invalid: true };
      refs.set(b, { ref: f.ref ?? null, cause: f.ref ? null : f.missing ? `origin has no branch ${b}` : f.invalid ? `${b} is not a branch name` : `cannot fetch ${b} from origin: ${f.error}` });
    }
    return refs.get(b);
  };
  const need = (b) => { const f = fetched(b); if (f.cause) { causes.push(f.cause); f.cause = null; } return f.ref; };
  const toRef = need(to);
  for (const { rows } of read) for (const { v } of rows) if (v) fetched(v.integration);

  // The one `show` of each task names the receipt the counted owner acceptance names, or null. A branch named only by a receipt
  // that no acceptance names is no cause; a task with no accepted receipt is reported by its stage below.
  for (const k of read) {
    const no = (why) => causes.push(`${k.id}: ${why}`);
    let shown;
    try { shown = taskScript(project, ['show', k.id, '--json', '--ref', ledger]); } catch (e) { no(reason(e)); continue; }
    if (!('accepted' in shown)) { no('the task script installed here does not report the receipt its owner accepted; run hb apply'); continue; }
    if (shown.accepted === null) k.rows.forEach(({ v }) => v && need(v.integration));
    else {
      const row = k.rows.find((r) => r.receipt === shown.accepted);
      if (!row?.v) { no(`its accepted receipt ${shown.accepted} cannot be read`); continue; }
      k.v = row.v;
      need(k.v.integration);
    }
    k.shown = shown;
  }

  const known = read.filter((k) => k.v);
  const froms = [...new Set(known.map(({ v }) => v.integration))];
  if (froms.length > 1) causes.push(`the accepted verifies name different integration branches (${known.map(({ id, v }) => `${id} ${v.integration}`).join(', ')}); promote the tasks of one branch at a time`);
  for (const k of read.filter((x) => x.shown)) {
    const { id, v, shown } = k;
    const no = (why) => causes.push(`${id}: ${why}`);
    k.title = shown.meta.title;
    if (shown.derived.stage !== 'DONE') no(`it is ${shown.derived.stage}, not DONE; a task is promoted after its owner accepted it`);
    if (!v) { if (shown.derived.stage === 'DONE') no('no owner acceptance names a verify or direct receipt'); continue; }
    if (v.integration === to) no(`its accepted verify names ${to} as its integration branch, the same as --to; there is nothing to promote`);
    const fromRef = fetched(v.integration).ref;
    const onFrom = fromRef ? holds(project, fromRef, v.integrated) : null;
    if (fromRef && onFrom !== true) no(onFrom === false ? `its integrated commit ${v.integrated} is not on origin/${v.integration}` : `cannot compare its integrated commit ${v.integrated} with origin/${v.integration}: ${onFrom}`);
    if (onFrom === true && toRef && v.integration !== to && holds(project, toRef, v.integrated) === true) no(`its integrated commit ${v.integrated} is already on origin/${to}`);
    for (const l of (shown.landings ?? []).filter((x) => x.branch === to)) no(`a landing on ${to} is recorded for it already (commit ${short(l.commit)}, receipt ${l.receipt})`);
  }

  // What the pull request carries beyond the named tasks: the first-parent commits of from beyond to, outside every named range.
  const from = froms[0];
  const extra = [];
  if (!causes.length) {
    const covered = new Set();
    for (const { id, v } of known) {
      const r = git(project, 'rev-list', `${v.range.base}..${v.range.head}`);
      if (r.ok) r.stdout.split('\n').filter(Boolean).forEach((c) => covered.add(c));
      else causes.push(`${id}: cannot read its recorded range ${short(v.range.base)}..${short(v.range.head)}: ${r.stderr.trim() || `git exited ${r.status}`}`);
    }
    const log = git(project, 'log', '--first-parent', '--reverse', '--format=%H%x1f%s', `${toRef}..${fetched(from).ref}`);
    if (!log.ok) causes.push(`cannot list the commits of origin/${from} beyond origin/${to}: ${log.stderr.trim() || `git exited ${log.status}`}`);
    for (const l of log.stdout.split('\n').filter(Boolean)) {
      const [sha, subject] = l.split('\x1f');
      if (!covered.has(sha)) extra.push(`${short(sha)} ${subject}`);
    }
  }
  if (causes.length) return { ok: false, causes };

  const list = known.map((k) => k.id);
  const title = `Promote ${list.join(', ')} from ${from} to ${to}`;
  const heading = `Also on ${from}, not covered by a named task`;
  const body = [`Carries ${list.length === 1 ? 'this accepted task' : 'these accepted tasks'} from ${from} to ${to}:`, '',
    ...known.map((k) => `- ${k.id} ${k.title} (integrated ${k.v.integrated})`),
    ...(extra.length ? ['', `${heading}:`, '', ...extra.map((e) => `- ${e}`)] : [])].join('\n');
  return {
    ok: true,
    lines: [
      `hb promote ${list.join(' ')} --to ${to}: read only; nothing was created, pushed or opened`, '',
      'title:', title, '', 'body:', body, '',
      ...(extra.length ? [`warning: the pull request carries ${extra.length} commit${extra.length === 1 ? '' : 's'} of ${from} that no named task covers, listed in the body under "${heading}"; check ${extra.length === 1 ? 'it' : 'them'} before opening it`, ''] : []),
      'open the pull request with:',
      `gh pr create --base ${quote(to)} --head ${quote(from)} --title ${quote(title)} --body ${quote(body)}`, '',
      'once it has merged, record the landing, filling in the bracketed values:',
      `hb task landed ${list.join(' ')} --on ${quote(to)} --commit <merge-commit> --channel "<words>" --as <actor>`,
    ],
  };
}
