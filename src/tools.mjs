import fs from 'node:fs';
import path from 'node:path';
import { baseManifestPath, LOCK_NAMES } from './names.mjs';
import { bareFileName, exists, git, readJson, replaceFile, run, sha256, storeDir } from './util.mjs';
import { boundHome, engineHome, engineTag, matchesProviderReceipt, planProviderRegistration, providerReceipts } from './archon-home.mjs';
import { providerProfileFacts } from './models.mjs';
import { builderRoot, compareVersions } from './identity.mjs';
import { releasePath } from './project.mjs';
import { proxyFetch, requestFailure } from './proxy.mjs';

const platform = () => `${process.platform}-${process.arch}`;
export const hostPlatform = platform;

// The platforms every given tool has a pinned asset for, in the order of the first tool's assets. Tools are pinned
// entries (`assets` keyed by platform); no tools constrain nothing, so the list is empty and nothing is refused.
export const supportedPlatforms = (tools) => {
  const keys = Object.values(tools).map((t) => Object.keys(t.assets ?? {}));
  return keys.length ? keys[0].filter((p) => keys.every((k) => k.includes(p))) : [];
};

// The tools a project with no release yet will pin: the builder's own default profile.
export const builderTools = () => {
  const profile = readJson(baseManifestPath(path.join(builderRoot, 'profiles/default')));
  return Object.fromEntries(Object.entries(profile.components).filter(([, c]) => c.kind === 'tool'));
};

export const platformLine = (supported) => `Supported platforms: ${supported.join(', ')}`;

// Throws one refusal, the same text for init, apply and doctor, when the pinned tools lack this machine's platform.
export const platformRefusal = (tools, current = platform()) => {
  const supported = supportedPlatforms(tools);
  return !supported.length || supported.includes(current) ? null
    : `hb does not support this platform: ${current}. Supported platforms: ${supported.join(', ')} (the platforms the pinned tools, ${Object.keys(tools).join(' and ')}, have a download for). Options: use a machine, VM or container of a supported platform (for example a linux/amd64 container), or ask for ${current} to be pinned.`;
};

export function assertPlatform(tools, current = platform()) {
  const text = platformRefusal(tools, current);
  if (text) throw new Error(text);
}

// A tool's executable path inside its version folder: one file name, or one wrapper folder plus a file name (Pi's Unix
// archives unpack into pi/). The manifest check and the release check both use this one rule.
export const toolBinPath = (bin) => typeof bin === 'string' && bin.split('/').length <= 2 && bin.split('/').every(bareFileName);

// An archive entry that is absolute, names a drive or climbs with `..` would unpack outside the install folder.
const leavesFolder = (entry) => /^[\\/]/.test(entry) || /^[A-Za-z]:/.test(entry) || entry.split(/[\\/]/).includes('..');

export function toolPath(name, tool, env = process.env) {
  return path.join(storeDir(env), 'tools', name, tool.version, tool.bin[platform()] ?? '');
}

export const toolInstalled = (name, tool, env = process.env) => Boolean(tool.bin[platform()]) && exists(toolPath(name, tool, env));

// The RTK or Archon a release pins, or undefined. The build records a disabled tool in release.tools too, so a disabled
// component counts as pinning none.
const pinned = (release, name) => (release?.components?.[name]?.enabled === false ? undefined : release?.tools?.[name]);
export const pinnedRtk = (release) => pinned(release, 'rtk');
export const pinnedArchon = (release) => pinned(release, 'archon');

// The [name, tool] pairs of a release's tools whose component is enabled: a disabled tool is never downloaded.
export const enabledTools = (release) => Object.entries(release?.tools ?? {}).filter(([name]) => release.components?.[name]?.enabled !== false);

// What a download needs on this machine: the pinned asset, its release URL and the store folder it unpacks into.
// The folder is the one installTool writes to, so an announcement names the real destination.
export function toolDownload(name, tool) {
  const asset = tool.assets[platform()];
  if (!asset) throw new Error(`${name} has no pinned asset for ${platform()}`);
  // The name comes from the lock and is joined into the release URL and the tool folder, so a hand-made lock must not
  // escape either: check it before a URL or store path is built.
  if (!bareFileName(asset.name)) throw new Error(`${name} ${platform()}: the lock's asset name "${asset.name}" is not a bare file name; run hb update to rewrite the lock`);
  return { asset, url: `https://github.com/${tool.repo}/releases/download/${tool.tag}/${asset.name}`, dir: path.join(storeDir(), 'tools', name, tool.version) };
}

