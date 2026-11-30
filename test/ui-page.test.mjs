// DH-1226: one read-only page with a shared shell, project selection, stable project-local links and the native Backlog.
// Fixtures are real harness projects whose installed backlog script reads their own ledger; the console is a fake child
// process and its health answer is injected. No network, no browser and no real Archon or npm registry.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { advance, git, makeReady, refine, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { stateName, statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { openUi, readProject } from '../src/ui.mjs';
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

function boxFor(name) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `ui-page-${name}-`));
  return { root };
}

// A verified installed script and an active release, so the page can run and check it. The ledger file hashes every
// installed file, as hb apply does.
function install(project, { name = 'shop', ui, release = 'rel-1', pin = '0.14.0' } = {}) {
  const dir = project.project ?? project;
  const state = stateName(dir);
  if (ui === undefined) fs.rmSync(path.join(dir, 'harness.json'), { force: true });
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0', ...(ui === undefined ? {} : { ui }) });
  writeJson(statePath(dir, 'active.json'), { release, content: `${release}-content`, history: [] });
  writeJson(statePath(dir, 'releases', release, 'release.json'), { id: release, tools: { archon: archonTool(pin) } });
  writeFile(toolPath('archon', archonTool(pin)), 'fake archon');
  const files = {};
  for (const rel of walk(statePath(dir, 'bin'))) files[`${state}/bin/${rel}`] = hashFile(path.join(statePath(dir, 'bin'), rel));
  writeJson(statePath(dir, 'ledger.json'), { files, preexisting: {}, reused: {} });
  return dir;
}

function output() { const said = [], noted = []; return { said, noted, say: (l) => said.push(l), note: (l) => noted.push(l) }; }

function fakeConsole() {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 70000 + calls.length;
    calls.push({ cmd, args, opts, child });
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  return { calls, spawn };
}

function fakeEnd(ended) {
  return (child) => {
    ended.push(child);
    child.emit('exit', null);
    child.emit('close', 0);
    return Promise.resolve();
  };
}

function optionsFor(box, out, { signals, ended = [], cons = fakeConsole(), extra = {}, consolePort = async () => 6600 } = {}) {
  const health = extra.health ?? (async (port) => (port === (await consolePort()) ? { version: '0.14.0' } : null));
  return {
    port: 0, cwd: box.root, health, consoleSpawn: cons.spawn, endImpl: fakeEnd(ended), signals,
    consoleEnv: {}, archonHome: path.join(box.root, 'archon-home'), consolePort,
    say: out.say, note: out.note, consoleWaitMs: 20, pollMs: 5, ...extra,
  };
}

function startUi(t, named, options) {
  const promise = openUi(named, options);
  promise.catch(() => {});
  t.after(() => options.signals.emit('SIGTERM'));
  return promise;
}

