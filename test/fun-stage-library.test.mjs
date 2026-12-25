// DH-2892: the 3D library that the stage of Fun mode brings along is the one the task names, byte for byte, the notices credit
// it, and neither the stage nor the example world needs a connection or storage: later both run in a closed frame.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const home = path.join(root, 'components/fun-worlds');
const fingerprint = (file) => (fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'no such file');

const SCRIPTS = {
  'build/three.module.js': '39285d39d35cc2200d6f702a4ecdd72289ee905fdc47efee823b3b254221e25d',
  'build/three.core.js': 'd1b39908842386771ba74ea324af1e0e9778f9c3667a95fb2e4bef07038519a7',
};

test('the two script files of the library are unchanged, and the file beside them records what they are', () => {
  for (const [name, sum] of Object.entries(SCRIPTS)) assert.equal(fingerprint(path.join(home, 'three', name)), sum, name);
  const record = JSON.parse(fs.readFileSync(path.join(home, 'three/version.json'), 'utf8'));
  assert.deepEqual([record.name, record.version, record.licence], ['three.js', '0.188.0', 'MIT']);
  assert.deepEqual(record.sha256, { LICENSE: fingerprint(path.join(home, 'three/LICENSE')), ...SCRIPTS });
});

test('the library itself names the version that the file beside it records', () => {
  const [, revision] = /^const REVISION = '(\d+)';$/m.exec(fs.readFileSync(path.join(home, 'three/build/three.core.js'), 'utf8')) ?? [];
  assert.equal(`0.${revision}.0`, '0.188.0');
});

test('the notices name the library with its version and its licence', () => {
  const lines = fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8').split('\n').filter((l) => l.startsWith('- **three.js** '));
  assert.equal(lines.length, 1, 'three.js is listed once');
  assert.match(lines[0], /^- \*\*three\.js\*\* 0\.188\.0, licence MIT, /);
});

// What would leave the closed frame: an address outside, the browser's storage, a connection.
const NEEDS = [
  [/\b(?:https?|wss?|ftp):\/\//, 'an outside address'], [/['"`]\/\/[\w-]+\./, 'an outside address'],
  [/\b(?:localStorage|sessionStorage|indexedDB|cookieStore|caches|openDatabase)\b|\bdocument\.cookie\b|\bnavigator\.storage\b/, 'storage'],
  [/\bfetch\s*\(|\b(?:XMLHttpRequest|WebSocket|EventSource|WebTransport|RTCPeerConnection|sendBeacon|importScripts)\b|\bnew\s+(?:Shared)?Worker\b/, 'a connection'],
  [/\b(?:Texture|File|Image|ImageBitmap|Object|Buffer(?:Geometry)?|Audio|Material|CubeTexture)Loader\b|\bnew\s+Image\b|\burl\(/, 'a connection'],
];
// The one place that may name a connection: the inside of the frame takes these calls away before any world is loaded.
const TAKES_AWAY = /^for \(const name of \[('\w+'(, )?)+\]\) delete globalThis\[name\];$/m;
const read = (file) => fs.readFileSync(file, 'utf8').replace(path.basename(file) === 'frame.js' ? TAKES_AWAY : /$^/, '');
const needs = (text) => NEEDS.filter(([sign]) => sign.test(text)).map(([, what]) => what);

test('no file of the stage, the frame or the example world names an outside address, reads storage or opens a connection', () => {
  const files = ['stage', 'worlds/_template'].flatMap((dir) => fs.readdirSync(path.join(home, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)));
  assert.ok(files.length > 20, `the stage and the example world have files, found ${files.length}`);
  files.push(path.join(home, 'sample.js'), path.join(home, 'frame.html'));
  const found = files.flatMap((file) => needs(read(file)).map((what) => `${path.relative(home, file)}: ${what}`));
  assert.deepEqual(found, []);
});

test('the search for what a closed frame forbids finds each of them', () => {
  assert.deepEqual(needs("load('https://example.org/a.js')"), ['an outside address']);
  assert.deepEqual(needs("load('//cdn.example.org/a.js')"), ['an outside address']);
  assert.deepEqual(needs('localStorage.look = 1'), ['storage']);
  assert.deepEqual(needs("await fetch('a.json')"), ['a connection']);
  assert.deepEqual(needs('new THREE.TextureLoader().load(file)'), ['a connection']);
});
