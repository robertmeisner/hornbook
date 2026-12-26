import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { storeDir } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.join(TEST_TMP, 'builder');
const file = (name) => path.join(root, name);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
const code = ['bin/hb.mjs', 'package.json', 'src/identity.mjs', 'src/util.mjs', 'src/names.mjs', 'src/committed-state.mjs'];
const libs = ['cache', 'names', 'process-tree', 'remotes', 'run-refs', 'settings-fault', 'silent-remote'].map(name => `components/backlog/lib/${name}.mjs`);
const hash = data => createHash('sha256').update(data).digest('hex');

function referenceTree(paths) {
  return hash(paths.toSorted().map(name => {
    const bytes = fs.readFileSync(file(name), 'latin1').replace(/\r\n/g, '\n');
    return `${name}\0${hash(bytes)}\n`;
  }).join(''));
}

test('each cold identity reads every tree input once and preserves release evidence across edits', async () => {
  for (const name of [...code, ...libs]) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.copyFileSync(path.resolve(import.meta.dirname, '..', name), file(name));
  }
  fs.mkdirSync(file('docs'));
  fs.writeFileSync(file('docs/guide.md'), Buffer.from([255, 0, 13, 10, 128]));
  const { builderIdentity } = await import(pathToFileURL(file('src/identity.mjs')));
  const observed = {}, expected = {};
  async function check(state, revision = null, ids = null) {
    const builder = state === 'untracked' ? [...code, 'src/extra.mjs'] : code;
    const host = [...builder, ...libs];
    const source = [...host, 'docs/guide.md'];
    const reads = observed[state] = {};
    expected[state] = Object.fromEntries(source.map(name => [name, 1]));
    const cache = path.join(storeDir(), 'identity-cache.json');
    async function probe(kind, count) {
      const worker = await import(pathToFileURL(file('src/identity.mjs')) + '?' + state + kind);
      const before = fs.existsSync(cache) ? fs.readFileSync(cache) : null;
      const read = fs.promises.readFile;
      let active = 0, peak = 0;
      const names = [];
      fs.promises.readFile = async (name, ...args) => {
        names.push(path.relative(root, name).split(path.sep).join('/'));
        peak = Math.max(peak, ++active);
        try { return await read(name, ...args); } finally { active--; }
      };
      let result;
      try { result = await worker.builderIdentity({ writeCache: false, probe: true }); }
      finally { fs.promises.readFile = read; }
      assert.equal(peak, count, state + ' ' + kind + ' concurrent probe reads');
      assert.deepEqual(names.sort(), count ? source.toSorted() : []);
      assert.deepEqual(fs.existsSync(cache) ? fs.readFileSync(cache) : null, before);
      return result;
    }
    const cold = await probe('miss', 4);
    const read = fs.readFileSync;
    fs.readFileSync = (name, options) => {
      if (!options) {
        const key = path.relative(root, name).split(path.sep).join('/');
        reads[key] = (reads[key] ?? 0) + 1;
      }
      return read(name, options);
    };
    let identity;
    try { identity = builderIdentity(); } finally { fs.readFileSync = read; }
    const sourceContent = referenceTree(source);
    assert.deepEqual(identity, {
      version: JSON.parse(read(file('package.json'), 'utf8')).version,
      fingerprint: referenceTree(builder), hostFingerprint: referenceTree(host),
      revision, sourceContent, source: ids ? `git:${hash(ids)}` : `files:${sourceContent}`,
    }, state);
    assert.deepEqual(cold, identity);
    assert.deepEqual(await probe('hit', 0), identity);
    return identity;
  }

  await check('unpacked');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  const ids = git('rev-parse', 'HEAD:bin', 'HEAD:src', 'HEAD:package.json', 'HEAD:components', 'HEAD:docs/guide.md');
  const clean = await check('clean', git('rev-parse', 'HEAD').trim(), ids);
  fs.appendFileSync(file('bin/hb.mjs'), '\r\n// changed\r\n');
  assert.notEqual((await check('modified')).fingerprint, clean.fingerprint);
  git('restore', 'bin/hb.mjs');
  fs.writeFileSync(file('src/extra.mjs'), '// untracked');
  await check('untracked', null, ids);
  assert.deepEqual(observed, expected);
});
