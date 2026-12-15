// DH-2202: the kept run readings' key hashes only the src/util.mjs helpers the reading code uses, so a release that
// changes another helper keeps the readings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { evidenceCodeHash } from '../src/metrics.mjs';

const util = fs.readFileSync(new URL('../src/util.mjs', import.meta.url), 'utf8');
const key = (text) => evidenceCodeHash({ './util.mjs': text });

test('AC #1 an unrelated util helper leaves the key, a changed bareFileName changes it', () => {
  const base = key(util);
  assert.match(base, /^[a-f0-9]{64}$/);
  assert.equal(base, evidenceCodeHash(), 'given texts equal to the files give the files\' key');
  assert.equal(key(`${util}\nexport const unrelated = () => 1;\n`), base);
  assert.equal(key(util.replace('export function writeFile(file, content) {', 'export function writeFile(file, content, extra) {')), base);
  const changed = util.replace("!['', '.', '..'].includes(n)", "!['', '.'].includes(n)");
  assert.notEqual(changed, util);
  assert.notEqual(key(changed), base);
  const readJson = util.replace("JSON.parse(fs.readFileSync(file, 'utf8'))", "JSON.parse(fs.readFileSync(file, 'latin1'))");
  assert.notEqual(readJson, util);
  assert.notEqual(key(readJson), base);
});

test('AC #1 a util text without one of the helpers keeps nothing', () => {
  assert.equal(key(util.replace('export const exists =', 'export const present =')), null);
});
