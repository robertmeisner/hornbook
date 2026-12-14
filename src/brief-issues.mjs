// DH-2158: the brief's `issues` part, the open GitHub issues of the project's own repository that no task covers yet.
// Read only: it files, links and closes nothing. A project without a github.com origin or without gh shows nothing.
import { git, run, runAsync } from './util.mjs';

export const ISSUES_TIMEOUT_MS = 5000;
const SHOWN = 5;
const TITLE_MAX = 80;
const GH_ARGS = (repo) => ['issue', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', 'number,title,url,createdAt'];

// owner/name of a github.com remote URL (https, scp-style git@github.com:, ssh://), or null for any other host.
export function githubRepo(url) {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|[^@/:]+@github\.com:)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url ?? '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

// Outside text on one line: control characters and line or bidi separators become one space.
const oneLine = (text) => String(text ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]+/gu, ' ').trim();

export function cleanTitle(title) {
  const chars = Array.from(oneLine(title));
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join('')}…` : chars.join('');
}

const originUrl = (project) => run('git', ['remote', 'get-url', 'origin'], { cwd: project, allowFail: true }).stdout.trim();

// The gh read: null when quiet (--no-fetch, no github.com origin, gh not installed), { unavailable } when gh fails,
// hangs or prints no issue list, else { issues }. origin and gh are seams for tests; gh(args, opts) answers as runAsync.
export async function readIssues(project, { fetch = true, origin = originUrl, gh = (args, opts) => runAsync('gh', args, { cwd: project, ...opts }) } = {}) {
  if (!fetch) return null;
  const repo = githubRepo(origin(project));
  if (!repo) return null;
  const res = await gh(GH_ARGS(repo), { timeout: ISSUES_TIMEOUT_MS });
  if (res.error?.code === 'ENOENT') return null;
  if (res.error) return { unavailable: oneLine(`gh issue list: ${res.error.message}`) };
  // runAsync ends the command at its timeout, so it closes without an exit status.
  if (res.status === null) return { unavailable: `gh issue list did not finish within ${ISSUES_TIMEOUT_MS / 1000} s` };
  if (!res.ok) return { unavailable: oneLine(`gh issue list exited ${res.status}: ${String(res.stderr).trim().split('\n')[0]}`) };
  let issues;
  try { issues = JSON.parse(res.stdout); } catch { issues = null; }
  if (!Array.isArray(issues)) return { unavailable: 'gh issue list printed no JSON array of issues' };
  return { issues: issues.filter((i) => Number.isInteger(i?.number) && typeof i.url === 'string') };
}

// The issue numbers a title names as #<n> or issue <n>, any case.
const titleNumbers = (title) => [...String(title ?? '').matchAll(/(?:#|\bissue\s+)(\d+)(?!\d)/gi)].map((m) => Number(m[1]));
const urlKey = (url) => url.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();

// The issue URLs any task file holds at the ledger commit, one git grep for all of them.
function ledgerUrls(project, ledger) {
  const res = git(project, 'grep', '-h', '-o', '-i', '-E', 'github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/issues/[0-9]+', ledger, '--', 'tasks');
  if (res.status === 1 && !res.stderr.trim()) return new Set();
  if (!res.ok) throw new Error(`task ledger: git grep exited ${res.status}: ${res.stderr.trim().split('\n')[0]}`);
  return new Set(res.stdout.split('\n').filter(Boolean).map(urlKey));
}

// { open, unlinked } newest first: the issues no task covers, by the issue URL in a task file at the ledger commit or
// #<n> / issue <n> in a task title. Without the ledger or the titles there is no rule to apply, so it says why.
export function issuesPart(project, answer, { ledger, titles }) {
  if (answer.unavailable) return { unavailable: answer.unavailable };
  if (ledger?.unavailable || !ledger) throw new Error(`task ledger: ${ledger?.unavailable ?? 'the brief has no ledger commit'}`);
  if (titles?.unavailable) throw new Error(`task ledger: ${titles.unavailable}`);
  const urls = ledgerUrls(project, ledger);
  const named = new Set(titles.flatMap(titleNumbers));
  const unlinked = answer.issues.filter((i) => !urls.has(urlKey(i.url)) && !named.has(i.number))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) || b.number - a.number)
    .map(({ number, title, url, createdAt }) => ({ number, title, url, createdAt }));
  return { open: answer.issues.length, unlinked };
}

// The section's rows; age(createdAt) gives an issue's age.
export function issuesLines(part, age) {
  if (part.unavailable) return [`unavailable: ${oneLine(part.unavailable)}`];
  const { open, unlinked } = part;
  return [`  open issues no task links: ${unlinked.length || 'none'} of ${open}`,
    ...unlinked.slice(0, SHOWN).map((i) => `  #${i.number} ${cleanTitle(i.title)} (opened ${age(i.createdAt) ?? 'unknown'})`),
    ...(unlinked.length > SHOWN ? [`  and ${unlinked.length - SHOWN} more: gh issue list`] : [])];
}
