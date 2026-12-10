// DH-992: the guide is an index (docs/guide.md) plus topic files (docs/guide/*.md). Every relative link in the README and the
// docs reaches an existing file and heading, the index names every section, and a built release ships the files byte for byte.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { GUIDE_DIR } from '../src/guide.mjs';
import { writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); // CRLF checkouts
before(() => { process.env.HB_HOME = path.join(TEST_TMP, 'home'); }); // the test root is removed at the end by temp-root.mjs
// DH-1536: features.md, the README's former feature list, follows overview.md.
// DH-1561: the local remote page, after getting-started.md where hb init --local-remote is set up.
// DH-1548: the page on evidence behind a decision follows tasks.md.
const TOPIC_FILES = ['overview', 'features', 'getting-started', 'local-remote', 'checks', 'tasks', 'decision-evidence', 'landing', 'findings', 'runs',
  // DH-1433: one page per hb ui view, linked in this order after runs.md; DH-1462 adds the manual's page, DH-1682 the signs', DH-1775 the pipeline's.
  ...['overview', 'tasks', 'documents', 'decisions', 'workflows', 'metrics', 'setup', 'improvements', 'pipeline', 'manual', 'signs'].map((v) => `ui-${v}`),
  // DH-1595: the project event feed, next to the other watch-and-run pages; DH-1605: the continuous pump after it;
  // DH-1558: app worktrees behind the default after that; DH-1627: the groom hold after those;
  // DH-1621: rehearsing an upgrade follows updating.md; DH-1677: maintenance follows the retrospective;
  // DH-1646: storing media follows customising.md.
  'monitor', 'pump-continuous', 'app-worktrees', 'groom-hold', 'parallel', 'roles', 'retro', 'maintain', 'updating', 'rehearse-upgrade', 'uninstall', 'customising', 'media-storage', 'models', 'benchmark', 'bench-replay', 'maintainers'].map((n) => `${n}.md`);
// DH-1462: the hb ui manual's own pages, served by the page from the package and not part of the guide skill.
const MANUAL = 'manual';
// Anchors that dangled before the guide was split; fixing them is another task.
const DANGLING = new Set(['#no-tests', '#what-guards-a-codex-step']);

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
    for (const [no, line] of prose(read(file), true)) {
      for (const [, target] of line.matchAll(/\]\(([^)\s]+)(?: "[^"]*")?\)/g)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        checked++;
        const [rel, anchor] = target.split('#');
        const to = rel ? path.resolve(path.dirname(file), rel) : file;
        const where = `${path.relative(ROOT, file)}:${no} ${target}`;
        if (!fs.existsSync(to)) problems.push(`${where}: no such file`);
        else if (anchor !== undefined && to.endsWith('.md') && !DANGLING.has(`#${anchor}`) && !anchorsOf(to).has(anchor)) problems.push(`${where}: no such heading in ${path.relative(ROOT, to)}`);
      }
    }
  }
  assert.ok(checked > 100, `only ${checked} relative links found`);
  assert.deepEqual(problems, []);
});

test('the guide is its index and the 38 topic files: guideText reads them, one Applies to builder line, none over 600 lines', () => {
  assert.deepEqual(fs.readdirSync(path.join(DOCS, 'guide')).sort(), [...TOPIC_FILES, MANUAL].sort());
  assert.doesNotThrow(() => guideText());
  const index = read(path.join(DOCS, 'guide.md'));
  assert.equal(index.split('\n').filter((l) => l.startsWith('Applies to builder')).length, 1);
  for (const file of ['guide.md', ...TOPIC_FILES.map((f) => `guide/${f}`)]) {
    assert.ok(read(path.join(DOCS, file)).split('\n').length <= 601, `${file} is over 600 lines`);
  }
  for (const title of ['The Workflows view in hb ui', 'The run detail in hb ui']) assert.ok(index.includes(`[${title}](guide/ui-workflows.md#${slug(title)})`), `the index links ${title} in ui-workflows.md`);
  const at = TOPIC_FILES.map((f) => index.indexOf(`](guide/${f})`));
  assert.deepEqual(at, at.map((a, i) => (a > 0 && (!i || a > at[i - 1]) ? a : -1)), 'the index links the topic files in order');
});

test('the index links every heading of every topic file, and the topic file that holds it', () => {
  const index = read(path.join(DOCS, 'guide.md'));
  const missing = [];
  let count = 0;
  for (const name of TOPIC_FILES) {
    const text = read(path.join(DOCS, 'guide', name));
    assert.match(text.split('\n')[0], /^# Hornbook guide: \S/, `${name} starts with its title line`);
    for (const title of headings(text).slice(1)) {
      count++;
      if (!index.includes(`[${title}](guide/${name}#${slug(title)})`)) missing.push(`${name}: ${title}`);
    }
  }
  assert.ok(count > 70, `only ${count} headings`);
  assert.deepEqual(missing, []);
  for (const title of ['What it does not promise', 'Where to read more']) assert.ok(index.includes(`\n## ${title}\n`), title);
});

test('the agent guide says the guide is an index with its topic files under guide/', () => {
  const entry = read(path.join(DOCS, 'agent-guide.md')).split('\n').find((l) => l.startsWith('- `guide.md`'));
  assert.match(entry, /full user guide, an index with topic files under `guide\/`/);
});

test('an offline build ships guide.md and the 38 topic files byte for byte, and each topic link of guide.md resolves in the release', async () => {
  const project = path.join(TEST_TMP, 'project');
  writeJson(path.join(project, 'harness.json'), { name: 'fixture', version: '1.0.0', agents: ['claude'], components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } } } });
  const release = await buildRelease(project);
  const skill = path.join(release.dir, GUIDE_DIR);
  assert.equal(Buffer.compare(fs.readFileSync(path.join(skill, 'guide.md')), fs.readFileSync(path.join(DOCS, 'guide.md'))), 0);
  assert.deepEqual(fs.readdirSync(path.join(skill, 'guide')).sort(), [...TOPIC_FILES].sort());
  for (const name of TOPIC_FILES) assert.equal(Buffer.compare(fs.readFileSync(path.join(skill, 'guide', name)), fs.readFileSync(path.join(DOCS, 'guide', name))), 0, name);
  const links = [...read(path.join(skill, 'guide.md')).matchAll(/\]\((guide\/[^)#\s]+)(?:#[^)\s]*)?\)/g)].map((m) => m[1]);
  assert.ok(links.length >= TOPIC_FILES.length);
  for (const link of links) assert.ok(fs.existsSync(path.join(skill, link)), link);
  assert.doesNotThrow(() => guideText(skill));
});
