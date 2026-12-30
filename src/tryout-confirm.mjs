// The coordinator's confirmation of a hornbook-tryout list (DH-3070): it keeps the tried repairs as the task's protected
// references, then records the faults on the ledger. In that order, so a confirmation that stopped halfway is finished
// by giving it again. When a fault is set aside only then, its repair, which the stopped one kept, is taken back first
// (DH-3115). The ledger command decides everything about the task; its dry run answers before a file is kept or taken back.
import fs from 'node:fs';
import path from 'node:path';
import { protectReference, takeBackReferences } from './deliverables.mjs';
import { exists, readJson, sha256 } from './util.mjs';

// Of the exact bytes: hashFile takes a CRLF for a LF, and a repair is a patch whose every byte counts.
const holds = (file, digest) => exists(file) && sha256(fs.readFileSync(file)) === digest;

// `<fault>: <reason>`, once per fault that is set aside, as a map.
function reasons(given = []) {
  const aside = new Map();
  for (const text of given) {
    const [, id, reason] = /^\s*([^\s:]+)\s*:\s*(\S.*)$/s.exec(text) ?? [];
    if (!id) throw new Error(`--set-aside "${text}" needs the fault's number and a reason, as in --set-aside "2-1: the page wants it so"; nothing recorded`);
    if (aside.has(id)) throw new Error(`--set-aside names fault ${id} twice; give each fault once, with one reason; nothing recorded`);
    aside.set(id, reason.trim());
  }
  return Object.fromEntries(aside);
}

// `id` comes from Archon's record of the run, not from a file inside it; `task` runs the task script and `reviewer` is the
// workflow node that wrote the list.
export function confirmTryout(project, record, { id, actor, digest, setAside, task, reviewer }) {
  if (!actor) throw new Error('name the coordinator with --as');
  if (record.status !== 'completed' || record.verdict !== 'passed') throw new Error(`run ${record.run} is ${record.status}, verdict ${record.verdict}${record.problems?.length ? ` (${record.problems.join('; ')})` : ''}; only a completed passing run can be confirmed; nothing recorded`);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('--digest must be the 64-character lowercase sha256 shown with the list; nothing recorded');
  const file = path.join(record.artifacts, 'proposal.json');
  if (!holds(file, digest)) throw new Error(`the list of run ${record.run} no longer has sha256 ${digest}; inspect it again; nothing recorded`);
  const aside = reasons(setAside);
  const kept = readJson(file).faults.filter((f) => !Object.hasOwn(aside, f.id));
  const args = ['confirm-tryout', id, '--run', record.run, '--proposal', file, '--digest', digest, ...(setAside?.length ? ['--set-aside', JSON.stringify(aside)] : []),
    '--as', actor, '--node-host', reviewer.host, '--node-model', reviewer.model, '--json'];
  if (!task([...args, '--dry-run']).unchanged) {
    const repairs = kept.filter((f) => f.repair.patch).map((f) => ({ source: path.join(record.artifacts, f.repair.patch), digest: f.repair.sha256 }));
    for (const { source, digest } of repairs) {
      if (!holds(source, digest)) throw new Error(`the tried repair ${source} is gone or no longer has sha256 ${digest}; set its fault aside or start a new tryout; nothing recorded`);
    }
    const show = task(['show', id, '--json']);
    for (const { source } of repairs) protectReference(project, source, { task: id, actor, show, tryout: record.run });
    takeBackReferences(project, { task: id, tryout: record.run, keep: repairs.map((r) => r.digest) });
  }
  const { receipt, setAside: left, unchanged } = task(args);
  return { task: id, receipt, setAside: left, unchanged, stage: task(['status', id, '--json']).stage };
}
