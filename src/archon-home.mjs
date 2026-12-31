// Which Archon home a pinned engine uses (DH-1152). Archon keeps its provider receipts, executables and run database
// under ARCHON_HOME. The baseline engine 0.14.0 keeps the effective base so existing runs and projects stay where they
// are; every other engine gets its own versioned folder under that base, so one project's upgrade never changes the
// providers, executables or records another engine and another project use.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { operatorCli } from './archon-cli.mjs';
import { compareVersions } from './identity.mjs';
import { readJson, replaceFile } from './util.mjs';

export const ENGINE_DIR = 'hornbook-engines';
// The engine this transition keeps in the existing base; older releases were built for it.
export const LEGACY_ENGINE = '0.14.0';
// The providers maintained for this transition. A receipt of one of these, for the selected tag, is reused.
export const MAINTAINED_PROVIDERS = ['claude', 'codex', 'pi'];
// Where Archon records an installed provider receipt inside a home.
export const PROVIDER_RECEIPTS = ['plugins', 'installed', 'coleam00', 'Archon', 'plugins'];

const route = new AsyncLocalStorage();

// The effective base: the caller's ARCHON_HOME, else the person's Archon home. An environment hb set for a run on
// another engine holds that engine's home (a nested hb call or a step environment), so the base is derived from it:
// the other engines' homes and the legacy store are still found, and the engine home is never mistaken for the base.
export function archonBase(env = process.env) {
  const home = env.ARCHON_HOME || path.join(os.homedir(), '.archon');
  const parent = path.dirname(home);
  return path.basename(parent) === ENGINE_DIR ? path.dirname(parent) : home;
}

export const isLegacyEngine = (version) => !version || version === LEGACY_ENGINE;

// The home a pinned engine uses inside a base. A caller's scratch base keeps both stores isolated, and an environment
// that already holds this engine's home resolves to the same folder, so the home is applied once.
export function engineHome(version, env = process.env) {
  const base = archonBase(env);
  return isLegacyEngine(version) ? base : path.join(base, ENGINE_DIR, version);
}

// The home a read is bound to. A run's owning route wins over the selected engine's home.
export const boundEngine = () => route.getStore() ?? null;
export const boundHome = (env = process.env) => route.getStore()?.home ?? null;
export const boundBin = () => route.getStore()?.bin ?? null;

// Runs fn with every Archon read and write it makes routed to one engine home and binary. Nested hb calls keep the
// caller's base in ARCHON_HOME, so routing is applied once.
export function withArchonHome(context, fn) {
  return route.run(context, fn);
}

// The engine homes a project may hold. The legacy base is always known; a versioned folder counts once it exists,
// because a folder that was never created holds no rows.
export function engineHomes(env = process.env) {
  const base = archonBase(env);
  const homes = [{ home: base, version: LEGACY_ENGINE }];
  let names;
  try { names = fs.readdirSync(path.join(base, ENGINE_DIR)); } catch { return homes; }
  for (const name of names.sort()) {
    const home = path.join(base, ENGINE_DIR, name);
    try { if (fs.statSync(home).isDirectory()) homes.push({ home, version: name }); } catch { /* vanished while read */ }
  }
  return homes;
}

export const engineTag = (version) => `v${version}`;

