import assert from 'node:assert/strict';
import test from 'node:test';
import { builtNodes } from './built-nodes.mjs';

// DH-2563: every built form of the two reviews of a finished change holds both instructions. One key phrase each, so the wording stays free.
const INSTRUCTIONS = {
  'compare the result with the outcome': /compare the result with the outcome the task opens with/i,
  'open what people look at': /people look at.*open it as it is at the reviewed commit/i,
};
// DH-2864: the reviewer answers each criterion without a test, and a removed test is still named in advice, where the final gate reads it.
const ANSWERS = {
  'answer each criterion without a test file': /answer in `criteria` each numbered acceptance criterion whose text names no test file/i,
  'keep removed tests in advice': /removed or weakened tests are still named in advice/i,
};
const full = await builtNodes('hornbook-task');
const lean = await builtNodes('hornbook-task', true);
const forms = { 'code recheck': (await builtNodes('hornbook-recheck')).review };
for (const round of ['review-r1', 'review-r2', 'review-r3']) Object.assign(forms, { [`full ${round}`]: full[round], [`shortened ${round}`]: lean[round] });

test('every form of the build review asks for the answers per criterion and keeps removed tests in advice', () => {
  for (const [form, text] of Object.entries(forms)) {
    for (const [name, phrase] of Object.entries(ANSWERS)) assert.equal(phrase.test(text), form !== 'code recheck', `${form}: ${name}`);
  }
});

for (const [form, text] of Object.entries(forms)) {
  test(`${form} holds both outcome instructions`, () => {
    for (const [name, phrase] of Object.entries(INSTRUCTIONS)) assert.ok(phrase.test(text), `${form} lacks: ${name}`);
  });
}
