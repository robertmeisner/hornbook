// DH-2936: anybody can make a 3D world for hb and share it. A project adds one from a folder or a git repository, its release takes the files, the
// panel serves them for that project only, and a maker needs no copy of hb's source. The world of these cases, test/fixtures/fun-world/, was made with
// docs/guide/ui-fun-worlds.md. The git repository is a folder of this test. No model and no network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { pathToFileURL } from 'node:url';
import { git } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, findFullBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { clock, project, serve } from './ui-fun-fixture.mjs';
import { buildRelease } from '../src/build.mjs';
import { addComponent, setComponent } from '../src/edit.mjs';
import { importHost } from '../src/host.mjs';
import { builderIdentity } from '../src/identity.mjs';
import { SHIPPED as TAKEN } from '../src/own-worlds.mjs';
import { install, readActive, releasePath } from '../src/project.mjs';
import { validateRelease } from '../src/validate.mjs';
import { choiceOf } from '../src/ui-assets/fun/world-choice.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), WORLD = path.join(import.meta.dirname, 'fixtures/fun-world'), BASE = '/hb-ui/fun/';
const SHIPPED = path.join(ROOT, 'components/fun-worlds');
const source = fs.readFileSync(path.join(WORLD, 'index.js'), 'utf8');
process.env.HB_HOME = path.join(TEST_TMP, 'home');

const worldsIn = (html) => JSON.parse(/<script type="application\/json" id="fun-worlds">(.*?)<\/script>/.exec(html)?.[1] ?? 'null');
const listed = (html) => [...(/<details class="fun-worlds"[\s\S]*?<\/details>/.exec(html)?.[0] ?? '').matchAll(/data-world="([^"]*)"/g)].map((m) => m[1]);
/** A path as it is written, and a Host of one's own: fetch would tidy up both. */
const raw = (url, target, host) => new Promise((ok, no) => { const { hostname, port } = new URL(url);
  http.get({ hostname, port, path: target, ...(host && { headers: { host } }) }, (res) => { let body = ''; res.on('data', (d) => { body += d; }).on('end', () => ok({ status: res.statusCode, body })); }).on('error', no); });
/** Copies the world of the cases to a folder; change: [from, to] in its index.js; files: what lies beside it, null for one that is taken away. */
function worldAt(folder, { change: [from, to] = ['', ''], files = {} } = {}) {
  fs.cpSync(WORLD, folder, { recursive: true });
  assert.ok(source.includes(from), `the world of the cases no longer holds: ${from}`);
  fs.writeFileSync(path.join(folder, 'index.js'), source.replace(from, () => to));
  for (const [name, bytes] of Object.entries(files)) if (bytes === null) fs.rmSync(path.join(folder, name)); else writeFile(path.join(folder, name), bytes);
  return folder;
}
const about = (name) => JSON.stringify({ name, about: `A world of the test called ${name}.` });
const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.\n';
function repository(name, fill) {
  const dir = path.join(TEST_TMP, name);
  fs.mkdirSync(dir, { recursive: true }); fill(dir); writeFile(path.join(dir, 'LICENSE'), MIT);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['maintenance.auto', 'false'], ['gc.auto', '0']]) git(dir, 'config', key, value);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'A world');
  return dir;
}
/** A project of the panel that can be built: the shipped policy and, unless `shipped` is left out, the worlds that come with hb, on or off. */
function shop(name, time, { shipped } = {}) {
  const p = project(name, time), file = path.join(p.dir, 'harness.json');
  writeJson(file, { name, version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' }, components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
    ...(shipped !== undefined && { 'fun-worlds': { kind: 'worlds', enabled: shipped, source: { type: 'local', path: SHIPPED } } }),
  } });
  p.build = () => { const m = readJson(file); m.version = m.version.replace(/\d+$/, (n) => Number(n) + 1); writeJson(file, m); return buildRelease(p.dir); };
  p.upgrade = async () => { const { dir } = await p.build(); install(p.dir, dir, { ignoreUnreadableRuns: true }); return dir; };
  p.add = (id, folder) => { fs.mkdirSync(path.join(p.dir, 'own'), { recursive: true }); addComponent(p.dir, id, 'worlds', { local: `./own/${folder}` }); return path.join(p.dir, 'own', folder); };
  return p;
}
/** hb as a person starts it, in a folder that is no project and holds no source of hb. */
function hb(args, cwd) {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const said = { out: '', err: '' };
  child.stdout.setEncoding('utf8').on('data', (text) => { said.out += text; }); child.stderr.setEncoding('utf8').on('data', (text) => { said.err += text; });
  const ended = new Promise((ok, no) => { child.on('error', no).on('close', (code) => ok({ code, ...said })); });
  return { child, said, ended };
}

