import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setupStep } from './setup-saved.mjs';
import { deferredLaunch } from './task-launch.mjs';
import { engineHome } from './archon-home.mjs';
import { parsedModels, providerProfileFacts } from './models.mjs';
export { providerProfileFacts };
import { ledgerProblems, readActive, readRelease } from './project.mjs';
import { lockFingerprint } from './resolve.mjs';
import { toolBinPath, toolPath } from './tools.mjs';
import { hashFile as hashBinary } from './store.mjs';
import { copyFile, git, hashFile, storeDir, treeHash, walk } from './util.mjs';
import { RELEASE_LOCK, stateRel, workflowLayout } from './names.mjs';
import { localGit } from './release-target.mjs';
import { committedState } from './committed-state.mjs';
import { builderIdentity, builderRoot } from './identity.mjs';
import { restoreDetail, runBaselineState, runReleaseCopy } from './release-restore.mjs';

const hostFiles = (root) => walk(root).filter((f) => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
const required = ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json'];
const recovery = 'restore the recorded host bytes locally and register them with hb host import';
const stable = (value) => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])])) : value;
const same = (a, b) => JSON.stringify(stable(a ?? {})) === JSON.stringify(stable(b ?? {}));
const fullHash = (builder) => /^[a-f0-9]{64}$/.test(builder?.hostFingerprint ?? '');
const revision = (builder) => /^[a-f0-9]{40}$/.test(builder?.revision ?? '') && /^[a-f0-9]{64}$/.test(builder?.fingerprint ?? '');
const normal = (bytes) => bytes.toString('latin1').replace(/\r\n/g, '\n');

// The engine is about 110 MB, so this process reads it again only when one of its marks differs (DH-2816). The marks are
// taken before the bytes: a change during the reading then differs at the next question.
const engineHashes = new Map();
function engineHash(file) {
  const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
  const marks = [dev, ino, size, mtimeNs, ctimeNs].join(' ');
  if (engineHashes.get(file)?.marks !== marks) engineHashes.set(file, { marks, hash: hashBinary(file) });
  return engineHashes.get(file).hash;
}

// Windows limits both the child cwd and Git's loose object paths, even with --git-dir .
function withRepository(repo, run) {
  if (process.platform !== 'win32') return run(repo);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'));
  const link = path.join(dir, 'r');
  try {
    fs.symlinkSync(path.resolve(repo), link, 'junction');
    try { return run(link); }
    finally { fs.unlinkSync(link); }
  } finally { fs.rmdirSync(dir); }
}

