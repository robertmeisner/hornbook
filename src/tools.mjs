import fs from 'node:fs';
import path from 'node:path';
import { baseManifestPath } from './names.mjs';
import { bareFileName, exists, readJson, run, sha256, storeDir } from './util.mjs';
import { builderRoot } from './identity.mjs';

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

// The RTK a release pins, or undefined. The build records a disabled tool in release.tools too, so a disabled rtk
// component counts as pinning none.
export const pinnedRtk = (release) => (release?.components?.rtk?.enabled === false ? undefined : release?.tools?.rtk);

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
    const res = await fetch(url, { method: 'HEAD' });
    const length = res.ok ? Number(res.headers?.get?.('content-length')) : NaN;
    return Number.isInteger(length) && length > 0 ? length : null;
  } catch { return null; }
}

// Downloads go to a shared versioned store; PATH and global tools are left alone.
export async function installTool(name, tool) {
  const { asset, url, dir } = toolDownload(name, tool);
  if (toolInstalled(name, tool)) return toolPath(name, tool);
  fs.mkdirSync(dir, { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha256(bytes) !== asset.sha256) throw new Error(`${name}: checksum mismatch for ${asset.name}`);
  const file = path.join(dir, asset.name);
  fs.writeFileSync(file, bytes);
  if (/\.(zip|tar\.gz)$/.test(asset.name)) {
    // Git for Windows puts a GNU tar on PATH that cannot read zip files.
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    // shortcut: link entries are not checked against their targets; the archive is checksum-verified, so that is a follow-up.
    const bad = run(tar, ['-tf', asset.name], { cwd: dir }).stdout.split(/\r?\n/).find(leavesFolder);
    if (bad !== undefined) {
      fs.rmSync(file);
      throw new Error(`${name}: ${asset.name} holds the entry "${bad}", which leaves the install folder; nothing was extracted`);
    }
    run(tar, ['-xf', asset.name], { cwd: dir });
    fs.rmSync(file);
  }
  const bin = toolPath(name, tool);
  if (!exists(bin)) throw new Error(`${name}: ${bin} missing after unpack`);
  fs.chmodSync(bin, 0o755);
  return bin;
}