let lookup;
try { lookup = findFullBrowser(); if (!lookup.binary) lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
/** A browser for one case, closed with it: the watch over left processes (process-leaks.mjs) looks before a hook of the whole file would close it. */
const browserFor = async (t) => { if (lookup.error) throw lookup.error; const browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 60000 }); t.after(() => browser.close()); return browser; };
const drawn = { skip: lookup.binary || lookup.error ? false : lookup.reason ?? 'no browser' };

describe('a world from a git repository, in a project where the worlds that come with hb are off', () => {
  let time, mill, page, address;
  before(async () => {
    time = clock(Date.now()); mill = shop('mill', time, { shipped: false });
    address = repository('pond-repository', (dir) => { worldAt(dir, { files: { 'README.md': '# Lantern pond\n', 'test/pond.test.mjs': '// a test of its own\n' } }); });
    const { ended } = hb(['component', 'add', 'pond', 'worlds', '--git', address], mill.dir);
    const { code, out, err } = await ended; assert.equal(code, 0, out + err);
    assert.deepEqual(readJson(path.join(mill.dir, 'harness.json')).components.pond, { kind: 'worlds', source: { type: 'git', url: address } });
  });
  after(() => removeFolder(address));

  test('the open page offers it after the upgrade, says where it comes from and serves its files as it serves those of hb', async (t) => {
    setComponent(mill.dir, 'pond', { enabled: false }); await mill.upgrade();
    page = await serve(t, time, [mill]);
    assert.equal(worldsIn((await page.get('/p/mill/live')).body), null, 'switched off, it is not there');
    setComponent(mill.dir, 'pond', { enabled: true });
    const release = await mill.upgrade();
    const { body, headers } = await page.get('/p/mill/live'), told = worldsIn(body);
    assert.equal(headers.connection, 'close', 'a read after a long build has a connection of its own');
    assert.deepEqual(told.worlds.map((w) => [w.id, w.name, w.offered]), [['pond', 'Lantern pond', true]], 'the added world and none of those that are off');
    assert.deepEqual(listed(body), ['plain', 'pond']);
    assert.match(body, /From a git repository on this computer/);
    assert.ok(!body.includes(path.basename(address)) && !JSON.stringify(readJson(path.join(release, 'release.json')).worlds).includes(TEST_TMP.replaceAll('\\', '/')), 'no path of a folder');
    assert.match(headers['content-security-policy'], /frame-src [^;]*frame\.html/);

    const [{ file, picture }] = told.worlds, plain = ({ headers: h }) => Object.fromEntries(Object.entries(h).filter(([key]) => !['date', 'content-length'].includes(key)));
    const script = await page.get(file), kit = await page.get(`${BASE}stage/kit/ease.js`);
    assert.deepEqual([script.status, script.body], [200, source]);
    assert.deepEqual(plain(script), plain(kit), 'the headers of a file that comes with hb');
    assert.equal(new URL('../../stage/kit/ease.js', new URL(file, page.url)).pathname, `${BASE}stage/kit/ease.js`, 'the way to the kit is the one the handbook names');
    assert.equal((await page.get(picture)).type, 'image/jpeg');
    const frame = await page.get(told.frame);
    assert.equal(frame.status, 200);
    assert.match(frame.headers['content-security-policy'], /default-src 'none'.*connect-src 'none'.*sandbox allow-scripts/);
    assert.ok(frame.headers['content-security-policy'].includes(new URL('.', new URL(file, page.url)).href.replace(/[^/]+\/$/, '')), 'the frame may load it');
    for (const name of ['README.md', 'LICENSE', 'test/pond.test.mjs', 'world.json', '../index.js', '%2e%2e/%2e%2e/release.json']) {
      const { status } = await raw(page.url, new URL('.', new URL(file, page.url)).pathname + name); assert.equal(status, 404, name);
    }
    const all = worldsIn((await page.get('/live')).body);
    assert.deepEqual(choiceOf({ asked: 'pond', kept: null, told: all, project: null }), { to: '/p/mill/live?world=pond' }, 'the page of all projects leads to the one that has it');
    assert.equal((await page.get(`${BASE}worlds/city/index.js`)).status, 404, 'no world of hb while they are off');

    setComponent(mill.dir, 'pond', null); await mill.upgrade();
    assert.equal(worldsIn((await page.get('/p/mill/live')).body), null);
    for (const gone of [file, picture, told.frame]) assert.equal((await page.get(gone)).status, 404, gone);
    addComponent(mill.dir, 'pond', 'worlds', { git: address }); await mill.upgrade();
  });

  test('it draws in the closed frame', drawn, async (t) => {
    const served = await serve(t, time, [mill]);
    const seen = await inPage(await browserFor(t), `${served.url}fun?project=mill&world=pond`, { width: 1440, scheme: 'dark', motion: 'reduce' }, `async () => {
      const end = Date.now() + 90000, said = () => document.getElementById('fun-world-said')?.textContent, signs = () => document.querySelector('.fun-signs-of')?.textContent;
      while (Date.now() < end && !signs() && !said()) await new Promise((ok) => setTimeout(ok, 100));
      return { said: said(), signs: signs(), sandbox: document.getElementById('fun-world')?.getAttribute('sandbox') };
    }`);
    assert.equal(seen.said, '');
    assert.match(seen.signs ?? '', /A leaf is a station/);
    assert.equal(seen.sandbox, 'allow-scripts');
  });
});

