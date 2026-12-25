// DH-1954: the documented install and update commands lead to the newest published version (a v<x.y.z> tag), run with sh
// against a local repository; no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const upstream = path.join(TEST_TMP, 'upstream');
const old = path.join(TEST_TMP, 'old'); // a clone made when v0.9.0 was the newest version
const commits = {};

// The clone commands each page shows for a first setup.
const beforeProject = (block) => block.split('cd your-project')[0];
const PAGES = {
  'README.md': () => beforeProject(read('README.md').split('## Quickstart')[1].split('```sh\n')[1]),
  'site/index.html': () => beforeProject(read('site/index.html').match(/<pre [^>]*aria-label="Commands, first part">([^<]+)<\/pre>/)[1].replaceAll('&gt;', '>').replaceAll('&amp;', '&')),
  'docs/cold-start.md': () => read('docs/cold-start.md').match(/^git clone .+$/m)[0],
  'docs/readme-reference.md, Get hb': () => read('docs/readme-reference.md').match(/^3\. \*\*Get hb\.\*\*.*?`(git clone [^`]+)`/m)[1],
  'docs/readme-reference.md, Install hb once': () => read('docs/readme-reference.md').split('Install `hb` once on a machine')[1].split('```bash\n')[1].split('npm install')[0],
};

const sh = (cwd, script) => {
  assert.doesNotMatch(script, /<[a-z]/i, 'every placeholder has a value');
  return spawnSync('sh', ['-c', script], { cwd, encoding: 'utf8', windowsHide: true });
};
const install = (cwd, page) => sh(cwd, PAGES[page]().replace(/https:\/\/github\.com\/robertmeisner\/hornbook|<the repository URL>|<its URL>/g, pathToFileURL(upstream).href));
const folder = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));

describe('published version', { skip: spawnSync('sh', ['-c', 'exit 0'], { windowsHide: true }).status !== 0 && 'no sh here' }, () => {
  before(() => {
    fs.mkdirSync(upstream);
    git(upstream, 'init', '-q', '-b', 'main');
    for (const name of ['v0.9.0', 'v0.10.0', '0.11.0', 'newest commit']) {
      git(upstream, 'commit', '-q', '--allow-empty', '-m', name);
      if (name !== 'newest commit') git(upstream, 'tag', name);
      commits[name] = git(upstream, 'rev-parse', 'HEAD');
      if (name === 'v0.9.0') git(TEST_TMP, 'clone', '-q', '--branch', name, pathToFileURL(upstream).href, old);
    }
  });

  for (const page of Object.keys(PAGES)) {
    test(`first setup: ${page}`, () => {
      const cwd = folder('setup');
      const r = install(cwd, page);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(git(path.join(cwd, 'hornbook'), 'rev-parse', 'HEAD'), commits['v0.10.0']);
    });
  }

  test('a folder that was already there keeps its version', () => {
    const cwd = folder('present');
    const there = path.join(cwd, 'hornbook');
    git(cwd, 'clone', '-q', pathToFileURL(upstream).href, there);
    git(there, 'checkout', '-q', 'v0.9.0');
    assert.notEqual(install(cwd, 'docs/cold-start.md').status, 0, 'the clone refuses the folder');
    assert.equal(git(there, 'rev-parse', 'HEAD'), commits['v0.9.0']);
  });

  test('updating page', () => {
    assert.equal(git(old, 'tag', '--list'), 'v0.9.0', 'the clone does not know the newer version yet');
    const block = read('docs/guide/updating.md').split('**When the `hornbook` row says newer:**')[1]?.match(/```bash\n([\s\S]*?)```/)?.[1];
    assert.ok(block, 'the page shows the commands');
    const r = sh(TEST_TMP, block.replaceAll('<the hornbook folder>', old.replaceAll('\\', '/')).replaceAll('<newest>', '0.10.0'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(git(old, 'rev-parse', 'HEAD'), commits['v0.10.0']);
  });
});
