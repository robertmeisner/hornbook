// DH-2656: the website goes online only when a person starts its workflow on main, the page passes its own check, and its
// start message and clone command are the README's. It wears the Dark theme of hb ui, for everybody.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PICTURES } from '../scripts/product-pictures.mjs';
import { NAV_ORDER } from '../src/ui-components.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const real = fs.readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');

// What each job must hold, and nothing else: a deploy job with a condition of its own could run after a skipped build.
const JOBS = {
  build: { if: "github.ref == 'refs/heads/main'", needs: '', permissions: 'contents: read' },
  deploy: { if: '', needs: 'build', permissions: 'id-token: write, pages: write' },
};

function faults(text) {
  const yml = `${text.replace(/(^|\s)#.*$/gm, '$1')}\n`;
  // The value of a key at one indent: the rest of its line and every deeper line. A key in another spelling reads as absent.
  const value = (from, key, indent = '') => from.match(new RegExp(`^${indent}${key}:(.*\\n(?:(?:${indent} .*)?\\n)*)`, 'm'))?.[1] ?? '';
  const flat = (block) => block.split('\n').map((line) => line.trim()).filter(Boolean).sort().join(', ');
  const found = [];
  const starts = flat(value(yml, 'on'));
  if (starts !== 'workflow_dispatch:') found.push(`starts: ${starts}`);
  const jobs = value(yml, 'jobs');
  const names = [...jobs.matchAll(/^ {2}(\S.*?):/gm)].map((m) => m[1]).join(', ');
  if (names !== 'build, deploy') found.push(`jobs: ${names}`);
  for (const [job, keys] of Object.entries(JOBS)) {
    for (const [key, wanted] of Object.entries(keys)) {
      const is = flat(value(value(jobs, job, '  '), key, '    '));
      if (is !== wanted) found.push(`${job} ${key}: ${is}`);
    }
  }
  for (const [, action] of yml.matchAll(/\buses['"]?:\s*(\S+)/g)) {
    if (!/@[0-9a-f]{40}$/.test(action)) found.push(`action: ${action}`);
  }
  return found;
}

// Each made-up copy differs from the real workflow in one place and has exactly the named fault.
const MAIN_ONLY = "    if: github.ref == 'refs/heads/main'\n";
for (const [name, from, to, fault] of [
  ['a push start', '  workflow_dispatch:\n', '  workflow_dispatch:\n  push:\n', 'starts: push:, workflow_dispatch:'],
  ['a pull-request start', '  workflow_dispatch:\n', '  pull_request:\n', 'starts: pull_request:'],
  ['a timed start', '  workflow_dispatch:\n', "  workflow_dispatch:\n  schedule:\n    - cron: '0 6 * * 1'\n", "starts: - cron: '0 6 * * 1', schedule:, workflow_dispatch:"],
  ['starts on one line', 'on:\n  workflow_dispatch:\n', 'on: [push, workflow_dispatch]\n', 'starts: [push, workflow_dispatch]'],
  ['no main condition', MAIN_ONLY, '', 'build if: '],
  ['a main condition in a comment only', MAIN_ONLY, `    #${MAIN_ONLY}`, 'build if: '],
  ['a deploy job that does not need the build', '    needs: build\n', '', 'deploy needs: '],
  ['a deploy job that runs after a skipped build', '    needs: build\n', '    needs: build\n    if: always()\n', 'deploy if: always()'],
  ['a build that may write', 'contents: read', 'contents: write', 'build permissions: contents: write'],
  ['a deploy job with one more right', '      pages: write\n', '      pages: write\n      contents: write\n', 'deploy permissions: contents: write, id-token: write, pages: write'],
  ['a job that names no rights', '    permissions:\n      contents: read\n', '', 'build permissions: '],
  ['a third job', 'jobs:\n', 'jobs:\n  extra:\n    runs-on: ubuntu-latest\n', 'jobs: extra, build, deploy'],
  ['an action named by a tag', /actions\/checkout@[0-9a-f]{40}/, 'actions/checkout@v7', 'action: actions/checkout@v7'],
]) {
  test(`the publishing workflow with ${name} is reported`, () => {
    const copy = real.replace(from, to);
    assert.notEqual(copy, real, 'the made-up copy equals the real workflow');
    assert.deepEqual(faults(copy), [fault]);
  });
}

test('only a person who starts the publishing workflow on main puts the website online', () => {
  assert.deepEqual(faults(real), []);
});

const python = spawnSync('python3', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0;
test("the page passes its own check: nothing is missing and no other server is asked", { skip: !python && 'python3 --version does not succeed here' }, () => {
  const r = spawnSync('python3', ['docs/site/check.py', '--site', 'site'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^check: nothing found$/m);
});

test("the page's start message and clone command are the README's", () => {
  const page = fs.readFileSync(new URL('../site/index.html', import.meta.url), 'utf8').replaceAll('<wbr>', '');
  const quickstart = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8').split('## Quickstart')[1].split('\n## ')[0];
  const message = page.match(/<pre id="message">([^<]+)<\/pre>/)?.[1];
  assert.ok(message, 'the page has a start message');
  assert.equal(quickstart.match(/```text\n([\s\S]*?)\n```/)?.[1], message);
  const clone = page.match(/git clone .+/)?.[0];
  assert.ok(clone, 'the page has a clone command');
  assert.equal(quickstart.match(/^git clone .+/m)?.[0], clone);
});

test("the page's colours have the names and the values of the app's Dark theme, whatever the reader's setting is", () => {
  const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const tokens = (css) => new Map([...css.matchAll(/(--[\w-]+):\s*([^;}]+)/g)].map(([, name, value]) => [name, value.replace(/,\s+/g, ',').trim()]));
  const app = tokens(read('src/ui-shell.mjs').match(/^const DARK = '(.*)';$/m)[1]);
  const block = read('site/style.css').match(/The Dark theme of hb ui([\s\S]*?)\/\* The page's own \*\//);
  assert.ok(block, 'site/style.css holds the colours of the app\'s Dark theme');
  const page = tokens(block[1]);
  assert.ok(page.size > 20, `${page.size} colours of the app stand in site/style.css`);
  for (const [name, value] of page) assert.equal(value, app.get(name), name);
  for (const file of ['site/style.css', 'site/index.html', 'site/404.html']) assert.doesNotMatch(read(file), /prefers-color-scheme/, file);
  const photo = (file) => fs.readFileSync(new URL(`../${file}/trails-dark.webp`, import.meta.url));
  assert.ok(photo('site/img').equals(photo('src/ui-assets')), 'the photo behind the title is the app\'s');
});

test('every picture of the app shows a view the app still has, and the pages show only pictures the script takes', () => {
  assert.deepEqual(PICTURES.filter(({ view }) => !NAV_ORDER.includes(view)), []);
  for (const page of ['site/index.html', 'README.md']) {
    const shown = [...fs.readFileSync(new URL(`../${page}`, import.meta.url), 'utf8').matchAll(/\bimg\/([\w-]+?)(?:-small)?-dark\.webp/g)].map(([, name]) => name);
    assert.ok(shown.length > 0, `${page} shows the app`);
    assert.deepEqual(shown.filter((name) => !PICTURES.some((picture) => picture.name === name)), [], page);
  }
});