test('an id that a world of hb or another added world has is refused, and both are named', async () => {
  const inn = shop('inn', clock());
  worldAt(inn.add('city', 'city'));
  await assert.rejects(inn.build(), /city.*comes with hb/s, 'taken while the worlds of hb are not even there');
  setComponent(inn.dir, 'city', null);
  worldAt(path.join(inn.add('first', 'first'), 'pond')); worldAt(path.join(inn.add('second', 'second'), 'pond'));
  await assert.rejects(inn.build(), /second.*pond.*first/s);
  setComponent(inn.dir, 'second', null); writeFile(path.join(inn.add('notes', 'notes'), 'sub/README.md'), 'no world\n');
  await assert.rejects(inn.build(), /notes.*index\.js/s);
});

test('the names that are taken are those of the worlds that come with hb', () => {
  assert.deepEqual([...TAKEN].sort(), fs.readdirSync(path.join(SHIPPED, 'worlds')).sort());
});

test('the copy of hb kept for a release builds a release with an added world with the same content', async () => {
  const loft = shop('loft', clock()); worldAt(loft.add('kite', 'kite'));
  fs.cpSync(path.join(ROOT, 'components/policy'), path.join(loft.dir, 'own/policy'), { recursive: true });      // the copy takes no source outside the project
  setComponent(loft.dir, 'policy', { source: { type: 'local', path: './own/policy' } });
  const { dir } = await loft.build(), home = path.join(TEST_TMP, 'kept'); fs.mkdirSync(home);
  const copy = importHost(ROOT, builderIdentity(), { HB_HOME: home }); assert.equal(fs.existsSync(path.join(copy, 'components/fun-worlds')), false);
  // Every build reads these texts, and the kept copy has none of them: without them it builds no release at all, with or without a world.
  for (const name of ['LICENSE', 'docs/agent-guide.md', 'docs/guide.md', 'docs/model-guidance.json']) fs.cpSync(path.join(ROOT, name), path.join(copy, name));
  const kept = await import(pathToFileURL(path.join(copy, 'src/build.mjs')).href), again = await kept.buildRelease(loft.dir, { outDir: path.join(TEST_TMP, 'again') });
  const of = (at) => { const { content, worlds } = readJson(path.join(at, 'release.json')); return { content, worlds }; };
  assert.ok(of(dir).worlds.length === 1 && of(dir).content); assert.deepEqual(of(again.dir), of(dir));
});

test('the world of these cases, made with the guide, keeps the rules', async () => {
  const { code, out, err } = await hb(['world', 'check', WORLD], TEST_TMP).ended;
  assert.equal(code, 0, out + err); assert.match(out, /keeps the rules/);
});

