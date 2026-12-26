// DH-2971: every chat reads AGENTS.md and a coordinator also docs/coordinator-rules.md, so together they keep to one size.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const LIMIT = 26000;

test('the two rule files every coordinator reads stay within their size', () => {
  const size = ['AGENTS.md', 'docs/coordinator-rules.md']
    .reduce((sum, file) => sum + fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n').length, 0);
  assert.ok(size <= LIMIT, `AGENTS.md and docs/coordinator-rules.md hold ${size} characters together, over the limit of ${LIMIT}. ` +
    'Move who set a rule, when and why to docs/rule-history.md, and the steps of a rare job to docs/rule-procedures.md. ' +
    'Never drop or shorten away a rule: when one still does not fit, raise LIMIT in this test by 2,000 at once.');
});
