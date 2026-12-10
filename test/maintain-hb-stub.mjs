#!/usr/bin/env node
// Stands in for hb in test/maintain-upkeep.test.mjs (not a test file; npm test runs only *.test.mjs). It logs every
// argument list to MAINTAIN_STUB_LOG, and each read of a `task reads` batch as its own `task ...` line, and serves
// `task list`, `task who`, `task optimise list` and `task show <id>` from the MAINTAIN_STUB_FIXTURE file:
// { tasks: [list rows], claims: [who claims], entries: [optimisation entries], show: { <id>: <show answer> } }.
import fs from 'node:fs';

const args = process.argv.slice(2);
const log = (a) => fs.appendFileSync(process.env.MAINTAIN_STUB_LOG, `${JSON.stringify(a)}\n`);
const fixture = JSON.parse(fs.readFileSync(process.env.MAINTAIN_STUB_FIXTURE, 'utf8'));
log(args);

function answer(read) {
  const [cmd, sub] = read.filter((a) => !a.startsWith('--'));
  if (cmd === 'list') return { tasks: fixture.tasks ?? [] };
  if (cmd === 'who') return { claims: fixture.claims ?? [] };
  if (cmd === 'optimise' && sub === 'list') return { entries: fixture.entries ?? [] };
  if (cmd === 'show' && fixture.show?.[sub]) return fixture.show[sub];
  return null;
}
const result = (read) => {
  const out = answer(read);
  return out ? { stdout: JSON.stringify(out), stderr: '', status: 0 } : { stdout: '', stderr: `task: no answer for ${read.join(' ')}\n`, status: 1 };
};

if (args[0] !== 'task') { console.error(`hb stub: ${args.join(' ')} is not a read this stub serves`); process.exit(2); }
if (args[1] === 'reads') {
  const groups = [[]];
  for (const a of args.slice(2)) if (a === '--') groups.push([]); else groups.at(-1).push(a);
  const results = groups.slice(1).map((r) => { log(['task', ...r]); return { args: r, ...result(r) }; });
  process.stdout.write(JSON.stringify({ results }));
} else {
  const r = result(args.slice(1));
  process.stdout.write(r.stdout); process.stderr.write(r.stderr);
  process.exit(r.status);
}
