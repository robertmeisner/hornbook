#!/usr/bin/env node
// Stands in for hb in test/retro-evidence.test.mjs (not a test file; npm test runs only *.test.mjs). It logs every
// argument list to RETRO_STUB_LOG, passes `runs report` to the real hb so the fixture journal is read as hb reads it,
// and serves `metrics`, `task list` and `task history` from the RETRO_STUB_FIXTURE file, which holds the ledger's side of the evidence.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
fs.appendFileSync(process.env.RETRO_STUB_LOG, `${JSON.stringify(args)}\n`);
const fixture = JSON.parse(fs.readFileSync(process.env.RETRO_STUB_FIXTURE, 'utf8'));
const serve = (out) => {
  if (out === null || out === undefined) { console.error('hb: fixture has no answer'); process.exit(1); }
  process.stdout.write(JSON.stringify(out));
};
if (args[0] === 'runs' && args[1] === 'report') {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'hb.mjs'), ...args], { encoding: 'utf8', windowsHide: true });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr);
  process.exit(r.status ?? 1);
} else if (args[0] === 'metrics') serve(fixture.metrics);
else if (args[0] === 'task' && args[1] === 'list') serve(fixture.tasks);
else if (args[0] === 'task' && args[1] === 'history') serve(fixture.history);
else { console.error(`hb stub: ${args.join(' ')} is not a read command this stub serves`); process.exit(2); }
