// A fixture CLI with the ordinary pump and account resolver, but no delivery or host access.
import fs from 'node:fs';
import path from 'node:path';
import { continuousPump } from '../src/pump-continuous.mjs';
import { resolveAccounts } from '../src/provider-profiles.mjs';
import { loginSettings, startup } from '../src/startup.mjs';

const [, , cmd, ...args] = process.argv;
const get = flag => args.includes('--' + flag) ? args[args.indexOf('--' + flag) + 1] : undefined;
const project = get('project');
const host = {
  boot: () => process.env.BOOT,
  preparing: () => process.env.PREPARING,
  resolve(dir, id = process.env.DEFAULT) {
    if (dir !== project || !id || !['personal', 'work'].includes(id)) throw new Error('unknown profile');
    const folder = path.join(process.env.HOME, process.env.MAPPING || id);
    return { id, accounts: resolveAccounts(id, { accounts: {
      claude: { claudeConfigDir: folder }, codex: { codexHome: folder + '-codex' },
    } }) };
  },
};
if (cmd === 'startup') startup(project, [args[0]], { yes: args.includes('--yes') });
else {
  const num = flag => get(flag) === undefined ? undefined : Number(get(flag));
  const key = get('startup');
  const settings = key ? loginSettings(project, key, host) : {
    as: get('as'), builds: num('builds'), grooms: num('grooms'), land: args.includes('--land'),
    lane: num('lane'), total: num('total'), profile: get('profile'),
  };
  const expectRelease = get('expect-release');
  let move = process.env.MOVE && !expectRelease;
  const io = {
    runs: () => [], recorded: () => new Map(), refining: () => [], verifying: () => [],
    brief: () => ({ claims: [], next: [], delegations: [], settings: {}, decisions: [] }),
    launches: () => ({ tasks: [], unnamed: [] }), holds: () => [], propose: () => ({ ids: [], free: 0 }),
    start: () => ({ noWork: 'nothing' }), lane: () => ({ lane: null, steps: [] }),
  };
  await continuousPump(project, settings.as, {
    ...settings, startup: key, host, io, expectRelease, expectHb: get('expect-hb'),
    handoff: { readActive: () => ({ release: 'r2' }), own: () => false, me: () => ({ fingerprint: 'new' }),
      pending: () => null, sleep: () => new Promise(resolve => setImmediate(resolve)) },
    drift: () => ({ release: move ? 'r1' : 'r2' }),
    sleep: () => {
      if (move) { move = false; return; }
      console.log('READY', process.pid, JSON.stringify(settings));
      return new Promise(() => setInterval(() => {}, 60000));
    },
  });
}
