// DH-1829: a stale link answers 404 inside hb ui's frame, names what it cannot find in one sentence and links back to
// the list it belongs to. One page is started for the file and read over loopback, as test/ui-views.test.mjs does.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { writeFile } from '../src/util.mjs';
import { runObject } from './ui-workflow-helpers.mjs';

const shopFixture = () => snapshot('ui-not-found-shop', () => setup(1));

// Starts the page and returns a loopback reader; the page stops after the test.
async function start(t, more = [], extra = {}) {
  const out = output();
  const dir = install(shopFixture(), { name: 'shop' });
  // The run journal holds another run, so old-run is a run the journal does not list.
  writeFile(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: 'new-run', workflow: 'hornbook-task' })}\n`);
  startUi(t, [dir, ...more], optionsFor(boxFor('not-found'), out, { signals: new EventEmitter(), extra }));
  const url = await pageUrl(out);
  return async (address) => {
    const res = await fetch(new URL(address, url));
    return { status: res.status, body: await res.text() };
  };
}

// A back link is the main area's only link.
const backOf = (body) => /<main class="main">[\s\S]*?<a href="([^"]*)">Back to [^<]+<\/a>/.exec(body)?.[1];

const STALE = {
  '/nope': { what: 'this page', back: '/' },
  '/p/nope/overview': { what: 'project nope', back: '/' },
  '/p/shop/nope': { what: 'this page', back: '/p/shop/overview' },
  '/p/shop/task/DH-999999': { what: 'task DH-999999', back: '/p/shop/tasks' },
  '/p/shop/decision/nope': { what: 'decision nope', back: '/p/shop/decisions' },
  '/p/shop/workflows/def/nope': { what: 'workflow nope', back: '/p/shop/workflows' },
  '/p/shop/workflows/run/not-a-run-id': { what: 'run not-a-run-id', back: '/p/shop/workflows' },
  '/p/shop/workflows/landing/no-lane': { what: 'landing no-lane', back: '/p/shop/workflows' },
  '/p/shop/open/nope': { what: 'this page', back: '/p/shop/overview' },
  '/p/shop/improvements/run/old-run': { what: 'run old-run', back: '/p/shop/improvements' },
};

test('a stale link answers 404 inside the frame, says what is missing in one wording and leads back', async (t) => {
  const get = await start(t);
  for (const [address, { what, back }] of Object.entries(STALE)) {
    const { status, body } = await get(address);
    assert.equal(status, 404, `${address} still answers not found`);
    assert.match(body, /<nav class="sections" aria-label="Views">/, `${address} sits in the frame with its Views nav`);
    assert.match(body, /<div class="theme-switch" role="group" aria-label="Theme">/, `${address} keeps the theme switch`);
    assert.ok(body.includes(`<h1>Not found</h1><p>hb ui cannot find ${what}.</p>`), `${address} names ${what}`);
    assert.equal(backOf(body), back, `${address} leads back to ${back}`);
    // DH-2877: the tab says so too, and only an address inside a project chooses one.
    const inside = address.startsWith('/p/shop/');
    assert.equal(/<title>(.*?)<\/title>/.exec(body)?.[1], `Not found · ${inside ? 'shop' : 'All projects'} — Hornbook`, `${address} names itself in the tab`);
    assert.equal(/<option value="[^"]*" selected>([^<]*)</.exec(body)?.[1], inside ? 'shop' : 'All projects', `${address}: the project list`);
    for (const internal of ['task: no task', 'No such run.', 'No such workflow.', '<p>Not found.</p>', 'No such project.']) {
      assert.ok(!body.includes(internal), `${address} shows no internal message ${internal}`);
    }
  }
  const escaped = await get('/p/%3Cb%3Ex/overview');
  assert.equal(escaped.status, 404);
  assert.ok(escaped.body.includes('hb ui cannot find project &lt;b&gt;x.'), 'a name from the address is escaped');
  assert.ok(!escaped.body.includes('<b>x'), 'the raw name never reaches the page');
});

test('an address outside every project counts the runs of all projects and links them', async (t) => {
  const lab = install(shopFixture(), { name: 'lab' });
  const get = await start(t, [lab], { runList: async (dir) => ({ runs: [runObject({ id: '00000001-0000-4000-8000-000000000001', status: 'running', origin: dir, codebase: { id: 'cb1' }, startedAt: 0 })] }) });
  const counter = (body) => /<div class="counters" title="([^"]*)"><a class="counter-link" href="([^"]*)">(.*?)<\/a>/.exec(body)?.slice(1).map((s) => s.replace(/<[^>]*>/g, ''));
  for (const address of ['/nope', '/p/nope/overview']) assert.deepEqual(counter((await get(address)).body), ['across all projects', '/overview#running-now', '2 runs'], address);
  assert.deepEqual(counter((await get('/p/lab/nope')).body), ['in lab', '/p/lab/overview#running-now', '1 run'], 'a wrong address in a project keeps that project');
});
