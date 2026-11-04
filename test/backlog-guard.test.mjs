// DH-40: writes never silently move a task back, --dry-run previews every write, and backlog/ follows the ledger.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncCheckout } from '../components/backlog/lib/ledger.mjs';
import { advance, clone, fixtures, git, ledgerTip, makeProject, makeReady, run, sameInClone, setup, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const taskFile = (p, id) => path.join(p, 'backlog/tasks', fs.readdirSync(path.join(p, 'backlog/tasks')).find((f) => f.startsWith(`${id.toLowerCase()} - `)));
const branches = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/task/*');
const checkoutHead = (p) => git(path.join(p, 'backlog'), 'rev-parse', 'HEAD');
const verifyFields = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history.filter((r) => r.type === 'verify').at(-1).receipt;

// The state a dry run must leave as it found it.
const snapshot = (p, remote) => ({ tip: ledgerTip(remote), branches: branches(p), head: checkoutHead(p),
  files: fs.readdirSync(path.join(p, 'backlog/tasks')).map((f) => fs.readFileSync(path.join(p, 'backlog/tasks', f), 'utf8')) });

function expectRefused(p, remote, args, as, pattern) {
  const tip = ledgerTip(remote);
  const res = run(p, args, { as });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, pattern);
  assert.match(res.stderr, /reopen it with reject or scope-change, or change the task/);
  assert.equal(ledgerTip(remote), tip);
  // A dry run of the same write is refused with the same message and prints nothing.
  const dry = run(p, [...args, '--dry-run', '--json'], { as });
  assert.equal(dry.status, 1);
  assert.equal(dry.stdout, '');
  assert.equal(dry.stderr, res.stderr);
  return res.stderr;
}

describe('regression guard', () => {
  test('writes that would move a task back without an explicit reopen are refused', () => {
    const { root, remote, project } = fixtures.at('VERIFY');
    const t = tmp();
    const { batchBaseline: base, reviewedHead: head } = status(project);
    expectRefused(project, remote, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [{ id: 'B1', severity: 'blocker', text: 'broken' }] })],
      'claude:reviewer', /refused: this write would move DH-1 from VERIFY to REVIEW \(review\)/);
    advance(project, 'DH-1', 'DONE');
    const verify = verifyFields(project);
    const v = JSON.parse(git(project, 'show', `origin/hb/backlog:${verify}`));
    const fields = Object.fromEntries(['integrated', 'integration', 'range', 'reviewedHead', 'checks'].map((k) => [k, v[k]]));
    expectRefused(project, remote, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', fields)], 'claude:coord', /would move DH-1 from DONE to ACCEPTANCE \(verify\)/);
    expectRefused(project, remote, ['accept', 'DH-1', '--channel', 'chat'], 'claude:coord', /would move DH-1 from DONE to ACCEPTANCE \(owner-decision\)/);
    // A material open question added to a finished task is refused too, after a finished release as before it.
    run(project, ['release', 'DH-1', '--reason', 'x'], { as: 'claude:coord' });
    const file = taskFile(project, 'DH-1');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, `${text}\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] material: is this right?\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
    expectRefused(project, remote, ['save', 'DH-1'], 'claude:coord', /would move DH-1 from DONE to REFINING/);
    fs.writeFileSync(file, text);
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
    const [a, b] = sameInClone(root, remote, project);
    assert.deepEqual(b, a);
  });
});
