// DH-2624: a corrected document that a project lists under checkTiers.reportOnly.edits lands with the short checks. The
// setting and the files that qualify are decided in process, on commits built with git commit-tree; one real pair of
// landings shows the checks that run, the receipt and the second look before the push.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { selectChecks, selectionLine } from '../src/lane-selection.mjs';
import { validateTiers } from '../src/manifest.mjs';
import { readHostTiming } from '../src/metrics-timing.mjs';
import { COORD, fixture, originMain, receipts } from './lane-fixture.mjs';
import { git, tmp } from './backlog-helpers.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const pass = (r) => { assert.equal(r.ok, true, r.lines.join('\n')); return r; };
const tiersWith = (reportOnly) => ({ quick: { test: 'node trace.cjs quick' }, full: { test: 'node trace.cjs full' }, singleTest: ['node', 'trace.cjs', '{test}'], reportOnly });
const checks = { docs: 'node trace.cjs docs' };

test('the setting takes a list of literal paths, alone or beside a reports folder, and names itself when it is wrong', () => {
  const refusal = (setting) => { try { validateTiers(tiersWith({ checks, ...setting })); return null; } catch (e) { return e.message; } };
  for (const setting of [{ edits: ['docs/log.md', 'docs/notes'] }, { directory: 'reports', edits: ['README.md'] }, { directory: 'reports' }]) {
    assert.equal(refusal(setting), null, JSON.stringify(setting));
  }
  for (const setting of [{}, { edits: [] }, { edits: 'docs' }, { directory: 'reports', edits: [] }, { directory: '/reports', edits: ['docs'] },
    ...['/docs', 'docs/../src', '..', 'docs/*.md', '.github', 'docs/.hidden', 'docs/', ''].map((bad) => ({ edits: ['docs', bad] }))]) {
    assert.match(refusal(setting) ?? 'accepted', /checkTiers\.reportOnly/, JSON.stringify(setting));
  }
  assert.match(refusal({ edits: ['docs'], checks: undefined }) ?? 'accepted', /checkTiers\.reportOnly/);
});

// `lane(edit)` is a lane of one commit on a start commit that holds `files`; `reason` is why it gets the full checks.
function repository(reportOnly, files) {
  const project = tmp(), shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  git(project, 'init', '-q');
  git(project, 'config', 'user.name', 'tester');
  git(project, 'config', 'user.email', 'tester@example.invalid');
  const tiers = tiersWith({ checks, ...reportOnly });
  write(path.join(shared, 'check-tiers.json'), tiers);
  write(path.join(shared, 'checks.json'), tiers.full);
  write(path.join(shared, 'check-limit.json'), { seconds: 300 });
  sealRelease(path.join(project, '.harness/releases/test'));
  const [before, after] = ['before', 'after'].map((text) => {
    fs.writeFileSync(path.join(project, 'text'), text);
    return git(project, 'hash-object', '-w', 'text');
  });
  const put = (file, { mode = '100644', id = after } = {}) => git(project, 'update-index', '--add', '--cacheinfo', mode, id, file);
  const commit = (...parent) => git(project, 'commit-tree', git(project, 'write-tree'), ...parent, '-m', 'commit');
  for (const [file, mode] of Object.entries(files)) put(file, { mode, id: before });
  const base = commit();
  const reason = (edit) => {
    git(project, 'read-tree', base);
    edit();
    const merge = commit('-p', base);
    const lane = { id: 'lane-b-00000002', integration: 'main', route: 'origin', base, steps: [{ task: 'DH-1', base, merge }], result: null };
    return selectChecks(project, lane, { candidate: merge, release: 'test', tiers, tip: base, closed: () => [] }).selection.reason;
  };
  // No lane landed the start commit here, so changes that all qualify are refused for that alone.
  const qualifies = `the starting commit ${base.slice(0, 12)} has no usable full pass: no landed lane pushed it (a release activation, for example)`;
  return { put, reason, qualifies, remove: (file) => git(project, 'update-index', '--force-remove', file) };
}

