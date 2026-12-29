// DH-1227: the Documents view of hb ui. Fixtures are real harness projects (a Git checkout with its own ledger) whose
// committed Markdown the page reads from the object store at the commit pinned when it starts. The console is a fake
// child process; no network, no browser and no real Archon.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { git, refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { noMetrics, noRuns, noSetup } from './ui-page-helpers.mjs';
import { stateName, statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { openUi } from '../src/ui.mjs';
import { headingIds, loadDocuments } from '../src/ui-documents.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const archonTool = (version) => ({ version, bin: { [PLATFORM]: 'archon' } });

const shopFixture = () => snapshot('ui-docs-shop', () => {
  const p = setup(1);
  refine(p.project, 'DH-1', 'claude:coord', { description: 'Docs-Shop-Marker' });
  return p;
});
const labFixture = () => snapshot('ui-docs-lab', () => {
  const p = setup(1);
  refine(p.project, 'DH-1', 'claude:coord', { description: 'Docs-Lab-Marker' });
  return p;
});

// A verified installed script and an active release, as hb apply leaves them, so the page can start on the project.
function install(project, name) {
  const dir = project.project ?? project;
  const state = stateName(dir);
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0' });
  writeJson(statePath(dir, 'active.json'), { release: 'rel-1', content: 'rel-1-content', history: [] });
  writeJson(statePath(dir, 'releases', 'rel-1', 'release.json'), { id: 'rel-1', tools: { archon: archonTool('0.14.0') } });
  writeFile(toolPath('archon', archonTool('0.14.0')), 'fake archon');
  const files = {};
  for (const rel of walk(statePath(dir, 'bin'))) files[`${state}/bin/${rel}`] = hashFile(path.join(statePath(dir, 'bin'), rel));
  writeJson(statePath(dir, 'ledger.json'), { files, preexisting: {}, reused: {} });
  return dir;
}

// Writes files and commits exactly them: the installed harness files in the project stay uncommitted.
function commit(dir, files, message = 'docs') {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  git(dir, 'add', '--', ...Object.keys(files));
  git(dir, 'commit', '-q', '-m', message);
}

// A symlink or submodule entry staged straight into the index, so the fixture needs no filesystem symlink.
function stage(dir, mode, object, file) {
  git(dir, 'update-index', '--add', '--cacheinfo', `${mode},${object},${file}`);
  git(dir, 'commit', '-q', '-m', `${file} as ${mode}`);
}

// A blob written into the object store; a symlink entry holds its target as the blob text.
const blob = (dir, text) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: text, encoding: 'utf8', windowsHide: true }).trim();

function fakeConsole() {
  let n = 0;
  return (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 71000 + n++;
    setImmediate(() => child.emit('spawn'));
    return child;
  };
}

async function start(t, dirs, box) {
  const said = [];
  const signals = new EventEmitter();
  const promise = openUi(dirs, {
    port: 0, cwd: box, health: async () => null, consoleSpawn: fakeConsole(), signals, consoleEnv: {},
    endImpl: (child) => { child.emit('exit', null); child.emit('close', 0); return Promise.resolve(); },
    archonHome: path.join(box, 'archon-home'), consolePort: async () => 6600,
    say: (line) => said.push(line), note: () => {}, consoleWaitMs: 20, pollMs: 5, metrics: noMetrics, setup: noSetup, runList: noRuns,
  });
  promise.catch(() => {});
  // The page ends its task-script reader before it settles, so the test waits for it (DH-1324).
  t.after(() => { signals.emit('SIGTERM'); return promise.catch(() => {}); });
  const end = Date.now() + 10000;
  while (!said.some((l) => l.startsWith('hb: ui: '))) {
    if (Date.now() > end) throw new Error('timed out waiting for the page URL');
    await new Promise((r) => setTimeout(r, 10));
  }
  const base = said.find((l) => l.startsWith('hb: ui: ')).slice('hb: ui: '.length);
  const get = async (route) => {
    const res = await fetch(new URL(route, base));
    return { status: res.status, body: await res.text() };
  };
  return { base, get };
}

