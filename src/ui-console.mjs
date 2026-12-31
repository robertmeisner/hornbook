// The running Archon console hb ui may link (DH-3117): one that shows the current guard or a newer one
// (src/console-guard.mjs). A console without it answers other websites, so it is never linked: hb ends it where this
// project's own record proves that hb started it and no workflow run is in it, and else leaves it and says how to end it.
// It names a process only where a record proves that it is the console, and else says how to find it by its port (DH-3126).
import os from 'node:os';
import path from 'node:path';
import { endTree, readProcesses } from '../components/backlog/lib/process-tree.mjs';
import { activeFacts, activeRuns, gone, observeUi } from './archon.mjs';
import { askConsole } from './console-address.mjs';
import { readConsoleGuard } from './console-guard.mjs';
import { statePath } from './names.mjs';
import { lockProcess } from './task-launch.mjs';
import { readJson } from './util.mjs';

const read = (file) => { try { return readJson(file, null); } catch { return null; } };

// The consoles that run on this home and answer /api/health at their address (src/console-address.mjs): the project's
// recorded one, with its record, then the one Archon's own server.json names. Each comes with that file, `server`, and
// the `address` that answered.
async function* running(project, { health, archonHome, legacyHome }) {
  const seen = await observeUi(project, { health });
  const own = seen.owned && seen.observed && path.resolve(seen.home ?? legacyHome) === path.resolve(archonHome);
  const server = read(path.join(archonHome, 'server.json'));
  if (own) yield { port: seen.configured.port, address: seen.address, observation: seen, record: read(statePath(project, 'ui.json')), server };
  const pid = Number(server?.pid), port = Number(server?.port);
  if (!(Number.isInteger(pid) && pid > 0 && Number.isInteger(port) && port > 0 && !gone(pid)) || (own && port === seen.configured.port)) return;
  const answer = await askConsole(port, { health, home: archonHome });
  if (!answer) return;
  const { pin } = activeFacts(project);
  const state = !pin ? 'unknown' : answer.version === pin ? 'current' : 'restart-required';
  const detail = !pin ? `running Archon ${answer.version}, but the first named project pins no Archon version`
    : state === 'restart-required' ? `running Archon ${answer.version}, pinned ${pin}; restart required`
      : `running Archon ${answer.version} matches pinned ${pin}`;
  yield { port, address: answer.address, server, observation: { state, configured: { pid, port }, observed: { version: answer.version }, pin, advisory: state !== 'restart-required', restartRequired: state === 'restart-required', detail } };
}

// The identity and the start the system gives for a live process other than this one, else null.
function liveProcess(pid, processOf) {
  const seen = processOf(pid);
  if (pid === process.pid || seen.state !== 'live' || /^[ZX]/.test(seen.status ?? '')) return null;
  return { identity: seen.identity, start: seen.platform === 'win32' ? Date.parse(seen.identity) : seen.startedAt };
}

// Whether the process with the recorded number is still the one hb started. A record without its identity, as hb wrote
// them before, gives the time hb saw it start; the system's time of it moves by seconds where the clock was corrected since.
const STARTED_WITHIN_MS = 10000;
function isRecorded({ pid, identity, startedAt }, processOf) {
  const seen = liveProcess(pid, processOf);
  if (!seen) return false;
  return identity ? seen.identity === identity : Math.abs(Date.parse(startedAt) - seen.start) <= STARTED_WITHIN_MS;
}

// The number of the process that is proven to be the console on `port`, to name it and never to end it, else null: the
// recorded one, else the one in Archon's server.json for that port. Archon writes its time there once it runs, so a
// process that took over the number started later; a time that is missing on either side compares as false.
function provenPid({ port, record, server }, processOf) {
  if (record && isRecorded(record, processOf)) return record.pid;
  const pid = Number(server?.pid);
  if (Number(server?.port) !== port) return null;
  return liveProcess(pid, processOf)?.start - Date.parse(server.startedAt) <= STARTED_WITHIN_MS ? pid : null;
}

