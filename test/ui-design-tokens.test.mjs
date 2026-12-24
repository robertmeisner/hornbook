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
import { HEX, contrast, palettes, rules } from './ui-palette.mjs';

const DOC = new URL('../docs/designs/ui-design-system.md', import.meta.url);
const project = { key: 'p', name: 'P' };
const page = shell([project], project, 'backlog', '', { views: [], pagePort: 1, running: 0 });
const style = page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>'));

const { light, lightChosen, darkChosen, darkSystem, greenChosen, greenDarkSystem, dark, green, greenDark, PALETTES } = palettes(style);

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
  // DH-1999: Light is the dark look in daylight: a tinted lilac ground with white cards and tinted inner rows.
  assert.equal(light['--bg'], '#e2ddf1', 'the Light ground is tinted lilac, not near-white');
  assert.equal(light['--panel'], '#ffffff', 'the Light cards are white');
  assert.equal(light['--panel-2'], '#ece8f8', 'the Light inner rows are tinted');
  assert.equal(light['--accent'], '#5a1fc8', 'the Light accent is violet');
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

// DH-1999: Dark's tokens as they were before Light was redone; only --hue-turn and the photo veils are new.
const DARK_BEFORE = '--bg:#07060e;--panel:#13111f;--panel-2:#1c1930;--line:#2c2846;--text:#f4f1ff;--muted:#b1aacb;--accent:#c6aaff;--accent-soft:#2a1d52;--badge-bg:#2a1d52;--brand:#ffc2e6;--done:#7cf0c4;--done-bg:#0e2a22;--trouble:#ff8fab;--trouble-text:#ff9db5;--trouble-bg:#3a1224;--warn:#ffc36e;--warn-bg:#33230b;--elev-1:0 1px 2px rgba(0,0,0,.5);--elev-2:0 10px 28px rgba(0,0,0,.5);--elev-3:0 22px 52px rgba(0,0,0,.6);--dot:#9a92b8;--stage-idea:#8b84a8;--stage-refining:#f59e0b;--stage-ready:#14b8a6;--stage-implementing:#6c6ff2;--stage-review:#a855f7;--stage-verify:#06b6d4;--stage-acceptance:#ec4899;--stage-done:#10b981;--stage-closed:#9ca3af;--ok-step:#0f2620;--ok-step-line:#1f5a45;--bad-step:#2b1220;--glass:rgba(19,17,31,.74);--glass-2:rgba(30,27,52,.72);--glass-line:rgba(255,255,255,.09);--glass-hi:inset 0 1px 0 rgba(255,255,255,.06);--sheen:rgba(255,255,255,.07);--chroma-1:#ff2e88;--chroma-2:#7c5cff;--chroma-3:#22d3ee;--chroma-4:#ffb347;--chroma:linear-gradient(100deg,#ff2e88,#7c5cff 48%,#22d3ee);--chroma-strong:linear-gradient(100deg,#c2185b,#6d28d9 52%,#0e7490);--chroma-soft:linear-gradient(100deg,rgba(255,46,136,.18),rgba(124,92,255,.18) 50%,rgba(34,211,238,.18));--brand-text:linear-gradient(100deg,#ff7ac0,#c6aaff 50%,#67e8f9);--glow:0 10px 34px rgba(124,92,255,.28);--ca-1:rgba(255,46,136,.45);--ca-2:rgba(34,211,238,.45);--ground:linear-gradient(160deg,#0c0a18,#07060e 55%,#050a12);--aura-opacity:.4;--streak-opacity:.55;--grain-opacity:.09;--photo-opacity:.82';

test('phone title photos use the palette veil', () => {
  assert.equal(light['--photo-veil-phone'], 'color-mix(in srgb,var(--bg) 64%,transparent)');
  for (const set of [green, greenDark]) assert.equal(set['--photo-veil-phone'], 'none');
  assert.match(style, /@media \(max-width:760px\)\{(?:[^{}]*\{[^}]*\})*\.view-photo::after\{background:var\(--photo-veil-phone\)\}/);
});

test('the Documents note wraps before the bright part of the photo', () => {
  assert.match(REGISTERED.find((v) => v.id === 'docs').style, /\.docs-left-out\{[^}]*max-width:72ch[;}]/);
});

