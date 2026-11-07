// One root for every temporary folder the tests make: HB_TEST_TMP when it is set and not empty,
// otherwise ~/.dev-harness/test-tmp. It is test scratch space, not harness store content, although it
// sits in ~/.dev-harness; a person can exclude that one folder from antivirus scanning. A runner that
// may not write to the home folder (for example a sandboxed agent) sets HB_TEST_TMP to a folder it may
// write to. A relative HB_TEST_TMP is resolved against the runner's working folder, and the resolved root is
// written back to HB_TEST_TMP so a child process started in another folder uses the same root. This module
// has no side effects; test/temp-root.mjs makes the folders.
import path from 'node:path';

export const testRoot = (env, home) => (env.HB_TEST_TMP ? path.resolve(env.HB_TEST_TMP) : path.join(home, '.dev-harness', 'test-tmp'));
