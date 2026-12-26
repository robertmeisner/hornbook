// DH-2982: one project's ledger fetch for hb ui, in a child of the page server (answerInChild in src/ui-own-runs.mjs), so
// a remote that does not answer never holds the server's thread. It writes { fetched } or { error } by rename.
// It has no terminal, so git and ssh ask nothing here; `fetched: { signIn: true }` says that the remote wants a sign-in.
import fs from 'node:fs';
import { commonDir, forgetFetch } from '../components/backlog/lib/cache.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { runRoute } from './archon.mjs';

const { dir, out } = JSON.parse(process.argv[2]);
Object.assign(process.env, { GIT_TERMINAL_PROMPT: '0', HB_NO_QUESTIONS: '1' });
let answer;
try { answer = { fetched: fetchLedger(dir, runRoute(dir)) }; } catch (e) {
  answer = e?.signIn ? { fetched: { signIn: true } } : { error: String(e?.message ?? e) };
  // The person's next read then asks the remote, and them, instead of taking a fetch made just before.
  if (e?.signIn) forgetFetch(commonDir(dir), runRoute(dir).key);
}
fs.writeFileSync(`${out}.part`, JSON.stringify(answer));
fs.renameSync(`${out}.part`, out);
