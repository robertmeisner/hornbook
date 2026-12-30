// DH-2846: how long each test file takes, in test/test-seconds.json, and what the changed tier leaves to the landing because of it.
// Write the table again from the durations file of a passed whole-suite run: node test/test-seconds.mjs <durations file>
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../src/util.mjs';

const TABLE = 'test/test-seconds.json';
// A file below this is not in the table, so it always runs.
const MIN_MS = 2000;
// The part of the summed times that the tests which are not closest to the change may take. A share, not a number of
// seconds: every time grows on a busy computer, and the choice stays the same.
const SHARE = 0.035;
// DH-2940, DH-3103: never left out when a change selects them, because each stopped a landing without a build having run it,
// and the stops it spares are worth its time in builds (docs/investigations/dh-3103-tests-that-stopped-landings.md weighs
// them). Their time does not count against the share.
const ALWAYS_RUN = ['dh-2294-brief-ended-tasks', 'dh-51-brief', 'doctor-repair-ends', 'trial-driver', 'ui-page'].map((name) => `test/${name}.test.mjs`);

// The seconds of each test file in the project at cwd, or null when the table is missing or not readable as one.
export function readSeconds(cwd) {
  try {
    const table = JSON.parse(fs.readFileSync(path.join(cwd, TABLE), 'utf8'));
    return table && !Array.isArray(table) && Object.values(table).every((s) => Number.isFinite(s) && s >= 0) ? table : null;
  } catch { return null; }
}

// Which of the files do not fit, cheapest first; a file without a time or in ALWAYS_RUN always fits. existing holds the project's test files:
// a line for any other file is ignored.
export function overBudget(files, seconds, existing) {
  const budget = SHARE * existing.reduce((sum, file) => sum + (seconds[file] ?? 0), 0);
  let spent = 0;
  return files.filter((file) => file in seconds && !ALWAYS_RUN.includes(file)).sort((a, b) => seconds[a] - seconds[b] || (a < b ? -1 : 1))
    .filter((file) => (spent += seconds[file]) > budget).sort();
}

// The table's text from the rows of a durations file (test-durations-reporter.mjs). A nested test's time is part of its parent's.
function tableText(rows) {
  const ms = {};
  for (const row of rows) if (row.nesting === 0) ms[row.file] = (ms[row.file] ?? 0) + row.durationMs;
  const slow = Object.keys(ms).filter((file) => ms[file] >= MIN_MS).sort();
  if (!slow.length) throw new Error('it names no test file of 2 s or more');
  return `${JSON.stringify(Object.fromEntries(slow.map((file) => [file, Math.round(ms[file] / 100) / 10])), null, 2)}\n`;
}

if (isMain(import.meta.url)) {
  const [source] = process.argv.slice(2);
  try {
    if (!source) throw new Error('usage: node test/test-seconds.mjs <durations file of a whole-suite run>');
    const text = tableText(JSON.parse(fs.readFileSync(source, 'utf8')));
    fs.writeFileSync(TABLE, text);
    console.log(`${TABLE}: ${Object.keys(JSON.parse(text)).length} test files`);
  } catch (e) {
    console.error(`cannot write ${TABLE}: ${e.message}`);
    process.exitCode = 1;
  }
}
