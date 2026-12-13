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
    'org.freedesktop.login1.Manager', 'PreparingForShutdown'], { windowsHide: true, encoding: 'utf8', timeout: 2000 });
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
  if (!valid(s) || s.stopped !== false || typeof s.boot !== 'string' || !s.boot) return waiting;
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
  if (valid(entry.state)) {
    const { actor, builds, grooms, total, land, lane, profile, accounts } = entry.state;
    console.log('Saved continuous settings', JSON.stringify({ actor, builds, grooms, total, land, lane, profile }),
      'accounts', JSON.stringify(accounts.map(a => a?.reference)));
  }
  if (action === 'status') return;
  console.log(`${action} for user ${process.getuid?.()} at systemd user login after restart
Entry ${JSON.stringify(entry.unit)}
Link ${JSON.stringify(entry.link)}
Command ${JSON.stringify(entry.argv)}`);
  if (action === 'disable') console.log('Cancel future login starts only. A running pump continues.');
  else if (!entry.state) console.log(waiting);
  if (process.env.WSL_DISTRO_NAME) console.log(`Windows sign-in must open ${process.env.WSL_DISTRO_NAME} as this Linux user and keep it running.`);
  if (process.platform !== 'linux') throw new Error('unsupported host, requires Linux with systemd');
  console.log('Only a person can confirm with --yes.');
  if (!opts.yes) return;
  entry.apply(action === 'enable');
  console.log(`Startup ${action}d`);
}

export function loginSettings(project, key, { boot = bootId, resolve = selection } = {}) {
  const entry = registration(project);
  if (entry.key !== key || entry.project !== fs.realpathSync(project)) throw new Error('startup project or user changed');
  const why = reason(entry, resolve);
  if (why) throw new Error(`Startup ${why}`);
  const s = entry.state;
  const currentBoot = boot();
  if (!currentBoot || s.boot === currentBoot) throw new Error('startup needs a new boot');
  const { actor, builds, grooms, total, land, lane, profile } = s;
  return { as: actor, builds, grooms, total, land, lane, profile };
}

// Resolve before admission so even a default profile follows the ordinary explicit-profile path.
// Recheck the launch after acquiring the project lock, when the effective build count is known.
export function continuousStartup(project, actor, options, successor, {
  boot = bootId, preparing = shutdown, resolve = selection,
} = {}) {
  const entry = registration(project);
  if (!entry.enabled) {
    if (options.startup) throw new Error('startup disabled');
    return options;
  }
  let chosen;
  try { chosen = resolve(project, options.profile); } catch { /* a manual start may have no verifiable account */ }
  const profile = chosen?.id ?? options.profile;
  return { ...options, profile, onStart(builds) {
    const current = registration(project);
    const automatic = options.startup !== undefined;
    if (!current.enabled || current.intent !== entry.intent) {
      if (automatic) throw new Error('startup consent changed');
      return;
    }
    const { grooms, land, total, lane } = options;
    const settings = { actor, builds, grooms, total, land, lane, continuous: true, profile, accounts: chosen?.accounts };
    const prior = current.state;
    const id = boot();
    if (automatic || successor) {
      if (automatic) loginSettings(project, options.startup, { boot, resolve });
      if (prior?.stopped) throw new Error('startup stopped manually');
      if (valid(prior)) {
        const why = reason(current, resolve);
        if (why || Object.keys(settings).some(k => JSON.stringify(settings[k]) !== JSON.stringify(prior[k])))
          throw new Error(why ?? 'startup settings changed');
      } else if (successor) return;
    }
    const state = valid(settings) && id ? { ...settings, boot: id, stopped: false } : { waiting: true };
    writeJsonAtomic(entry.intent, state);
    const stop = signal => {
      let restarting = false;
      try { restarting = signal === 'SIGTERM' && boot() === id && preparing() === 'b true'; } catch { /* ambiguous means stop */ }
      if (!restarting && fs.existsSync(entry.intent)) {
        try { writeJsonAtomic(entry.intent, { ...state, stopped: true }); }
        catch (error) {
          // A failed stop write must not leave the previous launch eligible.
          fs.unlinkSync(entry.intent);
          throw error;
        }
      }
      process.exit(signal === 'SIGINT' ? 130 : 143);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    };
  } };
}
