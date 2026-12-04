import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARCHON_DISABLED, archonEnv } from './archon.mjs';
import { PROVIDER_RECEIPTS, engineHome, engineTag, providerReceipts } from './archon-home.mjs';
import { checkGateRules, checkSessionRules } from './build.mjs';
import { CLAUDE_STRIPPED } from './claude-config.mjs';
import { providerProfileFacts } from './host.mjs';
import { parseNodes } from './models.mjs';
import { workflowLayout } from './names.mjs';
import { PROVIDER_CLI } from './provider-cli.mjs';
import { install, verify } from './project.mjs';
import { toolInstalled, toolPath } from './tools.mjs';
import { git, readJson, runAsync, sha256 } from './util.mjs';

// The checks validation runs at once: each is a separate CLI process, and more would only crowd a busy machine.
const PARALLEL = 4;

const inside = (file, dir) => {
  const rel = path.relative(dir, file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// The receipt, and the files it records, verified against the receipt's hashes and copied into a throwaway home. Archon
// keeps a provider's files beside the receipt tree, under the home's plugins folder, and resolves them from there, so
// the receipt folder alone is not enough. A damaged or missing executable is not reused, so validation reports the
// missing provider instead of testing something else.
function reuseProvider(receipt, intoHome) {
  const folder = path.dirname(receipt.receipt);
  const relative = path.relative(receipt.home, folder);
  const filesRoot = path.join(receipt.home, PROVIDER_RECEIPTS[0]);
  const filesInto = path.join(intoHome, PROVIDER_RECEIPTS[0]);
  const data = readJson(receipt.receipt, null);
  const files = Array.isArray(data?.files) ? data.files : [];
  for (const file of files) {
    if (typeof file?.path !== 'string' || typeof file?.sha256 !== 'string') return false;
    const source = path.join(filesRoot, file.path);
    if (!inside(source, filesRoot) || !inside(path.join(filesInto, file.path), filesInto)) return false;
    try { if (sha256(fs.readFileSync(source)) !== file.sha256) return false; } catch { return false; }
  }
  const target = path.join(intoHome, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(folder, target, { recursive: true });
  for (const file of files) {
    const destination = path.join(filesInto, file.path);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(path.join(filesRoot, file.path), destination, { recursive: true });
  }
  return true;
}

// Every provider the release can run on: its default and configured providers plus each provider its step mapping and
// its checked provider profiles name, so a provider a workflow's steps use is seeded even when archon.providers does not
// list it. `profiles` is the verified bundle (providerProfileFacts), never an unchecked copy.
export function releaseProviders(release, profiles = release.providerProfiles) {
  const archon = release.archon ?? {};
  const mapped = Object.values(archon.models ?? {}).flatMap((nodes) => Object.values(nodes ?? {}).map((pick) => pick?.provider));
  const profiled = (profiles?.profiles ?? []).flatMap((profile) => profile.providers ?? []);
  return [...new Set([...(archon.providers ?? []), archon.provider, ...mapped, ...profiled].filter((id) => typeof id === 'string' && id))];
}

// The candidate's providers for its own tag, verified and copied from the selected engine's home into the disposable
// home validation uses, so the live home is never opened or written.
export function seedProviders(release, home, profiles = release.providerProfiles) {
  const version = release.tools?.archon?.version;
  const wanted = releaseProviders(release, profiles);
  if (!version || !wanted.length) return wanted;
  const source = engineHome(version);
  const receipts = providerReceipts(source);
  for (const provider of wanted) {
    const receipt = receipts.find((r) => r.id === provider && r.tag === engineTag(version));
    if (receipt) reuseProvider(receipt, home);
  }
  return wanted;
}

// A program that could not be started has no output to show, so the step says what is missing and what to do.
function startFailure(program, error) {
  const { title, install } = PROVIDER_CLI[program];
  const what = error.code === 'ENOENT' ? `${program} was not found on the PATH` : `${program} could not be started (${error.message})`;
  return `${title}: ${what}; ${install}, or run hb from a shell that has ${program} on the PATH`;
}

// Runs each thunk, at most `limit` at a time, and gives each one's { value } or { error } in input order.
async function pool(thunks, limit = PARALLEL) {
  const out = [];
  let next = 0;
  const worker = async () => {
    while (next < thunks.length) {
      const i = next++;
      try { out[i] = { value: await thunks[i]() }; } catch (error) { out[i] = { error }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, thunks.length) }, worker));
  return out;
}

// Plugins and SessionStart hooks run before authentication, so an empty config needs no account.
async function loadInClaude(dir, release, runCommand) {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-claude-'));
  try {
    const trusted = fs.realpathSync.native(dir).replaceAll('\\', '/');
    fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify({ projects: { [trusted]: { hasTrustDialogAccepted: true } } }));
    const env = { ...process.env, CLAUDE_CONFIG_DIR: config };
    // A profiled candidate is checked by references alone (DH-1169): the probe keeps no ambient credential, routing or
    // model override, so a real account can never reach it.
    if (release.providerProfiles) for (const key of CLAUDE_STRIPPED) delete env[key];
    const res = await runCommand('claude', ['-p', 'x', '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--max-turns', '1'], { cwd: dir, env, allowFail: true });
    if (res.error) {
      const cause = startFailure('claude', res.error);
      return { problems: [cause], cause };
    }
    const events = res.stdout.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    const loaded = events.find((e) => e.subtype === 'init')?.plugins?.map((p) => p.source) ?? [];
    const problems = release.plugins.filter((p) => !loaded.includes(`${p.name}@skills-dir`)).map((p) => `${p.name} not loaded`);
    for (const e of events) {
      if (e.subtype === 'hook_response' && e.exit_code) problems.push(`${e.hook_name} hook exited ${e.exit_code}: ${String(e.output).slice(0, 160)}`);
    }
    return { problems };
  } finally {
    fs.rmSync(config, { recursive: true, force: true });
  }
}

// Validates a candidate in a disposable project, so the active harness is never involved. The checks after install
// do not depend on each other, so they run PARALLEL at a time and report in their fixed order.
export async function validateRelease(releaseDir, runCommand = runAsync) {
  const release = readJson(path.join(releaseDir, 'release.json'));
  const tmp = os.tmpdir();
  const dir = fs.mkdtempSync(path.join(tmp, 'hb-validate-'));
  // The candidate is validated on its own pinned engine and a disposable home seeded with its verified providers, so
  // the live home and the other engine's store are never opened by the candidate.
  const archonDir = fs.mkdtempSync(path.join(tmp, 'hb-validate-archon-'));
  const archonEnvironment = { ...archonEnv(release), ARCHON_HOME: archonDir };
  const copies = [];
  const results = [];
  const result = (name, ok, detail = '', cause) => ({ name, ok, detail: String(detail).trim().slice(-600), ...(cause && { cause }) });
  const step = (...args) => results.push(result(...args));
  try {
    git(dir, 'init', '-q');
    // An ESM host is the harder case: plugin .js files inherit its module type.
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
    install(dir, releaseDir);
    const drift = verify(dir);
    step('install and verify', drift.length === 0, drift.join(', '));
    // Each check gives its result; a fixed one is a check that needs no command.
    const checks = [];
    const fixed = (...args) => { const r = result(...args); checks.push(() => r); };
    try {
      for (const plugin of release.plugins) {
        checks.push(async () => {
          const res = await runCommand('claude', ['plugin', 'validate', path.join(dir, '.claude/skills', plugin.dir)], { allowFail: true });
          const cause = res.error && startFailure('claude', res.error);
          return result(`claude plugin validate ${plugin.dir}`, res.ok, cause || (res.ok ? '' : res.stdout + res.stderr), cause);
        });
      }
      if (release.plugins.length) {
        checks.push(async () => {
          const load = await loadInClaude(dir, release, runCommand);
          return result('claude session loads plugins and hooks', load.problems.length === 0, load.problems.join('; '), load.cause);
        });
      }
      // The provider set comes from the checked bundle: the hashed authority is verified against release.json and each
      // variant's bytes and facts before any provider is seeded.
      let profiles = null;
      if (release.providerProfiles) {
        try { profiles = providerProfileFacts(release, releaseDir, { checkGateRules, checkSessionRules, parseNodes }); }
        catch (err) { fixed('provider profiles', false, err.message); }
      }
      if (!release.tools?.archon) fixed('archon validate', false, 'the release pins no Archon tool; add an archon tool component to the manifest');
      else if (toolInstalled('archon', release.tools.archon)) {
        seedProviders(release, archonDir, profiles);
        const bin = toolPath('archon', release.tools.archon);
        const validateWorkflow = (name, label, cwd = dir) => checks.push(async () => {
          const res = await runCommand(bin, ['validate', 'workflows', name, '--cwd', cwd], { allowFail: true, env: archonEnvironment });
          const clean = res.ok && !/\bWARN(ING)?\b/.test(res.stdout + res.stderr);
          return result(`archon validate ${label}`, clean, clean ? '' : res.stdout + res.stderr);
        });
        for (const workflow of Object.keys(release.gates)) validateWorkflow(workflow, workflow);
        // Each variant is validated with the pinned engine in its own copy of the disposable project, under its own
        // profile name, so a render that fails the engine's check names the profile rather than the conventional
        // workflow, and no other check sees its file. The copies are made before any check starts.
        for (const profile of profiles?.profiles ?? []) {
          for (const workflow of Object.keys(profile.variants ?? {})) {
            const label = `${profile.id}/${workflow}`;
            try {
              const copy = fs.mkdtempSync(path.join(tmp, 'hb-validate-variant-'));
              copies.push(copy);
              fs.cpSync(dir, copy, { recursive: true });
              const target = path.join(copy, workflowLayout(copy).installed, workflow, `${workflow}.yaml`);
              fs.accessSync(target);
              fs.copyFileSync(path.join(releaseDir, 'provider-profiles', profile.id, `${workflow}.yaml`), target);
              validateWorkflow(workflow, label, copy);
            } catch (err) { fixed(`archon validate ${label}`, false, err.message); }
          }
        }
      } else fixed('archon validate', false, release.components?.archon?.enabled === false ? ARCHON_DISABLED : 'Archon is not installed; run hb tools');
    } catch (err) {
      // A setup failure is reported where it happened, after the results of the checks before it.
      checks.push(() => { throw err; });
    }
    for (const { value, error } of await pool(checks)) {
      if (error) throw error;
      results.push(value);
    }
  } catch (err) {
    step('validation', false, err.message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(archonDir, { recursive: true, force: true });
    for (const copy of copies) fs.rmSync(copy, { recursive: true, force: true });
  }
  return { release: release.id, ok: results.every((r) => r.ok), results };
}
