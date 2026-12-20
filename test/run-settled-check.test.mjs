// DH-732: a run recorded as passed stays passed when it is checked again after hb gave its worktree back. A plain
// `hb run --check` shows the stored verdict and may note a build record; `--reverify` verifies it again.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { groomCheckLine } from '../src/archon.mjs';
import { importHost } from '../src/host.mjs';
import { recentRuns } from '../src/brief.mjs';
import { report } from '../src/runs.mjs';
import { treeHash, walk, writeJson } from '../src/util.mjs';
import { HB, ROOT, RUN, archon, git, node, stage } from './run-retrospective-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const hb = (s, ...args) => spawnSync(process.execPath, [HB, 'run', ...args, '--as', 'claude:tester', '--project', s.p], {
  cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), ARCHON_HOME: path.join(s.p, 'archon-home'), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' }, windowsHide: true,
});
const read = (...f) => fs.readFileSync(path.join(...f));
// .git is left out: hb's own release check may add a git object, which is not a record of the run.
const list = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => !/^\.git([\\/]|$)/.test(f)).sort();

test('run comparisons exclude only root Git metadata with either separator', (t) => {
  const keep = ['.gitignore', 'run.json', 'nested/.git/config', 'nested\\.git\\HEAD'];
  t.mock.method(fs, 'readdirSync', (dir, options) => {
    assert.equal(dir, 'run');
    assert.deepEqual(options, { recursive: true });
    return ['.git', '.git/HEAD', '.git\\objects\\ab\\cd', ...keep];
  });
  assert.deepEqual(list('run'), keep.sort());
});

// A passed run whose worktree hb gave back: recorded by wait, then the folder removed as retire does.
function retired(options = {}) {
  const s = stage({ workflow: 'hornbook-selftest', improvement: { retrospective: 'off' }, seed: false, ...options });
  const detail = JSON.parse(read(s.detail));
  detail.user_message = 'selftest';
  writeJson(s.detail, detail);
  const waited = hb(s, '--wait', RUN);
  assert.equal(waited.status, options.gate === 'failed' ? 1 : 0, waited.stderr);
  fs.rmSync(detail.working_path, { recursive: true, force: true });
  return { s, detail, record: path.join(s.artifacts, 'run-record.json'), lines: path.join(s.p, '.harness/runs.jsonl') };
}

test('a plain check without a build record leaves the passed verdict intact; --reverify verifies it again', () => {
  const { s, record, lines } = retired();
  const before = { record: read(record), lines: read(lines), files: list(s.p), artifacts: list(s.artifacts) };
  assert.equal(JSON.parse(before.record).verdict, 'passed');

  const check = hb(s, '--check', RUN);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(JSON.parse(check.stdout).verdict, 'passed');
  assert.match(check.stderr, /recorded verdict shown as it stands/);
  assert.match(check.stderr, /not reverified or re-recorded/);
  assert.match(check.stderr, /may note a pending or changed build record on the task/);
  assert.doesNotMatch(check.stderr, /nothing was checked or written/);
  assert.match(check.stderr, new RegExp(`hb run --check ${RUN} --reverify`));
  assert.deepEqual(read(record), before.record);
  assert.deepEqual(read(lines), before.lines);
  assert.deepEqual(list(s.artifacts), before.artifacts);
  assert.deepEqual(list(s.p), before.files);
  const json = hb(s, '--check', RUN, '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(read(lines), before.lines);

  const again = hb(s, '--check', RUN, '--reverify');
  assert.equal(again.status, 0, again.stderr);
  const summary = JSON.parse(again.stdout);
  assert.equal(summary.verdict, 'passed');
  assert.deepEqual(summary.problems, []);
  assert.equal(JSON.parse(read(record)).verdict, 'passed');
  const rows = read(lines).toString().trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.verdict), ['passed', 'passed']);

  // The run lists and the pass-rate report count it as passed.
  const listed = recentRuns(s.p, { archon: { runs: () => ({ runs: [{ id: RUN, workflow_name: 'hornbook-selftest', user_message: 'selftest', status: 'completed', started_at: '2026-11-05T10:00:00.000Z', completed_at: '2026-11-05T11:00:00.000Z' }] }), get: () => ({}) } });
  assert.deepEqual(listed.rows.map((r) => [r.run, r.verdict]), [[RUN, 'passed']]);
  assert.equal(report(s.p, { end: '2026-11-07' }).rows.find((r) => r.workflow === 'hornbook-selftest').passed, 1);
});