// From Archon 0.18.0 an ended run's files are deleted after 14 days unless the home's config.yaml turns retention off,
// and hb reads them for run pages, costs, metrics and evidence (DH-1802). So a 0.18.0 or later home gets
// `retention.days: false`, and a home whose config.yaml already sets a top-level `retention:` keeps its owner's choice.
// shortcut: a line match, since hb has no YAML parser; upgrade if hb ever writes other keys into this file.
const RETENTION_ENGINE = '0.18.0';
export function keepRunRecords(home, version) {
  if (!version || compareVersions(version, RETENTION_ENGINE) < 0) return false;
  const file = path.join(home, 'config.yaml');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`cannot read Archon config ${file}: ${e.message}`);
  }
  if (/^retention[ \t]*:/m.test(text)) return false;
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}retention:\n  days: false\n`);
  return true;
}

// The two files a person writes in an engine's home: a key, and Archon's own settings.
const PERSON_FILES = ['.env', 'config.yaml'];
// Whether a file holds more than comments and the lines keepRunRecords writes.
const holdsSettings = (text) => text.replace(/^retention:\r?\n  days: false\r?$/m, '').split('\n').some((line) => !/^\s*(?:#|$)/.test(line));

// Every engine has a home of its own, so a key or setting of the person would stop counting at an update (DH-3169). The
// first setup of a home, while it has no provider, takes over what it lacks of these files from the newest older
// engine's home. A home in use gets nothing later: a key would change which account pays. Both files are read before
// anything is written, so one that cannot be read stops the setup and the same command tries it again. Returns the
// names and the old home, never a content. The legacy base may belong to an Archon used without hb and is left alone.
export function takeOverSettings(home, version) {
  if (isLegacyEngine(version) || providerReceipts(home).length) return null;
  const from = engineHomes()
    .filter((h) => path.basename(path.dirname(h.home)) === ENGINE_DIR && /^\d+\.\d+\.\d+$/.test(h.version) && compareVersions(h.version, version) < 0)
    .sort((a, b) => compareVersions(b.version, a.version))[0]?.home;
  if (!from) return null;
  // lstat, so a link that leads nowhere is a file that cannot be read and not a missing one.
  const there = (dir, name) => !!fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
  const files = [];
  for (const name of PERSON_FILES) {
    if (there(home, name) || !there(from, name)) continue;
    const file = path.join(from, name);
    let bytes;
    try { bytes = fs.readFileSync(file); } catch (e) {
      throw new Error(`cannot read ${file}, which hb takes over into the new engine folder ${home}: ${e.message}. Nothing was changed there; make the file readable, or move it away if you no longer need it, then run the same command again`, { cause: e });
    }
    if (holdsSettings(bytes.toString('utf8'))) files.push({ name, bytes });
  }
  if (!files.length) return null;
  fs.mkdirSync(home, { recursive: true });
  for (const { name, bytes } of files) {
    // Renamed into place, so a setup that is cut off never leaves half a key that counts as the new home's own file.
    const tmp = path.join(home, `${name}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, bytes, { mode: 0o600 });
    replaceFile(tmp, path.join(home, name));
  }
  return { from, names: files.map((f) => f.name) };
}

// The provider receipts a home holds, with the fields delivery and registration read. An unreadable home has none.
export function providerReceipts(home) {
  const dir = path.join(home, ...PROVIDER_RECEIPTS);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    const receipt = readJson(path.join(dir, name, 'receipt.json'), null);
    if (!receipt || typeof receipt !== 'object') continue;
    const id = receipt.descriptor?.id ?? (String(receipt.manifest?.name ?? '').replace(/^provider-/, '') || null);
    if (!id) continue;
    out.push({
      id, home,
      tag: receipt.tag ?? null,
      protocol: receipt.descriptor?.protocol ?? null,
      executable: typeof receipt.manifest?.executable === 'string' ? path.join(dir, name, receipt.manifest.executable) : null,
      receipt: path.join(dir, name, 'receipt.json'),
    });
  }
  return out;
}

export const matchesProviderReceipt = (receipt, version) =>
  receipt?.tag === engineTag(version) && (!operatorCli(version) || receipt.protocol === 8);

const inside = (file, dir) => {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// What `hb apply`, `hb sync` and `hb tools` register in the selected home: the release's configured providers plus the
// maintained ones this transition carries. A receipt for the selected tag is reused, including after a rollback. A
// maintained provider may replace an older receipt only inside the selected home; a community provider is left alone
// and a destination that would move or mix it is refused before anything is written.
export function planProviderRegistration({ home, version, configured = [], maintained = MAINTAINED_PROVIDERS }) {
  const wanted = [...new Set([...configured, ...maintained].filter(Boolean))];
  const receipts = providerReceipts(home);
  const byProvider = new Map(receipts.map((r) => [r.id, r]));
  const add = [];
  for (const provider of wanted) {
    const receipt = byProvider.get(provider);
    if (receipt?.executable && !inside(receipt.executable, home)) {
      return { add: [], refuse: `provider ${provider}'s receipt in ${home} names ${receipt.executable}, outside that home; the destination is ambiguous, so hb does not register over it` };
    }
    if (matchesProviderReceipt(receipt, version)) continue;
    if (receipt && !maintained.includes(provider)) {
      // A community provider already registered for this engine is left as it is; an older one is never replaced here.
      return { add: [], refuse: `provider ${provider} in ${home} is not one of the maintained providers (${maintained.join(', ')}); hb leaves a community provider in its own home and does not replace it` };
    }
    add.push(provider);
  }
  const community = receipts.filter((r) => !wanted.includes(r.id)).map((r) => r.id);
  return { add, reused: receipts.filter((r) => wanted.includes(r.id)).map((r) => r.id), community };
}
