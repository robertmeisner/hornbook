// The check an author runs over a 3D world: it lets the example through, and of every broken copy it says in a plain sentence what to change. One fault
// for each copy, so that a sentence cannot come from another fault. No browser and no network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { day, moments } from '../components/fun-worlds/sample.js';
import { playCommand } from '../components/fun-worlds/tools/play-command.mjs';
import { readFiles, sizeOfJpeg, strip } from '../components/fun-worlds/tools/world-text.mjs';

const FUN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../components/fun-worlds'), TEMPLATE = path.join(FUN, 'worlds/_template');
const picture = fs.readFileSync(path.join(TEMPLATE, 'thumb.jpg')), source = fs.readFileSync(path.join(TEMPLATE, 'index.js'), 'utf8');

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
  const all = { 'index.js': source.replace(from, () => to), 'thumb.jpg': picture, ...files };
  for (const [name, bytes] of Object.entries(all)) if (bytes !== null) fs.writeFileSync(path.join(folder, name), bytes);
  return run(folder);
}
const SHOW = 'this.state = state; this.seats', LOOK = 'setLook() {}';
/** What is wrong with the copy, how it is made so, and what the check says about it. */
const FAULTS = [
  ['no picture', { files: { 'thumb.jpg': null } }, /There is no thumb\.jpg\. Add a picture of your world, 320 × 200/],
  ['no legend', { change: ['  legend: [', '  signs: ['] }, /`legend` must explain the signs of your world: at least three/],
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
  ['it breaks when it goes', { change: [LOOK, `${LOOK} dispose() { this.nobody.x = 1; }`] }, /dispose\(\): it stopped with “.*index\.js:\d+/],
];

test('the example to copy keeps the rules: the check ends with 0 and says where to look at it', async () => {
  const { code, out } = await check(); assert.equal(code, 0, out);
  assert.match(out, /keeps the rules\. Now look at it in the closed frame: node test\/fun-stage-page/);
  assert.match(out, /It was shown 21 moments/); assert.doesNotMatch(out, /must be changed|would be better/);
});
test('a world may take three.js and the scene from the kit and ask Cast.moving without a cast', async () => {
  const uses = [['const GOLDEN', "import { Cast } from '../../stage/kit/cast.js';\nconst GOLDEN"], ['constructor({ THREE, scene, kit,', 'constructor({ kit,'],
    ['Object.assign(this, {', 'const { THREE, scene } = kit; Object.assign(this, {'], ['const big = (a) => a.show', 'const big = (a) => a.show * (1 + 0.2 * Cast.moving(a))']];
  const text = uses.reduce((all, [from, to]) => { assert.ok(all.includes(from), from); return all.replace(from, to); }, source);
  const { code, out } = await check({ files: { 'index.js': text } }); assert.equal(code, 0, out);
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
test('without a folder the check says how it is used', async () => {
  const { code, out } = await run(path.join(TEST_TMP, 'nowhere')); assert.equal(code, 2);
  assert.match(out, /Say which folder: node components\/fun-worlds\/tools\/check-world\.mjs/);
});

// ----- the process in which a world is played -----
test('on Windows the player gets Windows paths, may read three folders and nothing else, and knows only what starts a program there', () => {
  const { file, args, options } = playCommand({ node: 'C:\\Program Files\\node.exe', shared: 'D:\\my hb\\components\\fun-worlds', folder: 'D:\\worlds\\reef',
    three: 'D:\\my hb\\components\\fun-worlds\\three\\build\\three.module.js', patience: 5, path: path.win32,
    env: { SYSTEMROOT: 'C:\\Windows', Path: 'C:\\Windows', USERPROFILE: 'C:\\somebody', A_KEY: 'secret', NODE_OPTIONS: '--import=x' } });
  assert.equal(file, 'C:\\Program Files\\node.exe'); assert.equal(args[0], '--permission');
  const read = ['D:\\my hb\\components\\fun-worlds', 'D:\\worlds\\reef', 'D:\\my hb\\components\\fun-worlds\\three\\build'];
  assert.deepEqual(args.filter((a) => a.startsWith('--allow')), read.flatMap((place) => [`--allow-fs-read=${place}`, `--allow-fs-read=${place}\\*`]));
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

// ----- reading the text -----
const file = (name, text) => ({ name, bytes: Buffer.from(text) }), thumb = { name: 'thumb.jpg', bytes: picture };
const said = (text) => readFiles([file('index.js', text), thumb]).must;
test('comments and words in strings do not count as code, and lines keep their numbers', () => {
  const { all, code } = strip("a(); // fetch(1)\n/* top.x\n */ b('fetch(2)', `x ${top.y} fetch`); const q = /['\"]/; c();");
  assert.equal(code.split('\n').length, 3); assert.ok(!code.includes('fetch')); assert.ok(code.includes('top.y')); assert.ok(code.includes('c()'));
  assert.ok(all.includes('fetch(2)')); assert.ok(!all.includes('fetch(1)'));
});
test('what reaches out of the folder is named with its line', () => {
  for (const [text, word] of [['\nfetch("a")', 'index.js:2: `fetch`'], ['a;\r\nfetch("a")', 'index.js:2: `fetch`'], ['top.location', '`top`'],
    ['localStorage.x = 1', '`localStorage`'], ['document.body.x()', '`document`'], ['document.createElement("iframe")', "only 'canvas'"],
    ['const f = () => import(name)', 'plain import'], ['a = eval("1")', '`eval`']]) {
    assert.ok(said(text).some((m) => m.includes(word)), `${text}: ${said(text)}`);
  }
});
test('names of its own, methods and what the kit is for are left alone', () => {
  for (const text of ['const top = 3; f(top.x)', 'const { parent } = a; parent.x()', 'class A { window(n) { return n; } get top() { return 1; } }',
    'mesh.parent.add(x); a.top = 1', "document.createElement('canvas')",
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
test('the sample day holds every kind of event, so a world has met each one before a person sees it', () => {
  const kinds = new Set(day.flatMap((step) => step.moments).map((m) => m.kind));
  for (const kind of ['new', 'move', 'done', 'closed', 'agent-start', 'agent-end', 'agent-step', 'agent-stop', 'landing', 'landed', 'dropped', 'tests',
    'test-failed', 'landing-step', 'release', 'needs']) assert.ok(kinds.has(kind), kind);
  assert.equal(moments.past.state.past, true); assert.ok(moments.pile.state.tasks.length > 2 * moments.busy.state.tasks.length);
});