function raw(base, target) {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    http.get({ hostname: u.hostname, port: u.port, path: target }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

const article = (body) => body.slice(body.indexOf('<article class="doc">'), body.indexOf('</article>'));
const hrefs = (html) => [...html.matchAll(/(?:href|src|action)="([^"]*)"/g)].map((m) => m[1]);
// DH-1314: the brand logo and page icon are the only embedded image, and DH-1859's title photos the only local ones (served
// by hb ui itself, DH-1999's light one also turned or turned tinted); the asset checks read the page without them.
const withoutBrand = (html) => html.replace(/<img class="brand-mark" src="data:image\/png;base64,[A-Za-z0-9+/]+=*" alt=""[^>]*>|<link rel="icon" type="image\/png" href="data:image\/png;base64,[A-Za-z0-9+/]+=*">|<img class="photo-(?:dark|light)(?: turned(?: tinted)?)?" src="\/hb-ui\/photo\/[a-z]+-(?:dark|light)\.webp"[^>]*>/g, '');
// DH-1736: a search result links to its section's heading, so the fragment is left out of the document it names.
const docLinks = (body, key = 'shop') => hrefs(body).filter((h) => h.startsWith(`/p/${key}/docs/`)).map((h) => decodeURIComponent(h.slice(`/p/${key}/docs/`.length).split('#')[0]));
const box = () => fs.mkdtempSync(path.join(TEST_TMP, 'ui-docs-'));

const GUIDE = `# Guide Title

A paragraph with **bold**, _emphasis_ and \`inline code\`.

- first item
- second item

| Name | Meaning |
| ---- | ------- |
| alpha | the first |

\`\`\`js
const answer = 1 < 2;
\`\`\`

See the [runs topic](guide/runs.md#run-section) and the [readme](../README.md).
`;

test('the inventory lists exactly the committed in-scope Markdown and each document is its committed text', async (t) => {
  const dir = install(shopFixture(), 'shop');
  const lab = install(labFixture(), 'lab');
  commit(dir, {
    'README.md': '# Readme\n\nCommitted-Readme-Text\n',
    'CONTRIBUTING.md': '# Contributing\n',
    'docs/guide.md': GUIDE,
    'docs/guide/runs.md': '# Runs\n\n## Run section\n\nCommitted-Runs-Text\n',
    'docs/extra/notes.md': '# Notes\n',
    'docs/data.txt': 'not markdown\n',
    'docs/.hidden/secret.md': '# Hidden\n',
    'src/inside.md': '# Source folder\n',
    '.github/note.md': '# Dot folder\n',
  });
  // The local edits: a modified committed file and an untracked one. Neither is committed, so neither is a document.
  fs.writeFileSync(path.join(dir, 'README.md'), '# Readme\n\nLocal-Edit-Text\n');
  fs.writeFileSync(path.join(dir, 'docs/draft.md'), '# Draft\n');
  // The second project has no commit to read, so only its Documents view is unavailable.
  git(lab, 'checkout', '-q', '--orphan', 'unborn');
  git(lab, 'rm', '-rq', '--cached', '.');
  const page = await start(t, [dir, lab], box());

  const list = await page.get('/p/shop/docs');
  assert.equal(list.status, 200);
  assert.deepEqual(docLinks(list.body).sort(), ['CONTRIBUTING.md', 'README.md', 'docs/extra/notes.md', 'docs/guide.md', 'docs/guide/runs.md'], 'the list holds the committed in-scope Markdown and nothing else');
  assert.match(list.body, /<h2>Start here<\/h2>[\s\S]*README\.md[\s\S]*docs\/guide\.md[\s\S]*<h2>Guide topics<\/h2>/, 'the README and the guide are listed first');
  assert.ok(!list.body.includes('Local-Edit-Text') && !list.body.includes('draft.md'), 'uncommitted work is not listed');
  assert.match(list.body, /<a class="section-link on" href="\/p\/shop\/docs">[\s\S]*Documents<\/a>/, 'Documents is in the navigation and marked current');

  const readme = await page.get('/p/shop/docs/README.md');
  assert.equal(readme.status, 200);
  assert.ok(article(readme.body).includes('Committed-Readme-Text'), 'the document is the committed text');
  assert.ok(!readme.body.includes('Local-Edit-Text'), 'the worktree edit is not served');
  assert.equal((await page.get('/p/shop/docs/docs/draft.md')).status, 404, 'an untracked file is no document');

  const unreadable = await page.get('/p/lab/docs');
  assert.equal(unreadable.status, 200);
  assert.match(unreadable.body, /<h2>Documents unavailable<\/h2>[\s\S]*cannot be read/, 'a project with no readable commit says so');
  assert.match((await page.get('/p/lab/tasks')).body, /<h1>Tasks<\/h1>/, 'its Tasks view stays served');

  // A committed document whose object disappears after the start reads as unavailable, not as another page.
  const sha = git(dir, 'rev-parse', 'HEAD:docs/guide/runs.md');
  fs.rmSync(path.join(dir, '.git/objects', sha.slice(0, 2), sha.slice(2)));
  const gone = await page.get('/p/shop/docs/docs/guide/runs.md');
  assert.equal(gone.status, 200);
  assert.match(gone.body, /<h2>Documents unavailable<\/h2>/, 'an unreadable committed blob is a clear unavailable result');
  assert.ok(!gone.body.includes('Committed-Runs-Text'));
});

// DH-1395: one document per part of the task- and issue-bound rule, and one current reference document.
const BOUND = ['docs/upstream/DH-9/README.md', 'docs/investigations/dh-198-x.md', 'docs/incidents/i.md', 'docs/designs/DH-2-x.md', 'docs/issue-46-leftovers.md', 'docs/archon-node-facts-proposal.md'];
test('DH-1395: the index leaves out task- and issue-bound documents and counts them, while search and their address reach them', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { ...Object.fromEntries(BOUND.map((f, i) => [f, `# Bound ${i}\n\nBound-Text-${i}\n`])), 'docs/guide/runs.md': '# Runs\n' });
  const page = await start(t, [dir], box());
  const list = (await page.get('/p/shop/docs')).body;
  assert.deepEqual(docLinks(list), ['docs/guide/runs.md'], 'the index lists the reference document and none of the six');
  assert.match(list, /<h1>Documents <span class="badge">1<\/span>/, 'the badge counts the listed documents');
  // DH-1471: the count stays on the page, outside the one-sentence lead.
  const lead = /<p class="lead">([^<]*)<\/p>/.exec(list)?.[1] ?? '';
  assert.ok(!lead.includes('left out'), `the lead holds no count: ${lead}`);
  const left = /<p class="docs-left-out">([^<]*)<\/p>/.exec(list)?.[1] ?? '';
  assert.match(left, /\b6 task- and issue-bound documents are left out\b/, 'the page says how many are left out');
  assert.match(left, /search and each document's address still reach them/);

  const found = (await page.get('/p/shop/docs?q=Bound-Text-0')).body;
  assert.deepEqual(docLinks(found), ['docs/upstream/DH-9/README.md'], 'a search finds a left-out document');
  const opened = await page.get('/p/shop/docs/docs/upstream/DH-9/README.md');
  assert.equal(opened.status, 200);
  assert.ok(article(opened.body).includes('Bound-Text-0'), 'its address opens it');
});

test('a guide page renders its Markdown and links to the other topic in the same project at its own address', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Readme\n',
    'docs/guide.md': GUIDE,
    'docs/guide/runs.md': '# Runs\n\n## Run section\n\nCommitted-Runs-Text\n',
  });
  const page = await start(t, [dir], box());

  const guide = await page.get('/p/shop/docs/docs/guide.md');
  assert.equal(guide.status, 200);
  const doc = article(guide.body);
  assert.match(doc, /<h1 id="guide-title">Guide Title<\/h1>/, 'a heading');
  assert.match(doc, /<strong>bold<\/strong>, <em>emphasis<\/em> and <code>inline code<\/code>/, 'inline marks');
  assert.match(doc, /<ul><li>first item<\/li><li>second item<\/li><\/ul>/, 'a list');
  assert.match(doc, /<table><thead><tr><th>Name<\/th><th>Meaning<\/th><\/tr><\/thead><tbody><tr><td>alpha<\/td><td>the first<\/td><\/tr><\/tbody><\/table>/, 'a table');
  assert.match(doc, /<pre><code class="language-js">const answer = 1 &lt; 2;<\/code><\/pre>/, 'fenced code, escaped');
  assert.ok(doc.includes('<a href="/p/shop/docs/docs/guide/runs.md#run-section">runs topic</a>'), 'the relative link points at the indexed topic in the same project');
  assert.ok(doc.includes('<a href="/p/shop/docs/README.md">readme</a>'), 'a parent-relative link resolves inside the tree');
  assert.ok(guide.body.includes('Stable link: <a class="stable-link" href="/p/shop/docs/docs/guide.md">'), 'the page names its own project-local address');

  const linked = await page.get('/p/shop/docs/docs/guide/runs.md#run-section');
  assert.equal(linked.status, 200);
  assert.ok(article(linked.body).includes('Committed-Runs-Text') && article(linked.body).includes('id="run-section"'), 'the link opens the linked topic');
});

