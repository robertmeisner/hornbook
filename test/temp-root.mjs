// One root for every temporary folder the tests make: HB_TEST_TMP when it is set and not empty,
// otherwise ~/.dev-harness/test-tmp. It is test scratch space, not harness store content, although it
// sits in ~/.dev-harness; a person can exclude that one folder from antivirus scanning. A runner that
// may not write to the home folder (for example a sandboxed agent) sets HB_TEST_TMP to a folder it may
// write to. A relative HB_TEST_TMP is resolved against the runner's working folder, and the resolved root is
// written back to HB_TEST_TMP so a child process started in another folder uses the same root. Each test-file
// process works in a folder of its own under the root and removes it at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

export const testRoot = (env, home) => (env.HB_TEST_TMP ? path.resolve(env.HB_TEST_TMP) : path.join(home, '.dev-harness', 'test-tmp'));

const root = testRoot(process.env, os.homedir());
if (process.env.HB_TEST_TMP) process.env.HB_TEST_TMP = root;
fs.mkdirSync(root, { recursive: true });
// process.argv[1] is the test file under node --test; it is undefined under node -e, where 'eval' names the folder.
const entry = process.argv[1] ?? 'eval';
export const TEST_TMP = fs.mkdtempSync(path.join(root, `${path.basename(entry, path.extname(entry))}-`));
// Archon keeps its project registry in its home. A probe or test that starts Archon would otherwise register its folders
// in the person's own Archon home, where the Archon Web UI shows them; this sends it into TEST_TMP, which is removed.
process.env.ARCHON_HOME = path.join(TEST_TMP, 'archon-home');

after(() => fs.rmSync(TEST_TMP, { recursive: true, force: true, maxRetries: 10 }));
