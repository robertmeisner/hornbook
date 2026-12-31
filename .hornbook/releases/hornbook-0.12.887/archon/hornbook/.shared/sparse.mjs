// DH-1647: a domain workflow's bash node narrows its linked run worktree to the paths it reads:
//   node .archon/workflows/hornbook/.shared/sparse.mjs <pattern>...
// The patterns are gitignore-style (non-cone sparse checkout). The worktree also keeps every root file, .archon/, .claude/,
// .agents/, the state folder and the files the release ledger lists, and its kept LFS files get their content from the
// local LFS store, never a download. It refuses, changing nothing, in the main worktree and without extensions.worktreeConfig,
// because then git sparse-checkout would narrow the person's own checkout or write that setting into their config.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { stateName, statePath } from './names.mjs';

const refuse = (message) => { console.error(`sparse: ${message}`); process.exit(1); };
const git = (args, input) => {
  const r = spawnSync('git', args, { cwd: root, input, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  if (r.error) refuse(`cannot run git ${args[0]}: ${r.error.message}`);
  return r;
};

const patterns = process.argv.slice(2);
if (!patterns.length) refuse('name the paths this workflow reads: node .archon/workflows/hornbook/.shared/sparse.mjs <pattern>...');
let root = process.cwd();
const top = git(['rev-parse', '--show-toplevel']);
if (top.status !== 0) refuse(`not in a Git worktree: ${top.stderr.trim()}`);
root = top.stdout.trim();

const [gitDir, commonDir] = git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']).stdout.trim().split('\n');
if (gitDir === commonDir) refuse(`${root} is the main worktree; sparse.mjs narrows only a linked run worktree, so a --no-worktree run keeps every file of the person's checkout`);
if (git(['config', '--type=bool', '--get', 'extensions.worktreeConfig']).stdout.trim() !== 'true') {
  refuse('the repository lacks extensions.worktreeConfig = true, without which a sparse checkout would change the whole repository; hb never sets it. Run once in the project checkout: git config extensions.worktreeConfig true');
}

let ledger = {};
const ledgerFile = statePath(root, 'ledger.json');
if (fs.existsSync(ledgerFile)) {
  try { ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8')); } catch (e) { refuse(`cannot read ${ledgerFile}: ${e.message}`); }
}
// A listed path is a literal name: escape the characters a pattern reads as wildcards or escapes.
const listed = Object.keys({ ...ledger.files, ...ledger.preexisting }).map((f) => `/${f.replace(/[\\*?[]/g, '\\$&')}`);
const kept = ['/*', '!/*/', '/.archon/', '/.claude/', '/.agents/', `/${stateName(root)}/`, ...listed, ...patterns];
const set = git(['sparse-checkout', 'set', '--no-cone', '--stdin'], `${kept.join('\n')}\n`);
if (set.status !== 0) refuse(`git sparse-checkout set failed: ${set.stderr.trim()}`);

// `git lfs checkout` without paths would write the left-out files back, so it gets only the LFS files still checked out.
const lfs = git(['ls-files', '-t', '-z', '--', ':(attr:filter=lfs)']).stdout.split('\0').filter((e) => e && !e.startsWith('S ')).map((e) => e.slice(2));
// shortcut: each path goes to git lfs checkout as a pattern, so a name holding a glob character may match more or fail; escape it if one appears.
for (let i = 0; i < lfs.length; i += 1000) {
  const r = git(['lfs', 'checkout', '--', ...lfs.slice(i, i + 1000)]);
  if (r.status !== 0) refuse(`the worktree is narrowed, but git lfs checkout failed, so its LFS files stay pointers: ${r.stderr.trim()}`);
}

const left = git(['ls-files', '-t', '-z']).stdout.split('\0').filter((e) => e.startsWith('S ')).length;
for (const p of patterns) console.log(`sparse: kept ${p}`);
console.log(`sparse: left out ${left} tracked file${left === 1 ? '' : 's'}; kept as well: the root files, .archon/, .claude/, .agents/, ${stateName(root)}/ and ${listed.length} release ledger file${listed.length === 1 ? '' : 's'}`);
