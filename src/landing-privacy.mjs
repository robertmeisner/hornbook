// DH-2383: before a landing publishes, each new commit must be made under an address the project lists in
// integration.commitEmails, and its message (DH-2659) and the lines the landing adds must hold no private e-mail
// address, home-folder path or host name. A refusal names the commit and rule, or the file, line and rule, never the
// value. A project that lists no address is not checked.
import os from 'node:os';
import { MANIFEST_NAMES, STATE_DIRS } from './names.mjs';
import { hostMatcher, scanText } from './private-material.mjs';
import { git } from './util.mjs';

// hb's own identities (gate.mjs) are always allowed.
export const HB_IDENTITIES = ['hb-integrate@localhost', 'hb-conflict@localhost', 'hb@localhost'];
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/;
const COSTS = 'docs/costs.md';
// The address on an AI agent's co-author line reaches nobody; it passes in a commit message, not in an added line.
const NO_REPLY = /^no-?reply@/i;
const OFF = { ok: true, emails: null, since: null };

// The two settings in the manifest at `commit`: { ok, emails (lower case; null when the check is off), since (seconds
// or null) }, or { ok: false, reason } for a malformed value. A missing or unparsable manifest is the permission read's
// refusal, so it reads as off here.
export function commitEmailSettings(project, commit) {
  const shown = MANIFEST_NAMES.map((name) => git(project, 'show', `${commit}:${name}`)).find((s) => s.ok);
  if (!shown) return OFF;
  let integration;
  try { integration = JSON.parse(shown.stdout)?.integration; } catch { return OFF; }
  const emails = integration?.commitEmails, since = integration?.commitEmailsSince;
  // DH-2385: an entry `@<domain>` allows every address of exactly that domain; `@` alone, or a space or a second `@` in it, is malformed.
  const bad = (e) => typeof e !== 'string' || !e.trim() || (e.trim().startsWith('@') && !/^@[^\s@]+$/.test(e.trim()));
  if (emails != null && (!Array.isArray(emails) || emails.some(bad))) {
    return { ok: false, reason: 'integration.commitEmails is malformed: expected a list of addresses, ["<address>"]' };
  }
  if (!emails?.length) return OFF;
  if (since != null && (typeof since !== 'string' || !UTC.test(since) || Number.isNaN(Date.parse(since)))) {
    return { ok: false, reason: 'integration.commitEmailsSince is malformed: expected a UTC ISO 8601 time such as 2026-12-18T18:00:00Z' };
  }
  return { ok: true, emails: emails.map((e) => e.trim().toLowerCase()), since: since == null ? null : Date.parse(since) / 1000 };
}

// Whether `address` is allowed by `emails` (lower case, as commitEmailSettings gives them): an exact entry, or the
// `@<domain>` entry of its domain, regardless of case.
export function emailAllowed(emails, address) {
  const a = String(address ?? '').trim().toLowerCase(), at = a.lastIndexOf('@');
  return emails.includes(a) || (at > 0 && emails.includes(a.slice(at)));
}

// Checks base..head with the settings read at `settingsAt`: { ok, lines }. A pass gives one line naming the number of
// commits and changed files checked; a refusal gives one line per finding and the next step.
export function landingPrivacy(project, settingsAt, base, head, { host = os.hostname() } = {}) {
  const settings = commitEmailSettings(project, settingsAt);
  if (!settings.ok) return { ok: false, lines: [settings.reason] };
  if (!settings.emails) return { ok: true, lines: [] };
  const allowed = [...settings.emails, ...HB_IDENTITIES];
  const range = `${base}..${head}`;
  // -z ends each record with a NUL, which no commit message can hold, so every commit is exactly five fields.
  const log = git(project, 'log', '-z', '--format=%h%x00%ae%x00%ce%x00%ct%x00%B', range);
  // A release has -diff for a person's review, but its added lines still need the same privacy check.
  const releases = STATE_DIRS.map((dir) => `${dir}/releases`);
  const changes = (options, paths) => git(project, '-c', 'core.quotePath=false', 'diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', ...options, base, head, '--', ...paths);
  const diff = changes([], releases.map((dir) => `:(exclude)${dir}`));
  const saved = changes(['--text'], releases);
  if (!log.ok || !diff.ok || !saved.ok) return { ok: false, lines: [`cannot read the commits and changes of ${base.slice(0, 12)}..${head.slice(0, 12)} for the privacy check`] };
  const fields = log.stdout.split('\0');
  const commits = [];
  for (let i = 0; i + 5 <= fields.length; i += 5) commits.push(fields.slice(i, i + 5));
  const isHost = hostMatcher(host);
  const unlisted = [], messages = [];
  for (const [hash, author, committer, time, message] of commits) {
    if (settings.since !== null && Number(time) < settings.since) continue;
    const who = [['author', author], ['committer', committer]].filter(([, a]) => !emailAllowed(allowed, a)).map(([role]) => role);
    if (who.length) unlisted.push(`commit ${hash}: its ${who.join(' and ')} address is not in integration.commitEmails`);
    const rules = new Set(scanText(message, undefined, isHost, (a) => NO_REPLY.test(a) || emailAllowed(allowed, a)).map((f) => f.category));
    if (rules.size) messages.push(`commit ${hash}: its message holds private material: ${[...rules].join(', ')}`);
  }
  const { files, found } = addedFindings(diff.stdout + saved.stdout, isHost, (a) => emailAllowed(allowed, a));
  const lines = [...unlisted, ...messages, ...found];
  if (unlisted.length) lines.push('next: the coordinator decides how each named commit is made again under an address integration.commitEmails lists, on its task branch (for example a rebase with --reset-author, after which the changed head is reviewed again), or adds the address to integration.commitEmails through a task');
  if (messages.length) lines.push('next: the coordinator decides how the message of each named commit is written again on its task branch (for example a rebase that rewords it), after which the changed head is reviewed again');
  if (found.length) lines.push('next: remove each named value from its line on the task branch');
  if (lines.length) return { ok: false, lines };
  return { ok: true, lines: [`privacy check: ${commits.length} commit(s) and ${files} changed file(s) checked; no unlisted address or private material`] };
}

// The findings in the lines a `git diff -U0` adds, as `file:line: rule` with the line number in the new file. Binary
// files have no added lines; docs/costs.md is skipped, and so is an address `allowed` accepts.
function addedFindings(text, host, allowed) {
  const found = [];
  let files = 0, file = null, header = false, line = 0;
  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git ')) { header = true; file = null; continue; }
    if (header && raw.startsWith('+++ ')) {
      // shortcut: a path git quotes (a tab, a quote or a backslash in it) is shown quoted; fine for a display name.
      const name = raw.slice(4).replace(/^"?b\//, '').replace(/"$/, '');
      file = raw === '+++ /dev/null' || name === COSTS ? null : name;
      if (file) files++;
      continue;
    }
    if (raw.startsWith('@@')) { header = false; line = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0); continue; }
    if (header || !file || !raw.startsWith('+')) continue;
    for (const f of scanText(raw.slice(1), undefined, host, allowed)) found.push(`${file}:${line}: ${f.category}`);
    line++;
  }
  return { files, found };
}