// The expected size is asked of the source with HEAD. A failed or size-less answer is unknown, never a guess.
export async function toolSize(url) {
  try {
    const res = await proxyFetch(url, { method: 'HEAD' });
    const length = res.ok ? Number(res.headers?.get?.('content-length')) : NaN;
    return Number.isInteger(length) && length > 0 ? length : null;
  } catch { return null; }
}

// One line per tool about to be downloaded, said before the first byte is fetched; an installed tool says nothing.
export async function announceDownloads(tools, announce, size = toolSize) {
  for (const [name, tool] of tools.filter(([n, t]) => !toolInstalled(n, t))) {
    const { asset, url, dir } = toolDownload(name, tool);
    const bytes = await size(url);
    announce(`hb: fetching ${name} ${tool.version}: ${asset.name}, ${bytes === null ? 'size unknown' : `${bytes} bytes`}, from ${url} to ${dir}`);
  }
}

// The pin file at a git ref, or null when the ref holds none or it does not parse.
export function lockAt(project, ref) {
  for (const name of LOCK_NAMES) {
    const r = git(project, 'show', `${ref}:${name}`);
    if (!r.ok) continue;
    try { return JSON.parse(r.stdout); } catch { return null; }
  }
  return null;
}

// The release's enabled tools as a lock pins them: the release's entry (its bin and repo, which the lock does not hold)
// with the lock's version, tag and assets. A tool the lock does not pin is left out.
export const lockedTools = (release, lock) => enabledTools(release).flatMap(([name, tool]) => {
  const c = lock?.components?.[name];
  if (c?.kind === 'tool' && c.version && !bareFileName(c.version)) throw new Error(`invalid ${name} version in lock`);
  return c?.kind === 'tool' && c.version ? [[name, { ...tool, version: c.version, tag: c.tag, assets: c.assets }]] : [];
});

export function providerPlan(project, release, version) {
  // The union of the conventional render's providers and every allowed profile's required providers (DH-1169), deduplicated
  // after the bundle is verified against its hashed authority.
  const profiles = release.providerProfiles ? providerProfileFacts(release, releasePath(project, release.id), {}) : null;
  const profiled = (profiles?.profiles ?? []).flatMap((profile) => profile.providers ?? []);
  const configured = [...new Set([...(release.archon?.providers ?? (release.archon?.provider ? [release.archon.provider] : [])), ...profiled])];
  return planProviderRegistration({ home: engineHome(version), version, configured });
}

// Every provider the release can run on: its default and configured providers plus each provider its step mapping and
// its checked provider profiles name, so a provider a workflow's steps use is seeded even when archon.providers does not
// list it. `profiles` is the verified bundle (providerProfileFacts), never an unchecked copy.
export function releaseProviders(release, profiles = release.providerProfiles) {
  const archon = release.archon ?? {};
  const mapped = Object.values(archon.models ?? {}).flatMap((nodes) => Object.values(nodes ?? {}).map((pick) => pick?.provider));
  const profiled = (profiles?.profiles ?? []).flatMap((profile) => profile.providers ?? []);
  return [...new Set([...(archon.providers ?? []), archon.provider, ...mapped, ...profiled].filter((id) => typeof id === 'string' && id))];
}

// The providers a launch on this release runs on that the engine home it uses holds no receipt for (issue #232), with
// the one message preflight, launch and doctor print, or null. Nothing is registered here; hb tools does that.
export function providerGap(project, release, env = process.env) {
  const tool = release?.tools?.archon;
  if (!tool || release.components?.archon?.enabled === false || !toolInstalled('archon', tool, env)) return null;
  // Legacy pins before receipt preflight and non-versioned stand-ins stay exempt.
  if (!/^\d+\.\d+\.\d+/.test(tool.version) || compareVersions(tool.version, '0.19.0') < 0) return null;
  // The verified profile bundle, as validate seeds; an unverifiable one is refused by the profile check, so it adds none here.
  let profiles = null;
  try { profiles = release.providerProfiles ? providerProfileFacts(release, releasePath(project, release.id), {}) : null; } catch { /* refused elsewhere */ }
  const home = boundHome(env) ?? engineHome(tool.version, env);
  const held = new Set(providerReceipts(home).filter((r) => matchesProviderReceipt(r, tool.version)).map((r) => r.id));
  const missing = releaseProviders(release, profiles).filter((id) => !held.has(id));
  return missing.length ? { home, missing, message: providerGapMessage(home, missing, tool.version) } : null;
}

