// Counts Node processes: NODE_OPTIONS=--import=<file URL of a copy of this file> with HB_TEST_NODE_LOG naming a file
// appends one line per Node process. Without it, and when node --test runs this file itself, it does nothing.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const log = process.env.HB_TEST_NODE_LOG;
const main = !!process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (log && !main) fs.appendFileSync(log, `${JSON.stringify(process.argv.slice(1, 3))}\n`);
