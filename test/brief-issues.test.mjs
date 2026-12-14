// DH-2158: hb brief's `issues` part, the open GitHub issues no task covers yet. gh and the origin read are stand-ins, so
// no network is used; the coverage rule reads a real disposable project's ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, briefText } from '../src/brief.mjs';
import { cleanTitle, issuesLines, issuesPart, readIssues } from '../src/brief-issues.mjs';
import { runAsync } from '../src/util.mjs';
import { setup, snapshot, task } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const NOW = '2026-12-14T12:00:00.000Z';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
const URL = (n) => `https://github.com/acme/widgets/issues/${n}`;
const ISSUES = [
  { number: 103, title: 'Third, nobody filed it', url: URL(103), createdAt: '2026-12-14T10:00:00Z' },
  { number: 102, title: 'Second', url: URL(102), createdAt: '2026-12-14T09:00:00Z' },
  { number: 101, title: 'First', url: URL(101), createdAt: '2026-12-14T08:00:00Z' },
];

// A stand-in gh that records each call and answers as runAsync does; it answers only for the repository origin names.
function fakeGh(answer = { ok: true, status: 0, stdout: JSON.stringify(ISSUES), stderr: '', error: null }) {
  const calls = [];
  const gh = async (args, opts) => {
    calls.push({ args, opts });
    const repo = args[args.indexOf('--repo') + 1];
    return repo === 'acme/widgets' ? answer : { ok: false, status: 1, stdout: '', stderr: `GraphQL: Could not resolve to a Repository with the name '${repo}'.`, error: null };
  };
  return { gh, calls };
}
const githubOrigin = () => 'https://github.com/acme/widgets.git';

// One task file holds issue 101's URL, another task's title names #102; issue 103 is covered by nothing.
const project = () => snapshot('brief issues', () => {
  const p = setup(0);
  task(p.project, ['new', 'Mirror the first issue', '--description', `Source: ${URL(101)}`], { as: 'claude:coord' });
  task(p.project, ['new', 'Fix the crash in #102'], { as: 'claude:coord' });
  return p;
}).project;

test('the brief lists only the open issues no task covers, under the backlog lines', async () => {
  const dir = project();
  const { gh, calls } = fakeGh();
  const answer = await readIssues(dir, { origin: githubOrigin, gh });
  const result = brief(dir, { fetch: false, now: NOW, archon, issues: answer });
  assert.deepEqual(result.issues, { open: 3, unlinked: [ISSUES[0]] });
  const text = briefText(result, NOW);
  assert.ok(text.includes(`${result.backlog.text}\nissues\n  open issues no task links: 1 of 3\n  #103 Third, nobody filed it (opened 2h 00m)\nflow`), text);
  // The read gh makes: the origin's repository, open issues, at most 100, bounded at 5 s.
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['issue', 'list', '--repo', 'acme/widgets', '--state', 'open', '--limit', '100', '--json', 'number,title,url,createdAt']);
  assert.equal(calls[0].opts.timeout, 5000);
});

test('a pending read gives a pending part that settles to the same answer', async () => {
  const dir = project();
  const result = brief(dir, { fetch: false, now: NOW, archon, issues: readIssues(dir, { origin: githubOrigin, gh: fakeGh().gh }) });
  assert.deepEqual(await result.issues, { open: 3, unlinked: [ISSUES[0]] });
});

test('uncovered issues show newest first, five at most, and the rest as one line', () => {
  const unlinked = Array.from({ length: 7 }, (_, i) => ({ number: i + 1, title: `T${i + 1}`, url: URL(i + 1), createdAt: `2026-12-14T0${i + 1}:00:00Z` }));
  const part = issuesPart(project(), { issues: unlinked }, { ledger: 'HEAD', titles: [] });
  assert.deepEqual(part.unlinked.map((i) => i.number), [7, 6, 5, 4, 3, 2, 1]);
  const lines = issuesLines(part, () => '1m');
  assert.deepEqual(lines, ['  open issues no task links: 7 of 7', '  #7 T7 (opened 1m)', '  #6 T6 (opened 1m)', '  #5 T5 (opened 1m)',
    '  #4 T4 (opened 1m)', '  #3 T3 (opened 1m)', '  and 2 more: gh issue list']);
  assert.deepEqual(issuesLines({ open: 4, unlinked: [] }, () => '1m'), ['  open issues no task links: none of 4']);
});

