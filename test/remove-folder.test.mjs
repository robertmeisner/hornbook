// DH-2993: what a test's own folder that cannot be removed does to the test (test/remove-folder.mjs). A case of
// tidying up starts a small test file that names its system, refuses the removals and skips the waits, and a case of a
// step does the same in this process, so no folder is really held.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clearIntegration, command, integrationDir, integrationJournal, journalFile } from './groom-baseline-fixture.mjs';
import { placeFolder } from './place-folder.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const FILE = path.join(TEST_TMP, 'held.mjs');
fs.writeFileSync(FILE, `import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from ${JSON.stringify(new URL('./remove-folder.mjs', import.meta.url).href)};
const { root, platform, held, ending } = JSON.parse(process.argv[2]);
Object.defineProperty(process, 'platform', { value: platform });
const remove = fs.rmSync;
fs.rmSync = (folder, options) => {
  assert.equal(path.dirname(folder), root);
  assert.deepEqual([options.recursive, options.force], [true, true]);
  const { first, always } = held[path.basename(folder)];
  const code = first?.shift() ?? always;
  if (code) throw Object.assign(new Error(code + ', cannot remove ' + folder), { code });
  remove(folder, options);
};
let waited = 0;
Atomics.wait = (cell, index, value, ms) => { waited += ms; return 'timed-out'; };
const tidy = () => { for (const name of Object.keys(held)) removeFolder(path.join(root, name)); };
if (ending === 'at exit') process.on('exit', tidy);
test('a case', () => {
  try {
    if (ending === 'fails') assert.fail('the assertion of the case');
  } finally {
    if (ending !== 'at exit') tidy();
    if (ending === 'resets the exit code') process.exitCode = undefined;
  }
});
process.on('exit', () => console.log('waited ' + waited + ' ms'));
`);

// Runs the small file, whose folders are the keys of `held`: `first` names the codes that refuse the first removals and
// `always` the code that refuses every later one. Returns { status, stdout, stderr, waited, at }, where at(name) is a folder.
function ended(platform, held, ending) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'held-'));
  const at = (name) => path.join(root, name);
  for (const name of Object.keys(held)) {
    fs.mkdirSync(at(name));
    fs.writeFileSync(path.join(at(name), 'file'), '');
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [FILE, JSON.stringify({ root, platform, held, ending })], { env, encoding: 'utf8', windowsHide: true });
  const waited = /waited (\d+) ms/.exec(r.stdout)?.[1];
  assert.ok(waited, `the small test file did not run:\n${r.stdout}\n${r.stderr}`);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, waited: Number(waited), at };
}

test('a passed test stays passed when its folder is held for a moment, and the folder is gone', () => {
  for (const platform of ['win32', 'linux']) {
    const r = ended(platform, { work: { first: ['EPERM', 'EBUSY', 'ENOTEMPTY'] } });
    assert.equal(r.status, 0, `${platform}: ${r.stdout}\n${r.stderr}`);
    assert.equal(r.stderr, '', platform);
    assert.equal(fs.existsSync(r.at('work')), false, platform);
  }
});

test('Windows: a passed test stays passed when its folders are held to the end, and one line names each', () => {
  const r = ended('win32', { one: { always: 'EPERM' }, two: { always: 'EBUSY' }, three: { always: 'ENOTEMPTY' } });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(r.stderr, [['one', 'EPERM'], ['two', 'EBUSY'], ['three', 'ENOTEMPTY']]
    .map(([name, code]) => `cannot remove the temporary folder ${r.at(name)}: ${code}\n`).join(''));
  assert.ok(r.waited >= 3 * 2000 && r.waited <= 3 * 10000, `a few seconds for each folder, not ${r.waited} ms for three`);
});

test('any other error, and a folder held to the end on Linux and macOS, is shown and fails a passed test file', () => {
  for (const [platform, code, ending] of [['win32', 'EIO'], ['linux', 'EPERM'], ['darwin', 'EBUSY'],
    ['win32', 'EIO', 'resets the exit code'], ['linux', 'EPERM', 'at exit']]) {
    const r = ended(platform, { work: { always: code } }, ending), name = `${platform} ${code} ${ending ?? ''}`;
    assert.notEqual(r.status, 0, name);
    assert.ok(r.stderr.includes(`Error: ${code}, cannot remove ${r.at('work')}`), `${name}: ${r.stderr}`);
    assert.equal(r.waited > 0, code !== 'EIO', `${name}: only a held folder is tried again`);
  }
});

test('a failed assertion stays visible when the removal in its finally block fails too', () => {
  for (const [platform, code] of [['win32', 'EPERM'], ['win32', 'EIO'], ['linux', 'EPERM']]) {
    const r = ended(platform, { work: { always: code } }, 'fails'), name = `${platform} ${code}`;
    assert.equal(r.status, 1, name);
    assert.match(r.stdout, /the assertion of the case/, name);
    assert.ok(r.stderr.includes(r.at('work')), `${name}: ${r.stderr}`);
  }
});

