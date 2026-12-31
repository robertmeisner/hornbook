// DH-992: the guide is an index (docs/guide.md) plus topic files (docs/guide/*.md). Every relative link in the README and the
// docs reaches an existing file and heading, the index names every section, and what a project gets names a page by its command (DH-3173).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { GUIDE_DIR, readGuidePage, readTopics } from '../src/guide.mjs';
import * as guideFile from '../src/guide-index.mjs';
import { walk, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); // CRLF checkouts
before(() => { process.env.HB_HOME = path.join(TEST_TMP, 'home'); }); // the test root is removed at the end by temp-root.mjs
// DH-1783: the topic files are read from the folder, and the index checks run on the Topics list as the next release build
// generates it (guideIndex), so a page added on a task branch needs no edit to the index or to this file.
const TOPIC_FILES = fs.readdirSync(path.join(DOCS, 'guide')).filter((f) => f.endsWith('.md')).sort();
const GUIDE = path.join(DOCS, 'guide.md');
const index = () => guideFile.guideIndex(read(GUIDE), readTopics(ROOT));
// DH-1462: the hb ui manual's own pages, served by the page from the package and not part of the guide skill.
const MANUAL = 'manual';

// The lines outside code fences with their 1-based numbers; `noCode` also blanks inline code, where a link is only text.
function prose(text, noCode = false) {
  let fence = false;
  const out = [];
  text.split('\n').forEach((line, i) => {
    if (/^\s*```/.test(line)) { fence = !fence; return; }
    if (!fence) out.push([i + 1, noCode ? line.replace(/`[^`]*`/g, '') : line]);
  });
  return out;
}
// GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens; a repeat gets -1, -2.
const slug = (title) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
const headings = (text) => prose(text).map(([, l]) => /^#{1,6} +(.+?) *#* *$/.exec(l)?.[1]).filter(Boolean);
const anchorCache = new Map();
function anchorsOf(file) {
  if (!anchorCache.has(file)) {
    const text = read(file);
    const seen = new Map();
    const set = new Set([...text.matchAll(/<a (?:name|id)="([^"]+)"/g)].map((m) => m[1]));
    for (const title of headings(text)) {
      const base = slug(title);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      set.add(n ? `${base}-${n}` : base);
    }
    anchorCache.set(file, set);
  }
  return anchorCache.get(file);
}
const documents = () => [
  path.join(ROOT, 'README.md'),
  ...fs.readdirSync(DOCS).filter((f) => f.endsWith('.md') && f !== 'costs.md').map((f) => path.join(DOCS, f)),
  ...fs.readdirSync(path.join(DOCS, 'guide')).filter((f) => f.endsWith('.md')).map((f) => path.join(DOCS, 'guide', f)),
];

test('every relative link in the README and the docs reaches an existing file and, in a Markdown file, an existing heading', () => {
  const problems = [];
  let checked = 0;
  for (const file of documents()) {
    for (const [no, line] of prose(file === GUIDE ? index() : read(file), true)) {
      for (const [, target] of line.matchAll(/\]\(([^)\s]+)(?: "[^"]*")?\)/g)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        checked++;
        const [rel, anchor] = target.split('#');
        const to = rel ? path.resolve(path.dirname(file), rel) : file;
        const where = `${path.relative(ROOT, file)}:${no} ${target}`;
        if (!fs.existsSync(to)) problems.push(`${where}: no such file`);
        else if (anchor !== undefined && to.endsWith('.md') && !anchorsOf(to).has(anchor)) problems.push(`${where}: no such heading in ${path.relative(ROOT, to)}`);
      }
    }
  }
  assert.ok(checked > 100, `only ${checked} relative links found`);
  assert.deepEqual(problems, []);
});

// Rebuilt from no pages, the index keeps all but the generated entries, so only src/guide-index.mjs knows where they are.
const over600 = (file, text) => (file === 'guide.md' ? guideFile.guideIndex(text, {}) : text).replace(/\n$/, '').split('\n').length > 600;

test('the guide is its index and the topic files: guideText reads them, one Applies to builder line, none over 600 lines', () => {
  assert.deepEqual(fs.readdirSync(path.join(DOCS, 'guide')).filter((f) => !f.endsWith('.md')), [MANUAL]);
  assert.ok(TOPIC_FILES.length > 30, `only ${TOPIC_FILES.length} topic files`);
  assert.doesNotThrow(() => guideText());
  const text = index();
  assert.deepEqual(TOPIC_FILES.filter((f) => !text.includes(`](guide/${f})`)), [], 'the index links every topic file');
  assert.equal(text.split('\n').filter((l) => l.startsWith('Applies to builder')).length, 1);
  for (const file of ['guide.md', ...TOPIC_FILES.map((f) => `guide/${f}`)]) {
    assert.ok(!over600(file, read(path.join(DOCS, file))), `${file} is over 600 lines`);
  }
  for (const title of ['The Workflows view in hb ui', 'The run detail in hb ui']) assert.ok(text.includes(`[${title}](guide/ui-workflows.md#${slug(title)})`), `the index links ${title} in ui-workflows.md`);
});

// DH-2943: a release build writes the Topics list, so a new page must not push the index over a limit meant for people.
test('600 lines limit each page and the index outside its generated list, not that list', () => {
  const lines = (n) => 'text\n'.repeat(n);
  const long = { 'a.md': `# Guide: A\n\nA.\n\n${'## Part\n'.repeat(700)}` };
  const guide = (before, after) => guideFile.guideIndex(`# Guide\n\n${lines(before)}\n## Topics\n\n## After\n\n${lines(after)}`, long);
  assert.ok(guide(1, 1).split('\n').length > 700);
  assert.equal(over600('guide.md', guide(1, 1)), false, '700 generated lines are allowed');
  assert.equal(over600('guide.md', guide(601, 0)), true, '601 lines by hand before the list');
  assert.equal(over600('guide.md', guide(0, 601)), true, '601 lines by hand after the list');
  assert.equal(over600('guide/a.md', lines(601)), true, 'a page of 601 lines');
  assert.equal(over600('guide/a.md', lines(600)), false, 'a page of 600 lines');
});

test('the index links every heading of every topic file, and the topic file that holds it', () => {
  const generated = index();
  const missing = [];
  let count = 0;
  for (const name of TOPIC_FILES) {
    const text = read(path.join(DOCS, 'guide', name));
    assert.match(text.split('\n')[0], /^# Hornbook guide: \S/, `${name} starts with its title line`);
    for (const title of headings(text).slice(1)) {
      count++;
      if (!generated.includes(`[${title}](guide/${name}#${slug(title)})`)) missing.push(`${name}: ${title}`);
    }
  }
  assert.ok(count > 70, `only ${count} headings`);
  assert.deepEqual(missing, []);
  for (const title of ['What it does not promise', 'Where to read more']) assert.ok(generated.includes(`\n## ${title}\n`), title);
  // DH-2177: a page removal or rename regenerates the list, so its intro forbids only a hand edit.
  assert.ok(generated.includes('so a change updates its own page and never edits this list by hand.'), 'the intro says the list is never edited by hand');
});

test('the agent guide says the installed guide.md is the index and hb guide <page> prints a page', () => {
  const entry = read(path.join(DOCS, 'agent-guide.md')).split('\n').find((l) => l.startsWith('- `guide.md`'));
  assert.match(entry, /index of the full user guide/);
  assert.match(entry, /`hb guide <page>`/);
});

// DH-2873: a project that uses hb has no docs/guide/, so a message names the command. These files use the path as a path.
const PATH_USERS = new Set(['src/guide.mjs', 'src/host.mjs', 'src/identity.mjs', 'src/pump.mjs', 'src/source-release.mjs', 'src/ui-documents.mjs', 'src/ui-setup.mjs', 'src/journal-damage.mjs', 'components/backlog/lib/documents.mjs']);
function* codeLines() {
  for (const dir of ['bin', 'src', 'components/backlog']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter((f) => f.endsWith('.mjs')).sort()) {
      const file = path.posix.join(dir, name.replaceAll('\\', '/'));
      let no = 0;
      for (const line of read(path.join(ROOT, file)).split('\n')) {
        no += 1;
        if (!/^\s*\/\//.test(line)) yield { file, where: `${file}:${no}`, line: line.replace(/\s\/\/ .*$/, '') };
      }
    }
  }
}

test('no message names a guide page by its path, and every page and section named after hb guide can be printed', () => {
  const paths = [], broken = [], sections = new Set();
  const pages = new Map([['guide', read(GUIDE)], ...TOPIC_FILES.map((f) => [f.slice(0, -3), read(path.join(DOCS, 'guide', f))])]);
  for (const { file, where, line } of codeLines()) {
    if (!PATH_USERS.has(file) && /docs\/guide|docs\/workflows\.md/.test(line)) paths.push(where);
    // "hb guide and ..." is a sentence about the command, not a page.
    for (const [named, page, section] of line.matchAll(/\bhb guide (?!and\b)([a-z][a-z-]*)(?:#([\w-]+))?/g)) {
      const text = pages.get(page);
      if (!text) broken.push(`${where} ${named}: no such page`);
      else if (section) {
        sections.add(section);
        if (!(guideFile.guideSection(text, section)?.length < text.length)) broken.push(`${where} ${named}: no such section`);
      }
    }
  }
  assert.deepEqual(paths, []);
  assert.deepEqual(broken, []);
  assert.ok(sections.size > 7, `only ${sections.size} sections named`);
});

// DH-3173: a project holds no page file, so a link to one there would lead nowhere. Pictures and documents that hb guide does not print stay links.
test('an offline build ships the index and no page file, and the installed texts and each page hb guide prints name every page by a command that works', async () => {
  const project = path.join(TEST_TMP, 'project');
  writeJson(path.join(project, 'harness.json'), { name: 'fixture', version: '1.0.0', agents: ['claude'], components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } } } });
  const skill = path.join((await buildRelease(project)).dir, GUIDE_DIR);
  assert.deepEqual(walk(skill), ['SKILL.md', 'guide.md']);
  const pages = new Map([['guide', read(GUIDE)], ...TOPIC_FILES.map((f) => [f.slice(0, -3), read(path.join(DOCS, 'guide', f))])]);
  const texts = [['SKILL.md', 'guide.md'], ['guide.md', 'guide.md']].map(([file, from]) => [file, from, read(path.join(skill, file))]);
  for (const page of pages.keys()) texts.push([`hb guide ${page}`, page === 'guide' ? 'guide.md' : `guide/${page}.md`, readGuidePage(page)]);
  const links = [], broken = [];
  let commands = 0;
  for (const [where, from, text] of texts) {
    for (const [no, line] of prose(text, true)) {
      for (const [, target] of line.matchAll(/\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
        if (/^guide(\/[^/]+)?\.md$/.test(path.posix.join(path.posix.dirname(from), target))) links.push(`${where}:${no} ${target}`);
      }
    }
    // `hb guide landng` is the misspelled command of an example.
    for (const [named, page, section] of text.matchAll(/`hb guide ([\w-]+)(?:#([^`\s]+))?`/g)) {
      commands++;
      if (page !== 'landng' && !pages.has(page) || (section && guideFile.guideSection(pages.get(page), section) === null)) broken.push(`${where}: ${named}`);
    }
  }
  assert.deepEqual([links.length, links.slice(0, 5)], [0, []], 'links to page files');
  assert.deepEqual(broken, []);
  assert.ok(commands > 1000, `only ${commands} commands`);
  const installed = read(path.join(skill, 'guide.md'));
  assert.deepEqual([...pages.keys()].filter((page) => page !== 'guide' && !installed.includes(`\`hb guide ${page}\``)), [], 'the installed index names every page');
});