// How a person ends the console: the command for the process `pid`, or without one how to find it.
export function howToEnd(pid, port) {
  if (pid) return `end it yourself with: ${process.platform === 'win32' ? `taskkill /PID ${pid} /T /F` : `kill ${pid}`}`;
  const find = { linux: `ss -ltnp 'sport = :${port}'`, win32: `netstat -ano | findstr :${port}` }[process.platform] ?? `lsof -nP -iTCP:${port} -sTCP:LISTEN`;
  return `hb cannot tell which process it is: find the program that listens on port ${port} with: ${find}, and end it only if it is an Archon console`;
}

// Whether one of `runs` is in progress in the console `root`: its owner is that process or one it started, or cannot be
// told apart from them. Without a list of the processes, as on Windows, every owner that runs here may be one of them.
function holdsRun(root, runs, table) {
  const inside = (pid, seen = new Set()) => {
    if (!table) return !gone(pid);
    const row = table.get(pid);
    return pid === root || (row !== undefined && !seen.has(pid) && (row.group === root || inside(row.parent, seen.add(pid))));
  };
  return runs.some((run) => {
    const owner = run?.metadata?.execution_owner;
    return owner ? owner.host === os.hostname() && inside(Number(owner.pid)) : run?.status !== 'paused';
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The console to link, as { port, address, observation }, or null. `told` lives as long as the page: it holds the
// sentences the page wrote and the consoles it tried to end, so neither is done twice. `check` stands in for the reads
// and the ending.
export async function liveConsole(project, { note, told, check = {}, ...where }) {
  const { guard = readConsoleGuard, process: processOf = (pid) => lockProcess(pid, { details: true }), processes = readProcesses, runs = activeRuns, end = endTree, waitMs = 8000 } = check;
  // Null once the console has ended, else why hb leaves it.
  const settle = async ({ port, address, record, observation: { configured: { pid } } }, answer) => {
    if (!answer) return 'it gave no answer to that question';
    if (!record) return 'this project has no record that hb started it';
    const recorded = () => isRecorded(record, processOf);
    const tried = `tried ${pid} ${port}`, alive = 'it still runs after hb tried to end it';
    if (told.has(tried)) return alive;
    if (!recorded()) return 'hb cannot prove that it is the process hb started';
    const list = await runs(project, record.pin, where.archonHome);
    if (!Array.isArray(list)) return 'hb cannot read whether a workflow run is in progress in it';
    if (holdsRun(pid, list, processes())) return 'a workflow run is in progress in it, or may be, and would stop with it';
    told.add(tried);
    // endTree takes a child process and signals it only while it runs. It is not waited for: it goes on for seconds
    // when nobody collects the ended process.
    end({ pid, signalCode: null, get exitCode() { return recorded() ? null : 0; } });
    const until = performance.now() + waitMs;
    // The server can answer a moment longer than its first process lives.
    const ended = async () => !recorded() && await guard(port, address) !== 'old';
    while (!(await ended())) {
      if (performance.now() > until) return alive;
      await sleep(100);
    }
    return null;
  };
  for await (const found of running(project, where)) {
    const { port, observation: { configured: { pid } } } = found;
    const answer = await guard(port, found.address);
    if (answer === 'current') return found;
    const why = await settle(found, answer);
    const say = (key, line) => { if (!told.has(key)) { told.add(key); note(line); } };
    if (why === null) say(`ended ${pid} ${port}`, `hb: ended the Archon console hb had started before (pid ${pid}, port ${port}): it ran without the current protection against other websites; the console link opens one that has it`);
    else {
      const proven = provenPid(found, processOf);
      say(`left ${pid} ${port}`, `hb: ${answer ? '' : 'hb cannot tell whether '}the Archon console ${proven ? `with pid ${proven} ` : ''}on port ${port} runs ${answer ? 'without' : 'with'} the current protection against other websites; hb does not link it and leaves it running, because ${why}; ${howToEnd(proven, port)}; the console link opens a new one on another port`);
    }
  }
  return null;
}
