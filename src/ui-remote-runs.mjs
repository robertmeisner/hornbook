// The runs a backlog recorded (DH-3071), written as the run journal of a project opened by its address, so every page
// that reads a run journal shows them. A record that holds no start stays without one: no page then counts or times it.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';
import { replaceFile, writeFile, writeJson } from './util.mjs';

const RECORD = /^100644 blob (\S+)\treceipts\/([^/]+)\/(\d{8}T\d{9}Z-run-[\w-]+)\.json$/;

// The texts of the blobs `ids`, read by one git process.
async function texts(ask, ids) {
  const out = ids.length ? await ask(['cat-file', '--batch'], `${ids.join('\n')}\n`) : null;
  let at = 0;
  return ids.map(() => {
    const end = out.indexOf(10, at), size = Number(out.toString('utf8', at, end).split(' ')[2]);
    at = end + 1 + size + 1;
    return out.toString('utf8', end + 1, end + 1 + size);
  });
}

// What a page needs of one run receipt: the lines of the journal and the run record. The steps that used no model hold nothing.
function told(receipt, task, folder) {
  const { run, at, startedAt, verdict, tokens, spend } = receipt, workflow = 'hornbook-task', usd = spend?.usd ?? tokens?.run?.costUsd;
  if (typeof run !== 'string' || !verdict || !Number.isFinite(Date.parse(at))) return null;
  const nodes = Array.isArray(tokens?.nodes) ? { nodes: tokens.nodes.filter((n) => n?.use !== 'none') } : {};
  return {
    lines: [...(startedAt ? [{ run, at: startedAt, launch: true, workflow, task }] : []), { run, at, verdict, workflow, mergeTask: task, artifacts: folder, ...(usd > 0 && { usd }) }],
    record: { run, workflow, verdict, ...(startedAt && { startedAt }), completedAt: at, ...(tokens && { tokens: { ...tokens, ...nodes } }), ...(usd > 0 && { costUsd: usd }) },
  };
}

// `ask(args, input)` answers the bytes Git prints in the store `dir`; `ledger` names the backlog revision there.
export async function writeRecordedRuns(dir, ask, ledger) {
  const file = statePath(dir, 'runs.jsonl'), mark = statePath(dir, 'recorded/ledger'), at = String(await ask(['rev-parse', ledger])).trim();
  const read = (name) => { try { return fs.readFileSync(name, 'utf8'); } catch { return null; } };
  if (read(mark) === at && read(file) !== null) return;
  const found = String(await ask(['ls-tree', '-r', ledger, 'receipts/'])).split('\n').map((l) => RECORD.exec(l)).filter(Boolean).sort((a, b) => (a[3] < b[3] ? -1 : 1));
  const all = await texts(ask, found.map((m) => m[1]));
  const lines = [];
  for (const [i, [, , task, name]] of found.entries()) {
    let run = null;
    try { run = told(JSON.parse(all[i]), task, path.relative(dir, statePath(dir, `recorded/${name}`))); } catch { /* a damaged record tells nothing */ }
    if (!run) continue;
    const record = statePath(dir, `recorded/${name}/run-record.json`);
    if (!fs.existsSync(record)) writeJson(record, run.record);
    lines.push(...run.lines.map((l) => `${JSON.stringify(l)}\n`));
  }
  const fresh = `${file}.${process.pid}.tmp`;
  writeFile(fresh, lines.join(''));
  replaceFile(fresh, file);
  writeFile(mark, at);
}
