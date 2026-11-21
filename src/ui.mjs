// One read-only local page: Archon's console first and one Backlog.md board per named project (DH-1012). Each board
// serves a disposable snapshot of that project's freshly fetched ledger, so nothing is written in a project or its
// backlog/; the page records its own start in each named project's state folder (ui-page.json) and removes it when it
// stops. The page and every URL on it stay on 127.0.0.1.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';
import { LINE_MS, activeFacts, archonEnv, consoleChild, gone, observeUi, readUiHealth, uiLine } from './archon.mjs';
import { MANIFEST_NAMES, baseManifestPath } from './names.mjs';
import { readActive } from './project.mjs';
import { pageRecordPath } from './ui-state.mjs';
import { readJson, run, writeJson } from './util.mjs';

const WAIT_MS = 600000;
const BOARD_PORT = 6420;
const PORT_SPAN = 200;

// Every label and attribute is HTML-escaped; the only URLs the page names are the embedded 127.0.0.1 ones.
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// DH-1017: the menu's glyphs are drawn inline in code, so the page fetches no asset and names no URL of its own.
const ICONS = {
  console: '<svg class="icon console" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="m4.7 6.2 1.9 1.9-1.9 1.9M8.9 10h2.4"/></svg>',
  board: '<svg class="icon board" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="M5.9 2.75v10.5M10.1 2.75v10.5"/></svg>',
  help: '<svg class="icon help" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.25"/><path d="M6.2 6.2a1.8 1.8 0 1 1 2.7 1.6c-.6.35-.9.7-.9 1.35"/><path d="M8 11.9v.01"/></svg>',
  link: '<svg class="icon link" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 9.5a2.8 2.8 0 0 0 3.95 0l1.6-1.6a2.8 2.8 0 0 0-3.95-3.95l-.9.9"/><path d="M9.5 6.5a2.8 2.8 0 0 0-3.95 0l-1.6 1.6a2.8 2.8 0 0 0 3.95 3.95l.9-.9"/></svg>',
};
const BRAND = '<span class="brand"><svg class="brand-mark" viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4.1C6.9 3.1 5.3 2.8 3.1 3v9c2.2-.2 3.8.1 4.9 1 1.1-.9 2.7-1.2 4.9-1V3c-2.2-.2-3.8.1-4.9 1.1Z"/><path d="M8 4.1V13"/></svg>hb ui</span>';

// DH-1018: what a person can do from a project checkout, each with one plain line.
const HELP_COMMANDS = [
  ['hb report', "the project's current state as one status panel"],
  ['hb task list', 'the tasks on the ledger, with their stage and owner'],
  ['hb task show &lt;id&gt;', 'one task in full: its text, notes, decisions and history'],
  ['hb task decision list', 'the decisions recorded on the ledger'],
  ['hb task decision show &lt;id&gt;', 'one recorded decision in full'],
  ['hb doctor', 'checks this harness and project setup, and names what to fix'],
];

// The help pane is written into the page itself, and prints back the command that opened it: the plain form when this
// page was started without --project, otherwise each named path in the order given.
function helpPane(named) {
  const command = ['hb ui', ...named.map((dir) => `--project ${dir}`)].join(' ');
  const commands = HELP_COMMANDS.map(([name, line]) => `<dt><code>${name}</code></dt><dd>${line}</dd>`).join('');
  return `<div class="help-inner">
<h1>What this page is</h1>
<p>This page opens one read-only view per named project: Archon's console first, then one Backlog.md board for each project. Nothing on it changes a project or its ledger.</p>
<h2>Boards are snapshots</h2>
<p>Each board is a read-only snapshot of that project's ledger, taken when the command started. A board does not follow later changes: stop the command and run it again to refresh it.</p>
<h2>The command that opened this page</h2>
<p>Press Ctrl+C to stop it, and run it again to refresh the boards:</p>
<p><code>${escape(command)}</code></p>
<h2>Commands for a project checkout</h2>
<dl>${commands}</dl>
</div>`;
}

