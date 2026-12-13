// The CLI calls the production login and pump with a fixture host and idle delivery.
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
  const io = {
    runs: () => [], recorded: () => new Map(), refining: () => [], verifying: () => [],
    brief: () => ({ claims: [], next: [], delegations: [], settings: {}, decisions: [] }),
    launches: () => ({ tasks: [], unnamed: [] }), holds: () => [], propose: () => ({ ids: [], free: 0 }),
    start: () => ({ noWork: 'nothing' }), lane: () => ({ lane: null, steps: [] }),
  };
  return run(project, actor, {
    ...options, host, io,
    handoff: { readActive: () => ({ release: 'r2' }), own: () => false, me: () => ({ fingerprint: 'new' }),
      pending: () => null, sleep: () => new Promise(resolve => setImmediate(resolve)) },
    drift: () => ({ release: move ? 'r1' : 'r2' }),
    sleep: () => {
      if (move) { move = false; return; }
      const { builds, grooms, land, lane, total, profile } = options;
      console.log('READY', process.pid, JSON.stringify({ as: actor, builds, grooms, land, lane, total, profile }));
      const channel = new MessageChannel();
      channel.port1.on('message', () => {});
      return new Promise(() => {});
    },
  });
}
