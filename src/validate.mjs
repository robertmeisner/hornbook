import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { addedWorlds } from './added-worlds.mjs';
import { ARCHON_DISABLED, archonEnv } from './archon.mjs';
import { MAINTAINED_PROVIDERS, PROVIDER_RECEIPTS, engineHome, matchesProviderReceipt, providerReceipts } from './archon-home.mjs';
import { checkGateRules, checkSessionRules } from './build.mjs';
import { CLAUDE_STRIPPED } from './claude-config.mjs';
import { providerProfileFacts } from './host.mjs';
import { builderRoot } from './identity.mjs';
import { parseNodes } from './models.mjs';
import { workflowLayout } from './names.mjs';
import { PROVIDER_CLI } from './provider-cli.mjs';
import { install, verify } from './project.mjs';
import { releaseProviders, toolInstalled, toolPath } from './tools.mjs';
import { git, hashFile, readJson, runAsync, sha256 } from './util.mjs';

// The checks validation runs at once: each is a separate CLI process, and more would only crowd a busy machine.
const PARALLEL = 4;

const inside = (file, dir) => {
  const rel = path.relative(dir, file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// One world the project added, checked as `hb world check` does. The code of a world from git is a stranger's: it is only read, for it runs nowhere but
// in the closed frame of the panel. The first points that fit are named; the command names them all.
async function checkAdded(world) {
  const { checkWorld } = await import(pathToFileURL(path.join(builderRoot, 'components/fun-worlds/tools/check-world.mjs')).href);
  const files = world.names.map((name) => ({ name, bytes: world.read(name) })), changed = files.find((f) => !f.bytes);
  if (changed) return { ok: false, detail: `${changed.name} is not the file the build took; run hb build again` };
  const { must } = await checkWorld(world.folder, { files, play: world.own });
  const shown = must.filter((_, i) => i === 0 || must.slice(0, i + 1).join(' ').length < 500), left = must.length - shown.length;
  return { ok: !must.length, detail: [...shown, left && `And ${left} more: hb world check says them all.`,
    !world.own && 'It was only read and not played, because it does not come from this project: look at it with hb world look before you use it.'].filter(Boolean).join(' ') };
}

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

// The candidate's providers for its own tag, verified and copied from the selected engine's home into the disposable
// home validation uses, so the live home is never opened or written.
export function seedProviders(release, home, profiles = release.providerProfiles) {
  const version = release.tools?.archon?.version;
  const wanted = releaseProviders(release, profiles);
  if (!version || !wanted.length) return wanted;
  const source = engineHome(version);
  const receipts = providerReceipts(source);
  for (const provider of wanted) {
    const receipt = receipts.find((r) => r.id === provider && matchesProviderReceipt(r, version));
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

const WARNED = /\bWARN(ING)?\b/;

// The engine's report on each workflow from its --json answer. An answer that cannot be read, or that failed or warned
// without saying which workflow it is about, reports on none.
function workflowReports(res) {
  let reports;
  try { reports = JSON.parse(res.stdout).results; } catch { return []; }
  if (!Array.isArray(reports) || !reports.every((r) => typeof r?.valid === 'boolean' && Array.isArray(r.issues))) return [];
  if (WARNED.test(res.stderr) || (!res.ok && reports.every((r) => r.valid))) return [];
  return reports;
}

// The provider hb installs itself that this engine warning calls missing; falsy for every other issue.
const missingProvider = (issue) => issue?.level === 'warning' && issue.field === 'provider'
  && MAINTAINED_PROVIDERS.find((id) => String(issue.message).startsWith(`Provider '${id}' is not installed.`));

// Validates a candidate in a disposable project, so the active harness is never involved. The checks after install
// do not depend on each other, so they run PARALLEL at a time and report in their fixed order.
// allowMissingProvider (hb validate --domain only) passes a workflow whose only issues are missing providers and names
// them: without a provider the engine does not check what depends on it, so a gate before activation never sets it.
export async function validateRelease(releaseDir, runCommand = runAsync, { allowMissingProvider = false } = {}) {
  const release = readJson(path.join(releaseDir, 'release.json'));
  const tmp = os.tmpdir();
  const dir = fs.mkdtempSync(path.join(tmp, 'hb-validate-'));
  // The candidate is validated on its own pinned engine and a disposable home seeded with its verified providers, so
  // the live home and the other engine's store are never opened by the candidate.
  const archonDir = fs.mkdtempSync(path.join(tmp, 'hb-validate-archon-'));
  const archonEnvironment = { ...archonEnv(release), ARCHON_HOME: archonDir };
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
      for (const world of addedWorlds(releaseDir, release)) {
        checks.push(async () => { const { ok, detail } = await checkAdded(world); return result(`world ${world.id}`, ok, detail); });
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
        // --workflow-source: without it the engine also loads its bundled workflows, which hb never uses, on every check.
        const engine = (cwd, before, after = []) => runCommand(bin, ['validate', 'workflows', ...before, '--cwd', cwd, '--workflow-source', cwd, ...after], { allowFail: true, env: archonEnvironment });
        // One call answers for all the workflows. One it gives no report on is checked alone, after the calls for all.
        const checkAll = (workflows, prefix, within) => workflows.length && checks.push(async () => {
          let reports = [];
          try { reports = workflowReports(await within(workflows, (cwd) => engine(cwd, [], ['--json']))); } catch { /* the check alone names what failed */ }
          return workflows.map((workflow) => {
            const name = `archon validate ${prefix}${workflow}`;
            const own = reports.filter((r) => r.workflowName === workflow);
            if (own.length) {
              const issues = own.flatMap((r) => r.issues.map((i) => `${String(i?.level).toUpperCase()} [${i?.field}] ${i?.message}`));
              const valid = own.every((r) => r.valid);
              const absent = own.flatMap((r) => r.issues.map(missingProvider));
              if (allowMissingProvider && valid && absent.length && absent.every(Boolean)) {
                return result(name, true, `provider not installed: ${[...new Set(absent)].join(', ')}; what depends on it was not checked`);
              }
              return result(name, valid && !issues.length, issues.join('\n') || (valid ? '' : 'the engine calls it invalid'));
            }
            return async () => {
              try {
                const res = await within([workflow], (cwd) => engine(cwd, [workflow]));
                const clean = res.ok && !WARNED.test(res.stdout + res.stderr);
                return result(name, clean, clean ? '' : res.stdout + res.stderr);
              } catch (err) { return result(name, false, err.message); }
            };
          });
        });
        checkAll(Object.keys(release.gates), '', (_, check) => check(dir));
        // A worker owns the entire copy until its command settles. Queued profiles hold only metadata.
        for (const { id, variants } of profiles?.profiles ?? []) {
          checkAll(Object.keys(variants ?? {}), `${id}/`, async (workflows, check) => {
            let copy;
            try {
              copy = fs.mkdtempSync(path.join(tmp, 'hb-validate-variant-'));
              fs.cpSync(dir, copy, { recursive: true });
              for (const workflow of workflows) {
                const target = path.join(copy, workflowLayout(copy).installed, workflow, `${workflow}.yaml`);
                fs.accessSync(target);
                fs.copyFileSync(path.join(releaseDir, 'provider-profiles', id, `${workflow}.yaml`), target);
                if (hashFile(target) !== variants[workflow]) throw new Error('variant differs from its recorded bytes');
              }
              return await check(copy);
            } finally {
              if (copy) fs.rmSync(copy, { recursive: true, force: true });
            }
          });
        }
      } else {
        // Only hb validate --domain allows a missing provider, and its folder has no release that hb tools could read.
        const missing = allowMissingProvider
          ? `Archon${release.tools?.archon ? ` ${release.tools.archon.version}` : ''} is not installed. Two ways install it: hb tools --validation-only in a clone of Hornbook, or hb apply in any project on this computer, each on the same Archon version. Then run the same check again`
          : 'Archon is not installed; run hb tools';
        fixed('archon validate', false, release.components?.archon?.enabled === false ? ARCHON_DISABLED : missing);
      }
    } catch (err) {
      // A setup failure is reported where it happened, after the results of the checks before it.
      checks.push(() => { throw err; });
    }
    // A check gives its result, or a list of results and checks still to run; those run now and keep their place.
    const settled = (await pool(checks)).flatMap(({ value, error }) => (error ? () => { throw error; } : value));
    for (const { value, error } of await pool(settled.map((r) => (typeof r === 'function' ? r : () => r)))) {
      if (error) throw error;
      results.push(value);
    }
  } catch (err) {
    step('validation', false, err.message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(archonDir, { recursive: true, force: true });
  }
  return { release: release.id, ok: results.every((r) => r.ok), results };
}
