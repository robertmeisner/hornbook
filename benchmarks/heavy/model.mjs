import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseTask } from '../../components/backlog/lib/format.mjs';
import { launchEnv, runEnv } from '../../src/archon.mjs';
import { rewriteEffort } from '../../src/run-effort.mjs';
import { parseNodes } from '../../src/models.mjs';
import { sharedWorkflowFile, stateRel, workflowLayout } from '../../src/names.mjs';
import { stepEnv } from '../../src/node-env.mjs';
import { readActive, readRelease } from '../../src/project.mjs';
import { boundaryDotenv } from '../../src/step-boundary.mjs';
import { hostPlatform, toolPath } from '../../src/tools.mjs';
import { bareFileName, run, sha256, walk } from '../../src/util.mjs';

const routeField = /^(fallbackModel|providerConfig|env)$/;
const composedNode = /^(hb_rounds|loop_group|include|workflow|uses)$/;
const previewHeader = /^(name|description|provider|model|effort|nodes)$/;
const previewNode = /^(provider|model|effort|bash|prompt|loop|depends_on|when|trigger_rule|mutates_checkout|output_format|systemPrompt|maxBudgetUsd|skills|context)$/;
const previewEnv = /^(HOME|PATH|ARCHON_HOME|HB_HOME|TMPDIR|USER|LOGNAME|TERM|LANG|LC_ALL|PWD|OLDPWD|SHLVL|_|GIT_CONFIG_GLOBAL|GIT_CONFIG_NOSYSTEM|DO_NOT_TRACK|DISABLE_AUTOUPDATER|CLAUDE_BIN_PATH|CLAUDE_CONFIG_DIR|HB_CLAUDE_CONFIG_DIR|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC|CLAUDE_CODE_EFFORT_LEVEL)$/;
const archonVersion = '0.14.0';
const archonCommit = '8def159a6b2c23e832a5283b4131cfffd9af9344';
const providerId = 'coleam00/Archon/plugins/provider-claude';
const providerExecutable = 'archon-provider-claude';
const digest = /^[a-f0-9]{64}$/;
const scalar = value => value?.trim().replace(/^(['"])([^'"]+)\1$/, '$2');
export const subscriptionModel = 'claude-haiku-5-5';
const subscriptionEffort = 'medium';
const taskWorkflow = 'hornbook-task/hornbook-task.yaml';
const groomWorkflow = 'hornbook-groom/hornbook-groom.yaml';

export function localClaudeEnv(gateway, model) {
  return {
    ANTHROPIC_BASE_URL: gateway,
    ANTHROPIC_API_KEY: 'benchmark-placeholder',
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

export function verifyRenderedModels(workflows, { provider, model, effort }) {
  const bindings = {};
  for (const [name, source] of Object.entries(workflows)) {
    const refuse = step => { throw new Error(`Cannot verify a single model and route for ${step}`); };
    // shortcut: releases use block node lists with simple IDs; refuse other YAML shapes until a full parser is needed.
    const { lines, nodes, owner } = parseNodes(source.replaceAll('\r\n', '\n').replaceAll(
      /^(  - id: )(['"])([\w-]+)\2(?=[ \t]*(?:[ \t]#.*)?$)/gm, '$1$3'));
    const defaults = {};
    const headers = new Set();
    let inNodes = false;
    for (const [i, line] of lines.entries()) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      if (/^\S/.test(line)) {
        const key = /^(['"]?)([\w-]+)\1[ \t]*:[ \t]*(.*)$/.exec(line);
        if (!key || headers.has(key[2]) || routeField.test(key[2]) || (effort && !previewHeader.test(key[2]))) refuse(name);
        headers.add(key[2]);
        inNodes = key[2] === 'nodes';
        if (inNodes && !/^(?:#.*)?$/.test(key[3].trim())) refuse(name);
        if (['provider', 'model', 'effort'].includes(key[2])) defaults[key[2]] = scalar(key[3]);
      } else if (inNodes && /^ {2}\S/.test(line)) {
        if (!/^ {2}- id: [\w-]+(?:[ \t]+#.*)?[ \t]*$/.test(line) || owner[i]?.line !== i) refuse(name);
      } else if (inNodes && /^ {4}\S/.test(line)) {
        if (!owner[i]?.keys.some(key => key.line === i)) refuse(name);
      } else if (inNodes && /^ (?:\S| {2}\S)|^\t/.test(line)) {
        refuse(name);
      }
    }
    if (!headers.has('nodes')) refuse(name);
    const ids = new Set();
    for (const node of nodes) {
      const step = `${name}.${node.id}`;
      const keys = node.keys.map(key => key.name);
      if (ids.has(node.id) || new Set(keys).size !== keys.length || keys.some(key => composedNode.test(key))) refuse(step);
      if (effort && keys.some(key => !previewNode.test(key))) refuse(step);
      ids.add(node.id);
      if (!node.ai && !keys.includes('command')) continue;
      const field = (key) => {
        const entry = node.keys.find(entry => entry.name === key);
        return entry && scalar(lines[entry.line].slice(lines[entry.line].indexOf(':') + 1));
      };
      if (keys.some(key => routeField.test(key)) ||
          lines.some((line, i) => owner[i] === node && /^ {6,8}(['"]?)(model|provider|fallbackModel|providerConfig|env)\1[ \t]*:/.test(line))) refuse(step);
      if ((field('provider') ?? defaults.provider) !== provider || (field('model') ?? defaults.model) !== model) {
        throw new Error(`Model mismatch at ${step}`);
      }
      if (effort) {
        const context = field('context');
        const resumed = /^\{ resume: ([\w-]+) \}$/.exec(context ?? '')?.[1];
        if (defaults.provider !== provider || defaults.model !== model ||
            (context !== undefined && context !== 'fresh' &&
              !nodes.some(previous => previous.id === resumed && previous.ai && previous.line < node.line)) ||
            (field('skills') !== undefined && field('skills') !== '[hb-guide]')) refuse(step);
        if (node.loop && (field('effort') !== undefined ||
            lines.some((line, i) => owner[i] === node && /^ {6}\S/.test(line) &&
              !/^ {6}(prompt|max_iterations|fresh_context|until_bash):/.test(line)))) refuse(step);
        if ((field('effort') ?? defaults.effort) !== effort) throw new Error(`Effort mismatch at ${step}`);
      }
      bindings[step] = { provider, model, ...(effort && { effort }) };
    }
  }
  return bindings;
}

function readWorkflows(root, suffix = /\.yaml$/) {
  return Object.fromEntries(walk(root).filter(file => suffix.test(file) && !file.startsWith('.shared/'))
    .map(file => [file, readFileSync(join(root, file), 'utf8')]));
}

function releaseSources(project, id) {
  if (typeof id !== 'string' || !/^[\w+-][\w.+-]*$/.test(id)) throw new Error('Expected an installed release ID');
  const { release, dir } = readRelease(project, id);
  if (release?.id !== id || !/^[a-f0-9]{64}$/.test(release.content)) {
    throw new Error('Selected release is missing or its content cannot be verified');
  }
  const identity = JSON.parse(readFileSync(sharedWorkflowFile(dir, 'identity.json'), 'utf8'));
  if (identity.release !== id || !/^[a-f0-9]{64}$/.test(identity.lockFingerprint) || identity.lockFingerprint !== release.lockFingerprint) {
    throw new Error('Selected release has an inconsistent lock fingerprint');
  }
  const sources = readWorkflows(join(dir, workflowLayout(dir).release));
  for (const workflow of [groomWorkflow, taskWorkflow]) {
    if (!sources[workflow]) throw new Error(`Selected release is missing ${workflow}`);
  }
  return { release, dir, identity, sources };
}

export function inspectRelease(project, id, { provider, model, gateway }) {
  const { release, sources } = releaseSources(project, id);
  const bindings = verifyRenderedModels(sources, { provider, model });
  for (const workflow of [groomWorkflow, taskWorkflow]) {
    if (!Object.keys(bindings).some(step => step.startsWith(`${workflow}.`))) {
      throw new Error(`Selected release has no verifiable model steps in ${workflow}`);
    }
  }

  // A fresh child environment keeps user-level agent settings and credentials out of this route calculation.
  if (provider !== 'claude') throw new Error('Only the Claude Code route is supported');
  const url = new URL(gateway);
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Expected an internal HTTP gateway origin without credentials');
  }
  const expected = localClaudeEnv(url.origin, model);
  const route = runEnv(release, expected);
  if (Object.entries(expected).some(([key, value]) => route[key] !== value)) {
    throw new Error('Selected release overrides the benchmark gateway or model');
  }
  return { id, content: release.content, lockFingerprint: release.lockFingerprint, bindings, gateway: url.origin };
}

function freshConfig(folder) {
  if (!isAbsolute(folder ?? '') || !lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() ||
      readdirSync(folder).join() !== 'settings.json') throw new Error('Expected a fresh dedicated Claude config folder');
  const file = join(folder, 'settings.json');
  if (!lstatSync(file).isFile()) throw new Error('Expected regular Claude settings.json');
  const raw = readFileSync(file);
  let settings;
  try { settings = JSON.parse(raw); } catch { throw new Error('Invalid Claude settings.json'); }
  if (!isDeepStrictEqual(settings, { availableModels: [subscriptionModel], permissions: { deny: ['Agent'] } })) {
    throw new Error('Claude settings must allow only the pinned model and deny the Agent tool');
  }
  return { configSha256: sha256(realpathSync(folder)), settingsSha256: sha256(raw) };
}

function checkWorkspace(project, releaseDir) {
  for (const file of ['.claude.json', '.mcp.json']) {
    if (lstatSync(join(project, file), { throwIfNoEntry: false })) throw new Error('Unverified workspace Claude route');
  }
  const root = join(project, '.claude');
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error('Unverified workspace Claude route');
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const rel = relative(root, path).split(sep).join('/');
    if (rel === 'skills' && entry.isDirectory()) continue;
    if (!releaseDir || !rel.startsWith('skills/') || /(?:read-guard|bulk-reader)/i.test(rel)) {
      throw new Error('Unverified workspace Claude route');
    }
    const [skillSource, pluginSource] = [join(releaseDir, rel), join(releaseDir, 'claude', rel.slice('skills/'.length))];
    const expected = [skillSource, pluginSource].some(source => {
      const stat = lstatSync(source, { throwIfNoEntry: false });
      return entry.isDirectory() ? stat?.isDirectory() :
        entry.isFile() && stat?.isFile() && readFileSync(path).equals(readFileSync(source));
    });
    if (!expected) throw new Error('Unverified workspace Claude route');
  }
}

function executableMatches(file, hash) {
  const stat = isAbsolute(file ?? '') && lstatSync(file, { throwIfNoEntry: false });
  return stat && stat.isFile() && (process.platform === 'win32' || (stat.mode & 0o111)) &&
    digest.test(hash ?? '') && sha256(readFileSync(file)) === hash;
}

function checkArchonTools(release, env, { archonSha256, providerReceiptSha256 }) {
  const tool = release.tools?.archon;
  const platform = hostPlatform();
  const asset = tool?.assets?.[platform];
  if (!isAbsolute(env.HB_HOME ?? '') || tool?.version !== archonVersion || tool.tag !== `v${archonVersion}` ||
      tool.repo !== 'coleam00/Archon' ||
      !bareFileName(asset?.name) || asset.name !== tool.bin?.[platform] || asset.sha256 !== archonSha256 ||
      !executableMatches(toolPath('archon', tool, env), archonSha256)) {
    throw new Error('Expected the pinned Archon executable in the staged HB_HOME');
  }
  const plugins = join(env.ARCHON_HOME, 'plugins');
  const file = `installed/${providerId}/receipt.json`;
  const binary = providerExecutable + (process.platform === 'win32' ? '.exe' : '');
  const refuse = () => { throw new Error('Expected the pinned Archon Claude provider registration'); };
  if (!lstatSync(plugins, { throwIfNoEntry: false })?.isDirectory() ||
      !isDeepStrictEqual(walk(plugins, new Set()), [binary, file])) refuse();
  const receiptPath = join(plugins, file);
  if (!lstatSync(receiptPath).isFile() || !digest.test(providerReceiptSha256 ?? '')) refuse();
  const raw = readFileSync(receiptPath);
  if (sha256(raw) !== providerReceiptSha256) refuse();
  let receipt;
  try { receipt = JSON.parse(raw); } catch { refuse(); }
  const payload = receipt?.files?.[0];
  if (receipt?.schemaVersion !== 1 || receipt.id !== providerId || receipt.tag !== `v${archonVersion}` ||
      receipt.commit !== archonCommit || receipt.manifest?.kind !== 'provider' ||
      receipt.manifest.executable !== providerExecutable || receipt.descriptor?.id !== 'claude' ||
      receipt.descriptor.version !== archonVersion || receipt.descriptor.protocol !== 3 ||
      !Array.isArray(receipt.files) || receipt.files.length !== 1 || payload?.path !== binary ||
      !executableMatches(join(plugins, binary), payload.sha256)) refuse();
  return { version: archonVersion, commit: archonCommit, executableSha256: archonSha256,
    provider: { id: providerId, receiptSha256: providerReceiptSha256, executableSha256: payload.sha256 } };
}

function checkArchon(project, env) {
  for (const root of [join(project, '.archon'), env.ARCHON_HOME]) {
    if (!isAbsolute(root ?? '') || !lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ||
        readdirSync(root).some(boundaryDotenv)) throw new Error('Expected isolated Archon paths with default routing');
    for (const name of ['config.yaml', 'config.yml']) {
      const file = join(root, name);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || !/^\s*\{\}\s*$/.test(readFileSync(file, 'utf8')))) {
        throw new Error('Expected default Archon routing');
      }
    }
  }
  if (readdirSync(project).some(boundaryDotenv) ||
      readdirSync(join(project, '.archon/workflows')).length !== 1 ||
      readdirSync(env.ARCHON_HOME).some(name => ['workflows', 'commands', 'scripts'].includes(name))) {
    throw new Error('Unverified Archon project routing');
  }
  // This profile uses the pinned Archon release's default SQLite store in a dedicated home.
  const file = join(env.ARCHON_HOME, 'archon.db');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (sidecar && (!stat || !sidecar.isFile())) throw new Error('Cannot verify the registered Archon project environment');
  }
  if (!stat) return;
  let db, hasOverrides;
  try {
    if (!stat.isFile()) throw new Error();
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    hasOverrides = db.prepare('SELECT 1 FROM remote_agent_codebase_env_vars LIMIT 1').get();
  } catch {
    throw new Error('Cannot verify the registered Archon project environment');
  } finally {
    db?.close();
  }
  if (hasOverrides) throw new Error('Registered Archon project environment is not empty');
}

function previewGit(project, env, ...args) {
  const result = run('git', ['--no-optional-locks', ...args], { cwd: project, env, allowFail: true });
  if (!result.ok) throw new Error('Cannot verify the subscription launch checkout');
  return result.stdout.trim();
}

function checkInheritedClaudeSettings(project, env) {
  const prefix = 'worktree ';
  const entry = previewGit(project, env, 'worktree', 'list', '--porcelain', '-z').split('\0')[0];
  if (!entry.startsWith(prefix) || !isAbsolute(entry.slice(prefix.length))) {
    throw new Error('Cannot verify the main checkout for Claude settings');
  }
  const main = realpathSync(entry.slice(prefix.length));
  if (main === realpathSync(project)) return;
  const folder = join(main, '.claude');
  const stat = lstatSync(folder, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || lstatSync(join(folder, 'settings.local.json'), { throwIfNoEntry: false }))) {
    throw new Error('Unverified workspace Claude route in main-checkout local settings');
  }
}

function checkLaunchCheckout(project, meta, derived, workflowFiles, env) {
  const taskBranch = `hb/task/${meta.id}`;
  const claim = derived?.claim;
  if (meta.integration !== 'main' || derived?.id !== meta.id ||
      (claim !== null && (claim?.branch !== taskBranch || !/^[a-f0-9]{40}$/.test(claim.baseline ?? '')))) {
    throw new Error('Expected benchmark task branch and claim information in the exported task card');
  }
  const git = (...args) => previewGit(project, env, ...args);
  if (!claim && git('branch', '--show-current') !== meta.integration) {
    throw new Error('Expected the groom launch checkout on main');
  }
  const origin = git('remote', 'get-url', 'origin');
  if (!isAbsolute(origin) || !lstatSync(origin, { throwIfNoEntry: false })?.isDirectory() ||
      git('--git-dir', origin, 'rev-parse', '--is-bare-repository') !== 'true') {
    throw new Error('Expected an absolute bare local Git origin for the subscription proof');
  }
  const ref = `refs/heads/${claim ? taskBranch : meta.integration}`;
  const commit = git('--git-dir', origin, 'rev-parse', '--verify', `${ref}^{commit}`);
  if (!/^[a-f0-9]{40}$/.test(commit) || git('rev-parse', '--show-prefix') ||
      git('rev-parse', '--verify', 'HEAD^{commit}') !== commit || (claim && claim.baseline !== commit) ||
      git('status', '--porcelain', '--untracked-files=no')) {
    throw new Error('Expected a clean checkout of the selected local origin branch at the proof baseline');
  }
  const entries = git('ls-files', '-v', '-z').split('\0').filter(Boolean);
  const tracked = new Set(entries.filter(entry => entry.startsWith('H ')).map(entry => entry.slice(2)));
  const required = [stateRel(project, 'active.json'), ...workflowFiles];
  if (entries.length !== tracked.size || required.some(file => !tracked.has(file) ||
      !lstatSync(join(project, file), { throwIfNoEntry: false })?.isFile())) {
    throw new Error('Expected the active release and workflow files tracked in a complete launch checkout');
  }
  return { ref, commit };
}

export function previewSubscription(project, config, env) {
  project = resolve(project);
  const { releaseId: id, provider, model, subscription } = config;
  const pin = subscription?.release;
  const active = readActive(project);
  const tuple = ({ content, lockFingerprint, builder }) => ({ content, lockFingerprint, builder });
  if (!/^[a-f0-9]{40}$/.test(pin?.builder?.revision ?? '') || !/^[a-f0-9]{64}$/.test(pin.builder.fingerprint ?? '') ||
      active.release !== id ||
      !isDeepStrictEqual({ id, ...tuple(active) }, pin)) {
    throw new Error('Expected the independently pinned active release');
  }
  const { release, dir, identity, sources } = releaseSources(project, id);
  if (!isDeepStrictEqual(tuple(release), tuple(pin))) throw new Error('Installed release differs from the pinned active release');
  const choice = { provider, model, effort: subscriptionEffort };
  if ([release.archon, identity].some(facts => Object.entries(choice).some(([key, value]) => facts?.[key] !== value)) ||
      release.archon.workflowPlugins?.length || release.components?.['read-guard']?.enabled ||
      release.plugins?.some(plugin => /read-guard/.test(plugin.id))) throw new Error('Unverified release model, effort or plugin route');
  const installed = workflowLayout(project, 'installed').installed;
  const workflowRoot = join(project, installed);
  // Archon dereferences links during source capture, so a link can add a second copy of a workflow.
  if (!lstatSync(workflowRoot, { throwIfNoEntry: false })?.isDirectory() ||
      readdirSync(workflowRoot, { recursive: true, withFileTypes: true }).some(entry => entry.isSymbolicLink()) ||
      !isDeepStrictEqual(readWorkflows(workflowRoot, /\.ya?ml$/), sources)) {
    throw new Error('Installed workflows differ from the pinned release');
  }

  for (const key of Object.keys(env)) {
    if (!previewEnv.test(key)) throw new Error(`Unverified subscription environment variable: ${key}`);
  }
  if (!isAbsolute(env.HOME ?? '') ||
      lstatSync(join(env.HOME, '.claude.json'), { throwIfNoEntry: false }) ||
      lstatSync(join(env.HOME, '.claude'), { throwIfNoEntry: false })) {
    throw new Error('Expected an isolated home for the subscription preview');
  }
  if (!executableMatches(env.CLAUDE_BIN_PATH, subscription.clientSha256)) {
    throw new Error('Expected the pinned Claude boundary executable');
  }
  const { env: harnessEnv, claude } = launchEnv(release, { ...env, DO_NOT_TRACK: '1' });
  if (claude.config?.source !== 'HB_CLAUDE_CONFIG_DIR') throw new Error('Expected HB_CLAUDE_CONFIG_DIR for the harness');
  const plain = freshConfig(env.CLAUDE_CONFIG_DIR), harness = freshConfig(harnessEnv.CLAUDE_CONFIG_DIR);
  if (plain.configSha256 === harness.configSha256) throw new Error('Expected separate Claude config folders');
  if (!isAbsolute(subscription.plainProject ?? '') || !lstatSync(subscription.plainProject, { throwIfNoEntry: false })?.isDirectory() ||
      realpathSync(subscription.plainProject) === realpathSync(project)) throw new Error('Expected a separate plain project');
  checkArchon(project, env);
  const archon = checkArchonTools(release, env, subscription);
  checkWorkspace(subscription.plainProject);
  checkInheritedClaudeSettings(subscription.plainProject, env);
  checkWorkspace(project, dir);
  checkInheritedClaudeSettings(project, env);

  let raw, derived, meta;
  try {
    ({ raw, derived } = JSON.parse(readFileSync(subscription.taskCard, 'utf8')));
    ({ meta } = parseTask(raw));
  } catch { throw new Error('Expected an exported benchmark task card'); }
  if (!/^[A-Z][A-Z0-9-]*-\d+$/.test(meta.id ?? '')) throw new Error('Expected an exported benchmark task card');
  const level = String(meta.effort ?? '').trim();
  const effectiveTask = level ? rewriteEffort(sources[taskWorkflow], { from: release.archon.effort, to: level }) : sources[taskWorkflow];
  const bindings = verifyRenderedModels({ ...sources, [taskWorkflow]: effectiveTask }, choice);
  if (level && level !== subscriptionEffort) {
    throw new Error('Task card changes the pinned workflow effort');
  }
  if (!Object.hasOwn(bindings, `${taskWorkflow}.implement`) || !parseNodes(effectiveTask).nodes.some(n => n.id === 'implement' && n.loop) ||
      !parseNodes(sources[groomWorkflow]).nodes.some(n => n.ai && !n.loop)) {
    throw new Error('Expected a groom prompt and the implement loop');
  }
  const checkout = checkLaunchCheckout(project, meta, derived, Object.keys(sources).map(file => `${installed}/${file}`), env);
  const effective = (boundary, { model, effort }) => {
    const effortOverride = boundary.CLAUDE_CODE_EFFORT_LEVEL ?? null;
    return { model, effort: effortOverride ?? effort, effortOverride,
      nonessentialTraffic: boundary.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ?? null,
      disableAutoupdater: boundary.DISABLE_AUTOUPDATER ?? null,
      doNotTrack: boundary.DO_NOT_TRACK ?? null };
  };
  // Archon 0.14.0 strips both CLAUDE_CODE_* overrides at startup. Dotenv and registered overrides are refused above.
  const { CLAUDE_CODE_EFFORT_LEVEL: _effort, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: _traffic, ...harnessBoundary } =
    stepEnv(harnessEnv, undefined, {});
  const plainLaunch = effective(env, choice);
  const harnessLaunch = effective(harnessBoundary, bindings[`${taskWorkflow}.implement`]);
  if (plainLaunch.model !== harnessLaunch.model || plainLaunch.effort !== harnessLaunch.effort) {
    throw new Error('The subscription arms differ in model or effort (check CLAUDE_CODE_EFFORT_LEVEL)');
  }
  if (plainLaunch.nonessentialTraffic !== harnessLaunch.nonessentialTraffic ||
      plainLaunch.disableAutoupdater !== harnessLaunch.disableAutoupdater || plainLaunch.doNotTrack !== harnessLaunch.doNotTrack) {
    throw new Error('The subscription arms differ in traffic settings (check CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, DISABLE_AUTOUPDATER and DO_NOT_TRACK)');
  }
  return {
    release: pin,
    launch: {
      clientSha256: subscription.clientSha256,
      plain: { ...plain, configSource: 'CLAUDE_CONFIG_DIR', effective: plainLaunch,
        args: ['--print', '--output-format', 'stream-json', '--verbose', '--model', model, '--effort', subscriptionEffort] },
      harness: { ...harness, configSource: claude.config.source, effective: harnessLaunch, archon, bindings,
        checkout,
        groomWorkflowSha256: sha256(sources[groomWorkflow]),
        task: { id: meta.id, sha256: sha256(raw), effort: level || release.archon.effort,
          effortSource: level ? 'task' : 'manifest', workflowSha256: sha256(effectiveTask) } },
    },
  };
}
