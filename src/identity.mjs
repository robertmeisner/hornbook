// Which hb this is: its version, a hash of its own code, its commit when that code is committed, and the source
// fingerprint of everything a release takes from it. Every hb command asks it (the release gate compares it with the hb
// that built the project's release), so it is kept cheap: computed once per process, and reused across processes while
// no file of those folders and no commit of the clone changed (a stamp of names, sizes, times and HEAD, under the hb home).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, hashBytes, hashFile, readJson, sha256, storeDir, treeHash, walk, writeJsonAtomic } from './util.mjs';

// In a Bun-compiled hb (scripts/build-hb-binary.mjs) every module's import.meta.url is the binary's entry under /$bunfs
// (B:/~BUN on Windows, where the URL carries the tilde encoded as file:///B:/%7EBUN/), so hb's own files, the scripts it
// starts included, are read from the folder that holds the binary.
export const isCompiledUrl = (url) => /^file:\/\/\/(\$bunfs|B:\/(~|%7e)BUN)\//i.test(url);
export const compiled = isCompiledUrl(import.meta.url);
export const builderRoot = compiled ? path.dirname(process.execPath) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUN = !!process.versions.bun;
// Under Bun, process.execPath given a script runs it only with BUN_BE_BUN=1, and any Bun-compiled program (hb, Archon,
// the claude CLI) that inherits the switch starts as the Bun command line instead. So the switch reaches only the script
// being started: this process drops the one it was started with, and startEnv sets it per start.
if (BUN) delete process.env.BUN_BE_BUN;

// The environment option of a process.execPath start, spread before `windowsHide: true`: under Node nothing, so the
// start is unchanged; under Bun `env` (default process.env) with BUN_BE_BUN=1 for a JavaScript file or inline script,
// and without it for hb started as a command (`script: false`), whatever switch the given environment holds.
export function startEnv(env, { script = true, bun = BUN } = {}) {
  if (!bun) return {};
  const { BUN_BE_BUN, ...rest } = env ?? process.env;
  return { env: script ? { ...rest, BUN_BE_BUN: '1' } : rest };
}

// Everything a release takes from this hb: its code, the components and profiles a release installs from, the model
// sets its workflows take models from, the guide's sources (docs/guide.md and the topic files in docs/guide/) and the
// model guidance it ships. An hb update that changes only a skill or a policy rule changes it, so the gates see that
// update too. docs/costs.md is left out: it only feeds a release's cost estimate and changes after every batch of runs.
const SOURCE = ['bin', 'src', 'package.json', 'components', 'profiles', 'model-sets', 'docs/guide.md', 'docs/guide', 'docs/agent-guide.md', 'docs/model-guidance.json'];
// The code a run host needs (hostFingerprint, src/host.mjs).
const CODE = ['bin', 'src', 'components/backlog/lib', 'package.json'];

// The files under these paths (folders walked, files as they are), relative to the hb folder.
const listed = (paths) => paths.flatMap((p) => {
  const full = path.join(builderRoot, p);
  return fs.statSync(full, { throwIfNoEntry: false })?.isDirectory() ? walk(full).map((f) => `${p}/${f}`) : fs.existsSync(full) ? [p] : [];
}).sort();

