// Stand-ins for the two AI programs hb asks whether they are signed in: `claude auth status` and `codex login status`.
// Each is this Node executable under the program's name, first on PATH, and answers what HB_TEST_LOGIN names for it, so
// a test of the sign-in stop never asks the machine's real programs and runs the same where they are absent. After
// `claude auth login` or `codex login` the stand-in says signed in, whatever HB_TEST_LOGIN names,
// and so does claude when it is given CLAUDE_CODE_USE_FOUNDRY, as the real one does.
import fs from 'node:fs';
import path from 'node:path';
import { writeFile } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXT = process.platform === 'win32' ? '.exe' : '';
const SHIM = `
const name = require('node:path').basename(process.execPath, ${JSON.stringify(EXT)});
if (name === 'claude' || name === 'codex') {
  const fs = require('node:fs');
  const asked = [name, ...process.argv.slice(1).map((a, i) => i ? a : require('node:path').basename(a))].join(' ');
  if (process.env.HB_TEST_ASKED) fs.appendFileSync(process.env.HB_TEST_ASKED, asked + '\\n');
  // A launch asks its version first; any one hb accepts will do.
  if (asked.endsWith(' --version')) { fs.writeSync(1, '9.9.9\\n'); process.exit(0); }
  const signedIn = process.execPath + '.signed-in';
  if (asked.endsWith(' login')) { fs.writeFileSync(signedIn, ''); process.exit(0); }
  const answer = fs.existsSync(signedIn) || (name === 'claude' && process.env.CLAUDE_CODE_USE_FOUNDRY) ? 'in' : Object.fromEntries((process.env.HB_TEST_LOGIN || '').split(',').map((a) => a.split('=')))[name];
  const say = { claude: { in: '{"loggedIn":true}', out: '{"loggedIn":false}' }, codex: { in: 'Logged in using ChatGPT', out: 'Not logged in' } }[name];
  fs.writeSync(1, (say[answer] ?? 'an answer nobody can read') + '\\n');
  process.exit(answer === 'in' ? 0 : 1);
}
`;

// Puts both stand-ins into `dir` and returns the environment that finds them; `login` is such as 'claude=out,codex=in'.
export function aiPrograms(dir, { login = '', nodeOptions = '' } = {}) {
  const bin = path.join(dir, 'ai-bin');
  const shim = path.join(dir, 'ai-programs.cjs');
  writeFile(shim, SHIM);
  // One that is there stays: on Windows the system can still hold a program that just ended, and it cannot be replaced then (DH-3183).
  for (const file of ['claude', 'codex'].map((name) => path.join(bin, name + EXT))) if (!fs.existsSync(file)) placeStandIn(file);
  return {
    // The other tests switch the check off and name Node as the Claude program (test/run-suite.mjs); here the stand-ins are asked.
    HB_SIGN_IN_CHECK: '', CLAUDE_BIN_PATH: path.join(bin, 'claude' + EXT), HB_TEST_LOGIN: login, HB_TEST_ASKED: path.join(dir, 'ai-asked'),
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    NODE_OPTIONS: [nodeOptions, `--require="${shim.replaceAll('\\', '/')}"`].filter(Boolean).join(' '),
  };
}
