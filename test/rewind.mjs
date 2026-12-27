// DH-3005: a state that is slow to prepare is prepared once per test file and put back before each case.
//   const putBack = setAside(p, { env: ['NAME'], folders: [dir] }); // p: { root, project }, as test/backlog-helpers.mjs makes it
//   putBack(); // the state is again what it was when it was set aside
// For a whole file, preparedOnce does both (DH-3007):
//   const lane = preparedOnce(() => ({ p, ... }), { env: ['NAME'] }); // lane() prepares it, every later lane() puts it back
//   const landing = preparedOnce(async () => ({ p, dir, ... }), { folders: ({ dir }) => [dir] }); // await landing()
// Put back, at the same absolute paths, so every path Git and hb wrote down stays right: the whole root (the project, the
// bare origin beside it, counters and logs), the hb-lane* folders in the temporary folder that are worktrees of that root,
// the folders outside the root named in `folders` (DH-3008), and the variables named in `env`. Two traps:
// - The scripts folder <project>/.harness/bin is renamed aside and back, never copied: src/task-reads.mjs compares the change
//   time of each script, a copy gets a new one, and then every read of the ledger starts a Node process.
// - A rename alone would carry a script that a case edited (startedOnly) into the next case, so its content is compared.
// Do not use it for a state that holds a running process, or where a case must see a path nobody used before.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { statePath } from '../src/names.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
const norm = (file) => path.resolve(file).replaceAll('\\', '/').toLowerCase();
const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
  .map((e) => path.relative(dir, path.join(e.parentPath, e.name)));

// The lane worktrees of `root`, and the check folders that hold one, by the pointer Git keeps in each worktree.
function laneFolders(root) {
  const ours = (folder) => [folder, path.join(folder, 'wt')].some((worktree) => {
    const pointer = path.join(worktree, '.git');
    return fs.existsSync(pointer) && norm(fs.readFileSync(pointer, 'utf8').replace('gitdir:', '').trim()).startsWith(`${norm(root)}/`);
  });
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('hb-lane')).map((name) => path.join(os.tmpdir(), name)).filter(ours);
}

// Makes `dir` hold the scripts of `kept` again, writing only what differs.
function restoreScripts(kept, dir) {
  const wanted = filesIn(kept);
  for (const file of filesIn(dir)) if (!wanted.includes(file)) fs.rmSync(path.join(dir, file));
  for (const file of wanted) {
    const to = path.join(dir, file), bytes = fs.readFileSync(path.join(kept, file));
    if (fs.existsSync(to) && fs.readFileSync(to).equals(bytes)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, bytes);
  }
}

export function setAside({ root, project }, { env = [], folders = [] } = {}) {
  // Under TEST_TMP, which test/temp-root.mjs removes when the test file ends.
  const aside = fs.mkdtempSync(path.join(TEST_TMP, 'aside-'));
  const kept = path.join(aside, 'root'), bin = statePath(project, 'bin'), scripts = path.join(aside, 'scripts'), held = path.join(aside, 'held');
  copy(root, kept);
  fs.renameSync(path.join(kept, path.relative(root, bin)), scripts);
  const beside = [...laneFolders(root), ...folders].map((folder, i) => [folder, path.join(aside, `beside-${i}`)]);
  for (const [folder, saved] of beside) copy(folder, saved);
  const values = env.map((name) => [name, process.env[name]]);
  return () => {
    for (const folder of new Set([...laneFolders(root), ...beside.map(([folder]) => folder)])) removeFolder(folder, { step: true });
    fs.renameSync(bin, held);
    removeFolder(root, { step: true });
    copy(kept, root);
    fs.renameSync(held, bin);
    restoreScripts(scripts, bin);
    for (const [folder, saved] of beside) copy(saved, folder);
    for (const [name, value] of values) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
}

// A function that calls `prepare` once and puts that state back at every later call. `prepare` returns the state, or a
// promise of it: an object whose `p` is what setAside takes, with whatever else the cases read. `folders(state)` names the
// folders outside the root that belong to it.
export function preparedOnce(prepare, { folders = () => [], ...options } = {}) {
  let state, putBack;
  const keep = (made) => {
    putBack = setAside(made.p, { ...options, folders: folders(made) });
    return (state = made);
  };
  return () => {
    if (state) {
      putBack();
      return state;
    }
    const made = prepare();
    return made instanceof Promise ? made.then(keep) : keep(made);
  };
}
