import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TERMINAL_RUN } from './run-resume.mjs';
import { claimWake } from './project-events.mjs';

export const NOTICE = 'Local work needs attention. Read project events.';

export function actionable({ kind, state }) {
  return kind === 'needs' ||
    (kind === 'run' && (state === 'paused' || TERMINAL_RUN.includes(state))) ||
    (kind === 'lane' && ['checks passed', 'checks failed', 'check interrupted'].includes(state));
}

async function wait(request, clock, signal) {
  const { project, consumer, maxMinutes = 30, everySeconds = 10 } = request;
  const { now = Date.now, sleep: pause = sleep } = clock;
  const duration = maxMinutes * 60000;
  if (!(Number.isFinite(maxMinutes) && duration > 0 && duration <= 2147483647 && everySeconds > 0 && Number.isFinite(everySeconds)))
    throw new Error('wake needs positive intervals and a maximum within the Node timer limit');
  const deadline = now() + duration;
  const remaining = () => deadline - now();
  while (remaining() > 0) {
    const claimed = await claimWake(project, consumer, actionable, remaining);
    if (remaining() <= 0) break;
    if (claimed) return signal(remaining);
    await pause(Math.min(everySeconds * 1000, remaining()));
  }
  return 'none';
}

export async function localWake(request) {
  const result = await wait(request, {}, () => 'LOCAL: ' + NOTICE);
  return result === 'none' ? 'RESULT: none' : result;
}

const named = value => typeof value === 'string' && value.trim().length > 0;

// The trusted embedder supplies fresh authority and a queue bound to its own conversation.
export async function wakeWithHost(request, host) {
  const { project, thread, optIn } = request ?? {};
  if (optIn !== true || !named(project) || !path.isAbsolute(project) || !named(thread) ||
      typeof host?.current !== 'function' || typeof host.queue !== 'function') return 'unavailable';
  function allowed() {
    try {
      const current = host.current();
      return current?.write === true && current.project === project && current.thread === thread;
    } catch { return false; }
  }
  if (!allowed()) return 'unavailable';
  return wait({ ...request, project }, host, async remaining => {
    if (!allowed()) return 'unavailable';
    const ms = remaining();
    if (ms <= 0) return 'timed out';
    const result = await queueNotice(host, project, thread, ms);
    if (result === 'timed out' || remaining() <= 0) return 'timed out';
    if (!result) return 'failed';
    const { ack, receipt } = result;
    return ack?.receipt === receipt && ack.project === project && ack.thread === thread ? 'confirmed' : 'queued';
  });
}

export async function queueNotice(host, project, thread, ms, source) {
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => { resolve(null); controller.abort(); }, ms);
    });
    const text = source === 'command' ? 'Supervised command activity. Check pending commands.' : NOTICE;
    const result = await Promise.race([host.queue({ project, thread, text }, controller.signal), timeout]);
    if (controller.signal.aborted) return 'timed out';
    if (result?.ok !== false && named(result?.receipt)) return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
