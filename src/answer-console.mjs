// DH-2221: an Archon console (the server hb ui or hb serve starts) live in a run's Archon home takes over an answered
// run and continues it in its own environment, not the run's, so hb run --answer is held while one is live.
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './util.mjs';
import { recordedGone } from './archon.mjs';

// Throws the answer's refusal while the console Archon records in <home>/server.json is alive. A missing or unreadable
// file, or a pid that is not a positive integer or is gone, holds nothing; no health read, as liveConsole in src/ui-console.mjs.
// The first 300 characters (all the pump keeps) carry the pid and the route.
// On Windows a program that started after the file was written is no console either.
// shortcut: on Linux and macOS a stale server.json whose pid another process reused holds the answer wrongly; the route still works.
export function refuseWhileConsoleLive(runId, home) {
  let server, written;
  try {
    const file = path.join(home, 'server.json');
    server = readJson(file);
    written = fs.statSync(file).mtimeMs;
  } catch { return; }
  const pid = Number(server?.pid);
  if (!Number.isInteger(pid) || pid <= 0 || recordedGone(pid, written)) return;
  throw new Error(`an Archon console (server pid ${pid}, port ${server.port ?? 'unknown'}) is live in run ${runId}'s Archon home: `
    + `end that console, the archon serve process that started server ${pid}, then answer again, or start a fresh run `
    + `(hb ui's Turn off and restart leave a console running; Ctrl+C ends only a console that hb ui session started). `
    + `Archon hands the answered run to that console, which would run the continuation in its own environment, not the run's `
    + `(Claude folder, integration branch, tools), and lose its conversation. Archon home: ${home}; nothing recorded`);
}
