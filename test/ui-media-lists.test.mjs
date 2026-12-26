import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { projectFacts } from '../src/ui-fun-projects.mjs';
import { tasksBoard, tasksView } from '../src/ui-tasks.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { ID } from './ui-run-detail-helpers.mjs';
import { kept, png } from './ui-media-helpers.mjs';
import { box, writeJournal } from './ui-workflow-helpers.mjs';

test('lists share bounded reads with the pane and reveal only kinds for private media', async t => {
  const { root: dir } = box('media-list');
  const project = { dir, key: 'shop', name: 'Shop' };
  const now = Date.parse('2026-12-10T12:00Z');
  const ids = [1, 1, ...Array.from({ length: 14 }, (_, i) => i + 2), 16, 17, ...Array(81).fill(15), 18, 19];
  writeJournal(dir, { root: dir }, ids.map((n, i) => ({
    attempt: i + 1, run: ID(n), task: n >= 18 ? 'DH-2' : 'DH-1', verdict: 'passed', at: new Date(now - i * 1000).toISOString(), record: false,
  })));
  for (let n = 1; n <= 17; n++) {
    const m = kept(project, n, { [n === 1 ? 'selected.png' : n === 16 ? 'private.mp4' : 'private.wav']: png });
    if (n !== 1) { m.items[0].preview = false; m.save(); }
  }
  // The finished task has its first two runs at positions 100 and 101.
  for (const n of [18, 19]) {
    const run = ID(n), task = 'DH-2', base = 'hb-deliverables/' + task + '/' + run;
    const name = n === 18 ? 'private.wav' : 'private.mp4';
    fs.mkdirSync(path.join(dir, base), { recursive: true });
    fs.writeFileSync(path.join(dir, base, 'manifest.json'), JSON.stringify({ task, run, items: [
      { path: name, location: base + '/files/' + name, source: 'artifact', status: 'preserved', sha256: 'a'.repeat(64) },
    ] }));
  }
  const answers = { list: { tasks: [{ id: 'DH-1', stage: 'READY', title: 'Mixed', dependencies: ['DH-2'] }, { id: 'DH-2', stage: 'DONE', title: 'Finished' }] },
    show: { id: 'DH-1', meta: {}, sections: {} }, findings: { advice: [] }, history: { history: [] } };
  const options = { read: ([cmd]) => answers[cmd], selected: 'DH-1', dates: () => new Map(), ctx: { now } };
  const open = t.mock.method(fs, 'openSync');
  function check(html, count, extra = []) {
    const files = open.mock.calls.map(c => String(c.arguments[0])).filter(p => p.includes('hb-deliverables'));
    open.mock.resetCalls();
    assert.deepEqual(files.map(p => path.basename(path.dirname(p))), Array.from({ length: count }, (_, i) => ID(i + 1)).concat(extra));
    assert.doesNotMatch(html, /private\.(wav|mp4)/);
  }
  for (const runs of [undefined, null, { states: new Map(), unavailable: [] }]) {
    const html = runs === undefined ? tasksView(project, options) : tasksBoard(project, { ...options, runs });
    check(html, 16, [ID(18)]);
    if (runs) {
      const ended = html.match(/<a class="node ended"[^>]*data-id="DH-2".*?<\/a>/)?.[0];
      assert.match(ended, /aria-label="DH-2, Done: Finished, Recorded audio"/);
      assert.doesNotMatch(ended, /Recorded video/);
    }
    assert.match(html, /id="featured-results"/);
    for (const kind of ['image', 'audio', 'video']) assert.ok(html.includes('aria-label="Recorded ' + kind + '"'));
  }
  const html = await WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows'], query: new URLSearchParams(),
    ctx: { now, ownRuns: async () => ({ runs: [] }) } });
  check(html, 7);
  assert.match(html, /aria-label="Recorded audio"/);
  assert.match(html, /title="Preview selected results" aria-label="Results preview for run /);
  assert.doesNotMatch(html, /Recorded video|\/media\//);
  assert.deepEqual([...html.matchAll(/href="([^"]+#featured-results)"/g)].map(m => m[1]),
    Array(2).fill('/p/shop/workflows/run/' + ID(1) + '#featured-results'));
});

test('Live tells the kinds of results of the newest sixteen runs of a task, of its own project, and opens no list twice', t => {
  const lab = (key, count) => {
    const { root: dir } = box('media-live');
    writeJournal(dir, { root: dir }, Array.from({ length: count }, (_, i) => ({ run: ID(i + 1), task: 'DH-1', verdict: 'failed', at: new Date(Date.UTC(2026, 11, 10) - i * 1000).toISOString(), record: false })));
    const p = { dir, key, name: key };
    return { p, facts: projectFacts({ limits: {} }, p, () => Date.UTC(2026, 11, 10)) };
  };
  const a = lab('a', 17), b = lab('b', 1);
  const m = kept(a.p, 2, { 'private.wav': png, 'references/a.mp4': png, 'missing.mp4': png, 'bad.mp4': png });
  m.items[0].preview = false;
  m.items[2].status = 'missing';
  m.items[3].source = 'project';
  m.save();
  kept(a.p, 16, { 'one.png': png });
  kept(a.p, 17, { 'late.mp4': png });
  kept(b.p, 1, { 'b.mp4': png });
  assert.deepEqual(a.facts.media('DH-1').sort(), ['audio', 'image'], 'a missing file, one of the project and the seventeenth run are not told');
  assert.deepEqual(b.facts.media('DH-1'), ['video'], 'the same task and run ids of another project are its own');
  assert.deepEqual(a.facts.media('DH-2'), []);
  const open = t.mock.method(fs, 'openSync');
  assert.deepEqual(a.facts.media('DH-1').sort(), ['audio', 'image']);
  assert.deepEqual(open.mock.calls.filter(c => String(c.arguments[0]).includes('hb-deliverables')), []);
});