test('the search finds a document by body or name in either letter case and says when nothing matches', async (t) => {
  const dir = install(shopFixture(), 'shop');
  const lab = install(labFixture(), 'lab');
  commit(dir, {
    'README.md': '# Readme\n\nNothing special here.\n',
    'docs/guide/runs.md': '# Runs\n\nThe Zebra Crossing Procedure starts here.\n',
    'docs/guide/maintainers.md': '# Maintainers\n\nOnly other words.\n',
  });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Readme\n\nUncommitted-Search-Phrase\n');
  commit(lab, { 'docs/other.md': '# Other\n' });
  const page = await start(t, [dir, lab], box());

  const body = await page.get('/p/shop/docs?q=zebra%20crossing%20procedure');
  assert.equal(body.status, 200);
  assert.deepEqual(docLinks(body.body), ['docs/guide/runs.md'], 'a body phrase in the opposite case finds only its document');
  assert.match(body.body, /<mark>Zebra Crossing Procedure<\/mark>/, 'the match is shown in its text, with the document\'s own case');
  assert.match(body.body, /1 document matches/);
  const upper = await page.get('/p/shop/docs?q=ZEBRA');
  assert.deepEqual(docLinks(upper.body), ['docs/guide/runs.md']);
  const name = await page.get('/p/shop/docs?q=MAINTAINERS.MD');
  assert.deepEqual(docLinks(name.body), ['docs/guide/maintainers.md'], 'a name match works in either case');
  const some = await page.get('/p/shop/docs?q=guide%2F');
  assert.deepEqual(docLinks(some.body).sort(), ['docs/guide/maintainers.md', 'docs/guide/runs.md'], 'a name part matches several documents');

  const none = await page.get('/p/shop/docs?q=no-such-phrase-%3Cb%3E');
  assert.equal(none.status, 200);
  assert.match(none.body, /No document matches &ldquo;no-such-phrase-&lt;b&gt;&rdquo;\./, 'no match is a clear empty result, with the query escaped');
  assert.deepEqual(docLinks(none.body), []);
  assert.deepEqual(docLinks((await page.get('/p/shop/docs?q=Uncommitted-Search-Phrase')).body), [], 'the worktree text is not searched');
  assert.match((await page.get('/p/shop/docs?q=' + 'x'.repeat(201))).body, /limited to 200 characters/, 'the query is bounded');
  assert.deepEqual(docLinks((await page.get('/p/shop/docs?q=zebra')).body, 'lab'), [], 'a project searches only its own documents');
  assert.ok((await page.get('/p/lab/docs')).body.includes('<option value="/p/shop/docs">'), 'the switcher moves the Documents view to the chosen project');
});

