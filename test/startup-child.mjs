// The CLI calls the production login and pump with a fixture host and idle delivery.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { continuousPump as run } from '../src/pump-continuous.mjs';
import { resolveAccounts } from '../src/provider-profiles.mjs';
import { loginSettings as login } from '../src/startup.mjs';
export { startup } from '../src/startup.mjs';

const host = {
  boot: () => process.env.BOOT,
  preparing: () => process.env.PREPARING,
  resolve(dir, id = process.env.DEFAULT) {
    if (dir !== process.env.PROJECT || !['personal', 'work'].includes(id)) throw new Error('unknown profile');
    const folder = path.join(process.env.HOME, process.env.MAPPING || id);
    return { id, accounts: resolveAccounts(id, { accounts: {
      claude: { claudeConfigDir: folder }, codex: { codexHome: folder + '-codex' },
    } }) };
  },
};
export const loginSettings = (project, key) => login(project, key, host);

export function continuousPump(project, actor, options) {
  let move = process.env.MOVE && !options.expectRelease;
  let started = false;
  const takeover = Promise.withResolvers();
  const io = {
    runs: () => [], recorded: () => new Map(), refining: () => [], verifying: () => [],
    brief: () => ({ claims: [], next: [], delegations: [], settings: {}, decisions: [] }),
    launches: () => ({ tasks: [], unnamed: [] }), holds: () => [], propose: () => ({ ids: [], free: 0 }),
    start: () => ({ noWork: 'nothing' }), lane: () => ({ lane: null, steps: [] }),
  };
  return run(project, actor, {
    ...options, host, io,
    start: (cmd, argv, opts) => {
      started = true;
      const child = spawn(cmd, argv, { ...opts, windowsHide: true, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
      child.once('message', takeover.resolve);
      child.once('exit', takeover.resolve);
      return child;
    },
    handoff: { readActive: () => ({ release: 'r2' }), own: () => false, me: () => ({ fingerprint: 'new' }),
      pending: () => null, sleep: async () => { if (started) await takeover.promise; } },
    drift: () => ({ release: move ? 'r1' : 'r2' }),
    sleep: () => {
      if (move) { move = false; return; }
      const { builds, grooms, land, lane, total, profile } = options;
      console.log('READY', process.pid, JSON.stringify({ as: actor, builds, grooms, land, lane, total, profile }));
      if (process.send) {
        process.send('ready');
        process.disconnect();
      }
      const channel = new MessageChannel();
      channel.port1.on('message', () => {});
      return new Promise(() => {});
    },
  });
}
