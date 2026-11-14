import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeProject, run, task, tmp, writeJsonFile, git } from './backlog-helpers.mjs';

// A valid manifest task: every required metadata field and section, an IDEA stage and legacy history.
const item = (id, dependencies = []) => ({
  meta: { id, title: `Work ${id}`, po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', dependencies, paths: ['src'] },
  sections: { description: 'Outcome', scope: 'Scope', excluded: 'Excluded', plan: '1. Build', acceptance: [{ checked: false, text: 'Works' }], dod: [{ checked: false, text: 'Checked' }], notes: 'Original context' },
  legacyStage: 'IDEA', history: 'archive/backlog.md sha256:0123456789',
});
const omit = (object, key) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));
const claimItem = (over) => ({ ...item('WP-0001'), legacyStage: 'IMPLEMENTING', claim: { implementer: 'claude:worker', branch: 'hb/task/WP-0001', baseline: 'a'.repeat(40) }, ...over });

const DIR = tmp();
let manifests = 0;
const manifest = (data) => writeJsonFile(DIR, `manifest-${++manifests}.json`, data);
const setup = () => { const p = makeProject().project; task(p, ['init'], { as: 'claude:coord' }); return p; };
const migrateData = (p, data, options = {}) => task(p, ['migrate', '--manifest', manifest(data), ...(options.args ?? [])], { as: 'claude:coord', fail: options.fail });
const migrate = (p, tasks, options = {}) => migrateData(p, { schema: 1, tasks }, options);
const ledgerRef = (p) => git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog');
const taskFiles = (p) => fs.readdirSync(path.join(p, 'backlog/tasks')).sort();
const showOf = (p, id) => task(p, ['show', id, '--json']);
const statusOf = (p, id) => task(p, ['status', id, '--json']);
const migratedOf = (p, id) => {
  const history = task(p, ['history', '--task', id, '--json']).history;
  return JSON.parse(fs.readFileSync(path.join(p, 'backlog', history.find((r) => r.type === 'migrated').receipt), 'utf8'));
};

test('a valid manifest keeps each task file, its legacy view and its derived stage', () => {
  const p = setup();
  const done = item('WP-0003');
  done.legacyStage = 'DONE';
  done.sections.acceptance[0].checked = true;
  done.sections.dod[0].checked = true;
  done.sections.summary = 'Legacy accepted summary';
  const ready = item('WP-0002', ['WP-0003']);
  ready.legacyStage = 'READY';
  const idea = item('WP-0001');
  const refining = item('WP-0004');
  refining.legacyStage = 'REFINING';
  migrate(p, [done, ready, idea, refining]);
  for (const supplied of [done, ready, idea, refining]) {
    const show = showOf(p, supplied.meta.id);
    assert.deepEqual(show.meta, { ...supplied.meta, status: supplied.legacyStage });
    for (const [key, value] of Object.entries(supplied.sections)) {
      const expected = key === 'summary' ? '' : ['acceptance', 'dod'].includes(key) ? value.map((x) => ({ ...x, checked: false })) : value;
      assert.deepEqual(show.sections[key], expected);
    }
    assert.equal(show.sections.summary, '');
    const migrated = migratedOf(p, supplied.meta.id);
    assert.equal(migrated.legacyStage, supplied.legacyStage);
    assert.equal(migrated.history, supplied.history);
    assert.equal(migrated.taskVersion, show.version);
    assert.deepEqual(migrated.legacyView, { acceptance: supplied.sections.acceptance, dod: supplied.sections.dod, summary: supplied.sections.summary ?? '' });
  }
  assert.equal(statusOf(p, 'WP-0003').stage, 'DONE');
  assert.equal(statusOf(p, 'WP-0002').stage, 'READY');
  assert.equal(statusOf(p, 'WP-0001').stage, 'IDEA');
  assert.equal(statusOf(p, 'WP-0004').stage, 'REFINING');
});

test('an imported claim and pause stay active, and release ends only the claim', () => {
  const p = setup();
  const t = item('WP-0001');
  t.legacyStage = 'IMPLEMENTING';
  t.meta.paths = ['src/worker.mjs', 'docs/design.md'];
  t.claim = { implementer: 'claude:worker', branch: 'hb/task/WP-0001', baseline: 'a'.repeat(40) };
  t.pausedReason = 'claim owner unknown';
  migrate(p, [t]);
  let status = statusOf(p, 'WP-0001');
  assert.equal(showOf(p, 'WP-0001').meta.status, 'IMPLEMENTING');
  assert.equal(status.stage, 'IMPLEMENTING');
  assert.equal(status.condition, 'PAUSED');
  assert.equal(status.claim.actor.id, 'claude:worker');
  assert.equal(status.claim.branch, 'hb/task/WP-0001');
  assert.equal(status.claim.baseline, 'a'.repeat(40));
  assert.deepEqual(status.claim.paths, t.meta.paths);
  assert.deepEqual(status.ignored, []);
  assert.match(task(p, ['claim', 'WP-0001'], { as: 'claude:other', fail: true }), /paus/i);
  task(p, ['release', 'WP-0001', '--reason', 'hand the task back'], { as: 'claude:coord' });
  status = statusOf(p, 'WP-0001');
  assert.equal(status.condition, 'PAUSED');
  assert.equal(status.claim, null);
  assert.deepEqual(status.ignored, []);
});