test('raw HTML is escaped and no external address becomes a fetched resource or a link', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': [
      '# Untrusted', '',
      '<script>alert("xss")</script>', '',
      '<img src="https://evil.example/pixel.png" onerror="alert(1)">', '',
      '![remote picture](https://evil.example/picture.png)', '',
      '![local picture](docs/pic.png)', '',
      '[external](https://evil.example/page) and [protocol-relative](//evil.example/x) and [script](javascript:alert(1))', '',
      '<https://evil.example/auto> and <a href="https://evil.example/raw">raw anchor</a>', '',
      '[indexed](docs/other.md), [missing](docs/missing.md) and [outside](../../etc/passwd)', '',
      '```html', '<iframe src="https://evil.example/frame"></iframe>', '```', '',
    ].join('\n'),
    'docs/other.md': '# Other\n',
  });
  const page = await start(t, [dir], box());
  const res = await page.get('/p/shop/docs/README.md');
  assert.equal(res.status, 200);
  const doc = article(res.body);
  assert.ok(doc.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'), 'raw HTML is shown as text');
  assert.ok(!/<(?:script|img|iframe)\b/i.test(withoutBrand(res.body).replace(/<style>[\s\S]*?<\/style>/, '').replace(/<script id="theme-switch">[\s\S]*?<\/script>/, '').replace(/<script id="page-rest">[\s\S]*?<\/script>/, '').replace(/<script id="stop-page">[\s\S]*?<\/script>/, '').replace(/<script id="release-(?:reload|restart)">[\s\S]*?<\/script>/g, '')), 'no script, image or frame element is emitted');
  assert.ok(!/<[^>]* on\w+=/.test(doc), 'no event handler attribute is emitted');
  for (const found of hrefs(res.body)) assert.ok(!/evil\.example|javascript:|^\/\//i.test(found), `no external address in an attribute: ${found}`);
  assert.deepEqual(hrefs(doc), ['/p/shop/docs/docs/other.md'], 'the only link in the document is the indexed one');
  assert.ok(doc.includes('<span class="doc-unlinked">(https://evil.example/page)</span>'), 'an external address is inert text');
  assert.ok(doc.includes('<span class="doc-image">remote picture</span>') && doc.includes('<span class="doc-image">local picture</span>'), 'an image is never fetched');
  // DH-2381: the one outside address is Hornbook's GitHub home, the package's repository field.
  const { repository } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const found of hrefs(withoutBrand(res.body)).filter((u) => u !== repository)) assert.match(found, /^(?:\/|#|http:\/\/127\.0\.0\.1:\d+\/$)/, `every link is local or loopback: ${found}`);
});

// DH-1378: the README's top (comments, centred presentational tags, badges) reads as text, and the safety rules stay.
test('comments and presentational tags are left out and an image shows as its description', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': [
      '<p align="center">', '  <img src="docs/assets/logo.png" alt="x">', '  <br>', '</p>',
      '<p align="center"><em>Route text</em></p>', '',
      '<picture>', '  <source media="(max-width: 700px)" srcset="docs/pic-narrow.svg">', '  <img src="docs/pic.png" alt="A drawn picture">', '</picture>', '',
      '# Readme', '',
      '<!-- One-line-comment -->', '',
      'Before <!-- Inline-comment --> after.', '',
      '<!-- Spanning-comment', '', 'still-hidden -->', '',
      '<!-- note --> Visible text', '',
      '`<!-- kept-in-span -->`', '',
      '```', '<!-- kept-in-fence -->', '```', '',
      '<script>alert("x")</script>', '',
      '<a href="https://evil.example/r">raw anchor</a>', '',
      '![ci](docs/pic.png) and ![](docs/pic.png)', '',
      '[![build](https://evil.example/b.svg)](https://evil.example/run)', '',
      '[![guide](https://evil.example/g.svg)](docs/other.md)', '',
    ].join('\n'),
    'docs/other.md': '# Other\n',
  });
  const page = await start(t, [dir], box());
  const res = await page.get('/p/shop/docs/README.md');
  assert.equal(res.status, 200);
  const doc = article(res.body);
  for (const hidden of ['One-line-comment', 'Inline-comment', 'Spanning-comment', 'still-hidden', 'note --&gt;']) {
    assert.ok(!doc.includes(hidden), `a comment is left out: ${hidden}`);
  }
  assert.ok(doc.includes('<p>Visible text</p>') && doc.includes('<p>Before  after.</p>'), 'the text around a comment stays');
  assert.ok(doc.includes('<code>&lt;!-- kept-in-span --&gt;</code>') && doc.includes('<pre><code>&lt;!-- kept-in-fence --&gt;</code></pre>'), 'a comment in code stays code');
  assert.ok(doc.includes('<p>Route text</p>'), 'the presentational tags go and their text stays');
  for (const tag of ['&lt;p', '&lt;img', '&lt;br', '&lt;em', '&lt;picture', '&lt;source', '&lt;/picture']) assert.ok(!doc.includes(tag), `no ${tag} text`);
  assert.ok(doc.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'), 'a script tag stays escaped text');
  assert.ok(doc.includes('&lt;a href=&quot;https://evil.example/r&quot;&gt;raw anchor&lt;/a&gt;'), 'an anchor tag stays escaped text');
  assert.ok(doc.includes('<span class="doc-image">ci</span>'), 'an image shows as its description');
  assert.ok(!doc.includes('[image:') && !doc.includes('<span class="doc-image"></span>') && !/<img\b/i.test(doc), 'no image prefix, empty chip or image element');
  assert.ok(doc.includes('<span class="doc-image">build</span>') && !doc.includes('(https://evil.example'), 'an external badge is its chip alone');
  assert.ok(doc.includes('<a href="/p/shop/docs/docs/other.md"><span class="doc-image">guide</span></a>'), 'an indexed badge target stays a link');
  assert.deepEqual(hrefs(doc), ['/p/shop/docs/docs/other.md'], 'no external href');
});

test('the index leaves out symlinks and submodules and refuses an address outside it without reading the worktree', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n', 'docs/real.md': '# Real\n' });
  stage(dir, '120000', blob(dir, '../README.md'), 'docs/link.md');
  stage(dir, '160000', 'a'.repeat(40), 'docs/sub.md');
  // Files that exist only in the worktree, one of them where a document address could name them.
  fs.writeFileSync(path.join(dir, 'secret.md'), '# Secret\nWorktree-Only-Text\n');
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'notes/outside.md'), '# Outside\nWorktree-Only-Text\n');
  const page = await start(t, [dir], box());

  const list = await page.get('/p/shop/docs');
  assert.deepEqual(docLinks(list.body).sort(), ['README.md', 'docs/real.md'], 'the inventory omits the symlink and the submodule');
  for (const outside of ['/p/shop/docs/docs/link.md', '/p/shop/docs/docs/sub.md', '/p/shop/docs/secret.md', '/p/shop/docs/notes/outside.md', '/p/shop/docs/package.json', '/p/shop/docs/docs', '/p/shop/docs/docs%2Freal.md', '/p/shop/docs/..%2f..%2fsecret.md', '/p/shop/docs/%2e%2e/secret.md', '/p/shop/docs/docs/..%5c..%5csecret.md']) {
    const res = await raw(page.base, outside);
    assert.equal(res.status, 404, `${outside} is refused`);
    assert.ok(!res.body.includes('Worktree-Only-Text') && !res.body.includes('Secret'), `${outside} reads no worktree path`);
  }
  assert.equal((await raw(page.base, '/p/shop/docs/docs/real.md')).status, 200, 'an indexed address still opens');
  assert.equal((await raw(page.base, '/p/nope/docs')).status, 404);
});

test('the Documents view keeps serving the commit pinned when the page started', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n\nPinned-Start-Text\n' });
  const page = await start(t, [dir], box());
  commit(dir, { 'README.md': '# Readme\n\nLater-Commit-Text\n', 'docs/late.md': '# Late\n' });
  const readme = await page.get('/p/shop/docs/README.md');
  assert.ok(readme.body.includes('Pinned-Start-Text') && !readme.body.includes('Later-Commit-Text'), 'the start commit is served after a later commit');
  assert.deepEqual(docLinks((await page.get('/p/shop/docs')).body), ['README.md'], 'a later document is not listed');
  assert.equal((await page.get('/p/shop/docs/docs/late.md')).status, 404);
});

