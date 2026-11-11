import fs from 'node:fs';
import path from 'node:path';
import { exists, run, sha256, storeDir } from './util.mjs';

const platform = () => `${process.platform}-${process.arch}`;

export function toolPath(name, tool, env = process.env) {
  return path.join(storeDir(env), 'tools', name, tool.version, tool.bin[platform()] ?? '');
}

export const toolInstalled = (name, tool, env = process.env) => Boolean(tool.bin[platform()]) && exists(toolPath(name, tool, env));

// What a download needs on this machine: the pinned asset, its release URL and the store folder it unpacks into.
// The folder is the one installTool writes to, so an announcement names the real destination.
export function toolDownload(name, tool) {
  const asset = tool.assets[platform()];
  if (!asset) throw new Error(`${name} has no pinned asset for ${platform()}`);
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
    run(tar, ['-xf', asset.name], { cwd: dir });
    fs.rmSync(file);
  }
  const bin = toolPath(name, tool);
  if (!exists(bin)) throw new Error(`${name}: ${bin} missing after unpack`);
  fs.chmodSync(bin, 0o755);
  return bin;
}