test('invalid manifests refuse the whole write', () => {
  const p = setup();
  const valid = item('WP-0001');
  const cases = [
    ['schema other than 1', { schema: 2, tasks: [valid] }],
    ['empty tasks', { schema: 1, tasks: [] }],
    ['duplicate ids', { schema: 1, tasks: [valid, item('WP-0001')] }],
    ['malformed id', { schema: 1, tasks: [{ ...valid, meta: { ...valid.meta, id: 'WP-1x' } }] }],
    ['malformed title', { schema: 1, tasks: [{ ...valid, meta: { ...valid.meta, title: 'bad\ntitle' } }] }],
    ['empty title', { schema: 1, tasks: [{ ...valid, meta: { ...valid.meta, title: '  ' } }] }],
    ['unsafe filename', { schema: 1, tasks: [{ ...valid, meta: { ...valid.meta, title: 'x'.repeat(250) } }] }],
    ['unknown metadata', { schema: 1, tasks: [{ ...valid, meta: { ...valid.meta, colour: 'red' } }] }],
    ['missing metadata', { schema: 1, tasks: [{ ...valid, meta: omit(valid.meta, 'po') }] }],
    ...['description', 'scope', 'excluded', 'plan', 'acceptance', 'dod'].map((key) => [`missing section ${key}`, { schema: 1, tasks: [{ ...valid, sections: omit(valid.sections, key) }] }]),
    ['unknown section', { schema: 1, tasks: [{ ...valid, sections: { ...valid.sections, outcome: 'x' } }] }],
    ['missing history', { schema: 1, tasks: [omit(valid, 'history')] }],
    ['reserved marker', { schema: 1, tasks: [{ ...valid, sections: { ...valid.sections, description: 'Outcome <!-- AC:BEGIN -->' } }] }],
    ['empty pausedReason', { schema: 1, tasks: [{ ...valid, pausedReason: '  ' }] }],
    ...['constructor', 'toString', '__proto__'].map((stage) => [`invalid legacy stage ${stage}`, { schema: 1, tasks: [{ ...valid, legacyStage: stage }] }]),
    ...['IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'].map((stage) => [`stage ${stage} without native evidence`, { schema: 1, tasks: [{ ...valid, legacyStage: stage }] }]),
    ['REVIEW with a claim', { schema: 1, tasks: [claimItem({ legacyStage: 'REVIEW' })] }],
    ['dangling dependency', { schema: 1, tasks: [item('WP-0001', ['WP-0002'])] }],
    ['cyclic dependency', { schema: 1, tasks: [item('WP-0001', ['WP-0002']), item('WP-0002', ['WP-0001'])] }],
    ['dangling parent', { schema: 1, tasks: [{ ...valid, meta: { ...valid.meta, parent_task_id: 'WP-0002' } }] }],
    ['cyclic parent', { schema: 1, tasks: [{ ...item('WP-0001'), meta: { ...item('WP-0001').meta, parent_task_id: 'WP-0002' } }, { ...item('WP-0002'), meta: { ...item('WP-0002').meta, parent_task_id: 'WP-0001' } }] }],
    ['claim with wrong keys', { schema: 1, tasks: [claimItem({ claim: { ...claimItem().claim, extra: 'x' } })] }],
    ['claim before IMPLEMENTING', { schema: 1, tasks: [claimItem({ legacyStage: 'READY' })] }],
    ['claim branch mismatch', { schema: 1, tasks: [claimItem({ claim: { ...claimItem().claim, branch: 'hb/task/WP-0002' } })] }],
    ...['foo..bar', '/foo', 'foo.lock', '@{x}', '-bad'].map((branch) => [`bad claim ref ${branch}`, { schema: 1, tasks: [claimItem({ claim: { ...claimItem().claim, branch } })] }]),
    ...['a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40)].map((baseline) => [`bad claim baseline ${baseline.length}`, { schema: 1, tasks: [claimItem({ claim: { ...claimItem().claim, baseline } })] }]),
  ];
  for (const [name, data] of cases) {
    const [ref, files] = [ledgerRef(p), taskFiles(p)];
    migrateData(p, data, { fail: true });
    assert.equal(ledgerRef(p), ref, name);
    assert.deepEqual(taskFiles(p), files, name);
  }
  assert.match(task(p, ['migrate', '--manifest', manifest({ schema: 1, tasks: [{ ...valid, legacyStage: 'REVIEW' }] })], { as: 'claude:coord', fail: true }), /cannot import WP-0001 as REVIEW: the ledger derives \w+/);
});

test('manifest dispatch, help, dry run and the one-time rule', () => {
  const p = setup();
  const file = manifest({ schema: 1, tasks: [item('WP-0001')] });
  const markdown = path.join(DIR, 'backlog.md');
  fs.writeFileSync(markdown, '## WP-0001: Work\n\n**Outcome:** done\n');
  const combination = /--manifest cannot be combined with a Markdown file, --stage or --claim/;
  assert.match(task(p, ['migrate', markdown, '--manifest', file], { as: 'claude:coord', fail: true }), combination);
  assert.match(task(p, ['migrate', '--manifest', file, '--stage', 'WP-0001=IDEA'], { as: 'claude:coord', fail: true }), combination);
  assert.match(task(p, ['migrate', '--manifest', file, '--claim', `WP-0001=claude:worker,hb/task/WP-0001,${'a'.repeat(40)}`], { as: 'claude:coord', fail: true }), combination);
  const help = run(p, ['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /migrate --manifest <file\.json>/);
  const [ref, files] = [ledgerRef(p), taskFiles(p)];
  const paused = item('WP-0002');
  paused.legacyStage = 'REFINING';
  paused.pausedReason = 'waiting on an owner';
  const dry = task(p, ['migrate', '--manifest', manifest({ schema: 1, tasks: [item('WP-0001'), paused] }), '--dry-run'], { as: 'claude:coord' });
  assert.match(dry, /add tasks\/wp-0001 - Work-WP-0001\.md/);
  assert.match(dry, /receipt migrated WP-0001 receipts\/WP-0001\//);
  assert.match(dry, /receipt checkpoint WP-0002 receipts\/WP-0002\//);
  assert.equal(ledgerRef(p), ref);
  assert.deepEqual(taskFiles(p), files);
  const parent = item('WP-0001'), child = item('WP-0002');
  parent.legacyStage = 'IMPLEMENTING';
  child.meta.parent_task_id = parent.meta.id;
  child.legacyStage = 'IMPLEMENTING';
  child.claim = { implementer: 'claude:worker', branch: 'hb/task/WP-0002', baseline: 'a'.repeat(40) };
  migrate(p, [parent, child]);
  assert.equal(showOf(p, 'WP-0001').meta.status, 'IMPLEMENTING');
  assert.equal(showOf(p, 'WP-0002').meta.parent_task_id, 'WP-0001');
  assert.equal(statusOf(p, 'WP-0002').claim.actor.id, 'claude:worker');
  assert.match(task(p, ['migrate', '--manifest', manifest({ schema: 1, tasks: [item('WP-0001')] })], { as: 'claude:coord', fail: true }), /migrate runs once/);
});

// DH-711: migrate takes no person's words, so an agent imports no agent as owner and passes over no owner default.
test('migrate: an agent imports no agent owner and passes over no owner default, in either form; a person may', () => {
  const agentOwned = item('WP-0001');
  agentOwned.meta.owner = 'claude:coord';
  agentOwned.legacyStage = 'READY';
  const p = setup();
  assert.match(migrate(p, [agentOwned], { fail: true }), /claude:coord may not make claude:coord the owner of WP-0001: the owner is a person/);
  task(p, ['migrate', '--manifest', manifest({ schema: 1, tasks: [agentOwned] })], { as: 'human:robert' });
  assert.equal(showOf(p, 'WP-0001').meta.owner, 'claude:coord');

  const q = setup();
  task(q, ['role-default', 'owner=human:ann'], { as: 'human:ann' });
  const markdown = path.join(DIR, 'legacy.md');
  fs.writeFileSync(markdown, '## WP-1: Old work\n\n**Outcome:** done\n');
  assert.match(task(q, ['migrate', markdown, '--stage', 'WP-1=IDEA', '--po', 'human:bob'], { as: 'claude:coord', fail: true }), /may not change the owner of <the imported tasks> \(human:ann\)/);
  assert.match(migrate(q, [item('WP-0001')], { fail: true }), /may not change the owner of WP-0001 \(human:ann\)/);
  // With no owner named, the default stands.
  task(q, ['migrate', markdown, '--stage', 'WP-1=IDEA'], { as: 'claude:coord' });
  assert.deepEqual([showOf(q, 'WP-1').meta.owner, showOf(q, 'WP-1').owner], ['', 'human:ann']);
});
