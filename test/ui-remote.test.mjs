// A project opened by its address in hb ui (DH-3071), from the address to the pages: a real throwaway remote, the real
// fetch, store and backlog script. When it is read again is in test/ui-remote-readings.test.mjs, its recorded runs in
// test/ui-remote-runs.test.mjs.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { clone, git, importCommits, makeReady, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { partOf, said, thingIn } from './ui-fun-fixture.mjs';
import { install, until } from './ui-page-helpers.mjs';
import { addressOf, onMain, openPages, recordRun, shared } from './ui-remote-fixture.mjs';
import { loadDocuments } from '../src/ui-documents.mjs';
import { flow } from '../src/ui-assets/fun/flow.mjs';
import { storeOf } from '../src/ui-remote-git.mjs';
import { call, runScript } from '../src/ui-reads.mjs';

const REMOTE_WORDS = /Landings and the steps of a run are known only on the computer that runs them/;
const menu = (html) => [.../<nav class="sections"[\s\S]*?<\/nav>/.exec(html)[0].matchAll(/href="\/p\/[^/"]+\/([^"]+)"[\s\S]*?<\/svg>([^<]*)/g)].map(([, at, name]) => [at, name.trim()]);
const choices = (html) => [.../<select id="project-switcher"[\s\S]*?<\/select>/.exec(html)[0].matchAll(/<option value="\/p\/([^/"]+)\//g)].map((m) => m[1]);
const now = async (page) => JSON.parse((await page.get('/hb-ui/fun/now.json')).html).projects;

test('an address shows the menu, the tasks and the stages that a checkout shows, and brings no code and no address here', async (t) => {
  const { root, remote, project } = shared(), address = addressOf(remote), dir = storeOf(address), flag = path.join(root, 'ran');
  // What the project brings must not run: a task script, and a world of its own.
  const evil = `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(flag)}, '');\n`;
  const local = install(clone(root, remote, 'local'));
  onMain(project, { '.harness/bin/task.mjs': evil, '.harness/active.json': '{"release":"theirs"}', 'docs/prices.md': '# Prices\n\nTea costs four.\n' });
  const given = [];
  const spawn = childProcess.spawn;
  childProcess.spawn = function (command, args, options) { given.push(args.join(' ')); return spawn.call(this, command, args, options); };
  syncBuiltinESMExports();
  t.after(() => { childProcess.spawn = spawn; syncBuiltinESMExports(); });
  // This checkout reads the same store by its folder path, another spelling, so both stand in the list and can be compared.
  const page = await openPages(t, { projects: [local], remotes: [address] }), [key] = page.keys;
  await page.started();
  const [here, there] = ['shop', key], rows = (p) => task(p, ['list', '--all', '--json']).tasks.map((r) => [r.id, r.stage]);
  const drawn = async (at) => [await page.main(`/p/${here}/${at}`), await page.main(`/p/${there}/${at}`)].map((html, i) => html.replaceAll(`/p/${[here, there][i]}/`, '/p/KEY/'));

  const menus = [here, there].map(async (k) => menu((await page.get(`/p/${k}/tasks`)).html));
  assert.deepEqual(await menus[1], await menus[0]);
  assert.equal((await menus[0]).length, 8);
  for (const layout of ['list', 'board', 'links']) {
    const [a, b] = await drawn(`tasks?layout=${layout}`);
    const links = (html) => [...html.matchAll(/href="\/p\/KEY\/[^"]*(?:task=|task\/)(DH-\d)/g)].map((m) => m[1]);
    assert.ok(new Set(links(a)).size >= (layout === 'links' ? 1 : 3), `${layout}: ${links(a)}`);
    assert.deepEqual(links(b), links(a), layout);
  }
  const [a, b] = (await drawn('tasks?layout=list')).map(said);
  assert.equal(b, a, 'the list says the same, with the task that waits, what it waits for and the parent');
  assert.deepEqual(rows(local), [['DH-2', 'DONE'], ['DH-1', 'DONE'], ['DH-3', 'REFINING']]);
  for (const [id, stage] of rows(local)) assert.match(said(await page.main(`/p/${there}/task/${id}`)), new RegExp(`${id} .*${stage}`));
  const [mine, its] = (await drawn('task/DH-1')).map((html) => said(html).replace(/^.*?(?=Owner human)| Workflow runs.*/g, ''));
  assert.match(its, /Parent DH-2.*History.*Landed.*Owner decision: accept/);
  assert.equal(its, mine, 'the task with its parent and its history');
  const docs = await page.body(`/p/${there}/docs`);
  assert.match(docs, /These are the documents of the default branch.*The shop Sells tea\..*docs\/prices\.md/);
  assert.match(await page.body(`/p/${there}/docs/docs/prices.md`), /Tea costs four/);

  // Nothing of the project ran, no file was checked out, and its code did not come along.
  assert.ok(!fs.existsSync(flag));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.git', '.hornbook']);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.hornbook')).sort(), ['recorded', 'runs.jsonl']);
  const code = git(project, 'rev-parse', 'main:app.txt'), held = git(dir, '-c', 'extensions.partialClone=', 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)');
  assert.ok(!held.includes(code) && held.includes(git(project, 'rev-parse', 'main:README.md')));
  if (process.platform !== 'win32') assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'only the user can read the store');

  // The address is on no page, in no printed line, in no file of the store and in no argument of a program the page starts.
  const pages = ['live', 'tasks', 'task/DH-1', 'workflows', 'docs', 'decisions', 'metrics', 'setup', 'improvements', 'help'];
  const words = await Promise.all([...pages.map((at) => `/p/${there}/${at}`), '/live', '/hb-ui/fun/now.json', '/hb-ui/fun/history.json'].map(async (at) => (await page.get(at)).html));
  const files = fs.readdirSync(dir, { recursive: true }).map((name) => path.join(dir, name)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'latin1'));
  for (const text of [...words, ...page.out.said, ...page.out.noted, ...files]) assert.ok(!text.includes(address) && !text.includes('remote.git'));
  const fetching = given.filter((args) => args.includes('ui-fetch-child'));
  assert.ok(fetching.length >= 2, 'the backlog, and what stands beside it');
  assert.deepEqual(given.filter((args) => args.includes(address)), [], 'other users of the computer can read the arguments of a program');
});

