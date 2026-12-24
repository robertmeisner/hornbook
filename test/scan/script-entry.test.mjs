// DH-2913: a script that compares its own address with the path it was started with, as given, does nothing when that path goes
// through a link: Node resolves links in import.meta but not in process.argv[1]. isMain in src/util.mjs resolves both.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { walk } from '../../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const ADDRESS = 'import\\.meta\\.(?:url|filename)\\b';
const CONSTANT = new RegExp(`^\\s*(?:export )?const (\\w+) = .*?(?:fileURLToPath\\(import\\.meta\\.url\\)|${ADDRESS});?\\r?$`, 'gm');
// A test that there is an argument at all, and a path whose links are resolved.
const HARMLESS = /process\.argv\[1\]\s*&&|\breal(?:pathSync(?:\.native)?)?\(\s*process\.argv\[1\]/g;

// The line numbers of comparisons between the script's own address, or a constant that holds it, and a process.argv[1] that is not resolved.
// shortcut: reads line by line, so a comparison split over lines or a copy of process.argv[1] is missed; parse it when one appears.
function unresolved(text) {
  if (!text.includes('process.argv[1]')) return [];
  const address = new RegExp([ADDRESS, ...[...text.matchAll(CONSTANT)].map(([, name]) => `\\b${name}\\b`)].join('|'));
  return text.split('\n').flatMap((line, i) => {
    const code = line.replace(HARMLESS, '');
    return !/^\s*\/\//.test(line) && code.includes('process.argv[1]') && /[!=]==/.test(code) && address.test(code) ? [i + 1] : [];
  });
}

test('the check finds each form of the old comparison and leaves the resolved ones', () => {
  const bad = [
    "if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {",
    'if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {',
    'if (process.argv[1] === import.meta.filename && process.send) {',
    'const HERE = fileURLToPath(import.meta.url);\nif (path.resolve(process.argv[1]) !== HERE) return;',
  ];
  assert.deepEqual(bad.map(unresolved), [[1], [1], [1], [2]]);
  const good = [
    'if (isMain(import.meta.url)) main();',
    'const isMain = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; } };',
    'if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {',
    '// process.argv[1] === import.meta.filename',
    "const here = path.dirname(fileURLToPath(import.meta.url));\nif (process.argv[1] === path.join(here, 'other.mjs')) run();",
  ];
  assert.deepEqual(good.map(unresolved), good.map(() => []));
});

test('no script compares import.meta with an unresolved process.argv[1]', () => {
  // Folders with a dot hold installed copies and run records; the others hold the sources.
  const folders = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules');
  const files = folders.flatMap(({ name }) => walk(path.join(root, name)).map((f) => `${name}/${f}`))
    .filter((f) => /\.(mjs|cjs|js)$/.test(f) && f !== 'test/scan/script-entry.test.mjs');
  assert.ok(files.includes('components/workflows/.shared/judge-evidence.mjs'), 'the folders of the scripts are read');
  assert.deepEqual(files.flatMap((f) => unresolved(fs.readFileSync(path.join(root, f), 'utf8')).map((line) => `${f}:${line}`)), [],
    'use isMain from src/util.mjs, or compare fs.realpathSync(process.argv[1]) where src/ cannot be imported');
});
