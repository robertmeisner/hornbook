// DH-1328, DH-1569, DH-1859: the hb ui design system. The document docs/designs/ui-design-system.md and the shell's base
// style carry one token set in four palettes: Chromatic Motion's Light and Dark (with no choice, picked by the system setting) and
// Green in its light and dark variants (picked by the system setting); the colour pairs meet WCAG AA in each, and the
// style fetches no font or asset (DH-1017). The style is read in-process from the page `shell` renders, with no view
// styles added.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { CREDITS, SCENES } from '../src/ui-photos.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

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
const lightChosen = tokens(':root[data-theme=light]{');
const darkChosen = tokens(':root[data-theme=dark]{');
const darkSystem = tokens('@media (prefers-color-scheme: dark){:root:not([data-theme]){');
const greenChosen = tokens(':root[data-theme=green]{');
const greenDarkSystem = tokens('@media (prefers-color-scheme: dark){:root[data-theme=green]{');
// A token a later block does not set keeps its earlier value.
const dark = { ...light, ...darkChosen };
const green = { ...light, ...greenChosen };
const greenDark = { ...green, ...greenDarkSystem };
const PALETTES = [['Light', light], ['Dark', dark], ['Green', green], ['Green dark', greenDark]];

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
// Text pairs that must reach 4.5:1, and the trouble mark that must reach 3:1 as a non-text colour. The neutral sidebar
// is the panel, so the brand word sits on --panel there; Green's sidebar is the band.
const TEXT_PAIRS = [
  ...['text', 'muted', 'accent', 'warn', 'done', 'trouble-text'].flatMap((fg) => ['bg', 'panel', 'panel-2'].map((bg) => [fg, bg])),
  ['accent', 'accent-soft'], ['warn', 'warn-bg'], ['done', 'done-bg'], ['trouble-text', 'trouble-bg'],
];
const NEUTRAL_PAIRS = [['brand', 'panel']];
const BAND_PAIRS = [['band-text', 'band'], ['brand', 'band'], ['band-muted', 'band'], ['band-text', 'band-soft'], ['band-muted', 'band-soft']];
const MARK_PAIRS = [['trouble', 'bg']];

