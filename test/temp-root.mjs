// Every temporary folder the tests make lies under the test root (test/test-root.mjs). Each test-file process
// works in a folder of its own under the root and removes it when the process exits. The process also gets an isolated
// home and a global Git config with only maintenance, gc and https off (run-suite.mjs), so a test that does not import this file is isolated too.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixturesFolder, prepareTestRoot, ramRoot, testRoot } from './test-root.mjs';
import { CHAT_NAMES, isolatedEnv } from './run-suite.mjs';

export { testRoot };

// The backlog fixture cache stays on disk when the scratch root is in memory; it is named before HB_TEST_TMP names the root.
process.env.HB_TEST_FIXTURES ||= fixturesFolder(process.env, os.homedir());
const root = prepareTestRoot(process.env, os.homedir());
process.env.HB_TEST_TMP = root;
// process.argv[1] is the test file under node --test; it is undefined under node -e, where 'eval' names the folder.
const entry = process.argv[1] ?? 'eval';
export const TEST_TMP = fs.mkdtempSync(path.join(root, `${path.basename(entry, path.extname(entry))}-`));
// Archon keeps its project registry in its home. A probe or test that starts Archon would otherwise register its folders
// in the person's own Archon home, where the Archon Web UI shows them; this sends it into TEST_TMP, which is removed.
process.env.ARCHON_HOME = path.join(TEST_TMP, 'archon-home');
// Direct node --test runs retain keys omitted by Object.assign.
delete process.env.PI_CODING_AGENT_DIR;
delete process.env.NODE_COMPILE_CACHE;
for (const name of CHAT_NAMES) delete process.env[name];
Object.assign(process.env, isolatedEnv(process.env, TEST_TMP));
// The programs a test starts reuse their compiled code while this file runs, only where the root is in memory (DH-2837).
if (root === ramRoot(process.getuid?.())) process.env.NODE_COMPILE_CACHE = path.join(TEST_TMP, 'compile-cache');

// The exit handler runs after every test-file after hook, so a later cleanup cannot recreate the folder.
process.on('exit', () => {
  try {
    fs.rmSync(TEST_TMP, { recursive: true, force: true, maxRetries: 10 });
  } catch (e) {
    // Windows keeps a folder that a process still has open: the file's own result stands and one line names the folder (DH-2918).
    if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(e.code)) throw e;
    console.error(`cannot remove the temporary folder ${TEST_TMP}: ${e.code}`);
  }
});
