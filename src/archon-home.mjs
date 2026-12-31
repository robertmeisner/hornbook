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
// The file is replaced as a whole, so no other command reads half of it. Where that cannot be done (a folder without the
// right to write, a single file mounted into a container, another owner's file, a device) or would part a file from its
// second name (a hard link), the lines are added to its end. A full disk stops the setup and leaves the file as it was (DH-3177).
// shortcut: a line match, since hb has no YAML parser; upgrade if hb ever writes other keys into this file.
// shortcut: a replaced file loses its access list (ACL), which Node cannot read; add the lines to such a file if someone needs it.
const RETENTION_ENGINE = '0.18.0';
const DISK_FULL = ['ENOSPC', 'EDQUOT'];
export function keepRunRecords(home, version) {
  if (!version || compareVersions(version, RETENTION_ENGINE) < 0) return false;
  const file = path.join(home, 'config.yaml');
  const { stat, bytes, lines } = readConfig(file);
  if (!lines) return false;
  if (!stat || (stat.isFile() && !(stat.nlink > 1))) {
    try {
      placeWhole([{ file: linkTarget(file), bytes: Buffer.concat([bytes ?? Buffer.alloc(0), lines]), mode: stat && stat.mode & 0o777, owner: stat }]);
      return true;
    } catch (e) {
      if (DISK_FULL.includes(e.code)) throw cannotWrite(file, e);
    }
  }
  const now = readConfig(file); // a replacement can be done although it answered with an error
  if (!now.lines) return true;
  try { fs.appendFileSync(file, now.lines); } catch (e) {
    // Half a line would count as the owner's own setting from then on.
    if (DISK_FULL.includes(e.code)) {
      if (now.bytes) fs.truncateSync(file, now.bytes.length);
      else if (fs.existsSync(file)) fs.rmSync(linkTarget(file));
    }
    throw cannotWrite(file, e);
  }
  return true;
}
const cannotWrite = (file, e) => new Error(`cannot write Archon config ${file}: ${e.message}`, { cause: e });

// A home's config.yaml, neither `stat` nor `bytes` when it is missing, and the retention lines it lacks: null when it sets them.
function readConfig(file) {
  let stat;
  let bytes = null;
  try {
    stat = fs.statSync(file);
    if (stat.isFIFO()) throw new Error('it is a named pipe'); // reading one waits for ever
    bytes = fs.readFileSync(file);
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`cannot read Archon config ${file}: ${e.message}`);
  }
  const text = textOf(bytes);
  const lines = /^retention[ \t]*:/m.test(text) ? null : Buffer.from(`${text && !text.endsWith('\n') ? '\n' : ''}retention:\n  days: false\n`);
  return { stat, bytes, lines };
}

// The two files a person writes in an engine's home: a key, and Archon's own settings.
const PERSON_FILES = ['.env', 'config.yaml'];
// Far more than a person writes there, and little enough to read as one text.
const LARGEST_BYTES = 1024 * 1024;
// The bytes of one of these files, or null when it is missing. Its kind and size are looked at before its content, because
// reading a named pipe waits for ever. lstat, so a link that leads nowhere cannot be read and does not count as missing.
function readPersonFile(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error('it is not an ordinary file');
  if (stat.size > LARGEST_BYTES) throw new Error(`it is larger than ${LARGEST_BYTES} bytes`);
  return fs.readFileSync(file);
}

// Its text, without the byte order mark an editor may have put first.
const textOf = (bytes) => (bytes?.toString('utf8') ?? '').replace(/^\uFEFF/, '');

// The file a link leads to, so that a rename replaces that file and the link stays; it throws when that file is not there.
// The system's own answer, because Node's takes a `..` behind a linked folder off the name and so finds another file.
const linkTarget = (file) => (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.realpathSync.native(file) : file);

// Hb's own temporary copies: a name no person gives a file.
const copyName = (file, pid) => `${file}.hb-setup-${pid}.tmp`;
// A copy that cannot be removed stops nothing: the next setup tries again.
const dropCopy = (tmp) => { try { fs.rmSync(tmp, { force: true }); } catch { /* it stays */ } };
// Only on Windows does a refused rename pass by waiting (replaceFile); elsewhere it is a lasting one, such as a mounted file.
const place = process.platform === 'win32' ? replaceFile : (tmp, file) => fs.renameSync(tmp, file);

// Puts whole files in place: none counts before all are written, and a failure removes the temporary copies.
function placeWhole(files) {
  const copies = files.map((f) => ({ ...f, tmp: copyName(f.file, process.pid) }));
  try {
    for (const { tmp, bytes, mode, owner } of copies) {
      fs.writeFileSync(tmp, bytes, { mode });
      if (owner) fs.chownSync(tmp, owner.uid, owner.gid);
      if (mode !== undefined) fs.chmodSync(tmp, mode); // the process's own mask may have taken rights away
    }
    for (const { tmp, file } of copies) place(tmp, file);
  } catch (e) {
    for (const { tmp } of copies) dropCopy(tmp);
    throw e;
  }
}