// DH-1319: the Documents index and a document lead with a one-line purpose; the commit, the start-time note and the
// stable link sit in a closed details toggle under it.
const outsideDetails = (html) => html.replace(/<details[\s\S]*?<\/details>/g, '');
const inDetails = (html) => [...html.matchAll(/<details[\s\S]*?<\/details>/g)].map((m) => m[0]).join('');
test('the Documents index and a document keep the commit, the start-time note and the stable link inside a details toggle', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n' });
  const hash = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim().slice(0, 12);
  const page = await start(t, [dir], box());
  for (const route of ['/p/shop/docs', '/p/shop/docs/README.md']) {
    const main = (await page.get(route)).body.match(/<main class="main">([\s\S]*)<\/main>/)[1];
    const shown = outsideDetails(main);
    assert.ok(!shown.includes('Stable link:') && !shown.includes('read when this page started'), `${route} leads with neither: ${shown.slice(0, 400)}`);
    assert.ok(!shown.includes(hash), `${route} shows no commit hash outside the toggle`);
    assert.ok(inDetails(main).includes(hash), `${route} holds the commit hash inside a details element`);
  }
  assert.ok(inDetails((await page.get('/p/shop/docs')).body).includes('read when this page started'), 'the start-time note moves into the toggle');
});

// DH-1266: the index is a list of document rows under the group headings, and a document opens in a reader beside a
// list of its own group's documents.
test('the index lists each document as one row under its group heading', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n', 'docs/guide.md': GUIDE, 'docs/guide/runs.md': '# Runs\n', 'docs/guide/maintainers.md': '# Maintainers\n' });
  const page = await start(t, [dir], box());
  const list = (await page.get('/p/shop/docs')).body;
  const first = list.indexOf('<h2>Start here</h2>');
  const topics = list.indexOf('<h2>Guide topics</h2>');
  assert.ok(first >= 0 && topics > first, 'the groups keep their headings and order');
  const rows = (html) => [...html.matchAll(/<li class="doc-row"><a href="([^"]*)">(?:(?!<\/?(?:a|li)\b)[\s\S])*<\/a><\/li>/g)].map((m) => decodeURIComponent(m[1].slice('/p/shop/docs/'.length)));
  assert.deepEqual(rows(list.slice(first, topics)), ['README.md', 'docs/guide.md'], 'each start document is one row under Start here');
  assert.deepEqual(rows(list.slice(topics)), ['docs/guide/maintainers.md', 'docs/guide/runs.md'], 'each topic is one row under Guide topics');
});

test('a document opens in a reader beside the list of its own group', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n', 'docs/guide.md': GUIDE, 'docs/guide/runs.md': '# Runs\n' });
  const page = await start(t, [dir], box());
  const body = (await page.get('/p/shop/docs/docs/guide.md')).body;
  const reader = body.match(/<div class="reader">(<nav class="doc-nav" aria-label="Documents">[\s\S]*?<\/nav>)\s*<article class="doc">[\s\S]*?<\/article><\/div>/);
  assert.ok(reader, 'the reader holds the document list and then the article');
  const nav = reader[1];
  assert.ok(hrefs(nav).includes('/p/shop/docs'), 'the list links back to all documents');
  assert.deepEqual(docLinks(nav), ['README.md', 'docs/guide.md'], 'the list holds the documents of the same group only');
  assert.match(nav, /<a href="\/p\/shop\/docs\/docs\/guide\.md" aria-current="page">/, 'the open document is marked');
  assert.equal((nav.match(/aria-current/g) ?? []).length, 1);
  assert.match(article(body), /<h1 id="guide-title">Guide Title<\/h1>/, 'the article is the rendered document');
});

