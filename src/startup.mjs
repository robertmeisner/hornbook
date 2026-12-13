import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { agentSession } from './agent-session.mjs';
import { launchFacts } from './launch-admission.mjs';
import { laneSizeOk } from './pump.mjs';
import { registration } from './startup-registration.mjs';
import { writeJsonAtomic } from './util.mjs';

const waiting = 'waiting for a new continuous start with a verifiable account';
const bootId = () => fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
const shutdown = () => {
  const r = spawnSync('busctl', ['--system', 'get-property', 'org.freedesktop.login1', '/org/freedesktop/login1',
    'org.freedesktop.login1.Manager', 'PreparingForShutdown'], { encoding: 'utf8', timeout: 2000 });
  return r.status === 0 ? r.stdout.trim() : null;
};
function selection(project, profile) {
  const { id, accounts } = launchFacts(project, 'hornbook-task', profile).selection;
  return { id, accounts };
}

function valid(s) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  return s?.continuous === true && typeof s.actor === 'string' && /^[a-z]+:\S+$/.test(s.actor)
    && count(s.builds) && count(s.grooms) && typeof s.land === 'boolean'
    && (s.total === undefined || (!s.land && count(s.total) && s.total > 0))
    && (s.lane === undefined || (s.land && laneSizeOk(s.lane)))
    && typeof s.profile === 'string' && !!s.profile && Array.isArray(s.accounts) && s.accounts.length > 0;
}

function reason(entry, resolve = selection) {
  const s = entry.state;
  if (!entry.enabled) return entry.incomplete ? 'disabled (incomplete registration, run disable --yes to clean up)' : 'disabled';
  if (s?.stopped === true) return 'stopped manually';
  if (!valid(s) || s.stopped !== false || !s.boot) return waiting;
  try {
    const current = resolve(entry.project, s.profile);
    if (current.id === s.profile && JSON.stringify(current.accounts) === JSON.stringify(s.accounts)) return null;
  } catch { /* no implicit fallback */ }
  return 'account or profile changed or unavailable, ' + waiting;
}

export function startup(project, args, opts) {
  const [action] = args;
  if (args.length !== 1 || !['enable', 'disable', 'status'].includes(action) || (action === 'status' && opts.yes))
    throw new Error('usage: hb startup status | enable | disable [--yes]');
  if (opts.yes && (process.env.HB_READONLY || agentSession() || (opts.as ?? process.env.HB_ACTOR)?.match(/^(?!human:)/)))
    throw new Error('only a person outside an agent session or workflow can confirm startup');
  const entry = registration(project);
  const why = reason(entry);
  console.log(`Startup ${why ?? 'enabled for the next boot'} for ${entry.project}`);
  if (entry.state && valid(entry.state)) {
    const { accounts, ...settings } = entry.state;
    console.log('Saved settings', JSON.stringify(settings), 'accounts', JSON.stringify(accounts.map(a => a.reference)));
  }
  if (action === 'status') return;
  console.log(`${action} for user ${process.getuid?.()} at systemd user login after restart
Entry ${JSON.stringify(entry.unit)}
Link ${JSON.stringify(entry.link)}
Command ${JSON.stringify(entry.argv)}`);
  if (!entry.state) console.log(waiting);
  if (process.env.WSL_DISTRO_NAME) console.log(`Windows sign-in must open ${process.env.WSL_DISTRO_NAME} as this Linux user and keep it running.`);
  if (process.platform !== 'linux') throw new Error('unsupported host, requires Linux with systemd');
  console.log('Only a person can confirm with --yes.');
  if (!opts.yes) return;
  entry.apply(action === 'enable');
  console.log(`Startup ${action}d`);
}
