// When hb ui reads a project opened by its address again (DH-3071), and what a page says of a reading that failed or does
// not come. The clock, the page's own minute and the time a fetch takes are given by the test; the store is real.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clone, git, task } from './backlog-helpers.mjs';
import { said } from './ui-fun-fixture.mjs';
import { install, until } from './ui-page-helpers.mjs';
import { addressOf, onMain, openPages, shared } from './ui-remote-fixture.mjs';
import { fetchAside } from '../src/ui-project.mjs';
import { fetchBacklog, fetchBeside, storeOf } from '../src/ui-remote-git.mjs';

const fetches = (project, beside, signal) => (!project.remote ? fetchAside(project, { signal }) : beside ? fetchBeside(project, beside.code) : fetchBacklog(project));
// The page's fetch, counted: `held(project)` says which project's fetches wait until `release()` or the page's stop.
function counted(held = () => false) {
  const asked = [], waiting = [];
  const fetchNewest = async (project, { signal, beside }) => {
    asked.push(`${project.key} ${beside ? 'beside' : 'backlog'}`);
    if (held(project)) await new Promise((resolve, reject) => { waiting.push(resolve); signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }); });
    return fetches(project, beside, signal);
  };
  return { fetchNewest, asked, of: (key) => asked.filter((a) => a === `${key} backlog`).length, release: () => waiting.splice(0).forEach((go) => go()) };
}

test('new work and a new commit on main show without a restart, and a reading that failed is named while the last state stays', async (t) => {
  const { remote, project } = shared(), page = await openPages(t, { remotes: [addressOf(remote)] }), [key] = page.keys;
  await page.started();
  const list = `/p/${key}/tasks?layout=list`, docs = `/p/${key}/docs`;
  assert.doesNotMatch(await page.body(list), /Gift cards/);
  task(project, ['new', 'Gift cards'], { as: 'claude:coord' });
  onMain(project, { 'docs/returns.md': '# Returns\n\nWithin a month.\n' });
  page.forward(61);
  page.tick();
  await page.sees(docs, (html) => html.includes('Returns'), 'the new document');
  assert.match(await page.body(list), /DH-4 Gift cards/);

  fs.renameSync(remote, `${remote}.away`);
  page.forward(61);
  page.tick();
  const words = /The last reading failed: Git could not fetch the backlog\./;
  const seen = await page.sees(`/p/${key}/workflows`, (html) => words.test(said(html)), 'the failed reading');
  assert.match(await page.body(list), /DH-4 Gift cards/);
  assert.match(await page.body(docs), /Returns/);
  for (const at of ['live', 'metrics', 'tasks?layout=board']) assert.match(await page.body(`/p/${key}/${at}`), words, at);
  assert.ok(!seen.includes('remote.git'));

  fs.renameSync(`${remote}.away`, remote);
  await page.sees(`/p/${key}/workflows`, (html) => { page.tick(); return !words.test(said(html)); }, 'the next good reading');
});

test('a store that an earlier start left without a work tree is read again', async (t) => {
  const { root, remote } = shared(), address = addressOf(remote), dir = storeOf(address);
  await fetchBacklog({ dir, address });
  git(dir, 'config', 'core.bare', 'true'); // as Git for Windows made it from a folder written with backslashes
  const page = await openPages(t, { remotes: [address, addressOf(path.join(root, 'gone.git'))] }), [key] = page.keys;
  assert.match(await page.body(`/p/${key}/tasks?layout=list`), /DH-3 Order form/);
});

test('a start that finds an earlier backlog but no remote says that the runs could not be read, not that they are being read', async (t) => {
  const { remote } = shared(), address = addressOf(remote);
  await fetchBacklog({ dir: storeOf(address), address }); // and hb ui ended before it read the runs and the documents
  fs.renameSync(remote, `${remote}.away`);
  const page = await openPages(t, { remotes: [address] }), [key] = page.keys;
  await page.started();
  await page.sees(`/p/${key}/workflows`, (html) => /The last reading failed/.test(said(html)), 'the failed reading');
  for (const at of ['workflows', 'metrics', 'task/DH-1']) {
    const text = await page.body(`/p/${key}/${at}`);
    assert.match(text, /The recorded runs could not be read\./, at);
    assert.doesNotMatch(text, /still being read/, at);
  }
  const docs = await page.body(`/p/${key}/docs`);
  assert.match(docs, /Git could not fetch the documents of the default branch\./);
  assert.doesNotMatch(docs, /still being read/);
});

test('readings go on for five minutes after the last look, rest then, and a new look asks again at once', async (t) => {
  const { root, remote } = shared(), other = path.join(root, 'other.git'), { fetchNewest, asked, of } = counted();
  fs.cpSync(remote, other, { recursive: true });
  const page = await openPages(t, { remotes: [addressOf(remote), addressOf(other)], fetchNewest }), [key, watched] = page.keys;
  await page.started();
  assert.deepEqual(asked.filter((a) => a.startsWith(key)), [`${key} backlog`, `${key} backlog`, `${key} beside`]);
  await page.main(`/p/${key}/tasks`);
  // Somebody looks at the other project all the time, so its readings show that the minute has done its work.
  for (let minute = 1; minute <= 7; minute += 1) {
    page.forward(60);
    await page.main(`/p/${watched}/tasks`);
    const due = 2 + Math.min(minute, 5);
    await until(() => { if (of(watched) < 2 + minute || of(key) < due) page.tick(); return of(watched) === 2 + minute && of(key) >= due; }, `minute ${minute}`);
    assert.equal(of(key), due, `minute ${minute}`);
  }
  await page.main(`/p/${key}/tasks`);
  await until(() => of(key) === 8, 'the reading of the new look');
});

