import { execFileSync } from 'node:child_process';
import path from 'node:path';

const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

export function extractArchive(cwd, input, flags = '-xf') {
  try {
    execFileSync(tar, [flags, '-'], { cwd, input, windowsHide: true, stdio: 'pipe' });
  } catch (error) {
    // tar stops at the end mark and can be gone before the padding behind it is written (EPIPE), so only its status counts.
    if (error.status !== 0) throw error;
  }
}

export function extractGitTree(cwd, revision, tree, destination) {
  const archive = execFileSync('git', ['archive', revision, tree], { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  extractArchive(destination, archive);
}
