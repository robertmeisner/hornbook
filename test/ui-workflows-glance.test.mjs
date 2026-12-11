// DH-1847: the Workflows view's style reads at a glance: Available workflows as cards on a phone, a workflow's plan at
// full width with a quiet condition note, and a step that waits for a person on the waiting colour. Pure style checks.
import assert from 'node:assert/strict';
import test from 'node:test';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';

const rulesOf = (css) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] }));
const style = WORKFLOWS_VIEW.style;
const narrow = rulesOf([...style.matchAll(/@media \(max-width:760px\)\{((?:[^{}]*\{[^}]*\})*)\}/g)].map((m) => m[1]).join(''));
const decl = (body, prop) => new RegExp(`(^|;)${prop}(;|$)`).test(body);

test('available workflows are cards on a phone', () => {
  const on = (sel) => narrow.filter((r) => r.selectors.includes(sel)).map((r) => r.body).join(';');
  assert.ok(decl(on('table.workflows thead'), 'display:none'), 'the header row is hidden');
  const rows = on('table.workflows tr') + ';' + on('table.workflows tbody tr');
  assert.ok(decl(rows, 'display:(block|grid)'), 'each row is laid out as a card');
  assert.match(on('table.workflows td[data-label]::before'), /content:attr\(data-label\)/, 'step count and usual time and cost carry their labels');
});

test('a workflow\'s plan uses the full width and its condition note is quiet', () => {
  const all = rulesOf(style);
  const plan = all.filter((r) => r.selectors.includes('.plan'));
  assert.ok(plan.every((r) => !/max-width/.test(r.body)), 'the plan sets no max-width');
  const note = all.filter((r) => r.selectors.includes('.pf-if')).map((r) => r.body).join(';');
  assert.ok(decl(note, 'color:var\\(--muted\\)'), 'the note is muted text');
  assert.doesNotMatch(note, /border/, 'with no outline');
});

test('a step that waits for a person has the waiting edge', () => {
  const person = rulesOf(style).filter((r) => r.selectors.some((s) => s.includes('.kind-person')) && /border-left/.test(r.body));
  assert.ok(person.length, 'a person step has a left edge');
  for (const r of person) {
    assert.match(r.body, /border-left:[^;]*var\(--warn\)/, 'the waiting colour');
    assert.doesNotMatch(r.body, /var\(--ok\)/, 'never done\'s green');
  }
});