test('Dark keeps every colour, and each palette sets how far the backdrop hue turns and how the title photo is veiled', () => {
  const before = Object.fromEntries(DARK_BEFORE.split(';').map((d) => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1)]));
  const { '--hue-turn': turn, '--photo-veil': veil, '--photo-veil-phone': phone, ...rest } = darkChosen;
  assert.deepEqual(rest, before, 'every other Dark token keeps its value');
  assert.equal(phone, 'color-mix(in srgb,var(--bg) 50%,transparent)');
  assert.equal(turn, '1', 'Dark turns the backdrop hue in full');
  assert.equal(veil, 'linear-gradient(100deg,color-mix(in srgb,var(--bg) 72%,transparent),transparent 58%)', "Dark's veil is the earlier scrim");
  assert.equal(light['--hue-turn'], '.15', 'Light turns the backdrop hue a little');
  assert.equal(light['--photo-veil'], 'linear-gradient(100deg,color-mix(in srgb,var(--bg) 88%,transparent) 20%,color-mix(in srgb,var(--bg) 55%,transparent) 62%,transparent 88%)', 'Light has its own veil');
  for (const [name, set] of [['Green', green], ['Green dark', greenDark]]) {
    assert.equal(set['--hue-turn'], '0', `${name} does not turn the hue`);
    assert.equal(set['--photo-veil'], 'none', `${name} has no veil`);
  }
  assert.match(style, /\n\.view-photo::after\{[^}]*background:var\(--photo-veil\)/, 'the scrim over the photo is the palette veil');
  assert.match(style, /\n\.backdrop\{filter:hue-rotate\(calc\(var\(--scene-hue,0deg\) \* var\(--hue-turn\)\)\)\}/, 'the backdrop turns its scene hue by --hue-turn');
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
// ones credits.json names, so a view's label is in its scene's family (All projects is the Setup family's). Fun mode is a
// page of its own outside the frame (DH-2888), with no title photo.
test("every view carries the backdrop and its family's title photo", () => {
  const family = new Map(CREDITS.files.map((f) => [f.file.slice(0, f.file.lastIndexOf('-')), f.family]));
  for (const [name, set] of [['Light', light], ['Dark', dark]]) assert.match(set['--photo-veil'], /^linear-gradient\([^]*var\(--bg\)/, `${name}: a veil of the ground colour lies over the photo where the title sits`);
  // DH-1999: in Light four scenes show their dark photo turned to daylight (the tunnel's also tinted); figure and horizon keep their light photo.
  const turned = { trails: 'turned', tunnel: 'turned tinted', dancer: 'turned', prism: 'turned' };
  assert.match(style, /\n\.view-photo \.turned\{filter:invert\(1\) hue-rotate\(180deg\) saturate\(1\.05\)\}/, 'a turned photo is inverted and its hue turned back');
  assert.match(style, /\n\.view-photo \.turned\.tinted\{filter:invert\(1\) grayscale\(1\) sepia\(\.35\) hue-rotate\(215deg\) saturate\(2\.2\)\}/, 'a tinted photo is also toned violet');
  const pages = [...REGISTERED.filter((v) => v.label && v.id !== 'fun').map((v) => [v.id, v.label, false]), ['overview', 'All projects', true]];
  for (const [id, label, all] of pages) {
    const html = shell([project], project, id, '', { views: REGISTERED, pagePort: 1, running: 0, all });
    const scene = SCENES[all ? 'all' : id];
    assert.ok(family.get(scene)?.includes(label), `${label}: its scene ${scene} serves the family ${family.get(scene)}`);
    assert.ok(html.includes(`<div class="backdrop" data-scene="${scene}" aria-hidden="true">`), `${label}: the backdrop of its scene`);
    assert.ok(html.includes(`<img class="photo-dark" src="/hb-ui/photo/${scene}-dark.webp"`), `${label}: the dark photo`);
    const lightImg = turned[scene] ? `<img class="photo-light ${turned[scene]}" src="/hb-ui/photo/${scene}-dark.webp"` : `<img class="photo-light" src="/hb-ui/photo/${scene}-light.webp"`;
    assert.ok(html.includes(lightImg), `${label}: the light photo ${lightImg}`);
  }
});

// DH-1859: glass is translucent, so each text colour is measured on the glass (and inner rows on --glass-2 over it)
// composited over every colour the backdrop shows: the --ground stops, and each colour field at --aura-opacity over
// them, turned by each scene's hue and along the hue the scroll travels (the grain, at a few per cent, is left out).
const rgba = (c) => {
  const m = /^rgba?\(([^)]*)\)$/.exec(c);
  if (m) { const [r, g, b, a = 1] = m[1].split(',').map(Number); return [r, g, b, a]; }
  let h = c.slice(1);
  if (h.length === 3) h = [...h].map((x) => x + x).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1);
};
const over = (top, bottom) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
const hex = (c) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
// The CSS hue-rotate() matrix (Filter Effects), clamped to the colour range.
function hueRotate([r, g, b, a], deg) {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const m = [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072];
  return [0, 3, 6].map((i) => Math.min(255, Math.max(0, m[i] * r + m[i + 1] * g + m[i + 2] * b))).concat(a);
}