async function until(condition, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function pageUrl(out) {
  await until(() => out.said.some((l) => l.startsWith('hb: ui: ')), 'the page URL');
  return out.said.find((l) => l.startsWith('hb: ui: ')).slice('hb: ui: '.length);
}

// Reads the page over loopback the way a browser would; redirects are followed.
async function readPage(url) {
  const res = await fetch(url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  return res.text();
}

async function readAt(url) {
  return readPage(new URL(url).toString());
}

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

test('one project opens on its Backlog with no switcher, on 127.0.0.1, and reads it without changing anything', async (t) => {
  const box = boxFor('one');
  const p = shopFixture();
  const dir = install(p, { name: 'shop' });
  const out = output();
  const signals = new EventEmitter();
  const ended = [];
  const cons = fakeConsole();
  const remoteBefore = git(p.remote, 'rev-parse', 'hb/backlog');
  const run = startUi(t, [dir], optionsFor(box, out, { signals, ended, cons }));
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
  const body = await readPage(url);
  assert.match(body, /<h1>shop <span class="badge">rel-1<\/span><\/h1>/, 'the page opens on the project Backlog');
  assert.ok(!body.includes('id="project-switcher"'), 'one project has no switcher');
  assert.ok(body.includes('/p/shop/task/DH-1'), 'the task card links its stable address');
  assert.ok(body.includes('http://127.0.0.1:6600/'), 'the Archon console is linked');
  assert.ok(!body.includes('<iframe'), 'the console and the backlog are not embedded');
  assert.match(body, /design adapted from[\s\S]*Backlog\.md/i, 'the reused design carries its notice in the page source');
  assert.match(body, /MIT License/i);
  for (const found of linkTargets(body)) assert.match(found, /^(?:\/|http:\/\/127\.0\.0\.1:\d+\/$|#)/, `every link is local or loopback: ${found}`);
  assert.equal(git(dir, 'status', '--porcelain', '--', 'backlog'), '', 'the page does not change the backlog checkout');
  assert.equal(git(p.remote, 'rev-parse', 'hb/backlog'), remoteBefore, 'the page does not move the remote ledger');
  assert.ok(!fs.existsSync(path.join(dir, 'backlog', 'unrelated-write')), 'nothing is written into the backlog checkout');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.ok(ended.includes(cons.calls[0].child), 'the console this command started was ended');
  assert.equal(fs.existsSync(statePath(dir, 'ui-page.json')), false, 'the page start record goes when the command stops');
});

test('two projects show one switcher that moves every view to the chosen project', async (t) => {
  const box = boxFor('two');
  const a = install(shopFixture(), { name: 'shop & <b>' });
  const b = install(labFixture(), { name: 'lab' });
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [a, b], optionsFor(box, out, { signals }));
  const url = await pageUrl(out);
  const first = await readPage(url);
  assert.equal((first.match(/id="project-switcher"/g) ?? []).length, 1, 'two projects show exactly one switcher');
  assert.match(first, /<option value="\/p\/shop-b\/backlog" selected>shop &amp; &lt;b&gt; \(rel-1\)<\/option>/);
  assert.ok(first.includes('<option value="/p/lab/backlog">lab (rel-1)</option>'));
  assert.ok(!first.includes('<b>'), 'a manifest name is escaped');
  const help = await readAt(new URL('/p/lab/help', url).toString());
  assert.equal((help.match(/id="project-switcher"/g) ?? []).length, 1, 'the Help view keeps the switcher');
  assert.match(help, /<option value="\/p\/lab\/help" selected>lab \(rel-1\)<\/option>/, 'the switcher moves Help to its project');
  assert.match(help, /<option value="\/p\/shop-b\/help">shop &amp; &lt;b&gt; \(rel-1\)<\/option>/);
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
  const body = await readPage(url);
  assert.match(body, /<option value="\/p\/same-em\/backlog" selected>/);
  assert.match(body, /<option value="\/p\/same-em-2\/backlog">/);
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
  const url = await pageUrl(out);
  const body = await readPage(url);
  const needs = body.slice(body.indexOf('<section class="needs-you">'), body.indexOf('</section>', body.indexOf('<section class="needs-you">')));
  assert.ok(needs.includes('DH-2') && needs.includes('Acceptance'), 'the ACCEPTANCE task waits for acceptance');
  assert.ok(needs.includes('DH-3') && needs.includes('PO approval'), 'the refined task waits for PO approval');
  assert.ok(needs.includes('DH-4') && needs.includes('Decision') && needs.includes('Material-Question-Marker'), 'the material question names why it waits');
  assert.match(needs, /Decisions are made in chat/, 'the page says decisions happen in chat');
  const detail = await readAt(new URL('/p/shop/task/DH-1', url).toString());
  assert.ok(detail.includes('Detail-Description-Marker &lt;b&gt;bold&lt;/b&gt;'), 'the description is escaped');
  assert.ok(detail.includes('It works'), 'the acceptance criteria render');
  assert.ok(detail.includes('Open-Finding-Marker'), 'the open material finding renders');
  assert.ok(detail.includes('Code-Advice-Marker'), 'the code-review advice renders');
  assert.ok(detail.includes('grill') && detail.includes('review'), 'the receipt history renders');
  assert.match(detail, /<a class="stable-link" href="\/p\/shop\/task\/DH-1">\/p\/shop\/task\/DH-1<\/a>/, 'the detail links its stable address');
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
  const head = await rawRequest(new URL('/p/shop/backlog', url).toString(), { method: 'HEAD' });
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
  const body = await readPage(url);
  assert.ok(body.includes('Archon console unavailable'), 'a console that never answers is named unavailable');
  assert.ok(body.includes('/p/shop/task/DH-1'), 'the healthy project is served');
  const unreadable = await readAt(new URL('/p/lab/backlog', url).toString());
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
  const shop = await readAt(new URL('/p/shop/backlog', url).toString());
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
  const body = await readPage(url);
  assert.ok(body.includes('href="http://127.0.0.1:6601/"'), 'the recorded live console is linked');
  assert.equal(cons.calls.length, 0, 'a live recorded console is not started again');
  assert.ok(out.noted.some((l) => /restart-required .*running Archon 0\.13\.2, pinned 0\.14\.0; restart required/.test(l)), out.noted.join('\n'));
  signals.emit('SIGTERM');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [], 'a reused console is left running');
});

test('the console follows the selected engine home and the legacy flag opens the base home', async (t) => {
  const box = boxFor('engine');
  const dir = install(shopFixture(), { name: 'candidate', pin: '0.17.1' });
  const base = path.join(box.root, 'archon-home');
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const run = startUi(t, [dir], optionsFor(box, out, { signals, cons, consolePort: async () => 6604, extra: {
    archonHome: base, health: async (port) => (port === 6604 ? { version: '0.17.1' } : null),
  } }));
  await readPage(await pageUrl(out));
  assert.equal(cons.calls.length, 1);
  assert.equal(cons.calls[0].opts.env.ARCHON_HOME, path.join(base, 'hornbook-engines', '0.17.1'), 'the console points at the selected engine home');
  assert.ok(out.noted.some((l) => /hb ui --legacy-console/.test(l)), 'operators are told how to open the legacy console');
  signals.emit('SIGINT');
  assert.equal(await run, 0);

  const legacyBox = boxFor('legacy');
  const legacy = install(shopFixture(), { name: 'candidate', pin: '0.14.0' });
  const legacyOut = output();
  const legacySignals = new EventEmitter();
  const legacyCons = fakeConsole();
  const legacyRun = startUi(t, [legacy], optionsFor(legacyBox, legacyOut, { signals: legacySignals, cons: legacyCons, consolePort: async () => 6605, extra: {
    archonHome: base, legacyConsole: true, health: async (port) => (port === 6605 ? { version: '0.14.0' } : null),
  } }));
  await readPage(await pageUrl(legacyOut));
  assert.equal(legacyCons.calls[0].opts.env.ARCHON_HOME, base, '--legacy-console opens the base home');
  legacySignals.emit('SIGINT');
  assert.equal(await legacyRun, 0);
});

test('a newly fetched ledger commit appears on the next page', async (t) => {
  const box = boxFor('fresh');
  const p = shopFixture();
  const dir = install(p, { name: 'fresh' });
  const firstRun = async (consolePort) => {
    const out = output();
    const signals = new EventEmitter();
    const run = startUi(t, [dir], optionsFor(box, out, { signals, consolePort }));
    const body = await readPage(await pageUrl(out));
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
  assert.match(result.stdout, /^usage: hb ui \[--project <dir>\]\.\.\. \[--port <n>\] \[--legacy-console\]$/m);
  assert.match(result.stdout, /^ {2}ui \[--project <dir>\]\.\.\. \[--port <n>\] \[--legacy-console\] {2,}open one page/m);
  assert.match(result.stdout, /example: hb ui --project \S+ --project \S+/);
});
