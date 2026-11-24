import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { documents, refused, sources } from '../components/backlog/lib/documents.mjs';
import { makeProject, git, task } from './backlog-helpers.mjs';

 test('refresh copies committed documents and preserves unchanged copies', () => {
  const { root, project } = makeProject();
  try {
    for (const [source] of sources) {
      fs.mkdirSync(path.dirname(path.join(project, source)), { recursive: true });
      fs.writeFileSync(path.join(project, source), 'first\r\nsecond\rthird\n');
    }
    git(project, 'add', '.'); git(project, 'commit', '-qm', 'sources');
    task(project, ['init', '--prefix', 'DH'], { as: 'test:actor' });
    const before = task(project, ['list', '--json']);
    const sourceHead = git(project, 'rev-parse', 'HEAD');
    const ledgerHead = git(path.join(project, 'backlog'), 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(project, 'README.md'), 'uncommitted change\n');
    const output = task(project, ['docs', 'refresh', '--now', '2025-01-01T00:00:00Z'], { as: 'test:actor' });
    const ledgerDir = path.join(project, 'backlog');
    assert.equal(git(ledgerDir, 'rev-list', '--count', `${ledgerHead}..HEAD`), '1');
    assert.equal(git(ledgerDir, 'log', '-1', '--format=%s'), `Refresh documents from ${sourceHead.slice(0, 12)}`);
    assert.match(output, /doc-9 README.md added/);
    const dir = path.join(project, 'backlog/docs');
    const files = fs.readdirSync(dir).sort();
    assert.equal(files.length, 9);
    for (const [i, [source, title, type]] of sources.entries()) {
      const name = `doc-${i + 1} - ${title.replaceAll(' ', '-')}.md`;
      assert.ok(files.includes(name));
      const document = fs.readFileSync(path.join(dir, name), 'utf8');
      const sample = `---\nid: doc-${i + 1}\ntitle: ${title}\ntype: ${type}\ncreated_date: 2025-01-01 00:00\nupdated_date: 2025-01-01 00:00\nsource: ${source}\n---\n`;
      assert.ok(document.startsWith(sample));
      const [header, copied] = document.slice(sample.length).split('\n\n');
      assert.match(header, new RegExp(`^Copy of ${source.replace('.', '\\.')}.*commit [a-f0-9]{12}\\. Edit the source file, not this copy\\.$`));
      assert.equal(copied, 'first\nsecond\nthird\n');
    }
    const original = new Map(files.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
    const ledgerBefore = git(path.join(project, 'backlog'), 'rev-parse', 'HEAD');
    const first = fs.readFileSync(path.join(dir, 'doc-1 - Guide.md'), 'utf8');
    assert.match(first, /source: docs\/guide.md\n---\nCopy of docs\/guide.md, last changed at commit [a-f0-9]{12}\. Edit the source file, not this copy\.\n\nfirst\nsecond\nthird\n$/);
    const second = task(project, ['docs', 'refresh'], { as: 'test:actor' });
    assert.equal((second.match(/unchanged/g) ?? []).length, 9);
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), ledgerBefore);
    const dryUnchanged = task(project, ['docs', 'refresh', '--dry-run'], { as: 'test:actor' });
    assert.equal((dryUnchanged.match(/unchanged/g) ?? []).length, 10);
    for (const [i, [source]] of sources.entries()) assert.ok(dryUnchanged.includes(`doc-${i + 1} ${source} unchanged`));
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), ledgerBefore);
    assert.deepEqual(task(project, ['list', '--json']).tasks, before.tasks);
    task(project, ['verify']);
    task(project, ['new', 'Example'], { as: 'test:actor' });
    for (const [file, text] of original) assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), text);
    fs.writeFileSync(path.join(project, 'README.md'), 'changed\n');
    git(project, 'add', 'README.md'); git(project, 'commit', '-qm', 'change');
    const changedHead = git(project, 'rev-parse', 'HEAD').slice(0, 12);
    const changed = task(project, ['docs', 'refresh', '--now', '2025-01-02T00:00:00Z'], { as: 'test:actor' });
    assert.match(changed, /doc-9 README.md updated/);
    assert.equal((changed.match(/unchanged/g) ?? []).length, 8);
    for (const [file, text] of original) {
      const after = fs.readFileSync(path.join(dir, file), 'utf8');
      if (file.startsWith('doc-9 ')) {
        assert.match(after, /created_date: 2025-01-01 00:00\nupdated_date: 2025-01-02 00:00/);
        assert.ok(after.includes(`Copy of README.md, last changed at commit ${changedHead}.`));
        assert.match(after, /\n\nchanged\n$/);
        assert.notEqual(after, text);
      } else assert.equal(after, text);
    }
    const ledger = git(path.join(project, 'backlog'), 'rev-parse', 'HEAD');
    assert.match(task(project, ['docs', 'refresh', '--commit', 'no-such-ref'], { as: 'test:actor', fail: true }), /no-such-ref/);
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), ledger);
    fs.writeFileSync(path.join(project, 'README.md'), ['token=abcdefghijklmnop', 'a@example.com', '/home/alice/file', 'cat /Users/alice/file', 'cat /c/Users/alice/file', 'export PATH=/usr/bin:/home/alice/bin', 'cat C:\\Users\\alice\\file', '~/a@example.com', '~/token=abcdefghijklmnop', '~/nested/a@example.com', '~/nested/token=abcdefghijklmnop', '//server/share/private', 'export PATH=/usr/bin://server/share/private', 'cat <//server/share/private', 'echo secret >//server/share/private', 'cat |//server/share/private', 'true;//server/share/private', 'true&&//server/share/private', '`//profiles/default`', 'Run cat `//profiles/default`.', "Run cat `//profiles/default`. Its `harness.json` extends the builder by a git reference, which [Making it yours](#making-it-yours) describes. The form is `git:<repository>@<version>//<folder>`; `@0.12` takes the newest stable 0.12.x tag, and `//profiles/default` reads the builder's profile:", "Its `harness.json` extends the builder by a git reference, which [Making it yours](#making-it-yours) describes. The form is `git:<repository>@<version>//<folder>`; `@0.12` takes the newest stable 0.12.x tag, and `//profiles/default` reads the builder's profile: Run cat `//profiles/default`.", 'file:///home/alice/file', 'file:///Users/alice/file', 'file:///c/Users/alice/file', 'cat file:///home/alice/file', 'file://127.0.0.1/home/alice/file', 'cat file://server/share/file'].join('\n'));
    git(project, 'add', 'README.md'); git(project, 'commit', '-qm', 'sensitive');
    const refusal = task(project, ['docs', 'refresh'], { as: 'test:actor', fail: true });
    assert.ok(refusal.includes('README.md:6'));
    assert.ok(refusal.includes('README.md:13'));
    for (let i = 1; i <= 18; i++) assert.ok(refusal.includes(`README.md:${i}`));
    for (let i = 23; i <= 28; i++) assert.match(refusal, new RegExp(`README\\.md:${i}(?:,|\\s|$)`));
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), ledger);
    fs.writeFileSync(path.join(project, 'README.md'), 'rounds/1/split/\ncat docs/home/alice/file\ngit clone ssh://example.com/project\nnpm test\n[guide](docs/guide.md)\n');
    git(project, 'add', 'README.md'); git(project, 'commit', '-qm', 'safe');
    task(project, ['docs', 'refresh'], { as: 'test:actor' });
    assert.ok(fs.readFileSync(path.join(dir, 'doc-9 - README.md'), 'utf8').endsWith('rounds/1/split/\ncat docs/home/alice/file\ngit clone ssh://example.com/project\nnpm test\n[guide](docs/guide.md)\n'));
    assert.equal(fs.readFileSync(path.join(dir, 'doc-1 - Guide.md'), 'utf8'), first);
    assert.throws(() => documents(project, 'no-such-ref', new Map(), new Date().toISOString()), /no-such-ref/);
    fs.unlinkSync(path.join(project, 'README.md')); git(project, 'add', '-A'); git(project, 'commit', '-qm', 'missing');
    assert.throws(() => documents(project, 'HEAD', new Map(), new Date().toISOString()), /README.md/);
    const beforeMissing = git(path.join(project, 'backlog'), 'rev-parse', 'HEAD');
    assert.match(task(project, ['docs', 'refresh'], { as: 'test:actor', fail: true }), /README.md/);
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), beforeMissing);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('copy rule refuses sensitive lines and accepts relative lines', () => {
  assert.equal(refused('The Git suffix `//profiles/default` is standalone.'), true);
  assert.equal(refused('git:owner/repo@0.12//profiles/default'), false);
  for (const line of ['token=abcdefghijklmnop', 'token=<secret>', 'a@example.com', '/home/alice/file', 'cat /Users/alice/file', 'cat /c/Users/alice/file', 'export PATH=/usr/bin:/home/alice/bin', 'cat C:\\Users\\alice\\file', '~/nested/a@example.com', '~/nested/token=abcdefghijklmnop', '//server/share/private', 'cat //server/share/file', 'cat <//server/share/private', 'echo secret >//server/share/private', 'cat |//server/share/private', 'true;//server/share/private', 'true&&//server/share/private', '`//profiles/default`', 'Run `cat //profiles/default`.', 'Run cat `//profiles/default`.']) assert.equal(refused(line), true, line);
  for (const line of ['rounds/1/split/', 'cat docs/home/alice/file', 'docs/Users/alice/file', 'docs/c/Users/alice/file', 'npm test', '[guide](docs/guide.md)', 'C:/...', '~/.dev-harness', 'https://example.com/docs/guide', 'git clone ssh://example.com/project', 'git clone git+ssh://example.com/project']) assert.equal(refused(line), false, line);
});