test('every Light and Dark text colour reaches WCAG AA on the glass over each backdrop colour', () => {
  const scenes = [0, ...[...style.matchAll(/\.backdrop\[data-scene=[a-z]+\]\{--scene-hue:(-?\d+)deg\}/g)].map((m) => Number(m[1]))];
  const travel = Number(/@keyframes hb-hue\{[^}]*\}to\{filter:hue-rotate\(calc\(\(var\(--scene-hue,0deg\) \+ (\d+)deg\) \* var\(--hue-turn\)\)\)\}\}/.exec(style)?.[1]);
  assert.ok(scenes.length > 1 && travel > 0, `the scene hues (${scenes}) and the scroll hue travel (${travel}deg) are read from the style`);
  for (const [name, set] of [['Light', light], ['Dark', dark]]) {
    const stops = (set['--ground'] ?? '').match(/#[0-9a-f]{3,6}\b/g) ?? [];
    assert.ok(stops.length >= 2, `${name} --ground is a gradient of colours`);
    const aura = Number(set['--aura-opacity']);
    assert.ok(aura > 0, `${name} shows its colour fields`);
    // DH-1999: the backdrop turns each scene hue and the scroll's travel by the palette's --hue-turn.
    const turn = Number(set['--hue-turn']);
    assert.ok(turn > 0 && turn <= 1, `${name} --hue-turn (${set['--hue-turn']}) is a share of the hue`);
    const backdrop = stops.map(rgba).flatMap((g) => [g, ...['--chroma-1', '--chroma-2', '--chroma-3'].map((k) => over([...rgba(set[k]).slice(0, 3), aura], g))]);
    for (const hue of scenes.flatMap((h) => [h, h + travel / 2, h + travel].map((d) => d * turn))) {
      for (const colour of backdrop.map((c) => hueRotate(c, hue))) {
        const glass = over(rgba(set['--glass']), colour);
        for (const [surface, ground] of [['--glass', glass], ['--glass-2', over(rgba(set['--glass-2']), glass)]]) {
          for (const fg of ['--text', '--muted', '--accent', '--warn', '--done', '--trouble-text']) {
            const ratio = contrast(set[fg], hex(ground));
            assert.ok(ratio >= 4.5, `${name} ${fg} on ${surface} over ${hex(colour)} (hue ${hue}deg) is ${ratio.toFixed(2)}:1, under 4.5:1`);
          }
        }
      }
    }
  }
});

