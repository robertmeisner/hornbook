// DH-1860: every view's own style takes its colours from the shared tokens, so a theme reaches every view: no view style
// holds a raw hex, rgb or hsl colour. The view styles are the ones the page adds after the shell's base style
// (src/ui-shell.mjs, which defines the tokens).
import assert from 'node:assert/strict';
import test from 'node:test';
import { REGISTERED } from '../src/ui-views.mjs';

// The declarations of a style, without its selectors, so an id such as #add is never read as a colour.
const values = (style) => [...style.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).join(';');

test('no view style holds a raw hex, rgb or hsl colour', () => {
  const styled = REGISTERED.filter((v) => v.style);
  assert.ok(styled.length >= 10, 'the views carry their styles');
  for (const v of styled) {
    const raw = values(v.style).match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi) ?? [];
    assert.deepEqual(raw, [], `${v.id}: raw colours in its style`);
  }
});

test('the check reads colours in declarations and not in selectors', () => {
  assert.equal(values('#add .x{color:var(--text)}@media (max-width:760px){.y{background:#fff}}'), 'color:var(--text);background:#fff');
});
