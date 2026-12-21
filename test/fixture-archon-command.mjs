import fs from 'node:fs';
import path from 'node:path';
import { placeStandIn } from './stand-in-binary.mjs';

// A missing detail requests the progress probe. A null detail simulates a failed read.
export function archonCommand(root, detail, run = 'run1') {
  const dir = fs.mkdtempSync(path.join(root, 'archon command '));
  const binary = placeStandIn(path.join(dir, process.platform === 'win32' ? 'archon.exe' : 'archon'));
  const preload = path.join(dir, 'command.cjs');
  const args = detail === undefined ? ['status'] : ['get', run, '--verbose', '--json'];
  const output = JSON.stringify(detail) ?? '';
  // The gate also inherits NODE_OPTIONS. Only the placed runtime may answer.
  fs.writeFileSync(preload, `
const path = require('node:path');
if (path.relative(process.execPath, ${JSON.stringify(binary)}) === '') {
  const expected = ${JSON.stringify(args)};
  const actual = process.argv.slice(2);
  if (path.basename(process.argv[1] ?? '') !== 'workflow' || actual.length !== expected.length ||
      actual.some((arg, i) => arg !== expected[i])) process.exit(1);
  if (process.env.HB_TEST_ARCHON_CALL) require('node:fs').writeFileSync(process.env.HB_TEST_ARCHON_CALL, actual[1]);
  if (${detail === null}) process.exit(1);
  require('node:fs').writeSync(1, ${JSON.stringify(output)});
  process.exit(0);
}
`);
  return { WORKFLOW_ID: run, HB_ARCHON: binary, NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"` };
}
