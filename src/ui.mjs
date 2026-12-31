// A project opened by its address (DH-3071) is one of the list, read from hb's private store for it; no tool, console or
// check of this computer is asked about it.
// One read-only local page with a shared shell, project selection and stable project-local links (DH-1226). It reads
// each named project's ledger through that project's verified task script, pinned to one ledger revision
// (src/ui-project.mjs); every read is made once, in the background (the task list while the page starts, DH-1324,
// the others right after it listens) or on its first request, and kept in memory (src/ui-reads.mjs, DH-1285). It answers each path with the first registered view that owns it (src/ui-views.mjs, DH-1256),
// inside the page frame (src/ui-shell.mjs). This file holds the server, the request handler and routing, the running
// counter and the page start-up. The page records its own start in each named project's state folder (ui-page.json) and
// removes it when it stops; once a minute it compares each project's local ledger tip with its pinned revision and, while
// somebody looks at that project, reads a newer one in the background (DH-1399, DH-2798), and once a minute it asks the Updates on GitHub check (src/ui-update-check.mjs,
// DH-1600) whether it is due. Archon's console and the Backlog.md board are links, not frames, and start only when their
// link is opened (DH-1335, DH-1336). Every URL of the page and the board stays on
// 127.0.0.1 (DH-1012, DH-1037); the console's follows the address it listens at (DH-3137).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';
import { printedArg, readActive } from './project.mjs';
import { activeFacts, archonEnv, consoleChild, gone, readUiHealth, uiLine } from './archon.mjs';
import { ENGINE_DIR, LEGACY_ENGINE, archonBase, engineHome, isLegacyEngine } from './archon-home.mjs';
import { listArgs, taskTitles } from './ui-backlog.mjs';
import { allArgs } from './ui-tasks.mjs';
import { ALL_RUNS, escapeHtml } from './ui-components.mjs';
import { hostLoadReader } from './host-load.mjs';
import { readMetrics } from './ui-metrics.mjs';
import { elsewhereReader } from './ui-elsewhere.mjs';
import { isAway, remoteLine, remoteWords } from './ui-assets/fun/now.mjs';
import { addressOf } from './ui-assets/fun/world-draw.mjs';
import { funAnswers } from './ui-fun-page.mjs';
import { FIRST_MS } from './ui-fun-data.mjs';
import { PHOTOS, PHOTO_PATH } from './ui-photos.mjs';
import { AGAIN } from '../components/backlog/lib/ref-lock.mjs';
import { assignKeys, fetchAside, fetchedAt, ledgerTip, pinProject, refreshProject, resolveProjects, startReport } from './ui-project.mjs';
import { askConsole, consoleHost, consoleHosts } from './console-address.mjs';
import { howToEnd, liveConsole } from './ui-console.mjs';
import { answerOpen, openTarget } from './ui-open.mjs';
import { ownsRestart, restartAllowed, restartArgs, restartCommand } from './ui-restart.mjs';
import { LIST_MS, ownRunsReader, runningCount } from './ui-own-runs.mjs';
import { remoteModeReader } from './ui-remote-mode.mjs';
import { runSources } from './ui-run-sources.mjs';
import { runLogs, runStateReader, stepStatesReader } from './ui-run-state.mjs';
import { DOCUMENTS_VIEW } from './ui-documents.mjs';
import { newAddress } from './ui-old-addresses.mjs';
import { historyReader } from './ui-backlog-history.mjs';
import { boardTarget } from './ui-open-board.mjs';
import { endReaders, pageReader, runScript, spawnScript, verifyScript } from './ui-reads.mjs';
import { UNREAD } from './ui-remote-git.mjs';
import { releaseBanner, shell } from './ui-shell.mjs';
import { pageRecordPath } from './ui-state.mjs';
import { updateChecker } from './ui-update-check.mjs';
import { readJournal } from './ui-workflows.mjs';
import { serveMedia } from './ui-media.mjs';
import { buildViews } from './ui-views.mjs';
import { landingOf } from './ui-landing.mjs';
import { readJson, writeJson } from './util.mjs';

// Archon binds all interfaces, so its free port is found by listening on all interfaces.
function freeAnyPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

function bindPage(server, port) {
  return new Promise((resolve, reject) => {
    const fail = (e) => reject(e.code === 'EADDRINUSE' ? new Error(`page port ${port} is busy; stop what uses it or pass another --port`) : e);
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => { server.off('error', fail); resolve(); });
  });
}

// DH-1696: the Archon home of a project's own console, { home, engine }, or null. A project whose run journal records a
// home outside the shared base (its own ARCHON_HOME, DH-1693) has one, on the engine its folder names, as
// listingEntries in src/run-listings.mjs reads it.
function ownHome(dir, base) {
  const homes = [...readJournal(dir).homes].map((h) => path.resolve(h)).filter((h) => path.resolve(archonBase({ ARCHON_HOME: h })) !== path.resolve(base));
  // shortcut: a Set keeps each home's first place, so a home used again after another is not taken as the newest; read rows in order if projects switch homes back.
  const home = homes.at(-1);
  if (!home) return null;
  return { home, engine: path.basename(path.dirname(home)) === ENGINE_DIR ? path.basename(home) : LEGACY_ENGINE };
}

// A console's own close handler removes its start record; after endTree the command waits for that, bounded.
const closed = (child) => new Promise((resolve) => {
  if (!child || !Number.isInteger(child.pid) || child.exitCode != null || child.signalCode != null) return resolve();
  const timer = setTimeout(resolve, 3000);
  child.once('close', () => { clearTimeout(timer); resolve(); });
});

// The headers every response carries: a framing restriction, no caching and no content sniffing.
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

const send = (res, status, body, method, type = HEADERS['content-type'], more = {}) => {
  res.writeHead(status, { ...HEADERS, 'content-type': type, ...more, 'content-length': Buffer.byteLength(body) });
  res.end(method === 'HEAD' ? undefined : body);
};

// The path ids a view answers besides its own: a task page belongs to Tasks, a decision page to Decisions.
const PAGE_IDS = ['task', 'decision'];

// DH-1430: the first local project's active release id, read again at most every 5 seconds; null when unreadable.
const RELEASE_REUSE_MS = 5000;
function activeRelease(state) {
  if (!state.local.length) return null;
  const now = state.now().getTime();
  if (!(now - state.release.at < RELEASE_REUSE_MS)) state.release = { at: now, id: activeFacts(state.local[0].dir).release };
  return state.release.id;
}

