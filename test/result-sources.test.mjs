// DH-3184: hb store sources reads a list that names a finished result and the files needed to change it later, and tells
// which of them are still there. One temporary repository holds the results; the files lie in folders beside it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resultSources } from '../src/result-sources.mjs';
import { hashFile, objectPath, storePut, storeRoot } from '../src/store.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const repo = path.join(TEST_TMP, 'repo');
execFileSync('git', ['init', '-q', repo], { windowsHide: true });
const hb = (...args) => spawnSync(process.execPath, [HB, 'store', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
const link = (target, at) => fs.symlinkSync(target, at, 'junction');

const FILES = [['script', 'scripts/cut.py'], ['helper', 'lib/titles.py'], ['data file', 'data/takes.csv']];
let count = 0;
// A stored result and a work folder with its three files, moved after the list was written. `change` edits the list first.
function example(change = () => {}) {
  const base = path.join(TEST_TMP, `example-${++count}`);
  const before = path.join(base, 'before'), work = path.join(base, 'moved', 'work');
  for (const [role, rel] of FILES) {
    fs.mkdirSync(path.dirname(path.join(before, rel)), { recursive: true });
    fs.writeFileSync(path.join(before, rel), `${role} ${count}\n`);
  }
  const film = path.join(base, 'film.mp4');
  fs.writeFileSync(film, `film ${count}\n`);
  const hex = storePut(repo, film);
  const list = {
    result: { name: 'intro-film', sha256: `sha256:${hex}` },
    files: FILES.map(([role, rel]) => ({ role, folder: 'work', path: rel, sha256: hashFile(path.join(before, rel)) })),
  };
  change(list);
  const file = path.join(base, 'intro-film.sources.json');
  fs.writeFileSync(file, typeof list.text === 'string' ? list.text : JSON.stringify(list));
  fs.mkdirSync(path.dirname(work));
  fs.renameSync(before, work);
  return { base, work, file, object: objectPath(storeRoot(repo), hex), folder: `work=${work}` };
}
const report = (e, folders = [e.folder]) => resultSources(repo, e.file, folders);
const NOBODY = 'rebuild: nobody tried to rebuild the result from these files';
// The report of an example with the named lines in place of its good ones.
const lines = ({ result = 'whole', script = 'unchanged', helper = 'unchanged', data = 'unchanged', rebuild = NOBODY } = {}) => [
  `result intro-film: ${result}`, `script work/scripts/cut.py: ${script}`, `helper work/lib/titles.py: ${helper}`, `data file work/data/takes.csv: ${data}`, rebuild];

test('moved files read unchanged with exit 0; a removed, then replaced helper is the one entry named, with exit 1', () => {
  const e = example();
  const all = hb('sources', e.file, '--folder', e.folder);
  assert.deepEqual([all.stdout, all.stderr, all.status], [`${lines().join('\n')}\n`, '', 0]);
  fs.rmSync(path.join(e.work, 'lib/titles.py'));
  const lost = hb('sources', e.file, '--folder', e.folder);
  assert.deepEqual([lost.stdout, lost.stderr, lost.status], [`${lines({ helper: 'missing' }).join('\n')}\n`, '', 1]);
  fs.writeFileSync(path.join(e.work, 'lib/titles.py'), 'another helper\n');
  assert.deepEqual(report(e), { ok: false, lines: lines({ helper: 'changed' }) });
});

test('--folder stays an unknown option of every other form', () => {
  const res = hb('verify', '--folder', 'work=.');
  assert.equal(res.status, 2);
  assert.match(res.stderr, /unknown option '--folder'/);
});

test('a file whose state cannot be known reads unknown with the reason, and the list keeps its bytes', (t) => {
  const unrecorded = (list) => { list.files[1].sha256 = 'unknown'; };
  const replaceLib = (put) => (e) => { fs.rmSync(path.join(e.work, 'lib'), { recursive: true }); put(path.join(e.work, 'lib')); };
  const refuseRead = () => {
    const open = fs.openSync;
    t.mock.method(fs, 'openSync', (file, ...rest) => {
      if (path.basename(String(file)) === 'titles.py') throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' });
      return open(file, ...rest);
    });
  };
  const noFolder = 'unknown (no --folder was given for work)';
  for (const [name, change, prepare, folders, expected] of [
    ['never recorded', unrecorded, () => {}, undefined, { helper: 'unknown (its content was never recorded)' }],
    ['never recorded and gone', unrecorded, replaceLib(() => {}), undefined, { helper: 'missing' }],
    ['its folder is a file now', undefined, replaceLib((lib) => fs.writeFileSync(lib, '')), undefined, { helper: 'missing' }],
    ['a folder lies in its place', undefined, replaceLib((lib) => fs.mkdirSync(path.join(lib, 'titles.py'), { recursive: true })), undefined, { helper: 'missing' }],
    ['a link that leads to itself', undefined, replaceLib((lib) => link(lib, lib)), undefined, { helper: 'unknown (it cannot be read, ELOOP)' }],
    ['no right to read it', undefined, refuseRead, undefined, { helper: 'unknown (it cannot be read, EACCES)' }],
    ['no --folder', undefined, () => {}, [], { script: noFolder, helper: noFolder, data: noFolder }],
  ]) {
    const e = example(change);
    const bytes = fs.readFileSync(e.file);
    prepare(e);
    assert.deepEqual(report(e, folders), { ok: false, lines: lines(expected) }, name);
    assert.ok(fs.readFileSync(e.file).equals(bytes), `${name}: the list changed`);
    t.mock.restoreAll();
  }
});

test('a lost or damaged result is told apart from its unchanged files', () => {
  const missing = example((list) => { list.result.sha256 = 'c'.repeat(64); });
  assert.deepEqual(report(missing), { ok: false, lines: lines({ result: 'missing' }) });
  const damaged = example();
  fs.chmodSync(damaged.object, 0o644);
  fs.writeFileSync(damaged.object, 'damaged\n');
  assert.deepEqual(report(damaged), { ok: false, lines: lines({ result: 'damaged' }) });
});

test('the rebuild line says that nobody tried, or repeats the text of the list', () => {
  const text = 'Kim rebuilt the film from these files; picture and sound were the same.';
  assert.equal(report(example()).lines.at(-1), NOBODY);
  assert.equal(report(example((list) => { list.rebuilt = text; })).lines.at(-1), `rebuild: ${text}`);
});

test('a path, list or --folder that is refused names its entry, before any declared file is read', (t) => {
  const at = (rel) => (list) => { list.files[1].path = rel; };
  const nothing = () => {};
  const linkOut = (e) => link(path.join(e.base, 'outside'), path.join(e.work, 'out'));
  const helper = (rel) => `file 2 (helper, work/${rel})`;
  const twin = ' is the same place as file 1 (script, work/scripts/cut.py)';
  for (const [name, change, prepare, folders, expected] of [
    ['..', at('../outside/secret.txt'), nothing, undefined, [helper('../outside/secret.txt'), 'has a ..']],
    ['.. inside', at('lib/../lib/titles.py'), nothing, undefined, [helper('lib/../lib/titles.py'), 'has a ..']],
    ['absolute', at(`${TEST_TMP}/secret.txt`), nothing, undefined, ['file 2 (helper, in work)', 'is absolute']],
    ['drive letter', at('C:/outside/secret.txt'), nothing, undefined, ['file 2 (helper, in work)', 'drive letter']],
    ['backslash', at('lib\\titles.py'), nothing, undefined, [helper('lib\\titles.py'), 'backslash']],
    ['no file', at('./'), nothing, undefined, [helper('./'), 'names no file']],
    ['link outside', at('out/secret.txt'), linkOut, undefined, [helper('out/secret.txt'), 'a link leads out']],
    ['link to a lost place outside', at('out/secret.txt'), (e) => link(path.join(e.base, 'gone'), path.join(e.work, 'out')), undefined, [helper('out/secret.txt'), 'a link leads out']],
    ['link through a file outside', at('out/secret.txt'), (e) => link(path.join(e.base, 'outside', 'secret.txt', 'x'), path.join(e.work, 'out')), undefined, [helper('out/secret.txt'), 'a link leads out']],
    ['one place, written differently', at('./scripts//cut.py'), nothing, undefined, [helper('./scripts//cut.py'), twin]],
    ['one place on Windows and macOS', at('Scripts/Cut.py'), nothing, undefined, [helper('Scripts/Cut.py'), twin]],
    ['one place through a link', at('again/cut.py'), (e) => link(path.join(e.work, 'scripts'), path.join(e.work, 'again')), undefined, [helper('again/cut.py'), twin]],
    ['one place through two folder names', (list) => { Object.assign(list.files[1], { folder: 'lib', path: 'cut.py' }); }, nothing, (e) => [e.folder, `lib=${path.join(e.work, 'scripts')}`], ['file 2 (helper, lib/cut.py)', twin]],
    ['a folder name the list does not use', undefined, nothing, (e) => [e.folder, `wrok=${e.work}`], ['--folder wrok', 'does not use']],
    ['a --folder that is a file', undefined, nothing, (e) => [`work=${e.file}`], ['--folder work', 'is not a folder']],
    ['a --folder that is not there', undefined, nothing, (e) => [`work=${e.work}-gone`], ['--folder work', 'is not a folder']],
    ['a --folder without a name', undefined, nothing, (e) => [e.work], ['--folder takes <name>=<path>']],
    ['a --folder given twice', undefined, nothing, (e) => [e.folder, e.folder], ['--folder work is given twice']],
    ['no JSON', (list) => { list.text = '{'; }, nothing, undefined, ['intro-film.sources.json is not a valid list']],
    ['no files', (list) => { list.files = []; }, nothing, undefined, ['"files" must name at least one file']],
    ['a missing field', (list) => { delete list.files[1].role; }, nothing, undefined, ['file 2 has no "role"']],
    ['a mistyped field', (list) => { list.rebuild = 'Kim did'; }, nothing, undefined, ['the list has an unknown field "rebuild"']],
    ['no hash', (list) => { list.files[1].sha256 = '12zz'; }, nothing, undefined, [helper('lib/titles.py'), 'or the word unknown']],
    ['an unknown result', (list) => { list.result.sha256 = 'unknown'; }, nothing, undefined, ['the result: "sha256" must be']],
    ['a text of two lines', (list) => { list.rebuilt = 'yes\nresult other: whole'; }, nothing, undefined, ['"rebuilt" must be one line']],
  ]) {
    const e = example(change);
    const secret = path.join(e.base, 'outside', 'secret.txt');
    fs.mkdirSync(path.dirname(secret));
    fs.writeFileSync(secret, 'secret\n');
    prepare(e);
    const opened = t.mock.method(fs, 'openSync');
    assert.throws(() => report(e, folders?.(e)), (err) => {
      for (const part of expected) assert.ok(err.message.includes(part), `${name}: ${err.message}`);
      assert.ok(!err.message.includes(TEST_TMP), `${name} prints a folder of the computer: ${err.message}`);
      return true;
    }, name);
    assert.equal(opened.mock.callCount(), 0, `${name}: a file was read`);
    t.mock.restoreAll();
    assert.equal(fs.readFileSync(secret, 'utf8'), 'secret\n', name);
  }
});
