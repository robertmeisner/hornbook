// DH-1328: the hb ui design system in the green specification. The document docs/designs/ui-design-system.md and the
// shell's base style carry one token set in all three theme modes (Light, Dark, System); the colour pairs meet WCAG AA
// in light and dark, and the style fetches no font or asset (DH-1017). The style is read in-process from the page
// `shell` renders, with no view styles added.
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
const darkChosen = tokens(':root[data-theme=dark]{');
const darkSystem = tokens('@media (prefers-color-scheme: dark){:root:not([data-theme]){');
// A token the dark block does not set keeps its :root value.
const dark = { ...light, ...darkChosen };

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
const HEX = /^#[0-9a-f]{3}([0-9a-f]{3})?$/;
// Text pairs that must reach 4.5:1, and the trouble mark that must reach 3:1 as a non-text colour.
const TEXT_PAIRS = [
  ...['text', 'muted', 'accent', 'warn', 'done', 'trouble-text'].flatMap((fg) => ['bg', 'panel', 'panel-2'].map((bg) => [fg, bg])),
  ['accent', 'accent-soft'], ['warn', 'warn-bg'], ['done', 'done-bg'], ['trouble-text', 'trouble-bg'],
  ['band-text', 'band'], ['brand', 'band'], ['band-muted', 'band'], ['band-text', 'band-soft'], ['band-muted', 'band-soft'],
];
const MARK_PAIRS = [['trouble', 'bg']];

test('the design document has a section for each part of the system and a token table', () => {
  assert.ok(fs.existsSync(DOC), 'docs/designs/ui-design-system.md exists');
  const doc = fs.readFileSync(DOC, 'utf8');
  for (const heading of [/^## Colour/m, /^## Type/m, /^## Spacing, radius and elevation/m, /^## Icons/m, /^## States/m, /^## Data/m, /^## Token table/m]) {
    assert.match(doc, heading, `the document has a ${heading.source.slice(4, -1)} heading`);
  }
  assert.match(doc, /^\| Token \| Light \| Dark \|/m, 'the token table has a light and a dark column');
});

test('the green palette is the working colour and every text pair reaches WCAG AA in light and dark', () => {
  assert.equal(light['--accent'], '#00463c', 'the light accent is the deep green');
  assert.equal(light['--band'], '#00463c', 'the light sidebar band is the deep green');
  assert.equal(light['--trouble'], '#d9452f', 'the light trouble mark is the coral');
  for (const [scheme, set] of [['light', light], ['dark', dark]]) {
    for (const [pairs, min] of [[TEXT_PAIRS, 4.5], [MARK_PAIRS, 3]]) {
      for (const [fg, bg] of pairs) {
        const [f, b] = [set[`--${fg}`], set[`--${bg}`]];
        assert.ok(HEX.test(f ?? '') && HEX.test(b ?? ''), `${scheme} --${fg} (${f}) and --${bg} (${b}) are hex colours`);
        const ratio = contrast(f, b);
        assert.ok(ratio >= min, `${scheme} --${fg} on --${bg} is ${ratio.toFixed(2)}:1, under ${min}:1`);
      }
    }
  }
});

test('the document token table matches the shell tokens, and both dark blocks carry the same values', () => {
  assert.ok(Object.keys(darkChosen).length > 0, 'the :root[data-theme=dark] block has tokens');
  assert.deepEqual(darkSystem, darkChosen, 'the prefers-color-scheme: dark block equals the :root[data-theme=dark] block');
  assert.ok(fs.existsSync(DOC), 'docs/designs/ui-design-system.md exists');
  const rows = fs.readFileSync(DOC, 'utf8').split('\n').filter((l) => l.startsWith('| `--'))
    .map((l) => l.split('|').slice(1, 4).map((c) => c.trim().replace(/^`|`$/g, '')));
  assert.deepEqual(Object.fromEntries(rows.map(([n, l]) => [n, l])), light, 'the light column equals the :root tokens');
  assert.deepEqual(Object.fromEntries(rows.map(([n, , d]) => [n, d])), dark, 'the dark column equals the dark-theme tokens');
});

test('the shell style has type, spacing, radius and elevation tokens, the shared states and no fetched asset', () => {
  for (const name of ['--font-title', '--font-text', '--font-mono', '--text-xs', '--text-sm', '--text-md', '--text-lg', '--text-xl',
    '--space-1', '--space-6', '--radius-sm', '--radius', '--radius-lg', '--elev-1', '--elev-2', '--elev-3']) {
    assert.ok(light[name], `${name} is a :root token`);
  }
  for (const name of ['--font-title', '--font-text']) {
    assert.match(light[name] ?? '', /^("Inter Tight"|Inter),[^;]*,\s*sans-serif$/, `${name} starts with Inter Tight or Inter and ends in a system sans`);
  }
  assert.match(style, /h1,h2\{font-family:var\(--font-title\)/, 'titles use the title stack');
  assert.match(style, /body\{[^}]*font:var\(--text-md\)\/1\.5 var\(--font-text\)/, 'text uses the text stack');
  assert.match(style, /\.sidebar\{[^}]*background:var\(--band\);color:var\(--band-text\)/, 'the sidebar takes the band ground and text');
  assert.match(style, /\n\.empty-state\{/, 'the shared .empty-state class is defined');
  assert.match(style, /\n\.is-loading\{/, 'the shared .is-loading class is defined');
  for (const banned of ['@font-face', 'url(', 'http']) assert.ok(!style.includes(banned), `the style has no ${banned}`);
});
