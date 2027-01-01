// hb task decision record, list and show (DH-182): the file format, both supersessions, the refusals, the scrub and the dry run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { listLine, readDecisions } from '../components/backlog/lib/decisions.mjs';
import { fixtures, git, importCommits, ledgerTip, run, setup, snapshot, task, tmp } from './backlog-helpers.mjs';

const NOW = '2026-11-12T08:00:00.000Z';
const fresh = () => snapshot('decisions', () => setup(1));
const dir = tmp();
let n = 0;
// A text file for an option, in this file's own folder.
const put = (text) => { const f = path.join(dir, `f${n++}.txt`); fs.writeFileSync(f, text); return f; };
const tipOf = (p) => ledgerTip(p.remote);
// git() trims its output; a file's text is compared as it is.
const show = (p, file, ref = tipOf(p)) => execFileSync('git', ['show', `${ref}:${file}`], { cwd: p.remote, encoding: 'utf8', windowsHide: true });
const names = (p) => git(p.remote, 'ls-tree', '--name-only', tipOf(p), 'decisions/').split('\n').filter(Boolean);
const count = (p) => Number(git(p.remote, 'rev-list', '--count', tipOf(p)));

// Args for record from a spec; every text is written to a file.
function args({ title = 'Use Node', context = 'We need a runtime.', decision = 'Use Node.', consequences, ...rest }) {
  const a = ['decision', 'record', '--title', title, '--context', put(context), '--decision', put(decision), '--now', NOW];
  if (consequences !== undefined) a.push('--consequences', put(consequences));
  for (const [k, v] of Object.entries(rest)) a.push(`--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, v);
  return a;
}
const record = (p, spec = {}) => task(p.project, args(spec), { as: 'claude:coord' }).match(/decision-\d+/)[0];
// A refusal: exit 1, a message, and the ledger tip unchanged.
function refused(p, a, { as = 'claude:coord' } = {}) {
  const before = tipOf(p);
  const res = run(p.project, a, { as });
  assert.equal(res.status, 1, `expected a refusal of ${a.join(' ')}; got ${res.status}: ${res.stdout}`);
  assert.equal(tipOf(p), before, 'a refused record moved the ledger');
  return res.stderr;
}
const lines = (text) => text.split('\n');
const changedLines = (p, file) => {
  const diff = git(p.remote, 'diff', '-U0', `${tipOf(p)}~1`, tipOf(p), '--', file);
  return diff.split('\n').filter((l) => /^[+-][^+-]/.test(l));
};

test('record writes decision-1 and decision-2 with the front matter and sections that Scope gives', () => {
  const p = fresh();
  const before = count(p);
  assert.equal(record(p, { task: 'DH-1' }), 'decision-1');
  assert.equal(count(p), before + 1, 'one ledger commit');
  assert.deepEqual(names(p), ['decisions/decision-1 - Use-Node.md']);
  assert.equal(show(p, 'decisions/decision-1 - Use-Node.md'),
    `---\nid: decision-1\ntitle: 'Use Node'\ndate: '${NOW}'\nstatus: accepted\ntask: DH-1\n---\n\n## Context\n\nWe need a runtime.\n\n## Decision\n\nUse Node.\n\n`);
  assert.equal(record(p, { title: 'Keep it small', consequences: 'A start-up cost.\r\n', status: 'proposed' }), 'decision-2');
  assert.equal(show(p, 'decisions/decision-2 - Keep-it-small.md'),
    `---\nid: decision-2\ntitle: 'Keep it small'\ndate: '${NOW}'\nstatus: proposed\n---\n\n## Context\n\nWe need a runtime.\n\n## Decision\n\nUse Node.\n\n## Consequences\n\nA start-up cost.\n\n`);
  assert.equal(task(p.project, ['verify', '--json']).ok, true, 'verify passes on a ledger with decisions');
});

