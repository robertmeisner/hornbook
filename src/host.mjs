import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ledgerProblems, readActive, readRelease } from './project.mjs';
import { copyFile, git, storeDir, treeHash, walk } from './util.mjs';

const hostFiles = (root) => walk(root).filter((f) => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
const required = ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json'];
const recovery = 'restore the recorded host bytes locally and register them with hb host import';
const fullHash = (builder) => /^[a-f0-9]{64}$/.test(builder?.hostFingerprint ?? '');
const revision = (builder) => /^[a-f0-9]{40}$/.test(builder?.revision ?? '') && /^[a-f0-9]{64}$/.test(builder?.fingerprint ?? '');
const normal = (bytes) => bytes.toString('latin1').replace(/\r\n/g, '\n');

function gitBytes(args, cwd) {
  const r = spawnSync('git', args, { cwd, env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${String(r.stderr ?? '').trim()}`);
  return r.stdout;
}

function revisionFiles(repo, builder) {
  const data = gitBytes(['--git-dir', repo, 'ls-tree', '-r', '-z', builder.revision, '--', 'bin', 'src', 'components/backlog/lib', 'package.json']);
  return data.toString('utf8').split('\0').filter(Boolean).map((line) => {
    const m = /^(100644|100755) blob ([a-f0-9]{40,64})\t(.+)$/.exec(line);
    if (!m) throw new Error('recorded revision contains an unsupported host file');
    return { hash: m[2], file: m[3] };
  });
}

export function verifyHost(root, builder) {
  if (!fullHash(builder) && !revision(builder)) throw new Error(`release has no complete host fingerprint or recorded revision; ${recovery}`);
  try {
    const files = hostFiles(root);
    if (required.some((f) => !files.includes(f)) || files.some((f) => !fs.lstatSync(path.join(root, f)).isFile())) throw new Error('missing or non-regular host file');
    for (const file of files.filter((f) => f.endsWith('.mjs'))) {
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      const imports = text.matchAll(/^\s*(?:import|export)\s+(?:[^'\"\n]*?\s+from\s*)?['\"](\.{1,2}\/[^'\"]+)['\"]/gm);
      for (const [, specifier] of imports) {
        const target = path.relative(root, path.resolve(root, path.dirname(file), specifier)).split(path.sep).join('/');
        if (!files.includes(target)) throw new Error(`missing host import ${target}`);
      }
    }
    if (fullHash(builder)) {
      if (treeHash(root, files) !== builder.hostFingerprint) throw new Error('host fingerprint differs');
    } else {
      const repo = path.join(root, '.git');
      const entries = revisionFiles(repo, builder);
      if (JSON.stringify(entries.map((e) => e.file).sort()) !== JSON.stringify(files)) throw new Error('recorded revision host files differ');
      for (const { hash, file } of entries) {
        if (normal(gitBytes(['--git-dir', repo, 'cat-file', 'blob', hash])) !== normal(fs.readFileSync(path.join(root, file)))) throw new Error(`recorded revision differs: ${file}`);
      }
      if (treeHash(root, files.filter((f) => /^(bin|src)\/|^package\.json$/.test(f))) !== builder.fingerprint) throw new Error('builder fingerprint differs');
    }
  } catch (e) { throw new Error(`host ${root} is unavailable or changed (${e.message}); ${recovery}`); }
  return root;
}

export function hostPath(builder, env = process.env) {
  if (!fullHash(builder) && !revision(builder)) throw new Error(`release has no complete host fingerprint or recorded revision; ${recovery}`);
  return path.join(storeDir(env), 'hosts', fullHash(builder) ? builder.hostFingerprint : `revision-${builder.revision}-${builder.fingerprint}`);
}

export function importHost(source, builder, env = process.env) {
  if (!fullHash(builder) && !revision(builder)) throw new Error(`release has no complete host fingerprint or recorded revision; ${recovery}`);
  const parent = path.join(storeDir(env), 'hosts');
  const dest = hostPath(builder, env);
  fs.mkdirSync(parent, { recursive: true });
  if (fs.existsSync(dest)) return verifyHost(dest, builder);
  const temp = fs.mkdtempSync(path.join(parent, '.import-'));
  try {
    let matching = false;
    if (fullHash(builder)) { try { verifyHost(source, builder); matching = true; } catch { /* Try the recorded local revision. */ } }
    if (matching) {
      for (const file of hostFiles(source)) copyFile(path.join(source, file), path.join(temp, file));
    } else {
      if (!revision(builder)) throw new Error(`matching host source is unavailable in ${source}; ${recovery}`);
      const repo = path.join(temp, '.git');
      gitBytes(['init', '--bare', '--quiet', repo]);
      try { gitBytes(['--git-dir', repo, '-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', path.resolve(source), builder.revision]); }
      catch { throw new Error(`recorded revision ${builder.revision} is unavailable in ${source}; ${recovery}`); }
      gitBytes(['--git-dir', repo, 'update-ref', 'refs/hb/host', builder.revision]);
      for (const { hash, file } of revisionFiles(repo, builder)) {
        const target = path.join(temp, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, gitBytes(['--git-dir', repo, 'cat-file', 'blob', hash]));
      }
    }
    verifyHost(temp, builder);
    try { fs.renameSync(temp, dest); } catch (e) { if (!fs.existsSync(dest)) throw e; }
    verifyHost(dest, builder);
    if (process.platform !== 'win32') for (const file of hostFiles(dest)) fs.chmodSync(path.join(dest, file), 0o444);
    return dest;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

// Bind the host to the activation at the run's own Git baseline, not the unhashed release.json builder.
export function hostRelease(project, { baseline = 'HEAD', provenance } = {}) {
  const refuse = (why) => { throw new Error(`${why}; restore the recorded release and its baseline before retrying`); };
  if (baseline !== 'HEAD' && !/^[a-f0-9]{40,64}$/.test(baseline ?? '')) refuse('run baseline is missing or ambiguous');
  const at = (file) => {
    const result = git(project, 'show', `${baseline}:.harness/${file}.json`);
    if (!result.ok) refuse(`run baseline has no ${file} record`);
    try { return JSON.parse(result.stdout); } catch { return refuse(`run baseline has an unreadable ${file} record`); }
  };
  const active = at('active');
  const ledger = at('ledger');
  if (!active?.release || ledger?.release !== active.release) refuse('baseline release and ledger do not agree');
  if (!provenance) {
    const current = readActive(project);
    if (['release', 'content', 'lockFingerprint', 'builder'].some((k) => JSON.stringify(current[k]) !== JSON.stringify(active[k]))) refuse('active release differs from the project baseline');
  } else {
    if (provenance.release !== active.release || provenance.lockFingerprint !== active.lockFingerprint || JSON.stringify(provenance.builder) !== JSON.stringify(active.builder)) refuse('run provenance differs from its baseline activation');
  }
  const found = readRelease(project, active.release);
  if (found.missing || found.mismatch || found.release.id !== active.release || found.release.content !== active.content || found.release.lockFingerprint !== active.lockFingerprint) refuse(`release ${active.release} is missing or changed`);
  const problems = ledgerProblems(found.release, found.dir, ledger);
  if (problems.length) refuse(`release ${active.release} differs from the baseline ledger: ${problems.join(', ')}`);
  if (!fullHash(active.builder) && !revision(active.builder)) refuse(`release ${active.release} has no complete host identity`);
  return { release: found.release, builder: active.builder };
}
