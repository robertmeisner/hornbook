import { randomUUID } from 'node:crypto';

const limit = 256;

// The listener lock serializes callbacks, acknowledgments and changes of owner.
export function recordSignal(state, command, kind, status, now) {
  if (typeof command !== 'string' || !/^[\w-]{1,64}$/.test(command) ||
      (kind === 'exit' && !Number.isSafeInteger(status))) return false;
  const previous = state.recent.find(s => s.command === command);
  if (previous?.kind === 'exit' || state.pending.some(s => s.command === command && s.kind === 'exit'))
    return false;
  if (kind === 'output' && previous && now >= previous.at && now - previous.at < 1000) return true;
  if (state.pending.length >= limit) return false;
  const signal = { id: randomUUID(), command, kind, at: now };
  if (kind === 'exit') signal.status = status;
  state.pending.push(signal);
  state.recent = state.recent.filter(s => s !== previous).slice(1 - limit);
  state.recent.push({ command, kind, at: now });
  return true;
}