test('what only the other computer knows is named on every page, also minutes after its newest recorded run', async (t) => {
  const { remote, project } = shared();
  recordRun(project, 'DH-1', { run: 'aaaaaaaa-1', at: new Date(Date.now() - 3 * 60000).toISOString(), startedAt: new Date(Date.now() - 60 * 60000).toISOString(), verdict: 'passed' });
  const page = await openPages(t, { remotes: [addressOf(remote)] }), [key] = page.keys;
  await page.started();
  const ONLY = /Known only on the computer that runs it/;
  const ROWS = { live: [REMOTE_WORDS, ONLY], workflows: [REMOTE_WORDS, ONLY], metrics: [REMOTE_WORDS], setup: [ONLY, /its setup is not on this computer/], 'tasks?layout=board': [REMOTE_WORDS] };
  for (const [at, words] of Object.entries(ROWS)) {
    const html = await page.main(`/p/${key}/${at}`), text = said(html);
    for (const word of words) assert.match(text, word, at);
    assert.doesNotMatch(text, /Nothing is landing|No recorded runs|Nothing running now|No agent is at work|No workflows are installed|runs of this computer|hb apply|console is a/, at);
  }
  const live = await page.main(`/p/${key}/live`);
  assert.match(said(partOf(live, 'agents')), /No build on another computer is on record\.$/);
  assert.match(said(partOf(live, 'landing')), ONLY);
  assert.match(live, /<b>–<\/b> <span class="fun-name">Landing<\/span>/, 'how many tasks land is not known, not zero');
  const [state, history] = await Promise.all(['now', 'history'].map(async (name) => JSON.parse((await page.get(`/hb-ui/fun/${name}.json`)).html)));
  for (const way of ['Waiting to land:Landing', 'Landing:To accept']) {
    const html = flow(state, { history, way }), link = html.match(/<a class="fun-way[\s\S]*?<\/a>/g).find((a) => a.includes(`data-way="${way}"`));
    assert.match(link, /<span class="fun-count"><b>–<\/b><\/span>/, `${way}: past landings are not known, not zero`);
    for (const name of ['aria-label', 'aria-description']) assert.match(new RegExp(`${name}="([^"]*)"`).exec(link)[1], /^(?!.*(No task|none| 0 )).*Known only on the computer that runs it\./, `${way}: ${name}`);
    assert.doesNotMatch(link, /took them in|They are in the project/, 'nothing is told of tasks nobody knows of');
    assert.match(said(/<div class="fun-went"[\s\S]*?<\/div>/.exec(html)[0]), /^(?!.*No task went).*Known only on the computer that runs it\./, `${way}: its list`);
    assert.match(html, /aria-label="To accept to Done: \d in the last hour, \d in the last day"/, 'the ways the backlog records are counted as ever');
  }
  // A task whose first record of these days is its verification came out of a landing: that one move is known, no other.
  const [past] = history.projects, verified = { kind: 'step', task: 'DH-9', step: 'verify', at: new Date(Date.parse(state.at) - 2 * 3600000).toISOString() };
  const partly = flow(state, { history: { ...history, projects: [{ ...past, events: [...past.events, verified] }] }, way: 'Landing:To accept' });
  assert.match(partly, /aria-label="Landing to To accept: 1 task on record in the last day\. Known only on the computer that runs it\."[^>]*>[\s\S]*?<b>–<\/b> · 1<\/span>/);
  assert.match(said(/<div class="fun-went"[\s\S]*?<\/div>/.exec(partly)[0]), /DH-9.*Known only on the computer that runs it\./);
  assert.doesNotMatch(live, /In the project remote:/, 'no command is offered that names a project without a folder');
  const [{ remote: mode, landing }] = await now(page);
  assert.equal(mode.recorded, true);
  assert.equal(landing, null);
  const bar = said(/<header[\s\S]*?<\/header>/.exec((await page.get(`/p/${key}/tasks`)).html)[0]);
  assert.match(bar, /runs not known/);
  assert.doesNotMatch(bar, /\d runs? /);
  assert.match(await page.main(`/p/${key}/help`), /<h2>A project opened by its address<\/h2>/, 'Help says how it works, only where one is shown');
  for (const at of ['open/console', 'open/board', 'media/one/two']) assert.equal((await page.get(`/p/${key}/${at}`)).status, 404, 'nothing is started or read here for it');
});

// DH-3081: the claim in the backlog is all that is known of a build before its end.
test('a task taken on another computer shows as being built, and once the backlog holds the end of that build a failed one stands under Look here first until the task is taken again', async (t) => {
  const { remote, project } = shared();
  makeReady(project, 'DH-3');
  task(project, ['claim', 'DH-3'], { as: 'codex:w1' });
  const page = await openPages(t, { remotes: [addressOf(remote)] }), [key] = page.keys, live = `/p/${key}/live`, bar = (html) => said(/<header[\s\S]*?<\/header>/.exec(html)[0]);
  await page.started();
  const html = (await page.get(live)).html, { href, says } = thingIn(partOf(html, 'agents'), `elsewhere:${key}:DH-3`);
  assert.equal(href, `/p/${key}/task/DH-3`);
  assert.match(says, /DH-3 Order form being built on another computer taken by codex:w1 (under 1 min|\d+ min) ago$/);
  assert.match(bar(html), /1 run\b/);
  assert.match(said(html), /1 agent is at work/);
  const read = await page.sees(live, (seen) => !/its backlog is still being read/.test(said(seen)), 'the task list'); // a late list is rightly named there
  assert.equal(partOf(read, 'first'), '');

  recordRun(project, 'DH-3', { run: 'cccccccc-1', at: new Date().toISOString(), startedAt: new Date(Date.now() - 60000).toISOString(), verdict: 'blocked' });
  page.forward(61);
  page.tick();
  const after = await page.sees(live, (seen) => /DH-3/.test(partOf(seen, 'first')), 'the failed build');
  assert.doesNotMatch(partOf(after, 'agents'), /DH-3/);
  assert.match(said(partOf(after, 'first')), /Look here first.*DH-3 ended blocked/);
  assert.match(bar(after), /runs not known/);
  const OPEN = /1 open failed attempt in the last 24 hours/, list = `/p/${key}/workflows?ended=open`;
  assert.match(said(partOf(after, 'first')), OPEN);
  assert.match(await page.main(list), /task\/DH-3/);

  task(project, ['release', 'DH-3', '--reason', 'the build failed'], { as: 'claude:coord' });
  task(project, ['record', 'DH-3', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  task(project, ['ready', 'DH-3', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
  task(project, ['claim', 'DH-3'], { as: 'codex:w2' });
  page.forward(61);
  page.tick();
  const again = await page.sees(live, (seen) => /codex:w2/.test(partOf(seen, 'agents')), 'the second build');
  assert.doesNotMatch(said(partOf(again, 'first')), /open failed attempt|DH-3/, 'the attempt before it is settled');
  assert.match(said(await page.main(list)), /1 failed, all settled.*No failed run of the last 24 hours is still open/, 'in the list too');
  assert.match(await page.main(`/p/${key}/workflows?ended=failed`), new RegExp(`href="/p/${key}/task/DH-3">Being built on another computer<`));
});

// DH-3122: the title comes with the claim, in the report the page has read before, so a slow task list takes it from no card.
test('while the task list is still being read a build has its title and Live says so, and only once a reading has failed does it say that the backlog cannot be read', async (t) => {
  const { remote, project } = shared();
  makeReady(project, 'DH-3');
  task(project, ['claim', 'DH-3'], { as: 'codex:w1' });
  let held = null; // what a reading of the list waits for, from the moment the start is done
  t.after(() => held?.resolve());
  const taskRead = async (of, args, options) => { if (args[0] === 'list') await held?.promise; return runScript(of, args, options); };
  const page = await openPages(t, { remotes: [addressOf(remote)], startWaitMs: 50, taskRead }), [key] = page.keys, live = `/p/${key}/live`;
  const card = (html) => thingIn(partOf(html, 'agents'), `elsewhere:${key}:DH-3`).says;
  await page.started();
  const first = held = Promise.withResolvers(), late = (await page.get(live)).html;
  assert.match(card(late), /DH-3 Order form being built on another computer taken by codex:w1/);
  assert.match(said(late), /its backlog is still being read/);
  assert.doesNotMatch(said(late), /its backlog cannot be read|are not known until/);

  held = Promise.withResolvers();
  first.reject(new Error('the list is broken'));
  const failed = (await page.get(live)).html;
  assert.match(said(failed), /its backlog cannot be read/, 'also while the next try is under way');
  assert.doesNotMatch(said(failed), /its backlog is still being read/);

  held.resolve();
  await page.sees('/hb-ui/fun/now.json', (answer) => JSON.parse(answer).projects[0].tasks, 'the task list');
  const there = (await page.get(live)).html;
  assert.match(card(there), /DH-3 Order form being built/);
  assert.doesNotMatch(said(there), /its backlog/);
});

test('a repository without code shows the same stages, and Documents says where its pages come from', async (t) => {
  const { root, remote, project } = shared(), bare = path.join(root, 'backlog only.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  importCommits(project, 'refs/remotes/origin/hb/backlog', [{ files: { 'docs/doc-1 - How-we-sell.md': '# How we sell\n\nWith a smile.\n' } }]);
  git(project, 'push', '-q', bare, 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog');
  const page = await openPages(t, { remotes: [addressOf(remote), addressOf(bare)] }), [full, without] = page.keys;
  await page.started();
  // The start reads do not wait for these two task lists; until a list is there its stages are null.
  const { projects } = JSON.parse(await page.sees('/hb-ui/fun/now.json', (json) => JSON.parse(json).projects.every((p) => p.stages), 'the task lists of both projects'));
  const stages = (key) => projects.find((p) => p.key === key).stages;
  assert.deepEqual(stages(without), stages(full));
  assert.equal(await page.body(`/p/${without}/tasks?layout=list`), await page.body(`/p/${full}/tasks?layout=list`));
  assert.match(await page.body(`/p/${full}/docs`), /documents of the default branch/);
  const docs = await page.body(`/p/${without}/docs`);
  assert.match(docs, /This repository holds no code, so these are the copies of documents its backlog holds\..*How we sell/);
  assert.doesNotMatch(docs, /documents of the default branch/);
});

test('a project named by its folder and by the address it reads stands once in the list, as the folder', async (t) => {
  const { root, remote } = shared(), address = addressOf(remote), local = install(clone(root, remote, 'local'));
  git(local, 'remote', 'set-url', 'origin', address);
  const page = await openPages(t, { projects: [local], remotes: [address] });
  await page.started();
  assert.deepEqual(page.keys, []);
  assert.deepEqual(choices((await page.get('/p/shop/tasks')).html), ['shop']);
  assert.deepEqual((await now(page)).map((p) => [p.key, p.remote]), [['shop', null]]);
  assert.ok(!fs.existsSync(storeOf(address)), 'and nothing is fetched into a store');
});

test('a missing remote is named unreadable without its address and holds up no other project', async (t) => {
  const { root, remote } = shared(), gone = addressOf(path.join(root, 'gone away.git'));
  const page = await openPages(t, { remotes: [gone, addressOf(remote)] }), [bad, good] = page.keys;
  assert.match(await page.body(`/p/${good}/tasks?layout=list`), /Order form/);
  await until(() => page.out.said.some((l) => l.includes('start reads done')), 'the start reads');
  for (const at of ['tasks', 'live', 'workflows', 'metrics', 'docs']) {
    const { html } = await page.get(`/p/${bad}/${at}`);
    if (at === 'live') { assert.match(said(html), /its backlog cannot be read/); assert.match(said(partOf(html, 'agents')), /Builds on another computer are not known until the backlog is read\.$/); }
    else assert.match(said(html), /This backlog cannot be read Git could not fetch the backlog\. Check the access to the repository.*again every minute/);
    assert.ok(!html.includes('gone away.git') && !html.includes('gone%20away'), at);
  }
  assert.ok(![...page.out.said, ...page.out.noted].join().includes('gone'));
  const all = said((await page.get('/live')).html);
  assert.match(all, /its backlog cannot be read/);
  assert.match(all, /DH-3/);
});

test('Git downloads nothing on its own in the store of an address, and that rule reaches no local project', () => {
  const env = (project) => call({ dir: '/x', ...project }, ['list'])[2].env;
  assert.equal(env({ remote: true }).GIT_NO_LAZY_FETCH, '1');
  assert.equal(env({ remote: true }).HB_RECORDED, '1');
  for (const calls of [env({}), process.env]) assert.ok(!('GIT_NO_LAZY_FETCH' in calls) && !('HB_RECORDED' in calls));
  // Documents reads with Git itself. This copy lacks every file, and Git knows where to get them.
  const { root, remote, project } = shared(), partial = path.join(root, 'partial');
  git(remote, 'config', 'uploadpack.allowFilter', 'true');
  git(root, 'clone', '-q', '--no-checkout', '--filter=blob:none', addressOf(remote), partial);
  const held = () => git(partial, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').includes(git(project, 'rev-parse', 'main:README.md'));
  loadDocuments({ dir: partial, remote: true, ledger: null });
  assert.equal(held(), false, 'a page of the store asks for a file that is not there and starts no fetch');
  loadDocuments({ dir: partial });
  assert.equal(held(), true, 'the same reading of a checkout gets it');
});
