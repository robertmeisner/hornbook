import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hb, outcomeFixture } from './clean-fixture.mjs';
import { noMetrics, noRuns } from './ui-page-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';

test('project Overview refresh reads only a valid local saved estimate', async t => {
  const f = outcomeFixture();
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: f.project };
  const ctx = { now: 0, ownRuns: noRuns };
  const render = () => OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx, projects: [project], read: async () => ({ tasks: [] }), metrics: noMetrics });
  assert.match(await render(), /estimate unavailable/i);
  const r = hb(f, ['--completed-worktrees-only', '--save-preview', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const file = path.join(f.project, '.harness/retrospective/clean-preview.json');
  const raw = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(raw);
  assert.deepEqual(data.estimates, r.out.estimates);
  assert.equal(hb(f, ['--json']).status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
  ctx.now = data.capturedAt + 120000;
  const open = t.mock.method(fs.promises, 'open');
  const write = t.mock.method(fs.promises, 'writeFile');
  const scan = t.mock.method(fs.promises, 'readdir');
  const html = await render();
  assert.match(html, /2 min ago/);
  assert.match(html, /hb clean --completed-worktrees-only --save-preview/);
  for (const [name, group] of Object.entries(data.estimates)) assert.ok(html.includes(name + ': ' + group.count + ' worktrees (' + group.bytes + ' bytes)'));
  for (const bad of ['{', 'x'.repeat(5000), JSON.stringify({ ...data, project: 'foreign' }), raw.replace('"count": 1', '"count": "<script>unsafe"')]) {
    fs.writeFileSync(file, bad);
    const page = await render();
    assert.match(page, /estimate unavailable/i);
    assert.doesNotMatch(page, /<script>unsafe/);
  }
  assert.ok(open.mock.callCount() > 0);
  for (const { arguments: [target, flags] } of open.mock.calls) {
    assert.equal(target, file);
    assert.equal(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC), 0);
  }
  assert.equal(write.mock.callCount(), 0);
  assert.equal(scan.mock.callCount(), 0);
});
