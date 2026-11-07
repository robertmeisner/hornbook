import fs from 'node:fs';
import path from 'node:path';
import { exists, run, sha256, storeDir } from './util.mjs';

const platform = () => `${process.platform}-${process.arch}`;

export function toolPath(name, tool, env = process.env) {
  return path.join(storeDir(env), 'tools', name, tool.version, tool.bin[platform()] ?? '');
}

export const toolInstalled = (name, tool, env = process.env) => Boolean(tool.bin[platform()]) && exists(toolPath(name, tool, env));

// Downloads go to a shared versioned store; PATH and global tools are left alone.
export async function installTool(name, tool) {
  const asset = tool.assets[platform()];
  if (!asset) throw new Error(`${name} has no pinned asset for ${platform()}`);
  if (toolInstalled(name, tool)) return toolPath(name, tool);
  const dir = path.join(storeDir(), 'tools', name, tool.version);
  fs.mkdirSync(dir, { recursive: true });
  const url = `https://github.com/${tool.repo}/releases/download/${tool.tag}/${asset.name}`;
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