test('the backdrop moves slowly, and reduced motion stops every animation the style declares', () => {
  const guard = '@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){';
  const at = style.indexOf(guard);
  const end = style.indexOf('}}', style.indexOf('hb-reveal linear both', at)) + 2;
  const outside = style.slice(0, at) + style.slice(end);
  const reduce = new Set((/@media \(prefers-reduced-motion: reduce\)\{([^{]*)\{animation:none\}/.exec(style)?.[1] ?? '').split(/,(?![^(]*\))/));
  const animated = rules(outside.replace(/@keyframes [\w-]+\{(?:[^{}]*\{[^{}]*\})*\}/g, ''))
    .filter(([, body]) => /(?:^|;)animation:(?!none)/.test(body));
  assert.ok(animated.length >= 5, `the style declares its animations: ${animated.map(([s]) => s).join(' | ')}`);
  for (const [selectors] of animated) for (const s of selectors) assert.ok(reduce.has(s), `reduced motion stops ${s}`);
  // Every time-based backdrop animation, inside the guard or not, runs 20 seconds or longer.
  for (const [name, set] of [['Light', light], ['Dark', dark]]) {
    const backdrop = rules(style).filter(([selectors, body]) => selectors.some((s) => /^\.(?:backdrop|aura|streaks|grain)/.test(s)) && /(?:^|;)animation:(?!none)/.test(body));
    assert.ok(backdrop.length >= 2, 'the backdrop has animations');
    for (const [selectors, body] of backdrop) {
      for (const item of /(?:^|;)animation:([^;]*)/.exec(body)[1].split(/,(?![^(]*\))/)) {
        const time = /\s(var\(--[\w-]+\)|\d*\.?\d+m?s)(?=\s|$)/.exec(item)?.[1];
        if (!time) { assert.match(body, /animation-timeline:/, `${selectors}: ${item} without a duration follows the scroll`); continue; }
        const value = time.startsWith('var(') ? set[time.slice(4, -1)] : time;
        const seconds = value?.endsWith('ms') ? parseFloat(value) / 1000 : parseFloat(value);
        assert.ok(seconds >= 20, `${name} ${selectors}: ${item.trim()} runs ${value}, under 20s`);
      }
    }
  }
});

test('the backdrop is drawn without an image address', () => {
  const backdrop = page.slice(page.indexOf('<div class="backdrop"'), page.indexOf('<div class="app">'));
  assert.ok(backdrop.includes('<i class="grain"></i>'), 'the backdrop carries the grain');
  assert.ok(!backdrop.includes('url('), `the backdrop markup names no url(): ${backdrop}`);
  const grain = /\n\.grain\{([^}]*)\}/.exec(style)?.[1] ?? '';
  assert.match(grain, /repeating-(?:radial|conic)-gradient\(/, 'the grain is drawn from gradients');
});

// DH-1859: Green stays as it was. The value a Green page gets for a selector's property: the last declaration in the
// base style for that exact selector, or the same selector under :where(:root[data-theme=green]), outside any media
// block; a rule scoped to Light and Dark does not count.
function underGreen(selector, prop) {
  const flat = style.replace(/\/\*[^]*?\*\//g, '').replace(/@(?:media|supports)[^{]*\{(?:[^{}]*\{[^{}]*\})*\}/g, '').replace(/@keyframes [\w-]+\{(?:[^{}]*\{[^{}]*\})*\}/g, '');
  let value;
  for (const [selectors, body] of rules(flat)) {
    if (!selectors.some((s) => s === selector || s === `:where(:root[data-theme=green]) ${selector}`)) continue;
    const m = new RegExp(`(?:^|;)${prop.replace(/[-[\]]/g, '\\$&')}:([^;]*)`).exec(body);
    if (m) value = m[1];
  }
  return value;
}

test('Green keeps its earlier shape, buttons, stage dots, titles and focus ring, with no scroll motion', () => {
  for (const [name, set] of [['Green', green], ['Green dark', greenDark]]) {
    assert.equal(set['--radius'], '10px', `${name} keeps its 10px radius`);
    assert.equal(set['--radius-lg'], '14px', `${name} keeps its 14px large radius`);
  }
  for (const [selector, prop, value] of [
    ['button.control', 'background', 'var(--accent)'], ['button.control', 'color', 'var(--panel)'], ['button.control', 'box-shadow', 'none'],
    ['button.control:hover', 'filter', 'none'],
    // DH-1845: the stage dots come from the palette's stage tokens.
    ['[data-stage=IMPLEMENTING]', '--dot', 'var(--stage-implementing)'], ['[data-stage=DONE]', '--dot', 'var(--stage-done)'],
    ['h1', 'font-size', '22px'], ['h1', 'font-weight', '650'], ['h1', 'text-shadow', 'none'],
    ['.section-link.on', 'box-shadow', 'none'], ['.section-link.on', 'color', 'var(--accent)'],
    ['.needs-list li', 'border-left', '4px solid var(--warn)'], ['.needs-you', 'border-radius', 'var(--radius)'],
    ['.card', 'border-radius', '12px'], ['.card', 'background', 'var(--panel)'], ['.card::after', 'content', 'none'],
    ['.main', 'padding', 'clamp(20px,3vw,32px)'],
  ]) assert.equal(underGreen(selector, prop), value, `under Green ${selector} keeps ${prop}: ${value}`);
  assert.ok(!/(?:^|\})\s*:focus-visible\{[^}]*box-shadow/.test(style), 'the base focus ring has no halo');
  assert.match(style, /:where\(:root:not\(\[data-theme=green\]\)\) :focus-visible\{box-shadow:/, 'the halo is Light and Dark only');
  const guard = '@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){';
  const inside = style.slice(style.indexOf(guard) + guard.length, style.indexOf('}}', style.indexOf('hb-reveal linear both', style.indexOf(guard))) + 1);
  for (const [selectors] of rules(inside)) for (const s of selectors) assert.ok(s.startsWith(':where(:root:not([data-theme=green])) '), `scroll motion skips Green: ${s}`);
});

// DH-1947: while the page is awake, the colour fields and the streaks change at most once a second, since each move
// redraws, recolours and blurs the whole backdrop under the glass.
const animationItems = (css, name) => rules(css).flatMap(([selectors, body]) => (/(?:^|;)animation:([^;]*)/.exec(body)?.[1] ?? '')
  .split(/,(?![^(]*\))/).filter((item) => item.trim().startsWith(`${name} `)).map((item) => [selectors.join(','), item.trim()]));

test('the colour fields and streaks move in steps of a second or more', () => {
  for (const [name, set] of [['Light', light], ['Dark', dark]]) {
    for (const keyframes of ['hb-drift', 'hb-streak']) {
      const found = animationItems(style, keyframes);
      assert.ok(found.length >= 2, `${keyframes} runs in the style`);
      for (const [selectors, item] of found) {
        const time = /\s(var\(--[\w-]+\)|\d*\.?\d+s)(?=\s|$)/.exec(item)[1];
        const seconds = parseFloat(time.startsWith('var(') ? set[time.slice(4, -1)] : time);
        const steps = Number(/\ssteps\((\d+)(?:,\s*[\w-]+)?\)(?=\s|$)/.exec(item)?.[1]);
        assert.ok(steps > 0 && seconds / steps >= 1, `${name} ${selectors}: ${item} moves in steps of a second or more`);
      }
    }
  }
});

// DH-1947: every other sign that moves without end (the pulsing dots, the loading and waiting bars, the light along a
// running step) changes 4 to 8 times a second, not on every frame: drawn 60 times a second it kept the graphics card busy
// redrawing the frosted panels under it. A keyframe segment is the gap between two neighbouring offsets, the implied 0%
// and 100% counted, so the changes a second are steps(n) × segments ÷ seconds.
test('every endless sign changes 4 to 8 times a second, never on every frame', () => {
  const sheets = [style, ...REGISTERED.map((v) => v.style ?? '')];
  const segments = new Map();
  for (const css of sheets) {
    for (const [, name, inner] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      const offsets = new Set([0, 100]);
      for (const [, head] of inner.matchAll(/([^{}]+)\{/g)) {
        for (const at of head.split(',')) offsets.add(at.trim() === 'from' ? 0 : at.trim() === 'to' ? 100 : parseFloat(at));
      }
      segments.set(name, offsets.size - 1);
    }
  }
  const signs = new Map();
  for (const css of sheets) {
    for (const [selectors, body] of rules(css)) {
      for (const item of (/(?:^|;)animation:([^;]*)/.exec(body)?.[1] ?? '').split(/,(?![^(]*\))/).map((s) => s.trim())) {
        const name = item.split(/\s+/)[0];
        if (!/(?:^|\s)infinite(?:\s|$)/.test(item) || name === 'hb-drift' || name === 'hb-streak') continue;
        signs.set(name, [...(signs.get(name) ?? []), [selectors.join(','), item]]);
      }
    }
  }
  const named = ['hb-pulse', 'hb-loading', 'hb-slide', 'ov-flow', 'hb-wf-streak', 'hb-wf-row-streak'];
  for (const name of named) assert.ok(signs.has(name), `${name} runs as an endless sign`);
  for (const name of [...named, ...[...signs.keys()].filter((n) => !named.includes(n))]) {
    assert.ok(segments.get(name) > 0, `${name} has keyframes`);
    for (const [selectors, item] of signs.get(name)) {
      const seconds = parseFloat(/(?:^|\s)(\d*\.?\d+)s(?=\s|$)/.exec(item)?.[1]);
      const steps = Number(/(?:^|\s)steps\((\d+)(?:,\s*[\w-]+)?\)(?=\s|$)/.exec(item)?.[1]);
      const rate = (steps * segments.get(name)) / seconds;
      assert.ok(rate >= 4 && rate <= 8, `${name} at ${selectors}: ${item} changes ${rate.toFixed(1)} times a second, not 4 to 8`);
    }
  }
});