function renderPage(tabs) {
  const buttons = tabs.map((t, i) => `<button type="button" class="${i ? 'tab' : 'tab on'}" data-tab="${i}">${ICONS[t.kind]}${escape(t.label)}</button>`).join('');
  const panes = tabs.map((t, i) => (t.html
    ? `<div class="${i ? 'pane' : 'pane on'} help" data-pane="${i}">${t.html}</div>`
    : `<iframe class="${i ? 'pane' : 'pane on'}" data-pane="${i}" title="${escape(t.label)}" src="${escape(t.url)}"></iframe>`)).join('');
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>hb ui</title>
<style>
html,body{margin:0;height:100%;font:14px system-ui,sans-serif}
body{background:#181c22}
/* 46px matches .pane's height offset below, so the page fits the viewport without a scrollbar. */
nav{display:flex;align-items:center;gap:4px;height:46px;box-sizing:border-box;padding:0 10px;background:#20242c;border-bottom:1px solid #2c323c}
.brand{display:flex;align-items:center;flex:none;gap:7px;margin-right:6px;padding-right:14px;border-right:1px solid #343b46;color:#f2f5f9;font-weight:600}
.brand-mark{flex:none;color:#8ab4ff}
/* DH-1022: the tab row scrolls inside the fixed 46px bar, so many tabs or a narrow window never widen the page. */
.tabs{display:flex;align-items:center;gap:4px;flex:1 1 auto;min-width:0;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin;scrollbar-color:#3a4250 transparent;outline:none}
.tabs:focus-visible{outline:1px solid #7aa2f7;outline-offset:-2px}
.tabs::-webkit-scrollbar{height:6px}
.tabs::-webkit-scrollbar-track{background:transparent}
.tabs::-webkit-scrollbar-thumb{background:#3a4250;border-radius:3px}
.tab{display:flex;align-items:center;flex:none;white-space:nowrap;gap:7px;height:30px;padding:0 14px;border:0;border-radius:999px;background:transparent;color:#aab3c0;font:inherit;cursor:pointer;position:relative}
.tab:hover{background:#2b323d;color:#e6eaf1}
.tab.on{background:#323b49;color:#fff}
.tab.on::after{content:"";position:absolute;left:14px;right:14px;bottom:3px;height:2px;border-radius:1px;background:#7aa2f7}
.icon{flex:none}
.pane{display:none;width:100%;height:calc(100vh - 46px);border:0}
.pane.on{display:block}
/* DH-1018: the Help pane is a div, so it scrolls inside itself and the page keeps no body scrollbar. */
.pane.help{overflow:auto}
.help-inner{max-width:720px;margin:0 auto;padding:28px 24px 48px;line-height:1.55;color:#aab3c0}
.help h1{margin:0 0 6px;font-size:20px;color:#f2f5f9}
.help h2{margin:26px 0 6px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#8ab4ff}
.help p{margin:0 0 8px;color:#c3cad5}
.help code{background:#20242c;border:1px solid #2c323c;border-radius:6px;padding:2px 6px;color:#f2f5f9;font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
.help dl{margin:0}
.help dt{margin:12px 0 1px}
.help dd{margin:0}
</style></head>
<body>
<nav>${BRAND}<div class="tabs" tabindex="0" role="group" aria-label="Views">${buttons}</div></nav>
${panes}
<script>
const tabs=[...document.querySelectorAll('.tab')],panes=[...document.querySelectorAll('.pane')],strip=document.querySelector('.tabs');
const reveal=(tab)=>tab.scrollIntoView({block:'nearest',inline:'nearest'});
tabs.forEach((tab,i)=>tab.addEventListener('click',()=>{tabs.forEach((other,j)=>{other.classList.toggle('on',i===j);panes[j].classList.toggle('on',i===j)});reveal(tab)}));
strip.addEventListener('keydown',(e)=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();strip.scrollLeft+=(e.key==='ArrowRight'?1:-1)*strip.clientWidth/2}});
reveal(tabs[0]);
</script>
</body></html>`;
}

const startingPage = () => '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>hb ui</title></head><body><p>starting…</p></body></html>\n';

const answersAt = async (url) => {
  try { return (await fetch(url, { signal: AbortSignal.timeout(800) })).ok; } catch { return false; }
};

// DH-1024: a project's manifest may add entries to the page menu, each becoming a tab that embeds the declared view.
// Every entry is validated here, before any server starts, and keeps the page's loopback root shape, so every URL the
// page names still matches it.
function menuEntries(dir, manifest, ui) {
  const at = `${dir}: its ${manifest}`;
  if (ui === undefined) return [];
  if (!ui || typeof ui !== 'object' || Array.isArray(ui) || (ui.menu !== undefined && !Array.isArray(ui.menu))) {
    throw new Error(`${at} ui must be an object holding a menu array`);
  }
  return (ui.menu ?? []).map((entry, i) => {
    const named = `${at} ui.menu entry ${i + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${named} must be an object with title and url`);
    if (typeof entry.title !== 'string' || !entry.title.trim()) throw new Error(`${named} needs a nonempty title`);
    let url;
    try { url = new URL(entry.url); } catch { throw new Error(`${named} url must be http://127.0.0.1:<port>/`); }
    const reason = url.protocol !== 'http:' ? `the scheme is ${url.protocol.slice(0, -1)}`
      : url.username || url.password ? 'credentials are not allowed'
        : url.hostname !== '127.0.0.1' ? `the host is ${url.hostname}`
          : !url.port ? 'the port is missing'
            : url.pathname !== '/' || url.search || url.hash ? 'only the root path is allowed'
              : null;
    if (reason) throw new Error(`${named} url must be http://127.0.0.1:<port>/ (${reason})`);
    return { title: entry.title, url: `${url.origin}/` };
  });
}

// Every named path is resolved and refused by name before any server starts: not a harness project, an unreadable or
// nameless manifest, an invalid ui.menu entry, no active release, or the same project named twice.
function resolveProjects(named, cwd) {
  const seen = new Set();
  return (named.length ? named : ['.']).map((given) => {
    const dir = path.resolve(cwd, given);
    let real = dir;
    try { real = fs.realpathSync(dir); } catch { /* a missing folder has no manifest and is refused below */ }
    if (seen.has(real)) throw new Error(`${dir} is named twice; name each project once`);
    seen.add(real);
    const manifest = baseManifestPath(dir);
    if (!manifest) throw new Error(`${dir} is not a harness project: it has no ${MANIFEST_NAMES.join(' or ')}`);
    let parsed;
    try { parsed = readJson(manifest); } catch (e) { throw new Error(`${dir}: its ${path.basename(manifest)} cannot be read (${e.message})`); }
    if (typeof parsed?.name !== 'string' || !parsed.name.trim()) throw new Error(`${dir}: its ${path.basename(manifest)} names no project (name is missing)`);
    const menu = menuEntries(dir, path.basename(manifest), parsed.ui);
    let release;
    try { release = readActive(dir).release; } catch (e) { throw new Error(`${dir}: its active release cannot be read (${e.message})`); }
    if (!release) throw new Error(`${dir} has no active release; run hb apply there first`);
    return { dir, name: parsed.name, release, menu };
  });
}

const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

// A disposable snapshot under the system temporary folder: fetch the ledger, extract its tasks and config.yml and the
// documents and decisions it holds into the new folder's backlog/ subfolder, and leave nothing else in it.
function prepareBoard(project, tempRoot) {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'hb-ui-board-'));
  try {
    const folder = path.join(dir, 'backlog');
    fs.mkdirSync(folder);
    const fetched = run('git', ['fetch', 'origin', '+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog'], { cwd: project, allowFail: true });
    if (!fetched.ok) throw new Error(`git fetch exited ${fetched.status}: ${lastLine(fetched.stderr)}`);
    // A missing pathspec makes git archive exit 0 with an empty tar, so each optional ledger folder is checked first.
    const optional = ['decisions', 'docs'].filter((name) => run('git', ['ls-tree', '--name-only', 'origin/hb/backlog', '--', name], { cwd: project, allowFail: true }).stdout.trim() === name);
    const tar = path.join(dir, 'ledger.tar');
    const archived = run('git', ['archive', '--format=tar', '-o', tar, 'origin/hb/backlog', 'tasks', 'config.yml', ...optional], { cwd: project, allowFail: true });
    if (!archived.ok) throw new Error(`git archive exited ${archived.status}: ${lastLine(archived.stderr)}`);
    const extracted = run('tar', ['-xf', tar, '-C', folder], { allowFail: true });
    if (!extracted.ok) throw new Error(`tar exited ${extracted.status}: ${lastLine(extracted.stderr)}`);
    fs.rmSync(tar, { force: true });
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(`${project}: its board cannot be prepared (${e.message})`);
  }
  return dir;
}

function freeAt(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

// Archon binds all interfaces, so its free port is found by listening on all interfaces.
function freeAnyPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

async function freeBoardPort(from = BOARD_PORT) {
  for (let port = from; port < from + PORT_SPAN; port++) if (await freeAt(port, '127.0.0.1')) return port;
  throw new Error(`no free 127.0.0.1 port from ${from} for a board`);
}

function bindPage(server, port) {
  return new Promise((resolve, reject) => {
    const fail = (e) => reject(e.code === 'EADDRINUSE' ? new Error(`page port ${port} is busy; stop what uses it or pass another --port`) : e);
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => { server.off('error', fail); resolve(); });
  });
}

// The first named project's recorded console, else the one Archon's own server.json names: a live pid that answers
// /api/health on 127.0.0.1. A reused console is never started and never stopped.
async function liveConsole(project, { health, archonHome }) {
  const seen = await observeUi(project, { health });
  if (seen.owned && seen.observed) return { port: seen.configured.port, observation: seen };
  let server = null;
  try { server = readJson(path.join(archonHome, 'server.json'), null); } catch { server = null; }
  const pid = Number(server?.pid), port = Number(server?.port);
  if (!(Number.isInteger(pid) && pid > 0 && Number.isInteger(port) && port > 0 && !gone(pid))) return null;
  const answer = await health(port);
  if (!answer?.version) return null;
  const { pin } = activeFacts(project);
  const state = !pin ? 'unknown' : answer.version === pin ? 'current' : 'restart-required';
  const detail = !pin ? `running Archon ${answer.version}, but the first named project pins no Archon version`
    : state === 'restart-required' ? `running Archon ${answer.version}, pinned ${pin}; restart required`
      : `running Archon ${answer.version} matches pinned ${pin}`;
  return { port, observation: { state, configured: { pid, port }, observed: { version: answer.version }, pin, advisory: state !== 'restart-required', restartRequired: state === 'restart-required', detail } };
}

// The documented Windows-safe route: npm's shims are .cmd files, so npx runs through the shell, in its own process
// group so the whole board tree ends with endTree, and with its window hidden.
function startBoard(port, folder) {
  return spawn('npx', ['-y', '-p', 'backlog.md@1.55.3', 'backlog', 'browser', '--port', String(port), '--no-open'], {
    cwd: folder, shell: true, stdio: 'ignore', detached: DETACHED, windowsHide: true,
  });
}

const span = (ms) => (ms % 60000 === 0 ? `${ms / 60000} minute${ms === 60000 ? '' : 's'}` : ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`);

// A console's own close handler removes its start record; after endTree the command waits for that, bounded. A child
// that never started names no pid and has no close to wait for.
const closed = (child) => new Promise((resolve) => {
  if (!child || !Number.isInteger(child.pid) || child.exitCode != null || child.signalCode != null) return resolve();
  const timer = setTimeout(resolve, 3000);
  child.once('close', () => { clearTimeout(timer); resolve(); });
});

// Waits for one started server to answer, printing a progress line like hb run --wait's; an exit or failed start before
// the answer, or the wait running out, is reported with the server's label, URL and cause.
async function waitServer(server, { timeoutMs, pollMs, lineMs, note, stopping }) {
  const { label, url, child, probe } = server;
  const start = Date.now();
  let exited = null;
  let lastLine = null;
  if (child) {
    child.once('exit', (code, signal) => { exited = signal ? `signal ${signal}` : `exit ${code}`; });
  }
  for (;;) {
    if (stopping()) return;
    if (server.error) throw new Error(`${label} at ${url} stopped before it answered (${server.error.message})`);
    if (exited) throw new Error(`${label} at ${url} stopped before it answered (${exited})`);
    if (child && (child.exitCode != null || child.signalCode != null)) throw new Error(`${label} at ${url} stopped before it answered`);
    if (await probe()) return;
    const now = Date.now();
    if (now - start >= timeoutMs) throw new Error(`${label} at ${url} did not answer within ${span(timeoutMs)}`);
    if (lastLine === null || now - lastLine >= lineMs) {
      note(`hb: waiting for ${label} (${Math.floor((now - start) / 1000)} s so far)`);
      lastLine = now;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

// Opens the page and serves it until SIGINT or SIGTERM (resolving 0) or a failure (throwing, every started server ended
// and every snapshot removed first). `named` holds the --project values in command order; none means the current folder.
export async function openUi(named = [], options = {}) {
  const {
    port = 3090, cwd = process.cwd(), health = readUiHealth, ready = answersAt,
    spawnImpl = startBoard, consoleSpawn, consoleEnv = archonEnv(), endImpl = endTree,
    signals = process, say = (line) => console.log(line), note = (line) => console.error(line),
    archonHome = process.env.ARCHON_HOME || path.join(os.homedir(), '.archon'),
    timeoutMs = WAIT_MS, pollMs = 250, lineMs = LINE_MS, tempRoot = os.tmpdir(),
    consolePort = () => freeAnyPort(), boardPort = freeBoardPort,
  } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('usage: hb ui [--project <dir>]... [--port <n>]');
  const projects = resolveProjects(named, cwd);
  const snapshots = [];
  const started = [];
  const pageRecords = [];
  let page = null;
  let html = startingPage();
  let stopping = false;
  let stopped;
  const stoppedPromise = new Promise((resolve) => { stopped = resolve; });
  const handlers = {};
  for (const signal of ['SIGINT', 'SIGTERM']) signals.on(signal, (handlers[signal] = () => { if (!stopping) { stopping = true; stopped(signal); } }));
  const off = () => { for (const [signal, handler] of Object.entries(handlers)) signals.off(signal, handler); };
  let ended = false;
  const finish = async () => {
    if (ended) return;
    ended = true;
    off();
    // Only a record this process wrote is removed: a later page for the same project has replaced it with its own pid.
    for (const file of pageRecords.splice(0)) {
      try { if (readJson(file, null)?.pid === process.pid) fs.rmSync(file, { force: true }); } catch { /* leave an unreadable record */ }
    }
    if (page) {
      const pageClosed = new Promise((resolve) => page.close(() => resolve()));
      page.closeAllConnections?.();
      await pageClosed;
    }
    const channels = started.splice(0);
    const closes = channels.map((server) => closed(server.child));
    for (const server of channels) await endImpl(server.child);
    await Promise.all(closes);
    for (const dir of snapshots.splice(0)) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* already reported */ } }
  };
  try {
    for (const project of projects) snapshots.push(prepareBoard(project.dir, tempRoot));
    page = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await bindPage(page, port);
    const pagePort = page.address().port;
    // One record per named project, written before the URL is announced so a session that reads the line right after
    // this start sees the page; a project whose state folder cannot be written stops the start.
    for (const project of projects) {
      const file = pageRecordPath(project.dir);
      writeJson(file, { pid: process.pid, port: pagePort, project: project.dir, host: os.hostname(), startedAt: new Date().toISOString() });
      pageRecords.push(file);
    }
    const reused = await liveConsole(projects[0].dir, { health, archonHome });
    const consolePortUsed = reused ? reused.port : await consolePort();
    const consoleUrl = `http://127.0.0.1:${consolePortUsed}/`;
    if (reused?.observation.restartRequired) note(uiLine(reused.observation));
    const boards = [];
    let nextBoardPort = BOARD_PORT;
    for (const project of projects) {
      const chosen = await boardPort(nextBoardPort);
      nextBoardPort = chosen + 1;
      boards.push({ project, port: chosen });
    }
    html = renderPage([
      { kind: 'console', label: 'Archon', url: consoleUrl },
      ...boards.flatMap((board) => [
        { kind: 'board', label: `${board.project.name} (${board.project.release})`, url: `http://127.0.0.1:${board.port}/` },
        ...board.project.menu.map((entry) => ({ kind: 'link', label: entry.title, url: entry.url })),
      ]),
      { kind: 'help', label: 'Help', html: helpPane(named) },
    ]);
    // A start that fails (a missing npx, a refused spawn) is heard at once, so it is reported rather than thrown.
    const track = (server) => {
      if (server.child) server.child.once('error', (error) => { server.error = error; });
      started.push(server);
    };
    boards.forEach((board, i) => {
      const url = `http://127.0.0.1:${board.port}/`;
      track({ label: `${board.project.name} board`, url, child: spawnImpl(board.port, snapshots[i]), probe: () => ready(url) });
    });
    if (!reused) {
      const child = consoleChild(projects[0].dir, consolePortUsed, { spawnImpl: consoleSpawn, env: consoleEnv, detached: DETACHED });
      track({ label: 'Archon console', url: consoleUrl, child, probe: () => health(consolePortUsed) });
    }
    for (const server of started) await waitServer(server, { timeoutMs, pollMs, lineMs, note, stopping: () => stopping });
    // A reused console was probed when it was chosen; it is waited for again with the servers, and never ended.
    if (reused) await waitServer({ label: 'Archon console', url: consoleUrl, child: null, probe: () => health(consolePortUsed) }, { timeoutMs, pollMs, lineMs, note, stopping: () => stopping });
    if (stopping) { await finish(); return 0; }
    say(`hb: ui: http://127.0.0.1:${pagePort}/`);
    await stoppedPromise;
    await finish();
    return 0;
  } catch (e) {
    await finish();
    throw e;
  }
}
