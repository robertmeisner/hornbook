// hb promote: the pull request that carries accepted tasks from their integration branch to another branch. It reads
// origin and the ledger and prints the title, the body, the command that opens it and the command that records the
// landing. It creates no branch, receipt or file and starts no hosting program; its fetches move only origin's
// remote-tracking refs, as every hb read does. A refusal names every cause and prints no command to run.
import { fetchBranch, taskScript } from './archon.mjs';
import { statePath } from './names.mjs';
import { exists, git } from './util.mjs';

const ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const short = (sha) => String(sha).slice(0, 12);
// An argument a POSIX shell reads as one word as it is, or else in single quotes with each embedded quote as '\''.
const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

// true, false, or git's own text when it cannot tell (a commit this clone does not hold).
function holds(project, ref, commit) {
  const r = git(project, 'merge-base', '--is-ancestor', commit, ref);
  return r.status <= 1 ? r.status === 0 : r.stderr.trim() || `git exited ${r.status}`;
}

// The accepted verify or direct receipt of a task: the last one on the ledger, which hb task accept takes and the owner's
// decision names: null when there is none, and an error when it is not readable.
function acceptedReceipt(project, id, ledger) {
  const { history } = taskScript(project, ['history', '--task', id, '--json', '--ref', ledger]);
  const row = history.findLast((r) => r.type === 'verify' || r.type === 'direct');
  if (!row) return null;
  const shown = git(project, 'show', `${ledger}:${row.receipt}`);
  let v;
  try { v = shown.ok ? JSON.parse(shown.stdout) : null; } catch { v = null; }
  if (!v || typeof v.integration !== 'string' || !/^[0-9a-f]{40,64}$/.test(v.integrated) || !/^[0-9a-f]{40,64}$/.test(v.range?.base) || !/^[0-9a-f]{40,64}$/.test(v.range?.head)) {
    throw new Error(`its accepted receipt ${row.receipt} cannot be read`);
  }
  return v;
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
  // Each task's accepted receipt; a task that has none is reported by its stage below, and one the ledger lacks by name.
  const read = ids.map((id) => {
    try { return { id, v: acceptedReceipt(project, id, ledger) }; } catch (e) { causes.push(`${id}: ${reason(e)}`); return null; }
  }).filter(Boolean);

  // The branches are fetched before any stage is read: whether a task is DONE depends on origin's copy of its integration branch.
  const refs = new Map();
  const fetched = (b) => {
    if (!refs.has(b)) {
      const f = validBranch(b) ? fetchBranch(project, b) : { invalid: true };
      refs.set(b, f.ref ?? null);
      if (!f.ref) causes.push(f.missing ? `origin has no branch ${b}` : f.invalid ? `${b} is not a branch name` : `cannot fetch ${b} from origin: ${f.error}`);
    }
    return refs.get(b);
  };
  const toRef = fetched(to);
  for (const { v } of read) if (v) fetched(v.integration);

  const known = read.filter((k) => k.v);
  const froms = [...new Set(known.map(({ v }) => v.integration))];
  if (froms.length > 1) causes.push(`the accepted verifies name different integration branches (${known.map(({ id, v }) => `${id} ${v.integration}`).join(', ')}); promote the tasks of one branch at a time`);
  for (const k of read) {
    const { id, v } = k;
    const no = (why) => causes.push(`${id}: ${why}`);
    let shown;
    try { shown = taskScript(project, ['show', id, '--json', '--ref', ledger]); } catch (e) { no(reason(e)); continue; }
    k.title = shown.meta.title;
    if (shown.derived.stage !== 'DONE') no(`it is ${shown.derived.stage}, not DONE; a task is promoted after its owner accepted it`);
    if (!v) { if (shown.derived.stage === 'DONE') no('it has no verify or direct receipt'); continue; }
    if (v.integration === to) no(`its accepted verify names ${to} as its integration branch, the same as --to; there is nothing to promote`);
    const fromRef = refs.get(v.integration);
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
    const log = git(project, 'log', '--first-parent', '--reverse', '--format=%H%x1f%s', `${toRef}..${refs.get(from)}`);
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