test('a folder that is already gone counts as removed', () => {
  removeFolder(path.join(TEST_TMP, 'never-made')); // a failure would be printed and fail this file
});

// DH-2996: runs `step` in this process on the named system, while the first `refusals` removals of `folder` are refused with
// `code` and the waits are skipped. Returns the error the step threw, if any, and the time it would have waited. The
// system is set only here, after the fixtures were made, because they read it too.
function whileHeld(t, { platform, folder, code = 'EPERM', refusals = Infinity }, step) {
  const system = Object.getOwnPropertyDescriptor(process, 'platform'), remove = fs.rmSync;
  let refused = 0, waited = 0, error = null;
  const mocks = [t.mock.method(fs, 'rmSync', (dir, options) => {
    assert.equal(dir, folder);
    assert.deepEqual([options.recursive, options.force], [true, true]);
    if (refused < refusals) { refused++; throw Object.assign(new Error(`${code}, cannot remove ${dir}`), { code }); }
    remove(dir, options);
  }), t.mock.method(Atomics, 'wait', (cell, index, value, ms) => { waited += ms; return 'timed-out'; })];
  Object.defineProperty(process, 'platform', { ...system, value: platform });
  try { step(); } catch (e) { error = e; } finally {
    Object.defineProperty(process, 'platform', system);
    for (const m of mocks) m.mock.restore();
  }
  return { error, waited };
}
const filled = () => {
  const folder = fs.mkdtempSync(path.join(TEST_TMP, 'step-'));
  fs.writeFileSync(path.join(folder, 'file'), '');
  return folder;
};
const stopped = ({ error, waited }, folder) => {
  assert.equal(error?.message, `EPERM, cannot remove ${folder}`, 'the step stops with the error that names the folder');
  assert.ok(waited >= 2000 && waited <= 10000, `after a few seconds, not ${waited} ms`);
};

for (const platform of ['win32', 'linux']) {
  test(`${platform}: a step whose folder stays held stops with the error that names it`, (t) => {
    const folder = filled();
    stopped(whileHeld(t, { platform, folder }, () => removeFolder(folder, { step: true })), folder);
  });
}

test('a step goes on when its folder is held for a moment, and the folder is gone', (t) => {
  const folder = filled();
  const { error, waited } = whileHeld(t, { platform: 'win32', folder, refusals: 3 }, () => removeFolder(folder, { step: true }));
  assert.equal(error, null);
  assert.ok(waited > 0);
  assert.equal(fs.existsSync(folder), false);
});

test('a step stops at once on any other error', (t) => {
  const folder = filled();
  const { error, waited } = whileHeld(t, { platform: 'win32', folder, code: 'EIO' }, () => removeFolder(folder, { step: true }));
  assert.deepEqual([error?.code, waited], ['EIO', 0]);
});

test('Windows: a groom baseline test never goes on with the integration records it had to clear', (t) => {
  const { run } = integrationJournal({ checks: { check: command } });
  stopped(whileHeld(t, { platform: 'win32', folder: integrationDir }, () => clearIntegration()), integrationDir);
  assert.ok(fs.existsSync(journalFile(run)), 'the records were really there');
});

test('Windows: a test of the places for long checks never goes on with places it had to clear', (t) => {
  const places = placeFolder(t, path.join(TEST_TMP, 'places-home'));
  places.hold(1, 'holder-run', '/work/other-project');
  stopped(whileHeld(t, { platform: 'win32', folder: places.dir }, () => places.clear()), places.dir);
});

test('Windows: the working folder of a program that is just ending is removed', { skip: process.platform !== 'win32' && 'only Windows holds the working folder of a program' }, async (t) => {
  const folder = path.join(TEST_TMP, 'working-folder'), end = path.join(TEST_TMP, 'end-now');
  fs.mkdirSync(folder);
  const program = spawn(process.execPath, ['-e', `setInterval(() => { if (fs.existsSync(${JSON.stringify(end)})) process.exit(); }, 20);
    setTimeout(() => process.exit(1), 60000); console.log('started');`], { cwd: folder, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const closed = once(program, 'close');
  const refusals = [], remove = fs.rmSync;
  t.mock.method(fs, 'rmSync', (dir, options) => {
    try { return remove(dir, options); } catch (e) {
      assert.equal(dir, folder);
      refusals.push(e.code);
      fs.writeFileSync(end, ''); // the program ends only after the first refusal
      throw e;
    }
  });
  try {
    await Promise.race([once(program.stdout, 'data'), closed.then(() => assert.fail('the program ended before it started its wait'))]);
    removeFolder(folder);
    assert.ok(refusals.length > 0, 'the program held the folder at the first try');
    assert.equal(fs.existsSync(folder), false, refusals.join(' '));
  } finally {
    fs.writeFileSync(end, '');
    await closed;
  }
});
