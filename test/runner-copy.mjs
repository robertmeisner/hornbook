// DH-1754: the one list of the modules test/run-suite.mjs needs, through src/util.mjs and beside it, for fixtures that copy the runner.
// A new import of either is added here once, not in each fixture.
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const FILES = ['test/ps-stat.mjs', 'test/changed-names.mjs', 'test/test-seconds.mjs', 'test/world-tests.mjs', 'test/find-browser.mjs', 'src/util.mjs', 'src/ui-inspect.mjs', 'components/workflows/.shared/browser.mjs', 'src/committed-state.mjs', 'src/names.mjs', 'components/backlog/lib/process-tree.mjs', 'components/backlog/lib/run-refs.mjs', 'components/backlog/lib/cache.mjs', 'components/backlog/lib/remotes.mjs', 'components/backlog/lib/names.mjs', 'components/backlog/lib/settings-fault.mjs', 'components/backlog/lib/silent-remote.mjs'];

// Copies those modules into a fixture project at the paths the repository uses.
export function copyRunnerImports(project) {
  for (const file of FILES) {
    fs.mkdirSync(path.join(project, path.dirname(file)), { recursive: true });
    fs.copyFileSync(path.join(repo, file), path.join(project, file));
  }
}
