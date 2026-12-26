// test/hb-here.mjs against a small stand-in host: no program starts here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mock, test } from 'node:test';
import { hbHere } from './hb-here.mjs';
import { TEST_TMP } from './temp-root.mjs';

const host = path.join(TEST_TMP, 'host');
const project = path.join(TEST_TMP, 'project');
fs.mkdirSync(path.join(host, 'bin'), { recursive: true });
fs.mkdirSync(project);
fs.writeFileSync(path.join(host, 'package.json'), '{"type":"module"}');
// Each word is one thing a command can do to the process that runs it.
fs.writeFileSync(path.join(host, 'bin/hb-main.mjs'), `
let prepared;
export async function beforeProject(cmd, args, opts) { prepared = [cmd, args, opts]; }
export async function dispatch({ cmd, args, opts, project }) {
  if (args[0] === 'state') {
    console.log(JSON.stringify({ cmd, opts, project, prepared: prepared[0] === cmd && prepared[1] === args && prepared[2] === opts, cwd: process.cwd(), set: process.env.HB_HERE_SET, gone: 'HB_HERE_GONE' in process.env, exitCode: process.exitCode ?? null }));
    console.error('a note');
    process.env.HB_HERE_NEW = 'left behind';
    process.env.HB_HERE_KEPT = 'changed';
    process.chdir(${JSON.stringify(host)});
    process.exitCode = 3;
  }
  if (args[0] === 'throw') { process.env.HB_HERE_NEW = 'left behind'; process.chdir(${JSON.stringify(host)}); console.log('begun'); throw Object.assign(new Error('refused'), opts.code && { exitCode: opts.code }); }
  if (args[0] === 'bytes') {
    process.stdout.write(Buffer.from([0xff, 0x00, 0x0d, 0x0a]));
    process.stdout.write('c3a9', 'hex');
    await new Promise((resolve) => process.stdout.write('end', resolve));
  }
  if (args[0] === 'pause') { console.log('own line 1'); opts.paused(); await opts.resume; console.log('own line 2'); }
}
`);

const call = (word, more = {}) => hbHere(host, { cmd: 'demo', args: [word], project, ...more });
const processState = () => ({ env: { ...process.env }, cwd: process.cwd(), exitCode: process.exitCode, out: process.stdout.write, err: process.stderr.write });
process.env.HB_HERE_KEPT = 'kept';
process.env.HB_HERE_GONE = 'present';

test('a call gets its command, folder and environment, and leaves the process as it was', async () => {
  const before = processState();
  const r = await call('state', { opts: { json: true }, cwd: path.dirname(project), env: { HB_HERE_SET: 'x', HB_HERE_GONE: undefined } });
  assert.deepEqual(JSON.parse(r.stdout), { cmd: 'demo', opts: { project, json: true }, project, prepared: true, cwd: path.dirname(project), set: 'x', gone: false, exitCode: null });
  assert.equal(r.stderr, 'a note\n');
  assert.equal(r.status, 3);
  assert.deepEqual(processState(), before);
  assert.equal(process.env.HB_HERE_GONE, 'present', 'a removed name comes back');
});

test('an error that escapes the command becomes one line and an exit code, and the process is as before', async () => {
  const before = processState();
  assert.deepEqual(await call('throw'), { status: 1, stdout: 'begun\n', stderr: 'hb: refused\n' });
  assert.equal((await call('throw', { opts: { code: 2 } })).status, 2);
  await assert.rejects(call('state', { cwd: path.join(project, 'missing') }), /ENOENT/);
  assert.deepEqual(processState(), before);
});

test('encoding buffer returns the exact bytes', async () => {
  const r = await call('bytes', { encoding: 'buffer' });
  assert.deepEqual(r.stdout, Buffer.from([0xff, 0x00, 0x0d, 0x0a, 0xc3, 0xa9, ...Buffer.from('end')]));
  assert.equal(r.stderr.length, 0);
});

test('a write from outside a running call reaches its own destination, and a second call is refused', async () => {
  const seen = [];
  const stream = mock.method(process.stdout, 'write', (chunk) => { seen.push(String(chunk)); return true; });
  let first, release;
  try {
    await new Promise((paused) => { first = call('pause', { opts: { paused, resume: new Promise((resolve) => { release = resolve; }) } }); });
    process.stdout.write('foreign\n');
    await assert.rejects(call('state'), /a call is still running/);
  } finally {
    release();
    await first;
    stream.mock.restore();
  }
  assert.equal((await first).stdout, 'own line 1\nown line 2\n');
  assert.ok(seen.includes('foreign\n'), JSON.stringify(seen));
  assert.ok(!seen.join('').includes('own line'), JSON.stringify(seen));
  assert.equal((await call('state')).status, 3, 'the next call runs');
});
