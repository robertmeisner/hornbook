// DH-2182: the pump line of a project's Live page, from the same read as `hb monitor status` and the brief's pump line,
// without the Archon run read (the line names only running, stopped or unknown, so it needs no runs in flight).
import { readJson } from './util.mjs';
import { statePath } from './names.mjs';
import { classifyPump, monitorStatus, probePump, pumpLimits, readStatusFile } from './pump-monitor.mjs';
import { economyStartWords } from './pump-economy.mjs';
import { waitLine } from './pump-gather.mjs';

const firstLine = (message) => String(message ?? 'unknown error').split('\n')[0];
const NOT_READ = () => ({ runs: [], lane: [], unavailable: { runs: 'not read' } });

// monitorStatus's answer (or { unavailable } when the read threw) as one line; the running words are the brief's pace.
export function pumpLine(m) {
  if (m.unavailable) return `Pump: unknown (${m.unavailable})`;
  if (m.pump.state === 'stopped') return 'Pump: stopped';
  if (m.pump.state === 'unavailable') return `Pump: unknown (${m.pump.reason})`;
  if (!m.settings) return 'Pump: running';
  const { builds, grooms, land, pool } = m.settings;
  const pace = pool ? economyStartWords(pool) : `builds ${builds ?? 'unknown'}, grooms ${grooms}`;
  return `Pump: running, ${pace}, ${land ? 'landing' : 'not landing (started without --land)'}${m.landingWait ? `; ${waitLine(m.landingWait)}` : ''}`;
}

// The line of the project in `dir`; tests replace the status read and the lock probe through `io`.
export async function readPump({ dir, io = {} } = {}) {
  try {
    return pumpLine(await monitorStatus(dir, { io: { readStatus: readStatusFile, probe: (p) => probePump(p), ...io, readInFlight: NOT_READ } }));
  } catch (e) { return pumpLine({ unavailable: firstLine(e.message) }); }
}

// readStatusFile resolves the primary through Git. A landing read can only use this checkout's own evidence.
export async function landingPump(dir, now) {
  try {
    const status = readJson(statePath(dir, 'monitor', 'pump-status.json'), null);
    const holder = await probePump(dir);
    const { state } = classifyPump(status, holder, null, pumpLimits(dir), now);
    if (state === 'stopped') return 'stopped';
    if (!['working', 'idle', 'quota-held'].includes(state) || !Number.isSafeInteger(holder?.pid) || holder.pid <= 0
      || holder.pid !== status?.pid || !['starting', 'cycle', 'sleeping'].includes(status.phase)
      || !('builds' in status) || typeof status.land !== 'boolean') return 'unknown';
    for (const at of [status.startedAt, status.lastCycleAt ?? status.startedAt, status.landingSince ?? status.startedAt]) {
      if (typeof at !== 'string' || !(Date.parse(at) <= now)) return 'unknown';
    }
    return status.land ? 'enabled' : 'disabled';
  } catch { return 'unknown'; }
}
