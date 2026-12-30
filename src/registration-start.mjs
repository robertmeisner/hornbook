// Starts Archon for a registration of providers and puts its process on record (src/registration-record.mjs):
// node registration-start.mjs <record> <archon> <args>. Its output and its end are passed on as they are.
import { spawn } from 'node:child_process';
import { recordEngine } from './registration-record.mjs';

// Bun's switch was for this script only: Archon is built with Bun and would start as the Bun command line.
delete process.env.BUN_BE_BUN;
const [record, command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit', windowsHide: true });
child.on('error', (e) => { console.error(e.message); process.exit(127); });
child.on('exit', (code, signal) => (signal ? process.kill(process.pid, signal) : process.exit(code)));
// Without a record the next registration waits as it did before there were any, so a failure to write one stops nothing.
if (child.pid) { try { recordEngine(record, child.pid); } catch { /* see above */ } }
