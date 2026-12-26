import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { ownRunsReader, runningCount } from '../src/ui-own-runs.mjs';
import { shell } from '../src/ui-shell.mjs';
import { writeJson } from '../src/util.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { T0, runObject } from './ui-workflow-helpers.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-counter-'));
  t.after(() => removeFolder(root));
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

test('partial and earlier totals keep known runs and distinguish zero from idle', async t => {
  const { bar } = fixture(t);
  assert.match(await bar(idle, missing), /0 runs partial/);
  assert.match(await bar({ ...idle, ageMs: 0 }), /0 runs(?! stale)/);
  const cached = { ageMs: 90000, runs: [{ status: 'running' }, { status: 'paused' }] };
  assert.match(await bar(cached, missing), /1 run partial1 paused/, 'a list of 90 s shows its counts alone');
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

// DH-2877: the word "stale" beside working runs read as a state of the runs. A list of two minutes or less now shows its
// count alone; an older one its last known count and its age, and nothing else on the page is taken from it.
test('a list of 20 seconds shows only its count, one of 5 minutes its last known count and its age', async t => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-counter-age-'));
  t.after(() => removeFolder(dir));
  const shop = { key: 'shop', name: 'shop', dir }, lab = { key: 'lab', name: 'lab', dir: path.join(dir, 'lab') };
  const run = (n, status) => runObject({ id: `0000000${n}-0000-4000-8000-000000000001`, status, origin: dir, codebase: { id: 'cb1' }, startedAt: 0 });
  let clock = T0, broken = false;
  const read = ownRunsReader({ now: () => clock, list: () => { if (broken) throw new Error('archon exited 1'); return { runs: [run(1, 'running'), run(2, 'running'), run(3, 'paused')] }; } });
  const page = async () => {
    await read(shop);
    await new Promise(setImmediate);
    const html = shell([shop], shop, 'overview', '', { views: REGISTERED, pagePort: 1, running: await runningCount([shop], read) });
    return { bar: /<div class="counters"[^>]*>(.*?)<\/div>/s.exec(html)[1], cue: /<a class="section-link" href="\/p\/shop\/workflows">.*?<\/a>/s.exec(html)[0] };
  };
  const words = (html) => html.replace(/<[^>]+>/g, '');
  await page();
  broken = true;
  clock = T0 + 20000;
  const fresh = await page();
  assert.equal(words(fresh.bar), '2 runs1 paused0 need you');
  assert.match(fresh.bar, /live-dot/);
  assert.match(fresh.cue, /nav-cue/);
  clock = T0 + 300000;
  const old = await page();
  assert.equal(words(old.bar), '2 runs, list 5 min old0 need you', 'the last known count and its age, and no paused counter');
  assert.match(old.bar, /title="[^"]*archon exited 1[^"]*"/, 'its hover says why no newer list came');
  assert.doesNotMatch(old.bar, /live-dot|stale/, 'nothing pulses beside an old list');
  assert.doesNotMatch(old.cue, /nav-cue/, 'the menu shows no cue from an old list');
  // Under All projects the oldest list gives the age, and the projects that answered still count.
  const both = await runningCount([shop, lab], async (p) => (p === shop ? read(shop) : { runs: [run(4, 'running'), run(5, 'paused')] }));
  const all = shell([shop, lab], shop, 'overview', '', { views: REGISTERED, pagePort: 1, all: true, running: both });
  assert.equal(words(/<div class="counters"[^>]*>(.*?)<\/div>/s.exec(all)[1]), '3 runs, list 5 min old1 paused0 need you');
  assert.doesNotMatch(all, /<span class="counter running[^>]*><span class="live-dot"/);
});
