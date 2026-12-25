// DH-1336: the `board` open route, `/p/<key>/open/board`. Its first GET copies `tasks` and `config.yml` of the project's
// pinned ledger revision into a fresh `hb-backlog-board-` scratch folder and starts the pinned Backlog.md board there, so
// the board never sees the `backlog/` checkout and nothing done on it reaches the ledger: version 2 changes the files it
// opens, and refuses them all when one head is not valid YAML, so the copy's heads are written validly first (DH-2962).
// `backlog browser` serves on 127.0.0.1 unless `--host` names another address, which hb never does. The scratch folder
// goes when the board ends: at page stop, when it exits, or when it does not answer within the wait. One board per
// project key.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DETACHED } from '../components/backlog/lib/process-tree.mjs';
import { validHead } from '../components/backlog/lib/format.mjs';
import { openTarget } from './ui-open.mjs';

const NAME = 'Backlog board';
const PACKAGE = 'backlog.md@2.0.6';
const WINDOWS = process.platform === 'win32';

// The reason a child failed ('' when it closed with code 0), from its last stderr line.
const outcome = (child, what) => new Promise((resolve) => {
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.once('error', (e) => resolve(`${what} failed: ${e.message}`));
  child.once('close', (code) => resolve(code ? `${what} failed: ${err.trim().split('\n').pop() || `code ${code}`}` : ''));
});

// Extracts the ledger revision's `tasks` and `config.yml` into `dest` and writes each task's head validly there;
// tar runs inside it, so no drive letter reaches tar.
export async function copyLedger(project, dest) {
  if (!project.ledger) throw new Error(`its ledger cannot be read (${project.error ?? 'no pinned revision'})`);
  fs.mkdirSync(dest, { recursive: true });
  const git = spawn('git', ['-C', path.join(project.dir, 'backlog'), 'archive', '--format=tar', project.ledger, 'tasks', 'config.yml'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const tar = spawn('tar', ['-x'], { cwd: dest, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  tar.stdin.on('error', () => { /* tar ended early; its own exit names why */ });
  git.stdout.pipe(tar.stdin);
  const reasons = await Promise.all([outcome(git, 'git archive'), outcome(tar, 'tar')]);
  const reason = reasons.find(Boolean);
  if (reason) throw new Error(reason);
  const tasks = path.join(dest, 'tasks');
  for (const name of fs.readdirSync(tasks).filter((n) => n.endsWith('.md'))) {
    const file = path.join(tasks, name);
    const raw = fs.readFileSync(file, 'utf8');
    let text;
    // A head hb cannot read may still be one the board reads; if not, the board names the file in the terminal.
    try { text = validHead(raw); } catch { continue; }
    if (text !== raw) fs.writeFileSync(file, text);
  }
}

function loopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', (e) => reject(new Error(`no free port (${e.message})`)));
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

// Any HTTP answer means the board serves.
export function boardProbe(address) {
  return new Promise((resolve) => {
    const req = http.get(address, { timeout: 1000 }, (res) => { res.resume(); resolve(true); });
    req.once('timeout', () => req.destroy());
    req.once('error', () => resolve(false));
  });
}

// npx is a .cmd script on Windows, which spawn starts only through cmd.
export function boardSpawn(cmd, args, opts) {
  return WINDOWS ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmd, ...args], { ...opts, windowsHide: true }) : spawn(cmd, args, { ...opts, windowsHide: true });
}

// The `board` target: `open(key)` for the project with that key, with openTarget's answers.
export function boardTarget({ byKey, started, note, endImpl, spawnImpl = boardSpawn, probe = boardProbe, archive = copyLedger, tmp = os.tmpdir(), waitMs = 120000, now = Date.now }) {
  const boards = new Map();
  const one = (project) => {
    let url = null, child = null, deadline = 0, drop = () => {};
    return openTarget({
      name: NAME, started, note,
      current: () => url,
      ready: (address) => { url = address; },
      found: async () => null,
      spawn: async () => {
        const scratch = fs.mkdtempSync(path.join(tmp, 'hb-backlog-board-'));
        drop = () => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
        try {
          await archive(project, path.join(scratch, 'backlog'));
          const port = await loopbackPort();
          child = spawnImpl('npx', ['-y', '-p', PACKAGE, 'backlog', 'browser', '--port', String(port), '--no-open'], { cwd: scratch, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true, detached: DETACHED });
          const gone = () => { url = null; drop(); };
          child.on('exit', gone);
          child.on('error', gone);
          deadline = now() + waitMs;
          return { address: `http://127.0.0.1:${port}/`, child };
        } catch (e) {
          drop();
          throw e;
        }
      },
      answers: async (address) => {
        if (await probe(address)) return true;
        if (now() < deadline) return false;
        const silent = child;
        if (started.includes(silent)) started.splice(started.indexOf(silent), 1);
        await endImpl(silent);
        drop();
        throw new Error(`it did not answer within ${Math.round(waitMs / 1000)} s`);
      },
    });
  };
  return {
    name: NAME,
    open(key) {
      if (!boards.has(key)) boards.set(key, one(byKey.get(key)));
      return boards.get(key).open();
    },
  };
}
