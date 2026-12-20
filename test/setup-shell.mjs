import { win32 } from 'node:path';
import { execFileSync } from 'node:child_process';

export function setupShell(platform = process.platform, gitExecPath) {
  if (platform !== 'win32') return '/bin/sh';
  const dir = gitExecPath ?? execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
  if (!/^[a-z]:[\\/]/i.test(dir)) throw new Error('Expected a Git for Windows exec path');
  return win32.resolve(dir, '../../..', 'bin/sh.exe');
}

export function runSetupCommands(cwd, commands) {
  const shell = setupShell();
  for (const command of commands) execFileSync(shell, ['-c', command], { cwd, stdio: 'pipe', windowsHide: true });
}
