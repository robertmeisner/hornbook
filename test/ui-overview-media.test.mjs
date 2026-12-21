import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { normPath } from '../src/report.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { kept, png } from './ui-media-helpers.mjs';
import { ID } from './ui-run-detail-helpers.mjs';
import { box, iso, runObject, T0, writeJournal } from './ui-workflow-helpers.mjs';

const decision = { id: 'DH-1', outcome: 'Acceptance' };
function fixture(key, count = 1) {
  const { root: dir } = box('overview-media');
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  const runs = ids.map(n => runObject({ id: ID(n + 10), status: 'running', startedAt: -n, codebase: { id: key } }));
  writeJournal(dir, { root: dir }, [
    ...ids.map(n => ({ run: ID(n), task: 'DH-1', verdict: 'failed', at: iso(-100 - n), record: false })),
    ...runs.map(({ id }) => ({ run: id, task: 'DH-1' })),
  ]);
  return { dir, key, name: key, runs };
}

async function render(projects, all) {
  const project = projects[0];
  const html = await OVERVIEW_VIEW.route({ projects, project, parts: all ? ['overview'] : ['p', project.key, 'overview'],
    ctx: { now: T0, ownRuns: p => ({ runs: p.runs }) },
    read: ([cmd]) => cmd === 'list' ? { tasks: [{ id: 'DH-1', title: 'Mixed', stage: 'ACCEPTANCE' }] } : { history: [] } });
  assert.doesNotMatch(html, /private\.|\/media\//);
  return html;
}

function check(html, key, ...expected) {
  const row = html.split('data-key="' + key + '"')[1]?.split(/<\/(?:tr|li)>/)[0];
  assert.ok(row, key);
  assert.deepEqual([...row.matchAll(/aria-label="Recorded (\w+)"/g)].map(m => m[1]).sort(), expected, key);
  return row;
}

for (const all of [false, true]) {
  const route = all ? 'All projects' : 'project';
  test(route + ' task kinds across builds and unselected results', async () => {
    const p = fixture('shop', 2);
    kept(p, 1, { 'one.png': png, 'two.jpg': png });
    const m = kept(p, 2, { 'private.wav': png, 'references/a.mp4': png, 'missing.mp4': png, 'bad.mp4': png });
    m.items[0].preview = false;
    m.items[2].status = 'missing';
    m.items[3].source = 'project';
    m.save();
    check(await render([{ ...p, needsYou: [decision] }], all), 'need:shop:DH-1:Acceptance', 'audio', 'image');
    const done = check(await render([{ ...p, done: [{ id: 'DH-1', at: iso(0) }] }], all), 'done:shop:DH-1', 'audio', 'image');
    assert.ok(done.includes('/workflows/run/' + ID(1)));
  });

  test(route + ' exact run including settled failure and empty retry', async () => {
    const p = fixture('shop', 2);
    kept(p, 1, { 'private.mp4': png });
    kept(p, 12, { 'private.jpg': png });
    const html = await render([p], all);
    assert.match(check(html, 'failed:shop:' + ID(1), 'video'), /Running now/);
    check(html, 'run:shop:' + ID(11));
    check(html, 'run:shop:' + ID(12), 'image');
  });
}

test('project identity separates identical task and run ids', async () => {
  const projects = ['a', 'b'].map(key => ({ ...fixture(key), needsYou: [decision] }));
  kept(projects[0], 1, { 'private.wav': png });
  kept(projects[1], 1, { 'private.jpg': png });
  const html = await render(projects, true);
  for (const [key, kind] of [['a', 'audio'], ['b', 'image']]) {
    check(html, 'need:' + key + ':DH-1:Acceptance', kind);
    check(html, 'failed:' + key + ':' + ID(1), kind);
  }
});

test('manifest reads once per launch within each project and list budget', async t => {
  const projects = ['a', 'b'].map(key => ({ ...fixture(key, 9), backlog: 'shared', needsYou: [decision] }));
  const expected = [];
  for (const p of projects) {
    for (let n = 1; n <= 19; n++) {
      if (n === 10) continue;
      const m = kept(p, n, { 'private.png': png });
      if (n !== 19 && (n !== 9 || p.key === 'a')) expected.push(m.manifest);
    }
  }
  const open = t.mock.method(fs, 'openSync');
  for (let pass = 0; pass < 2; pass++) {
    const html = await render(projects, true);
    const files = open.mock.calls.map(c => String(c.arguments[0])).filter(f => f.endsWith('manifest.json'));
    const paths = list => (process.platform === 'win32' ? list.map(normPath) : list).sort();
    assert.deepEqual(paths(files), paths(expected));
    open.mock.resetCalls();
    assert.doesNotMatch(html, /data-key="need:b:/);
    for (const { key } of projects) {
      for (const [type, offset] of [['run', 10], ['failed', 0]]) {
        check(html, type + ':' + key + ':' + ID(offset + 8), 'image');
        check(html, type + ':' + key + ':' + ID(offset + 9));
      }
    }
  }
});