test('the new view rules take their colours from the shell variables only', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n' });
  const page = await start(t, [dir], box());
  const style = (await page.get('/p/shop/docs')).body.match(/<style>([\s\S]*?)<\/style>/)[1];
  const rules = [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  for (const cls of ['doc-row', 'doc-title', 'doc-summary', 'doc-path', 'doc-nav', 'reader', 'doc-toc', 'doc-note']) {
    const own = rules.filter((m) => new RegExp(`\\.${cls}(?![\\w-])`).test(m[1])).map((m) => m[2]).join(';');
    assert.match(own, /var\(--/, `.${cls} rules use the shell's colour variables`);
    assert.doesNotMatch(own, /#[0-9a-f]{3,8}\b|rgba?\(/i, `.${cls} rules hold no colour literal`);
  }
});

// DH-1477: an index row reads the document's title, its first sentence on one line and its path in small muted text.
const row = (html, file) => (html.match(new RegExp(`<li class="doc-row"><a href="${addressOfShop(file)}">([\\s\\S]*?)</a></li>`)) ?? [])[1];
const addressOfShop = (file) => `/p/shop/docs/${file.split('/').map(encodeURIComponent).join('/')}`.replace(/[.]/g, '\\.');
const ruleOf = (style, selector) => [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector).map((m) => m[2]).join(';');

test('DH-1477: an index row shows the heading as title, the first sentence as one summary line and the path muted', async (t) => {
  const dir = install(shopFixture(), 'shop');
  const long = `${'A very long opening sentence that goes on '.repeat(6)}and ends here. Second.`;
  commit(dir, {
    'README.md': '> [!NOTE]\n> A quote is skipped.\n\n<p align="center"><em>A caption before the heading.</em></p>\n\n# Readme\n\nThe readme opens here. More.\n',
    'docs/guide/runs.md': [
      '---', 'title: front matter is skipped', '---', '<!-- a comment is skipped -->',
      '# Runs and *their* logs', '', '[![CI](https://example.invalid/badge.svg)](https://example.invalid)', '',
      '- a list item is skipped', '', '| a | table |', '| - | - |', '| is | skipped |', '', '```', 'code is skipped.', '```', '',
      'Each run keeps its [log](logs.md) in the `run` folder, e.g. here. A second sentence follows.', 'More text.', '',
    ].join('\n'),
    'docs/guide/long.md': `# Long\n\n${long}\n`,
  });
  const page = await start(t, [dir], box());
  const html = (await page.get('/p/shop/docs')).body;
  assert.equal(row(html, 'docs/guide/runs.md'),
    '<span class="doc-title">Runs and their logs</span><span class="doc-summary">Each run keeps its log in the run folder, e.g. here.</span><span class="doc-path">docs/guide/runs.md</span>',
    'the row is title, first sentence and path');
  assert.equal(row(html, 'README.md'), '<span class="doc-title">Readme</span><span class="doc-summary">The readme opens here.</span><span class="doc-path">README.md</span>',
    'the summary is the first paragraph under the first heading');
  const cut = /<span class="doc-summary">([^<]*)<\/span>/.exec(row(html, 'docs/guide/long.md'))[1];
  assert.ok(cut.endsWith('…') && cut.length <= 141 && long.startsWith(cut.slice(0, -1)), `a long first sentence is cut to one line: ${cut}`);
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(ruleOf(style, '.doc-summary'), /white-space:nowrap/, 'the summary stays on one line');
  assert.match(ruleOf(style, '.doc-summary'), /text-overflow:ellipsis/);
  assert.match(ruleOf(style, '.doc-path'), /color:var\(--muted\)/, 'the path is muted');
  assert.match(ruleOf(style, '.doc-path'), /font-size:var\(--text-xs\)/, 'the path is small');
  assert.match(style, /@media \(min-width:\d+px\)\{\.docs-list\{[^}]*grid-template-columns:repeat\(2,/, 'a wide window shows the rows in two columns');
});

test('DH-1477: a document without a heading is titled by its file name, and markup in a title or summary is escaped', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Readme\n',
    'docs/notes.md': 'Plain <b>text</b> & more. Next sentence.\n',
    'docs/guide/tagged.md': '# A <i>tag</i> & title\n\nBody <script>x</script> here.\n',
  });
  const page = await start(t, [dir], box());
  const html = (await page.get('/p/shop/docs')).body;
  assert.equal(row(html, 'docs/notes.md'),
    '<span class="doc-title">notes.md</span><span class="doc-summary">Plain &lt;b&gt;text&lt;/b&gt; &amp; more.</span><span class="doc-path">docs/notes.md</span>');
  assert.equal(row(html, 'docs/guide/tagged.md'),
    '<span class="doc-title">A &lt;i&gt;tag&lt;/i&gt; &amp; title</span><span class="doc-summary">Body &lt;script&gt;x&lt;/script&gt; here.</span><span class="doc-path">docs/guide/tagged.md</span>');
});

// DH-1736: a phone reader sees the document first, search leads to the matching section, and long documents, local
// images and note boxes render.
test('DH-1736: the reader folds its document list, which shows titles, and a wide window unfolds it', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n', 'docs/guide.md': GUIDE, 'docs/guide/runs.md': '# Runs\n' });
  const page = await start(t, [dir], box());
  const body = (await page.get('/p/shop/docs/docs/guide.md')).body;
  const nav = body.match(/<nav class="doc-nav" aria-label="Documents">([\s\S]*?)<\/nav>/)[1];
  assert.match(nav, /^<details class="doc-nav-fold"><summary>/, 'the list is folded behind one summary line');
  assert.match(body, /<nav class="doc-nav"[\s\S]*?<\/nav>\s*<article class="doc"><h1 id="guide-title">/, 'the document follows the one folded line');
  const names = [...nav.matchAll(/<li><a [^>]*>([^<]*)<\/a><\/li>/g)].map((m) => m[1]);
  assert.deepEqual(names, ['Readme', 'Guide Title'], 'each row shows its title, not its path');
  const style = body.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(style, /@media \(min-width:901px\)\{[^{}]*\.doc-nav-fold::details-content\{content-visibility:visible/, 'a wide window shows the list unfolded beside the document');
});

// A sentence whose plain text is known, so the snippet can be checked against it word by word.
const PLAIN = 'Many plain words come before the setting so that the snippet has to cut its start somewhere inside this long sentence, and then the pump.release setting turns on a release after each landing, with many more words following it so that the end is cut as well, far beyond the window.';
const MARKED = PLAIN.replace('Many plain', '**Many** plain').replace('pump.release', '`pump.release`').replace('a release', '_a release_');

test('DH-1736: a search shows plain snippets cut at whole words and links each result to its section heading', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Readme\n',
    'docs/guide/parallel.md': `# Parallel\n\nIntro.\n\n## Turning on the release\n\n- ${MARKED}\n`,
    'docs/guide/customising.md': '# Customising\n\n## Files\n\n| Name | Read |\n| ---- | ---- |\n| `pump` | `hb pump` reads `pump.release` there |\n',
  });
  const page = await start(t, [dir], box());
  const html = (await page.get('/p/shop/docs?q=pump.release')).body;
  const results = [...html.matchAll(/<li class="docs-hit"><a href="([^"]*)">[\s\S]*?<\/a><p>([\s\S]*?)<\/p><\/li>/g)];
  assert.deepEqual(results.map((m) => m[1]), ['/p/shop/docs/docs/guide/customising.md#files', '/p/shop/docs/docs/guide/parallel.md#turning-on-the-release'],
    'each result opens its document at the heading of the matching section');
  for (const [, , snippet] of results) {
    assert.match(snippet, /<mark>pump\.release<\/mark>/);
    const text = snippet.replace(/<\/?mark>/g, '').replace(/&#39;/g, "'");
    assert.doesNotMatch(text, /[*`_|#[\]]/, `the snippet has no Markdown marks: ${text}`);
  }
  const text = results[1][2].replace(/<\/?mark>/g, '');
  assert.ok(text.startsWith('…') && text.endsWith('…'), `a cut snippet says so at both ends: ${text}`);
  const words = text.slice(1, -1);
  const at = PLAIN.indexOf(words);
  assert.ok(at > 0 && PLAIN[at - 1] === ' ' && PLAIN[at + words.length] === ' ', `the snippet starts and ends on whole words of the plain text: ${words}`);
});

test('DH-1736: a document over 3,000 words opens with a table of contents and a short one has none', async (t) => {
  const dir = install(shopFixture(), 'shop');
  const many = `${'word '.repeat(1600).trim()}\n`;
  commit(dir, { 'README.md': '# Readme\n', 'docs/guide.md': GUIDE, 'docs/long.md': `# Long\n\nIntro.\n\n## Part one\n\n${many}\n### Inner part\n\n${many}\n## Part two\n\nEnd.\n` });
  const page = await start(t, [dir], box());
  const doc = article((await page.get('/p/shop/docs/docs/long.md')).body);
  const toc = doc.match(/^<article class="doc"><h1 id="long">Long<\/h1>\n<details class="doc-toc" open><summary>Contents<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(toc, 'the contents follow the document\'s title');
  assert.deepEqual(hrefs(toc[1]), ['#part-one', '#inner-part', '#part-two'], 'the contents link each section heading in order');
  assert.ok(!article((await page.get('/p/shop/docs/docs/guide.md')).body).includes('doc-toc'), 'a short document has no contents');
});

test('DH-1736: the README shows its committed images and renders a note box, while outside images stay chips', async (t) => {
  const dir = install(shopFixture(), 'shop');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);
  commit(dir, {
    'README.md': [
      '<img src="docs/assets/logo.png" alt="The logo" width="96" align="right">', '',
      '# Readme', '',
      '[![tests](https://img.shields.io/badge/tests.svg)](docs/other.md)', '',
      '![How it works](docs/assets/flow.svg)', '',
      '> [!NOTE]', '> **For agents:** read the guide.', '',
      '![outside](src/pic.png)', '',
    ].join('\n'),
    'docs/other.md': '# Other\n',
    'docs/assets/logo.png': png,
    'docs/assets/flow.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
    'src/pic.png': png,
  });
  const page = await start(t, [dir], box());
  const doc = article((await page.get('/p/shop/docs/README.md')).body);
  assert.ok(doc.includes('<img class="doc-picture" src="/p/shop/docs/docs/assets/logo.png" alt="The logo" width="96">'), 'an HTML image of a committed file shows');
  assert.ok(doc.includes('<img class="doc-picture" src="/p/shop/docs/docs/assets/flow.svg" alt="How it works">'), 'a Markdown image of a committed file shows');
  assert.ok(doc.includes('<span class="doc-image">tests</span>') && doc.includes('<span class="doc-image">outside</span>'), 'an outside or external image stays its chip');
  assert.ok(doc.includes('<div class="doc-note doc-note-note" role="note"><p class="doc-note-title">Note</p><p><strong>For agents:</strong> read the guide.</p>'), 'the note renders as a note box');
  assert.ok(!doc.includes('[!NOTE]'), 'the note marker is not printed');

  const logo = await fetch(new URL('/p/shop/docs/docs/assets/logo.png', page.base));
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await logo.arrayBuffer()), png, 'the image is the committed blob');
  const svg = await fetch(new URL('/p/shop/docs/docs/assets/flow.svg', page.base));
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  assert.match(svg.headers.get('content-security-policy'), /default-src 'none'.*sandbox/, 'an opened image runs no script');
  await svg.arrayBuffer();
  assert.equal((await page.get('/p/shop/docs/src/pic.png')).status, 404, 'an image outside the document set is not served');
});

// DH-1831: the index, the reader's list and search show plain titles in the order they are read, the manual pages have
// their own group, and a document's front matter is not shown.
const titlesIn = (html) => [...html.matchAll(/<span class="doc-title">([^<]*)<\/span>/g)].map((m) => m[1]);
const navNames = (body) => [...body.match(/<nav class="doc-nav" aria-label="Documents">([\s\S]*?)<\/nav>/)[1].matchAll(/<li><a [^>]*>([^<]*)<\/a><\/li>/g)].map((m) => m[1]);
const section = (html, heading) => {
  const from = html.indexOf(`<h2>${heading}</h2>`);
  return from < 0 ? '' : html.slice(from, html.indexOf('</section>', from));
};

test('DH-1831: titles drop a shared prefix', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Readme\n',
    'docs/guide/runs.md': '# Hornbook guide: runs\n\nRuns text.\n',
    'docs/guide/models.md': '# Hornbook guide: models\n',
    'docs/guide/ui-tasks.md': '# Hornbook guide: hb ui Tasks view\n',
    'docs/notes.md': '# Notes: one\n',
  });
  const page = await start(t, [dir], box());
  const list = (await page.get('/p/shop/docs')).body;
  const topics = section(list, 'Guide topics');
  assert.deepEqual(titlesIn(topics).sort(), ['Models', 'Runs', 'hb ui Tasks view'].sort(), 'the rows show the plain titles, `hb` kept lower case');
  assert.ok(!titlesIn(list).some((title) => title.includes('Hornbook guide:')), 'no index row keeps the shared prefix');
  assert.deepEqual(titlesIn(section(list, 'Other documents in docs/')), ['Notes: one'], 'a prefix no other title of the group shares stays');
  const reader = (await page.get('/p/shop/docs/docs/guide/runs.md')).body;
  assert.deepEqual(navNames(reader).sort(), ['Models', 'Runs', 'hb ui Tasks view'].sort(), 'the reader\'s list shows the plain titles');
  assert.match(article(reader), /<h1 id="[^"]*">Hornbook guide: runs<\/h1>/, 'the document\'s own heading keeps its full text');
});

