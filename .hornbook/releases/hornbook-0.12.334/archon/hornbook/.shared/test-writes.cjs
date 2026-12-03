'use strict';
// Disk writes of a check's test files (DH-1244). CommonJS so `node --require` starts it in a few milliseconds.
// The gate loads it as a preload into every Node process of a check and imports its helpers. Node built-ins only.
// Linux keeps a per-process `write_bytes` count in /proc/self/io, and folds into it the writes of the children the
// process waited for; no other platform is measured, and a missing count is never turned into zero.
const fs = require('node:fs');
const path = require('node:path');

const counterSupported = (platform) => platform === 'linux';

function writeBytes() {
  try {
    const m = /^write_bytes:\s*(\d+)$/m.exec(fs.readFileSync('/proc/self/io', 'utf8'));
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

// The fields a check's entry records, from the whole check's bytes and the recorded lines (JSON strings of
// `{ file, bytes }`, one per test file process; a malformed line is skipped). Files are relative to `base`, with
// forward slashes, as file-times.mjs writes them. A budget that is off gives no fields.
function writeReport(platform, budgetMB, wholeBytes, lines, base) {
  if (!(typeof budgetMB === 'number' && budgetMB > 0)) return {};
  if (!counterSupported(platform)) return { writesUnmeasured: `no per-process write counter on ${platform}` };
  const fileWriteBytes = {};
  for (const line of lines) {
    try {
      const { file, bytes } = JSON.parse(line);
      if (typeof file === 'string' && Number.isInteger(bytes) && bytes >= 0) fileWriteBytes[path.relative(base, file).replaceAll('\\', '/')] = bytes;
    } catch { /* a torn or foreign line is not a measurement */ }
  }
  const measured = Object.keys(fileWriteBytes).length > 0;
  const slowWriteFiles = Object.entries(fileWriteBytes).filter(([, bytes]) => bytes > budgetMB * 1e6).sort((a, b) => b[1] - a[1]).map(([file, bytes]) => ({ file, bytes }));
  return {
    ...(Number.isInteger(wholeBytes) && { writeBytes: wholeBytes }),
    ...(measured && { fileWriteBytes }),
    slowWriteFiles,
    ...(!measured && { writesUnmeasured: 'no test file process reported' }),
  };
}

// A test file process is the first one with NODE_TEST_CONTEXT (Node's runner sets it in each test file's child). It sets
// the HB_TEST_FILE marker, which every process it starts inherits, so a helper it spawns or forks is never taken for a
// test file. Its figure includes the children it waited for. Reporting never changes the check's exit.
try {
  const { isMainThread } = require('node:worker_threads');
  const { HB_TEST_WRITES: out, NODE_TEST_CONTEXT: context, HB_TEST_FILE: marked } = process.env;
  const file = process.argv[1];
  const start = out && context && !marked && isMainThread && file ? writeBytes() : null;
  if (start !== null) {
    process.env.HB_TEST_FILE = file;
    process.on('exit', () => {
      try {
        const end = writeBytes();
        if (end !== null) fs.appendFileSync(out, `${JSON.stringify({ file, bytes: end - start })}\n`);
      } catch { /* reporting must not affect the check */ }
    });
  }
} catch { /* reporting must not affect the check */ }

module.exports = { counterSupported, writeBytes, writeReport };