test('an invalid manifest blocks retained-host ref writes and permits inspection and closing', async (t) => {
  const oldHost = fs.mkdtempSync(path.join(TEST_TMP, 'retained-host-'));
  for (const dir of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, dir), path.join(oldHost, dir), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(oldHost, 'package.json'));
  fs.writeFileSync(path.join(oldHost, 'bin/hb.mjs'), `
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const { workflow_name } = JSON.parse(readFileSync(process.env.HB_TEST_DETAIL));
if (process.argv.includes('--close')) console.log('closed locally');
else if (['hornbook-recheck', 'hornbook-adjudicate'].includes(workflow_name) && !process.argv.includes('--digest')) console.log('proposal inspected');
else execFileSync('git', ['update-ref', 'refs/heads/hb/backlog', 'HEAD'], { windowsHide: true });
`);
  const builder = { hostFingerprint: treeHash(oldHost, walk(oldHost)) };
  importHost(oldHost, builder, archon());
  const s = stage({ seed: false, builder, workflow: 'hornbook-integrate' });
  fs.writeFileSync(path.join(s.p, 'harness.json'), '{ invalid');
  // Report both regressions on the old source without letting its write persist into the inspection checks.
  await t.test('deliver refuses before calling an unguarded retained host', () => {
    const separate = stage({ seed: false, builder, workflow: 'hornbook-integrate' });
    // The stub task script carries the split-routing marker (DH-1076), so only the retained host is refused.
    fs.mkdirSync(path.join(separate.p, '.harness/bin/lib'), { recursive: true });
    fs.writeFileSync(path.join(separate.p, '.harness/bin/lib/remotes.mjs'), 'export const SPLIT_ROUTING = 1;\n');
    for (const [manifest, refusal] of [['{ invalid', /invalid JSON/], ['{ "workflowRemote": "hb-private" }', /the retained host lacks the workflow push guard/]]) {
      fs.writeFileSync(path.join(separate.p, 'harness.json'), manifest);
      const delivered = spawnSync(process.execPath, [HB, 'deliver', 'DH-1', '--as', 'claude:tester'], {
        cwd: separate.p, encoding: 'utf8', env: { ...process.env, ...archon(), ARCHON_HOME: path.join(separate.p, 'archon-home'), HB_TEST_DETAIL: separate.detail }, windowsHide: true,
      });
      assert.equal(delivered.status, 1, delivered.stderr);
      assert.match(delivered.stderr, /workflowRemote routing refused/);
      assert.match(delivered.stderr, refusal);
      assert.equal(git(separate.p, 'for-each-ref', 'refs/heads/hb/backlog'), '');
    }
  });
  for (const flag of ['--check', '--wait']) {
    const result = hb(s, flag, RUN);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /workflowRemote routing refused.*invalid JSON/);
    assert.equal(git(s.p, 'for-each-ref', 'refs/heads/hb/backlog'), '');
  }
  const detail = { ...JSON.parse(read(s.detail)), id: RUN };
  writeJson(s.detail, detail);
  const closed = hb(s, '--check', RUN, '--close');
  assert.equal(closed.status, 0, closed.stderr);
  assert.equal(closed.stdout.trim(), 'closed locally');

  const provenanceFile = path.join(s.artifacts, 'provenance.json');
  const provenance = JSON.parse(read(provenanceFile));
  for (const workflow of ['hornbook-recheck', 'hornbook-adjudicate']) {
    writeJson(s.detail, { ...detail, workflow_name: workflow });
    writeJson(provenanceFile, { ...provenance, workflow });
    for (const flag of ['--check', '--wait']) {
      const inspected = hb(s, flag, RUN);
      assert.equal(inspected.status, 0, inspected.stderr);
      assert.equal(inspected.stdout.trim(), 'proposal inspected');
    }
    const confirmed = hb(s, '--check', RUN, '--digest', 'f'.repeat(64));
    assert.equal(confirmed.status, 1, confirmed.stderr);
    assert.match(confirmed.stderr, /workflowRemote routing refused.*invalid JSON/);
    assert.equal(git(s.p, 'for-each-ref', 'refs/heads/hb/backlog'), '');
  }
  // On a private workflow route even the inspection is refused before the unmarked host runs (DH-1076).
  fs.mkdirSync(path.join(s.p, '.harness/bin/lib'), { recursive: true });
  fs.writeFileSync(path.join(s.p, '.harness/bin/lib/remotes.mjs'), 'export const SPLIT_ROUTING = 1;\n');
  fs.writeFileSync(path.join(s.p, 'harness.json'), '{ "workflowRemote": "hb-private" }');
  for (const flag of ['--check', '--wait']) {
    const inspected = hb(s, flag, RUN);
    assert.equal(inspected.status, 1, inspected.stderr);
    assert.match(inspected.stderr, /the retained host lacks the workflow push guard or the split-routing marker/);
    assert.doesNotMatch(inspected.stdout, /proposal inspected/);
  }
  fs.writeFileSync(path.join(s.p, 'harness.json'), '{ invalid');
  const otherRun = '09876543-4321-4321-4321-098765432109';
  fs.writeFileSync(path.join(s.p, '.harness/runs.jsonl'), `${JSON.stringify({ launch: 'protected-lookup', run: RUN, stepBoundary: s.artifacts })}\n`);
  for (const args of [['--check', RUN, '--wait', otherRun], ['--wait', otherRun, '--check', RUN]]) {
    const mixed = hb(s, ...args);
    assert.equal(mixed.status, 1, mixed.stderr);
    assert.match(mixed.stderr, /--wait <run-id> does not go with --check/);
    assert.equal(git(s.p, 'for-each-ref', 'refs/heads/hb/backlog'), '');
  }
  fs.unlinkSync(path.join(s.p, '.harness/runs.jsonl'));
  detail.workflow_name = 'hornbook-task';
  writeJson(s.detail, detail);
  writeJson(provenanceFile, { ...provenance, workflow: detail.workflow_name });
  fs.rmSync(detail.working_path, { recursive: true, force: true });
  writeJson(path.join(s.artifacts, 'run-record.json'), { run: RUN, workflow: detail.workflow_name, status: 'completed', verdict: 'passed', workingPath: detail.working_path, problems: [] });
  const stored = hb(s, '--check', RUN, '--json');
  assert.equal(stored.status, 0, stored.stderr);
  assert.equal(JSON.parse(stored.stdout).verdict, 'passed');
  assert.match(stored.stderr, /recorded verdict shown as it stands/);
  assert.equal(git(s.p, 'for-each-ref', 'refs/heads/hb/backlog'), '');
});