test('DH-1831: rows follow the shown titles', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Zulu readme\n',
    'docs/guide.md': '# Alpha guide\n',
    'docs/guide/a-zeta.md': '# Zeta\n',
    'docs/guide/b-alpha.md': '# Alpha\n',
    'docs/guide/c-mid.md': '# middle\n',
  });
  const page = await start(t, [dir], box());
  const list = (await page.get('/p/shop/docs')).body;
  assert.deepEqual(titlesIn(section(list, 'Guide topics')), ['Alpha', 'middle', 'Zeta'], 'the index sorts a group by its shown titles, in either case');
  assert.deepEqual(titlesIn(section(list, 'Start here')), ['Zulu readme', 'Alpha guide'], 'Start here keeps the README first and the guide second');
  assert.deepEqual(navNames((await page.get('/p/shop/docs/docs/guide/a-zeta.md')).body), ['Alpha', 'middle', 'Zeta'], 'the reader\'s list follows the same order');
});

test('DH-1831: the manual pages have their own group', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n', 'docs/guide/runs.md': '# Runs\n', 'docs/guide/manual/tasks.md': '# Tasks page\n', 'docs/other.md': '# Other\n' });
  const page = await start(t, [dir], box());
  const list = (await page.get('/p/shop/docs')).body;
  const topics = list.indexOf('<h2>Guide topics</h2>');
  const manual = list.indexOf('<h2>Manual</h2>');
  const other = list.indexOf('<h2>Other documents in docs/</h2>');
  assert.ok(topics >= 0 && manual > topics && other > manual, 'the Manual group comes after Guide topics');
  assert.deepEqual(docLinks(section(list, 'Manual')), ['docs/guide/manual/tasks.md'], 'the manual page is listed under Manual');
  assert.deepEqual(docLinks(section(list, 'Guide topics')), ['docs/guide/runs.md'], 'and not under Guide topics');
  assert.deepEqual(navNames((await page.get('/p/shop/docs/docs/guide/manual/tasks.md')).body), ['Tasks page'], 'the reader lists the Manual group');
});

