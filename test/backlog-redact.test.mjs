// hb task redact (DH-2191): a string the owner names is replaced in every commit of the backlog branch, and every
// fingerprint that cited the old text is carried, so the rewritten ledger reads the same and verifies.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clone, git, ledgerTip, makeProject, refine, run, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { parseTask, sectionHashes, sha256, taskVersion } from '../components/backlog/lib/format.mjs';
import { statePath } from '../src/names.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const S = 'Zebra-Quartz-7781';
const CO = 'claude:coord';
const NOW = '2026-12-15T12:00:00.000Z';
const BRANCH = 'refs/heads/hb/backlog';
const raw = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });

// A backlog whose history holds S in a card (DH-1's Description), its saved version, a receipt's reason (DH-2's groom
// hold) and a commit message (the improvement's cause), with an adjudication citing a grill receipt's hash and a backlog
// commit, a READY approval and an integration fence.
const fixture = () => snapshot('redact', () => {
  const p = makeProject();
  const { project } = p;
  task(project, ['init', '--prefix', 'DH'], { as: CO });
  task(project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as: CO });
  task(project, ['new', 'Task 1'], { as: CO });
  task(project, ['new', 'Owner’s task 2'], { as: CO }); // a non-ASCII path no string touches
  refine(project, 'DH-1', CO, { description: `Keep ${S} out of the log.` });
  refine(project, 'DH-2', CO);
  const t = tmp();
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(t, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const grill = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  const hash = sha256(raw(project, 'show', `refs/remotes/origin/hb/backlog:${grill}`));
  const version = taskVersion(parseTask(fs.readFileSync(taskPath(project, 'DH-1'), 'utf8')));
  const ledger = git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', {
    subject: 'task', taskVersion: version, ledger, run: 'run-adj-1', sources: [{ receipt: grill, hash }],
    dispositions: [{ receipt: grill, finding: 'F1', severity: 'blocker', disposition: 'accepted', reason: 'no change needed', evidence: [] }],
  })], { as: CO });
  task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
  const base = git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  const fence = task(project, ['integration-fence', '--base', base, '--attempt', '0123456789abcdef', '--json']).fence;
  git(project, 'push', '-q', 'origin', `${fence}:${BRANCH}`);
  task(project, ['groom-hold', 'DH-2', '--reason', `waits on ${S} rotation`], { as: CO });
  const body = path.join(t, 'body.md');
  fs.writeFileSync(body, 'The log keeps a value it should not.\n');
  task(project, ['improvement', '--title', 'Keep the log clean', '--body', body, '--cause', `the log printed ${S}`], { as: CO });
  return p;
});

const stringsFile = (text) => { const f = path.join(tmp(), 'strings.txt'); fs.writeFileSync(f, text); return f; };
const redact = (project, file, extra = [], as = CO) => run(project, ['redact', '--strings', file, ...extra], { as, env: { HB_FETCH_WINDOW: '0' } });
const lastSeen = (project) => { const f = path.resolve(project, git(project, 'rev-parse', '--git-path', 'hb/ledger-tip')); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : null; };
const refsOf = ({ remote, project }) => ({
  remote: ledgerTip(remote),
  tracking: git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog'),
  local: git(project, 'rev-parse', BRANCH),
  checkout: git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'),
  lastSeen: lastSeen(project),
});
// Every commit message and every blob of the remote branch's history, as one text.
const history = (remote, head = ledgerTip(remote)) => {
  const commits = raw(remote, 'rev-list', head).trim().split('\n');
  return commits.map((c) => raw(remote, 'cat-file', 'commit', c) + raw(remote, 'ls-tree', '-r', c).trim().split('\n')
    .map((line) => raw(remote, 'cat-file', 'blob', line.split(/\s+/)[2])).join('\n')).join('\n');
};

