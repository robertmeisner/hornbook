// One read-only local page: Archon's console first and one Backlog.md board per named project (DH-1012). Each board
// serves a disposable snapshot of that project's freshly fetched ledger, so nothing is written in a project or its
// backlog/; the page records its own start in each named project's state folder (ui-page.json) and removes it when it
// stops. The page and every URL on it stay on 127.0.0.1. It follows the system's light or dark setting and exposes its
// tabs as an accessible tab list with a loading and failed state per embedded pane (DH-1037).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';
import { LINE_MS, activeFacts, archonEnv, consoleChild, gone, observeUi, readUiHealth, runRoute, uiLine } from './archon.mjs';
import { LEGACY_ENGINE, archonBase, engineHome } from './archon-home.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { MANIFEST_NAMES, assertStoreSeparate, manifestPath } from './names.mjs';
import { readActive } from './project.mjs';
import { pageRecordPath } from './ui-state.mjs';
import { readJson, run, userHome, writeJson } from './util.mjs';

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

// DH-1037: Help answers the person already using the page. Five short sections say what each tab shows, how to read a
// board, who decides what, what to do when something looks wrong, and which commands a project checkout offers. The exact
// rerun command stays because rerunning is how the boards refresh; the old "what this page is" and "command that opened
// this page" sections are gone.
function helpPane(named) {
  const command = ['hb ui', ...named.map((dir) => `--project ${dir}`)].join(' ');
  const commands = HELP_COMMANDS.map(([name, line]) => `<dt><code>${name}</code></dt><dd>${line}</dd>`).join('');
  return `<div class="help-inner">
<h1>Help</h1>
<h2>What each tab shows</h2>
<p><strong>Archon</strong> is the harness console: the runs it is working on now. Each <strong>project tab</strong> shows that project's task board, a read-only snapshot of its ledger taken when this page started; its label carries the project name and the active release. A <strong>link-icon tab</strong> opens an extra view the project declares in its manifest, and <strong>Help</strong> is this tab.</p>
<h2>How to read a board</h2>
<p>Each column is a stage and each card is a task. A task moves from left to right as it is prepared, built and checked:</p>
<ul>
<li><strong>IDEA</strong> — a wish, not yet shaped or agreed.</li>
<li><strong>REFINING</strong> — being turned into a clear, testable task.</li>
<li><strong>READY</strong> — approved; a builder can claim it.</li>
<li><strong>IMPLEMENTING</strong> — the change is being built on its own branch.</li>
<li><strong>REVIEW</strong> — a reviewer checks the change against the task.</li>
<li><strong>VERIFY</strong> — the integrated result is checked and verified.</li>
<li><strong>ACCEPTANCE</strong> — waiting for the owner's decision.</li>
<li><strong>DONE</strong> — accepted and finished.</li>
</ul>
<h2>Who decides what</h2>
<p>The <strong>owner</strong> sets scope, spend and publication. The <strong>product owner</strong> approves a task as READY and accepts the result where the owner delegates it. The <strong>coordinator</strong> runs the workflow: it refines tasks, weighs findings, integrates branches and records decisions. The <strong>implementer</strong> builds the change, and the <strong>reviewer</strong> checks it.</p>
<h2>When something looks wrong or stale</h2>
<p>Boards are snapshots, so they do not follow later ledger changes. Stop the command with Ctrl+C and run it again to refresh them:</p>
<p><code>${escape(command)}</code></p>
<p>If a view stays blank, read the terminal that started the page: it names the server that failed. <code>hb doctor</code> checks the harness and project setup, <code>hb report</code> sums up the current state, and <code>hb task show &lt;id&gt;</code> shows one task in full.</p>
<h2>Commands for a project checkout</h2>
<dl>${commands}</dl>
</div>`;
}

