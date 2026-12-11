// DH-1822: an old `?step=` address's card stays closed once any link on the run page is followed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOW_STYLE } from '../src/ui-flow.mjs';

test("an old address's card shows only while nothing on the page is a link target", () => {
  const rules = [...FLOW_STYLE.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .map((m) => ({ sels: m[1].split(',').map((s) => s.trim()).filter((s) => s.includes('.step-card[data-open]')), body: m[2] }))
    .filter((r) => r.sels.length);
  assert.ok(rules.length, 'a rule shows the data-open card');
  for (const { sels, body } of rules) {
    for (const sel of sels) assert.ok(sel.startsWith('body:not(:has(:target))'), sel);
    assert.match(body, /(^|;)display:block(;|$)/);
  }
});
