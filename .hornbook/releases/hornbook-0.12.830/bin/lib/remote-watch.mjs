// node remote-watch.mjs <connect> <answer> <git arguments>: runs git with this process's own input and output and ends it
// when nothing new is heard of its HTTP connection for <connect> seconds while that is made, or nothing at all comes for
// <answer> seconds after a request (0: no limit). A sign of life from a server that prepares its answer counts (DH-2982,
// silent-remote.mjs). git tells how far it is only in its curl trace. That comes over git's error output, is taken out of
// it here and is written nowhere, because it can hold secrets.
// shortcut: the trace holds the received data too, which bounds a fetch to about 20 MB/s; read less when that is felt.
import { spawn } from 'node:child_process';
import { endTree, outsideGroup } from './process-tree.mjs';

const [connect, answer, ...args] = process.argv.slice(2);
const TRACE = /\d\d:\d\d:\d\d\.\d+ \S+:\d+ +(?=== Info:|=> Send|<= Recv)/;
// Unset, so that the trace has its time stamps and its data; the Bun switch is for this script alone.
const { GIT_TRACE_BARE, GIT_TRACE_CURL_NO_DATA, BUN_BE_BUN, ...env } = process.env;
const child = spawn('git', args, { stdio: ['inherit', 'inherit', 'pipe'], windowsHide: true, env: { ...env, GIT_TRACE_CURL: '2' } });

// Seconds the current wait may last. 0 before the first sign of a connection and between requests, when git may be
// waiting for the person, who is asked for a password.
let limit = 0, heard = 0, unanswered = 0, silent = 0;
let began = false;
// The helper that makes git's connections, noted at each new one, because it cannot be found once git has ended.
// shortcut: not on Windows, nor when git ends within the milliseconds before that look; the helper then stays until its
// connection closes.
const helpers = outsideGroup(child.pid, { running: () => child.exitCode === null && child.signalCode === null });
const seen = new Set();
const wait = (seconds) => { limit = Number(seconds); heard = performance.now(); };
function hear(line) {
  // The request to a proxy to connect is part of making the connection.
  if (/^=> Send header: (?!CONNECT )[A-Z]+ \S+ HTTP\//.test(line)) { began = true; unanswered += 1; wait(answer); return; }
  if (/^== Info: .*(?:left intact|clos(?:e|ing) connection|shutting down connection)/i.test(line)) {
    unanswered = Math.max(0, unanswered - 1);
    if (!unanswered) limit = 0;
    return;
  }
  if (unanswered) { if (!line.startsWith('==')) heard = performance.now(); return; }
  if (!began || /^== Info: +Trying /.test(line)) { began = true; seen.clear(); helpers.left(); wait(connect); }
  // Some curl builds repeat the same lines while they wait for the server, so only a new line is a sign of life.
  if (limit && !seen.has(line)) { seen.add(line); heard = performance.now(); }
}
let rest = '';
child.stderr.setEncoding('latin1').on('data', (text) => {
  const lines = (rest + text).split('\n');
  rest = lines.pop();
  let other = '';
  for (const line of lines) {
    const found = TRACE.exec(line);
    if (found) hear(line.slice(found.index + found[0].length));
    const own = found ? line.slice(0, found.index) : `${line}\n`;
    if (own) other += own;
  }
  // What git says of a process ended here is not the reason.
  if (other && !silent) process.stderr.write(other, 'latin1');
});
// After the output that is already there, so a busy computer is not taken for a silent server.
const timer = setInterval(() => setImmediate(() => {
  if (silent || !limit || performance.now() - heard < limit * 1000) return;
  silent = limit;
  endTree(child, { graceMs: 0 });
}), 200);
// Ctrl-C reaches git too; this process waits for its end and gives its answer.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { child.kill(signal); });
child.on('error', (e) => { console.error(`git: ${e.message}`); process.exit(127); });
// A helper that still waits for the server holds git's error output open after git has failed.
child.on('exit', () => {
  clearInterval(timer);
  setTimeout(() => { helpers.send('SIGKILL'); child.stderr.destroy(); }, 2000).unref();
});
child.on('close', (status) => {
  if (rest && !silent && !TRACE.test(rest)) process.stderr.write(rest, 'latin1');
  if (silent) console.error(`fatal: the remote does not answer: nothing came for ${silent} seconds`);
  process.exitCode = silent ? 128 : status ?? 1;
});