test('--supersedes and --partly-supersedes change the earlier decision in its own lines only', () => {
  const p = fresh();
  record(p); // decision-1
  record(p, { title: 'Other' }); // decision-2
  const other = show(p, 'decisions/decision-2 - Other.md');
  const first = 'decisions/decision-1 - Use-Node.md';
  const text = show(p, first);

  const before = count(p);
  const preview = run(p.project, [...args({ title: 'See /shop/cart\ndiscarded', partlySupersedes: 'decision-1', replaces: 'Use /shop/home\ndiscarded' }), '--dry-run'], { as: 'claude:coord' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stderr, /^note: hb would save --title as: See <path>$/m);
  assert.match(preview.stderr, /^note: hb would save --replaces as: Use <path>$/m);
  assert.doesNotMatch(preview.stderr, /discarded/);
  assert.equal(record(p, { title: 'Part', partlySupersedes: 'decision-1', replaces: "the runtime\nsecond line" }), 'decision-3');
  assert.equal(count(p), before + 1);
  assert.deepEqual(changedLines(p, first), ["+partly_superseded_by: 'decision-3'"]);
  assert.equal(show(p, first), text.replace('\n---\n\n## Context', "\npartly_superseded_by: 'decision-3'\n---\n\n## Context"));
  assert.match(show(p, 'decisions/decision-3 - Part.md'), /status: accepted\npartly_supersedes: 'decision-1'\nreplaces: 'the runtime'\n---/);
  assert.equal(show(p, 'decisions/decision-2 - Other.md'), other, 'no other decision changes');

  // A decision partly superseded can still be superseded in full.
  assert.equal(record(p, { title: 'Full', supersedes: 'decision-1' }), 'decision-4');
  assert.deepEqual(changedLines(p, first), ['-status: accepted', '+status: superseded', "+superseded_by: 'decision-4'"]);
  assert.match(show(p, 'decisions/decision-4 - Full.md'), /status: accepted\nsupersedes: 'decision-1'\n---/);
  assert.equal(show(p, 'decisions/decision-2 - Other.md'), other);
  assert.equal(lines(show(p, first)).filter((l) => l.startsWith('title:') || l === 'We need a runtime.').length, 2, 'its title and text stay');
});

test('record refuses, and writes nothing, for each rule of Scope', () => {
  const p = fresh();
  record(p); // decision-1
  record(p, { title: 'Two' }); // decision-2
  record(p, { title: 'Three', status: 'rejected' }); // decision-3
  record(p, { title: 'Four', supersedes: 'decision-2' }); // decision-4: decision-2 is superseded
  record(p, { title: 'Five', partlySupersedes: 'decision-1', replaces: 'x' }); // decision-5: decision-1 partly superseded
  const cases = [
    [{ task: 'DH-99' }, /no task DH-99/],
    [{ supersedes: 'decision-99' }, /no decision decision-99/],
    [{ supersedes: 'decision-2' }, /superseded/],
    [{ supersedes: 'decision-3' }, /rejected/],
    [{ partlySupersedes: 'decision-2', replaces: 'x' }, /superseded/],
    [{ partlySupersedes: 'decision-1', replaces: 'x' }, /already partly superseded/],
    [{ partlySupersedes: 'decision-4' }, /--replaces/],
    [{ partlySupersedes: 'decision-4', replaces: ' \n  ' }, /--replaces/],
    [{ replaces: 'x' }, /--partly-supersedes/],
    [{ supersedes: 'decision-4', partlySupersedes: 'decision-5', replaces: 'x' }, /together/],
    [{ supersedes: 'decision-4', status: 'proposed' }, /accepted/],
    [{ partlySupersedes: 'decision-4', replaces: 'x', status: 'rejected' }, /accepted/],
    [{ status: 'done' }, /--status/],
    [{ title: '  \n' }, /--title/],
    [{ context: ' \n' }, /context/],
    [{ decision: '' }, /decision/],
    [{ consequences: '\n' }, /consequences/],
  ];
  for (const [spec, message] of cases) assert.match(refused(p, args(spec)), message, JSON.stringify(spec));
  assert.match(refused(p, args({}), { as: '' }), /name the actor/);
  assert.equal(names(p).length, 5);
});

test('the scrub removes a secret, a path and an e-mail from the file, its name and the replaces clause; a ## line is refused', () => {
  const p = fresh();
  record(p);
  const dirty = 'sk-abcdefghijkl1234 /home/bob/work/x.txt bob@example.com';
  const clean = (t) => assert.ok(!/abcdefghijkl|bob|example\.com/.test(t), t);
  record(p, { title: `T ${dirty}`, context: `C ${dirty}`, decision: `D ${dirty}`, consequences: `S ${dirty}`, partlySupersedes: 'decision-1', replaces: `R ${dirty}` });
  const file = names(p).find((f) => f.includes('decision-2'));
  clean(file);
  const text = show(p, file);
  clean(text);
  for (const marker of ['<secret>', '<path>', '<email>']) assert.ok(text.includes(marker), marker);
  assert.match(text, /replaces: 'R <secret> <path> <email>'/);

  const before = names(p);
  for (const bad of ['a\n## Decision\nb', 'a\n   ## indented', 'a\n```\n## in a code block\n```', 'a\n###deep']) {
    for (const key of ['context', 'decision', 'consequences']) assert.match(refused(p, args({ context: 'c', decision: 'd', consequences: 'e', [key]: bad })), /starts with ##.*line [23]:/, `${key}: ${bad}`);
  }
  assert.deepEqual(names(p), before);
});

test('list and show read the records exactly, refuse an unknown id and make no commit', () => {
  const p = fresh();
  const context = '# one hash line\nplain\n\n    indented code\n- item';
  record(p, { title: "Don't use: Node", context, task: 'DH-1' });
  record(p, { title: 'Second', status: 'proposed', consequences: 'later' });
  const before = tipOf(p);
  const env = { HB_FETCH_WINDOW: '30' };
  assert.equal(task(p.project, ['decision', 'list'], { env }), "decision-1  accepted  DH-1  Don't use: Node\ndecision-2  proposed  -  Second\n");
  assert.deepEqual(task(p.project, ['decision', 'list', '--json'], { env }).decisions, [
    { id: 'decision-1', title: "Don't use: Node", status: 'accepted', task: 'DH-1' },
    { id: 'decision-2', title: 'Second', status: 'proposed', task: null },
  ]);
  const one = task(p.project, ['decision', 'show', 'decision-1', '--json'], { env });
  assert.deepEqual(one.sections, { context, decision: 'Use Node.', consequences: null });
  assert.equal(one.fields.title, "Don't use: Node");
  assert.equal(task(p.project, ['decision', 'show', 'decision-1'], { env }), show(p, names(p)[0]));
  assert.equal(task(p.project, ['decision', 'show', 'decision-2', '--json'], { env }).sections.consequences, 'later');
  for (const a of [['decision', 'show', 'decision-9'], ['decision', 'show']]) assert.equal(run(p.project, a, { env }).status, 1, a.join(' '));
  assert.equal(tipOf(p), before);
});

test('--dry-run prints the files and the earlier decision\'s status change and writes nothing', () => {
  const p = fresh();
  record(p);
  const before = tipOf(p);
  const text = task(p.project, [...args({ title: 'Next', supersedes: 'decision-1' }), '--dry-run'], { as: 'claude:coord' });
  assert.match(text, /add decisions\/decision-2 - Next\.md/);
  assert.match(text, /change decisions\/decision-1 - Use-Node\.md/);
  assert.match(text, /decision-1 status accepted -> superseded/);
  const res = run(p.project, [...args({ title: 'Next', supersedes: 'decision-1' }), '--dry-run', '--json'], { as: 'claude:coord' });
  assert.deepEqual(JSON.parse(res.stdout).decisionStatus, [{ id: 'decision-1', from: 'accepted', to: 'superseded' }]);
  assert.equal(tipOf(p), before);
  assert.deepEqual(names(p), ['decisions/decision-1 - Use-Node.md']);
});

// What Backlog.md 1.55.3 `decision edit <id> -s rejected` left of the three files that the chain below records (DH-182 plan step 7,
// captured with `npx -p backlog.md@1.55.3 backlog decision edit` on a copy of the ledger; docs/evidence.md has the commands and output).
const BODY = '\n## Context\n\nWe need a runtime.\n\n## Decision\n\nUse Node.\n\n## Consequences\n\nA start-up cost.\n\n';
const edited = (front) => `---\n${front.join('\n')}\n---\n${BODY}`;
const SAMPLES = {
  'decision-1 - Use-Node.md': edited(['id: decision-1', "title: 'Use Node'", `date: '${NOW}'`, 'status: rejected', 'task: DH-1', "partly_superseded_by: 'decision-2'"]),
  'decision-2 - Use-Node-22.md': edited(['id: decision-2', "title: 'Use Node 22'", `date: '${NOW}'`, 'status: rejected', 'task: DH-1', "partly_supersedes: 'decision-1'", "replaces: 'the runtime version'", "superseded_by: 'decision-3'"]),
  'decision-3 - Dont-pin-use-Node-24.md': edited(['id: decision-3', "title: 'Don''t pin: use Node 24'", `date: '${NOW}'`, 'status: rejected', "supersedes: 'decision-2'"]),
};

test('a file Backlog.md rewrites keeps its fields and text, and list and show still read it', () => {
  // The three files as Backlog.md leaves them, in one commit: `record` produced them in the tests above (exact text and
  // both supersessions); this test reads the files after Backlog.md's rewrite.
  const { remote } = fixtures.tasks(0);
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries(Object.entries(SAMPLES).map(([name, text]) => [`decisions/${name}`, text])), message: 'Backlog.md edits' }]);
  const p = { remote };
  for (const [name, sample] of Object.entries(SAMPLES)) assert.equal(sample, show(p, `decisions/${name}`).replace(/^status: .*$/m, 'status: rejected'), name);
  const read = readDecisions(new Map(Object.entries(SAMPLES).map(([name, text]) => [`decisions/${name}`, text])));
  assert.deepEqual(read.map(listLine), ['decision-1  rejected  DH-1  Use Node', 'decision-2  rejected  DH-1  Use Node 22', "decision-3  rejected  -  Don't pin: use Node 24"]);
  assert.deepEqual(read.map((d) => d.sections), Array(3).fill({ context: 'We need a runtime.', decision: 'Use Node.', consequences: 'A start-up cost.' }));
  assert.equal(read[1].fields.superseded_by, 'decision-3');
  assert.equal(read[1].fields.replaces, 'the runtime version');
});