test('the design document has a section for each part of the system and a token table', () => {
  assert.ok(fs.existsSync(DOC), 'docs/designs/ui-design-system.md exists');
  const doc = fs.readFileSync(DOC, 'utf8');
  for (const heading of [/^## Colour/m, /^## Type/m, /^## Spacing, radius and elevation/m, /^## Icons/m, /^## States/m, /^## Data/m, /^## Token table/m]) {
    assert.match(doc, heading, `the document has a ${heading.source.slice(4, -1)} heading`);
  }
  assert.match(doc, /^\| Token \| Light \| Dark \| Green \| Green dark \|/m, 'the token table has a column per palette');
});

test('Light and Dark are Chromatic Motion, Green the green one, and each is distinct', () => {
  assert.equal(light['--bg'], '#f6f2fb', 'the Light ground is the lilac dawn');
  assert.equal(light['--accent'], '#6b2bd9', 'the Light accent is violet');
  assert.equal(dark['--bg'], '#07060e', 'the Dark ground is the ink night');
  assert.equal(dark['--accent'], '#c6aaff', 'the Dark accent is lavender');
  for (const [name, set] of [['Light', light], ['Dark', dark]]) {
    assert.match(set['--glass'] ?? '', /^rgba\(/, `${name} glass is translucent`);
    assert.match(set['--chroma'] ?? '', /^linear-gradient\(100deg,/, `${name} has the chroma gradient`);
  }
  for (const [name, set] of [['Green', green], ['Green dark', greenDark]]) {
    assert.ok(HEX.test(set['--glass'] ?? ''), `${name} glass is opaque`);
    for (const k of ['--aura-opacity', '--streak-opacity', '--grain-opacity', '--photo-opacity']) assert.equal(set[k], '0', `${name} turns ${k} off`);
  }
  assert.equal(green['--accent'], '#00463c', 'Green on a light system uses the deep green');
  assert.equal(green['--band'], '#00463c', 'and the deep-green sidebar band');
  assert.equal(green['--trouble'], '#d9452f', 'and the coral trouble mark');
  assert.equal(greenDark['--accent'], '#2bb39a', 'Green on a dark system uses the bright green');
  assert.equal(greenDark['--bg'], '#0b1714', 'on the green-black ground');
  const grounds = PALETTES.map(([, p]) => `${p['--bg']} ${p['--accent']}`);
  assert.equal(new Set(grounds).size, 4, `four distinct ground and accent pairs: ${grounds.join(', ')}`);
  assert.deepEqual(lightChosen, Object.fromEntries(Object.keys(lightChosen).map((k) => [k, light[k]])), 'choosing Light sets the :root light colours');
  assert.deepEqual(Object.keys(darkChosen), Object.keys(lightChosen), 'Dark sets every colour Light sets, so no light colour leaks');
  for (const k of Object.keys(lightChosen)) assert.ok(k in greenChosen, `Green sets ${k}, so no neutral colour leaks into it`);
  assert.deepEqual(Object.keys(greenDarkSystem), Object.keys(greenChosen), 'Green dark sets every colour Green sets');
  assert.ok(!('--band' in light) && !('--band' in dark), 'the band tokens belong to Green alone');
});

test('the Chromatic sidebar is glass and only Green paints the band', () => {
  assert.match(style, /\n\.sidebar\{[^}]*background:var\(--glass\);border-right:1px solid var\(--glass-line\)/, 'the sidebar takes the glass ground and line');
  assert.ok(!/\n\.sidebar\{[^}]*--band/.test(style), 'the base sidebar rule names no band token');
  assert.match(style, /\n:root\[data-theme=green\] \.sidebar\{background:var\(--band\);color:var\(--band-text\);color-scheme:dark;--text:var\(--band-text\);[^}]*--line:var\(--band-line\)\}/,
    'under Green the sidebar takes the band ground, text and lines');
});

test('every text pair reaches WCAG AA in each palette', () => {
  for (const [name, set] of PALETTES) {
    const band = name.startsWith('Green');
    for (const [pairs, min] of [[[...TEXT_PAIRS, ...(band ? BAND_PAIRS : NEUTRAL_PAIRS)], 4.5], [MARK_PAIRS, 3]]) {
      for (const [fg, bg] of pairs) {
        const [f, b] = [set[`--${fg}`], set[`--${bg}`]];
        assert.ok(HEX.test(f ?? '') && HEX.test(b ?? ''), `${name} --${fg} (${f}) and --${bg} (${b}) are hex colours`);
        const ratio = contrast(f, b);
        assert.ok(ratio >= min, `${name} --${fg} on --${bg} is ${ratio.toFixed(2)}:1, under ${min}:1`);
      }
    }
  }
});

test('the document token table matches the shell tokens, and both dark blocks carry the same values', () => {
  assert.ok(Object.keys(darkChosen).length > 0, 'the :root[data-theme=dark] block has tokens');
  assert.deepEqual(darkSystem, darkChosen, 'the prefers-color-scheme: dark block equals the :root[data-theme=dark] block');
  assert.ok(Object.keys(greenDarkSystem).length > 0, 'the Green dark block has tokens');
  assert.ok(fs.existsSync(DOC), 'docs/designs/ui-design-system.md exists');
  const rows = fs.readFileSync(DOC, 'utf8').split('\n').filter((l) => l.startsWith('| `--'))
    .map((l) => l.split('|').slice(1, 6).map((c) => c.trim().replace(/^`|`$/g, '')));
  // A cell of `—` is a token that palette does not set.
  const column = (i) => Object.fromEntries(rows.map((r) => [r[0], r[i]]).filter(([, v]) => v !== '—'));
  for (const [i, [name, set]] of PALETTES.entries()) assert.deepEqual(column(i + 1), set, `the ${name} column equals the shell's ${name} tokens`);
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
  assert.match(style, /\n\.empty-state\{/, 'the shared .empty-state class is defined');
  assert.match(style, /\n\.is-loading\{/, 'the shared .is-loading class is defined');
  for (const banned of ['@font-face', 'url(', 'http']) assert.ok(!style.includes(banned), `the style has no ${banned}`);
});

test('Chromatic Motion moves gently, by the clock and by scrolling, and stops for reduced motion', () => {
  // The backdrop drifts by the clock from --drift-at, which the head script sets, so a reload keeps its place.
  assert.match(style, /\n\.aura\{[^}]*animation:hb-drift var\(--drift\)/, 'the colour fields drift');
  assert.match(page, /<div class="backdrop" data-scene="[a-z]+" aria-hidden="true">/, 'the page carries the backdrop with its scene');
  // Scroll motion lives only inside the no-preference and scroll-timeline guards.
  const guard = '@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){';
  const at = style.indexOf(guard);
  assert.ok(at > 0, 'the scroll-driven rules are guarded');
  const outside = style.slice(0, at) + style.slice(style.indexOf('}}', style.indexOf('hb-reveal linear both', at)) + 2);
  assert.ok(!/animation-timeline:/.test(outside), 'no scroll timeline outside the guard');
  for (const name of ['hb-grow', 'hb-photo', 'hb-split', 'hb-hue', 'hb-reveal']) assert.ok(style.slice(at).includes(name), `the guard runs ${name}`);
  // Under reduced motion every time-based animation stops.
  const reduce = /@media \(prefers-reduced-motion: reduce\)\{([^{]*)\{animation:none\}/.exec(style)?.[1] ?? '';
  for (const part of ['.is-loading', '.live-dot', '.waiting-bar', '.aura', '.streaks']) assert.ok(reduce.split(',').includes(part), `reduced motion stops ${part}`);
});

// DH-1859: every view carries the backdrop and, behind its title, its family's photo in both grades; the families are the
// ones credits.json names, so a view's label is in its scene's family (All projects is the Setup family's).
test("every view carries the backdrop and its family's title photo", () => {
  const family = new Map(CREDITS.files.map((f) => [f.file.slice(0, f.file.lastIndexOf('-')), f.family]));
  const pages = [...REGISTERED.filter((v) => v.label).map((v) => [v.id, v.label, false]), ['overview', 'All projects', true]];
  for (const [id, label, all] of pages) {
    const html = shell([project], project, id, '', { views: REGISTERED, pagePort: 1, running: 0, all });
    const scene = SCENES[all ? 'all' : id];
    assert.ok(family.get(scene)?.includes(label), `${label}: its scene ${scene} serves the family ${family.get(scene)}`);
    assert.ok(html.includes(`<div class="backdrop" data-scene="${scene}" aria-hidden="true">`), `${label}: the backdrop of its scene`);
    for (const mode of ['dark', 'light']) assert.ok(html.includes(`<img class="photo-${mode}" src="/hb-ui/photo/${scene}-${mode}.webp"`), `${label}: the ${mode} photo`);
  }
});