test('run help describes the stored verdict and possible task note', () => {
  const help = spawnSync(process.execPath, [HB, 'run', '--help'], { encoding: 'utf8', windowsHide: true });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /not reverified or re-recorded/);
  assert.match(help.stdout, /may note a pending or changed build record on the task/);
  assert.match(help.stdout, /--reverify verifies it again/);
  assert.doesNotMatch(help.stdout, /nothing is written/);
});

test('a run that was not recorded as passed still gets the gone-worktree problem; --reverify needs --check', () => {
  const { s, record } = retired({ gate: 'failed' });
  assert.equal(JSON.parse(read(record)).verdict, 'blocked');
  for (const extra of [[], ['--reverify']]) {
    const check = hb(s, '--check', RUN, ...extra);
    assert.equal(check.status, 1, check.stderr);
    const summary = JSON.parse(check.stdout);
    assert.equal(summary.verdict, 'blocked');
    assert.ok(summary.problems.some((p) => /is gone; surfaces not verified/.test(p)), summary.problems.join('\n'));
  }
  const bare = hb(s, '--reverify');
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /--reverify goes with --check <run-id>/);
});

test('a passed record marked unfinished is checked as before, so a refused delivery can be retried', () => {
  const { s, record, lines } = retired();
  writeJson(record, { ...JSON.parse(read(record)), unfinished: 'delivery or receipts refused' });
  const check = hb(s, '--check', RUN);
  assert.equal(check.status, 0, check.stderr);
  assert.doesNotMatch(check.stderr, /recorded verdict shown as it stands/);
  const rewritten = JSON.parse(read(record));
  assert.equal(rewritten.verdict, 'passed');
  assert.equal(rewritten.unfinished, undefined);
  assert.equal(read(lines).toString().trim().split('\n').length, 2);
});

test('after a recorded groom the next: lines name the stored-verdict check and the final round folder', () => {
  const { s, detail, record } = retired();
  detail.workflow_name = 'hornbook-groom';
  writeJson(s.detail, detail);
  for (const n of [1, 2]) writeJson(path.join(s.artifacts, 'rounds', String(n), 'round.json'), { n });
  fs.mkdirSync(path.join(s.artifacts, 'rounds', '3'));
  writeJson(record, { ...JSON.parse(read(record)), workflow: 'hornbook-groom' });
  const before = read(record);
  const check = hb(s, '--check', RUN);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stderr, new RegExp(`next: .*hb run --check ${RUN} --as claude:tester`));
  assert.match(check.stderr, /next: to see this groom again \(may show the stored verdict or verify and record again; a build record may be noted\): hb run --check/);
  assert.ok(check.stderr.includes(`next: its proposal.md and split/ drafts are in ${path.join(s.artifacts, 'rounds', '2')}\n`), check.stderr);
  assert.deepEqual(read(record), before);
});

