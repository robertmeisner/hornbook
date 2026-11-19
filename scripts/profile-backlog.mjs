// Shows where a command's time goes (DH-994): runs a command in a folder with its git processes counted and prints one JSON
// object: wallMs, loadAverage (the 1-minute figure after the run), git and network as { count, ms }, git also with
// `subcommands` (the same two per git subcommand), and otherMs (wall time minus git time, never below 0).
//   node scripts/profile-backlog.mjs <folder> -- <command> [args]
// The command's own output goes to stderr, so stdout is the JSON alone, and the exit code is the command's. Counting is
// test/count-git.mjs, loaded into every node program the command starts: it sees only git processes that a program starts
// with spawnSync. Git time of concurrent programs adds up, so it can exceed the wall time.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const USAGE = 'usage: node scripts/profile-backlog.mjs <folder> -- <command> [args]';
const NETWORK = ['fetch', 'ls-remote', 'push'];
const COUNTER = new URL('../test/count-git.mjs', import.meta.url).href;
const tally = (rows) => ({ count: rows.length, ms: rows.reduce((t, g) => t + g.ms, 0) });

function profile([folder, dashes, command, ...args]) {
  if (!folder || dashes !== '--' || !command) { console.error(USAGE); return 2; }
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) { console.error(`${folder} is not a folder; ${USAGE}`); return 2; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-profile-'));
  try {
    const log = path.join(dir, 'git.log');
    const env = { ...process.env, HB_TEST_GIT_LOG: log, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import ${COUNTER}`].filter(Boolean).join(' ') };
    const start = performance.now();
    const res = spawnSync(command, args, { cwd: folder, env, stdio: ['inherit', 2, 'inherit'], windowsHide: true });
    const wallMs = Math.round(performance.now() - start);
    if (res.error) { console.error(`cannot run ${command}: ${res.error.message}`); return 1; }
    const gits = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const subcommands = {};
    for (const g of gits) (subcommands[g.args[0]] ??= []).push(g);
    const git = tally(gits);
    console.log(JSON.stringify({
      wallMs,
      loadAverage: Math.round(os.loadavg()[0] * 100) / 100,
      git: { ...git, subcommands: Object.fromEntries(Object.entries(subcommands).map(([name, rows]) => [name, tally(rows)])) },
      network: tally(gits.filter((g) => NETWORK.includes(g.args[0]))),
      otherMs: Math.max(0, wallMs - git.ms),
    }, null, 2));
    return res.status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

process.exitCode = profile(process.argv.slice(2));