// DH-3081: what another computer did to a folder's backlog arrives by itself, while somebody looks.
test('a folder is fetched each minute somebody looks, keeps the last state with its age when a fetch fails, and asks no remote again that wants a sign-in', async (t) => {
  const { root, remote, project } = shared(), other = path.join(root, 'other.git'), { fetchNewest, of } = counted();
  fs.cpSync(remote, other, { recursive: true });
  let signIn = false;
  const page = await openPages(t, { projects: [install(clone(root, remote, 'local'))], remotes: [addressOf(other)], fetchNewest: (p, more) => { const wanted = signIn && !p.remote; return fetchNewest(p, more).catch((e) => { if (wanted) return { signIn: true }; throw e; }); } }), [watched] = page.keys;
  const list = '/p/shop/tasks?layout=list', bar = (html) => said(/<header[\s\S]*?<\/header>/.exec(html)[0]), lines = (words) => [...page.out.said, ...page.out.noted].filter((l) => words.test(l)).length;
  await page.started();
  await page.main(list);
  // A minute that brings no fetch has done its work once the other project, looked at all the time, was read again.
  const minute = async (due, what) => {
    const seen = of(watched), none = of('shop') === due;
    page.forward(60);
    await page.main(`/p/${watched}/tasks`);
    const over = () => (none ? of(watched) > seen : of('shop') >= due);
    await until(() => { if (!over()) page.tick(); return over(); }, what);
    assert.equal(of('shop'), due, what);
  };
  const start = of('shop');
  for (let m = 1; m <= 7; m += 1) await minute(start + Math.min(m, 5), `minute ${m} of a look brings another fetch for five minutes`);
  task(project, ['new', 'Gift cards'], { as: 'claude:coord' });
  await page.main(list);
  await page.sees(list, (html) => html.includes('Gift cards'), 'the new task after a rest');
  assert.equal(of('shop'), start + 6);

  fs.renameSync(remote, `${remote}.away`);
  for (let m = 1; m <= 3; m += 1) { await page.main(list); await minute(start + 6 + m, `minute ${m} without the remote`); }
  const old = await page.sees(list, (html) => /Backlog \d+ min old/.test(bar(html)), 'the age of the last state');
  assert.match(old, /Gift cards/, 'the last state stays');
  await until(() => lines(/asks again by itself/) > 0, 'the line in the terminal');
  assert.equal(lines(/asks again by itself/), 1, 'the terminal names it once');

  signIn = true;
  await minute(start + 10, 'a remote that wants a sign-in');
  await until(() => lines(/asks for a sign-in/) > 0, 'the line about the sign-in');
  for (let m = 1; m <= 3; m += 1) { await page.main(list); await minute(start + 10, 'the remote is not asked again'); }
  assert.match(bar((await page.get(list)).html), /Backlog \d+ min old/);
  assert.equal(lines(/asks for a sign-in/), 1);
  // Somebody signs in with another command, which fetches the backlog.
  signIn = false;
  fs.renameSync(`${remote}.away`, remote);
  fs.writeFileSync(path.join(root, 'local/.git/hb/last-fetch'), `${Date.now() + 3600000}\n`);
  page.forward(60);
  page.tick();
  assert.equal(of('shop'), start + 10, 'a fetch of another command stands for its own');
  await page.sees(list, (html) => !/Backlog \d+ min old/.test(bar(html)), 'the newest backlog');
  await page.main(list);
  await minute(start + 11, 'it is asked again after the sign-in');
});

test('a remote that never answers is asked once, is named after a minute, delays no other project, and ends with the page', async (t) => {
  const { remote } = shared(), silent = 'ssh://example.invalid/team/silent.git';
  let key;
  const fetch = counted((project) => project.key === key), page = await openPages(t, { remotes: [silent, addressOf(remote)], fetchNewest: (project, more) => { key ??= project.key; return fetch.fetchNewest(project, more); }, startWaitMs: 1 });
  const [bad, good] = page.keys;
  assert.equal(key, bad);
  assert.match(await page.body(`/p/${good}/tasks?layout=list`), /Order form/);
  assert.match(said((await page.get(`/p/${bad}/tasks`)).html), /still reading silent/);
  const before = fetch.of(good);
  page.forward(61);
  page.tick();
  assert.match(said((await page.get(`/p/${bad}/tasks`)).html), /This backlog cannot be read Its repository has not sent the backlog within a minute/);
  await until(() => { page.tick(); return fetch.of(good) > before; }, 'the reading of the other project');
  assert.equal(fetch.of(bad), 1, 'readings do not pile up behind one that hangs');
  assert.match(said((await page.get('/live')).html), /silent: its backlog cannot be read/);
  page.signals.emit('SIGTERM');
  assert.equal(await page.run, 0, 'the page ends the fetch that hangs and stops');
});
