// hb lane end to end (src/lane.mjs) for a task whose branch merged the integration branch after its review (DH-1861): the
// lane merges the branch head, which keeps the reviewed patch, not the reviewed head that conflicts again. The merge
// resolved a conflict, so it waits at REVIEW until a code recheck of it is recorded (DH-2405). Fixture evidence only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';

import { COORD, PARAGRAPH, fixture, originMain, receipts } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

const write = (p, text) => fs.writeFileSync(path.join(p.project, 'guide.md'), text);
const OURS = PARAGRAPH.replace('This paragraph', 'That paragraph');

// DH-2's reviewed head changes the first word of the paragraph of guide.md; main then removes the blank line above it. Git
// reports a conflict, and the word merge another, since the two changes touch neighbouring words. DH-2's branch merges main
// and keeps both; a Markdown patch is compared without context (DH-1781), so the branch head keeps the reviewed patch.
function refreshed() {
  const p = fixture();
  const { project } = p;
  const t = tmp();
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', 'work-DH-2', 'origin/hb/task/DH-2');
  write(p, `# Guide\n\n${OURS}\n`);
  git(project, 'commit', '-qam', 'DH-2 changes guide.md');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-2');
  const reviewed = git(project, 'rev-parse', 'HEAD');
  const { batchBaseline } = task(project, ['status', 'DH-2', '--json']);
  task(project, ['record', 'DH-2', 'run', '--file', writeJsonFile(t, 'run.json', { run: `run-${reviewed.slice(0, 8)}`, head: reviewed, verdict: 'pass', claimant: 'codex:w2', role: 'implementer' })], { as: 'codex:w2' });
  task(project, ['record', 'DH-2', 'review', '--file', writeJsonFile(t, 'r.json', { base: batchBaseline, head: reviewed, findings: [] })], { as: 'claude:reviewer' });
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  write(p, `# Guide\n${PARAGRAPH}\n`);
  git(project, 'commit', '-qam', 'main changes guide.md');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'checkout', '-q', 'work-DH-2');
  assert.throws(() => git(project, 'merge', '-q', '--no-edit', 'origin/main'), 'the reviewed head conflicts with main');
  write(p, `# Guide\n${OURS}\n`);
  git(project, 'commit', '-qam', 'Merge main into DH-2');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-2');
  const branchHead = git(project, 'rev-parse', 'HEAD');
  git(project, 'checkout', '-q', 'main');
  return { p, reviewed, branchHead };
}

test('a task whose branch resolved a conflict with main after its review is rechecked, then merged from its branch head and lands', () => {
  const { p, reviewed, branchHead } = refreshed();
  const derived = () => task(p.project, ['show', 'DH-2', '--json']).derived;
  const before = derived();
  assert.deepEqual([before.stage, before.reviewedHead, before.inputs.taskBranch, before.inputs.refreshMerges], ['REVIEW', reviewed, branchHead, undefined]);
  task(p.project, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(tmp(), 'recheck.json', { subject: 'code', head: branchHead, findings: [] })], { as: 'claude:reviewer' });
  const d = derived();
  assert.deepEqual([d.stage, d.reviewedHead, d.inputs.taskBranch, d.inputs.refreshMerges], ['VERIFY', branchHead, branchHead, undefined]);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.steps.map((s) => [s.task, s.how, s.samePatch]), [['DH-1', 'clean merge', true], ['DH-2', 'clean merge', true]]);
  const two = prep.steps[1];
  // The rechecked branch head is the reviewed head the lane merges, the merge's second parent.
  assert.deepEqual([two.reviewedHead, two.branchHead], [branchHead, branchHead]);
  assert.equal(git(p.project, 'rev-list', '--parents', '-n', '1', two.merge), `${two.merge} ${two.base} ${branchHead}`);
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.equal(originMain(p), prep.head);
  const [verify] = receipts(p, 'DH-2', 'verify');
  assert.deepEqual([verify.reviewedHead, verify.range], [branchHead, { base: two.base, head: two.merge }]);
  assert.equal(receipts(p, 'DH-1', 'verify').length, 1);
});