// DH-897: the printed summary of a groom Archon failed for a refused proposal that a later round repaired shows what the record
// says beside its verdict; a record without these keys prints none of them.
const NOTES = ['outcome', 'archonStatus', 'refusals'];
const REFUSALS = [{ round: 1, reason: 'GATE FAILED: split/suggestions: drafts are files' }];

test('the summary of --check, --check --json and --wait shows outcome, archonStatus and refusals for a repaired groom, and none of them for an ordinary pass', () => {
  const { s, detail, record } = retired();
  detail.workflow_name = 'hornbook-groom';
  writeJson(s.detail, detail);
  const plain = JSON.parse(read(record));
  writeJson(record, { ...plain, workflow: 'hornbook-groom' });
  const keys = (r) => NOTES.filter((k) => k in JSON.parse(r.stdout));
  for (const args of [['--check', RUN], ['--check', RUN, '--json'], ['--wait', RUN]]) {
    const r = hb(s, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(keys(r), [], `${args.join(' ')} of an ordinary pass`);
  }

  writeJson(record, { ...plain, workflow: 'hornbook-groom', outcome: 'refusal-repaired', archonStatus: 'failed', refusals: REFUSALS });
  const before = read(record);
  for (const args of [['--check', RUN], ['--check', RUN, '--json'], ['--wait', RUN]]) {
    const r = hb(s, ...args);
    assert.equal(r.status, 0, r.stderr);
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.verdict, 'passed');
    assert.deepEqual([summary.outcome, summary.archonStatus, summary.refusals], ['refusal-repaired', 'failed', REFUSALS], `${args.join(' ')} of a repaired groom`);
  }
  assert.deepEqual(read(record), before);
});

test('the next: line after a passed groom distinguishes a gone worktree from one kept', () => {
  const run = { run: RUN, workingPath: import.meta.dirname };
  const kept = groomCheckLine(run, 'claude:tester');
  assert.match(kept, new RegExp(`^next: .*hb run --check ${RUN} --as claude:tester$`));
  assert.doesNotMatch(kept, /read-only/);
  assert.match(kept, /verifies the run and records again/);
  const gone = groomCheckLine({ ...run, workingPath: path.join(import.meta.dirname, 'no-such-worktree') });
  assert.match(gone, /may show the stored verdict or verify and record again; a build record may be noted\): hb run --check .* --as <you>$/);
  assert.doesNotMatch(gone, /read-only/);
  // A refused recording leaves the saved pass unfinished, so the next check verifies and retries it.
  const refused = groomCheckLine({ ...run, workingPath: path.join(import.meta.dirname, 'no-such-worktree'), recorded: { refused: true } });
  assert.equal(refused, gone);
  // A record that names no worktree is verified again by checkRun.
  assert.match(groomCheckLine({ run: RUN }, 'claude:tester'), /verifies the run and records again/);
});

// DH-1004: the record keeps the error text of each failed node, on one line of at most 300 characters.
test('run-record.json keeps nodeErrors: one line of at most 300 characters per failed node that has an error, else {}', () => {
  const failed = (id, error) => ({ ...node(id, 'failed', 1, 0), ...(error !== undefined && { error }) });
  const quiet = retired({ extraNodes: [failed('no-text'), failed('blank', ' \n\t '), { ...node('fine', 'completed', 1, 0), error: 'not a failure' }] });
  assert.deepEqual(JSON.parse(read(quiet.record)).nodeErrors, {});

  const long = `Agent node 'x' failed: provider reported unknown: ${'y'.repeat(400)}`;
  const { record } = retired({ extraNodes: [failed('multi', "Bash node 'multi' failed [exit 1]:\n\tline one\r\n   line   two\n"), failed('long', long), failed('gone'), { ...node('fine', 'completed', 1, 0), error: 'not a failure' }] });
  const { nodeErrors } = JSON.parse(read(record));
  assert.deepEqual(Object.keys(nodeErrors).sort(), ['long', 'multi']);
  assert.equal(nodeErrors.multi, "Bash node 'multi' failed [exit 1]: line one line two");
  assert.equal(nodeErrors.long, long.slice(0, 300));
  assert.equal(nodeErrors.long.length, 300);
});
