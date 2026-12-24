// DH-2875: what a failed check complained about, in its own words, and the steps that work after a refused landing. Text
// for people only: no verdict reads it, and the line stays on screen, out of the backlog and the receipts.
import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const LONGEST = 300;
// Lines that report a pass, a count or the command itself: a passing test's title can name an error too.
const NOISE = /^(?:[✔√✓#ℹ>]|ok\b|✖ failing tests:$)/;
// shortcut: known words of common tools; a check that names its error in another way shows its last lines instead.
const NAMES_ERROR = [/\w*(?:Error|Exception)\b/, /\berror\b/i, /\bfatal:/i, /\bFAIL(?:ED|URE)?\b/, /^not ok\b/, /^[✖×]/,
  /command not found/i, /no such file or directory/i, /cannot find\b/i, /is not recognized as/i];

// The first line that names an error: Node ends its report of a missing script with "}" and its version, far below the
// line that says so. The last lines stand in when none does; null when the output holds nothing to show.
export function faultLine(text) {
  const lines = stripVTControlCharacters(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !NOISE.test(l));
  const line = lines.find((l) => NAMES_ERROR.some((re) => re.test(l))) ?? lines.slice(-3).join(' / ');
  return line.length > LONGEST ? `${line.slice(0, LONGEST - 1)}…` : line || null;
}

// "; <check> says: <line>; full output: <log>" for the first check whose log is still there, else ''. `log` is shown as
// the record holds it and read from `folder`.
export function checkSays(checks, folder) {
  for (const { name, log } of checks) {
    let text;
    try { text = fs.readFileSync(path.resolve(folder, log), 'utf8'); } catch { continue; }
    const line = faultLine(text);
    return `;${line ? ` ${name} says: ${line};` : ''} full output: ${log}`;
  }
  return '';
}

// The same for a build its checks stopped, from the results in its artifacts folder; '' when they are gone.
export function buildCheckSays(artifacts) {
  let checks;
  try { checks = JSON.parse(fs.readFileSync(path.join(artifacts, 'checks.json'), 'utf8')); } catch { return ''; }
  return Array.isArray(checks) ? checkSays(checks.filter((c) => c?.log && c.exitCode !== 0).map((c) => ({ name: c.name, log: path.resolve(artifacts, c.log) })), artifacts) : '';
}

// The steps after a landing refused by a failed check. hb deliver lands only for the actor that also holds the claim;
// everybody else gets the same steps by hand.
export function landingSteps({ task, run, actor, integration, claimant, onTarget }) {
  const own = claimant === actor;
  const deliver = `hb deliver ${task} --as ${actor}`;
  const close = `hb run --check ${run} --close --as ${actor}`;
  const afresh = `${own ? deliver : `${close} and then hb run hornbook-integrate --task ${task} --as ${actor}`}, which starts a fresh landing`;
  if (onTarget) return `repair ${integration} in a task of its own; once that has landed, run ${afresh}`;
  return [`when this computer caused it, for example by a missing program or a full disk, fix that and run ${own ? deliver : `hb run --check ${run} --as ${actor}`}, which runs the checks again`,
    `when ${integration} had the fault before this change, repair it there in a task of its own; once that has landed, run ${afresh}`,
    `when the change does not fit what landed since its build, run ${close} and then hb run hornbook-conflict --task ${task} --as ${claimant ?? '<claimant>'}`].join('; ');
}
