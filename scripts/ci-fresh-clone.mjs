// Hosted-run reproduction: node scripts/ci-fresh-clone.mjs [--no-prepare] [test/<file>.test.mjs ...]
// Clones this repository at HEAD into a new hb-ci-fresh- folder under the system temporary folder, the way a runner's
// full-depth checkout sees it (branches only as origin's remote-tracking refs, HEAD detached), and runs there with an
// empty home: HOME, USERPROFILE and HB_TEST_REAL_HOME point at it, every HB_* variable, ARCHON_HOME and XDG_CONFIG_HOME
// are cleared, and PATH is cut to node, git and the system folders, so nothing of this machine's tools, store or
// Archon home can hide what a runner lacks. Runs scripts/ci-prepare.mjs (as ci.yml does) unless --no-prepare is given,
// then npm test with the named files or the whole suite, exits with npm test's status and removes the folder.
// A model step's markers stay, so the suite's refusal of a whole run inside a workflow step still applies.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const prepare = !args.includes('--no-prepare');
const files = args.filter((a) => a !== '--no-prepare');

const which = (cmd) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', windowsHide: true }).stdout.split(/\r?\n/)[0].trim();
const gitBin = which('git');
if (!gitBin) { console.error('ci-fresh-clone: git is not on PATH'); process.exit(1); }
const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
if (!head) { console.error(`ci-fresh-clone: cannot read HEAD of ${repo}`); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-ci-fresh-'));
const clone = path.join(tmp, 'checkout');
const home = path.join(tmp, 'home');
// shortcut: on Windows PATH is kept whole, since its system folders vary; cut it there too if the reproduction is used on Windows.
// /usr/local is left out: this machine keeps rtk there, which a runner lacks.
const system = ['/usr/sbin', '/usr/bin', '/sbin', '/bin'];
const PATH = process.platform === 'win32' ? process.env.PATH : [...new Set([path.dirname(process.execPath), path.dirname(gitBin), ...system])].join(path.delimiter);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('HB_') && !['ARCHON_HOME', 'XDG_CONFIG_HOME', 'PATH', 'Path'].includes(k)));
Object.assign(env, { HOME: home, USERPROFILE: home, HB_TEST_REAL_HOME: home, PATH });

const exec = (cwd, cmd, cmdArgs) => spawnSync(cmd, cmdArgs, { cwd, env, stdio: 'inherit', windowsHide: true, shell: process.platform === 'win32' && cmd === 'npm' });
let status = 1;
try {
  fs.mkdirSync(home);
  // --no-local copies objects as a fetch would; the clone's branches are origin/* only, as on a runner.
  const steps = [
    [tmp, 'git', ['clone', '-q', '--no-local', '--no-checkout', repo, clone]],
    [clone, 'git', ['checkout', '-q', '--detach', head]],
    ...(prepare ? [[clone, process.execPath, ['scripts/ci-prepare.mjs']]] : []),
    [clone, 'npm', ['test', ...(files.length ? ['--', ...files] : [])]],
  ];
  for (const [cwd, cmd, cmdArgs] of steps) {
    const r = exec(cwd, cmd, cmdArgs);
    status = r.error || r.status === null ? 1 : r.status;
    if (status !== 0) { console.error(`ci-fresh-clone: ${[cmd, ...cmdArgs].join(' ')} failed (${r.error?.message ?? `exit ${r.status}`})`); break; }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(status);
