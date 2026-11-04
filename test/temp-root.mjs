// One root for every temporary folder the tests make: HB_TEST_TMP when it is set and not empty,
// otherwise ~/.dev-harness/test-tmp. It is test scratch space, not harness store content, although it
// sits in ~/.dev-harness; a person can exclude that one folder from antivirus scanning. A runner that
// may not write to the home folder (for example a sandboxed agent) sets HB_TEST_TMP to a folder it may
// write to. Each test-file process works in a folder of its own under the root and removes it at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

export const testRoot = (env, home) => env.HB_TEST_TMP || path.join(home, '.dev-harness', 'test-tmp');

const root = testRoot(process.env, os.homedir());
fs.mkdirSync(root, { recursive: true });
export const TEST_TMP = fs.mkdtempSync(path.join(root, `${path.basename(process.argv[1], path.extname(process.argv[1]))}-`));

after(() => fs.rmSync(TEST_TMP, { recursive: true, force: true, maxRetries: 10 }));
