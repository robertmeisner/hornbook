import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { runningCount } from '../src/ui-own-runs.mjs';
import { shell } from '../src/ui-shell.mjs';
import { writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-counter-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const projects = ['shop', 'lab'].map(key => ({ key, name: key, dir: path.join(root, key) }));
  const bar = async (shop, lab) => {
    const all = Boolean(lab);
    const running = await runningCount(all ? projects : [projects[0]], p => p === projects[0] ? shop : lab);
    const html = shell(projects, projects[0], 'overview', '', { views: [], pagePort: 1, all, running });
    const bar = /<header class="topbar">(.*?)<\/header>/s.exec(html)[1];
    assert.ok(bar.includes(`href="${all ? '' : '/p/shop'}/overview#running-now"`));
    assert.ok(!bar.includes(root));
    return bar.replace(/<[^>]+>/g, '');
  };
  return { bar, dir: projects[0].dir };
}

const idle = { runs: [] };
const missing = { error: 'unavailable' };

test('partial and stale totals keep known runs and distinguish zero from idle', async t => {
  const { bar } = fixture(t);
  assert.match(await bar(idle, missing), /0 runs partial/);
  assert.match(await bar({ ...idle, ageMs: 0 }), /0 runs stale/);
  const cached = { ageMs: 90000, runs: [{ status: 'running' }, { status: 'paused' }] };
  assert.match(await bar(cached, missing), /1 run partial stale.*1 paused/);
});

test('only a live local upgrade appears in the project and combined headers', async t => {
  const { bar, dir } = fixture(t);
  const check = async expected => {
    for (const html of [await bar(idle), await bar(idle, idle)]) {
      assert.match(html, /0 runs/);
      assert.equal(html.includes('Upgrading'), expected);
      assert.doesNotMatch(html.replace("0 runs", "").replace("0 need you", ""), /\d/);
    }
  };
  await check(false);
  const marker = statePath(dir, 'upgrade-building.json');
  writeJson(marker, { pid: process.pid });
  await check(true);
  writeJson(marker, { pid: 2147483647 });
  await check(false);
});
