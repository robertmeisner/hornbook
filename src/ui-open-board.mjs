// DH-1336: the `board` open route, `/p/<key>/open/board`. Its first GET copies `tasks` and `config.yml` of the project's
// pinned ledger revision into a fresh `hb-backlog-board-` scratch folder and starts the pinned Backlog.md board there, so
// the board never sees the `backlog/` checkout and nothing done on it reaches the ledger: version 2 changes the files it
// opens, and refuses them all when one head is not valid YAML, so the copy's heads are written validly first (DH-2962).
// `backlog browser` serves on 127.0.0.1 unless `--host` names another address, which hb never does. The scratch folder
// goes when the board ends: at page stop, when it exits, or when it does not answer within the wait. The wait is two
// minutes from the moment the pinned version is in npm's cache; while npx downloads it, only npm ends a download that
// fails, and where hb cannot tell whether it is there the wait is five minutes from the start (DH-3109). One board per
// project key.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DETACHED } from '../components/backlog/lib/process-tree.mjs';
import { validHead } from '../components/backlog/lib/format.mjs';
import { openTarget } from './ui-open.mjs';

const NAME = 'Backlog board';
const PACKAGE = 'backlog.md@2.1.1';
// What npm downloads for it, not the 97 MB it unpacks to (measured for Linux x64).
const SIZE = '50 MB';
const UNKNOWN_MS = 5 * 60000;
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

// npm's cache folder as npx sees it from `cwd`, an .npmrc included, or null when npm does not name it. It asks no network
// and writes no log. The child stands in `started` while it runs, so the page ends it when it stops.
function npmCache({ cwd, env, started, endImpl }) {
  return new Promise((resolve) => {
    const child = boardSpawn('npm', ['config', 'get', 'cache', '--no-update-notifier', '--logs-max=0'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], detached: DETACHED });
    started.push(child);
    const forget = () => { clearTimeout(limit); if (started.includes(child)) started.splice(started.indexOf(child), 1); };
    const limit = setTimeout(() => { forget(); resolve(null); endImpl(child); }, 10000);
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.once('error', () => { forget(); resolve(null); });
    child.once('close', (code) => { forget(); resolve(code === 0 && path.isAbsolute(out.trim()) ? out.trim() : null); });
  });
}

// Looks up npm's cache once and returns a check that only looks for one file there: true when the pinned version is on
// the computer, false when it is missing, null when hb cannot tell. npx keeps a package in a folder named by the hash of
// its name and version, and npm writes the lock file there after all the packages.
// Its `half()` gives that folder when a download that broke off left it half filled, else null: it holds the package but no
// package.json of its own, and npx then ends at every start (DH-3154).
// shortcut: npx's own folder rule (npm 7 to 11), look again when a new npm names the folder another way.
export async function boardVersion({ cwd, env = process.env, started, endImpl, cacheOf = npmCache }) {
  const cache = await cacheOf({ cwd, env, started, endImpl });
  if (!cache) return () => null;
  const folder = path.join(cache, '_npx', createHash('sha512').update(PACKAGE).digest('hex').slice(0, 16));
  const has = (...file) => {
    try { fs.statSync(path.join(folder, ...file)); return true; } catch (e) { return e.code === 'ENOENT' ? false : null; }
  };
  const half = () => (has('package.json') === false && has('node_modules', 'backlog.md', 'package.json') ? folder : null);
  return Object.assign(() => has('node_modules', '.package-lock.json'), { half });
}

// The `board` target: `open(key)` for the project with that key, with openTarget's answers.
// The limits count by the steady clock, because the time of day can leap.
export function boardTarget({ byKey, started, note, endImpl, spawnImpl = boardSpawn, probe = boardProbe, archive = copyLedger, version = boardVersion, tmp = os.tmpdir(), waitMs = 120000, now = () => performance.now() }) {
  const boards = new Map();
  const one = (project) => {
    let url = null, child = null, drop = () => {};
    // The start, the check for the version, and since when the version is known to be there.
    let began = 0, check = null, since = null;
    const look = async () => {
      if (since !== null) return true;
      const there = (await check)();
      if (there) since = now();
      return there;
    };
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
          let cause = null;
          child.on('exit', (code) => {
            gone();
            // npm ends with the system's number for a missing file, 254 on Linux and never 1, so hb waits for npm's cache
            // folder only then.
            if (code > 1) cause = looked.then((there) => there.half?.()).then((folder) => folder && `A download that broke off left its folder in npm's cache half filled. Delete the whole folder ${folder} and try again.`);
          });
          child.on('error', gone);
          began = now();
          since = null;
          const looked = check = version({ cwd: scratch, started, endImpl }).catch(() => () => null);
          return { address: `http://127.0.0.1:${port}/`, child, cause: () => cause };
        } catch (e) {
          drop();
          throw e;
        }
      },
      answers: async (address) => {
        if (await probe(address)) return address;
        const there = await look();
        if (there === false) return null;
        const limit = there ? waitMs : UNKNOWN_MS;
        if (now() - (there ? since : began) < limit) return null;
        const silent = child;
        if (started.includes(silent)) started.splice(started.indexOf(silent), 1);
        await endImpl(silent);
        drop();
        throw new Error(`it did not answer within ${Math.round(limit / 1000)} s`);
      },
      download: async () => {
        const there = await look();
        return there ? null : { size: SIZE, sure: there === false };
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