// The commit HEAD names, read from the git files without starting git; null without a readable repository.
function headOf(root) {
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) gitDir = path.resolve(root, fs.readFileSync(gitDir, 'utf8').match(/^gitdir:\s*(.+?)\s*$/m)[1]);
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = /^ref: (.+)$/.exec(head)?.[1];
    if (!ref) return head;
    let common = gitDir;
    try { common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()); } catch { /* a main checkout */ }
    for (const d of [gitDir, common]) { try { return `${ref} ${fs.readFileSync(path.join(d, ref), 'utf8').trim()}`; } catch { /* packed */ } }
    return `${ref} ${fs.readFileSync(path.join(common, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`)) ?? 'none'}`;
  } catch { return null; }
}

// The full identity a release records as its builder: fingerprint (bin, src, package.json), hostFingerprint (with
// components/backlog/lib), revision (HEAD when that code is committed, else null) and source. source is 'git:' and a
// hash of HEAD's ids for the SOURCE paths when no tracked file of them has changed, so files git does not track (an
// editor's swap file, ignored or not) do not count; else 'files:' and a hash of their files (an hb without git, or with
// uncommitted changes). revision keeps counting untracked code files, as src/host.mjs and the trial sandbox expect.
function compute({ writeCache, files }) {
  // No optional lock: a status stopped mid-way would leave .git/index.lock in a shared hb clone and refuse its update.
  const statusCommand = writeCache ? ['--no-optional-locks', 'status'] : ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status'];
  // Inside another project's checkout, such as its node_modules, HEAD names that project's commit and not hb's: only the
  // top of a checkout has an empty prefix, and only there is the commit hb's own.
  const head = git(builderRoot, 'rev-parse', 'HEAD', '--show-prefix');
  const [commit, prefix] = head.stdout.split(/\r?\n/);
  const own = head.ok && prefix === '';
  const status = own ? git(builderRoot, ...statusCommand, '--porcelain', '--untracked-files=no', '--', ...SOURCE) : null;
  const tracked = !!status?.ok && status.stdout.trim() === '';
  const clean = own && git(builderRoot, ...statusCommand, '--porcelain', '--', ...CODE).stdout.trim() === '';
  // Only the SOURCE paths this checkout holds: a builder without docs/guide/ has no HEAD:docs/guide id to ask for.
  const ids = tracked ? git(builderRoot, 'rev-parse', ...SOURCE.filter((p) => fs.existsSync(path.join(builderRoot, p))).map((p) => `HEAD:${p}`)) : null;
  // Finish Git synchronously inside the caller's local Git context. Only the probe awaits file I/O.
  const revision = clean ? commit : null;
  const source = ids?.ok ? `git:${sha256(ids.stdout)}` : null;
  if (files && !writeCache) return probeDigests(files).then(digests => assemble(files, revision, source, digests));
  return assemble(files, revision, source, new Map());
}

async function probeDigests(files) {
  const digests = new Map();
  const pending = files.values();
  async function readNext() {
    for (const relative of pending) {
      const file = path.join(builderRoot, relative);
      digests.set(file, hashBytes(await fs.promises.readFile(file)));
    }
  }
  await Promise.all(Array.from({ length: 4 }, readNext));
  return digests;
}

function assemble(files, revision, source, digests) {
  const digest = file => {
    if (!digests.has(file)) digests.set(file, hashFile(file));
    return digests.get(file);
  };
  const version = readJson(path.join(builderRoot, 'package.json')).version;
  // The probe already has the sorted SOURCE list, including both narrower trees.
  const inputs = paths => files ? files.filter(f => paths.some(p => f === p || f.startsWith(p + '/'))) : listed(paths);
  const fingerprint = treeHash(builderRoot, inputs(['bin', 'src', 'package.json']), digest);
  const hostFingerprint = treeHash(builderRoot, inputs(CODE), digest);
  const sourceContent = treeHash(builderRoot, files ?? listed(SOURCE), digest);
  return {
    version, fingerprint, hostFingerprint,
    revision,
    sourceContent,
    source: source ?? `files:${sourceContent}`,
  };
}

// A compiled hb is the source it was built from: the build computes that identity with Node and records it in the
// binary (bun build --define), so a copy of the binary beside other files still names its own build. Rebuild after an
// update of the files beside it. Undefined in source.
/* global HB_BUILT_IDENTITY */
const BUILT = typeof HB_BUILT_IDENTITY === 'undefined' ? null : HB_BUILT_IDENTITY;

// Kept per process and per stamp: a call after a file or HEAD changed (a test that edits a copy) computes it again.
let memo = null;
export function builderIdentity({ writeCache = true, probe = false } = {}) {
  if (BUILT) return BUILT;
  const files = listed(SOURCE);
  const stampOf = () => sha256(`${headOf(builderRoot)}\n${files.map((f) => { const s = fs.statSync(path.join(builderRoot, f)); return `${f} ${s.size} ${s.mtimeMs}`; }).join('\n')}`);
  let stamp = memo ? stampOf() : null;
  if (memo && memo.stamp === stamp) return memo.identity;
  const file = path.join(storeDir(), 'identity-cache.json');
  let cache = {};
  try { cache = readJson(file, {}); } catch { cache = {}; }
  const hit = cache[builderRoot];
  // A one-shot, read-only worker with no cache entry has nothing to compare a stamp with.
  const readOnlyProbe = probe && !writeCache;
  if (!readOnlyProbe || hit) stamp ??= stampOf();
  const valid = hit && hit.stamp === stamp && hit.identity?.version && hit.identity.source && hit.identity.sourceContent;
  if (readOnlyProbe && !valid) return compute({ writeCache, files });
  const identity = valid ? hit.identity : compute({ writeCache, files: probe ? files : undefined });
  if (writeCache && identity !== hit?.identity) {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); writeJsonAtomic(file, { ...cache, [builderRoot]: { stamp, identity } }); } catch { /* the next process computes it again */ }
  }
  memo = { stamp, identity };
  return identity;
}

// --- comparing two hbs ---

const versionParts = (v) => String(v ?? '').split('.').map((n) => Number.parseInt(n, 10) || 0);
export const compareVersions = (a, b) => { const [x, y] = [versionParts(a), versionParts(b)]; for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return 0; };

// An hb as people see it: its version and the start of its source fingerprint (of its code fingerprint for a release
// recorded before the source was).
export const hbId = (b) => {
  const id = String(b?.source ?? b?.fingerprint ?? '').replace(/^(?:git|files):/, '').slice(0, 12);
  return b ? `${b.version ?? 'unknown'}${id ? ` (${id})` : ''}` : 'unknown';
};

// Built from committed files: a commit, and a source read from it (a release recorded before the source has none).
const fromCommit = (b) => !!b.revision && !String(b.source ?? '').startsWith('files:');

// This hb against the hb that built a release: 'same', 'newer' (this hb is newer), 'older' or 'unknown'. Equal sources
// are the same hb; otherwise the version decides, and at the same version the ancestry of the two commits in this hb's
// own repository, where both were built from committed files.
export function compareHb(me, built, repo = builderRoot) {
  if (!built?.version || !me?.version) return 'unknown';
  // A legacy code fingerprint cannot prove that the release's other source files match.
  const id = (b) => (built.source ? b.source : b.fingerprint);
  if ((!me.source || built.source) && id(built) && id(built) === id(me)) return 'same';
  const v = compareVersions(me.version, built.version);
  if (v) return v > 0 ? 'newer' : 'older';
  if (me.source && !built.source) return 'unknown';
  if (built.sourceContent && me.sourceContent && built.sourceContent === me.sourceContent) return 'same';
  if (fromCommit(me) && fromCommit(built) && me.revision !== built.revision) {
    if (git(repo, 'merge-base', '--is-ancestor', built.revision, me.revision).ok) return 'newer';
    if (git(repo, 'merge-base', '--is-ancestor', me.revision, built.revision).ok) return 'older';
  }
  return 'unknown';
}

// Why compareHb said 'unknown' for two hbs of the same version, as it is in this case.
export function unknownWhy(me, built, repo = builderRoot) {
  const at = `the same version ${me.version} with other content`;
  if (!built.source && me.source) return `${at}, and the release records only a code fingerprint, not its complete source`;
  if (!fromCommit(me) || !fromCommit(built)) return `${at}, and ${fromCommit(me) ? 'the hb that built the release' : 'this hb'} ran from files git has not committed (or without git), so there is no commit to compare`;
  if (me.revision === built.revision) return `${at} on the same commit ${me.revision.slice(0, 12)} (files git does not track differ)`;
  if (!git(repo, 'cat-file', '-e', `${built.revision}^{commit}`).ok) return `${at}, and this hb's repository does not have commit ${built.revision.slice(0, 12)} that built the release (a shallow clone, or a commit made in another clone)`;
  return `${at} on commits ${built.revision.slice(0, 12)} and ${me.revision.slice(0, 12)}, neither of which contains the other here (different branches, or history a shallow clone cut short)`;
}

// `hb --version`'s one line: the revision is unknown when builderIdentity has none (dirty identity files or no HEAD).
export const versionLine = (identity) => `hb ${identity.version} revision ${identity.revision ?? 'unknown'}`;