const providerGapMessage = (home, missing, version) =>
  `providers: the Archon home ${home} holds no ${engineTag(version)} provider for ${missing.join(', ')}, which this release runs on; register them with: hb tools`;

export function toolReady(project, release, name, tool) {
  if (!toolInstalled(name, tool)) return false;
  if (name !== 'archon') return true;
  const plan = providerPlan(project, release, tool.version);
  return !plan.refuse && !plan.add.length;
}

// The tool pins a task's own change moves to a version this machine lacks (DH-1901): the lock at `head` pins a version
// the lock at the merge base of `target` and `head` does not, nor the lock at `target`, so a branch whose lock differs
// only because the target moved waits for nothing. A missing lock or merge base gives no wait. Landing never downloads.
export function toolWaits(project, { target, head, release }) {
  const base = release && target && head ? git(project, 'merge-base', target, head) : { ok: false };
  if (!base.ok) return [];
  const [atBase, atHead, atTarget] = [base.stdout.trim(), head, target].map((ref) => lockAt(project, ref));
  if (!atBase || !atHead || !atTarget) return [];
  const pinned = (lock, name) => lock.components?.[name]?.version;
  return lockedTools(release, atHead)
    .filter(([name, tool]) => tool.version !== pinned(atBase, name) && tool.version !== pinned(atTarget, name))
    .filter(([name, tool]) => !toolReady(project, release, name, tool))
    .map(([tool, entry]) => ({ tool, version: entry.version, ref: head, entry }));
}
// The one wording of a wait, for lane prep, hornbook-integrate and the pump.
export const toolWaitLine = (w) => w.tool === 'archon' && toolInstalled(w.tool, w.entry)
  ? `its change pins archon ${w.version}, whose providers are not ready; once its download is approved, hb tools --ref ${w.ref} prepares them`
  : `its change pins ${w.tool} ${w.version}, which is not installed on this machine; once its download is approved, hb tools --ref ${w.ref} downloads it`;

// hb tools --ref: each enabled tool version the lock at `ref` pins and this machine lacks, downloaded into the same store
// with the same checksum check. Prepare providers only for a different engine. Nothing is activated. { name: path }.
export async function installRefTools(project, ref, { release, exec, announce = (line) => console.error(line), size = toolSize }) {
  if (typeof ref !== 'string' || !ref || ref.startsWith('-')) throw new Error(`--ref needs a git ref, not ${JSON.stringify(ref)}`);
  const lock = lockAt(project, ref);
  if (!lock) throw new Error(`${ref} holds no readable ${LOCK_NAMES.join(' or ')}; nothing was downloaded`);
  const tools = lockedTools(release, lock);
  await announceDownloads(tools, announce, size);
  const done = {};
  for (const [name, tool] of tools) done[name] = await installTool(name, tool);
  const version = lock.components?.archon?.version;
  if (done.archon && version !== release.tools.archon.version) {
    const { registerProviders } = await import('./archon.mjs');
    registerProviders(project, release, version, done.archon, exec, () => {}, announce);
  }
  return done;
}

// hb upgrade: the tools a built release pins and this machine lacks, announced and then downloaded into the same store.
// A failure names the tool and its version, which a checksum or unpack error alone does not; upgrade adds what to run.
export async function installMissing(release) {
  const tools = enabledTools(release).filter(([name, tool]) => !toolInstalled(name, tool));
  await announceDownloads(tools, (line) => console.error(line));
  for (const [name, tool] of tools) {
    try { await installTool(name, tool, ''); }
    catch (err) { throw new Error(`could not install ${name} ${tool.version}: ${err.message}`, { cause: err }); }
  }
}