// The fingerprints the rewrite changed, computed here from the two histories: commit ids pair up in order, receipts by
// their unchanged names, and task files give their versions and section digests.
function fingerprintMap(remote, oldHead, newHead) {
  const map = new Map();
  const add = (a, b) => { if (a !== b) map.set(a, b); };
  const oldList = raw(remote, 'rev-list', '--reverse', oldHead).trim().split('\n');
  const newList = raw(remote, 'rev-list', '--reverse', newHead).trim().split('\n');
  assert.equal(newList.length, oldList.length, 'the rewrite keeps every commit');
  const files = (c) => new Map(raw(remote, 'ls-tree', '-r', '-z', '--name-only', c).split('\0').filter(Boolean).map((f) => [f, raw(remote, 'show', `${c}:${f}`)]));
  oldList.forEach((c, i) => {
    add(c, newList[i]);
    const before = files(c), after = files(newList[i]);
    for (const [f, text] of before) {
      if (f.startsWith('receipts/')) add(sha256(text), sha256(after.get(f)));
      if (/^tasks\/[a-z]+-\d+ - .*\.md$/i.test(f)) {
        const next = [...after].find(([g]) => g.startsWith(`${f.split(' - ')[0]} - `))[1];
        const [a, b] = [parseTask(text), parseTask(next)];
        add(taskVersion(a), taskVersion(b));
        const [sa, sb] = [sectionHashes(a), sectionHashes(b)];
        for (const k of Object.keys(sa)) add(sa[k], sb[k]);
      }
    }
  });
  return map;
}
const mapped = (value, map) => JSON.parse(JSON.stringify(value).replaceAll(S, '<private-1>')
  .replace(/(?<![0-9a-zA-Z])([0-9a-f]{64}|[0-9a-f]{40})(?![0-9a-zA-Z])/g, (t) => map.get(t) ?? t));
const statusOf = (project, id) => task(project, ['status', id, '--json', '--now', NOW], { env: { HB_FETCH_WINDOW: '0' } });

