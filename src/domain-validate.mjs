// hb validate --domain <folder> (DH-1617): checks a domain harness folder before it is tagged, with no consuming project.
// It runs the tracked tests of the folder and of the local components its own hornbook.json ships (DH-2229), builds a
// release in a scratch project that extends the folder, and checks that release, then compares the folder's version with
// its newest version tag (DH-1823). It installs no tools, writes nothing in the folder and creates no tag; the scratch
// project is removed in every case.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRelease, builderIdentity, builderRoot, bytesOver, startupRulesLine } from './build.mjs';
import { checkLimitSeconds, gitManifestPaths, loadManifest, parseGitRef } from './manifest.mjs';
import { baseManifestPath, lockPath } from './names.mjs';
import { compareVersions, pinRemote, snapshotGit } from './resolve.mjs';
import { git, readJson, run, writeJson } from './util.mjs';
import { validateRelease } from './validate.mjs';

// Every Git-tracked *.test.mjs file under the folder and under each enabled local component folder its own hornbook.json
// names (DH-2229), each file once, in one node --test call from the folder. Inherited components are not run; a component
// folder outside the folder's Git work tree is named as not run, and a missing one is left to the build step.
// `tests` records what the step covered (DH-3207). It holds no absolute path: folders and files are named as Git names
// them from the top of the repository, and a start error only by its code.
function domainTests(domain, manifest) {
  // The folder from the top of the repository, '' for the top itself, else with a closing /.
  const prefix = (dir) => git(dir, 'rev-parse', '--show-prefix').stdout.replace(/\r?\n$/, '');
  const folder = prefix(domain);
  // Each file's path on this computer, with its name seen from the checked folder.
  const tracked = (dir) => {
    const from = prefix(dir);
    return git(dir, 'ls-files', '-z', '--', '*.test.mjs').stdout.split('\0').filter(Boolean)
      .map((f) => [path.resolve(dir, f), path.posix.relative(`/${folder}`, `/${from}${f}`)]);
  };
  const top = (dir) => git(dir, 'rev-parse', '--show-toplevel').stdout.trim();
  const own = top(domain);
  const all = new Map(tracked(domain));
  const notRun = [];
  for (const [name, c] of Object.entries(manifest.components ?? {})) {
    if (c?.source?.type !== 'local' || c.enabled === false) continue;
    const dir = path.resolve(domain, c.source.path);
    if (!fs.existsSync(dir)) continue;
    if (top(dir) !== own) notRun.push({ name, path: c.source.path });
    else for (const [f, seen] of tracked(dir)) all.set(f, seen);
  }
  const files = [...all.keys()].map((f) => path.relative(domain, f));
  const note = notRun.map((c) => `\ncomponent ${c.path} lies outside the Git work tree: its tests were not run`).join('');
  const commit = git(domain, 'rev-parse', '--verify', '-q', 'HEAD').stdout.trim() || null;
  // Without a commit there is nothing to differ from, although git status lists the added files.
  const status = commit && git(domain, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=no');
  const record = (command, exitCode, reason) => ({
    folder: folder.slice(0, -1) || '.', command, files: [...all.values()].sort(), commit, changed: status?.ok ? status.stdout !== '' : null,
    node: process.version, exitCode, ...(reason && { reason }), notRun: notRun.map((c) => c.name),
  });
  if (!files.length) return { name: 'domain tests', ok: true, detail: `no tracked *.test.mjs file${note}`, tests: record(null, null, 'no tracked *.test.mjs file') };
  const seconds = checkLimitSeconds(manifest);
  const env = { ...process.env };
  // Under a parent node --test run this variable would make the child report to that parent instead of printing.
  delete env.NODE_TEST_CONTEXT;
  const r = run(process.execPath, ['--test', ...files], { cwd: domain, env, allowFail: true, timeout: seconds * 1000 });
  const output = `${r.stdout}${r.stderr}`.trim();
  const command = ['node', '--test'];
  if (r.ok) return { name: 'domain tests', ok: true, detail: `${files.length} test file(s) passed${note}`, tests: record(command, 0) };
  const why = r.error?.code === 'ETIMEDOUT' ? `timed out after ${seconds} s` : r.error ? r.error.message : `exited ${r.status}`;
  const tests = r.error?.code === 'ETIMEDOUT' ? record(command, null, `time limit of ${seconds} s reached`)
    : r.error?.code === 'ENOBUFS' ? record(command, null, 'more output than hb can read')
    : r.error ? record(null, null, `could not start (${r.error.code ?? 'unknown error'})`)
    : r.status === null ? record(command, null, `ended by ${r.signal}`)
    : record(command, r.status);
  return { name: 'domain tests', ok: false, detail: `${why}\n${output}${note}`, tests };
}

const SEMVER = /^\d+\.\d+\.\d+$/;

// The tag to make for the manifest version: fails when that version was not raised above an existing stable v-tag.
function versionTag(domain, manifest) {
  const name = 'version tag';
  const { version } = manifest;
  if (!SEMVER.test(version ?? '')) return { name, ok: false, detail: `version ${JSON.stringify(version)} in hornbook.json is not <major>.<minor>.<patch>; set it before tagging` };
  const tag = `v${version}`;
  const versions = git(domain, 'tag', '--list', 'v*').stdout.split('\n').map((t) => t.trim().slice(1)).filter((v) => SEMVER.test(v)).sort(compareVersions);
  const newest = versions.at(-1);
  const raise = `raise version in hornbook.json above ${newest} and tag that`;
  if (versions.includes(version)) {
    const tagged = git(domain, 'rev-list', '-n', '1', tag).stdout.trim();
    if (tagged && tagged === git(domain, 'rev-parse', 'HEAD').stdout.trim()) return { name, ok: true, detail: `${tag} already tags the checked commit` };
    return { name, ok: false, detail: `${tag} already tags another commit (${tagged.slice(0, 12)}); ${raise}` };
  }
  if (!newest) return { name, ok: true, detail: `no version tag yet: tag ${tag}` };
  if (compareVersions(version, newest) > 0) return { name, ok: true, detail: `tag ${tag} (newest version tag v${newest})` };
  return { name, ok: false, detail: `version ${version} is below the newest version tag v${newest}; ${raise}` };
}

// Who uses the start text of a Claude session and what the harness leaves for its projects (DH-2718). It fails only when that is less than
// the harness's own policy.reserveBytes (DH-2911). A release without that text, such as one for Codex alone, gives no result.
function startupRules(shares, reserve = 0) {
  if (!shares) return [];
  const n = (x) => x.toLocaleString('en-US');
  const { room, used, base, leftOut } = shares;
  const detail = startupRulesLine(shares, ' for the rules of a project that uses this harness') + (leftOut.length ? `; left out: ${leftOut.join(', ')}` : '');
  // A reserve of 0 never fails, also when the rules do not fit: that is what policy.overflow decides.
  const short = reserve > 0 ? reserve - (room - used) : 0;
  if (short <= 0) return [{ name: 'startup rules', ok: true, detail }];
  const why = room - base < reserve
    ? `policy.reserveBytes ${n(reserve)} cannot be reached: the base alone uses ${n(base)} bytes (the policy text, the rules of a shipped profile and the lines hb adds for a setting), which leaves ${n(Math.max(room - base, 0))}; lower the reserve`
    : `policy.reserveBytes keeps ${n(reserve)} bytes free for a project, and this harness uses ${bytesOver(short)}: shorten its policy.append or lower the reserve`;
  return [{ name: 'startup rules', ok: false, detail: `${detail}. ${why}` }];
}

// The pins of the git bases a manifest extends, read before the manifest is checked, because loadManifest gives none for
// one it refuses. It stops without a word at a step it cannot follow: loadManifest then refuses that step with its cause.
function pinBases(file) {
  const bases = {};
  const seen = new Set();
  try {
    while (!seen.has(file)) {
      seen.add(file);
      const ref = readJson(file).extends;
      if (!ref) break;
      let dir;
      if (ref.startsWith('git:')) {
        const { url, constraint, path: sub } = parseGitRef(ref.slice(4));
        const { version, tag, commit } = bases[ref] ?? pinRemote(ref, { url, constraint });
        bases[ref] = { version, tag, commit };
        dir = path.join(snapshotGit({ url }, commit, gitManifestPaths(sub)), sub ?? '');
      } else dir = ref.startsWith('hb:') ? path.join(builderRoot, 'profiles', ref.slice(3)) : path.resolve(path.dirname(file), ref);
      file = baseManifestPath(dir) ?? dir;
    }
  } catch { /* see above */ }
  return bases;
}

export async function validateDomain(folder, { checkRelease = validateRelease } = {}) {
  const domain = path.resolve(folder);
  let manifest;
  try {
    manifest = readJson(path.join(domain, 'hornbook.json'));
  } catch (e) {
    throw new Error(`${domain} has no readable hornbook.json (${e.code ?? e.message}); nothing was built`);
  }
  if (git(domain, 'rev-parse', '--is-inside-work-tree').stdout.trim() !== 'true') {
    throw new Error(`${domain} is not inside a Git work tree; nothing was built`);
  }

  // Rounded up to a whole millisecond, so 0 always means a step that was not run.
  let start = performance.now();
  const seconds = () => Math.ceil(performance.now() - start) / 1000;
  const results = [{ ...domainTests(domain, manifest), seconds: seconds() }];
  let release = null;
  let bases = {};
  const { version, revision } = builderIdentity();
  start = performance.now();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-domain-'));
  try {
    const project = path.join(scratch, 'project');
    fs.mkdirSync(project);
    git(project, 'init', '-q');
    // name and version come from the domain, so the release id is the one a consumer's manifest without its own would get.
    writeJson(path.join(project, 'hornbook.json'), { extends: domain });
    let built;
    try {
      // Resolved once and pinned, so the build takes exactly the commits the result names, also when it fails.
      const pin = (pins) => { bases = pins; writeJson(lockPath(project), { components: {}, bases }); };
      pin(pinBases(path.join(project, 'hornbook.json')));
      pin(loadManifest(project).bases);
      built = await buildRelease(project);
      release = built.id;
      const build = { name: 'build', ok: true, detail: built.id, seconds: seconds() };
      start = performance.now();
      results.push(build, ...startupRules(built.startupRules, loadManifest(project).policy?.reserveBytes).map((r) => ({ ...r, seconds: seconds() })));
    } catch (e) {
      results.push({ name: 'build', ok: false, detail: e.message, seconds: seconds() });
    }
    if (!built) results.push({ name: 'release check', ok: false, detail: 'not run: the build failed', seconds: 0 });
    else {
      start = performance.now();
      try {
        const r = await checkRelease(built.dir, undefined, { allowMissingProvider: true });
        results.push({ name: 'release check', ok: r?.ok === true, detail: r, seconds: seconds() });
      } catch (e) {
        results.push({ name: 'release check', ok: false, detail: e.message, seconds: seconds() });
      }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
  }
  start = performance.now();
  results.push({ ...versionTag(domain, manifest), seconds: seconds() });
  return { domain, release, bases, builder: { version, revision }, ok: results.every((r) => r.ok), results };
}
