// DH-1226: one read-only page with a shared shell, project selection, stable project-local links and the Tasks board.
// Fixtures are real harness projects whose installed backlog script reads their own ledger; the console is a fake child
// process and its health answer is injected. No network, no browser and no real Archon or npm registry.
import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { advance, git, makeReady, refine, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { openConsole, runObject, stubArchon } from './ui-workflow-helpers.mjs';
import { boxFor, fakeConsole, fakeEnd, install, optionsFor, output, outsideDetails, pageUrl, readAt, readPage, readyUrl, startUi, until } from './ui-page-helpers.mjs';
import { stateName, statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { openUi } from '../src/ui.mjs';
import { listArgs } from '../src/ui-backlog.mjs';
import { CREDITS, PHOTO_PATH } from '../src/ui-photos.mjs';
import { ledgerTip, readProject, splitWaiting } from '../src/ui-project.mjs';
import { pageReader, runScript } from '../src/ui-reads.mjs';
import { pageRecordPath } from '../src/ui-state.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { HARNESS_GITIGNORE, hashFile, walk, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const archonTool = (version) => ({ version, bin: { [PLATFORM]: 'archon' } });

// A ledger project template, built once per process and copied per test: a real backlog checkout and remote with the
// backlog component installed at <state>/bin, so the page reads it through its verified task script.
const shopFixture = () => snapshot('ui-shop', () => {
  const p = setup(1);
  refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' });
  return p;
});
const labFixture = () => snapshot('ui-lab', () => {
  const p = setup(1);
  refine(p.project, 'DH-1', 'claude:coord', { description: 'Lab-Description-Marker' });
  return p;
});

// A raw request, so a foreign Host and a POST can be sent exactly as given.
function rawRequest(url, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const linkTargets = (body) => [...body.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
// DH-1314: the brand logo and page icon are the only embedded image; every other check reads the page without them.
const BRAND_IMG = /<img class="brand-mark" src="data:image\/png;base64,([A-Za-z0-9+/]+=*)" alt=""[^>]*>/;
const BRAND_ICON = /<link rel="icon" type="image\/png" href="data:image\/png;base64,([A-Za-z0-9+/]+=*)">/;
// DH-1859: a frame photo is one of the files credits.json names, served by hb ui under /hb-ui/photo/.
const credited = (src) => src.startsWith(PHOTO_PATH) && CREDITS.files.some((f) => f.file === src.slice(PHOTO_PATH.length));
const withoutBrand = (body) => body.replace(new RegExp(BRAND_IMG, 'g'), '').replace(new RegExp(BRAND_ICON, 'g'), '');

// Sets a block of Open Questions (one material question) and saves the task.
function ask(project, id, text, as = 'claude:coord') {
  const file = taskPath(project, id);
  const marker = '<!-- SECTION:HB_QUESTIONS:BEGIN -->';
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const body = `${marker}\n- [ ] ${text}\n<!-- SECTION:HB_QUESTIONS:END -->`;
  fs.writeFileSync(file, raw.includes(marker) ? raw.replace(/<!-- SECTION:HB_QUESTIONS:BEGIN -->[\s\S]*?<!-- SECTION:HB_QUESTIONS:END -->/, body)
    : `${raw.trimEnd()}\n\n## Open Questions\n\n${body}\n`);
  return task(project, ['save', id, '--json'], { as });
}

const receiptFile = (dir, name, data) => { const file = path.join(dir, name); fs.writeFileSync(file, JSON.stringify(data)); return file; };

// The backlog fixture of acceptance criterion 3: one material question, one task waiting for PO approval, one
// ACCEPTANCE task and one detail task with a description, criteria, an open material finding, code-review advice and
// receipt history.
// DH-1440: the inner HTML of one stage column of the Tasks board.
const column = (body, stage) => new RegExp(`<section class="stage-col(?: shown)?" data-stage="${stage}"[^>]*>([\\s\\S]*?)<\\/section>`).exec(body)?.[1] ?? '';

const backlogFixture = () => snapshot('ui-backlog', () => {
  const p = setup(4);
  const project = p.project;
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-receipts-'));
  refine(project, 'DH-1', 'claude:coord', { description: 'Detail-Description-Marker <b>bold</b>' });
  task(project, ['record', 'DH-1', 'grill', '--file', receiptFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'Open-Finding-Marker' }] })], { as: 'claude:reviewer' });
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'review', '--file', receiptFile(dir, 'r.json', { base: head, head, findings: [], policy: 'defects-only-v1', advice: [{ id: 'C1', text: 'Code-Advice-Marker' }] })], { as: 'claude:reviewer' });
  task(project, ['record', 'DH-3', 'grill', '--file', receiptFile(dir, 'g3.json', { findings: [] })], { as: 'claude:reviewer' });
  ask(project, 'DH-4', 'material: owner: Material-Question-Marker');
  makeReady(project, 'DH-2');
  task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
  advance(project, 'DH-2', 'ACCEPTANCE');
  return p;
});