test('two projects of one panel have a world under the same name: each shows its own', async (t) => {
  const time = clock(), [bakery, forge] = ['bakery', 'forge'].map((name) => shop(name, time));
  for (const [p, name] of [[bakery, 'Bread'], [forge, 'Iron']]) {
    worldAt(p.add('hut', 'hut'), { change: ['Lantern pond', name], files: { 'world.json': about(name) } }); await p.upgrade();
  }
  const page = await serve(t, time, [bakery, forge]);
  const own = async (key) => worldsIn((await page.get(`/p/${key}/live`)).body)?.worlds ?? [];
  for (const [key, name] of [['bakery', 'Bread'], ['forge', 'Iron']]) {
    const [world, ...more] = await own(key); assert.deepEqual([world?.name, more], [name, []], key);
    assert.match((await page.get(world.file)).body, new RegExp(`^// ${name}`));
  }
  const all = (await page.get('/live')).body;
  for (const key of ['bakery', 'forge']) assert.ok(all.includes(`href="/p/${key}/live?world=hut"`), key);
  const [{ file }] = await own('bakery');
  setComponent(bakery.dir, 'hut', { enabled: false }); await bakery.upgrade();
  assert.deepEqual(await own('bakery'), []); assert.equal((await page.get(file)).status, 404);
  assert.deepEqual((await own('forge')).map((w) => w.name), ['Iron']);
});

test('DH-2952: an added world names its background, and one with an unknown name is offered without', async (t) => {
  const time = clock(), dell = shop('dell', time), say = (name, sound) => ({ files: { 'world.json': JSON.stringify({ name, about: 'A world of the test.', ...(sound && { sound }) }) } });
  for (const [id, sound] of [['brook', 'water'], ['mist', null], ['volcano', 'lava']]) worldAt(dell.add(id, id), say(id, sound));
  await dell.upgrade();
  const { worlds } = worldsIn((await (await serve(t, time, [dell])).get('/p/dell/live')).body);
  assert.deepEqual(worlds.map((w) => [w.id, w.sound, w.offered]).sort(), [['brook', 'water', true], ['mist', null, true], ['volcano', null, true]]);
});

test('the release takes only what a world may hold, and only what it took is served', async (t) => {
  const time = clock(), yard = shop('yard', time), folder = yard.add('kites', 'kites');
  worldAt(path.join(folder, 'kite'), { files: { 'notes.md': 'mine', 'pics/try.png': 'x', 'parts/tail.js': 'export const a = 1;\n' } });
  writeFile(path.join(folder, 'package.json'), '{}'); writeFile(path.join(folder, 'src/tool.py'), 'pass\n');
  const file = path.join(folder, 'kite/data.json');
  writeFile(file, '{}'); await assert.rejects(yard.build(), /kite\/data\.json.*\.js, \.jpg and \.png/s); fs.rmSync(file);
  const large = path.join(folder, 'kite/large.js');
  writeFile(large, `export default '${'x'.repeat(1.2 * 1024 * 1024)}';\n`); await assert.rejects(yard.build(), /kite.*KB.*1024 KB/s); fs.rmSync(large);
  if (process.platform !== 'win32') {
    const link = path.join(folder, 'kite/way.js');
    fs.symlinkSync(path.join(ROOT, 'package.json'), link); await assert.rejects(yard.build(), /way\.js is a symbolic link/); fs.rmSync(link);
  }
  await yard.upgrade();
  const { release } = readActive(yard.dir), page = await serve(t, time, [yard]), [world] = worldsIn((await page.get('/p/yard/live')).body).worlds;
  const kept = releasePath(yard.dir, release), record = readJson(path.join(kept, 'release.json')).worlds;
  assert.deepEqual(record.map((w) => [w.id, w.component, Object.keys(w.files).sort()]), [['kite', 'kites', ['index.js', 'parts/tail.js', 'thumb.jpg', 'world.json']]]);
  fs.writeFileSync(path.join(folder, 'kite/index.js'), '// changed after the build\n');
  assert.equal((await page.get(world.file)).body, source);
  fs.appendFileSync(path.join(kept, 'worlds/kite/index.js'), '// changed in the release\n');
  assert.equal((await page.get(world.file)).status, 404, 'a file that is not the one the build took');
});

