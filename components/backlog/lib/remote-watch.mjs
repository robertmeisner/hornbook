// node remote-watch.mjs <seconds> <git arguments>: runs git with this process's own input and output and ends it when its
// HTTP connection gets no answer for that long before the first request is sent (DH-2982, silent-remote.mjs). git tells
// how far it is only in its curl trace, so that goes, without contents and secrets, to a private file removed at the end.
// From the first request on, git's own low-speed limit counts and nothing is watched here.
// shortcut: a second connection, as after a redirect to another host, is not watched; watch each when one shows up silent.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { endTree } from './process-tree.mjs';

const [seconds, ...args] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-remote-watch-'));
const trace = path.join(dir, 'curl');
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows: git still holds it */ } });
const child = spawn('git', args, {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, GIT_TRACE_CURL: trace, GIT_TRACE_CURL_NO_DATA: '1', GIT_TRACE_REDACT: '1' },
});
let size = 0, heard = performance.now(), silent = false;
const timer = setInterval(() => {
  let text = '';
  try { text = fs.readFileSync(trace, 'latin1'); } catch { /* git has not started its connection */ }
  if (/=> Send header: (?!CONNECT )/.test(text)) return clearInterval(timer);
  // Before the connection git may be waiting for the person, who is asked for a password.
  if (!text || text.length !== size) { size = text.length; heard = performance.now(); return undefined; }
  if (performance.now() - heard < seconds * 1000) return undefined;
  clearInterval(timer);
  silent = true;
  return endTree(child, { graceMs: 0 });
}, 200);
// Ctrl-C reaches git too; this process waits for its end and gives its answer.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { child.kill(signal); });
child.on('error', (e) => { console.error(`git: ${e.message}`); process.exit(127); });
child.on('exit', (status) => {
  if (silent) console.error(`fatal: unable to access the remote: Connection timed out, no answer for ${seconds} seconds`);
  process.exit(silent ? 128 : status ?? 1);
});
