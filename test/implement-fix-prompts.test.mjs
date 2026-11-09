// DH-126: the implement and fix prompts of harness-task.yaml name the failure evidence of an earlier try, run only the
// checks closest to the change, one at a time, and never let a time finding weaken a test. The text is read from the
// workflow source with whitespace collapsed; nothing is run and no file is written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const YAML = path.join(root, 'components/workflows/harness-task/harness-task.yaml');

// The text from a start marker up to the next end marker, whitespace collapsed to single spaces.
function section(src, from, to) {
  const start = src.indexOf(from);
  assert.ok(start >= 0, `${from} is in harness-task.yaml`);
  const end = src.indexOf(to, start + from.length);
  assert.ok(end > start, `${to} follows ${from} in harness-task.yaml`);
  return src.slice(start, end).replace(/\s+/g, ' ');
}

const nodes = (src) => ({
  implement: section(src, '  - id: implement', '  - id: verify'),
  fix: section(src, '        - id: fix', '  - id: final-gate'),
});

const SHARED = [
  'a time or speed finding never justifies removing or weakening an assertion or a case',
  'make the test faster instead',
  'closest to your change',
  'one at a time',
  'focused check',
  'full project checks',
  '$ARTIFACTS_DIR/checks.json',
  '$ARTIFACTS_DIR/check-<name>.log',
];
const REQUIRED = {
  implement: [...SHARED, 'null included', 'key is not null', 'in full', 'head', 'HEAD'],
  fix: [...SHARED, '$ARTIFACTS_DIR/plan.md', '$ARTIFACTS_DIR/reviews/'],
};
const FORBIDDEN = {
  implement: ['run only the checks this step names', '--reuse'],
  fix: ['run only the checks this step names'],
};

// The problems with the prompt texts, one line each; an empty list means the prompts are as DH-126 requires.
function problems(texts) {
  const out = [];
  for (const [node, phrases] of Object.entries(REQUIRED)) {
    for (const p of phrases) if (!texts[node].includes(p)) out.push(`${node}: missing "${p}"`);
  }
  for (const [node, phrases] of Object.entries(FORBIDDEN)) {
    for (const p of phrases) if (texts[node].includes(p)) out.push(`${node}: must not contain "${p}"`);
  }
  return out;
}

const real = () => nodes(fs.readFileSync(YAML, 'utf8').replace(/\r\n/g, '\n'));

test('the implement and fix prompts carry the failure evidence, closest-checks and time rules', () => {
  assert.deepEqual(problems(real()), []);
});

test('each required phrase is reported when it is removed from its prompt', () => {
  const texts = real();
  for (const [node, phrases] of Object.entries(REQUIRED)) {
    for (const p of phrases) {
      const changed = { ...texts, [node]: texts[node].replaceAll(p, '') };
      assert.ok(
        problems(changed).includes(`${node}: missing "${p}"`),
        `removing "${p}" from ${node} is reported`,
      );
    }
  }
});

test('plan and implement prompts specify criterion evidence and progress', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const plan = section(yaml, '  - id: plan', '  - id: design-review');
  const implement = nodes(yaml).implement;
  for (const phrase of ['provenance.json', 'criteria.json', 'number and exact text', 'implementation_required', 'implementation_met (false)', 'evidence (empty string)', 'verify (empty string)', 'concrete design and check']) assert.ok(plan.includes(phrase), phrase);
  for (const phrase of ['progress.md', 'criteria.json', 'check and result', 'coordinator-only verification', 'Commit checkpoints']) assert.ok(implement.includes(phrase), phrase);
});

test('planning and implementation prompts require a small evidenced commit sequence', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const plan = section(yaml, '  - id: plan', '  - id: design-review');
  const review = section(yaml, '  - id: design-review', '  - id: design-gate');
  const implement = nodes(yaml).implement;
  for (const phrase of ['## Commit sequence', 'fenced JSON array', 'consecutive integer number', 'commit 1 covers one behaviour']) assert.ok(plan.includes(phrase), phrase);
  assert.match(review, /Review the commit sequence/);
  for (const phrase of ['first unfinished commit sequence item', 'proving test passes', 'partial checkpoint does not advance', 'coordinator blocks immediately']) assert.ok(implement.includes(phrase), phrase);
});