// Removes the temporary copies that a killed setup left in a home, or beside the file a linked config.yaml leads to. `gone`
// tells whether a process has ended.
// shortcut: a process of another container that shares the home looks ended here; record its name space if two ever set up one home at once.
export function dropCopies(home, gone) {
  const files = PERSON_FILES.map((name) => path.join(home, name));
  try { files.push(linkTarget(files[1])); } catch { /* it leads to no file, so no copy is beside one */ }
  for (const file of new Set(files)) {
    let names;
    try { names = fs.readdirSync(path.dirname(file)); } catch { continue; }
    for (const name of names) {
      const pid = /\.hb-setup-(\d+)\.tmp$/.exec(name)?.[1];
      if (pid && name === copyName(path.basename(file), pid) && gone(Number(pid))) dropCopy(path.join(path.dirname(file), name));
    }
  }
}

// What a person set in one of these files: its lines without blank ones, comments and the lines keepRunRecords writes.
const settingsOf = (bytes) => textOf(bytes).replace(/^retention:\r?\n  days: false\r?$/m, '').split(/\r?\n/).filter((line) => !/^\s*(?:#|$)/.test(line)).join('\n');

// Whether a version was set up on this computer (DH-3177): its home holds a provider receipt or one of the person's files. A
// home alone proves nothing, because an engine makes one also to read runs. The legacy base may belong to an Archon used
// without hb, so only a receipt of that version counts there. What hb cannot tell counts as set up, so nobody's key is passed
// over without a word: a home it may not enter, a link that leads nowhere, a damaged receipt.
export function setUpHere(version) {
  const home = engineHome(version);
  const entry = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
  try {
    if (entry(home)) fs.statSync(home); // throws for a link that leads nowhere
    const receipts = providerReceipts(home);
    if (isLegacyEngine(version)) return receipts.some((r) => r.tag === engineTag(LEGACY_ENGINE));
    return receipts.length > 0 || PERSON_FILES.some((name) => entry(path.join(home, name)));
  } catch { return true; }
}

// The newest version older than `version` that was set up on this computer.
function newestOlder(version) {
  let names;
  try { names = fs.readdirSync(path.join(archonBase(), ENGINE_DIR)); } catch { return null; }
  return names.filter((name) => /^\d+\.\d+\.\d+$/.test(name) && compareVersions(name, version) < 0 && setUpHere(name))
    .sort((a, b) => compareVersions(b, a))[0] ?? null;
}

// Every engine has a home of its own, so a key or setting of the person would stop counting at an update (DH-3169). The
// first setup of a home, while it has no provider, takes over what it lacks of these files from the home of the last engine
// the project used on this computer (`before`), also when that holds neither; a newer engine's or the legacy base gives
// nothing, so no key of another project comes in (DH-3172). Only when the project names no such engine it is the home of
// the newest older engine that was set up here. A home in use gets nothing later: a key would change which account pays.
// Both files are read before anything is written, so one that cannot be read stops the setup and the same command tries it
// again. Returns the names and the old home, never a content. The legacy base may belong to an Archon used without hb and is
// left alone.
export function takeOverSettings(home, version, before = null) {
  if (isLegacyEngine(version) || providerReceipts(home).length) return null;
  if (before && (isLegacyEngine(before) || compareVersions(before, version) > 0)) return null;
  const used = before ?? newestOlder(version);
  if (!used) return null;
  const from = engineHome(used);
  const files = [];
  for (const name of PERSON_FILES) {
    if (fs.lstatSync(path.join(home, name), { throwIfNoEntry: false })) continue;
    const file = path.join(from, name);
    let bytes;
    try {
      fs.statSync(from); // a home that is a link and leads nowhere is not one without these files
      bytes = readPersonFile(file);
    } catch (e) {
      throw new Error(`cannot read ${file}, which hb takes over into the new engine folder ${home}: ${e.message}. Nothing was changed there; make the file readable, or move it away if you no longer need it, then run the same command again`, { cause: e });
    }
    if (settingsOf(bytes)) files.push({ name, file: path.join(home, name), bytes, mode: 0o600 });
  }
  if (!files.length) return null;
  fs.mkdirSync(home, { recursive: true });
  placeWhole(files);
  return { from, names: files.map((f) => f.name) };
}

// What a person is told when their project moves from engine `before` to `version`: one line for each of the two files whose
// settings differ between the homes, or that cannot be compared. It names files, never a value or a variable, copies
// nothing and never throws.
export function differingSettings(before, version) {
  const homes = [engineHome(before), engineHome(version)];
  return PERSON_FILES.flatMap((name) => {
    const files = homes.map((home) => path.join(home, name));
    const counts = `Your project moved from Archon ${before} to ${version}, so the new folder counts from now on`;
    const found = [];
    for (const file of files) {
      try { found.push(readPersonFile(file)); } catch (e) { return [`hb: could not compare ${files[0]} with ${files[1]}: cannot read ${file} (${e.message}). ${counts}`]; }
    }
    if (settingsOf(found[0]) === settingsOf(found[1])) return [];
    const missing = found[0] ? found[1] ? '' : ' (the new one is missing)' : ' (the old one is missing)';
    return [`hb: ${files[0]} and ${files[1]} differ${missing}. ${counts}; check the new file before the next run`];
  });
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
