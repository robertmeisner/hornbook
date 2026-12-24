import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { savePreview } from '../src/clean-preview.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hb, outcomeFixture } from './clean-fixture.mjs';
import { noMetrics, noRuns } from './ui-page-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { sizeText } from '../src/run-records.mjs';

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
  const { successful, failed } = data.estimates;
  const held = ({ count, bytes }) => (count ? `${count} ${count === 1 ? 'worktree' : 'worktrees'}, ${sizeText(bytes)}` : 'none');
  assert.ok(html.replace(/<\/?time[^>]*>/g, '').includes(`<p>Successful runs keep ${held(successful)}; failed runs keep ${held(failed)}. Estimated 2 min ago.</p>`), html.match(/<section class="panel ov-clean">.*/)?.[0]);
  assert.doesNotMatch(html, /\d bytes/, 'no number a person has to divide');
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

test('saving through a linked parent cannot replace another project’s preview', () => {
  const owner = fs.mkdtempSync(path.join(TEST_TMP, 'owner-'));
  const estimates = { successful: { count: 1, bytes: 42 }, failed: { count: 0, bytes: 0 } };
  savePreview(owner, estimates);
  const target = statePath(owner, 'retrospective/clean-preview.json');
  const original = fs.readFileSync(target, 'utf8');
  for (const parent of ['retrospective', '']) {
    const other = fs.mkdtempSync(path.join(TEST_TMP, 'other-'));
    const link = statePath(other, parent);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(statePath(owner, parent), link, 'junction');
    assert.throws(() => savePreview(other, estimates), /linked directory/);
    assert.equal(fs.readFileSync(target, 'utf8'), original);
  }
});