// The newer-release banner's facts, or null when the start release is unknown or is still the active one. `owned`: the
// banner carries the Restart dashboard button (DH-1599).
function releaseNotice(state) {
  const active = activeRelease(state);
  if (!state.startRelease || !active || active === state.startRelease) return null;
  return { running: state.startRelease, active, command: state.command, token: state.restartToken, owned: ownsRestart(state.restartFacts) };
}

const sendJson = (res, status, value) => send(res, status, JSON.stringify(value), 'POST', 'application/json; charset=utf-8');

// DH-1599: POST /hb-ui/restart. Any other method answers 405, a foreign Host, Origin or a wrong token 403, no owned
// restart path 409 with the exact command, else 202; the page stops only once that answer has been sent.
function restartRoute(state, req, res) {
  if (req.method !== 'POST') return send(res, 405, '<!doctype html><p>Method not allowed.</p>', req.method);
  const port = state.pagePort;
  const host = String(req.headers.host ?? '').toLowerCase();
  if ((host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) || !restartAllowed(req.headers, { port, token: state.restartToken })) return sendJson(res, 403, { state: 'refused' });
  if (!ownsRestart(state.restartFacts)) return sendJson(res, 409, { state: 'unavailable', command: state.command });
  res.once('finish', () => state.restart());
  return sendJson(res, 202, { state: 'starting' });
}

// DH-1761: POST /hb-ui/stop, the footer's Turn off button, guarded as the restart route is. Any other method answers 405,
// a foreign Host, Origin or a wrong token 403, else 202 with the start command; the page stops only once that is sent.
function stopRoute(state, req, res) {
  if (req.method !== 'POST') return send(res, 405, '<!doctype html><p>Method not allowed.</p>', req.method);
  const port = state.pagePort;
  const host = String(req.headers.host ?? '').toLowerCase();
  if ((host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) || !restartAllowed(req.headers, { port, token: state.restartToken })) return sendJson(res, 403, { state: 'refused' });
  res.once('finish', () => state.stop());
  return sendJson(res, 202, { state: 'off', command: state.command });
}

// The views whose reads the page starts in the background right after it listens (DH-1285). Setup's warm answer waits
// only for its quick reads; its doctor, `start` and `brief` reads keep running (DH-1415).
const WARM = ['tasks', 'improvements', 'decisions', 'setup'];

// Starts the WARM views' reads of a project and waits for them; a view whose read fails answers on its next request.
const warmViews = (state, project) => Promise.all(WARM.map((id) => answer(state, project, ['p', project.key, id], new URLSearchParams()).catch(() => null)));

// DH-1399: resolves once no request is in flight, so a newer ledger revision replaces the old one between requests.
// DH-1439: or after state.idleMs, so one request that never ends cannot hold the old revision and every later refresh.
async function idle(state) {
  const end = performance.now() + state.idleMs;
  while (state.requests) {
    const left = end - performance.now();
    if (left <= 0) return;
    let resolve;
    let timer;
    await new Promise((done) => { resolve = done; state.idlers.push(done); timer = setTimeout(done, left); timer.unref(); });
    clearTimeout(timer);
    const at = state.idlers.indexOf(resolve);
    if (at >= 0) state.idlers.splice(at, 1);
  }
}

// The paths that answer while the project's start report still runs: Tasks (DH-1578) and Metrics, which reads its own
// reports (DH-2885).
const AT_ONCE = new Set(['tasks', 'task', 'metrics']);

// DH-1578: every request but those of AT_ONCE waits for its project's start report; it is not in flight meanwhile, so the report's
// move to a newer revision, which waits for no request in flight, does not wait for it. The warm reads do not wait.
// DH-1641: with `state.startWaitMs` set it waits at most that long; returns whether the project was read.
// DH-3071: a project opened by its address has nothing to show before its first reading, which can take long, so every
// page of it waits, and only for a moment.
async function started(state, project, parts) {
  const waitMs = state.startWaitMs ?? (project.ledger || !project.remote ? undefined : FIRST_MS);
  if ((AT_ONCE.has(parts[2]) && project.ledger) || !state.starting.has(project)) return !project.remote || Boolean(project.ledger);
  state.requests -= 1;
  if (!state.requests) for (const resolve of state.idlers.splice(0)) resolve();
  let timer;
  try {
    const reads = state.starting.get(project);
    await (waitMs === undefined ? reads : Promise.race([reads, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]));
  } finally { clearTimeout(timer); state.requests += 1; }
  return !state.starting.has(project) && (!project.remote || Boolean(project.ledger));
}

// What a page says until its project was read.
function unread({ name, remote, ledger, error }) {
  if (remote && !ledger && error) return `<meta http-equiv="refresh" content="30"><h1>This backlog cannot be read</h1><p>${escapeHtml(error)}</p><p class="muted">hb ui asks for ${escapeHtml(name)} again every minute while this page is open.</p>`;
  return `<meta http-equiv="refresh" content="5"><h1>Reading your project</h1><p class="muted start-loading">hb ui is still reading ${escapeHtml(name)}. This page reloads itself and shows the page once it is read.</p>`;
}

// The first view whose route returns a body for the path: { view, body }, or null. `ctx.loading`: the project's start
// report still runs (DH-1578).
async function answer(state, project, parts, query) {
  const own = state.consoleOf?.(project), mode = await state.remoteMode(project);
  const ctx = { consoleUrl: own?.url ?? null, legacy: own?.legacy ?? false, now: state.now().getTime(), fetchImpl: state.fetchImpl, limits: state.limits, ownRuns: state.ownRuns, takenElsewhere: state.takenElsewhere, runState: state.runState, inspectState: state.inspectState, stepStates: state.stepStates, runLog: state.runLog, loading: state.starting.has(project), remote: isAway(mode) ? remoteLine(mode, state.now()) : null };
  for (const view of state.views) {
    const body = await view.route({ project, parts, query, ctx, read: state.read, metrics: state.metrics, signal: state.signal, setup: state.setup, named: state.named, views: state.views, projects: state.projects, ledgerTip: state.ledgerTip, refresh: state.refresh });
    if (typeof body === 'string' || Buffer.isBuffer(body?.bytes)) return { view, body };
  }
  return null;
}

