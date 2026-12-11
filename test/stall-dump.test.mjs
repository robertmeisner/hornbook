// DH-906: a test case that is still running after its limit leaves a dump of what the test holds open and waits on.
// Limits here are shortened to a few hundred milliseconds; the real limit is 120 s (QUIET_MS).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import nodeTest, { describe as nodeDescribe } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { stallDumpDir } from './run-suite.mjs';
import { MAX_ENTRIES, QUIET_MS, listFolder, processForest, stallFolder, stallWatch } from './stall-dump.mjs';

// This file tests Node's own test runner (node --test), whose output Bun's test runner does not give: under Bun the file
// is one skipped case naming that reason, and its cases do not register (DH-1910).
const UNDER_BUN = process.versions.bun ? "under Bun: this file tests Node's test runner (node --test), which Bun's runner does not replace" : '';
if (UNDER_BUN) nodeTest(UNDER_BUN, { skip: UNDER_BUN }, () => {});
const test = UNDER_BUN ? () => {} : nodeTest;
const describe = UNDER_BUN ? () => {} : nodeDescribe;

const here = import.meta.dirname;
const LINUX = process.platform === 'linux';
const HAS_SS = spawnSync('ss', ['-V'], { windowsHide: true }).status === 0;
const sandbox = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const dumps = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort() : []);
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
// The text of one section of a dump, found by the start of its heading.
const part = (text, title) => text.split(/^== /m).find((s) => s.startsWith(title)) ?? assert.fail(`no section "${title}" in:\n${text.slice(0, 2000)}`);
// The suite sets these for its test processes; the runs started here must not see them.
const cleanEnv = (extra) => ({ ...process.env, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: undefined, HB_TEST_STALL_DIR: undefined, HB_TEST_RESULTS: undefined, ...extra });
// Each wait has a deadline of its own and fails with what the folder holds: a synchronous wait is not cut by the test timeout,
// so a helper that never wrote a dump would otherwise hang this file, and the suite with it.
const DEADLINE_MS = 30000;
const lacking = (dir, count) => `${dumps(dir).length} of ${count} dumps in ${dir} after ${DEADLINE_MS} ms: ${fs.existsSync(dir) ? fs.readdirSync(dir).join(', ') || '(empty)' : '(no folder)'}`;
function blockUntil(dir, count) {
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  for (const end = performance.now() + DEADLINE_MS; dumps(dir).length < count;) {
    if (performance.now() > end) throw new Error(lacking(dir, count));
    Atomics.wait(sleep, 0, 0, 20);
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A node process run to its end without blocking this thread: { status, out } with its stdout and stderr together; a start error is the output.
const exec = (args, options) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { ...options, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.once('error', (e) => resolve({ status: null, out: `${out}${e.message}` }));
  child.once('close', (status) => resolve({ status, out }));
});
async function until(dir, count) {
  for (const end = performance.now() + DEADLINE_MS; dumps(dir).length < count;) {
    if (performance.now() > end) throw new Error(lacking(dir, count));
    await pause(20);
  }
}

test('#1 a case still running at its limit leaves one dump, with the test main thread blocked and never back in its event loop', async (t) => {
  const dir = sandbox('blocked');
  const out = path.join(dir, 'dumps');
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'marker.txt'), 'x');
  const held = fs.openSync(path.join(work, 'held-open.txt'), 'w');
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(dir)}` : path.join(work, 's');
  const server = net.createServer().listen(socket);
  await once(server, 'listening');
  const watch = stallWatch({ file: import.meta.filename, dir: out, folders: [work], quietMs: 200 });
  t.after(() => { watch.stop(); server.close(); fs.closeSync(held); });
  watch.start('the blocked case');
  blockUntil(out, 1);
  const files = dumps(out);
  assert.equal(files.length, 1);
  assert.match(files[0], new RegExp(`^stall-dump\\.test-${process.pid}-1\\.txt$`), 'named by the test file, the pid and the number');
  const text = read(out, files[0]);
  assert.match(text, /^stall dump 1 of 3$/m);
  assert.match(text, new RegExp(`^pid: ${process.pid}$`, 'm'));
  assert.match(text, /^case: the blocked case$/m);
  assert.match(text, /^limit: 200 ms/m);
  assert.match(part(text, 'files under'), /\bmarker\.txt$/m, 'the listing of the temp folder holds the marker file');
  if (!LINUX) {
    for (const title of ['open files', 'unix sockets', 'process tree']) assert.match(part(text, title), /not recorded on/);
    return;
  }
  assert.match(part(text, 'open files'), /^\d+ -> .*held-open\.txt$/m, 'an open file in the fd entries');
  assert.match(part(text, 'process tree'), new RegExp(`^\\s*${process.pid}\\s.*<- the test process$`, 'm'), 'the test pid in the process tree');
  if (HAS_SS) assert.ok(part(text, 'unix sockets').split('\n').some((l) => l.includes('LISTEN') && l.includes(socket)), 'a listening unix socket in the ss output');
});

// A generated test file per case, run together by node --test: a stall in a body, in a t.after hook of a case whose body
// ended, and after the last case while the process stays alive (an open handle), then two cases that end at once.
const HELPER = pathToFileURL(path.join(here, 'stall-dump.mjs')).href;
const generated = (base, body) => `import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { armStallDump } from ${JSON.stringify(HELPER)};
armStallDump(import.meta.url, { quietMs: 1000 });
const dir = process.env.HB_TEST_STALL_DIR;
const dumped = (name) => fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.startsWith(${JSON.stringify(base)}) && f.endsWith('.txt') && fs.readFileSync(path.join(dir, f), 'utf8').includes('case: ' + name + '\\n'));
const until = async (name) => { for (const end = Date.now() + 60000; !dumped(name);) { if (Date.now() > end) throw new Error('no dump for ' + name); await new Promise((r) => setTimeout(r, 50)); } };
${body}`;
const FILES = {
  'body.test': "test('ends at once', () => {});\ntest('stalls in its body', async () => { await until('stalls in its body'); });",
  'cleanup.test': "test('stalls in its cleanup', (t) => { t.after(() => until('stalls in its cleanup')); });",
  'tail.test': "test('the last case', () => {});\nconst timer = setInterval(() => { if (dumped('the last case')) clearInterval(timer); }, 50);\nsetTimeout(() => clearInterval(timer), 60000).unref();",
  'quick.test': "test('first', () => {});\ntest('second', () => {});",
};


// The cases that wait for a limit share nothing, so they run together: their waits are on worker timers and child processes, not on this thread.
describe('cases that wait for a stall limit', { concurrency: true }, () => {
  test('#2 a case that keeps running gets another dump after each limit, three at most, each saying which it is; a case that ends first leaves none', async (t) => {
    assert.equal(QUIET_MS, 120000);
    const dir = sandbox('three');
    const out = path.join(dir, 'dumps');
    const quickOut = path.join(dir, 'quick-dumps');
    const limit = 150;
    // No maxDumps: the default is three.
    const watch = stallWatch({ file: import.meta.filename, dir: out, folders: [dir], quietMs: limit });
    const quick = stallWatch({ file: import.meta.filename, dir: quickOut, folders: [dir], quietMs: limit });
    t.after(() => { watch.stop(); quick.stop(); });
    quick.start('a case that ends at once');
    quick.end();
    watch.start('the long case');
    await until(out, 3);
    await pause(2 * limit + 100);
    const files = dumps(out);
    assert.deepEqual(files.map((f) => f.replace(/^.*-(\d+)\.txt$/, '$1')), ['1', '2', '3'], 'three dumps, and no fourth after two more limits');
    files.forEach((f, i) => assert.match(read(out, f), new RegExp(`^stall dump ${i + 1} of 3$`, 'm')));
    assert.deepEqual(dumps(quickOut), [], 'the case that ended first left none');
    assert.deepEqual(fs.readdirSync(out).filter((f) => !f.endsWith('.txt')), [], 'no half-written file is left behind');
  });

  test('#2 two stalled cases in one watcher each leave their own dumps: a later case never replaces an earlier one', async (t) => {
    const dir = sandbox('twocases');
    const out = path.join(dir, 'dumps');
    const watch = stallWatch({ file: import.meta.filename, dir: out, folders: [dir], quietMs: 100, maxDumps: 2 });
    t.after(() => watch.stop());
    watch.start('case A');
    await until(out, 2);
    watch.start('case B');
    // Waits for the text, not a count: a helper that replaces files never reaches four, and this should fail at once, not at the deadline.
    for (const end = performance.now() + DEADLINE_MS; !dumps(out).some((f) => /^case: case B$/m.test(read(out, f)) && /^stall dump 2 of 2$/m.test(read(out, f)));) {
      if (performance.now() > end) throw new Error(lacking(out, 4));
      await pause(20);
    }
    const files = dumps(out);
    assert.equal(files.length, 4, `four dumps, none replaced: ${files.join(', ')}`);
    // The files are numbered through the process, and each says which of its own case's dumps it is.
    assert.deepEqual(files.map((f) => f.replace(/^.*-(\d+)\.txt$/, '$1')), ['1', '2', '3', '4']);
    const says = files.map((f) => `${read(out, f).match(/^stall dump \d+ of \d+$/m)[0]} | ${read(out, f).match(/^case: .*$/m)[0]}`);
    assert.deepEqual(says, [
      'stall dump 1 of 2 | case: case A', 'stall dump 2 of 2 | case: case A',
      'stall dump 1 of 2 | case: case B', 'stall dump 2 of 2 | case: case B',
    ]);
  });

  test('#3 in a real node --test run, a case that outlives the limit leaves a dump naming it, in its body, its own after hook and after the last case, and a case that ends at once leaves none', async () => {
    const dir = sandbox('real');
    const out = path.join(dir, 'dumps');
    const names = Object.keys(FILES).map((base) => path.join(dir, `${base}.mjs`));
    Object.entries(FILES).forEach(([base, body], i) => fs.writeFileSync(names[i], generated(base, body)));
    const r = await exec(['--test', ...names], { cwd: dir, timeout: 120000, env: cleanEnv({ HB_TEST_STALL_DIR: out }) });
    assert.equal(r.status, 0, r.out);
    const files = dumps(out);
    const of = (base) => files.filter((f) => f.startsWith(`${base}-`)).map((f) => read(out, f));
    assert.match(of('body.test').join('\n'), /^case: stalls in its body$/m);
    assert.match(of('cleanup.test').join('\n'), /^case: stalls in its cleanup$/m);
    assert.match(of('tail.test').join('\n'), /^case: the last case$/m);
    assert.doesNotMatch(of('body.test').join('\n'), /^case: ends at once$/m, 'the case that ended at once left no dump');
    assert.deepEqual(of('quick.test'), [], 'a file whose cases end at once leaves no dump');
  });

  test('#4 a wrapper run with HB_TEST_RESULTS gives its test processes the stall-dumps folder beside it', async () => {
    const dir = sandbox('wrapper');
    fs.mkdirSync(path.join(dir, 'test'));
    fs.writeFileSync(path.join(dir, 'test/seen.test.mjs'), "import test from 'node:test';\nimport fs from 'node:fs';\ntest('records', () => fs.writeFileSync('seen.txt', String(process.env.HB_TEST_STALL_DIR)));\n");
    const r = await exec([path.join(here, 'run-suite.mjs')], { cwd: dir, env: cleanEnv({ HB_TEST_TMP: path.join(dir, 'root'), HB_TEST_RESULTS: path.join(dir, 'results.json') }) });
    assert.equal(r.status, 0, r.out);
    assert.equal(fs.readFileSync(path.join(dir, 'seen.txt'), 'utf8'), path.join(dir, 'stall-dumps'));
  });
});

test('the dump folder: HB_TEST_STALL_DIR, else stall-dumps under the test root', () => {
  assert.equal(stallFolder({ HB_TEST_STALL_DIR: 'dumps', HB_TEST_TMP: '/t' }, '/h'), path.resolve('dumps'));
  assert.equal(stallFolder({ HB_TEST_TMP: path.resolve('/t') }, '/h'), path.join(path.resolve('/t'), 'stall-dumps'));
  // A machine with no RAM-backed temporary folder (DH-1726), so this keeps checking the disk root.
  assert.equal(stallFolder({ HB_TEST_STALL_DIR: '' }, '/h', { platform: 'darwin' }), path.join('/h', '.dev-harness', 'test-tmp', 'stall-dumps'));
});

test('#4 stallDumpDir answers HB_TEST_STALL_DIR, else stall-dumps beside HB_TEST_RESULTS, else nothing', () => {
  assert.equal(stallDumpDir({ HB_TEST_STALL_DIR: path.resolve('/x/dumps'), HB_TEST_RESULTS: '/y/results.json' }), path.resolve('/x/dumps'));
  assert.equal(stallDumpDir({ HB_TEST_RESULTS: path.resolve('/y/results.json') }), path.join(path.resolve('/y'), 'stall-dumps'));
  assert.equal(stallDumpDir({}), undefined);
  assert.equal(stallDumpDir({ HB_TEST_STALL_DIR: '' }), undefined);
});

test('the listing holds size, time and path, nothing below .git, and stops at its limit', () => {
  const dir = sandbox('listing');
  fs.mkdirSync(path.join(dir, '.git/objects'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git/objects/deep'), '');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub/a.txt'), '12345');
  const lines = listFolder(dir);
  assert.ok(lines.some((l) => /^5 \d{4}-\d\d-\d\dT\S+Z .*sub[\\/]a\.txt$/.test(l)));
  assert.ok(lines.some((l) => l.endsWith('.git/') || l.endsWith('.git\\')), 'the .git folder itself is listed');
  assert.ok(!lines.some((l) => l.includes('deep')), 'nothing below it');
  assert.equal(MAX_ENTRIES, 2000);
  const cut = listFolder(dir, 2);
  assert.equal(cut.length, 3);
  assert.match(cut[2], /more entries not listed: the listing stops at 2/);
  assert.match(listFolder(path.join(dir, 'missing'))[0], /not listed: ENOENT/);
});

test('the process tree keeps the command line of the test process, its descendants and processes naming the folder, and only the command name of the others', () => {
  const ps = [
    '    1     0     1 Ss    9000 -                        /sbin/init',
    '  100     1   100 Ss    8000 do_wait                  /usr/bin/node /srv/runner.mjs --message SECRET-MESSAGE',
    '  200   100   100 Sl    7000 futex_do_wait            node /home/x/test/run-detach.test.mjs',
    '  300   200   100 S     6000 do_epoll_wait            /bin/sh -c child-of-the-test',
    '  400     1   400 Sl    5000 do_epoll_wait            node /tmp/work/supervisor.mjs --token SECRET-TOKEN',
    '  500     1   500 Ss    4000 -                        curl https://user:SECRET-PASSWORD@example.test/',
    '  600     1   600 Z        0 -                        [sh] <defunct>',
  ].join('\n');
  const tree = processForest(ps, 200, ['/tmp/work']);
  assert.match(tree, /node \/home\/x\/test\/run-detach\.test\.mjs {3}<- the test process/);
  assert.match(tree, /\/bin\/sh -c child-of-the-test/, 'a descendant of the test');
  assert.match(tree, /node \/tmp\/work\/supervisor\.mjs --token SECRET-TOKEN/, 'a process that names the folder, although it lost its parent');
  assert.match(tree, /^ +100 +1 +100 Ss +8000 do_wait +node$/m, 'another process: the command name only');
  assert.match(tree, /^ +500 +1 +500 Ss +4000 - +curl$/m);
  assert.match(tree, /^ +600 .* \[sh\]$/m);
  assert.doesNotMatch(tree, /SECRET-MESSAGE|SECRET-PASSWORD/);
  const lines = tree.split('\n');
  assert.ok(lines.findIndex((l) => l.includes('<- the test process')) > lines.findIndex((l) => /^ +100 /.test(l)), 'a child is listed below its parent');
});

test('#5 the three supervisor test files arm the watcher', () => {
  for (const file of ['run-detach', 'run-message', 'run-cancel']) {
    const text = fs.readFileSync(path.join(here, `${file}.test.mjs`), 'utf8');
    assert.match(text, /^import \{ armStallDump \} from '\.\/stall-dump\.mjs';$/m, file);
    assert.match(text, /^armStallDump\(import\.meta\.url, \{[^}]*folders: \[TEST_TMP\][^}]*\}\);$/m, file);
  }
});