describe('hb task redact', () => {
  test('replaces the string in every commit, keeps every status and verifies after the rewrite', () => {
    const p = fixture();
    const { project, remote } = p;
    const oldHead = ledgerTip(remote);
    const before = history(remote);
    assert.ok(before.includes(`"reason": "waits on ${S}`), 'a receipt reason holds the string');
    assert.match(raw(remote, 'log', '--format=%B', oldHead), new RegExp(S));
    assert.ok(raw(remote, 'ls-tree', '-r', '--name-only', oldHead).split('\n').some((f) => f.startsWith('versions/') && raw(remote, 'show', `${oldHead}:${f}`).includes(S)), 'a saved version holds the string');
    const ids = ['DH-1', 'DH-2', 'DH-3'];
    const statuses = Object.fromEntries(ids.map((id) => [id, statusOf(project, id)]));
    assert.equal(statuses['DH-1'].stage, 'READY');
    const file = stringsFile(`${S}\n`);

    const preview = redact(project, file);
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(ledgerTip(remote), oldHead, 'a preview moves nothing');
    const done = redact(project, file, ['--yes']);
    assert.equal(done.status, 0, done.stderr + done.stdout);
    const newHead = ledgerTip(remote);
    assert.notEqual(newHead, oldHead);

    // 1: no commit of the remote branch holds the string.
    assert.ok(!history(remote).includes(S), 'the remote history still holds the string');
    // 6: the preview, the --yes output and the receipt hold the count and never the string.
    const receipt = JSON.parse(raw(remote, 'show', `${newHead}:${raw(remote, 'diff-tree', '--no-commit-id', '--name-only', '-r', newHead).trim()}`));
    assert.equal(receipt.type, 'redaction');
    assert.equal(receipt.task, '*');
    assert.equal(receipt.replacedHead, oldHead);
    assert.equal(receipt.rewrittenHead, git(remote, 'rev-parse', `${newHead}^`));
    assert.ok(receipt.replacements > 0);
    for (const text of [preview.stdout, preview.stderr, done.stdout, done.stderr, JSON.stringify(receipt)]) assert.ok(!text.includes(S), text);
    for (const text of [preview.stdout, done.stdout]) assert.match(text, new RegExp(`\\b${receipt.replacements} replacements\\b`));
    // This clone follows the new head: tracking ref, local branch, checkout and last-seen tip.
    assert.deepEqual(refsOf(p), { remote: newHead, tracking: newHead, local: newHead, checkout: newHead, lastSeen: newHead });

    // 2: every task reads the same once fingerprints are mapped, the adjudication's ledger and source hash included.
    const map = fingerprintMap(remote, oldHead, receipt.rewrittenHead);
    map.set(oldHead, newHead);
    for (const id of ids) assert.deepEqual(statusOf(project, id), mapped(statuses[id], map), id);
    const adjudication = raw(remote, 'ls-tree', '-r', '--name-only', newHead).split('\n').find((f) => /^receipts\/DH-1\/.*-adjudication-/.test(f));
    const adj = JSON.parse(raw(remote, 'show', `${newHead}:${adjudication}`));
    assert.equal(git(remote, 'merge-base', '--is-ancestor', adj.ledger, newHead), '');
    assert.equal(adj.sources[0].hash, sha256(raw(remote, 'show', `${newHead}:${adj.sources[0].receipt}`)));

    // A path no listed string touches keeps its exact bytes, a non-ASCII title included.
    const paths = (c) => raw(remote, 'ls-tree', '-r', '-z', '--name-only', c).split('\0').filter(Boolean);
    assert.ok(paths(oldHead).some((f) => f.includes('Owner’s-task-2')));
    const renamedVersion = (f) => map.has(f.match(/^versions\/([0-9a-f]{64})\.json$/)?.[1]);
    assert.deepEqual(paths(oldHead).filter((f) => !renamedVersion(f) && !paths(newHead).includes(f)), []);

    // 3: the rewritten ledger, with its fence, verifies.
    const verify = task(project, ['verify', '--json'], { anyExit: true, env: { HB_FETCH_WINDOW: '0' } });
    assert.deepEqual(verify.problems, []);
    assert.equal(verify.ok, true);
  });

  test('refuses while a finished run is not checked yet, and moves no ref', () => {
    const p = fixture();
    const refs = refsOf(p);
    fs.mkdirSync(path.dirname(statePath(p.project, 'runs.jsonl')), { recursive: true });
    fs.writeFileSync(statePath(p.project, 'runs.jsonl'), `${JSON.stringify({ run: 'r-1', task: 'DH-2', at: NOW })}\n`);
    const res = redact(p.project, stringsFile(`${S}\n`), ['--yes']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /run r-1/);
    assert.deepEqual(refsOf(p), refs);
  });

  test('refuses the push when the remote moved after the preview, and moves nothing here', () => {
    const p = fixture();
    const file = stringsFile(`${S}\n`);
    assert.equal(redact(p.project, file).status, 0);
    const refs = refsOf(p);
    const other = clone(p.root, p.remote, 'other');
    task(other, ['new', 'Task 4'], { as: CO });
    const moved = ledgerTip(p.remote);
    const res = redact(p.project, file, ['--yes']);
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /moved|lease|rejected/i);
    assert.equal(ledgerTip(p.remote), moved);
    assert.deepEqual(refsOf(p), { ...refs, remote: moved });
  });

  test('refuses a string the check of the rewritten head finds changes the ledger, and moves no ref', () => {
    const p = fixture();
    const refs = refsOf(p);
    const res = redact(p.project, stringsFile('reason\n'), ['--yes']);
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /rewritten head/);
    assert.deepEqual(refsOf(p), refs);
  });

  test('refuses an empty list, a short or hex-only string and another actor before any change', () => {
    const p = fixture();
    const refs = refsOf(p);
    for (const [text, why] of [['', /empty/], ['abc12\n', /6 characters/], ['deadbeef00\n', /hex/]]) {
      const res = redact(p.project, stringsFile(text));
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, why);
    }
    const res = redact(p.project, stringsFile(`${S}\n`), [], 'claude:other');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /coordinator|PO/);
    assert.deepEqual(refsOf(p), refs);
  });
});