test('only edits of listed documents and new reports qualify, and the line names the first other file and why', () => {
  const regular = ['README.md', 'OTHER.md', 'hornbook.json', 'src/app.mjs', 'docs/log.md', 'docs/two words.md', 'docs/data.txt', 'docs/AGENTS.md', 'docs/sub/deep.md',
    'docs-old/log.md', 'guide/Skills/how.md', 'reports/old.md'];
  const { put, remove, reason, qualifies } = repository({ directory: 'reports', edits: ['README.md', 'docs', 'guide/Skills', 'hornbook.json'] },
    { ...Object.fromEntries(regular.map((f) => [f, '100644'])), 'docs/run.md': '100755' });
  const listed = () => put('docs/log.md');
  for (const edit of [listed, () => put('README.md'), () => { listed(); put('docs/two words.md'); put('reports/new.md'); }]) assert.equal(reason(edit), qualifies, String(edit));
  for (const [why, edit] of [
    ['src/app.mjs is neither a listed document nor a new report', () => put('src/app.mjs')],
    ['hornbook.json is not named like a document (<name>.md)', () => put('hornbook.json')],
    ['OTHER.md is neither a listed document nor a new report', () => put('OTHER.md')],
    ['docs/sub/deep.md is in a subfolder of a listed folder', () => put('docs/sub/deep.md')],
    ['docs-old/log.md is neither a listed document nor a new report', () => put('docs-old/log.md')],
    ['docs/data.txt is not named like a document (<name>.md)', () => put('docs/data.txt')],
    ['docs/new.md is new, not an edit of a listed document', () => put('docs/new.md')],
    ['docs/two words.md is deleted, not an edited document', () => remove('docs/two words.md')],
    ['docs/two words.md is or was executable or not a regular file', () => put('docs/two words.md', { mode: '100755' })],
    ['docs/two words.md is or was executable or not a regular file', () => put('docs/two words.md', { mode: '120000' })],
    ['docs/run.md is or was executable or not a regular file', () => put('docs/run.md', { mode: '100755' })],
    ['docs/run.md is or was executable or not a regular file', () => put('docs/run.md')],
    ['docs/AGENTS.md has a usual name for agent instructions', () => put('docs/AGENTS.md')],
    ['guide/Skills/how.md is below a folder named Skills, a usual place for agent instructions', () => put('guide/Skills/how.md')],
    ['reports/CLAUDE.md has a usual name for agent instructions', () => put('reports/CLAUDE.md')],
    ['reports/old.md is an existing report, not a new one', () => put('reports/old.md')],
  ]) {
    assert.equal(reason(edit), why);
    assert.equal(reason(() => { listed(); edit(); }), why, `beside a listed document: ${why}`);
  }
  assert.equal(reason(() => { put('src/app.mjs'); put('OTHER.md'); listed(); }), 'OTHER.md is neither a listed document nor a new report');
});

test('every usual name for agent instructions is refused in any letter case, and a listed reports folder takes edits too', () => {
  const names = ['AGENTS.md', 'agents.override.md', 'Claude.md', 'CLAUDE.local.md', 'gemini.md', 'Skill.md'];
  const folders = ['skills', 'Agents', 'COMMANDS', 'policy'];
  const files = [...names, ...folders.map((f) => `${f}/x.md`), 'agents-of-change.md', 'reports/old.md'];
  const { put, reason, qualifies } = repository({ directory: 'reports', edits: [...names, ...folders, 'agents-of-change.md', 'reports'] },
    Object.fromEntries(files.map((f) => [f, '100644'])));
  for (const name of names) assert.equal(reason(() => put(name)), `${name} has a usual name for agent instructions`);
  for (const folder of folders) assert.equal(reason(() => put(`${folder}/x.md`)), `${folder}/x.md is below a folder named ${folder}, a usual place for agent instructions`);
  assert.equal(reason(() => { put('agents-of-change.md'); put('reports/old.md'); put('reports/new.md'); }), qualifies);
});

test('hb metrics counts a stored check of the short route as the tier report', () => {
  const project = tmp(), id = 'a'.repeat(32);
  const timing = { id, at: '2026-12-20T10:00:00Z', source: 'lane', release: 'test', tier: 'report' };
  write(path.join(project, '.harness/integration/host-checks/lane-1', `${id}.json`), { name: 'docs', exitCode: 0, durationMs: 4000, timing });
  const { checks: samples, gaps } = readHostTiming(project, { timestamp: Date.parse });
  assert.deepEqual([samples.map((c) => [c.tier, c.check, c.durationMs]), gaps], [[['report', 'docs', 4000]], { legacy: 0, invalid: 0 }]);
});