test('repository sources pass the copy rule at HEAD', () => {
  assert.doesNotThrow(() => documents(process.cwd(), 'HEAD', new Map(), new Date().toISOString()));
});

test('the committed repository sources refresh in a temporary project with dry-run', () => {
  const { root, project } = makeProject();
  try {
    for (const [source] of sources) {
      fs.mkdirSync(path.dirname(path.join(project, source)), { recursive: true });
      const content = execFileSync('git', ['show', `HEAD:${source}`], { cwd: process.cwd(), windowsHide: true });
      fs.writeFileSync(path.join(project, source), content);
    }
    git(project, 'add', '.'); git(project, 'commit', '-qm', 'repository sources');
    task(project, ['init'], { as: 'test:actor' });
    const output = task(project, ['docs', 'refresh', '--dry-run'], { as: 'test:actor' });
    assert.equal((output.match(/ added/g) ?? []).length, 9);
    assert.match(output, /nothing was written/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

 test('existing front matter identifies documents independently of their filenames', () => {
  const existing = new Map([
    ['docs/custom.md', "---\nid: 'doc-12'\nsource: \"docs/guide.md\"\ncreated_date: '2024-01-01 00:00'\n---\nold\n\nold text\n"],
    ['docs/other.md', "---\nid: doc-20\nsource: unrelated.md\n---\nother\n"],
  ]);
  const result = documents(process.cwd(), 'HEAD', existing, '2025-01-01T00:00:00Z');
  assert.match(result.results[0], /^doc-12 docs\/guide.md updated$/);
  assert.match(result.results[1], /^doc-21 docs\/workflows.md added$/);
  assert.ok(result.changes.some(([file, content]) => file === 'docs/custom.md' && content === null));
  assert.match(result.changes.find(([file]) => file === 'docs/doc-12 - Guide.md')[1], /created_date: 2024-01-01 00:00/);
});

// A project whose commit holds the nine sources and the given guide files (path under docs/guide/ -> text), with an initialised ledger.
function guideProject(guide) {
  const { root, project } = makeProject();
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true }); fs.writeFileSync(path.join(project, file), text); };
  for (const [source] of sources) put(source, 'nine\n');
  for (const [file, text] of Object.entries(guide)) put(`docs/guide/${file}`, text);
  git(project, 'add', '.'); git(project, 'commit', '-qm', 'sources');
  task(project, ['init', '--prefix', 'DH'], { as: 'test:actor' });
  return { root, project, put, commit: (message) => { git(project, 'add', '-A'); git(project, 'commit', '-qm', message); } };
}

test('refresh copies each guide topic file as its own document and removes the copy of a deleted topic', () => {
  const { root, project, put, commit } = guideProject({ 'checks.md': 'Checks\nfirst\n', 'getting-started.md': 'Start\n', 'notes.txt': 'not markdown\n', 'Upper.md': 'upper case\n', 'sub/x.md': 'in a subfolder\n' });
  try {
    const ledger = path.join(project, 'backlog'), dir = path.join(ledger, 'docs');
    const refresh = (...args) => task(project, ['docs', 'refresh', ...args], { as: 'test:actor' }).trim().split('\n');
    const nine = sources.map(([source], i) => `doc-${i + 1} ${source}`);
    const read = () => new Map(fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));

    assert.deepEqual(refresh('--now', '2025-01-01T00:00:00Z'), [...nine.map((l) => `${l} added`), 'doc-10 docs/guide/checks.md added', 'doc-11 docs/guide/getting-started.md added']);
    const added = read();
    assert.deepEqual([...added.keys()].sort(), [...sources.map(([, title], i) => `doc-${i + 1} - ${title.replaceAll(' ', '-')}.md`), 'doc-10 - Guide-checks.md', 'doc-11 - Guide-getting-started.md'].sort());
    const header = (name) => `Copy of docs/guide/${name}.md, last changed at commit ${git(project, 'log', '-1', '--format=%H', '--', `docs/guide/${name}.md`).slice(0, 12)}. Edit the source file, not this copy.`;
    assert.equal(added.get('doc-10 - Guide-checks.md'), `---\nid: doc-10\ntitle: Guide checks\ntype: guide\ncreated_date: 2025-01-01 00:00\nupdated_date: 2025-01-01 00:00\nsource: docs/guide/checks.md\n---\n${header('checks')}\n\nChecks\nfirst\n`);
    assert.equal(added.get('doc-11 - Guide-getting-started.md'), `---\nid: doc-11\ntitle: Guide getting started\ntype: guide\ncreated_date: 2025-01-01 00:00\nupdated_date: 2025-01-01 00:00\nsource: docs/guide/getting-started.md\n---\n${header('getting-started')}\n\nStart\n`);

    const ledgerHead = git(ledger, 'rev-parse', 'HEAD');
    assert.deepEqual(refresh(), [...nine.map((l) => `${l} unchanged`), 'doc-10 docs/guide/checks.md unchanged', 'doc-11 docs/guide/getting-started.md unchanged']);
    assert.equal(git(ledger, 'rev-parse', 'HEAD'), ledgerHead);

    put('docs/guide/checks.md', 'Checks\nsecond\n'); commit('change a topic');
    assert.deepEqual(refresh('--now', '2025-01-02T00:00:00Z').slice(9), ['doc-10 docs/guide/checks.md updated', 'doc-11 docs/guide/getting-started.md unchanged']);
    const updated = read();
    assert.equal(updated.get('doc-10 - Guide-checks.md'), `---\nid: doc-10\ntitle: Guide checks\ntype: guide\ncreated_date: 2025-01-01 00:00\nupdated_date: 2025-01-02 00:00\nsource: docs/guide/checks.md\n---\n${header('checks')}\n\nChecks\nsecond\n`);
    for (const [file, text] of added) if (file !== 'doc-10 - Guide-checks.md') assert.equal(updated.get(file), text, file);

    fs.unlinkSync(path.join(project, 'docs/guide/getting-started.md')); commit('remove a topic');
    assert.deepEqual(refresh().slice(9), ['doc-10 docs/guide/checks.md unchanged', 'doc-11 docs/guide/getting-started.md removed']);
    const removed = read();
    assert.deepEqual([...removed.keys()], [...updated.keys()].filter((f) => f !== 'doc-11 - Guide-getting-started.md'));
    for (const [file, text] of removed) assert.equal(text, updated.get(file), file);
    const afterRemoval = git(ledger, 'rev-parse', 'HEAD');
    assert.deepEqual(refresh().slice(9), ['doc-10 docs/guide/checks.md unchanged']);
    assert.equal(git(ledger, 'rev-parse', 'HEAD'), afterRemoval);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a refused line in a guide topic file fails the refresh and writes nothing', () => {
  const { root, project } = guideProject({ 'checks.md': 'fine\na@example.com\n' });
  try {
    const ledgerHead = git(path.join(project, 'backlog'), 'rev-parse', 'HEAD');
    assert.match(task(project, ['docs', 'refresh'], { as: 'test:actor', fail: true }), /docs\/guide\/checks\.md:2/);
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), ledgerHead);
    assert.equal(fs.existsSync(path.join(project, 'backlog/docs')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('HEAD yields one guide document for every docs/guide/*.md file', () => {
  const topics = execFileSync('git', ['ls-tree', '--name-only', 'HEAD', 'docs/guide/'], { cwd: process.cwd(), encoding: 'utf8', windowsHide: true }).split('\n').filter((p) => p.endsWith('.md'));
  assert.ok(topics.length > 0);
  const { results, changes } = documents(process.cwd(), 'HEAD', new Map(), '2025-01-01T00:00:00Z');
  assert.deepEqual(results.slice(sources.length).map((line) => line.split(' ')[1]), topics);
  for (const [i, topic] of topics.entries()) {
    const copy = changes.find(([, content]) => content.includes(`\nsource: ${topic}\n`));
    assert.match(copy[1], new RegExp(`^---\\nid: doc-${sources.length + i + 1}\\ntitle: Guide [a-z0-9 ]+\\ntype: guide\\n`));
  }
});
