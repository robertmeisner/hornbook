// DH-1386: one Archon home's run list, read in a child of hb so the read goes on while hb is blocked in a synchronous
// call (startRunsListing in src/run-listings.mjs). It runs the list as archonTry does, killed with its process tree at the
// timeout, and writes { ok, stdout } to the named file by rename, so a reader never sees half an answer and no pipe
// to hb can fill up and stall it. The working folder and environment are the caller's.
import fs from 'node:fs';
import { run } from './util.mjs';

const [bin, args, timeout, out] = JSON.parse(process.argv[2]);
const r = run(bin, args, { allowFail: true, timeout, killSignal: 'SIGKILL' });
fs.writeFileSync(`${out}.part`, JSON.stringify({ ok: r.ok, stdout: r.stdout }));
fs.renameSync(`${out}.part`, out);
