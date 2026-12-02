// The hb ui page's project reading (DH-1278): each named project is resolved and refused by name before any server
// starts, and its ledger is read through that project's verified task script, pinned to one ledger revision.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runRoute } from './archon.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { MANIFEST_NAMES, STATE_DIRS, assertStoreSeparate, manifestPath, statePath } from './names.mjs';
import { readActive, verify } from './project.mjs';
import { readJson, userHome } from './util.mjs';

// DH-1024: a project's manifest may add entries to the page menu, each validated here before any server starts, so
// every URL the page names keeps the loopback root shape.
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
export function resolveProjects(named, cwd) {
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

// A project key is the manifest name made URL-safe and made unique when two projects share a name.
export function assignKeys(projects) {
  const used = new Set();
  for (const project of projects) {
    const base = project.name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    let key = base;
    let n = 2;
    while (used.has(key.toLowerCase())) key = `${base}-${n++}`;
    used.add(key.toLowerCase());
    project.key = key;
  }
}

const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

// The page runs each project's installed task script after verifying it against the active release, as bin/hb.mjs does.
const inStateScripts = (p) => STATE_DIRS.some((d) => p.includes(`${d}/bin/`) || p.includes(`${d}/rules/`));

export function verifyScript(project) {
  const drift = verify(project.dir).filter(inStateScripts);
  if (drift.length) throw new Error(`its task script differs from the active release: ${drift.join('; ')}`);
}

// One read-only task command, pinned to the project: it runs the project's verified script with HB_PROJECT set to the
// selected checkout (never inherited) and returns its JSON answer.
export function taskJson(project, args) {
  const script = statePath(project.dir, 'bin/task.mjs');
  const res = spawnSync(process.execPath, [script, ...args, '--json'], {
    cwd: project.dir, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28,
    env: { ...process.env, HB_PROJECT: project.dir, HB_ACTOR: '', HB_SESSION: '' },
  });
  if (res.status !== 0) throw new Error(lastLine(res.stderr || res.stdout) || `${args[0]} exited ${res.status}`);
  return JSON.parse(res.stdout);
}

// Refreshes the project's ledger and takes one pinned revision from `hb task report --json`; the views read that
// revision through the same verified script. The first project's engine and home still choose the console.
export function loadProject(project) {
  verifyScript(project);
  fetchLedger(project.dir, runRoute(project.dir));
  const report = taskJson(project, ['report']);
  if (!report?.ledger) throw new Error('its report named no ledger revision');
  project.ledger = report.ledger;
  Object.assign(project, splitWaiting(report.needsYou ?? []));
}

// DH-1318: the report's waiting items, split once for every view: `needsYou` holds what waits on a person (an item with
// no `person` flag, from an older task script, counts as one), `agentQueue` what waits on an agent.
export function splitWaiting(items) {
  return { needsYou: items.filter((i) => i.person !== false), agentQueue: items.filter((i) => i.person === false) };
}

// The native selected-project read: the same verified script, refresh and pinned revision the page uses.
export function readProject(project) {
  const one = { dir: project };
  loadProject(one);
  return { ledger: one.ledger, needsYou: one.needsYou, agentQueue: one.agentQueue };
}
