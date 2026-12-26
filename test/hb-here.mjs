// hb in the test process: the command code of bin/hb-main.mjs without the start of a program.
//
// A real start still shows what this skips: how bin/hb.mjs reads the options, its guards before a command, and the
// hand-off to the hb version a release retains. Keep one real start per form of a command and per option.
//
// The folder of the hb to load matters. hb run --check, --wait and a launch belong to the host their release is bound
// to: load that copy (hostPath of the release's builder). Any other copy hands the work to a child program, whose output
// goes past this helper. hb run --preflight and hb clean load the checkout under test.
//
// What the loaded modules keep in memory stays between the calls of one test file, unlike between two starts.
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const inCall = new AsyncLocalStorage();
let running = false;

// cmd, args and opts are what bin/hb.mjs would read from the command line. An env name given as undefined is removed.
// stdout and stderr are text, or the exact bytes with encoding 'buffer'.
export async function hbHere(host, { cmd = 'run', args = [], opts = {}, project, cwd = project, env = {}, encoding = 'utf8' }) {
  if (running) throw new Error('hbHere: a call is still running; await it first');
  running = true;
  const before = { env: { ...process.env }, cwd: process.cwd(), exitCode: process.exitCode };
  const streams = ['stdout', 'stderr'].map((name) => ({ name, write: process[name].write, chunks: [] }));
  try {
    for (const { name, write, chunks } of streams) {
      // The test runner reports through the same streams: only a write that comes from the call itself is captured.
      process[name].write = function (chunk, ...rest) {
        if (!inCall.getStore()) return write.call(this, chunk, ...rest);
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, typeof rest[0] === 'string' ? rest[0] : 'utf8') : Buffer.from(chunk));
        const done = rest.find((r) => typeof r === 'function');
        if (done) process.nextTick(done);
        return true;
      };
    }
    for (const [name, value] of Object.entries(env)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    process.chdir(cwd);
    process.exitCode = undefined;
    const main = await import(pathToFileURL(path.join(host, 'bin/hb-main.mjs')).href);
    const given = { project, ...opts };
    await inCall.run(true, async () => {
      try {
        await main.beforeProject(cmd, args, given);
        await main.dispatch({ cmd, args, opts: given, project, namedProjects: [project], validateOptions() {} });
      } catch (err) {
        console.error(`hb: ${err.message}`);
        process.exitCode = err.exitCode ?? 1;
      }
    });
    const [stdout, stderr] = streams.map(({ chunks }) => Buffer.concat(chunks)).map((b) => (encoding === 'buffer' ? b : b.toString(encoding)));
    return { status: process.exitCode ?? 0, stdout, stderr };
  } finally {
    for (const { name, write } of streams) process[name].write = write;
    for (const name of Object.keys(process.env)) if (!(name in before.env)) delete process.env[name];
    Object.assign(process.env, before.env);
    process.chdir(before.cwd);
    process.exitCode = before.exitCode;
    running = false;
  }
}
