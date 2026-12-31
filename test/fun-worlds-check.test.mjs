// The check an author runs over a 3D world: it lets the example through, and of every broken copy it says in a plain sentence what to change. One fault
// for each copy, so that a sentence cannot come from another fault. No browser and no network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { day, moments } from '../components/fun-worlds/sample.js';
import { playCommand } from '../components/fun-worlds/tools/play-command.mjs';
import { runChild } from '../components/fun-worlds/tools/run-child.mjs';
import { readAbout, readFiles, sizeOfJpeg, strip } from '../components/fun-worlds/tools/world-text.mjs';

const FUN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../components/fun-worlds'), TEMPLATE = path.join(FUN, 'worlds/_template');
const picture = fs.readFileSync(path.join(TEMPLATE, 'thumb.jpg')), about = fs.readFileSync(path.join(TEMPLATE, 'world.json')), source = fs.readFileSync(path.join(TEMPLATE, 'index.js'), 'utf8');

let made = 0;
/** Runs the check as its author does, beside others. */
function run(folder) {
  const child = spawn(process.execPath, [path.join(FUN, 'tools/check-world.mjs'), folder], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let out = ''; child.stdout.setEncoding('utf8').on('data', (text) => { out += text; });
  return new Promise((ok, no) => { child.on('error', no).on('close', (code) => ok({ code, out })); });
}
/** The check of a copy of the example. change: [from, to] in its index.js; files: what lies beside it, null for a file that is taken away. */
function check({ change: [from, to] = ['', ''], files = {} } = {}) {
  assert.ok(source.includes(from), `the example no longer holds: ${from}`);
  const folder = path.join(TEST_TMP, `world ${++made}`); fs.mkdirSync(folder);             // a space in the path, as many people have one
  const all = { 'index.js': source.replace(from, () => to), 'thumb.jpg': picture, 'world.json': about, ...files };
  for (const [name, bytes] of Object.entries(all)) if (bytes !== null) {
    const file = path.join(folder, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes);
  }
  return run(folder);
}
const SHOW = 'this.state = state; this.seats', LOOK = 'setLook() {}';
/** What is wrong with the copy, how it is made so, and what the check says about it. */
const FAULTS = [
  ['no picture', { files: { 'thumb.jpg': null } }, /There is no thumb\.jpg\. Add a picture of your world, 320 × 200/],
  ['no name and sentence', { files: { 'world.json': null } }, /There is no world\.json\. Write down the name of your world and one sentence about it/],
  ['no legend', { change: ['  legend: [', '  signs: ['] }, /`legend` must explain the signs of your world: at least three/],
  ['the finished work kept under a name of the stage', { change: ['Object.assign(this, { THREE, kit, book: finished });', 'Object.assign(this, { THREE, kit, book: finished, finished });'] },
    /what create\(\) answers keeps a value of its own under “finished”\. That name belongs to the stage, which calls finished\(\): give your value another name/],
  ['a value under a name the stage may call', { change: [SHOW, `this.size = 3; ${SHOW}`] }, /keeps a value of its own under “size”\. That name belongs to the stage/],
  ['a value in place of a call that must be there', { change: ['Object.assign(this, { THREE, kit, book: finished });', 'Object.assign(this, { THREE, kit, book: finished, frame: 1 });'] }, /keeps a value of its own under “frame”\. That name/],
  ['an agent left out', { change: ['own(this.agents, 0.6)', 'own(this.agents, 0.6).slice(1)'] },
    /agent:a1 is missing in things\(\)\. Whatever is there must be found/],
  ['a clock of its own', { change: [LOOK, 'setLook() { setTimeout(() => {}, 100); }'] },
    /index\.js:\d+: `setTimeout` starts a clock of its own.* Compare with kit\.now in frame\(\) instead/],
  ['an address outside', { change: [LOOK, "setLook() { this.sky = 'https://example.org/sky.png'; }"] },
    /index\.js:\d+: the address https:\/\/example\.org\/sky\.png lies outside the folder.* Put the file into the folder/],
  ['too large', { files: { 'shapes.js': `export default '${'x'.repeat(1.2 * 1024 * 1024)}';\n` } }, /The folder holds 12\d\d KB\. Bring it under 1024 KB/],
  ['a file from outside', { change: ['const GOLDEN', "import fs from 'node:fs';\nconst GOLDEN"] },
    /index\.js:\d+: imports node:fs\. A world may import 'three', files of its own folder and/],
  ['a neighbour\'s file', { change: ['const GOLDEN', "import x from '../reef/map.js';\nconst GOLDEN"] },
    /imports \.\.\/reef\/map\.js\. A world may import/],
  ['a request', { change: [SHOW, `fetch('/facts'); ${SHOW}`] }, /index\.js:\d+: `fetch` asks something outside.* take this out/],
  ['a request through three.js', { change: [SHOW, `new this.THREE.FileLoader().load(['http:', '', 'example.org'].join('/')); ${SHOW}`] },
    /It called fetch while it was played\. Take that out/],
  ['code out of text', { change: [LOOK, "setLook() { ({}).constructor.constructor('return 1')(); }"] },
    /setLook\(\): it stopped with “Code generation from strings/],
  ['a mistake in one moment', { change: ['frame(dt) {', 'frame(dt) { if (this.state.landing) this.nobody.x = 1;'] },
    /“usual”: it stopped with “.*index\.js:\d+/],
  ['a file from outside that only shows itself when it is loaded', { change: ['const GOLDEN', "import{readFileSync}from'node:fs';\nconst GOLDEN"] },
    /index\.js cannot be loaded: the import of node:fs leads out of the folder/],
  ['a file that is not there', { change: ['const GOLDEN', 'export { x } from \'./nowhere.js\';\nconst GOLDEN'] }, /index\.js cannot be loaded/],
  ['another export', { change: ['create: (given)', 'made: (given)'] }, /index\.js must `export default \{ legend, create/],
  ['a thing without a place', { change: ["{ id: 'landing', at: this.spots.landing", "{ id: 'landing', at: null"] }, /landing has no place\. Give it/],
  ['finished work nobody can find', { change: ['finishedAt() {', 'finishedAt() { return null;'] }, /finishedAt\(\) still answers null after two seconds/],
  ['a mistake in guard()', { change: [LOOK, `${LOOK} guard() { this.nobody.x = 1; }`] }, /“quiet”: it stopped with “.*index\.js:\d+/],
  ['a mistake in hides()', { change: [LOOK, `${LOOK} hides(place) { return place.nobody.x > 1; }`] }, /“quiet”: it stopped with “.*index\.js:\d+/],
  ['a mistake of grammar in a file of its own', { change: ['const GOLDEN', "import './parts/boat.js';\nconst GOLDEN"],
    files: { 'parts/boat.js': 'export const a = 1;\nlet = = 3;\n' } }, /- parts\/boat\.js:2: Unexpected .+\. The file cannot be read as JavaScript/],
  ['the kit from the wrong place, which only shows itself when it is loaded', { change: ['const GOLDEN', "import './parts/boat.js';\nconst GOLDEN"],
    files: { 'parts/boat.js': "import{near}from'../../stage/kit/ease.js';\nnear(1, 2, 3, 4);\n" } },
  /cannot be loaded: the import of \.\.\/\.\.\/stage\/kit\/ease\.js leads to no part of the world/],
  ['it breaks when it goes', { change: [LOOK, `${LOOK} dispose() { this.nobody.x = 1; }`] }, /dispose\(\): it stopped with “.*index\.js:\d+/],
];

test('the example to copy keeps the rules: the check ends with 0 and says where to look at it', async () => {
  const { code, out } = await check(); assert.equal(code, 0, out);
  assert.match(out, /keeps the rules\. Now look at it in the closed frame: hb world look /);
  assert.match(out, new RegExp(`It was shown ${Object.keys(moments).length * 3} moments`));
  assert.doesNotMatch(out, /^ {2}- (?!Making the world took )/m);  // the real clock: on a busy computer it says nothing about the world
});
test('a world may take three.js and the scene from the kit and ask Cast.moving without a cast', async () => {
  const uses = [['const GOLDEN', "import { Cast } from '../../stage/kit/cast.js';\nconst GOLDEN"], ['constructor({ THREE, scene, kit,', 'constructor({ kit,'],
    ['Object.assign(this, {', 'const { THREE, scene } = kit; Object.assign(this, {'],
    ['const big = (a) => a.show', 'const big = (a) => a.show * (1 + 0.2 * Cast.moving(a))']];
  const text = uses.reduce((all, [from, to]) => { assert.ok(all.includes(from), from); return all.replace(from, to); }, source);
  const { code, out } = await check({ files: { 'index.js': text } }); assert.equal(code, 0, out);
});
test('a world may have folders of its own, a licence, and pictures it paints itself; what begins with a dot is left alone', async () => {
  const { code, out } = await check({ change: ['const GOLDEN', "import { sail } from './parts/boat.js';\nsail();\nconst GOLDEN"], files: {
    'parts/boat.js': "import { near } from '../../../stage/kit/ease.js';\nimport { wide } from '../wide.js';\nexport function sail() {\n"
      + "  const pen = document.createElement('canvas').getContext('2d'), way = new Path2D(); way.lineTo(near(0, wide, 1, 1), 0); pen.stroke(way);\n"
      + '  const some = new ImageData(4, 2), same = new ImageData(some.data, 4); if (same.height !== 2) throw new Error(`${same.height} high`);\n}\n',
    'wide.js': 'export const wide = 3;\n', LICENSE: 'MIT', '.DS_Store': 'x', '.git/config': 'x' } });
  assert.equal(code, 0, out); assert.match(out, /: 5 files, /);
});
for (const [fault, how, sentence] of FAULTS) {
  test(`a copy with a fault (${fault}) is told in words what to change, and the check ends with 1`, async () => {
    const { code, out } = await check(how); assert.match(out, sentence); assert.match(out, /This must be changed:/); assert.equal(code, 1, out);
  });
}
test('what could be better is said too, and does not hold anybody up', async () => {
  const { code, out } = await check({ change: ["'idea>refine', ", ''] }); assert.equal(code, 0, out);
  assert.match(out, /This would be better:\n {2}- Work went along way:idea>refine, and nothing shows it/);
});
test('a world that takes long to make is told so, and that does not hold anybody up', async () => {
  // The world moves its clock an hour on while it is made: no computer is that slow, so the hour can only come from here.
  const own = 'Object.assign(this, { THREE, kit, book: finished });';
  const { code, out } = await check({ change: [own, `const now = performance.now() + 3.6e6; performance.now = () => now; ${own}`] }); assert.equal(code, 0, out);
  assert.match(out, /^ {2}- Making the world took 36\d\d\.\d seconds\. One second is the most a person waits gladly\.$/m);
});
test('without a folder the check says how it is used', async () => {
  const { code, out } = await run(path.join(TEST_TMP, 'nowhere')); assert.equal(code, 2);
  assert.match(out, /Say which folder: hb world check /);
});

// ----- the process in which a world is played -----
test('on Windows the player gets Windows paths, may read three folders and the file with the rules and nothing else, and knows only what starts a program there', () => {
  const { file, args, options } = playCommand({ node: 'C:\\Program Files\\node.exe', shared: 'D:\\my hb\\components\\fun-worlds', folder: 'D:\\worlds\\reef',
    three: 'D:\\my hb\\components\\fun-worlds\\three\\build\\three.module.js', patience: 5, path: path.win32,
    env: { SYSTEMROOT: 'C:\\Windows', Path: 'C:\\Windows', USERPROFILE: 'C:\\somebody', A_KEY: 'secret', NODE_OPTIONS: '--import=x' } });
  assert.equal(file, 'C:\\Program Files\\node.exe'); assert.equal(args[0], '--permission');
  const read = ['D:\\my hb\\components\\fun-worlds', 'D:\\worlds\\reef', 'D:\\my hb\\components\\fun-worlds\\three\\build'];
  assert.deepEqual(args.filter((a) => a.startsWith('--allow')), [...read.flatMap((place) => [`--allow-fs-read=${place}`, `--allow-fs-read=${place}\\*`]),
    '--allow-fs-read=D:\\my hb\\src\\own-worlds.mjs']);
  assert.deepEqual(args.slice(-3), ['D:\\my hb\\components\\fun-worlds\\tools\\world-play.mjs', 'D:\\worlds\\reef',
    'D:\\my hb\\components\\fun-worlds\\three\\build\\three.module.js']);
  assert.ok(args.includes('--disallow-code-generation-from-strings'));
  assert.deepEqual(options.env, { SYSTEMROOT: 'C:\\Windows' }); assert.equal(options.windowsHide, true); assert.equal(options.timeout, 5);
});
test('elsewhere the player gets no part of the environment', () => {
  const { options } = playCommand({ node: 'node', shared: '/a', folder: '/b', three: '/c/three.js', path: path.posix, patience: 5,
    env: { HOME: '/somewhere', PATH: '/bin' } });
  assert.deepEqual(options.env, {});
});

/** Starts a process that says its number to this test and then hangs. Answers { number, line, ended }: its connection, and the promise that it is gone, told by the close of that. */
async function hanging(start) {
  const server = net.createServer().unref(); await once(server.listen(0, '127.0.0.1'), 'listening');
  start(['-e', `const s = require('net').connect(${server.address().port}, '127.0.0.1', () => s.write(String(process.pid), () => { for (;;); }))`]);
  const [line] = await once(server, 'connection'); line.on('error', () => {});
  // A listener and not once(): Windows reports ECONNRESET before the close, and an error refuses the promise of once().
  const ended = new Promise((tell) => { line.on('close', () => { server.close(); tell(); }); });
  return { number: Number(String((await once(line, 'data'))[0])), line, ended };
}
test('a world that hangs is ended at the limit', { timeout: 60000 }, async () => {
  let answer; const { ended } = await hanging((args) => { answer = runChild(process.execPath, args, { timeout: 2000 }); });
  assert.equal((await answer).late, true); await ended;
});
test('that a program is gone is told also when its connection reports an error before it closes, as on Windows', { timeout: 60000 }, async () => {
  let program; const { line, ended } = await hanging((args) => { program = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true }); });
  program.kill('SIGKILL'); line.destroy(new Error('read ECONNRESET')); await ended;
});
test('a check that is ended from outside ends the world it plays first', { skip: process.platform === 'win32' && 'Windows ends a process without telling it',
  timeout: 60000 }, async () => {
  const tool = pathToFileURL(path.join(FUN, 'tools/run-child.mjs')).href;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    let check; const { number, ended } = await hanging((args) => {
      const text = `import { runChild } from '${tool}'; await runChild(process.execPath, ${JSON.stringify(args)});`;
      check = spawn(process.execPath, ['--input-type=module', '-e', text], { stdio: 'ignore', windowsHide: true });
    });
    const gone = once(check, 'exit'); check.kill(signal); assert.deepEqual(await gone, [null, signal]);
    let left = false; const late = setTimeout(() => { left = true; process.kill(number, 'SIGKILL'); }, 10000);
    await ended; clearTimeout(late); assert.equal(left, false, `${signal}: the world went on`);
  }
});

// ----- reading the text -----
const file = (name, text) => ({ name, bytes: Buffer.from(text) }), thumb = { name: 'thumb.jpg', bytes: picture },
  words = { name: 'world.json', bytes: about };
const said = (text, name = 'index.js') => readFiles([file(name, text), ...(name === 'index.js' ? [] : [file('index.js', '')]), thumb, words]).must;
test('comments and words in strings do not count as code, and lines keep their numbers', () => {
  const { all, code } = strip("a(); // fetch(1)\n/* top.x\n */ b('fetch(2)', `x ${top.y} fetch`); const q = /['\"]/; c();");
  assert.equal(code.split('\n').length, 3); assert.ok(!code.includes('fetch')); assert.ok(code.includes('top.y')); assert.ok(code.includes('c()'));
  assert.ok(all.includes('fetch(2)')); assert.ok(!all.includes('fetch(1)'));
});
test('what reaches out of the folder is named with its line', () => {
  for (const [text, word] of [['\nfetch("a")', 'index.js:2: `fetch`'], ['a;\r\nfetch("a")', 'index.js:2: `fetch`'], ['top.location', '`top`'],
    ['localStorage.x = 1', '`localStorage`'], ['document.body.x()', '`document`'], ['document.createElement("iframe")', "only 'canvas'"],
    ['const f = () => import(name)', 'plain import'], ['let a = f(1, top);', '`top`'], ["import { top as a } from './b.js'; top.x();", '`top`'],
    ['a = eval("1")', '`eval`']]) {
    assert.ok(said(text).some((m) => m.includes(word)), `${text}: ${said(text)}`);
  }
});
test('a word that reaches out may be a name of your own, and the sentence says so', () => {
  assert.match(said('top.x()')[0], /take this out, or, if it is a name of your own, choose another one\.$/);
});
test('an address is followed from the place of the file it stands in', () => {
  const kit = (up) => `import { near } from '${up}stage/kit/ease.js';`;
  assert.deepEqual(said(kit('../../'), 'index.js'), []); assert.deepEqual(said(kit('../../../'), 'parts/boat.js'), []);
  assert.match(said(kit('../../'), 'parts/boat.js')[0], /imports \.\.\/\.\.\/stage.* and \.\.\/\.\.\/\.\.\/stage\/kit\/\*\.js\.$/);
  assert.match(said(kit('../../../'), 'index.js')[0], /imports .* and \.\.\/\.\.\/stage\/kit\/\*\.js\.$/);
  assert.deepEqual(said("import '../wide.js';", 'parts/boat.js'), []);
  assert.match(said("import '../../reef/map.js';", 'parts/boat.js')[0], /A world may import/);
});
test('what is not counted may not be loaded either', () => {
  for (const text of ["import { a } from './pics/a.js';", "import { a } from './critic/a.js';", "import { a } from './wide.test.mjs';", "import './.old/a.js';",
    "load(new URL('./pics/sky.png', import.meta.url).href);", 'load(new URL("critic/sky.png", import.meta.url));']) {
    assert.match(said(text)[0] ?? 'nothing', /index\.js:1: (imports|loads) .+ are no part of a world\. Move the file/, text);
  }
  assert.deepEqual(said("load(new URL('./sky.png', import.meta.url).href);"), []);
});
test('names of its own, methods and what the kit is for are left alone', () => {
  for (const text of ['const top = 3; f(top.x)', 'const { parent } = a; parent.x()', 'class A { window(n) { return n; } get top() { return 1; } }',
    'mesh.parent.add(x); a.top = 1', "document.createElement('canvas')",
    'let a = f(1, 2), top; top = a;', 'const a = [1, 2],\n  parent = 3, self = 4; f(parent, self);',
    "import { parent } from './b.js'; parent.x();", "import { a as top, b } from './b.js'; top();", "import top from './b.js'; top();",
    "import { near } from '../../stage/kit/ease.js'; import { a } from './b.js'; import * as THREE from 'three';",
    "const l = [{ sign: '●', means: 'x' }]; export default { legend: [{ sign: '●' }] };"]) assert.deepEqual(said(text), [], text);
});
test('a world that reaches out is not played: its code runs only when its text is clean', () => {
  assert.equal(readFiles([file('index.js', 'fetch("a")'), thumb]).runs, false); assert.equal(readFiles([thumb]).runs, false);
  assert.equal(readFiles([file('index.js', 'a;')]).runs, true, 'a missing picture is no reason not to play');
});
test('files, their size and the picture', () => {
  assert.deepEqual(sizeOfJpeg(picture), [320, 200]); assert.equal(sizeOfJpeg(Buffer.from('GIF89a')), null);
  const { must, better } = readFiles([file('data.json', '{}'), file('long.js', 'a;\n'.repeat(700)), file('fine.js', 'a;\n'.repeat(600)),
    file('pics/a.jpg', 'x')]);
  assert.ok(must.some((m) => m.startsWith('data.json: only .js, .jpg and .png are loaded')));
  assert.deepEqual(better.filter((m) => m.includes('lines')), ['long.js has 700 lines. Split it by theme: at most 600 are easy to read.']);
  assert.ok(better.some((m) => m.includes('Leave pics/')));
});
test('the name and the sentence of a world are short, and what is missing or too long is named', () => {
  const wrong = (text) => readAbout(Buffer.from(text)).wrong.join(' '), json = (name, about) => JSON.stringify({ name, about });
  assert.deepEqual(readAbout(Buffer.from(json(' Reef ', 'Fish swim.'))), { name: 'Reef', about: 'Fish swim.', sound: null, better: [], wrong: [] });
  assert.equal(wrong(json('n'.repeat(24), 'a'.repeat(90))), '');
  assert.match(wrong(json('n'.repeat(25), 'a'.repeat(91))), /`name` has 25 letters\. Bring it to 24 or fewer\. .*`about` has 91 letters\. Bring it to 90/);
  assert.match(wrong(json(7, '')), /`name` is missing.*`about` is missing/);
  for (const text of ['{"name":', 'null', '"Reef"']) assert.match(wrong(text), /world\.json cannot be read/, text);
});
test('a world may name its background: a known name is taken, and an unknown one is reported and holds nobody up', async () => {
  const world = (more) => file('world.json', JSON.stringify({ name: 'Reef', about: 'Fish swim.', ...more })), read = (more) => readAbout(world(more).bytes);
  for (const sound of ['water', 'paper', 'city', 'space', 'wood', 'morning']) assert.deepEqual([read({ sound }).sound, read({ sound }).better, read({ sound }).wrong], [sound, [], []], sound);
  assert.deepEqual([read({}).sound, read({}).better], [null, []], 'no name is fine');
  for (const sound of ['watr', 'toString', '', 7, ['water']]) {
    const { sound: taken, better, wrong } = read({ sound }); assert.deepEqual([taken, wrong], [null, []], String(sound));
    assert.match(better.join(' '), /world\.json: `sound`.*water, paper, city, space, wood, morning/, String(sound));
  }
  const { code, out } = await check({ files: { 'world.json': JSON.stringify({ name: 'Reef', about: 'Fish swim.', sound: 'watr' }) } });
  assert.equal(code, 0, out); assert.match(out, /This would be better:[\s\S]*“watr”[\s\S]*water, paper, city, space, wood, morning/);
});
test('the sample day holds every kind of event, so a world has met each one before a person sees it', () => {
  const kinds = new Set(day.flatMap((step) => step.moments).map((m) => m.kind));
  for (const kind of ['new', 'move', 'done', 'closed', 'agent-start', 'agent-end', 'agent-step', 'agent-stop', 'landing', 'landed', 'dropped', 'tests',
    'test-failed', 'landing-step', 'release', 'needs']) assert.ok(kinds.has(kind), kind);
  assert.equal(moments.past.state.past, true); assert.ok(moments.pile.state.tasks.length > 2 * moments.busy.state.tasks.length);
});