// The runs in progress for the top bar and the menu (runningCount). The runs of a project in remote mode are not known
// (DH-3077): `away` names the projects that are in it, and `off` says why where every one is. DH-3081: `elsewhere` counts
// the builds on other computers, which the backlog tells of every project; one with such a build is not named as uncounted.
// DH-3104: a build of which nothing was heard for hours is not counted, and `unreadBacklogs` names the projects where none is known.
async function runsOf(state, projects) {
  const builds = projects.map((p) => { try { return state.elsewhere(p, projects).filter((b) => b.quiet === undefined).length; } catch { return 0; } }), elsewhere = builds.reduce((n, x) => n + x, 0);
  const modes = await Promise.all(projects.map(state.remoteMode)), here = projects.filter((_, i) => !isAway(modes[i])), away = projects.filter((p, i) => !here.includes(p) && !builds[i]);
  const lost = projects.filter((p) => p.error), uncounted = { ...(away.length && { away: away.map((p) => p.name) }), ...(lost.length && { unreadBacklogs: lost.map((p) => p.name) }) };
  if (projects.length && !here.length) return { elsewhere, off: projects.length > 1 ? remoteWords(modes) : remoteLine(modes[0], state.now()), recorded: modes.every((m) => m.recorded), ...uncounted };
  return { elsewhere, ...await runningCount(here, state.ownRuns), ...uncounted };
}

// The frame options every framed answer shares: the page's views, address, release notice and Turn off control.
// DH-1980: asking for the computer's load marks that a page asked; the frame shows the last reading and never waits.
function frameOf(state, running, all = false, project = null) {
  const frame = { views: state.views, pagePort: state.pagePort, all, stop: { token: state.restartToken, command: state.command } };
  return { ...frame, running, landing: all || !project?.dir || project.remote ? null : landingOf(project), notice: releaseNotice(state),
    boot: state.boot, hostLoad: (!running?.off && state.hostLoad?.latest()) || null, backlog: state.oldBacklog(all ? state.projects : [project]), reported: Boolean(state.sources) };
}

// DH-1829: what a stale address names, for `hb ui cannot find <what>.`: the run, task, decision or workflow it names
// when its view says so (`message`, the error the view threw), else `this page`.
function missing(parts, message = '') {
  const [, , view, sub, name] = parts;
  if (sub === 'run' && name !== undefined) return `run ${name}`;
  if (sub === 'landing' && name !== undefined) return `landing ${name}`;
  if (view === 'task' && /no task /.test(message)) return `task ${sub}`;
  if (view === 'decision' && /no decision /.test(message)) return `decision ${sub}`;
  if (message === 'No such workflow.') return `workflow ${name}`;
  return 'this page';
}

// DH-1829: a stale address answers 404 inside the page frame: one sentence names what is missing and one link leads back
// to the view that owns the address (Tasks for a task page), else the project's Live, else `/` for an unknown
// project or an address outside `/p/`. `counting` is the frame's running count when the caller already started it.
async function notFound(state, res, method, project, parts, what, counting = null) {
  if (project) state.look([project]);
  const owner = project ? state.views.find((v) => (v.on ?? [v.id]).includes(parts[2] === 'task' ? 'tasks' : parts[2])) : null;
  const live = state.views.find((v) => v.id === 'live');
  const key = project && encodeURIComponent(project.key);
  const back = owner ? [`/p/${key}/${encodeURIComponent(owner.id)}`, owner.label] : [project ? `/p/${key}/live` : '/', live.label];
  const body = `<h1>Not found</h1><p>hb ui cannot find ${escapeHtml(what)}.</p><p><a href="${escapeHtml(back[0])}">Back to ${escapeHtml(back[1])}</a></p>`;
  // DH-2877: an address outside every project chooses none, so its frame is that of All projects.
  const running = await (counting ?? runsOf(state, project ? [project] : state.projects)).catch(() => null);
  return send(res, 404, shell(state.choices, project ?? state.choices[0], owner?.id ?? 'live', body, { ...frameOf(state, running, !project, project), name: 'Not found', ...(!project && { backlog: null }) }), method);
}

