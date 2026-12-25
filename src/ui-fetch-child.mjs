// DH-2982: one project's ledger fetch for hb ui, in a child of the page server (answerInChild in src/ui-own-runs.mjs), so
// a remote that does not answer never holds the server's thread. It writes { fetched } or { error } by rename.
import fs from 'node:fs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { runRoute } from './archon.mjs';

const { dir, out } = JSON.parse(process.argv[2]);
let answer;
try { answer = { fetched: fetchLedger(dir, runRoute(dir)) }; } catch (e) { answer = { error: String(e?.message ?? e) }; }
fs.writeFileSync(`${out}.part`, JSON.stringify(answer));
fs.renameSync(`${out}.part`, out);
