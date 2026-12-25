// Archon fetches a provider from GitHub in several small requests, so one answer 503 ended a whole setup (DH-2976).
// `hb` registers providers through this, and so does scripts/ci-prepare.mjs.
import { connectionLost, pause } from '../components/backlog/lib/ref-lock.mjs';

const PAUSES_MS = [5000, 15000];

// The words of Archon 0.20.2, of the Bun it is built with and of the git it calls, for a fault that can pass by itself.
const passingFault = (text) => connectionLost(text)
  || /\b(?:returned(?: error:)?|HTTP(?:\/[\d.]+)?) (?:5\d\d|429)\b/i.test(text)
  || /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND)\b|Unable to connect|typo in the url or port|connection was (?:closed|reset)|timed out|Failed to connect to|Empty reply from server|hung up unexpectedly|SSL_ERROR_SYSCALL|unexpected eof/i.test(text);

// Runs `register`, which throws on a failure, up to three times while the fault is a passing one.
export function retryRegistration(register, { announce = (line) => console.error(line), sleep = pause } = {}) {
  for (let tries = 1; ; tries++) {
    try { return register(); }
    catch (err) {
      if (!passingFault(err.message)) throw err;
      const ms = PAUSES_MS[tries - 1];
      if (ms === undefined) throw new Error(`${err.message}; tried ${tries} times. This is usually a short outage of GitHub or of the network: run the same command again in a few minutes`, { cause: err });
      announce(`hb: registering providers met a passing fault, trying again in ${ms / 1000} seconds (try ${tries + 1} of ${PAUSES_MS.length + 1}): ${err.message.replace(/\s+/g, ' ')}`);
      sleep(ms);
    }
  }
}
