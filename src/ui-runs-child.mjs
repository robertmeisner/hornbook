// DH-1579: one project's run list for hb ui's running counter, read in a child of the page server (listInChild in
// src/ui-own-runs.mjs) so its synchronous steps never block the server's thread. It writes { listed } or { error } to
// the named file by rename, so the parent never reads half an answer.
import fs from 'node:fs';
import { startRunsListing } from './run-listings.mjs';

const { dir, homes, limit, timeout, out } = JSON.parse(process.argv[2]);
let answer;
try { answer = { listed: await startRunsListing(dir, { limit, timeout, homes }).wait() }; } catch (e) { answer = { error: String(e?.message ?? e) }; }
fs.writeFileSync(`${out}.part`, JSON.stringify(answer));
fs.renameSync(`${out}.part`, out);