test('one project opens on its Overview with its Project switcher, on 127.0.0.1, and reads it without changing anything', async (t) => {
  const box = boxFor('one');
  const p = shopFixture();
  const dir = install(p, { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const ended = [];
  const cons = fakeConsole();
  const remoteBefore = git(p.remote, 'rev-parse', 'hb/backlog');
  // DH-1335: no console answers and none is started at page start.
  const run = startUi(t, [dir], optionsFor(box, out, { signals, ended, cons, extra: { health: async () => null } }));
  const url = await pageUrl(out);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const pagePort = Number(new URL(url).port);
  const record = JSON.parse(fs.readFileSync(statePath(dir, 'ui-page.json'), 'utf8'));
  assert.equal(record.port, pagePort);
  assert.equal(record.pid, process.pid);
  assert.equal(record.project, dir);
  assert.equal(record.host, os.hostname());
  assert.match(record.startedAt, /^\d{4}-\d\d-\d\dT/);
  assert.match(HARNESS_GITIGNORE, /^ui-page\.json$/m, 'a project state folder ignores the page start record');
  // DH-1284: the page opens on the Overview; Tasks has its own address (DH-1440). DH-1271: one project has its switcher.
  const landing = await readPage(url);
  assert.match(landing, /<h1>Overview<\/h1>/, 'the page opens on the project Overview');
  const body = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  assert.match(body, /<h1>Tasks<\/h1><a class="how-link" href="\/p\/shop\/manual\/tasks#stage-columns" aria-label="How this works: stage columns" title="How this works: stage columns">\?<\/a>\n<details class="ledger-more">/, 'the project Tasks board has its address, with no lead (DH-1846)');
  assert.equal((body.match(/<select id="project-switcher"/g) ?? []).length, 1, 'one project has its Project switcher');
  assert.ok(body.includes('/p/shop/tasks?task=DH-1'), 'the task card selects the task (DH-1441)');
  // DH-1259: the nav reads Tasks, Documents and Metrics; Help moved to the sidebar footer.
  assert.match(body, /<nav class="sections"[\s\S]*href="\/p\/shop\/tasks"[\s\S]*href="\/p\/shop\/docs">[^<]*<svg[\s\S]*Documents<\/a>[\s\S]*href="\/p\/shop\/metrics">[^<]*<svg[\s\S]*Metrics<\/a>[\s\S]*<\/nav>[\s\S]*href="\/p\/shop\/help"/, 'the navigation lists Tasks, Documents and Metrics, and Help follows it');
  const shopBody = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  assert.equal(cons.calls.length, 0, 'the page starts no Archon console by itself');
  const foot = /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(shopBody)?.[1] ?? '';
  assert.ok(foot.includes('href="/p/shop/open/console"'), 'the Archon console link is the open route');
  // Both outward links keep Hornbook open.
  const consoleTag = /<a [^>]*href="\/p\/shop\/open\/console"[^>]*>/.exec(foot)?.[0] ?? '';
  assert.ok(consoleTag.includes('target="_blank"') && consoleTag.includes('rel="noopener noreferrer"'), consoleTag);
  assert.ok(!consoleTag.includes('aria-label'), `the visible text names the link, the new tab included (DH-1737): ${consoleTag}`);
  const boardTag = /<a [^>]*href="\/p\/shop\/open\/board"[^>]*>/.exec(foot)?.[0] ?? '';
  assert.ok(boardTag.includes('target="_blank"') && boardTag.includes('rel="noopener noreferrer"'), `the Backlog.md link opens in a new tab: ${boardTag}`);
  assert.ok(!/unavailable/i.test(foot), 'the footer says nothing is unavailable');
  // DH-1336: the Backlog.md link sits beside the console link, on every page including Help.
  const helpFoot = /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(await readAt(new URL('/p/shop/help', url).toString()))?.[1] ?? '';
  for (const footer of [foot, helpFoot]) assert.match(footer, /href="\/p\/shop\/open\/console"[\s\S]*href="\/p\/shop\/open\/board"[^>]*>[\s\S]*Backlog\.md\b[\s\S]*?<\/a>/, footer);
  assert.ok(!body.includes('<iframe'), 'the console and the backlog are not embedded');
  assert.match(body, /design adapted from[\s\S]*Backlog\.md/i, 'the reused design carries its notice in the page source');
  assert.match(body, /MIT License/i);
  // DH-2381: the one outside address is Hornbook's GitHub home, the package's repository field.
  const { repository } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const found of [...linkTargets(withoutBrand(landing)), ...linkTargets(withoutBrand(body))].filter((u) => u !== repository)) assert.match(found, /^(?:\/|http:\/\/127\.0\.0\.1:\d+\/$|#)/, `every link is local or loopback: ${found}`);
  assert.equal(git(dir, 'status', '--porcelain', '--', 'backlog'), '', 'the page does not change the backlog checkout');
  assert.equal(git(p.remote, 'rev-parse', 'hb/backlog'), remoteBefore, 'the page does not move the remote ledger');
  assert.ok(!fs.existsSync(path.join(dir, 'backlog', 'unrelated-write')), 'nothing is written into the backlog checkout');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [], 'no console was started, so none is ended');
  assert.equal(fs.existsSync(statePath(dir, 'ui-page.json')), false, 'the page start record goes when the command stops');
});

test('the Workflows route is linked in the shell, keeps the switcher and answers without a live console', async (t) => {
  const box = boxFor('workflows');
  const a = install(shopFixture(), { name: 'shop' });
  const b = install(labFixture(), { name: 'lab' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const body = await readAt(new URL('/p/lab/workflows', url).toString());
  assert.match(body, /<a class="section-link on" href="\/p\/lab\/workflows">[\s\S]*Workflows<\/a>/, 'the sidebar links the view and marks it current');
  assert.match(body, /<h1>Workflows<\/h1>/, 'the title carries no project badge (DH-1471)');
  assert.match(body, /<option value="\/p\/lab\/workflows" selected>lab<\/option>/, 'the switcher keeps the view');
  assert.match(body, /Live runs and step graphs are unavailable: the console is a 0\.14\.0 console/, 'a 0.14.0 pin is named, not read');
  assert.match(body, /No recorded runs/);
  assert.equal((await rawRequest(new URL('/p/lab/workflows/run/not-a-run-id', url).toString())).status, 404);
  assert.equal((await rawRequest(new URL('/p/lab/workflows/extra/x', url).toString())).status, 404);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1471: the Workflows filter and the Documents search use the shell's shared control style, not browser defaults.
test('every input, select and button of the Workflows filter and the Documents search carries the shared control class', async (t) => {
  const box = boxFor('controls');
  const dir = install(shopFixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const css = (body) => body.slice(body.indexOf('<style>'), body.indexOf('</style>'));
  for (const [route, form] of [['/p/shop/workflows', 'run-filter'], ['/p/shop/docs', 'docs-search']]) {
    const body = await readAt(new URL(route, url).toString());
    const at = body.indexOf(`<form class="${form}"`);
    assert.ok(at >= 0, `${route} has the ${form} form`);
    const controls = body.slice(at, body.indexOf('</form>', at)).match(/<(?:input|select|button)\b[^>]*>/g) ?? [];
    assert.ok(controls.length >= 2, `${route}: the form holds its controls`);
    for (const tag of controls) assert.match(tag, /\bclass="(?:[^"]* )?control(?: [^"]*)?"/, `${route}: ${tag} carries the control class`);
    assert.match(css(body), /(?:^|[}\n,])\.control\{/, `${route}: the base style defines .control`);
  }
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('two projects show one switcher that moves every view to the chosen project', async (t) => {
  const box = boxFor('two');
  const a = install(shopFixture(), { name: 'shop & <b>' });
  const b = install(labFixture(), { name: 'lab' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  // DH-1284: two projects open on the All projects Overview, and the switcher keeps the Overview for each project.
  const landing = await readPage(url);
  assert.match(landing, /<option value="\/overview" selected>All projects<\/option><option value="\/p\/shop-b\/overview">shop &amp; &lt;b&gt;<\/option><option value="\/p\/lab\/overview">lab<\/option>/);
  const first = await readAt(new URL('/p/shop-b/tasks', url).toString());
  assert.equal((first.match(/id="project-switcher"/g) ?? []).length, 1, 'two projects show exactly one switcher');
  assert.match(first, /<option value="\/p\/shop-b\/tasks" selected>shop &amp; &lt;b&gt;<\/option>/);
  assert.ok(first.includes('<option value="/p/lab/tasks">lab</option>'));
  assert.ok(!first.includes('<b>') && !landing.includes('<b>'), 'a manifest name is escaped');
  const help = await readAt(new URL('/p/lab/help', url).toString());
  assert.equal((help.match(/id="project-switcher"/g) ?? []).length, 1, 'the Help view keeps the switcher');
  assert.match(help, /<option value="\/p\/lab\/help" selected>lab<\/option>/, 'the switcher moves Help to its project');
  assert.match(help, /<option value="\/p\/shop-b\/help">shop &amp; &lt;b&gt;<\/option>/);
  const task = await readAt(new URL('/p/shop-b/task/DH-1', url).toString());
  assert.equal((task.match(/id="project-switcher"/g) ?? []).length, 1, 'a task detail keeps the switcher');
  // DH-1262: a task page is part of Tasks, so the switcher moves it to the chosen project's Tasks.
  assert.match(task, /<option value="\/p\/shop-b\/tasks" selected>/, 'the switcher names the task detail project');
  assert.match(task, /<option value="\/p\/lab\/tasks">/, 'the switcher keeps Tasks for the other project');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('the Help view keeps its named sections, rerun command and checkout commands', async (t) => {
  const box = boxFor('help');
  const a = install(shopFixture(), { name: 'shop' });
  const b = install(labFixture(), { name: 'lab' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const body = await readAt(new URL('/p/shop/help', url).toString());
  const at = body.indexOf('<div class="help help-inner">');
  assert.ok(at >= 0, 'the Help pane carries the class its style rules target');
  const pane = body.slice(at, body.indexOf('</div>', at));
  const headings = [...pane.matchAll(/<h2>(.*?)<\/h2>/g)].map((match) => match[1]);
  assert.deepEqual(headings, [
    'What each view shows',
    'Project selection and links',
    'How to read the backlog',
    'Who decides what',
    'When something looks wrong or stale',
    'Commands for a project checkout',
  ], 'the Help view keeps its named sections');
  assert.ok(pane.includes(`<code>hb ui --project ${a} --project ${b}</code>`), 'the pane prints the exact rerun command with the named projects');
  for (const command of ['hb report', 'hb task list', 'hb task show', 'hb task decision list', 'hb task decision show', 'hb doctor']) {
    assert.ok(pane.includes(`<dt><code>${command}`), `the pane lists ${command} with its line`);
  }
  assert.match(pane, /Decisions happen in chat/, 'the Help view says decisions happen in chat');
  assert.match(pane, /reads each project's ledger revision once, in the background, and answers from memory; long lists continue on further pages/, 'Help says each revision is read once, in the background, and lists are paged (DH-1285)');
  assert.match(pane, /Every minute it checks each project's local ledger tip and, when the ledger has moved, reads the newer revision in the background while the old one keeps answering, but only while somebody looks: a project no page was asked for in the last five minutes is not read, and its next page starts that reading at once\. Until it is done, the top bar says how old the shown backlog is, such as <strong>Backlog 12 h old<\/strong>; the mark goes when the page shows the new state\. A task newer than the page's revision says so and reloads itself\./, 'Help says the page follows the ledger only while somebody looks, and what the mark means (DH-1399, DH-2798)');
  assert.match(pane, /<strong>Metrics<\/strong> shows what <code>hb metrics<\/code> reports, by model cohort[^.]*previous period[^.]*separate, labelled views\. It is read-only and computes nothing\./, 'the Help view describes the Metrics view, its cohorts and its read-only limit');
  assert.ok(!pane.includes('<iframe') && !pane.includes('class="status"'), 'the Help pane has neither a frame nor a loading layer');
  // DH-1440: Board and Backlog folded into Tasks, so Help names no such view; the Backlog.md footer link stays.
  assert.ok(!/<strong>(?:Board|Backlog)<\/strong>/.test(pane), 'Help names no Board or Backlog view');
  assert.match(pane, /<strong>Tasks<\/strong> opens on Links[^]*?the switch above it opens the stage board/, 'Help describes the Tasks board');
  assert.match(pane, /<strong>Backlog\.md<\/strong>[^.]*new tab/, 'Help still names the Backlog.md link');
  // DH-1462: Help leads to the manual and names it among the views; the manual sits in the footer beside Help, not in the nav.
  assert.ok(pane.includes('href="/p/shop/manual"'), 'the Help pane links the manual');
  assert.match(pane, /<strong>Manual<\/strong> explains what each part of this page means/, "Help's What each view shows has the manual's sentence");
  const manual = await readAt(new URL('/p/shop/manual', url).toString());
  const nav = /<nav class="sections"[\s\S]*?<\/nav>/.exec(manual)?.[0] ?? '';
  assert.ok(nav && !nav.includes('/manual') && !nav.includes('Manual'), 'the main nav lists no Manual entry');
  const foot = /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(manual)?.[1] ?? '';
  assert.match(foot, /<a class="foot-link" href="\/p\/shop\/help">[\s\S]*?Help<\/a>\n<a class="foot-link on" href="\/p\/shop\/manual">[\s\S]*?Manual<\/a>/, 'the footer has a Manual link beside Help, marked current on a manual page');
  assert.match(manual, /<title>[^<]*Manual · shop — Hornbook<\/title>/, 'the tab names the manual (DH-1844)');
  assert.match(body, /<a class="foot-link on" href="\/p\/shop\/help">[\s\S]*?<a class="foot-link" href="\/p\/shop\/manual">/, 'on Help, Help is current and Manual is not');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('the shell carries its Light, Dark and Green palettes, visible focus and single-column narrow layout', async (t) => {
  const box = boxFor('theme');
  const dir = install(shopFixture(), { name: 'theme' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const body = await readPage(url);
  const css = body.slice(body.indexOf('<style>'), body.indexOf('</style>'));
  // DH-1859, DH-1999: Light and Dark are Chromatic Motion (a lilac daylight with violet links, an ink night with lavender links, a
  // plum or rose brand word); with no choice the page follows the system setting with them. Green is the DH-1328 green design system, light or dark by the system.
  // DH-1381: the theme switch sets `data-theme` on the root.
  assert.match(css, /:root\{color-scheme:light dark;[^}]*--bg:#e2ddf1;--panel:#ffffff;[^}]*--line:#cdc4e3;--text:#150f29;[^}]*--accent:#5a1fc8;/, 'the base palette is Chromatic Light and follows the system setting');
  assert.match(css, /:root\[data-theme=light\]\{color-scheme:light;[^}]*--bg:#e2ddf1;--panel:#ffffff;[^}]*--text:#150f29;[^}]*--accent:#5a1fc8;/, 'Light keeps the Chromatic light tokens against a dark system');
  assert.match(css, /:root\[data-theme=dark\]\{color-scheme:dark;[^}]*--bg:#07060e[^}]*--text:#f4f1ff[^}]*--accent:#c6aaff;/, 'Dark sets the Chromatic dark tokens');
  assert.match(css, /@media \(prefers-color-scheme: dark\)\{:root:not\(\[data-theme\]\)\{[^}]*--bg:#07060e[^}]*--text:#f4f1ff/, 'with no choice a dark system gets the same Chromatic dark tokens');
  assert.match(css, /:root\{color-scheme:light dark;[^}]*--brand:#32125f[;}]/, 'the light brand colour is plum');
  assert.match(css, /:root\[data-theme=dark\]\{[^}]*--brand:#ffc2e6[;}]/, 'Dark takes rose');
  assert.match(css, /:root\[data-theme=green\]\{[^}]*--bg:#f3f6f5;[^}]*--accent:#00463c;[^}]*--brand:#e6f5c8;--band:#00463c;/, 'Green on a light system is the deep green with its band, on an off-white ground (DH-1845)');
  assert.match(css, /@media \(prefers-color-scheme: dark\)\{:root\[data-theme=green\]\{[^}]*--bg:#0b1714;[^}]*--accent:#2bb39a;[^}]*--brand:#c9ec9a;/, 'Green on a dark system is the bright green on green-black');
  assert.match(css, /:root\[data-theme=green\] \.sidebar\{background:var\(--band\)/, 'only Green paints the sidebar band');
  assert.match(body, /<div class="theme-switch" role="group" aria-label="Theme"><button type="button" data-theme-choice="auto" aria-pressed="false">Auto<\/button><button type="button" data-theme-choice="light" aria-pressed="false">Light<\/button><button type="button" data-theme-choice="dark" aria-pressed="false">Dark<\/button><button type="button" data-theme-choice="green" aria-pressed="false">Green<\/button><\/div>/, 'the served page offers exactly Auto, Light, Dark and Green');
  assert.match(css, /\.brand\{[^}]*color:var\(--brand\)/, 'the brand word takes the brand colour');
  assert.match(css, /:focus-visible\{outline:2px solid var\(--accent\)/, 'keyboard focus is visible');
  // DH-1844: the menu button and the top bar share the header row; the page spans the whole width below it.
  assert.match(css, /@media \(max-width:760px\)\{\.app\{[^}]*grid-template-columns:auto minmax\(0,1fr\)[;}][^@]*\.release-banner,\.main\{grid-column:1\/-1\}/, 'a narrow window lays the page out in one column under the header row');
  // DH-1478: Help's cards use the window's width in a grid and stack in one column on a narrow window.
  assert.ok(!/\.help-inner\{max-width/.test(css), 'the Help pane is not capped to a narrow column');
  assert.match(css, /\.help-grid\{display:grid;/, 'the Help cards sit in a grid');
  assert.match(css, /@media \(max-width:760px\)\{\.help-grid\{grid-template-columns:1fr\}\}/, 'a narrow window stacks them in one column');
  assert.match(css, /\.help p\{/, 'the Help paragraph rule targets the served pane');
  assert.match(css, /\.help>h2\{/, 'the Help section rule targets the served headings');
  const help = await readAt(new URL('/p/theme/help', url).toString());
  assert.match(help, /<div class="help help-inner">/, 'the Help pane carries both classes its rules target');
  assert.match(body, /<svg class="icon glyph-console"/, 'the console icon has its own class');
  assert.ok(!body.includes('class="icon console"'), 'the console icon does not inherit the footer style');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('the Tasks, task, Links and Help pages stay one self-contained document with no outside asset', async (t) => {
  const box = boxFor('selfcontained');
  const dir = install(backlogFixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  for (const view of ['tasks', 'tasks?layout=list', 'task/DH-1', 'decisions', 'workflows', 'tasks?links=1', 'help']) {
    const body = await readAt(new URL(`/p/shop/${view}`, url).toString());
    assert.ok(!/@import/.test(body), `${view}: no @import`);
    assert.ok(!/<link[^>]*rel=["']?stylesheet/i.test(body), `${view}: no linked stylesheet`);
    assert.ok(!/<script[^>]*\ssrc=/i.test(body), `${view}: no script file`);
    // DH-1859: beside the embedded brand logo the only images are the view's photo in its two grades, served by hb ui.
    for (const [, src] of withoutBrand(body).matchAll(/<img\b[^>]*\ssrc="([^"]*)"/g)) assert.ok(credited(src), `${view}: a photo credits.json names: ${src}`);
    assert.ok(!/url\(\s*["']?https?:/i.test(body), `${view}: no url() naming http`);
    assert.ok(!/\ssrc=["']?https?:/i.test(body), `${view}: no src naming http`);
    // DH-1314: the sidebar shows the embedded logo beside Hornbook, and the same image is the page icon.
    assert.match(body, /<span class="brand"><img class="brand-mark" src="data:image\/png;base64,[A-Za-z0-9+/]+=*" alt=""[^>]*>Hornbook<\/span>/, `${view}: the brand shows the logo beside Hornbook`);
    const head = body.slice(0, body.indexOf('</head>'));
    assert.equal((head.match(new RegExp(BRAND_ICON, 'g')) ?? []).length, 1, `${view}: the head carries one PNG icon link`);
    assert.equal(BRAND_ICON.exec(head)[1], BRAND_IMG.exec(body)[1], `${view}: the icon is the brand image`);
    const png = Buffer.from(BRAND_IMG.exec(body)[1], 'base64');
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${view}: the logo is a PNG`);
    assert.equal(png.toString('latin1', 12, 16), 'IHDR');
    assert.ok(png.readUInt32BE(16) <= 96 && png.readUInt32BE(20) <= 96, `${view}: the logo is at most 96 pixels square`);
    assert.equal(png[25], 6, `${view}: the logo has an alpha channel`);
    assert.ok(png.length <= 12 * 1024, `${view}: the logo is at most 12 KB`);
  }
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('stable project links read only their own ledger, never the inherited HB_PROJECT', async (t) => {
  const box = boxFor('binding');
  const a = install(shopFixture(), { name: 'shop' });
  const b = install(labFixture(), { name: 'lab' });
  const out = output();
  const signals = new EventEmitter();
  const saved = process.env.HB_PROJECT;
  process.env.HB_PROJECT = b;
  try {
    const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
    const url = await pageUrl(out);
    const shop = await readAt(new URL('/p/shop/task/DH-1', url).toString());
    const lab = await readAt(new URL('/p/lab/task/DH-1', url).toString());
    assert.ok(shop.includes('Shop-Description-Marker'), 'the shop route reads the shop ledger');
    assert.ok(!shop.includes('Lab-Description-Marker'));
    assert.ok(lab.includes('Lab-Description-Marker'), 'the lab route reads the lab ledger, not the inherited HB_PROJECT');
    assert.ok(!lab.includes('Shop-Description-Marker'));
    signals.emit('SIGINT');
    assert.equal(await run, 0);
  } finally {
    if (saved === undefined) delete process.env.HB_PROJECT; else process.env.HB_PROJECT = saved;
  }
});

test('projects that share a manifest name get distinct URL-safe keys and read their own ledgers', async (t) => {
  const box = boxFor('same-name');
  const a = install(snapshot('ui-same-a', () => setup(1)), { name: 'same & em' });
  const b = install(snapshot('ui-same-b', () => setup(1)), { name: 'same & em' });
  refine(a, 'DH-1', 'claude:coord', { description: 'Same-A-Marker' });
  refine(b, 'DH-1', 'claude:coord', { description: 'Same-B-Marker' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const body = await readAt(new URL('/p/same-em/tasks', url).toString());
  assert.match(body, /<option value="\/p\/same-em\/tasks" selected>/);
  assert.match(body, /<option value="\/p\/same-em-2\/tasks">/);
  const one = await readAt(new URL('/p/same-em/task/DH-1', url).toString());
  const two = await readAt(new URL('/p/same-em-2/task/DH-1', url).toString());
  assert.ok(one.includes('Same-A-Marker') && !one.includes('Same-B-Marker'), 'the first key opens its own ledger');
  assert.ok(two.includes('Same-B-Marker') && !two.includes('Same-A-Marker'), 'the second key opens its own ledger');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('Needs you names the three waiting cases with their reasons, and task detail matches the fixture', async (t) => {
  const box = boxFor('backlog');
  const dir = install(backlogFixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await readyUrl(out); // DH-1578: Needs you comes from the start report
  const body = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  // DH-1440: the board's Needs you column holds one card per item: the task's id link and one sentence.
  const needs = column(body, 'needs-you');
  // DH-1840: a card leads with its title, then whom it waits on on a line that does not repeat the title.
  const said = Object.fromEntries([...needs.matchAll(/class="task-link" href="[^"]*">([^<]+)<\/a>[\s\S]*?<span class="card-title">([^<]*)<\/span><span class="card-wait">([^<]*)<\/span>/g)].map((m) => [m[1], m[3]]));
  // DH-1318: each item names whom it waits on.
  assert.equal(said['DH-2'], 'waits on human:robert for acceptance', 'the ACCEPTANCE task waits for acceptance');
  assert.equal(said['DH-3'], 'waits on human:robert for PO approval', 'the refined task waits for PO approval');
  // DH-1320: a decision item is one sentence naming the task, the question and who answers it.
  assert.equal(said['DH-4'], 'waits on human:robert for a decision: Material-Question-Marker', 'the decision card is one plain sentence');
  // DH-1846: the manual's Stage columns section, not a lead on the page, says decisions happen in chat.
  assert.ok(!body.includes('<p class="lead">'), 'the board opens with its content');
  // DH-1320: the instruction meant for agents is not on the Tasks board, list or task page.
  for (const route of ['/p/shop/tasks?layout=board', '/p/shop/tasks?layout=list', '/p/shop/task/DH-4']) {
    const page = await readAt(new URL(route, url).toString());
    assert.ok(page.includes('Material-Question-Marker'), `${route} shows the question`);
    for (const agentText of ['backlog/tasks/', 'hb task save']) assert.ok(!page.includes(agentText), `${route} has no "${agentText}"`);
  }
  const detail = await readAt(new URL('/p/shop/task/DH-1', url).toString());
  assert.ok(detail.includes('Detail-Description-Marker &lt;b&gt;bold&lt;/b&gt;'), 'the description is escaped');
  assert.ok(detail.includes('It works'), 'the acceptance criteria render');
  assert.ok(detail.includes('Open-Finding-Marker'), 'the open material finding renders');
  assert.ok(detail.includes('Code-Advice-Marker'), 'the code-review advice renders');
  assert.ok(detail.includes('grill') && detail.includes('review'), 'the receipt history renders');
  assert.match(detail, /<a class="stable-link" href="\/p\/shop\/task\/DH-1" title="\/p\/shop\/task\/DH-1">Copy link<\/a>/, 'the detail links its stable address');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1318: two items wait on a person (human:robert) and two on an agent (claude:coord): DH-1 and DH-2 hold a material
// question for the owner, DH-3 and DH-4 wait for PO approval; DH-2's owner and DH-3's PO are the agent.
const waitingFixture = () => snapshot('ui-waiting', () => {
  const p = setup(4);
  const project = p.project;
  const clean = receiptFile(fs.mkdtempSync(path.join(TEST_TMP, 'ui-receipts-')), 'g.json', { findings: [] });
  ask(project, 'DH-1', 'material: owner: Person-Question-Marker');
  refine(project, 'DH-2', 'human:robert', { owner: 'claude:coord' });
  ask(project, 'DH-2', 'material: owner: Agent-Question-Marker');
  refine(project, 'DH-3', 'human:robert', { po: 'claude:coord' });
  for (const id of ['DH-3', 'DH-4']) task(project, ['record', id, 'grill', '--file', clean], { as: 'claude:reviewer' });
  return p;
});

test('the report items split once: a flagless or person item needs you, a person: false item joins the agent queue', () => {
  const items = [{ id: 'DH-1', outcome: 'Acceptance', result: 'One' }, { id: 'DH-2', outcome: 'PO approval', result: 'Two', waitsOn: 'human:robert', person: true },
    { id: 'DH-3', outcome: 'Decision', result: 'Three', waitsOn: 'claude:coord', person: false }, { id: 'DH-4', outcome: 'PO approval', result: 'Four', waitsOn: 'claude:coord', person: false }];
  const { needsYou, agentQueue } = splitWaiting(items);
  assert.deepEqual(needsYou.map((i) => i.id), ['DH-1', 'DH-2'], 'an item with no flag, from an older task script, still needs a person');
  assert.deepEqual(agentQueue.map((i) => i.id), ['DH-3', 'DH-4']);
});

test('Needs you and the counter hold only what waits on a person; With agents lists the rest with their ages', async (t) => {
  const box = boxFor('waiting');
  const dir = install(waitingFixture(), { name: 'shop' });
  const read = readProject(dir);
  assert.deepEqual(read.needsYou.map((i) => i.id), ['DH-1', 'DH-4'], 'needsYou holds the person items');
  assert.deepEqual(read.agentQueue?.map((i) => i.id), ['DH-2', 'DH-3'], 'agentQueue holds the agent items');
  // Two days and an hour after the oldest agent wait began.
  const oldest = task(dir, ['report', '--json']).needsYou.filter((i) => i.person === false).map((i) => Date.parse(i.since)).sort()[0];
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { now: () => new Date(oldest + 2 * 86400000 + 3600000) } }));
  // The page opens on the Overview (DH-1284), so Tasks is read at its own address.
  const body = await readAt(new URL('/p/shop/tasks?layout=board', await readyUrl(out)).toString());
  const items = (html) => [...html.matchAll(/<li class="stage-card"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1].replace(/<span class="age">[^<]*<\/span>/, '').replace(/<[^>]+>/g, ' ').replace(/ +/g, ' ').trim());
  assert.deepEqual(items(column(body, 'needs-you')), ['DH-1 Task 1 waits on human:robert for a decision: Person-Question-Marker', 'DH-4 Task 4 waits on human:robert for PO approval'], 'Needs you lists the person items, each its title, then who it waits on (DH-1840)');
  const agents = column(body, 'with-agents');
  assert.match(body, /<section class="stage-col" data-stage="with-agents" id="stage-with-agents"[^>]*><h2>With agents <span class="badge">2<\/span>/, 'the With agents column counts the agent items');
  assert.match(agents, /DH-2<\/a><span class="age">2d<\/span>/, 'with the age of the oldest wait');
  assert.deepEqual(items(agents), ['DH-2 Task 2 waits on claude:coord for a decision: Agent-Question-Marker', 'DH-3 Task 3 waits on claude:coord for PO approval']);
  assert.ok(body.includes('<span class="counter amber">2 need you</span>'), 'the sidebar counter counts person items');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1320: 40 tasks in one stage (IDEA), for the fold of the board's stage columns.
const ideasFixture = () => snapshot('ui-ideas', () => {
  const p = setup(0);
  for (let i = 1; i <= 40; i++) task(p.project, ['new', `Idea ${i}`], { as: 'claude:coord' });
  return p;
});

test('a Tasks stage column of 40 tasks shows 8 cards and folds 32 behind a toggle, and the ledger hash sits in a toggle', async (t) => {
  const box = boxFor('fold');
  const dir = install(ideasFixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  // The page opens on the Overview (DH-1284), so Tasks is read at its own address.
  const body = await readAt(new URL('/p/shop/tasks?layout=board', await pageUrl(out)).toString());
  const group = column(body, 'IDEA');
  const cards = (html) => (html.match(/<li class="stage-card"/g) ?? []).length;
  assert.equal(cards(group), 40, 'every task is still on the page');
  assert.equal(cards(outsideDetails(group)), 8, 'at most 8 task cards show before a toggle');
  assert.match(group, /<details[^>]*><summary>Show 32 more<\/summary>/, 'the rest fold behind "Show 32 more"');
  const ledger = readProject(dir).ledger.slice(0, 12);
  const visible = outsideDetails(body);
  assert.ok(!visible.includes('Backlog at ledger'), 'the lead does not open with the ledger');
  assert.ok(!visible.includes(ledger), 'the 12-character ledger hash is not shown outside a toggle');
  assert.ok(body.includes(ledger), 'the ledger hash is still on the page, inside a toggle');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('the HTTP boundary refuses a foreign Host and a POST, frames the page away and escapes ledger markup', async (t) => {
  const box = boxFor('boundary');
  const dir = install(shopFixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const foreign = await rawRequest(url, { headers: { host: 'evil.example' } });
  assert.equal(foreign.status, 403, 'an unrecognized Host is refused');
  const posted = await rawRequest(url, { method: 'POST' });
  assert.equal(posted.status, 405, 'a method other than GET or HEAD is refused');
  const head = await rawRequest(new URL('/p/shop/tasks?layout=board', url).toString(), { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '', 'HEAD carries no body');
  assert.match(String(head.headers['content-security-policy']), /frame-ancestors 'none'/);
  assert.equal(head.headers['x-frame-options'], 'DENY');
  const detail = await readAt(new URL('/p/shop/task/DH-1', url).toString());
  assert.ok(detail.includes('Shop-Description-Marker'), 'the task detail renders ledger text');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  // A fresh fixture whose ledger text holds markup: the served page escapes it.
  const markup = install(shopFixture(), { name: 'shop' });
  const file = taskPath(markup, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Shop-Description-Marker', 'Escaped <b>bold</b>'), 'utf8');
  task(markup, ['save', 'DH-1'], { as: 'claude:coord' });
  const out2 = output();
  const signals2 = new EventEmitter();
  const run2 = startUi(t, [markup], optionsFor(box, out2, { signals: signals2, consolePort: async () => 6601 }));
  const url2 = await pageUrl(out2);
  const escaped = await readAt(new URL('/p/shop/task/DH-1', url2).toString());
  assert.ok(escaped.includes('Escaped &lt;b&gt;bold&lt;/b&gt;'), 'ledger markup is escaped');
  assert.ok(!escaped.includes('<b>bold</b>'), 'no ledger text is served as markup');
  signals2.emit('SIGINT');
  assert.equal(await run2, 0);
});

test('the page serves when the console never answers, reports an unreadable ledger and keeps the healthy project', async (t) => {
  const box = boxFor('resilience');
  const healthy = install(shopFixture(), { name: 'shop' });
  const broken = install(labFixture(), { name: 'lab' });
  git(broken, 'remote', 'set-url', 'origin', path.join(box.root, 'no-such-remote.git'));
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [healthy, broken], optionsFor(box, out, { signals, extra: { health: async () => null } }));
  const url = await pageUrl(out);
  const landing = await readPage(url);
  assert.ok(!/unavailable/i.test(/<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(landing)?.[1] ?? ''), 'the footer names nothing unavailable');
  assert.ok(landing.includes('href="/p/shop/open/console" target="_blank" rel="noopener noreferrer">'), 'the console link is the open route, opened in a new tab');
  assert.ok(landing.includes('lab cannot be read'), 'the All projects Overview names the unreadable project');
  const body = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  assert.ok(body.includes('/p/shop/tasks?task=DH-1'), 'the healthy project is served');
  const unreadable = await readAt(new URL('/p/lab/tasks', url).toString());
  assert.ok(unreadable.includes('lab cannot be read'), 'the unreadable project is named with its reason');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('a selected project ui.menu entry renders as an escaped sidebar link, only for that project, and empty adds none', async (t) => {
  const box = boxFor('menu');
  const a = install(shopFixture(), { name: 'shop', ui: { menu: [{ title: 'Docs & <b>', url: 'http://127.0.0.1:6591/' }] } });
  const b = install(labFixture(), { name: 'lab', ui: { menu: [{ title: 'Lab view', url: 'http://127.0.0.1:6592/' }] } });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const shop = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  assert.ok(shop.includes('<a class="menu-link" href="http://127.0.0.1:6591/">Docs &amp; &lt;b&gt;</a>'), 'the entry is an escaped sidebar link');
  assert.ok(!shop.includes('Lab view'), 'another project menu is not shown');
  assert.ok(!shop.includes('<b>'), 'a menu title is escaped');
  const lab = await readAt(new URL('/p/lab/help', url).toString());
  assert.ok(lab.includes('Lab view') && !lab.includes('Docs &amp; &lt;b&gt;'), 'the chosen project menu follows every view');
  signals.emit('SIGINT');
  assert.equal(await run, 0);

  const emptyBox = boxFor('menu-empty');
  const empty = install(shopFixture(), { name: 'shop', ui: { menu: [] } });
  const out2 = output();
  const signals2 = new EventEmitter();
  const run2 = startUi(t, [empty], optionsFor(emptyBox, out2, { signals: signals2, consolePort: async () => 6602 }));
  const body = await readPage(await pageUrl(out2));
  assert.ok(!body.includes('class="menu-link"'), 'an empty ui.menu adds no link');
  signals2.emit('SIGINT');
  assert.equal(await run2, 0);
});

test('an invalid ui.menu entry or section is refused by name before any server starts', async () => {
  const box = boxFor('menu-refusals');
  const entry = (url, title = 'Bad') => ({ menu: [{ title, url }] });
  const cases = [
    ['no-title', entry('http://127.0.0.1:6590/', ''), /ui\.menu entry 1 needs a nonempty title/],
    ['https', entry('https://127.0.0.1:6590/'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(the scheme is https\)/],
    ['localhost', entry('http://localhost:6590/'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(the host is localhost\)/],
    ['portless', entry('http://127.0.0.1/'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(the port is missing\)/],
    ['path', entry('http://127.0.0.1:6590/board'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(only the root path is allowed\)/],
    ['not-object', { menu: ['nope'] }, /ui\.menu entry 1 must be an object with title and url/],
    ['section', 'nope', /ui must be an object holding a menu array/],
  ];
  for (const [name, ui, reason] of cases) {
    const dir = install(shopFixture(), { name: `bad-${name}`, ui });
    const out = output();
    await assert.rejects(openUi([dir], optionsFor(box, out, { signals: new EventEmitter() })), (e) => {
      assert.ok(e.message.startsWith(`${dir}: its harness.json `), `the refusal names the project: ${e.message}`);
      assert.match(e.message, reason);
      return true;
    });
    assert.deepEqual(out.said, []);
  }
});

test('a named path that is not a project, unreadable, or without a release is refused by name', async () => {
  const box = boxFor('refusals');
  const good = install(shopFixture(), { name: 'good' });
  const plain = path.join(box.root, 'plain');
  fs.mkdirSync(plain);
  const unreadable = install(shopFixture(), { name: 'unreadable' });
  writeFile(path.join(unreadable, 'harness.json'), '{ not json');
  const noRelease = install(shopFixture(), { name: 'no-release' });
  fs.rmSync(statePath(noRelease, 'active.json'), { force: true });
  const escaped = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cases = [
    [[plain], /plain is not a harness project/],
    [[unreadable], new RegExp(`${escaped(unreadable)}: its harness\\.json cannot be read`)],
    [[noRelease], new RegExp(`${escaped(noRelease)} has no active release`)],
    [[good, good], /is named twice/],
  ];
  for (const [named, reason] of cases) {
    await assert.rejects(openUi(named, optionsFor(box, output(), { signals: new EventEmitter() })), reason);
  }
});

test('no --project carries the current folder', async (t) => {
  const box = boxFor('cwd');
  const dir = install(shopFixture(), { name: 'cwd-project' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [], optionsFor(box, out, { signals, extra: { cwd: dir } }));
  const url = await pageUrl(out);
  assert.equal((await fetch(url, { redirect: 'manual' })).headers.get('location'), '/p/cwd-project/overview', 'the page opens on the current folder');
  const body = await readAt(new URL('/p/cwd-project/tasks?layout=board', url).toString());
  assert.ok(body.includes('<h1>Tasks</h1><a class="how-link" href="/p/cwd-project/manual/tasks#stage-columns" aria-label="How this works: stage columns" title="How this works: stage columns">?</a>\n<details class="ledger-more">') && body.includes('<title>Tasks · cwd-project '), 'the current folder is the project');
  assert.ok(body.includes('/p/cwd-project/tasks?task=DH-1'));
  assert.equal(JSON.parse(fs.readFileSync(statePath(dir, 'ui-page.json'), 'utf8')).project, dir, 'the current folder holds the page start record');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.equal(fs.existsSync(statePath(dir, 'ui-page.json')), false);
});

test('an earlier project with both store names is refused before a later ledger is fetched', async () => {
  const box = boxFor('occupied');
  const first = install(shopFixture(), { name: 'first' });
  writeJson(path.join(first, 'hornbook.json'), { name: 'first' });
  const trackingRef = 'refs/remotes/origin/hb/backlog';
  git(first, 'update-ref', '-d', trackingRef);
  const second = install(labFixture(), { name: 'last' });
  const empty = path.join(box.root, 'empty.git');
  git(box.root, 'init', '-q', '--bare', empty);
  git(second, 'remote', 'set-url', 'origin', empty);
  await assert.rejects(openUi([first, second], optionsFor(box, output(), { signals: new EventEmitter() })), /both hornbook\.json and harness\.json exist/);
  assert.equal(git(first, 'for-each-ref', '--format=%(refname)', trackingRef), '', 'the collision is refused before any ledger is fetched');
});

test('a busy page port is refused before anything starts', async () => {
  const box = boxFor('busy');
  const dir = install(shopFixture(), { name: 'busy' });
  const holder = http.createServer(() => {});
  await new Promise((resolve) => holder.listen(0, '127.0.0.1', resolve));
  const busy = holder.address().port;
  try {
    await assert.rejects(openUi([dir], optionsFor(box, output(), { signals: new EventEmitter(), extra: { port: busy } })), new RegExp(`page port ${busy} is busy`));
    assert.equal(fs.existsSync(statePath(dir, 'ui-page.json')), false, 'a start refused before the page binds writes no record');
  } finally {
    await new Promise((resolve) => holder.close(resolve));
  }
});

test('Ctrl+C closes the page, removes the start record and ends a console it started', async (t) => {
  const box = boxFor('stop');
  const dir = install(shopFixture(), { name: 'solo' });
  const out = output();
  const signals = new EventEmitter();
  const ended = [];
  const cons = fakeConsole();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, ended, cons }));
  const url = await pageUrl(out);
  await readPage(url);
  assert.equal(cons.calls.length, 0, 'no console starts with the page');
  assert.equal(await openConsole(url, 'solo'), 'http://127.0.0.1:6600/', 'the open route starts the console and redirects to it');
  assert.equal(cons.calls.length, 1, 'a console this command started is used');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  await assert.rejects(fetch(url));
  assert.deepEqual(ended, [cons.calls[0].child]);
  assert.equal(fs.existsSync(statePath(dir, 'ui-page.json')), false);
});

test('a live recorded console is linked, left running and reported stale', async (t) => {
  const box = boxFor('reuse');
  const dir = install(shopFixture(), { name: 'shop', pin: '0.14.0' });
  const archonHome = path.join(box.root, 'archon-home');
  writeJson(statePath(dir, 'ui.json'), { pid: process.pid, port: 6601, project: fs.realpathSync(dir), host: os.hostname(), release: 'rel-1', pin: '0.14.0', startedAt: '2026-11-19T00:00:00.000Z' });
  const out = output();
  const signals = new EventEmitter();
  const ended = [];
  const cons = fakeConsole();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, ended, cons, extra: {
    archonHome, health: async (port) => (port === 6601 ? { version: '0.13.2' } : null),
  } }));
  const url = await pageUrl(out);
  await readPage(url);
  assert.equal(await openConsole(url), 'http://127.0.0.1:6601/', 'the open route redirects to the recorded live console');
  assert.equal(cons.calls.length, 0, 'a live recorded console is not started again');
  assert.ok(out.noted.some((l) => /restart-required .*running Archon 0\.13\.2, pinned 0\.14\.0; restart required/.test(l)), out.noted.join('\n'));
  signals.emit('SIGTERM');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [], 'a reused console is left running');
});

test('the console follows the selected engine home, records its identity and forwards detached', async (t) => {
  const box = boxFor('engine');
  const first = install(shopFixture(), { name: 'candidate', pin: '0.17.1' });
  const second = install(labFixture(), { name: 'other', pin: '0.17.1' });
  const base = path.join(box.root, 'archon-home');
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const ended = [];
  const run = startUi(t, [first, second], optionsFor(box, out, { signals, cons, ended, consolePort: async () => 6604, extra: {
    archonHome: base, health: async (port) => (port === 6604 ? { version: '0.17.1' } : null),
  } }));
  const url = await pageUrl(out);
  await readPage(url);
  assert.equal(cons.calls.length, 0, 'no console starts with the page');
  assert.equal(await openConsole(url, 'candidate'), 'http://127.0.0.1:6604/');
  assert.equal(cons.calls.length, 1);
  assert.equal(cons.calls[0].cmd, toolPath('archon', archonTool('0.17.1')), 'the active release pinned Archon binary starts');
  assert.deepEqual(cons.calls[0].args, ['serve', '--port', '6604']);
  assert.equal(cons.calls[0].opts.env.ARCHON_HOME, path.join(base, 'hornbook-engines', '0.17.1'), 'the console points at the selected engine home');
  assert.equal(cons.calls[0].opts.cwd, first);
  assert.equal(cons.calls[0].opts.windowsHide, true);
  assert.equal(cons.calls[0].opts.detached, process.platform === 'win32' ? undefined : true, 'the detached process group is forwarded');
  await until(() => fs.existsSync(statePath(first, 'ui.json')), 'the console start record');
  const record = JSON.parse(fs.readFileSync(statePath(first, 'ui.json'), 'utf8'));
  assert.equal(record.pid, 70000);
  assert.equal(record.port, 6604);
  assert.equal(record.project, fs.realpathSync(first));
  assert.equal(record.host, os.hostname());
  assert.equal(record.release, 'rel-1');
  assert.equal(record.pin, '0.17.1');
  assert.match(record.startedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(fs.existsSync(statePath(second, 'ui.json')), false, 'the record belongs to the first named project only');
  assert.ok(out.noted.some((l) => /hb ui --legacy-console/.test(l)), 'operators are told how to open the legacy console');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [cons.calls[0].child], 'the console this command started is stopped');
  assert.equal(fs.existsSync(statePath(first, 'ui.json')), false, 'its start record goes with it');
});

test('the legacy flag starts the legacy engine against the base home', async (t) => {
  const box = boxFor('legacy-start');
  const dir = install(shopFixture(), { name: 'candidate', pin: '0.17.1' });
  const base = path.join(box.root, 'archon-home');
  writeFile(toolPath('archon', archonTool('0.14.0')), 'fake archon 0.14.0');
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, cons, consolePort: async () => 6608, extra: {
    archonHome: base, legacyConsole: true, health: async (port) => (port === 6608 ? { version: '0.14.0' } : null),
  } }));
  const url = await pageUrl(out);
  await readPage(url);
  assert.equal(await openConsole(url, 'candidate'), 'http://127.0.0.1:6608/');
  assert.equal(cons.calls[0].cmd, toolPath('archon', archonTool('0.14.0')), 'the legacy engine starts, not the selected one');
  assert.deepEqual(cons.calls[0].args, ['serve', '--port', '6608']);
  assert.equal(cons.calls[0].opts.env.ARCHON_HOME, base, '--legacy-console opens the base home');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test("Archon's own server.json names a live console when the project records none", async (t) => {
  const box = boxFor('server-json');
  const dir = install(shopFixture(), { name: 'server' });
  const archonHome = path.join(box.root, 'archon-home');
  writeJson(path.join(archonHome, 'server.json'), { pid: process.pid, port: 6602, host: '0.0.0.0', version: '0.14.0' });
  const out = output();
  const signals = new EventEmitter();
  const ended = [];
  const cons = fakeConsole();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, ended, cons, extra: {
    archonHome, health: async (port) => (port === 6602 ? { version: '0.14.0' } : null),
  } }));
  const url = await pageUrl(out);
  await readPage(url);
  assert.equal(await openConsole(url, 'server'), 'http://127.0.0.1:6602/', 'the open route redirects to the server.json console');
  assert.equal(cons.calls.length, 0, 'a live server.json console is not started again');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [], 'the reused console is left running');
});

test('a console recorded in the other engine home is not reused, and the legacy flag leaves its own live console running', async (t) => {
  const box = boxFor('other-home');
  const dir = install(shopFixture(), { name: 'switched', pin: '0.17.1' });
  const base = path.join(box.root, 'archon-home');
  const candidateHome = path.join(base, 'hornbook-engines', '0.17.1');
  const record = () => writeJson(statePath(dir, 'ui.json'), { pid: process.pid, port: 6605, project: fs.realpathSync(dir), host: os.hostname(), release: 'rel-1', pin: '0.14.0', home: base, startedAt: '2026-11-19T00:00:00.000Z' });
  record();
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const ended = [];
  const run = startUi(t, [dir], optionsFor(box, out, { signals, cons, ended, consolePort: async () => 6606, extra: {
    archonHome: base, health: async (port) => ([6605, 6606].includes(port) ? { version: '0.14.0' } : null),
  } }));
  const url = await pageUrl(out);
  assert.equal(await openConsole(url, 'switched'), 'http://127.0.0.1:6606/', 'the console recorded in the legacy home is not the selected one; the started one is');
  assert.equal(cons.calls.length, 1, 'a console is started for the selected engine and home');
  assert.equal(cons.calls[0].opts.env.ARCHON_HOME, candidateHome);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [cons.calls[0].child]);
  // The explicit legacy route reuses this project's own live console in the base home and leaves it running.
  record();
  const legacyOut = output();
  const legacySignals = new EventEmitter();
  const legacyCons = fakeConsole();
  const legacyEnded = [];
  const legacyRun = startUi(t, [dir], optionsFor(box, legacyOut, { signals: legacySignals, cons: legacyCons, ended: legacyEnded, extra: {
    archonHome: base, legacyConsole: true, health: async (port) => (port === 6605 ? { version: '0.14.0' } : null),
  } }));
  assert.equal(await openConsole(await pageUrl(legacyOut), 'switched'), 'http://127.0.0.1:6605/', 'the legacy console this project started is reused on request');
  assert.equal(legacyCons.calls.length, 0, 'no new console is started for the legacy route');
  legacySignals.emit('SIGINT');
  assert.equal(await legacyRun, 0);
  assert.deepEqual(legacyEnded, [], 'the reused legacy console is left running');
});

test('a newly fetched ledger commit appears on the next page', async (t) => {
  const box = boxFor('fresh');
  const p = shopFixture();
  const dir = install(p, { name: 'fresh' });
  const firstRun = async (consolePort) => {
    const out = output();
    const signals = new EventEmitter();
    const run = startUi(t, [dir], optionsFor(box, out, { signals, consolePort }));
    const body = await readAt(new URL('/p/fresh/tasks', await pageUrl(out)).toString());
    signals.emit('SIGINT');
    assert.equal(await run, 0);
    return body;
  };
  assert.ok(!(await firstRun(async () => 6606)).includes('DH-2'), 'the ledger starts with one task');
  const seed = path.join(box.root, 'push-seed');
  git(box.root, 'clone', '-q', p.remote, seed);
  git(seed, 'checkout', '-q', '-b', 'hb/backlog', 'origin/hb/backlog');
  writeFile(path.join(seed, 'tasks/shop-2.md'), '---\nid: DH-2\ntitle: New\nstatus: IDEA\n---\n\n# New\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'new task');
  git(seed, 'push', '-q', 'origin', 'hb/backlog');
  const second = await firstRun(async () => 6607);
  assert.ok(second.includes('DH-2'), 'the second page fetches the new ledger commit');
});

test('readProject is the native selected-project read of the private ledger', () => {
  const box = boxFor('read');
  const dir = install(shopFixture(), { name: 'shop' });
  const read = readProject(dir);
  assert.match(read.ledger, /^[0-9a-f]{40}$/);
  assert.ok(Array.isArray(read.needsYou));
});

test('hb help ui prints the repeated --project usage', () => {
  const result = spawnSync(process.execPath, [CLI, 'help', 'ui'], { cwd: TEST_TMP, encoding: 'utf8', env: { ...process.env }, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^usage: hb ui \[--project <dir>\]\.\.\. \[--port <n>\] \[--legacy-console\] \| hb ui inspect <address> \[--port <n>\] \[--out <dir>\] \[--tap <selector>\] \[--json\]$/m);
  assert.match(result.stdout, /^ {2}ui \[--project <dir>\]\.\.\. \[--port <n>\] \[--legacy-console\] {2,}open one page/m);
  assert.match(result.stdout, /^ {2}ui inspect <address> \[--port <n>\] \[--out <dir>\] \[--tap <selector>\] \[--json\]$/m);
  assert.match(result.stdout, /example: hb ui --project \S+ --project \S+/);
});

test('the navigation names the Improvements view last, with Help in the footer, for every project', async (t) => {
  const box = boxFor('nav-improvements');
  const a = install(shopFixture(), { name: 'shop' });
  const b = install(labFixture(), { name: 'lab' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const page = await readAt(new URL('/p/lab/improvements', url).toString());
  // DH-1259: Improvements is the last nav entry; Help is linked from the sidebar footer.
  assert.match(page, /<a class="section-link on" href="\/p\/lab\/improvements">[\s\S]*?Improvements<\/a>\s*<\/nav>[\s\S]*<a class="foot-link" href="\/p\/lab\/help">/, 'Improvements closes the nav, is current, and Help sits in the footer');
  assert.match(page, /<option value="\/p\/lab\/improvements" selected>/, 'the switcher keeps the Improvements view');
  assert.equal((await fetch(new URL('/p/lab/improvements/run/..%2Fx', url))).status, 404, 'a run id is one plain segment');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1259: the shell follows the owner's mockups: brand, project switcher, nav order, footer and the top bar with counters.
const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const section = (body, re, what) => { const found = re.exec(body); assert.ok(found, `the page has ${what}`); return found[1]; };

test('the sidebar nav puts Workflows after Overview and before Tasks, with Tasks current, no Board or Backlog, Overview a link, and Help in the footer', async (t) => {
  const box = boxFor('nav-order');
  const dir = install(shopFixture(), { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const body = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  const nav = section(body, /<nav class="sections"[^>]*>([\s\S]*?)<\/nav>/, 'a nav');
  const entries = [...nav.matchAll(/<(a|span) class="section-link([^"]*)"[^>]*>([\s\S]*?)<\/\1>/g)].map(([, tag, cls, inner]) => ({ tag, on: / on\b/.test(cls), label: textOf(inner) }));
  // DH-1440: Board and Backlog folded into Tasks; DH-1442 folds Connections into it too.
  assert.deepEqual(entries.map((e) => e.label), ['Overview', 'Workflows', 'Tasks', 'Documents', 'Decisions', 'Metrics', 'Setup', 'Improvements'], 'the nav shows the live views first after Overview');
  assert.deepEqual(entries.filter((e) => e.on).map((e) => e.label), ['Tasks'], 'Tasks is the current entry');
  assert.deepEqual(entries.filter((e) => e.tag !== 'a').map((e) => e.label), [], 'every entry is a link');
  assert.match(nav, /<a class="section-link" href="\/p\/shop\/overview">/, 'Overview links its own view (DH-1284)');
  assert.match(nav, /<a class="section-link on" href="\/p\/shop\/tasks">/, 'Tasks links its own view');
  assert.ok(!/href="\/p\/shop\/(?:board|backlog)"/.test(nav), 'no Board or Backlog link');
  // DH-1844: the trail names only the project, as the page title names the view, and opens the project's Overview.
  assert.equal(textOf(section(body, /<p class="breadcrumb">([\s\S]*?)<\/p>/, 'a breadcrumb')), 'shop', 'the breadcrumb names the project');
  assert.match(body, /<p class="breadcrumb"><a href="\/p\/shop\/overview">shop<\/a>/, 'and its project link opens the Overview');
  // DH-1440: the old Board and Backlog addresses answer 302 to Tasks, keeping ?done=all and the Backlog's ?task=.
  for (const [from, to] of [['/p/shop/board?done=all', '/p/shop/tasks?layout=board&done=all'], ['/p/shop/backlog?task=DH-4', '/p/shop/tasks?task=DH-4'],
    ['/p/shop/board', '/p/shop/tasks?layout=board'], ['/p/shop/board?task=DH-4', '/p/shop/tasks?layout=board'], ['/p/shop/backlog?done=all&task=a%20b%26c', '/p/shop/tasks?done=all&task=a%20b%26c']]) {
    const res = await fetch(new URL(from, url), { redirect: 'manual' });
    assert.equal(res.status, 302, `${from} redirects`);
    assert.equal(res.headers.get('location'), to, `${from} redirects to ${to}`);
  }
  // DH-1442: Connections folded into the Tasks Links layout; its old address answers 302 there, with its filters mapped.
  assert.ok(!/href="\/p\/shop\/connections"/.test(nav) && !/<\/svg> Connections</.test(nav), 'no Connections entry');
  for (const [from, to] of [['/p/shop/connections', '/p/shop/tasks?links=1'], ['/p/shop/connections?show=all', '/p/shop/tasks?links=1&done=all'],
    ['/p/shop/connections?focus=DH-4', '/p/shop/tasks?links=1&task=DH-4']]) {
    const res = await fetch(new URL(from, url), { redirect: 'manual' });
    assert.equal(res.status, 302, `${from} redirects`);
    assert.equal(res.headers.get('location'), to, `${from} redirects to ${to}`);
  }
  assert.match(await readAt(new URL('/p/shop/tasks?links=1', url).toString()), /<svg class="conn-graph"[\s\S]*<a class="node" href="\/p\/shop\/tasks\?task=/, 'the Links layout draws the diagram');
  assert.ok(!nav.includes('Help'), 'Help is not in the nav');
  const foot = section(body, /<footer class="side-foot">([\s\S]*?)<\/footer>/, 'a sidebar footer');
  assert.ok(foot.includes(`127.0.0.1:${new URL(url).port}`), 'the footer names the page address');
  assert.match(foot, /<a class="foot-link" href="\/p\/shop\/help">[\s\S]*?Help<\/a>/, 'Help is linked in the footer');
  assert.match(foot, /Archon console/, 'the console link is in the footer');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1737: the shell is called in-process; no server is started.
test('with one project the switcher lists All projects first, selected only on /overview, and the console and board links say what they start and where they open', () => {
  const p = { key: 'shop', name: 'shop', menu: [] };
  const page = (view, all) => shell([p], p, view, '', { views: REGISTERED, pagePort: 1, running: 0, all });
  const options = (html) => [.../<select id="project-switcher"[^>]*>([\s\S]*?)<\/select>/.exec(html)[1].matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)].map((m) => [m[3], m[1], Boolean(m[2])]);
  assert.deepEqual(options(page('overview', true)), [['All projects', '/overview', true], ['shop', '/p/shop/overview', false]], 'on /overview All projects is first and selected');
  assert.deepEqual(options(page('tasks', false)), [['All projects', '/overview', false], ['shop', '/p/shop/tasks', true]], 'on /p/shop/tasks the project is selected');
  const html = page('tasks', false);
  const visible = (href) => [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].find((m) => m[1] === href)?.[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() ?? '';
  const cons = visible('/p/shop/open/console');
  assert.match(cons, /^Archon console\b/, cons);
  assert.ok(cons.includes('Starts') && cons.includes('new tab'), `the console link says it starts the console and opens a new tab: ${cons}`);
  const board = visible('/p/shop/open/board');
  assert.match(board, /^Backlog\.md\b/, board);
  assert.ok(board.includes('Starts') && board.includes('new tab'), `the board link says it starts the board and opens in a new tab: ${board}`);
});

test('the sidebar brand reads Hornbook with the embedded logo, and the labelled Project switcher names All projects and each project', async (t) => {
  const box = boxFor('brand');
  const a = install(shopFixture(), { name: 'shop' });
  const b = install(labFixture(), { name: 'lab' });
  const out1 = output();
  const signals1 = new EventEmitter();
  const run1 = startUi(t, [a], optionsFor(box, out1, { signals: signals1 }));
  const one = await readPage(await pageUrl(out1));
  assert.match(one, /<span class="brand"><img class="brand-mark" src="data:image\/png;base64,[A-Za-z0-9+/]+=*" alt=""[^>]*>Hornbook<\/span>/, 'the brand reads Hornbook beside its embedded logo');
  // DH-1859: beside the logo the only images are the view's own photo, in its two grades, from hb ui itself.
  const srcs = [...withoutBrand(one).matchAll(/\ssrc="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(srcs.length > 0 && srcs.every(credited), `the logo is no outside asset and every other image is a photo credits.json names: ${srcs}`);
  // DH-1271: one project has the mockup's labelled dropdown too, with its name only; DH-1737: All projects leads it.
  assert.equal((one.match(/<select id="project-switcher"/g) ?? []).length, 1, 'one project gives one switcher');
  assert.match(one, /<label class="project-switcher"><span>Project<\/span><select id="project-switcher"/, 'the switcher sits in a label reading Project');
  const single = section(one, /<select id="project-switcher"[^>]*>([\s\S]*?)<\/select>/, 'a switcher');
  assert.deepEqual([...single.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]), ['All projects', 'shop'], 'All projects, then the project name only');
  assert.ok(!one.includes('(rel-1)') && !one.includes('project-note'), 'no release and no chip');
  signals1.emit('SIGINT');
  assert.equal(await run1, 0);
  const out2 = output();
  const signals2 = new EventEmitter();
  const run2 = startUi(t, [a, b], optionsFor(box, out2, { signals: signals2 }));
  const two = await readPage(await pageUrl(out2));
  assert.equal((two.match(/<select id="project-switcher"/g) ?? []).length, 1, 'two projects give one switcher');
  const select = section(two, /<select id="project-switcher"[^>]*>([\s\S]*?)<\/select>/, 'a switcher');
  const options = [...select.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(([, attrs, label]) => ({ label, inactive: /\sdisabled/.test(attrs), value: /value="([^"]*)"/.exec(attrs)?.[1] }));
  assert.match(two, /<label class="project-switcher"><span>Project<\/span><select id="project-switcher"/, 'the switcher sits in a label reading Project');
  assert.deepEqual(options.map((o) => o.label), ['All projects', 'shop', 'lab'], 'the switcher lists All projects and each project by name, with no release');
  assert.deepEqual(options.filter((o) => o.inactive).map((o) => o.label), [], 'every option is active');
  assert.equal(options[0].value, '/overview', 'All projects opens the All projects Overview (DH-1284)');
  signals2.emit('SIGINT');
  assert.equal(await run2, 0);
});

// DH-1319: an unread running count is a dash whose title says why, not the words "running unknown". DH-1469: the count
// reads Archon's run list, so the reason names that list.
const unread = (why) => `<span class="counter running unread"><span class="dash" title="Active runs are not counted: Archon&#39;s run list cannot be read (${why}). The next page load asks again">—</span> runs</span>`;
// DH-1604: a project's pages count that project, its run list only; All projects counts every named project.
test('the top bar shows the breadcrumb and the need-you and running counters of the project in view, or of every named project on All projects', async (t) => {
  const box = boxFor('topbar');
  const a = install(backlogFixture(), { name: 'shop', pin: '0.17.1' });
  const b = install(labFixture(), { name: 'lab', pin: '0.17.1' });
  const [ra, rb] = [fs.realpathSync(a), fs.realpathSync(b)];
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: ra }, { id: 'cb2', name: 'o/lab', default_cwd: rb }] });
  t.after(() => stub.close());
  const [cb1, cb2] = stub.codebases;
  const listed = [];
  for (const [id, status, origin, codebase] of [['run-0001-shop', 'running', ra, cb1], ['run-0002-shop', 'completed', ra, cb1], ['run-0003-lab', 'queued', rb, cb2]]) {
    listed.push(runObject({ id, status, origin, codebase }));
    stub.runs.set(id, { run: listed.at(-1), events: [] });
  }
  // DH-1469: the counter reads Archon's run list, one read per project.
  const lists = [];
  const runList = async (dir) => { lists.push(dir); return { runs: listed }; };
  const [shopNeeds, labNeeds] = [readProject(a).needsYou.length, readProject(b).needsYou.length];
  const needYou = shopNeeds + labNeeds;
  assert.ok(shopNeeds > 0, 'the fixtures hold Needs you items');
  const out = output();
  const signals = new EventEmitter();
  const live = async (port) => (port === stub.port ? { version: '0.17.1' } : null);
  const run = startUi(t, [a, b], optionsFor(box, out, { signals, consolePort: async () => stub.port, extra: { health: live, countMs: 30000, runList } }));
  const url = await readyUrl(out); // DH-1578: the counters come from the start reports
  await openConsole(url);
  const board = await readAt(new URL('/p/shop/tasks?layout=board', url).toString());
  const bar = section(board, /<header class="topbar">([\s\S]*?)<\/header>/, 'a top bar');
  assert.equal(textOf(section(bar, /<p class="breadcrumb">([\s\S]*?)<\/p>/, 'a breadcrumb')), 'shop');
  assert.ok(bar.includes(`<span class="counter amber">${shopNeeds} need you</span>`), 'need you counts the project in view, in amber');
  assert.ok(bar.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), 'running counts the active runs of the project in view');
  assert.equal(lists.length, 1, 'the page reads only its project\'s run list');
  const lab = await readAt(new URL('/p/lab/tasks', url).toString());
  assert.ok(lab.includes(`<span class="counter${labNeeds > 0 ? ' amber' : ''}">${labNeeds} need you</span>`), 'the other project counts its own, amber only above 0 (DH-1737)');
  assert.ok(lab.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), 'a queued run counts as running');
  assert.equal(lists.length, 2, 'one run-list read per project');
  const workflows = await readAt(new URL('/p/lab/workflows', url).toString());
  assert.equal(textOf(section(workflows, /<p class="breadcrumb">([\s\S]*?)<\/p>/, 'a breadcrumb')), 'lab');
  assert.ok(workflows.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), 'the counter is the same on every view of the project');
  const every = await readAt(new URL('/overview', url).toString());
  assert.ok(every.includes(`<span class="counter amber">${needYou} need you</span>`), 'All projects counts every named project');
  assert.ok(every.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span>'), 'and the active runs of every named project');
  assert.equal(lists.length, 2, 'the counter reads are reused by the next page loads');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  const outDown = output();
  const signalsDown = new EventEmitter();
  const runDown = startUi(t, [a, b], optionsFor(box, outDown, { signals: signalsDown, consolePort: async () => stub.port, extra: { health: async () => null, runList } }));
  const downUrl = await pageUrl(outDown);
  // DH-1335: the console is started from its route and never answers.
  assert.match(await readAt(new URL('/p/shop/open/console', downUrl).toString()), /Starting the Archon console/);
  const down = await readPage(downUrl);
  assert.match(down, /<header class="topbar">/, 'the page still serves');
  assert.ok(down.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span>'), 'a console that does not answer leaves the count from the run list');
  assert.ok(down.includes(`<span class="counter amber">${needYou} need you</span>`), 'need you stays');
  signalsDown.emit('SIGINT');
  assert.equal(await runDown, 0);
});

// DH-1285: a counting task-script reader the page takes as its `taskRead` option. It runs the project's installed script
// the way the page does, passing the page's stop signal on, and records each argument list it is asked for.
function countingReader() {
  const calls = [];
  return { calls, run: runScript, read: (project, args, opts) => { calls.push(args.join(' ')); return runScript(project, args, opts); } };
}
const START_READS = /^hb: ui start reads done/;
const count = (calls, args) => calls.filter((c) => c === args).length;

test('DH-1285: once the start reads are done, every view and a second task page answer without a task-script read', async (t) => {
  const box = boxFor('reads');
  const dir = install(backlogFixture(), { name: 'shop' });
  const reader = countingReader();
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { taskRead: reader.read } }));
  const url = await pageUrl(out);
  await until(() => out.said.some((l) => START_READS.test(l)), 'the start reads', 30000);
  const ledger = readProject(dir).ledger;
  const pin = `--ref ${ledger} --no-fetch`;
  for (const args of [`list ${pin}`, `list --all ${pin}`, `optimise list ${pin}`, `decision list ${pin}`]) {
    assert.equal(count(reader.calls, args), 1, `the start reads ran ${args} once`);
  }
  assert.equal(new Set(reader.calls).size, reader.calls.length, 'no address is read twice');
  const started = reader.calls.length;
  const views = ['backlog', 'board', 'improvements', 'decisions'];
  for (const view of views) assert.ok((await readAt(new URL(`/p/shop/${view}`, url).toString())).length > 0);
  assert.deepEqual(reader.calls.slice(started), [], 'the first request of each view makes no read');
  await readAt(new URL('/p/shop/task/DH-1', url).toString());
  const opened = reader.calls.length;
  for (const view of [...views, 'task/DH-1']) await readAt(new URL(`/p/shop/${view}`, url).toString());
  assert.deepEqual(reader.calls.slice(opened), [], 'a second request of each view and of a task page makes no read');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('DH-1285: a request during a pending start read waits for that read and never starts a second one', async (t) => {
  const box = boxFor('pending');
  const dir = install(shopFixture(), { name: 'shop' });
  const reader = countingReader();
  const held = [];
  const taskRead = (project, args, opts) => {
    if (args[0] !== 'list' || args[1] !== '--ref') return reader.read(project, args, opts);
    reader.calls.push(args.join(' '));
    return new Promise((resolve, reject) => { held.push(() => reader.run(project, args, opts).then(resolve, reject)); });
  };
  // The handler takes the clock once per request before it routes, so a clock read after the URL marks an arrived request.
  let ticks = 0;
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { taskRead, now: () => { ticks += 1; return new Date(); } } }));
  const url = await pageUrl(out);
  await until(() => held.length === 1, 'the held start read', 30000);
  const before = ticks;
  const page = fetch(new URL('/p/shop/tasks?layout=board', url));
  await until(() => ticks > before, 'the request to reach the page');
  assert.ok(!out.said.some((l) => START_READS.test(l)), 'the start reads are still running');
  held[0]();
  const res = await page;
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('/p/shop/tasks?task=DH-1'), 'the waiting request answers from the read it waited for');
  const list = reader.calls.filter((c) => c.startsWith('list --ref '));
  assert.equal(list.length, 1, 'the list read was made once');
  assert.equal(held.length, 1, 'the request started no second read');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('DH-1285: the Tasks Links layout answers from the kept list --all read and never reads it again', async (t) => {
  const box = boxFor('connections');
  const dir = install(shopFixture(), { name: 'shop' });
  const reader = countingReader();
  // The kept read carries a marker title, so a Links page drawn from any other read lacks it.
  const taskRead = (project, args, opts) => reader.read(project, args, opts).then((answer) => (args[1] === '--all'
    ? { ...answer, tasks: answer.tasks.map((row) => ({ ...row, title: `Kept-Read-Marker ${row.title}` })) } : answer));
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { taskRead } }));
  const url = await pageUrl(out);
  await until(() => out.said.some((l) => START_READS.test(l)), 'the start reads', 30000);
  const started = reader.calls.length;
  for (let i = 0; i < 2; i += 1) {
    assert.ok((await readAt(new URL('/p/shop/tasks?links=1', url).toString())).includes('Kept-Read-Marker'), 'the Links layout draws the kept read');
  }
  assert.deepEqual(reader.calls.slice(started), [], 'the Links layout makes no read of its own');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('DH-1285: a failed read is not kept, so the next request reads again, and a good one is kept', async () => {
  const dir = install(shopFixture(), { name: 'shop' });
  let runs = 0;
  const read = pageReader(async () => { runs += 1; if (runs === 1) throw new Error('first read fails'); return { runs }; });
  const project = { dir };
  await assert.rejects(read(project, ['list']), /first read fails/);
  assert.deepEqual(await read(project, ['list']), { runs: 2 }, 'the failed read was dropped');
  assert.deepEqual(await read(project, ['list']), { runs: 2 }, 'the good read is kept');
});

// DH-1399: the local ledger tip of a fixture project, the ref the page's default tip read follows.
const localTip = (dir) => git(dir, 'rev-parse', 'refs/remotes/origin/hb/backlog');
const NEW_REVISION = /^hb: ui: shop now reads ledger revision /;

test('DH-1399: a task newer than the page\'s ledger revision answers a notice that reloads itself, never a blank 404', async (t) => {
  const box = boxFor('newer');
  const dir = install(shopFixture(), { name: 'shop' });
  const pinned = localTip(dir);
  let tipNow = pinned;
  const out = output();
  const signals = new EventEmitter();
  // No tick runs during the test: only the task route reads the tip, on demand.
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { ledgerTip: () => tipNow, refreshMs: 3600000 } }));
  // DH-2764: the page starts no refresh while its start reads run, and nothing here would ask again.
  const url = await readyUrl(out);
  const same = await fetch(new URL('/p/shop/task/DH-2', url));
  assert.equal(same.status, 404, 'with the tip at the pinned revision a missing task stays 404');
  assert.match(await same.text(), /hb ui cannot find task DH-2\./);
  task(dir, ['new', 'Newer-Task-Marker'], { as: 'claude:coord' });
  tipNow = localTip(dir);
  assert.notEqual(tipNow, pinned, 'the new task moved the local ledger tip');
  const newer = await fetch(new URL('/p/shop/task/DH-2', url));
  assert.equal(newer.status, 200, 'a task newer than the page is not a 404');
  const body = await newer.text();
  assert.match(body, /DH-2 is newer than the page's ledger revision/);
  assert.ok(body.includes('<meta http-equiv="refresh" content="5">'), 'the notice reloads itself');
  assert.ok(body.includes('/p/shop/tasks?task=DH-1'), 'the task list is still shown');
  await until(() => out.said.some((l) => NEW_REVISION.test(l)), 'the refresh the task route started', 30000);
  assert.ok((await readAt(new URL('/p/shop/task/DH-2', url).toString())).includes('Newer-Task-Marker'), 'the reload shows the new task');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1399: a page whose ledger tip the test moves. The refresh tick is a mocked interval, so each tick runs when the test
// ticks it and none fires on its own.
const REFRESH_MS = 50;
const swapped = (out) => out.said.some((l) => NEW_REVISION.test(l));
const revisionToggle = (ledger) => `Read at ledger revision ${ledger.slice(0, 12)}.`;
async function followingPage(t, name, { taskRead = runScript, views = [], extra = {} } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const box = boxFor(name);
  const dir = install(shopFixture(), { name: 'shop' });
  const pinned = localTip(dir);
  const tip = { now: pinned, calls: 0 };
  const out = output();
  const signals = new EventEmitter();
  const ledgerTipRead = () => { tip.calls += 1; return tip.now; };
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { taskRead, views, refreshMs: REFRESH_MS, ledgerTip: ledgerTipRead, ...extra } }));
  const url = await pageUrl(out);
  await until(() => out.said.some((l) => START_READS.test(l)), 'the start reads', 30000);
  return {
    pinned, tip, out, url, dir, signals, run,
    // A new task moves the local ledger tip past the page's revision.
    moveOn: () => { task(dir, ['new', 'Newer-Task-Marker'], { as: 'claude:coord' }); tip.now = localTip(dir); return tip.now; },
    tick: () => t.mock.timers.tick(REFRESH_MS),
    page: (view) => readAt(new URL(`/p/shop/${view}`, url).toString()),
    stop: async () => { signals.emit('SIGINT'); assert.equal(await run, 0); },
  };
}

for (const action of ['SIGTERM', 'restart', 'restart after adoption']) {
  test(`DH-2020: ${action} ends a stuck ledger refresh and all page workers`, { timeout: 30000 }, async (t) => {
    const children = [];
    let hold = false;
    let pending;
    const taskRead = (project, args, { signal } = {}) => {
      if (hold && args[0] === 'report') pending = { signal };
      return runScript(project, args, {
        // Exercise explicit worker shutdown too, even if a worker ignores cancellation.
        signal: hold && action === 'restart' ? undefined : signal,
        fork: (file, args, options) => {
          const child = fork(file, args, { ...options, windowsHide: true });
          children.push(child);
          const send = child.send.bind(child);
          child.send = (message, callback) => {
            if (hold && message.args[0] === 'report') return true;
            return send(message, callback);
          };
          return child;
        },
      });
    };
    const assertWorkersExited = () => {
      for (const child of children) assert.ok(child.exitCode !== null || child.signalCode !== null);
    };
    let restarts = 0;
    const restart = {
      execPath: process.execPath, execArgv: [], entry: CLI,
      execve() {
        // A real execve never returns to finish cleaning up the old page.
        assertWorkersExited();
        restarts += 1;
      },
    };
    const cleanup = () => { for (const child of children) child.kill(); };
    t.signal.addEventListener('abort', cleanup, { once: true });
    const p = await followingPage(t, 'stuck', { taskRead, extra: { restart } });
    try {
      if (action === 'restart after adoption') {
        p.moveOn();
        p.tick();
        await until(() => swapped(p.out), 'the second worker to take over', 30000);
      }
      const token = /data-stop-token="([^"]+)"/.exec(await p.page('tasks'))[1];
      assert.ok(fs.existsSync(pageRecordPath(p.dir)));
      hold = true;
      p.moveOn();
      p.tick();
      await until(() => pending, 'the refresh report');
      if (action === 'SIGTERM') p.signals.emit('SIGTERM');
      else {
        const res = await rawRequest(new URL('/hb-ui/restart', p.url), {
          method: 'POST', headers: { origin: new URL(p.url).origin, 'x-hb-restart-token': token },
        });
        assert.equal(res.status, 202);
      }
      assert.equal(await p.run, 0);
      assert.ok(pending.signal?.aborted);
      assert.equal(fs.existsSync(pageRecordPath(p.dir)), false);
      assert.equal(restarts, action === 'SIGTERM' ? 0 : 1);
      assert.ok(children.length >= (action === 'restart after adoption' ? 3 : 2));
      assertWorkersExited();
    } finally {
      t.signal.removeEventListener('abort', cleanup);
      cleanup();
    }
  });
}

test('DH-1399: one tick after the ledger tip moves, Tasks lists the task added at the new revision', async (t) => {
  const reader = countingReader();
  const p = await followingPage(t, 'follow', { taskRead: reader.read });
  const before = await p.page('tasks');
  assert.ok(!before.includes('Newer-Task-Marker') && before.includes(revisionToggle(p.pinned)), 'the page starts on the pinned revision');
  const fresh = p.moveOn();
  p.tick();
  await until(() => swapped(p.out), 'the refresh of the new revision', 30000);
  const after = await p.page('tasks');
  assert.ok(after.includes('Newer-Task-Marker'), 'Tasks lists the task added at the new revision');
  assert.ok(after.includes(revisionToggle(fresh)), 'its Ledger toggle names the new revision');
  assert.equal(count(reader.calls, `list --ref ${fresh} --no-fetch`), 1, 'the new revision\'s list was read once, in the background');
  await p.stop();
});

test('DH-1399: while the new revision is read the old one answers at once, a request in flight ends on the old one, and the swap drops the old reads', async (t) => {
  let fresh = null;
  let holding = true;
  let pendingNew = 0;
  const held = [];
  const taskRead = (project, args, opts) => {
    if (!fresh || !args.includes(fresh)) return runScript(project, args, opts);
    pendingNew += 1;
    const start = () => runScript(project, args, opts);
    return (holding ? new Promise((resolve) => held.push(resolve)).then(start) : start()).finally(() => { pendingNew -= 1; });
  };
  // A view that records the page's project and holds its request until the test opens the gate: it reads the ledger
  // before and after the wait and answers from the task list of the revision it ends on.
  let project = null;
  let arrived = false;
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const probe = {
    id: 'probe', label: 'Probe', icon: '<svg></svg>', help: 'Probe.', load: (p) => { project = p; },
    route: async ({ project: p, parts, read }) => {
      if (parts[2] !== 'probe') return null;
      const before = p.ledger;
      arrived = true;
      await gate;
      const list = await read(p, listArgs(p));
      return `<p id="probe">${before} ${p.ledger} ${list.tasks.map((row) => row.id).join(',')}</p>`;
    },
  };
  const p = await followingPage(t, 'swap', { taskRead, views: [probe] });
  fresh = p.moveOn();
  p.tick();
  await until(() => held.length > 0, 'the held reads of the new revision', 30000);
  const during = await p.page('tasks');
  assert.ok(!during.includes('Newer-Task-Marker') && during.includes(revisionToggle(p.pinned)), 'the old revision answers while the new one is read');
  const inFlight = fetch(new URL('/p/shop/probe', p.url));
  await until(() => arrived, 'the request held in flight');
  holding = false;
  for (const go of held.splice(0)) go();
  await until(() => pendingNew === 0, 'the new revision\'s reads', 30000);
  assert.ok(!swapped(p.out), 'no swap while a request is in flight');
  open();
  const res = await inFlight;
  assert.equal(res.status, 200);
  assert.equal((await res.text()).match(/<p id="probe">([^<]*)<\/p>/)?.[1], `${p.pinned} ${p.pinned} DH-1`, 'the request in flight is answered wholly from the old revision');
  await until(() => swapped(p.out), 'the swap after the request', 30000);
  const after = await p.page('tasks');
  assert.ok(after.includes('Newer-Task-Marker') && after.includes(revisionToggle(fresh)), 'the next request is answered from the new revision');
  assert.deepEqual([...project.reads.keys()].filter((args) => args.includes(p.pinned)), [], 'no kept read names the old ledger');
  await p.stop();
});

test('DH-1439: a request that never finishes delays a swap at most idleMs, and the next tick still swaps in the next revision', async (t) => {
  // A view whose request stays open until the test opens the gate at the end, so the page can stop.
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  t.after(() => open());
  let arrived = false;
  const probe = {
    id: 'probe', label: 'Probe', icon: '<svg></svg>', help: 'Probe.',
    route: async ({ parts }) => {
      if (parts[2] !== 'probe') return null;
      arrived = true;
      await gate;
      return '<p id="probe">done</p>';
    },
  };
  const p = await followingPage(t, 'hung', { views: [probe], extra: { idleMs: 200 } });
  const hung = fetch(new URL('/p/shop/probe', p.url));
  await until(() => arrived, 'the hung request');
  const swaps = () => p.out.said.filter((l) => NEW_REVISION.test(l)).length;
  const first = p.moveOn();
  p.tick();
  await until(() => swaps() === 1, 'the swap after idleMs with a request still open', 10000);
  assert.ok((await p.page('backlog')).includes(revisionToggle(first)), 'the page swapped to the new revision');
  const second = p.moveOn();
  p.tick();
  await until(() => swaps() === 2, 'the next tick\'s swap after the hung request', 30000);
  assert.ok((await p.page('backlog')).includes(revisionToggle(second)), 'the page swapped to the second new revision');
  open();
  assert.equal((await hung).status, 200, 'the hung request was still open and ends when its gate opens');
  await p.stop();
});

test('DH-1399: a refresh whose report read fails keeps the old views, the next tick swaps in the new revision, and a stopped page ticks no more', async (t) => {
  let reports = 0;
  const taskRead = (project, args, opts) => {
    if (args[0] !== 'report') return runScript(project, args, opts);
    reports += 1;
    return reports === 1 ? Promise.reject(new Error('Report-Read-Fails')) : runScript(project, args, opts);
  };
  const p = await followingPage(t, 'retry', { taskRead });
  const fresh = p.moveOn();
  p.tick();
  await until(() => reports === 1, 'the failing report read');
  const kept = await p.page('tasks');
  assert.ok(!kept.includes('Newer-Task-Marker') && kept.includes(revisionToggle(p.pinned)), 'a failed refresh keeps the old views answering');
  assert.ok(!swapped(p.out));
  p.tick();
  await until(() => swapped(p.out), 'the next tick\'s refresh', 30000);
  assert.equal(reports, 2, 'the next tick read the report again');
  assert.ok((await p.page('tasks')).includes(revisionToggle(fresh)), 'the next tick swapped in the new revision');
  await p.stop();
  const calls = p.tip.calls;
  p.tick();
  p.tick();
  assert.equal(p.tip.calls, calls, 'no tick fires after the page stops: its interval is cleared');
});

test('DH-1399: the default ledger tip read lists the refs afresh, so a ref another process moves is seen', () => {
  const dir = install(shopFixture(), { name: 'shop' });
  const first = ledgerTip({ dir });
  assert.equal(first, localTip(dir));
  const parent = git(dir, 'rev-parse', `${first}~1`);
  git(dir, 'update-ref', 'refs/remotes/origin/hb/backlog', parent);
  assert.equal(ledgerTip({ dir }), parent, 'the second read returns the moved ref, not the cached first tip');
});

// DH-1271: the counter's read is never reused when it failed, and says so when it cannot read. DH-1469: it reads Archon's
// run list, bounded by countMs; a late answer is kept for the next page load.
async function counterPage(t, name, { list, countMs = 3000 }) {
  const box = boxFor(name);
  const dir = install(shopFixture(), { name: 'shop', pin: '0.17.1' });
  const checkout = fs.realpathSync(dir);
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, extra: { countMs, runList: () => list(runObject({ id: 'run-0001-shop', status: 'running', origin: checkout, codebase: { id: 'cb1' } })) } }));
  const url = await pageUrl(out);
  const bar = async () => section(await readAt(new URL('/p/shop/tasks?layout=board', url).toString()), /<header class="topbar">([\s\S]*?)<\/header>/, 'a top bar');
  const stop = async () => { signals.emit('SIGINT'); assert.equal(await run, 0); };
  return { bar, stop };
}

test('a run list slower than the bound gives a dash, and its late answer counts on the next page load without a second read', async (t) => {
  let calls = 0, answer;
  const { bar, stop } = await counterPage(t, 'slow-count', { countMs: 50, list: (x) => { calls++; return new Promise((resolve) => { answer = () => resolve({ runs: [x] }); }); } });
  const first = await bar();
  assert.ok(first.includes(unread('Archon&#39;s run list gave no answer within 0.05 seconds')), first);
  answer();
  const second = await bar();
  assert.ok(second.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), `the late answer is counted: ${second}`);
  assert.equal(calls, 1, 'the late answer was not asked for again');
  await stop();
});

test('a run list that cannot be read shows a running dash that says why on hover, and the next page load counts once it answers', async (t) => {
  let fail = true;
  const { bar, stop } = await counterPage(t, 'silent-count', { list: async (x) => { if (fail) throw new Error('archon exited 1'); return { runs: [x] }; } });
  const first = await bar();
  assert.ok(!first.replace(/<[^>]*>/g, '').includes('running unknown'), `the top bar's text has no "running unknown": ${first}`);
  assert.ok(first.includes(unread('archon exited 1')), `an unread list is a dash counter with its reason in the title: ${first}`);
  fail = false;
  const second = await bar();
  assert.ok(second.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), `an unread count is not reused: ${second}`);
  await stop();
});
