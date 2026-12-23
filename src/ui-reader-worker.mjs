// DH-1324: the hb ui page's task-script reader, one long-lived process per project (src/ui-reads.mjs forks it). It
// imports the project's verified task script once (argv[2]) and answers each `{ id, args }` message, one after another,
// through the script's `run` with `keepModel`, so the reads of one ledger commit build its model once. It replies
// `{ id, stdout }` or `{ id, error }`, and runs only the page's reads, the report of a newer ledger revision included (DH-1399).
// DH-2799: `report` and `list` pass 'reads': they also share the worked-out tasks and the branches those were worked out
// from until the worker keeps another commit or ends, and the report stores its answers from git as the lists do. The
// other reads pass true and work a task out when it is asked for.
import { pathToFileURL } from 'node:url';

const READS = new Set(['list', 'report', 'show', 'status', 'findings', 'history', 'optimise list', 'decision list', 'decision show']);
const SHARING = new Set(['list', 'report']);
const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';
const script = import(pathToFileURL(process.argv[2]).href);
let queue = Promise.resolve();

async function answer({ id, args }) {
  try {
    if (!READS.has(args[0]) && !READS.has(`${args[0]} ${args[1]}`)) throw new Error(`hb ui reads only; ${args[0]} is not one`);
    const { run } = await script;
    const res = await run([...args, '--json'], { project: process.env.HB_PROJECT, env: process.env, cwd: process.cwd(), keepModel: SHARING.has(args[0]) ? 'reads' : true });
    if (res.status !== 0) throw new Error(lastLine(res.stderr || res.stdout) || `${args[0]} exited ${res.status}`);
    process.send({ id, stdout: res.stdout });
  } catch (e) {
    process.send({ id, error: e.message });
  }
}

process.on('message', (message) => { queue = queue.then(() => answer(message)); });
// The page ending its side of the channel ends the worker.
process.on('disconnect', () => process.exit(0));