test('a title names an issue as #<n> or issue <n>, any case, whole numbers only', () => {
  const issues = [12, 13, 14, 123].map((n) => ({ number: n, title: `I${n}`, url: URL(n), createdAt: NOW }));
  const part = issuesPart(project(), { issues }, { ledger: 'HEAD', titles: ['Close ISSUE 13', 'about #123', 'Issue #14: imported'] });
  assert.deepEqual(part.unlinked.map((i) => i.number), [12]);
});

test('an issue title from outside cannot break the layout', () => {
  const title = `Line one\nline two ${'x'.repeat(120)}`;
  const [, row] = issuesLines({ open: 1, unlinked: [{ number: 7, title, url: URL(7), createdAt: NOW }] }, () => '5m');
  assert.ok(!/[\n\r]/.test(row));
  const shown = /^ {2}#7 (.*) \(opened 5m\)$/.exec(row)[1];
  assert.equal(shown, cleanTitle(title));
  assert.ok(Array.from(shown).length <= 80, shown);
  assert.ok(shown.startsWith('Line one line two x'));
});

test('a project without GitHub never starts gh; SSH GitHub origins read their repository', async () => {
  for (const origin of ['https://gitlab.com/acme/widgets.git', '/srv/git/widgets.git', '']) {
    const { gh, calls } = fakeGh();
    assert.equal(await readIssues('.', { origin: () => origin, gh }), null);
    assert.equal(calls.length, 0, origin);
  }
  for (const origin of ['git@github.com:acme/widgets.git', 'ssh://git@github.com/acme/widgets', 'https://github.com/acme/widgets']) {
    const { gh, calls } = fakeGh();
    assert.equal((await readIssues('.', { origin: () => origin, gh })).issues.length, 3, origin);
    assert.equal(calls.length, 1, origin);
  }
});

test('--no-fetch skips the read, so the brief has no issues key', async () => {
  const { gh, calls } = fakeGh();
  assert.equal(await readIssues('.', { fetch: false, origin: githubOrigin, gh }), null);
  assert.equal(calls.length, 0);
});

test('without gh installed the brief has no issues key and no issues section', async () => {
  const dir = project();
  const answer = await readIssues(dir, { origin: githubOrigin, gh: (args, opts) => runAsync('hb-no-such-gh-program', args, opts) });
  assert.equal(answer, null);
  for (const issues of [answer, Promise.resolve(answer)]) {
    const result = brief(dir, { fetch: false, now: NOW, archon, issues });
    if (result.issues) result.issues = await result.issues;
    assert.ok(!result.issues, 'no issues part');
    assert.doesNotMatch(briefText(result, NOW), /^issues$/m);
  }
  assert.ok(!('issues' in brief(dir, { fetch: false, now: NOW, archon, issues: null })));
});

test('a failed, hung or unreadable gh read costs one line', async () => {
  const dir = project();
  const failed = { ok: false, status: 1, stdout: '', stderr: 'HTTP 401: Bad credentials\nTry gh auth login', error: null };
  // A lowered limit stands for the 5 s bound: the real runAsync ends a hanging command and closes without a status.
  const hung = (args, opts) => runAsync(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { ...opts, timeout: 50 });
  const cases = [
    [fakeGh(failed).gh, 'unavailable: gh issue list exited 1: HTTP 401: Bad credentials'],
    [hung, 'unavailable: gh issue list did not finish within 5 s'],
    [fakeGh({ ok: true, status: 0, stdout: 'not json', stderr: '', error: null }).gh, 'unavailable: gh issue list printed no JSON array of issues'],
  ];
  for (const [gh, line] of cases) {
    const result = brief(dir, { fetch: false, now: NOW, archon, issues: await readIssues(dir, { origin: githubOrigin, gh }) });
    assert.ok(briefText(result, NOW).includes(`\nissues\n${line}\nflow`), line);
  }
});

test('without the ledger or the task titles the part says so on one line', () => {
  const answer = { issues: ISSUES };
  assert.throws(() => issuesPart('.', answer, { ledger: { unavailable: 'no backlog in this project' }, titles: [] }), /^Error: task ledger: no backlog in this project$/);
  assert.throws(() => issuesPart('.', answer, { ledger: 'HEAD', titles: { unavailable: 'the backlog script exited 1' } }), /^Error: task ledger: the backlog script exited 1$/);
});