test('hb world new and hb world look need no project and no source: the look page shows what was saved last and nothing beside it', async (t) => {
  const home = path.join(TEST_TMP, 'maker'), folder = path.join(home, 'harbour');
  writeFile(path.join(home, 'secret.js'), 'export default 1;\n');
  const made = await hb(['world', 'new', 'harbour'], home).ended;
  assert.equal(made.code, 0, made.out + made.err);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['index.js', 'thumb.jpg', 'world.json']);
  // DH-2954: the order of work to the end, one step after the other.
  const at = ['what the person wants to see', 'WORLD.md', 'one thing at a time', 'hb world look harbour', 'hb world check harbour', 'thumb.jpg', 'world.json', 'LICENSE', 'hb component add <id> worlds', 'hb upgrade'].map((step) => made.out.indexOf(step));
  assert.ok(at.every((place, i) => place > (at[i - 1] ?? -1)), `${at}\n${made.out}`);
  const again = await hb(['world', 'new', 'harbour'], home).ended;
  assert.notEqual(again.code, 0); assert.match(again.err, /harbour.*already/);

  const { child, said, ended } = hb(['world', 'look', 'harbour'], home); t.after(async () => { child.kill(); await ended; });
  const url = await new Promise((ok, no) => { const at = () => { const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(said.out); if (m) ok(m[0]); }; child.stdout.on('data', at); child.on('close', () => no(new Error(said.err))); });
  const told = JSON.parse((await raw(url, '/worlds.json')).body);
  assert.deepEqual(told.worlds.map((w) => [w.id, w.name]), [['harbour', 'Example world']]);
  const script = async () => (await raw(url, told.worlds[0].file)).body;
  assert.equal(await script(), fs.readFileSync(path.join(folder, 'index.js'), 'utf8'));
  fs.appendFileSync(path.join(folder, 'index.js'), '// saved a moment ago\n');
  assert.match(await script(), /saved a moment ago/);
  const beside = told.worlds[0].file.replace(/index\.js$/, '');
  for (const name of ['../secret.js', '..%2fsecret.js', '%2e%2e/secret.js', '..%5csecret.js', 'world.json']) assert.equal((await raw(url, beside + name)).status, 404, name);
  if (process.platform !== 'win32') { fs.symlinkSync(path.join(home, 'secret.js'), path.join(folder, 'way.js')); assert.equal((await raw(url, `${beside}way.js`)).status, 404); }
  assert.equal((await raw(url, '/', 'example.org')).status, 403, 'only its own address');
  if (!lookup.binary && !lookup.error) return;
  // direct and bare are switches of the page of hb's own tests, which draws in the page itself: here they do nothing.
  const seen = await inPage(await browserFor(t), `${url}?direct=1&bare=1&calm=1&size=320x200`, { width: 1440, scheme: 'dark', motion: 'reduce' }, `async () => {
    const end = Date.now() + 90000; while (Date.now() < end && !window.fun?.ready) await new Promise((ok) => setTimeout(ok, 100));
    return { moments: [...document.querySelectorAll('#moment option')].map((o) => o.value), play: document.getElementById('play')?.textContent, now: window.fun.stage?.current?.name,
      frames: document.querySelectorAll('#picture iframe[sandbox="allow-scripts"]').length, canvases: document.querySelectorAll('canvas').length, faults: window.fun.errors.concat(window.fun.failed) };
  }`);
  for (const moment of ['quiet', 'busy', 'failed']) assert.ok(seen.moments.includes(moment), moment);
  assert.deepEqual([seen.play, seen.now, seen.frames, seen.canvases, seen.faults], ['Play a day', 'Example world', 1, 0, []]);
});

test('hb validate plays a world that lies in the project, only reads one from git, and says what to change', async () => {
  const mint = shop('mint', clock()), own = mint.add('mine', 'mine'), worlds = {
    good: {}, faceless: { files: { 'thumb.jpg': null } }, closed: { change: ['create: (given)', 'made: (given)'] },
    lonely: { change: ['own(this.agents, 0.6)', 'own(this.agents, 0.6).slice(1)'] }, far: { change: ['setLook() {}', "setLook() { this.sky = 'https://example.org/sky.png'; }"] },
  };
  for (const [id, how] of Object.entries(worlds)) worldAt(path.join(own, id), how);
  const address = repository('lonely-repository', (dir) => worldAt(path.join(dir, 'lonely-from-git'), worlds.lonely));
  addComponent(mint.dir, 'theirs', 'worlds', { git: address });
  const { dir } = await mint.build(), found = new Map((await validateRelease(dir)).results.map((r) => [r.name, r]));
  const of = (id) => found.get(`world ${id}`) ?? { ok: null, detail: 'not checked' };
  assert.deepEqual([of('good').ok, of('good').detail], [true, '']);
  for (const [id, sentence] of [['faceless', /There is no thumb\.jpg\. Add a picture/], ['closed', /index\.js must `export default/],
    ['lonely', /agent:a1 is missing in things\(\)\. Whatever is there must be found/], ['far', /example\.org\/sky\.png lies outside the folder.*Put the file into the folder/s]]) {
    assert.equal(of(id).ok, false, id); assert.match(of(id).detail, sentence, id);
  }
  assert.equal(of('lonely-from-git').ok, true, of('lonely-from-git').detail);
  assert.match(of('lonely-from-git').detail, /only read/);
});