// The page's routes: `/` opens Live of All projects (of the project, when one is named) and `/p/<key>` the project's Live
// (DH-3004); `/live` and `/p/<key>/live` are answered by funAnswers and any other `/p/<key>/<view>...` by the first view
// whose route returns a body.
// No request path is read from disk: a photo is answered from the files read at start (src/ui-photos.mjs).
function handler(state) {
  const { projects, byKey, choices, local } = state;
  const combined = !local.length || process.env.HB_UI_SOURCES === undefined ? null : runSources(process.env.HB_UI_SOURCES);
  // DH-2637: read at each look of Live, so a figure's age is its age on the page.
  state.sources = combined ? (() => combined.inProgress(state.now().getTime())) : undefined;
  const live = funAnswers(state);
  return async (req, res) => {
    state.requests += 1;
    // The catch names a missing page by the address and project read here.
    let method = 'GET';
    let parts = [];
    let project = null;
    try {
      method = req.method ?? 'GET';
      const route = String(req.url ?? '').split('?')[0];
      if (route === '/hb-ui/restart') return restartRoute(state, req, res);
      if (route === '/hb-ui/stop') return stopRoute(state, req, res);
      if (method !== 'GET' && method !== 'HEAD') return send(res, 405, '<!doctype html><p>Method not allowed.</p>', method);
      const port = state.pagePort;
      const host = String(req.headers.host ?? '').toLowerCase();
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, '<!doctype html><p>Unrecognized Host.</p>', method);
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      // DH-1988: with a newer release active the answer also carries the banner, which an open page adds by itself.
      if (url.pathname === '/hb-ui/release') {
        const notice = releaseNotice(state);
        return send(res, 200, JSON.stringify({ boot: state.boot, release: activeRelease(state), ...(notice && { banner: releaseBanner(notice) }) }), method, 'application/json; charset=utf-8');
      }
      // DH-1858: a bundled photo by its name, cached for a day; any other name falls through to the missing page.
      const photo = url.pathname.startsWith(PHOTO_PATH) ? PHOTOS.get(url.pathname.slice(PHOTO_PATH.length)) : null;
      if (photo) {
        res.writeHead(200, { ...HEADERS, 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400', 'content-length': photo.length });
        return res.end(method === 'HEAD' ? undefined : photo);
      }
      parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
      const redirect = (to) => { res.writeHead(302, { ...HEADERS, location: to, 'content-length': 0 }); res.end(); };
      if (!parts.length) return redirect(choices.length > 1 ? '/live' : `/p/${encodeURIComponent(choices[0].key)}/live`);
      const all = parts.length === 1 && parts[0] === 'live';
      if (combined && url.pathname === ALL_RUNS.href) {
        const now = state.now().getTime();
        const titles = new Map(await Promise.all(local.map(async (p) => [p, await taskTitles(p, state.read)])));
        const body = combined(url.searchParams, now, local, titles);
        state.look(local);
        return send(res, 200, shell(choices, local[0], 'workflows', body, frameOf(state, combined.count(now), true)), method);
      }
      // DH-2888: the files of Live and what is going on now; any other name falls through to the missing page.
      // DH-2895: the headers around a 3D world name full addresses, so they need the one this page was asked under.
      const origin = `http://${host}`, file = await live.answer(url, origin);
      if (file) return send(res, 200, file.body, method, file.type, file.headers);
      // DH-2947: the first address of Live leads to the one it has now, with the project and the world it names.
      if (url.pathname === '/fun') {
        const key = url.searchParams.get('project');
        if (key !== null && !byKey.has(key)) return notFound(state, res, method, null, parts, `project ${key}`);
        return redirect(addressOf(key, url.searchParams.get('world')));
      }
      const newer = (parts[0] !== 'p' || byKey.has(parts[1])) ? newAddress(parts, url.searchParams, projects[0].key) : null;
      if (newer) return redirect(newer);
      if (!all && (parts[0] !== 'p' || parts.length < 2)) return notFound(state, res, method, null, parts, 'this page');
      project = all ? projects[0] : byKey.get(parts[1]);
      // No file of a run and no tool of this computer belongs to a project opened by its address.
      if (project?.remote && ['media', 'open'].includes(parts[2])) return notFound(state, res, method, project, parts, 'this page');
      if (parts[2] === 'media') return await serveMedia(project, readJournal, parts, req, res, HEADERS);
      if (!project) return notFound(state, res, method, null, parts, `project ${parts[1]}`);
      if (parts.length === 2) return redirect(`/p/${encodeURIComponent(project.key)}/live`);
      if (parts[2] === 'open') {
        const answer = await answerOpen(state.open, { parts, method, headers: req.headers });
        if (answer.status === 404) return notFound(state, res, method, project, parts, 'this page');
        return answer.location ? redirect(answer.location) : send(res, answer.status, answer.body, method);
      }
      // DH-1440: Board and Backlog folded into Tasks; their old addresses keep `?done=all` and the Backlog's `?task=`.
      // DH-2344: the Board's names the board layout, as Tasks opens on Links.
      if ((parts[2] === 'board' || parts[2] === 'backlog') && parts.length === 3) {
        const q = url.searchParams;
        const keep = [parts[2] === 'board' && 'layout=board', q.get('done') === 'all' && 'done=all', parts[2] === 'backlog' && q.has('task') && `task=${encodeURIComponent(q.get('task'))}`].filter(Boolean);
        return redirect(`/p/${encodeURIComponent(project.key)}/tasks${keep.length ? `?${keep.join('&')}` : ''}`);
      }
      // DH-1442: Connections folded into the Tasks Links layout; `?show=all` is the Done choice and `?focus=` the chosen task.
      if (parts[2] === 'connections' && parts.length === 3) {
        const q = url.searchParams;
        const keep = ['links=1', q.get('show') === 'all' && 'done=all', q.get('focus') && `task=${encodeURIComponent(q.get('focus'))}`].filter(Boolean);
        return redirect(`/p/${encodeURIComponent(project.key)}/tasks?${keep.join('&')}`);
      }
      // DH-2277: the old `/pipeline` view's address opens Workflows, where an open landing heads the runs.
      if (parts[2] === 'pipeline' && parts.length === 3) return redirect(`/p/${encodeURIComponent(project.key)}/workflows`);
      if (parts[2] === 'fun' && parts.length === 3) return redirect(addressOf(project.key, url.searchParams.get('world')));
      // DH-2798: a committed image is asked for by a page that already counted as a look.
      if (parts[2] !== 'docs' || !project.docs?.images?.has(parts.slice(3).join('/'))) state.look(all ? projects : [project]);
      // DH-2947: Live waits for no start report, as it names what is not known yet and asks again by itself.
      if (parts.at(-1) === 'live' && (all || parts.length === 3)) {
        const running = runsOf(state, all ? projects : [project]);
        const { body, headers } = await live.page(all ? null : project, origin);
        return send(res, 200, shell(choices, project, 'live', body, frameOf(state, await running, all, project)), method, HEADERS['content-type'], headers);
      }
      // DH-1641: a page whose project is still being read answers at once with a page naming it that reloads itself.
      if (!await started(state, project, parts)) {
        const running = await runsOf(state, [project]).catch(() => null);
        return send(res, 200, shell(choices, project, parts[2], unread(project), frameOf(state, running, false, project)), method);
      }
      // The running counter (src/ui-own-runs.mjs, bounded by `countMs` and reused for 15 seconds) needs no console.
      const running = runsOf(state, [project]);
      const found = await answer(state, project, parts, url.searchParams);
      // DH-1736: a file a view serves (a committed image) is sent as itself; opened alone it may load nothing and run nothing.
      if (found?.body.bytes) {
        res.writeHead(200, { ...HEADERS, 'content-type': found.body.type, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'content-length': found.body.bytes.length });
        return res.end(method === 'HEAD' ? undefined : found.body.bytes);
      }
      if (found) return send(res, 200, shell(choices, project, found.view.id, found.body, frameOf(state, await running, false, project)), method);
      return notFound(state, res, method, project, parts, missing(parts), running);
    } catch (e) {
      const message = String(e.message);
      try {
        if (/task: no task|no task |no decision |^No such run\.$|^No such workflow\.$|^No such landing\.$/.test(message)) await notFound(state, res, method, project, parts, missing(parts, message));
        else send(res, 500, `<!doctype html><p>${escapeHtml(e.message)}</p>`, 'GET');
      } catch { /* the connection is already gone */ }
    } finally {
      state.requests -= 1;
      if (!state.requests) for (const resolve of state.idlers.splice(0)) resolve();
    }
  };
}

// DH-2798: how long after the last page a project's backlog is still read, and from which age the top bar names it.
const REST_MS = 5 * 60000;
const OLD_MS = 2 * 60000;
// DH-3071: from when a first reading that does not come is named.
const LATE_MS = 60000;
const LATE = 'Its repository has not sent the backlog within a minute. hb ui is still asking.';

// DH-3109: Archon downloads its server and its web files into its home on the first start of a version, and puts each in
// place only when it is complete. The size is that of the download, the same for nearby versions.
const CONSOLE_SIZE = '120 MB';
// DH-3137: how long a console may stay silent once those files are there, as the board (src/ui-open-board.mjs).
const CONSOLE_WAIT_MS = 120000;
function consoleThere(home, version) {
  const [system, end] = process.platform === 'win32' ? ['windows', '.exe'] : [process.platform, ''];
  return fs.existsSync(path.join(home, 'server', version, `archon-server-${system}-${process.arch}${end}`)) && fs.existsSync(path.join(home, 'web-dist', version));
}

// Opens the page and serves it until SIGINT or SIGTERM (resolving 0) or a failure (throwing). `named` holds the
// --project values. Only a launch without projects or remotes uses the current folder. `restart` holds the hb command's restart facts
// ({ execve, execPath, execArgv, entry }, DH-1599): a valid restart POST stops the page, leaving a console it started
// running, and calls execve, resolving 1 when it throws and 0 when an injected one returns. A valid stop POST (DH-1761)
// stops the page the same way and resolves 0, its kept consoles released (unref).
export async function openUi(named = [], options = {}) {
  const {
    port = 3090, cwd = process.cwd(), remotes = [], health = readUiHealth,
    consoleSpawn, consoleEnv, consoleCheck, consoleClock = () => performance.now(), endImpl = endTree, boardSpawn, boardProbe, boardVersion, boardArchive, boardTmp, boardWaitMs,
    signals = process, say = (line) => console.log(line), note = (line) => console.error(line),
    archonHome = process.env.ARCHON_HOME || path.join(os.homedir(), '.archon'), legacyConsole = false,
    countMs = 3000, refreshMs = 60000, idleMs = 30000, ledgerTip: tipOf = ledgerTip,
    consolePort = () => freeAnyPort(), views: extraViews = [], metrics = readMetrics, setup = {}, taskRead = runScript, reportRead = spawnScript, fetchNewest = fetchAside, runList, runRead,
    restart = null, updateCheck = {}, updateMs = 60000, startWaitMs, hostLoad = null, pump = null,
  } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('usage: hb ui [--project <dir>]... [--remote <URL>]... [--port <n>] [--legacy-console]');
  // A bad or repeated view is refused before anything else starts.
  const views = buildViews(extraViews, PAGE_IDS);
  const local = !named.length && remotes.length ? [] : resolveProjects(named, cwd);
  const projects = assignKeys(local, remotes), choices = projects;
  // Read each project before any server starts. One unreadable project is reported in its views; the launch fails
  // only when no project can be read and no remote was requested.
  let healthy = 0;
  const now = options.now ?? (() => new Date());
  // Reads a view starts (at load or for a request) end when the page stops.
  const reads = new AbortController();
  // Stopping the page ends the task-script reads still running and waits for them.
  const inflight = new Set();
  const track = (read) => {
    inflight.add(read);
    read.then(() => inflight.delete(read), () => inflight.delete(read));
    return read;
  };
  const tracked = (project, args, opts = { signal: reads.signal }) => track(taskRead(project, args, opts));
  const read = pageReader(tracked, reads.signal);
  // DH-2876: All projects' pile-up marks read each history in a process of its own, so a task opened meanwhile never waits.
  const readAside = pageReader((project, args, opts) => track(reportRead(project, args, opts)), reads.signal);
  // DH-2982: the projects shown from an earlier fetch, with its time, until the remote answers.
  const unfetched = new Map();
  // DH-3116: the projects that could not be pinned yet; the refresh tries them again.
  const unpinned = new Set();
  const pin = (project, how) => {
    const at = pinProject(project, how), { ledger } = project;
    if (at !== null) unfetched.set(project, at);
    if (ledger) for (const args of [listArgs({ ledger }), allArgs({ ledger })]) read(project, args).catch(() => {});
  };
  for (const project of projects) {
    // DH-1578: the page pins the fetched tip and reads its task list at once (DH-1324), so Tasks answers before the
    // start report does; DH-2344: with the all-tasks list its default Links layout draws.
    try { pin(project); healthy += 1; } catch (e) { project.error = e.message; unpinned.add(project); }
    for (const view of views) view.load?.(project, { metrics, signal: reads.signal, now });
  }
  if (!healthy) {
    reads.abort();
    await endReaders(projects);
    throw new Error(projects.map((project) => `${project.dir}: its ledger cannot be read (${project.error})`).join('\n'));
  }
  const byKey = new Map(projects.map((project) => [project.key, project]));
  // DH-1430: the release this page started on and its own boot id; an open page reloads when the boot id changes.
  const startRelease = local.length ? activeFacts(local[0].dir).release : null;
  const release = { at: now().getTime(), id: startRelease };
  // DH-1600: the Updates on GitHub check, started only by its own timer below, with its own run-list reader bounded at 30 s.
  // DH-2343: both run-list readers stop their children with the page, and finish() waits for them to be collected.
  const updateRuns = ownRunsReader({ fallback: false, list: runList, signal: reads.signal, now: () => now().getTime(), timeoutMs: LIST_MS });
  const updates = updateChecker({ runs: updateRuns, now: () => now().getTime(), signal: reads.signal, ...updateCheck });
  // Inspecting a row must not prime the full run page with an older state.
  const reader = reuseMs => runStateReader({ read: runRead, reuseMs, now: () => now().getTime() });
  const runLog = runLogs();
  const state = { starting: new Map(), boot: randomUUID(), restartToken: randomUUID(), restartFacts: restart, legacyConsole, worlds: options.worlds, startRelease, release, projects, local, choices, byKey, named, pagePort: 0, consoleOf: null, open: {}, now, fetchImpl: options.fetchImpl, limits: options.limits, metrics, signal: reads.signal, ownRuns: ownRunsReader({ list: runList, signal: reads.signal, now: () => now().getTime(), timeoutMs: countMs }), runState: reader(), inspectState: reader(0), runLog, stepStates: stepStatesReader({ read: runRead, signal: reads.signal, now: () => now().getTime(), logs: runLog }), history: historyReader({ read: readAside, signal: reads.signal }), setup: { updates: () => updates.status(), ...setup }, views, read, requests: 0, idlers: [], idleMs, ledgerTip: tipOf, startWaitMs };
  state.remoteMode = remoteModeReader(state);
  state.elsewhere = elsewhereReader(state);
  // What settles a failed attempt: asked of the project alone, so a second checkout of one backlog counts as its list does.
  state.takenElsewhere = (project) => { try { return state.elsewhere(project, [project]); } catch { return []; } };
  // DH-1980: `hostLoad` reads how busy the computer is (src/host-load.mjs's readHostLoad, which hb ui passes); none
  // given, the top bar shows no readout, so a test starts no PowerShell. Its free space is the first project's disk's.
  state.hostLoad = local.length && hostLoad ? hostLoadReader({ read: ({ signal }) => hostLoad({ dir: local[0].dir, signal }), now: () => now().getTime(), signal: reads.signal }) : null;
  // DH-2182: `pump` reads a project's pump line (src/ui-pump.mjs's readPump, which hb ui passes) in the background, as
  // the load is read; a project's Live asks its reader for the last line, null before the first.
  state.pumps = new Map(pump ? local.map((p) => [p, hostLoadReader({ read: ({ signal }) => pump({ dir: p.dir, signal }), now: () => now().getTime(), signal: reads.signal })]) : []);
  // Setup already has each startup release. Recheck only the requested project, sharing the first project's banner read.
  const activations = new Map(local.map(p => [p, { at: release.at, id: p.release }]));
  state.setup.releaseChange = (project) => {
    if (project === local[0]) return releaseNotice(state) && { global: true };
    const cached = activations.get(project);
    const at = now().getTime();
    if (at - cached.at >= RELEASE_REUSE_MS) {
      cached.at = at;
      try { cached.id = readActive(project.dir).release; } catch { cached.id = null; }
    }
    if (typeof cached.id !== 'string' || !cached.id.trim() || cached.id === project.release) return null;
    return { active: cached.id, command: state.command };
  };
  const started = [];
  // A console the page started is kept apart from the boards: a restart leaves it running (DH-1599).
  const consoles = [];
  const pageRecords = [];
  let page = null;
  let stopping = false;
  let stopped;
  const stoppedPromise = new Promise((resolve) => { stopped = resolve; });
  const handlers = {};
  for (const signal of ['SIGINT', 'SIGTERM']) signals.on(signal, (handlers[signal] = () => { if (!stopping) { stopping = true; stopped(signal); } }));
  state.restart = () => { if (!stopping) { stopping = true; stopped('restart'); } };
  state.stop = () => { if (!stopping) { stopping = true; stopped('stop'); } };
  const off = () => { for (const [signal, handler] of Object.entries(handlers)) signals.off(signal, handler); };
  let ended = false;
  // DH-1399: one refresh per project at a time, from the tick or a task route; a failed one keeps the old views and the
  // next tick tries again. The new revision's list must read before it replaces the old one.
  const refreshing = new Map();
  // DH-2798: per project, when a page last asked for it (the start counts), when its shown revision was last the newest,
  // and the local tip last seen.
  const watch = new Map(projects.map((p) => [p, { looked: release.at, newest: release.at, tip: p.ledger, tipAt: release.at }]));
  // Both sides, so a clock set back does not keep a project awake for hours.
  const inView = (project) => Math.abs(now().getTime() - watch.get(project).looked) <= REST_MS;
  const seeTip = (project) => {
    const w = watch.get(project);
    const at = now().getTime();
    w.newest = Math.min(w.newest, at);
    const tip = tipOf(project);
    if (tip) Object.assign(w, { tip, tipAt: at }, tip === project.ledger && { newest: at });
    return tip;
  };
  const noteTip = (project) => { try { seeTip(project); } catch { /* the next tick looks again */ } };
  // A revision that arrives was the newest when its tip was last seen, or when its reading began if the tip moved on since.
  const arrived = (project, began) => {
    const w = watch.get(project);
    w.newest = w.tip === project.ledger ? w.tipAt : began;
    noteTip(project);
  };
  state.look = (list) => {
    for (const project of list) {
      const rested = !inView(project);
      watch.get(project).looked = now().getTime();
      if (!rested) continue;
      if (!project.remote) state.refresh(project);
      fetchLate(project);
    }
  };
  // The oldest shown backlog a newer one is known for, or whose remote has not answered yet: { ms, revision }, or null.
  state.oldBacklog = (list) => list
    .filter((p) => p.ledger && !p.error && (unfetched.get(p) || p.reading?.failed || watch.get(p).tip !== p.ledger))
    .map((p) => ({ ms: now().getTime() - (unfetched.get(p) || (p.reading?.failed && fetchedAt(p)) || watch.get(p).newest), revision: p.ledger.slice(0, 12) }))
    .filter(({ ms }) => ms > OLD_MS).sort((a, b) => b.ms - a.ms)[0] ?? null;
  state.refresh = (project) => {
    if (ended || state.starting.has(project)) return null;
    if (failedStart.has(project)) return start(project);
    if (unpinned.has(project)) {
      if (!refreshing.has(project)) refreshing.set(project, pinLate(project).finally(() => refreshing.delete(project)));
      return null; // no page waits for a remote that may never answer
    }
    if (project.error) return null;
    if (!refreshing.has(project)) {
      const warm = async (next) => { await warmViews(state, next); await Promise.all([read(next, listArgs(next)), read(next, allArgs(next))]); };
      const began = now().getTime();
      const run = refreshProject(project, { tipOf: seeTip, read: tracked, now: now().toISOString(), warm, idle: () => idle(state) })
        .then((ledger) => {
          if (!ledger || ended) return;
          arrived(project, began);
          say(`hb: ui: ${project.key} now reads ledger revision ${ledger.slice(0, 12)}`);
        }, () => {})
        .finally(() => refreshing.delete(project));
      refreshing.set(project, run);
    }
    return refreshing.get(project);
  };
  // DH-1578: each project's start report, in a child process of its own (reportRead), runs in the background; until it
  // answers, state.starting holds it. A failed one leaves its error on the project's views and the next refresh tries again.
  const failedStart = new Set();
  const start = (project) => {
    const reportOf = (p, args) => track(reportRead(p, args, { signal: reads.signal }));
    const warm = async (next) => { await warmViews(state, next); await Promise.all([read(next, listArgs(next)), read(next, allArgs(next))]); };
    const began = now().getTime();
    if (project.remote) watch.get(project).asked = began;
    const run = (project.ledger ? Promise.resolve() : firstReading(project)).then(() => startReport(project, { read: reportOf, now: now().toISOString(), warm, idle: () => idle(state) }))
      .then(() => { project.error = null; failedStart.delete(project); if (!ended) arrived(project, began); }, (e) => { project.error = e.message; failedStart.add(project); })
      .finally(() => state.starting.delete(project));
    state.starting.set(project, run);
    return run;
  };
  // DH-3116: pins a project that could not be read when the page started and reads it as the start does. Its script is
  // checked before anything else, and a backlog that was never fetched is fetched in a process of its own.
  const pinLate = async (project) => {
    try {
      if (!project.remote) {
        verifyScript(project);
        if (!ledgerTip(project)) {
          if (signIn.has(project)) return;
          if ((await ask(project))?.signIn) {
            signIn.add(project);
            throw new Error(`its remote asks for a sign-in; run hb --project ${printedArg(project.dir)} task list in a terminal and answer it there`);
          }
        }
      }
      if (ended) return;
      pin(project, { fetch: false });
      // The backlog arrived, so a sign-in its remote asked for was given.
      for (const kept of [unpinned, signIn]) kept.delete(project);
      start(project);
    } catch (e) { if (!ended) project.error = e.message; }
  };
  // DH-2982: asks the remote of a project for its newest backlog, one fetch at a time; DH-3081: the ticker asks at every
  // tick somebody looks at the project, as another computer writes there too. After a failure the page shows the last state
  // with its age, and the first one of a row is named in the terminal. The fetch has no terminal, so a remote that wants a
  // sign-in is left to the command that line names, and is asked again once another hb command has read it.
  const fetching = new Map();
  const fetchFailed = new Set();
  const signIn = new Set();
  // DH-3071: a project opened by its address is asked for again at every tick somebody looks at it: its backlog first,
  // which every page but Documents needs, then its recorded runs and its documents. What fails is named on its pages
  // (`reading`) and the last state stays.
  const ask = (project, beside) => track(fetchNewest(project, { signal: reads.signal, beside }));
  const firstReading = async (project) => {
    project.reading.code = (await ask(project)).code;
    pinProject(project);
    DOCUMENTS_VIEW.load(project);
  };
  const readStore = async (project) => {
    await state.starting.get(project);
    if (!project.ledger || ended) return;
    try { Object.assign(project.reading, { code: (await ask(project)).code, failed: null }); } catch (e) {
      // Runs and documents that were never read since this start wait for the backlog, so they failed with it.
      if (!ended) Object.assign(project.reading, { ...UNREAD, ...project.reading, failed: e.message });
      return;
    }
    unfetched.delete(project);
    await state.refresh(project);
    if (ended) return;
    Object.assign(project.reading, await ask(project, { code: project.reading.code }).catch((e) => ({ runs: e.message, documents: e.message })));
    if (!ended) DOCUMENTS_VIEW.load(project);
  };
  const newest = async (project) => {
    for (const kept of [unfetched, signIn, fetchFailed]) kept.delete(project);
    await state.starting.get(project);
    await state.refresh(project);
  };
  const lastFetched = (project) => { try { return fetchedAt(project); } catch { return 0; } };
  const fetchLate = (project) => {
    if (ended || !(project.remote || project.ledger)) return null;
    if (fetching.has(project)) return fetching.get(project);
    if (project.remote) {
      const reading = readStore(project).finally(() => fetching.delete(project));
      fetching.set(project, reading);
      return reading;
    }
    const last = lastFetched(project), missed = () => { if (!unfetched.has(project)) unfetched.set(project, last); };
    if (last > unfetched.get(project)) return newest(project);
    if (signIn.has(project)) return null;
    const run = track(fetchNewest(project, { signal: reads.signal })).then((got) => {
      if (!got?.signIn) return newest(project);
      missed();
      signIn.add(project);
      if (!ended) note(`hb: ui: ${project.key} shows the backlog fetched last, because its remote asks for a sign-in; run hb --project ${printedArg(project.dir)} task list in another terminal and answer it there, then this page shows the newest`);
      return undefined;
    }, (e) => {
      missed();
      if (ended || fetchFailed.has(project)) return;
      fetchFailed.add(project);
      note(`hb: ui: ${project.key} shows the backlog fetched last and asks again by itself: ${e.message.replace(AGAIN, '')}`);
    }).finally(() => fetching.delete(project));
    fetching.set(project, run);
    return run;
  };
  for (const project of projects) if (!project.error) start(project);
  let ticker = null;
  let updateTicker = null;
  const finish = async ({ keepConsoles = false } = {}) => {
    if (ended) return;
    ended = true;
    clearInterval(ticker);
    clearInterval(updateTicker);
    off();
    reads.abort();
    // A pending report may settle only when its worker exits.
    await endReaders(projects);
    await Promise.allSettled([...inflight, state.ownRuns.settled(), updateRuns.settled(), state.stepStates.settled()]);
    // Only a record this process wrote is removed: a later page for the same project has replaced it with its own pid.
    for (const file of pageRecords.splice(0)) {
      try { if (readJson(file, null)?.pid === process.pid) fs.rmSync(file, { force: true }); } catch { /* leave an unreadable record */ }
    }
    if (page) {
      const pageClosed = new Promise((resolve) => page.close(() => resolve()));
      page.closeAllConnections?.();
      await pageClosed;
    }
    const channels = [...started.splice(0), ...(keepConsoles ? [] : consoles.splice(0))];
    const closes = channels.map((child) => closed(child));
    for (const child of channels) await endImpl(child);
    await Promise.all(closes);
  };
  try {
    page = http.createServer(handler(state));
    await bindPage(page, port);
    state.pagePort = page.address().port;
    state.command = restartCommand({ named, remotes, port: state.pagePort, legacyConsole });
    // The start reads run in the background; a request for a view whose read is still running waits for that read.
    const warmed = Promise.all(projects.filter((p) => !p.error).map((p) => Promise.all([p.ledger && warmViews(state, p), state.starting.get(p), (p.remote || unfetched.has(p)) && fetchLate(p)])));
    ticker = setInterval(() => {
      for (const project of projects) {
        // A first reading that does not come is named, and goes on until its own limit.
        if (project.remote && !project.ledger && state.starting.has(project) && now().getTime() - watch.get(project).asked >= LATE_MS) project.error ??= LATE;
        if (inView(project)) fetchLate(project);
        if (inView(project) && !refreshing.has(project)) state.refresh(project);
        else noteTip(project);
      }
    }, refreshMs);
    ticker.unref();
    if (local.length) {
      updateTicker = setInterval(() => { updates.tick(local).catch(() => {}); }, updateMs);
      updateTicker.unref();
    }
    // One record per local project, written before the URL is announced so a session that reads the line right after
    // this start sees the page; a project whose state folder cannot be written stops the start.
    for (const project of local) {
      const file = pageRecordPath(project.dir);
      writeJson(file, { pid: process.pid, port: state.pagePort, project: project.dir, host: os.hostname(), startedAt: new Date().toISOString() });
      pageRecords.push(file);
    }
    if (local.length) {
      // The console follows the first local project's selected engine and home (DH-1152). One already running is found
      // and linked when it has the current guard (DH-3117); none is started here: the sidebar link's open route starts it (DH-1335).
      // DH-1696: a project whose runs use an Archon home of their own has its own console on that home; one per home.
      const base = archonBase({ ...process.env, ARCHON_HOME: archonHome });
      const pin = activeFacts(local[0].dir).pin;
      const consoleHome = legacyConsole ? base : engineHome(pin, { ...process.env, ARCHON_HOME: archonHome });
      const at = ({ address, port }) => `http://${address}:${port}/`;
      if (consoleHome !== base) note(`hb: the legacy console for ${base} is opened with: hb ui --legacy-console`);
      const byHome = new Map(), told = new Set();
      const consoleFor = async (project) => {
        const own = ownHome(project.dir, base);
        const home = own?.home ?? consoleHome;
        if (byHome.has(home)) return byHome.get(home);
        const owner = own ? project.dir : local[0].dir;
        const engine = own ? own.engine : legacyConsole ? LEGACY_ENGINE : pin;
        // A 0.14.0 console, however it was selected, is never read for live data; its health version is checked again per read.
        // DH-3162: the address is forgotten once its console has ended, so no page links a dead one and the next click starts
        // one. A console the page only linked is asked by its process, because a living one can miss an answer.
        let url = null, ended = () => false;
        const linked = (live) => { ended = () => gone(live.observation.configured.pid); return at(live); };
        const entry = { get url() { if (url && ended()) url = null; return url; }, legacy: own ? isLegacyEngine(own.engine) : legacyConsole || isLegacyEngine(pin) };
        byHome.set(home, entry);
        const probe = () => liveConsole(owner, { health, archonHome: home, legacyHome: base, note, told, check: consoleCheck });
        const reused = await probe();
        if (reused?.observation.restartRequired) note(uiLine(reused.observation));
        if (reused) url = linked(reused);
        // The console this page started, and since when its program files are known to be there.
        let launched = null, since = null;
        const there = () => { if (since === null && consoleThere(home, engine)) since = consoleClock(); return since !== null; };
        entry.target = openTarget({
          name: 'Archon console', started: consoles, note,
          current: () => entry.url,
          ready: (address) => { url = address; },
          found: async () => { const live = await probe(); return live && linked(live); },
          spawn: async () => {
            const port = await consolePort();
            const env = { ...(consoleEnv ?? archonEnv()), ARCHON_HOME: home };
            const child = consoleChild(owner, port, { spawnImpl: consoleSpawn, env, detached: DETACHED, engine });
            let over = false;
            child.once('exit', () => { over = true; });
            ended = () => over;
            launched = { port, address: consoleHost(env.HOST), pid: child.pid };
            since = null;
            return { address: at(launched), child };
          },
          answers: async () => {
            const { port, address, pid } = launched;
            const answer = await askConsole(port, { health, address, home });
            if (answer) return at({ port, address: answer.address });
            if (!there() || consoleClock() - since < CONSOLE_WAIT_MS) return null;
            // A further try has the whole time again. hb does not end the console: a person may have opened it by hand.
            since = null;
            const asked = consoleHosts(port, { address, home }).map((host) => at({ port, address: host })).join(' and ');
            throw Object.assign(new Error(`was started but does not answer: hb asked at ${asked} for ${CONSOLE_WAIT_MS / 1000} s. If HOST is set, it may name an address this computer cannot reach. hb leaves the console running, because a workflow run may be in progress in it; ${howToEnd(pid, port)}`), { silent: true });
          },
          download: () => (there() ? null : { size: CONSOLE_SIZE, sure: true }),
        });
        return entry;
      };
      const consoleOf = new Map();
      for (const project of local) consoleOf.set(project, await consoleFor(project));
      state.consoleOf = (project) => consoleOf.get(project);
      state.open.console = { name: 'Archon console', open: (key) => consoleOf.get(byKey.get(key) ?? local[0]).target.open() };
      // DH-1336: each project's Backlog.md board, on a scratch copy of its pinned ledger, starts from its sidebar link.
      state.open.board = boardTarget({ byKey, started, note, endImpl, spawnImpl: boardSpawn, probe: boardProbe, version: boardVersion, archive: boardArchive, tmp: boardTmp, waitMs: boardWaitMs });
    }
    if (stopping) { await finish(); return 0; }
    say(`hb: ui: http://127.0.0.1:${state.pagePort}/`);
    warmed.then(() => { if (!stopping && !ended) say('hb: ui start reads done; each view now answers from memory'); });
    const why = await stoppedPromise;
    if (why === 'stop') {
      // DH-1761: Turn off leaves a console the page started running, released so it does not keep `hb ui` alive.
      await finish({ keepConsoles: true });
      for (const child of consoles) child.unref();
      say('hb: ui: turned off from the page');
      return 0;
    }
    if (why !== 'restart') {
      await finish();
      return 0;
    }
    await finish({ keepConsoles: true });
    try {
      restart.execve(restart.execPath, restartArgs(restart, { named, remotes, port: state.pagePort, legacyConsole }), process.env);
    } catch (e) {
      note(`hb: ui: restart failed: ${remotes.length ? 'could not relaunch the dashboard' : e.message}; run: ${state.command}`);
      return 1;
    }
    return 0;
  } catch (e) {
    await finish();
    throw e;
  }
}
