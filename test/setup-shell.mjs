import { execFileSync } from 'node:child_process';

export function setupShell() {
  return '/bin/sh';
}

export function runSetupCommands(cwd, commands) {
  const shell = setupShell();
  for (const command of commands) execFileSync(shell, ['-c', command], { cwd, stdio: 'pipe', windowsHide: true });
}