test('DH-1831: search results show title and path', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Readme\n',
    'docs/guide/runs.md': '# Hornbook guide: runs\n\nThe Zebra word lives here.\n',
    'docs/guide/models.md': '# Hornbook guide: models\n',
  });
  const page = await start(t, [dir], box());
  const html = (await page.get('/p/shop/docs?q=zebra')).body;
  const links = [...html.matchAll(/<li class="docs-hit"><a href="([^"]*)">([\s\S]*?)<\/a>/g)];
  assert.deepEqual(links.map((m) => m[1]), ['/p/shop/docs/docs/guide/runs.md#hornbook-guide-runs']);
  const text = links[0][2];
  assert.match(text, /^Runs\b/, `the link leads with the shown title: ${text}`);
  assert.ok(!text.includes('Hornbook guide:'), `the link drops the shared prefix: ${text}`);
  assert.match(text, /<span class="doc-path">docs\/guide\/runs\.md<\/span>$/, 'the path closes the link, in small muted text');
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(ruleOf(style, '.docs-hit mark'), 'the highlight has its rule');
  assert.doesNotMatch(ruleOf(style, '.docs-hit mark'), /padding/, 'the highlight has no padding');
  assert.match(html, /<input type="search"[^>]* placeholder="Search documents"/, 'the hint fits a phone');
});

test('DH-1831: front matter is not shown', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, { 'README.md': '# Readme\n', 'docs/fm.md': '---\nname: x\ndescription: y\n---\n# Title\n\nBody words.\n' });
  const page = await start(t, [dir], box());
  const doc = article((await page.get('/p/shop/docs/docs/fm.md')).body);
  assert.ok(!doc.includes('description: y'), `the reader leaves the front matter out: ${doc}`);
  assert.match(doc, /^<article class="doc"><h1 id="title">Title<\/h1>/, 'the first heading is the document\'s title');
  const found = (await page.get('/p/shop/docs?q=description%3A%20y')).body;
  assert.deepEqual(docLinks(found), ['docs/fm.md'], 'the source text still finds the document');
  assert.doesNotMatch(found, /<li class="docs-hit">[\s\S]*?<\/a><p>/, 'with no snippet from the front matter');
  assert.deepEqual([...headingIds(loadDocuments({ dir }), 'docs/fm.md')], ['title'], 'other views link only to the headings the reader shows');
});

// DH-2880: each file's name puts it in the reverse of the wanted order, so the order by path never passes by chance.
test('DH-2898: a document whose title is the search comes first, however it is written', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Readme\n',
    'docs/a.md': '# After a landing\n\nWords.\n',
    'docs/b.md': '# Gaps in a landing\n\nWords.\n',
    'docs/z.md': '# Landing\n\nWords.\n',
  });
  const page = await start(t, [dir], box());
  for (const q of ['landing', 'LANDING']) {
    assert.deepEqual(docLinks((await page.get(`/p/shop/docs?q=${q}`)).body), ['docs/z.md', 'docs/a.md', 'docs/b.md'], q);
  }
});

test('DH-2880: a search lists title matches first, then headings, then mentions, each in the present order, and a heading match opens there', async (t) => {
  const dir = install(shopFixture(), 'shop');
  commit(dir, {
    'README.md': '# Readme\n',
    'docs/a-mention.md': '# First page\n\nOne line about a zebra crossing.\n',
    'docs/b-mention.md': '# Second page\n\nAnother zebra crossing.\n',
    'docs/c-heading.md': '# Third page\n\nThe zebra crossing is told below.\n\n## More\n\nWords.\n\n### The Zebra Crossing\n\nHow it works.\n',
    'docs/d-title.md': '# Zebra crossing\n\nThe page itself.\n',
    'docs/e-title.md': '# How a zebra crossing is painted\n\nThe other page.\n',
  });
  const page = await start(t, [dir], box());
  const html = (await page.get('/p/shop/docs?q=zebra%20crossing')).body;
  assert.deepEqual(docLinks(html), ['docs/d-title.md', 'docs/e-title.md', 'docs/c-heading.md', 'docs/a-mention.md', 'docs/b-mention.md']);
  const links = [...html.matchAll(/<li class="docs-hit"><a href="([^"]*)">([\s\S]*?)<\/a>/g)];
  const heading = links.find((m) => m[1].includes('c-heading'));
  assert.equal(heading[1], '/p/shop/docs/docs/c-heading.md#the-zebra-crossing', 'the result opens at its matching heading, not at the earlier mention');
  assert.match(heading[2], /› The Zebra Crossing</, 'and names that heading');
  const excerpts = [...html.matchAll(/<\/a><p>([\s\S]*?)<\/p><\/li>/g)].map((m) => m[1]);
  assert.deepEqual(excerpts, ['The page itself.', 'The other page.', 'How it works.', 'One line about a <mark>zebra crossing</mark>.', 'Another <mark>zebra crossing</mark>.'],
    'the excerpt is the text under the heading and never repeats the title or heading the link shows');
});

test('DH-2880: the project goals stand under Start here, and a project without them shows none', async (t) => {
  const dir = install(shopFixture(), 'shop');
  const lab = install(labFixture(), 'lab');
  commit(dir, { 'README.md': '# Readme\n', 'docs/goals.md': '# Goals\n\nWhat we want.\n', 'docs/alpha.md': '# Alpha\n' });
  commit(lab, { 'README.md': '# Readme\n', 'docs/alpha.md': '# Alpha\n' });
  const page = await start(t, [dir, lab], box());
  const list = (await page.get('/p/shop/docs')).body;
  assert.ok(docLinks(section(list, 'Start here')).includes('docs/goals.md'), 'the goals are under Start here');
  assert.deepEqual(docLinks(section(list, 'Other documents in docs/')), ['docs/alpha.md'], 'and not listed a second time');
  assert.ok(!(await page.get('/p/lab/docs')).body.includes('goals.md'), 'a project without goals names none');
});
