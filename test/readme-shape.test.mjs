// DH-1536: the README leads with what Hornbook gives a team, in pictures and plain words, and keeps its feature list
// short; the feature detail lives in docs/guide/features.md.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const README = read('README.md');

// The lines under `## <title>` up to the next heading of any level, or null when there is no such heading.
function section(text, title) {
  const lines = text.split('\n');
  const at = lines.indexOf(`## ${title}`);
  if (at === -1) return null;
  const end = lines.findIndex((line, i) => i > at && /^#{1,6} /.test(line));
  return lines.slice(at + 1, end === -1 ? undefined : end);
}
const bullets = (lines) => lines.filter((line) => /^\s*[-*] /.test(line));

// The repository-relative target (with its #anchor) of every relative link in a Markdown file.
function links(file) {
  return [...read(file).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^[a-z][a-z0-9+.-]*:/i.test(t)).map((t) => {
    const [rel, anchor] = t.split('#');
    const to = rel ? path.relative(ROOT, path.resolve(ROOT, path.dirname(file), rel)).split(path.sep).join('/') : file;
    return anchor === undefined ? to : `${to}#${anchor}`;
  });
}

test('What you get is a heading with at most eight one-line bullets of at most 200 characters', () => {
  const lines = section(README, 'What you get');
  assert.ok(lines, 'README.md has a `## What you get` heading');
  const items = bullets(lines);
  assert.ok(items.length >= 1 && items.length <= 8, `${items.length} bullets`);
  for (const line of items) assert.ok(line.length <= 200, `${line.length} characters: ${line.slice(0, 80)}`);
  assert.deepEqual(lines.filter((line) => line.trim() && !items.includes(line)), [], 'every line of the list is a bullet of its own');
});

test('every image under docs/assets that the README shows has alt text of 40 characters or more', () => {
  const images = [
    ...[...README.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map((m) => ({ alt: m[1], src: m[2] })),
    ...[...README.matchAll(/<img\b[^>]*>/g)].map(([tag]) => ({ alt: /\balt="([^"]*)"/.exec(tag)?.[1] ?? '', src: /\bsrc="([^"]*)"/.exec(tag)?.[1] ?? '' })),
  ].filter((image) => image.src.startsWith('docs/assets/'));
  assert.ok(images.length >= 4, `${images.length} images under docs/assets`);
  for (const { alt, src } of images) assert.ok(alt.length >= 40, `${src}: alt text of ${alt.length} characters`);
});

// The link targets of the What you get bullets at the claim baseline f7aa0ccf76a0 (`git show <baseline>:README.md`).
// DH-2415 moved the measuring sections from docs/guide/runs.md to docs/guide/measuring.md; those targets moved, they did not go away.
// DH-3004 did the same with the Overview, the first page of hb ui: its place in the list is Live's.
const BASELINE_TARGETS = [
  'docs/guide/runs.md#seeing-what-is-going-on', 'docs/guide/ui-fun-mode.md', 'docs/guide/ui-tasks.md', 'docs/guide/ui-tasks.md#links',
  'docs/guide/ui-workflows.md', 'docs/guide/ui-documents.md', 'docs/guide/ui-improvements.md', 'docs/guide/ui-metrics.md',
  'docs/guide/ui-setup.md', 'docs/guide/ui-decisions.md', 'docs/guide/ui-manual.md', 'docs/guide/models.md#context-compaction-in-steps',
  'docs/guide/models.md', 'docs/guide/measuring.md#model-cohorts-and-cross-cohort-views', 'docs/guide/measuring.md#measuring-task-flow-from-ledger-history',
  'docs/guide/measuring.md#comparing-local-run-counts', 'docs/guide/measuring.md#time-spent-on-checks-and-workflow-steps',
  'docs/guide/measuring.md#tool-and-harness-component-use', 'docs/guide/measuring.md#delivery-quality-from-recorded-builds-and-reviews',
  'docs/guide/measuring.md#comparing-before-and-after-a-recorded-change', 'docs/guide/measuring.md#profiling-a-task', 'docs/guide.md#subscription-quota',
  'docs/guide/checks.md', 'docs/guide/retro.md', 'docs/guide/roles.md#the-optimisation-log', 'docs/guide/runs.md',
];

test('every link of the old feature list is kept on the features page or in the README, and the guide links the page', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/guide/features.md')), 'docs/guide/features.md exists');
  const kept = new Set([...links('docs/guide/features.md'), ...links('README.md')]);
  assert.deepEqual(BASELINE_TARGETS.filter((target) => !kept.has(target)), []);
  assert.ok(links('docs/guide.md').some((target) => target.startsWith('docs/guide/features.md')), 'docs/guide.md links docs/guide/features.md');
});

test('each value point under Why a team uses it ends with a link to the page and heading that show it', () => {
  const lines = section(README, 'Why a team uses it');
  assert.ok(lines, 'README.md has a `## Why a team uses it` heading');
  const items = bullets(lines);
  assert.ok(items.length >= 3 && items.length <= 4, `${items.length} value points`);
  for (const line of items) {
    const m = /\]\(([^)#\s]+\.md)#([^)\s]+)\)$/.exec(line);
    assert.ok(m, `ends with a link to a heading: ${line.slice(0, 80)}`);
    const headings = [...read(m[1]).matchAll(/^#{1,6} (.+)$/gm)].map(([, title]) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-'));
    assert.ok(headings.includes(m[2]), `${m[1]} has the heading ${m[2]}`);
  }
});

test('a reader of the README meets no internal task number outside the address of a link', () => {
  const visible = README.replace(/\]\([^)]*\)/g, ']').replace(/\b(?:src|srcset|href)="[^"]*"/g, '');
  assert.deepEqual(visible.match(/.{0,40}\bDH-\d+/gi) ?? [], []);
});

// DH-3064: who may land on the branch is a setting the agent makes; a person who reads the README chooses the branch only.
test('the README leaves integration.allow and the ledger default to step 4 of Start here', () => {
  assert.doesNotMatch(README, /integration\.allow|ledger default/);
  const step = read('docs/readme-reference.md').match(/^4\. [\s\S]*?(?=^5\. )/m)[0];
  assert.match(step, /`integration\.allow`/);
  assert.match(step, /Integration branch recorded/);
});

// DH-1536 rework: at 1440x900 the note, the logo and the 740-px hero filled the first screen and pushed the promise, the
// value points and the How it works picture one and two screens down, so the README leads with them and the hero follows.
test('the promise, the value points and a short How it works picture come before the hero and the For AI agents note', () => {
  const at = (needle) => { const i = README.indexOf(needle); assert.ok(i >= 0, `README.md holds ${needle}`); return i; };
  const points = /^## Why a team uses it\n\n(?:[-*] .*\n)+/m.exec(README);
  assert.ok(points, 'README.md lists the value points under `## Why a team uses it`');
  const lead = Math.max(at('Hornbook lets a team'), at('docs/assets/readme-how-it-works.svg'), points.index + points[0].length);
  assert.match(README, /^Hornbook lets a team .*\n\n▶ \*\*\[[^\]]+\]\(https:\/\/youtu\.be\/FYKSKWNPIpE\)\*\* \(5 minutes\)\n\n<picture>\n.*\n.*docs\/assets\/readme-how-it-works\.svg/m,
    'the link to the film, with its length, stands between the first paragraph and the How it works picture');
  const live = at('site/img/live-dark.webp');
  assert.ok(live > lead && live < at('> [!NOTE]'), 'the picture of the app stands between the value points and the note for AI agents');
  for (const later of ['docs/assets/hero.png', '> [!NOTE]']) assert.ok(at(later) > lead, `${later} comes after the promise, the value points and the How it works picture`);
  const height = Number(/<svg\b[^>]*\bheight="(\d+)"/.exec(read('docs/assets/readme-how-it-works.svg'))?.[1]);
  assert.ok(height <= 130, `the How it works picture is ${height} px tall; at most 130 keeps it on the first screen with the value points`);
});

// DH-1652: on a phone GitHub fits a 740 px picture into a column of about 341 px, so the README offers a narrow drawing
// of each picture there, and the wide drawing on a wider window.
const DRAWN = ['readme-how-it-works', 'readme-before-after'];
// Each picture's wide and narrow file: the drawings, and the pictures of the app that the website shows too.
const PICTURES = [...DRAWN.map((name) => [`docs/assets/${name}.svg`, `docs/assets/${name}-narrow.svg`]),
  ...['live', 'board', 'steps'].map((name) => [`site/img/${name}-dark.webp`, `site/img/${name}-small-dark.webp`])];

test('each narrow drawing keeps every text size at 11 px or more in a 341 px column', () => {
  for (const name of DRAWN) {
    const svg = read(`docs/assets/${name}-narrow.svg`);
    const width = Number(/<svg\b[^>]*\bwidth="(\d+(?:\.\d+)?)"/.exec(svg)?.[1]);
    assert.ok(width > 0, `${name}-narrow.svg declares its width`);
    const style = /<style>([\s\S]*?)<\/style>/.exec(svg)?.[1] ?? '';
    const sizes = [...style.matchAll(/\bfont(?:-size)?:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    assert.ok(sizes.length >= 2, `${name}-narrow.svg declares its text sizes in its style`);
    for (const size of sizes) {
      const shown = size * Math.min(1, 341 / width);
      assert.ok(shown >= 11, `${name}-narrow.svg: ${size} px text shows at ${shown.toFixed(1)} px`);
    }
    assert.ok(!/<(?:text|tspan)\b[^>]*\b(?:font-size|style)=/.test(svg), `${name}-narrow.svg sets no text size outside its style`);
  }
});

test('the README shows each picture as a <picture> with the narrow file for a window up to 700 px', () => {
  const pictures = [...README.matchAll(/<picture>([\s\S]*?)<\/picture>/g)].map((m) => m[1]);
  for (const [wide, narrow] of PICTURES) {
    const picture = pictures.find((inner) => inner.includes(narrow));
    assert.ok(picture, `README.md has a <picture> naming ${narrow}`);
    const source = /<source\b[^>]*>/.exec(picture)?.[0] ?? '';
    assert.ok(source.includes('media="(max-width: 700px)"') && source.includes(`srcset="${narrow}"`), `${narrow}: ${source}`);
    const img = /<img\b[^>]*>/.exec(picture)?.[0] ?? '';
    assert.ok(img.includes(`src="${wide}"`), `${narrow}: the <img> names the wide file: ${img}`);
    const alt = /\balt="([^"]*)"/.exec(img)?.[1] ?? '';
    assert.ok(alt.length >= 40, `${wide}: alt text of ${alt.length} characters`);
    for (const file of [wide, narrow]) assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} exists`);
  }
});
