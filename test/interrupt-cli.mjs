import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const windows = process.platform === 'win32';

export function spawnWait(args, options) {
  return childProcess.spawn(process.execPath, windows ? [import.meta.filename, ...args] : args,
    { windowsHide: true, timeout: 30000, ...options });
}

export function interrupt(child) {
  if (windows) child.stdin.end('interrupt');
  else child.kill('SIGINT');
}

// Windows kill terminates immediately. Give each disposable CLI its own signal pipe.
if (import.meta.main) {
  process.argv.splice(1, 1);
  process.stdin.once('data', () => process.emit('SIGINT'));
  if (process.env.HB_HOST_SIGNAL_TEST) {
    const { spawn } = childProcess;
    childProcess.spawn = (cmd, args, options) => {
      if (cmd !== process.execPath || !args[0].endsWith(path.join('bin', 'hb.mjs')) || options?.stdio !== 'inherit') {
        return spawn(cmd, args, options);
      }
      const host = spawn(cmd, args, { ...options, stdio: ['pipe', 'inherit', 'inherit'] });
      const kill = host.kill.bind(host);
      host.kill = (signal) => signal === 'SIGINT' ? host.stdin.write('interrupt') : kill(signal);
      return host;
    };
    syncBuiltinESMExports();
  }
  await import(pathToFileURL(process.argv[1]));
}