// The asset's bytes. An attempt that throws (a dropped or refused connection, or one that breaks off while the bytes
// arrive) is made once more after a second; an HTTP error answer is not. A failure names the tool, version, URL and
// cause, and `again` says what finishes the job.
async function download(name, tool, url, again) {
  const attempt = async () => {
    const res = await proxyFetch(url);
    return res.ok ? { bytes: Buffer.from(await res.arrayBuffer()) } : { refused: new Error(`HTTP ${res.status}`) };
  };
  const failed = (err) => new Error(`could not download ${name} ${tool.version} from ${url}: ${requestFailure(err)}; nothing of ${name} was installed${again}`);
  let got;
  try {
    got = await attempt().catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return attempt();
    });
  } catch (err) {
    throw failed(err);
  }
  if (got.refused) throw failed(got.refused);
  return got.bytes;
}

// A working folder of an installation lies beside the tools' own folders, where nothing takes it for a version.
const WORKING = '.installing-';
const WORKING_KEPT_MS = 24 * 60 * 60 * 1000;

// One that cannot be removed now must not hide how the installation ended; a later one removes it.
const removeWorking = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* see above */ } };

// What a killed process left. A younger folder can belong to an installation that still goes on.
function removeOldWorking(tools) {
  for (const name of fs.readdirSync(tools).filter((n) => n.startsWith(WORKING))) {
    const dir = path.join(tools, name);
    try { if (Date.now() - fs.statSync(dir).mtimeMs > WORKING_KEPT_MS) removeWorking(dir); } catch { /* its own hb removes it now */ }
  }
}

// Renames the finished folder `made` into the place of the version, unless another hb was faster: a folder that holds a
// program is not empty, so no rename replaces it. `aside` is a free path in the working folder.
function putInPlace(name, tool, made, dir, aside) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    try { return fs.renameSync(made, dir); } catch { if (toolInstalled(name, tool)) return; }
    // A version folder without the program is in the way, or Windows holds a new file for a moment.
    try { fs.renameSync(dir, aside); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    // Another hb can finish just before that move; then its folder goes back.
    replaceFile(exists(path.join(aside, tool.bin[platform()] ?? '')) ? aside : made, dir);
  } catch (e) { if (!toolInstalled(name, tool)) throw e; }
}

// Downloads go to a shared versioned store; PATH and global tools are left alone. The program is made ready in a working
// folder and appears in its place by one rename, so a failure or a kill never leaves half of it there.
export async function installTool(name, tool, again = '; run hb tools again, it downloads only what is missing') {
  const { asset, url, dir } = toolDownload(name, tool);
  const bin = toolPath(name, tool);
  if (toolInstalled(name, tool)) return bin;
  const bytes = await download(name, tool, url, again);
  if (sha256(bytes) !== asset.sha256) throw new Error(`${name}: checksum mismatch for ${asset.name}`);
  const tools = path.join(storeDir(), 'tools');
  fs.mkdirSync(tools, { recursive: true });
  removeOldWorking(tools);
  const working = fs.mkdtempSync(path.join(tools, WORKING));
  try {
    // A folder of its own inside: mkdtemp's is private to the user, and an archive can set the time of the one it unpacks into.
    const made = path.join(working, 'new');
    fs.mkdirSync(made);
    fs.writeFileSync(path.join(made, asset.name), bytes);
    if (/\.(zip|tar\.gz)$/.test(asset.name)) unpack(name, asset.name, made);
    const program = path.join(made, tool.bin[platform()] ?? '');
    if (!exists(program)) throw new Error(`${name}: ${bin} missing after unpack`);
    fs.chmodSync(program, 0o755);
    putInPlace(name, tool, made, dir, path.join(working, 'old'));
  } finally { removeWorking(working); }
  return bin;
}

function unpack(name, archive, dir) {
  // Git for Windows puts a GNU tar on PATH that cannot read zip files.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  // shortcut: link entries are not checked against their targets; the archive is checksum-verified, so that is a follow-up.
  const bad = run(tar, ['-tf', archive], { cwd: dir }).stdout.split(/\r?\n/).find(leavesFolder);
  if (bad !== undefined) throw new Error(`${name}: ${archive} holds the entry "${bad}", which leaves the install folder; nothing was extracted`);
  run(tar, ['-xf', archive], { cwd: dir });
  fs.rmSync(path.join(dir, archive));
}
