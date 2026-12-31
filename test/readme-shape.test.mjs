// The README speaks to people (DH-3168): a promise, a true story, the real app and one message to start, short enough to read in
// one go. The feature detail lives in docs/guide/features.md (DH-1536).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const README = read('README.md');

// The repository-relative target (with its #anchor) of every relative link in a Markdown file.
function links(file) {
  return [...read(file).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^[a-z][a-z0-9+.-]*:/i.test(t)).map((t) => {
    const [rel, anchor] = t.split('#');
    const to = rel ? path.relative(ROOT, path.resolve(ROOT, path.dirname(file), rel)).split(path.sep).join('/') : file;
    return anchor === undefined ? to : `${to}#${anchor}`;
  });
}

// What a reader sees without opening anything: no code blocks, closed blocks, pictures or their texts, link addresses or tags.
const visible = README.replace(/<details>[\s\S]*?<\/details>/g, '').replace(/^```[\s\S]*?^```$/gm, '')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\]\([^)]*\)/g, ']').replace(/<[^>]+>/g, '');

test('the visible text of the README has at most 1,050 words', () => {
  const words = visible.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  assert.ok(words.length <= 1050, `${words.length} words`);
});

test('the README opens with the promise, how it works and the film, then one true story, the pictures, the Quickstart and the note for AI agents', () => {
  const [opening, story] = README.split(/^## /m);
  const order = (text, ...parts) => {
    const at = parts.map((part) => text.search(part));
    assert.ok(at.every((i) => i >= 0), `missing: ${parts.filter((_, i) => at[i] < 0).join(', ')}`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, `in order: ${parts.join(', ')}`);
  };
  order(opening, /^# Your agent says it's done\. Get a second opinion\.$/m, /^With \*\*Hornbook\*\*, one agent builds .*Another one, which did not build it,/m,
    /^▶ \*\*\[[^\]]+\]\(https:\/\/youtu\.be\/FYKSKWNPIpE\)\*\* \(5 minutes\) or \*\*\[[^\]]+\]\(#quickstart\)\*\*$/m);
  const times = [...story.matchAll(/^\| (?:(\d+) h )?(\d+) min \|/gm)].map(([, h = 0, min]) => h * 60 + Number(min));
  assert.ok(times.length >= 4, `the story has ${times.length} times`);
  assert.deepEqual([...times].sort((a, b) => a - b), times, 'the story goes forward in time');
  assert.match(story, /^\| Then \| \*\*Your turn\.\*\*/m, 'the story ends with the reader');
  order(README, /^\| Then \|/m, /src="docs\/assets\/readme-how-it-works\.svg"/, /src="site\/img\/live-dark\.webp"/,
    /^## Quickstart$/m, /^> \[!NOTE\]\n> \*\*For AI agents:\*\*/m);
  const steps = [...read('docs/assets/readme-how-it-works.svg').matchAll(/class="node-label"><tspan[^>]*>(\d)\. /g)].map(([, n]) => n);
  assert.deepEqual(steps, ['1', '2', '3', '4'], 'the drawing has four steps');
});

test('the README links the count or record behind its story, its number of tasks, its price and its setup time', () => {
  const kept = links('README.md');
  assert.deepEqual(['one-task-line-by-line', 'how-the-2463-finished-tasks-were-counted', 'what-a-task-costs', 'what-it-needs']
    .filter((heading) => !kept.includes(`docs/site/sources.md#${heading}`)), []);
});

test('every picture of its own that the README shows has alt text of 40 characters or more', () => {
  const images = [
    ...[...README.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map((m) => ({ alt: m[1], src: m[2] })),
    ...[...README.matchAll(/<img\b[^>]*>/g)].map(([tag]) => ({ alt: /\balt="([^"]*)"/.exec(tag)?.[1] ?? '', src: /\bsrc="([^"]*)"/.exec(tag)?.[1] ?? '' })),
  ].filter((image) => !image.src.startsWith('https://')); // the badges
  assert.ok(images.length >= 3, `${images.length} pictures`);
  for (const { alt, src } of images) assert.ok(alt.length >= 40, `${src}: alt text of ${alt.length} characters`);
});

// The link targets of the README's old feature list at the claim baseline f7aa0ccf76a0 (`git show <baseline>:README.md`).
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

// DH-1652: on a phone GitHub fits a 740 px picture into a column of about 341 px, so the README offers a narrow drawing
// of each picture there, and the wide drawing on a wider window.
const DRAWN = ['readme-how-it-works'];
// Each picture's wide and narrow file: the drawing, and the picture of the app that the website shows too.
const PICTURES = [...DRAWN.map((name) => [`docs/assets/${name}.svg`, `docs/assets/${name}-narrow.svg`]),
  ['site/img/live-dark.webp', 'site/img/live-small-dark.webp']];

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
