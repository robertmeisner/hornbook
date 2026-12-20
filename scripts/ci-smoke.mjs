// Smoke test: node scripts/ci-smoke.mjs
// Makes a fresh git repository with one commit and a passing test script, then runs hb from this checkout
// (as a child of this script, so the agent-session gate sees no agent and needs no `hb start`) through
// init --local-remote, apply, doctor and run hornbook-selftest. Exits non-zero naming the first step that failed.
// HB_HOME, HOME and ARCHON_HOME are new temp folders, removed at the end; inherited HB_* variables are cleared.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hbPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'hb.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-ci-smoke-'));
const project = path.join(tmp, 'project');
const home = path.join(tmp, 'home');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('HB_')));
Object.assign(env, { HB_HOME: path.join(tmp, 'hb-home'), HOME: home, USERPROFILE: home, ARCHON_HOME: path.join(tmp, 'archon-home') });

const exec = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: project, env, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true });
  process.stdout.write(r.stdout ?? '');
  return r;
};
const git = (...args) => ['git', ['-c', 'user.name=ci smoke', '-c', 'user.email=ci-smoke@example.invalid', ...args]];
const hb = (...args) => [process.execPath, [hbPath, ...args]];
const steps = [
  ['git init', ...git('init', '-q', '-b', 'main')],
  ['git add', ...git('add', '-A')],
  ['git commit', ...git('commit', '-q', '-m', 'first')],
  ['hb init --local-remote', ...hb('init', '--local-remote')],
  ['hb apply', ...hb('apply', '--as', 'ci:smoke')],
  // A run starts from the release as pushed to origin, so the files apply wrote (the release folder is git-ignored) are saved first.
  ['git add setup files', ...git('add', '-A')],
  ['git add release', ...git('add', '-f', '--', '.hornbook/releases')],
  ['git commit setup', ...git('commit', '-q', '-m', 'hb apply')],
  ['git push', ...git('push', '-q', 'origin', 'main')],
  ['hb doctor', ...hb('doctor')],
  ['hb run hornbook-selftest', ...hb('run', 'hornbook-selftest', 'ci smoke')],
  // hb run detaches and prints a JSON summary with the run id; waiting records the verdict and exits non-zero unless it passed.
  ['hb run --wait', ...hb('run', '--wait', '<run id>', '--as', 'ci:smoke')],
  ['archive smoke', process.execPath, [path.join(import.meta.dirname, 'ci-archive-smoke.mjs')]],
];

// Engine snapshots seal directories. Unlinking their contents only needs writable parents.
function makeDirectoriesWritable(dir) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory()) return;
  if (!(stat.mode & 0o200)) fs.chmodSync(dir, stat.mode | 0o200);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) makeDirectoriesWritable(path.join(dir, entry.name));
  }
}

let failed;
let out = '';
try {
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'ci-smoke', private: true, scripts: { test: 'node -e "process.exit(0)"' } }));
  for (const [name, cmd, args] of steps) {
    const r = exec(cmd, args.map((a) => (a === '<run id>' ? JSON.parse(out).run : a)));
    out = r.stdout ?? '';
    if (r.status !== 0) { failed = `${name} (${r.error?.message ?? `exit ${r.status}`})`; break; }
  }
} finally {
  if (failed) console.error(`ci-smoke: failed at step: ${failed}`);
  makeDirectoriesWritable(tmp);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
if (failed) process.exit(1);
console.log('ci-smoke: ok');