// A project whose DH-1 landed with the full checks, and whose lane now holds DH-2's edit of a listed document.
function corrected() {
  const p = fixture({ base: { 'docs/notes/log.md': '# Log\n\nA sentense.\n', 'trace.cjs': `const fs = require('fs'), tier = process.argv[2];
fs.appendFileSync(process.env.LANE_CHECK_COUNTER, JSON.stringify([tier, process.env.HB_CHANGED_BASE ?? null, 'HB_CHANGED_WHOLE_SUITE' in process.env]) + '\\n');
if (tier === 'quick') {
  fs.writeFileSync(process.env.HB_TEST_RESULTS + '.expected', JSON.stringify(['q']));
  fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'q', status: 'passed' }]));
}
if (tier === 'docs' && process.env.DOCS_CHECK) {
  // 'fails': the command fails, and the failed file runs again alone meanwhile; 'hides': it lists the failure and exits 0.
  const results = process.env.HB_TEST_RESULTS, list = JSON.stringify([{ id: 'links.mjs', status: 'failed' }]), dir = require('path').dirname(results);
  if (process.env.DOCS_CHECK === 'hides') { fs.writeFileSync(results, list); process.exit(0); }
  fs.writeFileSync(results + '.live', list);
  if (process.platform !== 'linux') process.exit(1); // only on Linux does hb run the file alone meanwhile
  const ran = () => fs.readFileSync(process.env.LANE_CHECK_COUNTER, 'utf8').includes('links.mjs') && !fs.readdirSync(dir).some((name) => name.endsWith('.json.log'));
  setInterval(() => ran() && process.exit(1), 20);
  setTimeout(() => process.exit(3), 15000);
}
if (tier === 'links.mjs') fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: tier, status: 'passed' }]));` }, adds: { 'DH-2': { 'docs/notes/log.md': '# Log\n\nA sentence.\n' } } });
  const { project } = p, shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared'), policy = path.join(shared, 'check-tiers.json');
  const tiers = tiersWith({ edits: ['docs/notes'], checks });
  write(policy, tiers);
  write(path.join(shared, 'checks.json'), tiers.full);
  write(path.join(shared, 'check-setup.json'), ['node', 'trace.cjs', 'setup']);
  sealRelease(path.join(project, '.harness/releases/test'));
  const ran = () => {
    const rows = fs.readFileSync(process.env.LANE_CHECK_COUNTER, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    fs.writeFileSync(process.env.LANE_CHECK_COUNTER, '');
    return rows;
  };
  const line = (r) => r.lines.find((l) => l.startsWith('checks to run:'));

  pass(lanePrep(project, ['DH-1']));
  const first = pass(laneCheck(project));
  assert.equal(line(first), 'checks to run: full, because src/dh-1/DH-1.txt is neither a listed document nor a new report');
  assert.deepEqual(ran().map(([tier]) => tier), ['setup', 'quick', 'full']);
  pass(laneLand(project, { actor: COORD }));
  const { run: lane } = receipts(p, 'DH-1', 'verify')[0], start = originMain(p);
  assert.equal(start, first.head);

  pass(lanePrep(project, ['DH-2']));
  return { p, project, policy, tiers, ran, line, lane, start };
}

test('a corrected document lands with the short checks, unless the list changed since the check', () => {
  const { p, project, policy, tiers, ran, line, lane, start } = corrected();
  const second = pass(laneCheck(project));
  assert.equal(line(second), `checks to run: short, because every change is an edit of a listed document and ${lane} passed the full checks on the starting commit ${start.slice(0, 12)}`);
  assert.deepEqual(ran(), [['setup', null, false], ['quick', null, true], ['docs', start, false]]);

  write(policy, tiersWith({ edits: ['docs/notes', 'docs/other'], checks }));
  assert.throws(() => laneLand(project, { actor: COORD }), /checks did not pass/);
  assert.equal(originMain(p), start);
  write(policy, tiers);
  pass(laneLand(project, { actor: COORD }));
  assert.equal(originMain(p), second.head);
  assert.deepEqual(receipts(p, 'DH-2', 'verify')[0].reportBase, { lane, commit: start, release: 'test' });
  assert.equal(selectionLine(read(path.join(project, '.harness/integration/lane', receipts(p, 'DH-2', 'verify')[0].run, 'lane.json')).selection), line(second));
});

// DH-3148: the short check passes only without a failed file: a run alone never recovers it, and hb names the file it ran.
test('a short check with a failed file never passes and names the file that ran alone', () => {
  const { project } = corrected();
  for (const [mode, said] of [['fails', process.platform === 'linux' ? /links\.mjs: passed alone in \d+ s; output \S+/ : /exit 1/],
    ['hides', /docs reported success \(exit code 0\) although links\.mjs failed in it/]]) {
    process.env.DOCS_CHECK = mode;
    let r;
    try { r = laneCheck(project); } finally { delete process.env.DOCS_CHECK; }
    const lines = r.lines.join('\n');
    assert.match(lines, /checks to run: short/);
    assert.equal(r.ok, false, `${mode}: ${lines}`);
    assert.match(lines, said);
    assert.throws(() => laneLand(project, { actor: COORD }), /checks did not pass/);
  }
});
