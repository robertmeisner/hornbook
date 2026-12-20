import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const windows = process.platform === 'win32';

export function spawnWait(args, options) {
  return childProcess.spawn(process.execPath, windows ? [import.meta.filename, ...args] : args,
    { ...options, timeout: 30000, windowsHide: true });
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
    const original = childProcess.spawn;
    childProcess.spawn = function spawn(cmd, args, options) {
      const retained = cmd === process.execPath && options?.stdio === 'inherit' && args[0]?.endsWith(path.join('bin', 'hb.mjs'));
      if (retained) options = { ...options, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true };
      const host = original.call(this, cmd, args, options);
      if (!retained) return host;
      const kill = host.kill.bind(host);
      host.kill = (signal) => signal === 'SIGINT' ? host.stdin.write('interrupt') : kill(signal);
      return host;
    };
    syncBuiltinESMExports();
  }
  await import(pathToFileURL(process.argv[1]));
}
