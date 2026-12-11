// DH-1863: on a phone a step item wraps between its parts and keeps every word whole.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOW_STYLE } from '../src/ui-flow.mjs';

// The declarations of every FLOW_STYLE rule whose selector list names `sel`.
const rule = (sel) => [...FLOW_STYLE.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').map((s) => s.trim()).includes(sel)).map((m) => m[2]).join(';');

test('a phone step item moves a part that does not fit to the next line', () => {
  assert.match(rule('.fl-step'), /(^|;)flex-wrap:wrap(;|$)/);
});

test("a phone step item's state word and duration never break inside", () => {
  for (const part of ['.st-word', '.dur']) assert.match(rule(`.fl-step ${part}`), /(^|;)white-space:nowrap(;|$)/, part);
});