function gitBytes(cwd, ...args) {
  const r = spawnSync('git', ['--git-dir', '.', ...args], { cwd, env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.error?.message ?? String(r.stderr ?? '').trim()}`);
  return r.stdout;
}

function revisionFiles(repo, builder, paths = ['bin', 'src', 'components/backlog/lib', 'package.json']) {
  const data = gitBytes(repo, 'ls-tree', '-r', '-z', builder.revision, '--', ...paths);
  return data.toString('utf8').split('\0').filter(Boolean).map((line) => {
    const m = /^(100644|100755) blob ([a-f0-9]{40,64})\t(.+)$/.exec(line);
    if (!m) throw new Error('recorded revision contains an unsupported host file');
    return { hash: m[2], file: m[3] };
  });
}

function searchImports(root, files) {
  for (const file of files.filter((f) => f.endsWith('.mjs'))) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const imports = text.matchAll(/^\s*(?:import|export)\s+(?:[^'\"\n]*?\s+from\s*)?['\"](\.{1,2}\/[^'\"]+)['\"]/gm);
    for (const [, specifier] of imports) {
      const target = path.relative(root, path.resolve(root, path.dirname(file), specifier)).split(path.sep).join('/');
      if (!files.includes(target)) throw new Error(`missing host import ${target}`);
    }
  }
}

// The fingerprint covers every file the search for imports reads, so a copy that was searched when it entered the store
// and still has its fingerprint is not searched again. One that differs is, so that the message names a lost file.
export function verifyHost(root, builder, { entering = false } = {}) {
  if (!fullHash(builder) && !revision(builder)) throw new Error(`release has no complete host fingerprint or recorded revision; ${recovery}`);
  try {
    const files = hostFiles(root);
    if (required.some((f) => !files.includes(f)) || files.some((f) => !fs.lstatSync(path.join(root, f)).isFile())) throw new Error('missing or non-regular host file');
    const differs = fullHash(builder) && treeHash(root, files) !== builder.hostFingerprint;
    if (entering || differs || !fullHash(builder)) searchImports(root, files);
    if (differs) throw new Error('host fingerprint differs');
    if (!fullHash(builder)) {
      withRepository(path.join(root, '.git'), (repo) => {
        const entries = revisionFiles(repo, builder);
        if (JSON.stringify(entries.map((e) => e.file).sort()) !== JSON.stringify(files)) throw new Error('recorded revision host files differ');
        for (const { hash, file } of entries) {
          if (normal(gitBytes(repo, 'cat-file', 'blob', hash)) !== normal(fs.readFileSync(path.join(root, file)))) throw new Error(`recorded revision differs: ${file}`);
        }
      });
      if (treeHash(root, files.filter((f) => /^(bin|src)\/|^package\.json$/.test(f))) !== builder.fingerprint) throw new Error('builder fingerprint differs');
    }
  } catch (e) { throw new Error(`host ${root} is unavailable or changed (${e.message}); ${recovery}`); }
  return root;
}

export function hostPath(builder, env = process.env) {
  if (!fullHash(builder) && !revision(builder)) throw new Error(`release has no complete host fingerprint or recorded revision; ${recovery}`);
  return path.join(storeDir(env), 'hosts', fullHash(builder) ? builder.hostFingerprint : `revision-${builder.revision}-${builder.fingerprint}`);
}

const holds = (source, builder) => {
  if (!fullHash(builder)) return false;
  try { verifyHost(source, builder); return true; } catch { return false; }
};

// The user guide goes along with a copy, because a workflow step's hb is that copy (DH-3173). hostFiles leaves it out, so
// recorded fingerprints hold and a copy from before gets it here. The pages are those of the code the copy holds: the source's
// own, or those of the recorded revision. A copy that cannot get them still works, and `hb guide <page>` says what it lacks.
// This hb knows its own code from its identity, so a copy it cannot serve costs no walk of the checkout at every command.
const GUIDE = ['docs/guide.md', 'docs/guide'];
function bringGuide(source, builder, dest) {
  if (fs.existsSync(path.join(dest, GUIDE[0]))) return;
  let temp;
  try {
    const held = path.resolve(source) === builderRoot ? builderIdentity().hostFingerprint === builder.hostFingerprint : holds(source, builder);
    if (!held && !revision(builder)) return;
    temp = fs.mkdtempSync(path.toNamespacedPath(path.join(path.dirname(dest), '.import-')));
    if (held) {
      const files = [GUIDE[0], ...walk(path.join(source, GUIDE[1])).map((f) => `${GUIDE[1]}/${f}`)];
      for (const file of files) if (fs.lstatSync(path.join(source, file)).isFile()) copyFile(path.join(source, file), path.join(temp, file));
    } else {
      const repo = git(source, 'rev-parse', '--absolute-git-dir').stdout.trim();
      for (const { hash, file } of revisionFiles(repo, builder, GUIDE)) {
        fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
        fs.writeFileSync(path.join(temp, file), gitBytes(repo, 'cat-file', 'blob', hash));
      }
    }
    if (process.platform !== 'win32') for (const file of walk(temp)) fs.chmodSync(path.join(temp, file), 0o444);
    fs.renameSync(path.join(temp, 'docs'), path.join(dest, 'docs'));
  } catch { /* No pages in the source, a read-only store, or another hb was first. */ } finally {
    try { if (temp) fs.rmSync(temp, { recursive: true, force: true }); } catch { /* A left-over folder stops no command. */ }
  }
}

// Makes the copy of the recorded hb ready: imports it when it is not there, verifies it, and gives it the guide.
export function importHost(source, builder, env = process.env) {
  const dest = importCode(source, builder, env);
  bringGuide(source, builder, dest);
  return dest;
}

function importCode(source, builder, env) {
  if (!fullHash(builder) && !revision(builder)) throw new Error(`release has no complete host fingerprint or recorded revision; ${recovery}`);
  const parent = path.join(storeDir(env), 'hosts');
  const dest = hostPath(builder, env);
  fs.mkdirSync(parent, { recursive: true });
  if (fs.existsSync(dest)) return verifyHost(dest, builder);
  const temp = fs.mkdtempSync(path.toNamespacedPath(path.join(parent, '.import-')));
  try {
    if (holds(source, builder)) {
      for (const file of hostFiles(source)) copyFile(path.join(source, file), path.join(temp, file));
    } else {
      if (!revision(builder)) throw new Error(`matching host source is unavailable in ${source}; ${recovery}`);
      const store = path.join(temp, '.git');
      // Git init resolves junctions, so Windows writes need a physically short path.
      const repo = process.platform === 'win32' ? fs.mkdtempSync(path.join(os.tmpdir(), 'hb-')) : store;
      try {
        if (repo === store) fs.mkdirSync(store);
        gitBytes(repo, 'init', '--bare', '--quiet');
        try { gitBytes(repo, '-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--depth=1', '--no-tags', '--no-write-fetch-head', path.resolve(source), builder.revision); }
        catch { throw new Error(`recorded revision ${builder.revision} is unavailable in ${source}; ${recovery}`); }
        gitBytes(repo, 'update-ref', 'refs/hb/host', builder.revision);
        for (const { hash, file } of revisionFiles(repo, builder)) {
          const target = path.join(temp, file);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, gitBytes(repo, 'cat-file', 'blob', hash));
        }
        if (repo !== store) fs.cpSync(repo, store, { recursive: true, force: false, errorOnExist: true });
      } finally {
        if (repo !== store) fs.rmSync(repo, { recursive: true, force: true });
      }
    }
    verifyHost(temp, builder, { entering: true });
    try { fs.renameSync(temp, dest); } catch (e) { if (!fs.existsSync(dest)) throw e; }
    verifyHost(dest, builder);
    if (process.platform !== 'win32') for (const file of hostFiles(dest)) fs.chmodSync(path.join(dest, file), 0o444);
    return dest;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

// release.json is not covered by the content hash, so a field a run operation reads must be proven by something the
// release does record. Tools are proven by the lock file, whose fingerprint the trusted activation records: rebuilding
// it from the pinned components must reproduce exactly the fingerprint release.json names. The executable names are a
// project setting, so they cannot be derived; they are accepted only as a file name, or one folder and a file name,
// under the pinned version.
export function releaseTools(release, dir) {
  const id = release?.id ?? '(unknown)';
  const artifact = dir;
  const refuse = (why, next = `restore ${artifact} from the recorded local release and retry`) => { throw new Error(`release ${id} tools cannot be verified from its pinned lock (${why}); nothing was started and no receipt was written; ${next}`); };
  const tools = release?.tools ?? {};
  const names = Object.keys(tools);
  if (!names.length) return {};
  let lock;
  try { lock = JSON.parse(fs.readFileSync(path.join(dir, RELEASE_LOCK), 'utf8')); } catch { refuse(`${RELEASE_LOCK} is missing or unreadable`); }
  let fingerprint;
  try { fingerprint = lockFingerprint(lock?.components ?? {}, lock?.bases ?? {}); } catch { refuse('its lock is malformed'); }
  if (fingerprint !== release.lockFingerprint) refuse('its lock does not hash to the recorded lock fingerprint');
  const pinned = Object.entries(lock?.components ?? {}).filter(([, component]) => component?.kind === 'tool').map(([name]) => name).sort();
  if (JSON.stringify(pinned) !== JSON.stringify([...names].sort())) refuse(`release.json records ${names.sort().join(', ')} but the lock pins ${pinned.join(', ') || 'no tools'}`);
  const out = {};
  for (const name of names) {
    const tool = tools[name] ?? {};
    const entry = lock.components[name];
    if (tool.version !== entry.version) refuse(`${name} records version ${JSON.stringify(tool.version)} but the lock pins ${JSON.stringify(entry.version)}`);
    if (!tool.bin || typeof tool.bin !== 'object' || !Object.keys(tool.bin).length) refuse(`${name} records no executable names`);
    for (const [platform, file] of Object.entries(tool.bin)) {
      if (!toolBinPath(file)) refuse(`${name} records an unsafe executable name for ${platform}`);
    }
    // Archon is the tool this host actually executes for run operations. The lock pins the downloaded asset bytes,
    // not an arbitrary executable name from release.json; an archive digest cannot prove its extracted executable.
    if (name === 'archon') {
      const platform = `${process.platform}-${process.arch}`;
      const expected = entry.assets?.[platform]?.sha256;
      const file = tool.bin[platform];
      if (!file || !/^[a-f0-9]{64}$/.test(expected ?? '')) refuse(`${name} executable for ${platform} has no pinned asset digest`);
      let actual;
      try { actual = engineHash(toolPath(name, tool)); } catch (e) {
        // The file lives in this computer's own store, not in the release, so a missing one is a download (DH-2703).
        refuse(`${name} executable for ${platform} is missing or unreadable`, e.code === 'ENOENT' ? 'run hb tools, which downloads the tools of the active release only, and try again' : undefined);
      }
      if (actual !== expected) refuse(`${name} executable for ${platform} does not match the pinned asset bytes; restore the recorded executable (an archive digest cannot verify extracted bytes)`);
    }
    out[name] = { ...tool, version: entry.version };
  }
  return out;
}

// The fields a check, wait, launch or delivery reads from release.json, derived from the release's own recorded files:
// gates and sessions from the rendered workflows (inside the content hash) through the parser of the host recorded for
// the release, node provider bindings from the same workflows, and tools from the pinned lock. Any release.json field
// the operation uses must match; a field that cannot be derived refuses the operation before provider work or a receipt.
// A workflow that declares no session carries no fact to prove, so an omitted or empty entry loses nothing.
const bound = (m) => Object.fromEntries(Object.entries(m ?? {}).filter(([, nodes]) => nodes && Object.keys(nodes).length));

// The refusal a verified retained host's own releaseTools gives for a release, or null when it accepts the tools. An
// older host may predate a tool-name rule the release relies on (DH-1712). A snapshot without that export, or one that
// cannot be imported, gives null, so its run is still handed to it as before.
export async function retainedToolsRefusal(snapshot, bound) {
  let retained;
  try { retained = await import(pathToFileURL(path.join(snapshot, 'src/host.mjs')).href); } catch { return null; }
  if (typeof retained.releaseTools !== 'function') return null;
  try { retained.releaseTools(bound.release, bound.dir); return null; } catch (e) { return String(e?.message ?? e); }
}

export function releaseFacts(release, dir, parser = {}) {
  const id = release?.id ?? '(unknown)';
  const artifact = dir;
  const refuse = (field, why) => { throw new Error(`release ${id} ${field} cannot be verified from its recorded release files (${why}); nothing was started and no receipt was written; restore ${artifact} from the recorded local release and retry`); };
  if (!release || typeof release !== 'object') refuse('metadata', 'release.json is unreadable');
  if (typeof parser.checkGateRules !== 'function') refuse('gates', 'the recorded builder cannot parse rendered workflows; retain its host snapshot with hb host import');
  const root = path.join(dir, workflowLayout(dir).release);
  const parseNodes = typeof parser.parseNodes === 'function' ? parser.parseNodes : null;
  const gates = {};
  const sessions = {};
  const models = {};
  for (const file of walk(root).filter((f) => f.endsWith('.yaml'))) {
    const name = path.basename(file, '.yaml');
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    models[name] = {};
    try { gates[name] = parser.checkGateRules(name, text); } catch (e) { refuse(`gates for ${name}`, e.message); }
    if (typeof parser.checkSessionRules === 'function') {
      try { sessions[name] = parser.checkSessionRules(name, text); } catch (e) { refuse(`sessions for ${name}`, e.message); }
    } else if (release.sessions?.[name] && Object.keys(release.sessions[name]).length) {
      refuse(`sessions for ${name}`, 'the recorded builder cannot read them; retain its host snapshot with hb host import');
    }
    if (parseNodes) {
      try { models[name] = parsedModels(parseNodes, text); } catch (e) { refuse(`archon.models for ${name}`, e.message); }
    }
  }
  if (!same(release.gates ?? {}, gates)) refuse('gates', 'release.json disagrees with the gates in its rendered workflows');
  if (typeof parser.checkSessionRules === 'function' && !same(bound(release.sessions), bound(sessions))) refuse('sessions', 'release.json disagrees with the sessions in its rendered workflows');
  const recorded = release.archon?.models;
  const picks = (mapping) => Object.fromEntries(Object.entries(mapping ?? {}).map(([workflow, nodes]) => [workflow, Object.fromEntries(Object.entries(nodes ?? {}).map(([node, pick]) => [node, { provider: pick?.provider ?? null, model: pick?.model ?? null }]))]));
  if (recorded && Object.keys(recorded).length) {
    if (!parseNodes) refuse('archon.models', 'the recorded builder cannot read node bindings; retain its host snapshot with hb host import');
    if (!same(picks(recorded), picks(models))) refuse('archon.models', 'release.json disagrees with the provider bindings in its rendered workflows');
  } else if (Object.values(models).some((workflow) => Object.keys(workflow).length)) {
    refuse('archon.models', 'its rendered workflows bind node models but release.json records no mapping');
  }
  const providerProfiles = providerProfileFacts(release, dir, parser);
  return { gates, sessions, models, tools: releaseTools(release, dir), ...(providerProfiles && { providerProfiles }) };
}

// The checkout's active record against `recorded` (by default the one committed at HEAD): null when they agree or HEAD
// holds no readable record, else the two releases. hb upgrade writes the checkout's record before it is committed.
export function activeDrift(project, recorded = committedActive(project)) {
  if (!recorded || typeof recorded !== 'object') return null;
  const current = readActive(project);
  if (['release', 'content', 'lockFingerprint', 'builder'].every((k) => JSON.stringify(current[k]) === JSON.stringify(recorded[k]))) return null;
  return { checkout: current.release ?? null, head: recorded.release ?? null };
}

function committedActive(project) {
  const result = committedState(project, 'HEAD', 'active.json');
  if (!result.ok) return null;
  try { return JSON.parse(result.stdout); } catch { return null; }
}

// The commit a run's release is bound to: its baseline, or for a hornbook-conflict run on a task branch one release behind
// (DH-1701) the integration head its provenance names, when that head is a commit of `integrationRef` (the route's ref of
// the integration branch hb run launched it for) and, when the run delivered a merge `head`, that merge's second parent.
// provenance.json alone proves nothing; the integration branch and the merge's parents are outside the run's reach.
export function releaseAnchor(project, { baseline, provenance, integrationRef, head } = {}) {
  const at = provenance?.integrationHead;
  if (provenance?.workflow !== 'hornbook-conflict' || typeof at !== 'string' || !/^[a-f0-9]{40,64}$/.test(at) || typeof integrationRef !== 'string' || !integrationRef) return baseline;
  if (!git(project, 'merge-base', '--is-ancestor', at, integrationRef).ok) return baseline;
  if (head && git(project, 'rev-parse', '--verify', '--quiet', `${head}^2`).stdout.trim() !== at) return baseline;
  return at;
}

// Bind the host to the activation at the run's own Git baseline (or its release anchor), not the unhashed release.json builder.
export function hostRelease(project, { baseline = 'HEAD', provenance, query = false, integrationRef, head } = {}) {
  // `retirable` marks a refusal hb run --retire settles for an ended run: its release or baseline commit is not here.
  const refuse = (why, retirable = false) => { throw Object.assign(new Error(`${why}; restore the recorded release and its baseline before retrying`), retirable ? { retirable } : {}); };
  if (baseline !== 'HEAD' && !/^[a-f0-9]{40,64}$/.test(baseline ?? '')) refuse('run baseline is missing or ambiguous');
  const anchor = provenance ? releaseAnchor(project, { baseline, provenance, integrationRef, head }) : baseline;
  if (anchor !== 'HEAD' && !localGit(project)('cat-file', '-e', `${anchor}^{commit}`).ok) refuse(`run baseline commit ${anchor} is not in this checkout`, true);
  const at = (file) => {
    const result = (provenance ? runBaselineState : committedState)(project, anchor, `${file}.json`);
    if (result.unavailable) refuse(result.unavailable);
    // Before the first commit there is nothing to restore: the person's next step is that commit (DH-3065).
    const setup = !result.ok && anchor === 'HEAD' && setupStep(project);
    if (setup?.state === 'uncommitted') throw Object.assign(new Error(setup.line), { oneLine: true, step: setup.step });
    if (!result.ok) refuse(`run baseline has no ${file} record`);
    try { return JSON.parse(result.stdout); } catch { return refuse(`run baseline has an unreadable ${file} record`); }
  };
  const active = at('active');
  const ledger = at('ledger');
  if (!active?.release || ledger?.release !== active.release) refuse('baseline release and ledger do not agree');
  if (!provenance && !query) {
    if (activeDrift(project, active)) throw deferredLaunch('active release differs from the project baseline; the change of the release is not committed here, and git status lists its files: commit and push them, then start again');
  } else if (provenance) {
    if (provenance.release !== active.release || provenance.lockFingerprint !== active.lockFingerprint || JSON.stringify(provenance.builder) !== JSON.stringify(active.builder)) refuse('run provenance differs from its baseline activation');
  }
  let found;
  // A run's release is brought back when its folder is gone (DH-3179); the active release has a recovery of its own.
  try { found = provenance ? runReleaseCopy(project, active.release, console.error) : readRelease(project, active.release); } catch { refuse(`release ${active.release} is altered or unreadable`); }
  if (found.missing) {
    const { entries } = found;
    const held = entries && (entries.length ? `it holds ${entries.slice(0, 10).join(', ')}${entries.length > 10 ? ` and ${entries.length - 10} more` : ''}` : 'it is empty');
    refuse(entries ? `release ${active.release} folder ${stateRel(project, `releases/${active.release}`)} has no release.json (${held})` : `release ${active.release} is missing${restoreDetail(found)}`, !found.incomplete);
  }
  if (found.mismatch || found.release.id !== active.release || found.release.content !== active.content || found.release.lockFingerprint !== active.lockFingerprint) refuse(`release ${active.release} is altered`);
  const problems = ledgerProblems(found.release, found.dir, ledger, project);
  if (problems.length) refuse(`release ${active.release} differs from the baseline ledger: ${problems.join(', ')}`);
  if (!fullHash(active.builder) && !revision(active.builder)) refuse(`release ${active.release} has no complete host identity`);
  return { release: found.release, dir: found.dir, builder: active.builder };
}

// The Archon record contracts this reader can prove. A run is read with the engine and home its own release pinned
// (DH-1152), while the query and the active release are each verified against their own recorded identity, so a
// rollback to another engine leaves the historical record readable.
export const RECOVERY_ENGINES = ['0.14.0', '0.17.1', '0.17.2', '0.18.0', '0.19.0', '0.20.2', '0.21.2'];

export function recoveryBinding(project, query, active, historical = query) {
  const identity = (bound) => {
    const tool = releaseTools(bound.release, bound.dir).archon;
    const lock = JSON.parse(fs.readFileSync(path.join(bound.dir, RELEASE_LOCK), 'utf8'));
    if (!tool || !RECOVERY_ENGINES.includes(tool.version)) {
      throw new Error(`recovery requires a verified Archon record contract (${RECOVERY_ENGINES.join(' or ')}); this release pins ${tool?.version ?? 'no Archon version'}`);
    }
    return { tool, component: lock.components.archon, platform: `${process.platform}-${process.arch}` };
  };
  const originalActive = readActive(project);
  identity(query);
  identity(active);
  const source = identity(historical);
  const bin = fs.realpathSync(toolPath('archon', source.tool));
  const home = engineHome(source.tool.version);
  const binaryHash = engineHash(bin);
  const releases = [query, active, historical].map((bound) => ({ ...bound, lockHash: hashFile(path.join(bound.dir, RELEASE_LOCK)) }));
  const verify = () => {
    try {
      if (!same(readActive(project), originalActive)) throw new Error('active release changed');
      for (const bound of releases) {
        const now = readRelease(project, bound.release.id);
        if (now.missing || now.mismatch || !same(now.release, bound.release) || hashFile(path.join(bound.dir, RELEASE_LOCK)) !== bound.lockHash) throw new Error('verified release or lock changed');
      }
      if (fs.realpathSync(toolPath('archon', source.tool)) !== bin || engineHash(bin) !== binaryHash) throw new Error('run engine changed');
    } catch (e) {
      throw Object.assign(new Error(`recovery binding invalidated (${e.message}); stop recording and inspect any completed writes`), { recoveryBinding: true });
    }
  };
  verify();
  return { bin, home, verify };
}