// DH-1037: the strip is one accessible tab list. Exactly one tab is selected: it carries aria-selected="true", names its
// pane with aria-controls, and is the strip's only focus stop (tabindex 0, the others -1, no tabindex on the strip), so
// Tab enters on it and Left and Right move the selection, scrolling the chosen tab into view. Each embedded pane carries
// a status layer that shows while its frame loads, clears on load, and turns into a failed state naming the frame's
// address and a refresh hint when the frame fires an error or has not loaded within ten seconds. Help has no frame and
// no status layer. Both palettes follow the system setting and the help column is capped near 78 characters.
function renderPage(tabs) {
  const buttons = tabs.map((t, i) => `<button type="button" role="tab" id="tab-${i}" class="tab${i ? '' : ' on'}" aria-selected="${i === 0}" aria-controls="pane-${i}" tabindex="${i === 0 ? 0 : -1}">${ICONS[t.kind]}${escape(t.label)}</button>`).join('');
  const panes = tabs.map((t, i) => {
    const open = i ? '' : ' on';
    const label = escape(t.label);
    if (t.html) return `<div class="pane${open} help" id="pane-${i}" role="tabpanel" aria-labelledby="tab-${i}">${t.html}</div>`;
    return `<div class="pane${open}" id="pane-${i}" role="tabpanel" aria-labelledby="tab-${i}"><iframe title="${label}" src="${escape(t.url)}"></iframe><div class="status" role="status">Loading ${label}…</div></div>`;
  }).join('');
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>hb ui</title>
<script>document.addEventListener('load',e=>{const f=e.target;if(f.tagName==='IFRAME')f.parentElement.querySelector('.status')?.remove()},true)</script>
<style>
:root{color-scheme:light dark;--bg:#f4f6f9;--surface:#fff;--surface-2:#eef1f6;--line:#e1e5ec;--text:#171d27;--muted:#5a6474;--accent:#2f66d0;--tab-hover:#eef1f6;--tab-on:#e6edf9;--tab-on-text:#121821;--shadow:0 1px 2px rgba(16,24,40,.08)}
@media (prefers-color-scheme: dark){:root{--bg:#14181e;--surface:#1d222a;--surface-2:#252c36;--line:#2e3641;--text:#f2f5f9;--muted:#a4aebd;--accent:#8ab4ff;--tab-hover:#272e39;--tab-on:#303947;--tab-on-text:#fff;--shadow:0 1px 2px rgba(0,0,0,.4)}}
html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
/* 46px matches .pane's height offset below, so the page fits the viewport without a scrollbar. */
nav{display:flex;align-items:center;gap:6px;height:46px;box-sizing:border-box;padding:0 clamp(10px,2vw,20px);background:var(--surface);border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;flex:none;gap:8px;margin-right:8px;padding-right:14px;border-right:1px solid var(--line);color:var(--text);font-weight:600;letter-spacing:-.01em}
.brand-mark{flex:none;color:var(--accent)}
/* DH-1022: the tab row scrolls inside the fixed 46px bar, so many tabs or a narrow window never widen the page. */
.tabs{display:flex;align-items:center;gap:4px;flex:1 1 auto;min-width:0;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.tabs::-webkit-scrollbar{height:6px}
.tabs::-webkit-scrollbar-track{background:transparent}
.tabs::-webkit-scrollbar-thumb{background:var(--line);border-radius:3px}
.tab{display:flex;align-items:center;flex:none;white-space:nowrap;gap:7px;height:30px;padding:0 13px;border:0;border-radius:999px;background:transparent;color:var(--muted);font:inherit;cursor:pointer;position:relative}
.tab:hover{background:var(--tab-hover);color:var(--text)}
.tab.on{background:var(--tab-on);color:var(--tab-on-text);box-shadow:var(--shadow)}
.tab.on::after{content:"";position:absolute;left:13px;right:13px;bottom:3px;height:2px;border-radius:1px;background:var(--accent)}
.icon{flex:none}
.pane{display:none;position:relative;width:100%;height:calc(100vh - 46px);border:0}
.pane.on{display:block}
.pane iframe{display:block;width:100%;height:100%;border:0;background:var(--surface)}
.status{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;background:var(--bg);color:var(--muted);text-align:center}
.status-title{margin:0;font-weight:600;color:var(--text)}
.status code{background:var(--surface-2);border:1px solid var(--line);border-radius:6px;padding:2px 8px;color:var(--text);font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
/* DH-1018: the Help pane is a div, so it scrolls inside itself and the page keeps no body scrollbar. */
.pane.help{overflow:auto}
.help-inner{max-width:78ch;margin:0 auto;padding:clamp(20px,4vw,40px) clamp(16px,4vw,32px) 56px;line-height:1.6;color:var(--muted)}
.help h1{margin:0 0 4px;font-size:clamp(22px,3vw,28px);line-height:1.2;letter-spacing:-.02em;color:var(--text)}
.help h2{margin:32px 0 8px;font-size:15px;line-height:1.3;color:var(--text)}
.help p{margin:0 0 10px}
.help ul{margin:0 0 12px;padding-left:20px}
.help li{margin:3px 0}
.help strong{color:var(--text);font-weight:600}
.help code{background:var(--surface-2);border:1px solid var(--line);border-radius:6px;padding:2px 6px;color:var(--text);font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
.help dl{margin:0}
.help dt{margin:12px 0 1px}
.help dd{margin:0}
/* Narrow windows: tighter chrome and page padding, so the header and the help text still read well. */
@media (max-width:640px){.brand{padding-right:10px;margin-right:2px}.tab{padding:0 10px}.help-inner{padding:20px 16px 40px}}
</style></head>
<body>
<nav>${BRAND}<div class="tabs" role="tablist" aria-label="Views">${buttons}</div></nav>
${panes}
<script>
const tabs=[...document.querySelectorAll('[role="tab"]')],panes=[...document.querySelectorAll('[role="tabpanel"]')];
const reveal=(tab)=>tab.scrollIntoView({block:'nearest',inline:'nearest'});
const select=(i,focus)=>{tabs.forEach((tab,j)=>{const on=i===j;tab.classList.toggle('on',on);tab.setAttribute('aria-selected',on);tab.tabIndex=on?0:-1;panes[j].classList.toggle('on',on)});reveal(tabs[i]);if(focus)tabs[i].focus()};
tabs.forEach((tab,i)=>{tab.addEventListener('click',()=>select(i,false));tab.addEventListener('keydown',(e)=>{const step=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;if(!step)return;e.preventDefault();select((i+step+tabs.length)%tabs.length,true)})});
reveal(tabs[0]);
document.querySelectorAll('iframe').forEach((frame)=>{
  const status=frame.parentElement.querySelector('.status');
  if(!status)return;
  const fail=()=>{
    if(!status.isConnected)return;
    const title=document.createElement('p'),at=document.createElement('code'),hint=document.createElement('p');
    title.className='status-title';title.textContent='This view did not load';
    at.textContent=frame.getAttribute('src');
    hint.textContent='Refresh the page to try again, or rerun the hb ui command.';
    status.className='status failed';status.replaceChildren(title,at,hint);
  };
  frame.addEventListener('error',fail);
  setTimeout(fail,10000);
});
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
    assertStoreSeparate(dir, userHome());
    const manifest = manifestPath(dir);
    if (!fs.existsSync(manifest)) throw new Error(`${dir} is not a harness project: it has no ${MANIFEST_NAMES.join(' or ')}`);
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
// On a private workflow route the board is the private ledger, fetched through the bound route (DH-1076).
export function prepareBoard(project, tempRoot) {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'hb-ui-board-'));
  try {
    const folder = path.join(dir, 'backlog');
    fs.mkdirSync(folder);
    const route = runRoute(project);
    const ledger = route.ref('hb/backlog');
    if (route.key) fetchLedger(project, route);
    else {
      const fetched = run('git', ['fetch', 'origin', '+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog'], { cwd: project, allowFail: true });
      if (!fetched.ok) throw new Error(`git fetch exited ${fetched.status}: ${lastLine(fetched.stderr)}`);
    }
    // A missing pathspec makes git archive exit 0 with an empty tar, so each optional ledger folder is checked first.
    const optional = ['decisions', 'docs'].filter((name) => run('git', ['ls-tree', '--name-only', ledger, '--', name], { cwd: project, allowFail: true }).stdout.trim() === name);
    const tar = path.join(dir, 'ledger.tar');
    const archived = run('git', ['archive', '--format=tar', '-o', tar, ledger, 'tasks', 'config.yml', ...optional], { cwd: project, allowFail: true });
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

// The first named project's recorded console for the requested engine home, else the one Archon's own server.json
// names: a live pid that answers /api/health on 127.0.0.1. A console this project started in the other engine's home
// is left to that home and reused only when it is the one requested (--legacy-console asks for the base). A reused
// console is never started and never stopped.
async function liveConsole(project, { health, archonHome, legacyHome }) {
  const seen = await observeUi(project, { health });
  // A record with no home predates the engine folders; it was started in the legacy base.
  if (seen.owned && seen.observed && path.resolve(seen.home ?? legacyHome) === path.resolve(archonHome)) return { port: seen.configured.port, observation: seen };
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
    archonHome = process.env.ARCHON_HOME || path.join(os.homedir(), '.archon'), legacyConsole = false,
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
    // The page's console follows the first named project's selected engine and home (DH-1152). The legacy 0.14.0
    // console is opened explicitly with --legacy-console, so choosing the new engine never starts or reuses the old one.
    const base = archonBase({ ...process.env, ARCHON_HOME: archonHome });
    const pin = activeFacts(projects[0].dir).pin;
    const consoleHome = legacyConsole ? base : engineHome(pin, { ...process.env, ARCHON_HOME: archonHome });
    const reused = await liveConsole(projects[0].dir, { health, archonHome: consoleHome, legacyHome: base });
    if (consoleHome !== base) note(`hb: the legacy console for ${base} is opened with: hb ui --legacy-console`);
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
      const child = consoleChild(projects[0].dir, consolePortUsed, {
        spawnImpl: consoleSpawn, env: { ...consoleEnv, ARCHON_HOME: consoleHome }, detached: DETACHED,
        engine: legacyConsole ? LEGACY_ENGINE : pin,
      });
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
