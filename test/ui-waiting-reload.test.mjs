// DH-2783: a waiting page of the dashboard, one whose content holds a refresh tag, loads again by itself also at an
// address with a `#`, which Chrome's refresh takes as a jump within the page. The pages are made by shell() with a
// one-second tag and served on 127.0.0.1. Without a browser the drawn cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before, describe } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withPage } from '../src/ui-inspect.mjs';
import { shell } from '../src/ui-shell.mjs';
import { PANE_SCRIPT } from '../src/ui-tasks.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { closeServer } from './ui-server-cleanup.mjs';

const project = { key: 'shop', name: 'Shop' };
const page = (content) => shell([project], project, 'setup', content, { views: [], pagePort: 4000, running: 0 });
const TAG = '<meta http-equiv="refresh" content="1">';
const WAITING = page(`${TAG}<p class="state" id="release">being computed</p>`);
const DONE = page('<p class="state" id="release">done</p>');
// The page clicks its link itself, on its first load only: a click sent from the test could come after the reload.
const CHOOSING = page(`${TAG}<p class="state">being computed</p><a id="next" href="/late">Next</a>
<script>addEventListener('load', () => { if (!sessionStorage.clicked) { sessionStorage.clicked = 1; document.getElementById('next').click(); } })</script>`);
// DH-2898: the board while its first report is made. Its card is clicked on the first load only, and the page notes the
// loading line once the reload would have been due.
const board = (state, pane = '', tag = '') => page(`${tag}${pane && `<div class="tasks-view on-board"><div class="board-col">`}<div class="tasks-bar"></div><div class="stage-scroll"><div class="stage-board"><div class="stage-card"><a class="task-link" href="/task?task=T-1">T-1</a></div></div></div>${pane && `</div>${pane}</div>`}<p class="state">${state}</p>`);
const OPENING = board('being computed', '', TAG).replace('</body>', `<script id="tasks-pane">${PANE_SCRIPT}</script>
<script>addEventListener('load', () => {
  if (sessionStorage.opened) return;
  sessionStorage.opened = 1;
  document.querySelector('.task-link').click();
  setTimeout(() => { sessionStorage.line = document.getElementById('page-loading').hidden ? 'hidden' : 'shown'; }, 1500);
})</script></body>`);
const OPENED = board('done', '<article class="task-pane"><header class="pane-head"><h2 class="pane-title">T-1</h2></header></article>');

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;

test('a waiting page keeps its reload tag for browsers without scripts, and a finished page has neither', () => {
  const reloads = (html) => html.match(/(<noscript>)?<meta http-equiv="refresh"[^>]*>(<\/noscript>)?|<script id="waiting-reload">/g);
  assert.deepEqual(reloads(page(`${TAG}<p>one</p><section>${TAG}</section>`)), [`<noscript>${TAG}</noscript>`, `<noscript>${TAG}</noscript>`, '<script id="waiting-reload">']);
  assert.equal(reloads(DONE), null);
});

describe('drawn', { skip }, () => {
  let server, base, browser;
  let asked = 0, boards = 0, tasks = 0;
  before(async () => {
    if (lookup.error) throw lookup.error;
    server = http.createServer(async (req, res) => {
      // The late page answers well after the reload of the page that links to it was due.
      if (req.url === '/late') await delay(5000);
      if (req.url === '/task?task=T-1' && (tasks += 1) === 1) await delay(2500);
      const body = { '/setup': () => ((asked += 1) === 1 ? WAITING : DONE), '/choosing': () => CHOOSING, '/late': () => DONE,
        '/board': () => ((boards += 1) === 1 ? OPENING : DONE), '/task?task=T-1': () => OPENED }[req.url]?.();
      res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body ?? 'not found');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await openBrowser(lookup.binary);
  });
  after(async () => {
    try { await browser?.close(); } finally { if (server) await closeServer(server); }
  });

  // Opens the address and returns { state, address } once the page says done, or as it stands after 30 seconds. The tab
  // opens blank, because withPage waits for its page's fonts and frames, which a reload would cut off.
  let loading;
  const finished = (address) => withPage(browser, 'about:blank', { width: 1440 }, async ({ sessionId, evaluate }) => {
    await browser.send('Page.navigate', { url: `${base}${address}` }, sessionId);
    const until = performance.now() + 30000;
    let now;
    do {
      // A page that is just being replaced gives no answer; the next look reads the new one.
      now = await evaluate("({ state: document.querySelector('.state')?.textContent, address: location.pathname + location.hash })").catch(() => now);
      if (now?.state === 'done') break;
      await delay(100);
    } while (performance.now() < until);
    loading = await evaluate("sessionStorage.line ?? null");
    return now;
  });

  test('opened with a # it shows its content by itself and keeps the address', async () => {
    assert.deepEqual(await finished('/setup#release'), { state: 'done', address: '/setup#release' });
  });

  test('a link chosen while the page waits is followed, also when its page answers late', async () => {
    assert.deepEqual(await finished('/choosing'), { state: 'done', address: '/late' });
  });

  test('DH-2898: a task opened while the page waits for its first report is not lost to the reload, and a line shows it is coming', async () => {
    // Its answer comes after the reload was due; the board then waits on, at the address of the task.
    assert.deepEqual(await finished('/board'), { state: 'done', address: '/task' });
    assert.equal(loading, 'shown');
  });
});
