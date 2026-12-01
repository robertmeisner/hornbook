// DH-1328: the hb ui design system. The document docs/designs/ui-design-system.md and the shell's base style carry one
// token set; the colour pairs meet WCAG AA (4.5:1) in light and dark, and the style fetches no font or asset (DH-1017).
// The style is read in-process from the page `shell` renders, with no view styles added.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { shell } from '../src/ui-shell.mjs';

const DOC = new URL('../docs/designs/ui-design-system.md', import.meta.url);
const project = { key: 'p', name: 'P' };
const page = shell([project], project, 'backlog', '', { views: [], pagePort: 1, running: 0 });
const style = page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>'));

// `--name:value` declarations of the first block that `head` opens.
function tokens(head) {
  const at = style.indexOf(head);
  if (at < 0) return {};
  const body = style.slice(at + head.length, style.indexOf('}', at));
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter((d) => d.startsWith('--'))
    .map((d) => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1).trim()]));
}
const light = tokens(':root{');
const dark = { ...light, ...tokens('@media (prefers-color-scheme: dark){:root{') };

// WCAG 2 relative luminance and contrast ratio of two #rgb or #rrggbb colours.
function luminance(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const PAIRS = [
  ...['text', 'muted', 'accent', 'warn'].flatMap((fg) => ['bg', 'panel', 'panel-2'].map((bg) => [fg, bg])),
  ['accent', 'accent-soft'], ['warn', 'warn-bg'],
];

test('the design document has a section for each part of the system and a token table', () => {
  assert.ok(fs.existsSync(DOC), 'docs/designs/ui-design-system.md exists');
  const doc = fs.readFileSync(DOC, 'utf8');
  for (const heading of [/^## Colour/m, /^## Type/m, /^## Spacing, radius and elevation/m, /^## Icons/m, /^## States/m, /^## Data/m, /^## Token table/m]) {
    assert.match(doc, heading, `the document has a ${heading.source.slice(4, -1)} heading`);
  }
  assert.match(doc, /^\| Token \| Light \| Dark \|/m, 'the token table has a light and a dark column');
});

test('text, muted, accent and warning colours reach WCAG AA on their backgrounds in light and dark', () => {
  for (const brand of ['--ink', '--ivory', '--paper', '--brass', '--bronze']) assert.match(light[brand] ?? '', /^#[0-9a-f]{6}$/, `${brand} is defined`);
  for (const [scheme, set] of [['light', light], ['dark', dark]]) {
    for (const [fg, bg] of PAIRS) {
      const [f, b] = [set[`--${fg}`], set[`--${bg}`]];
      assert.match(`${f} ${b}`, /^#[0-9a-f]{3,6} #[0-9a-f]{3,6}$/, `${scheme} --${fg} and --${bg} are hex colours`);
      const ratio = contrast(f, b);
      assert.ok(ratio >= 4.5, `${scheme} --${fg} on --${bg} is ${ratio.toFixed(2)}:1, under 4.5:1`);
    }
  }
});

test('the document token table matches the shell tokens in light and dark', () => {
  assert.ok(fs.existsSync(DOC), 'docs/designs/ui-design-system.md exists');
  const rows = fs.readFileSync(DOC, 'utf8').split('\n').filter((l) => l.startsWith('| `--'))
    .map((l) => l.split('|').slice(1, 4).map((c) => c.trim().replace(/^`|`$/g, '')));
  assert.deepEqual(Object.fromEntries(rows.map(([n, l]) => [n, l])), light, 'the light column equals the :root tokens');
  assert.deepEqual(Object.fromEntries(rows.map(([n, , d]) => [n, d])), dark, 'the dark column equals the dark-scheme tokens');
});

test('the shell style has type, spacing, radius and elevation tokens, the shared states and no fetched asset', () => {
  for (const name of ['--font-head', '--font-body', '--font-mono', '--text-sm', '--text-xl', '--space-1', '--space-6', '--radius-sm', '--radius', '--radius-lg', '--elev-1', '--elev-2', '--elev-3']) {
    assert.ok(light[name], `${name} is a :root token`);
  }
  assert.match(light['--font-head'] ?? '', /^"[^"]+"[^;]*,\s*serif$/, 'the heading stack names a serif face first and ends in serif');
  assert.match(style, /h1,h2\{font-family:var\(--font-head\)/, 'headings use the heading stack');
  assert.match(style, /\n\.empty-state\{/, 'the shared .empty-state class is defined');
  assert.match(style, /\n\.is-loading\{/, 'the shared .is-loading class is defined');
  for (const banned of ['@font-face', 'url(', 'http']) assert.ok(!style.includes(banned), `the style has no ${banned}`);
});
