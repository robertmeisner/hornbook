import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resolveLimits } from './limits.mjs';
import { PROVIDER_TABLE, modelSets } from './models.mjs';
import { modelClassesProblem } from './model-classes.mjs';
import { ALLOWED } from './retrospect.mjs';
import { landers } from '../components/backlog/lib/landing-gap.mjs';
import { settingsFault } from '../components/backlog/lib/settings-fault.mjs';
import { COMMIT, EXACT, pinRemote, snapshotGit, storedSnapshot } from './resolve.mjs';
import { MANIFEST_NAMES, baseManifestPath, lockPath, manifestName, manifestPath } from './names.mjs';
import { bareFileName, exists, readJson, writeJson } from './util.mjs';
import { builderRoot } from './identity.mjs';
import { toolBinPath } from './tools.mjs';
import { slotsProblem } from './slot-pools.mjs';
import { agentPoolProblem } from './agent-pool.mjs';
import { validateHostCheckOmitEnv } from './host-check-env.mjs';

const KINDS = new Set(['plugin', 'skills', 'workflows', 'policy', 'tool', 'backlog', 'backlog-rules', 'worlds']);
const GIT = 'git:';
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const SHA = /^[0-9a-f]{40}$/;
const PROFILES = path.join(builderRoot, 'profiles');

function absolutize(components, baseDir) {
  for (const c of Object.values(components)) {
    if (c?.source?.type === 'local') c.source.baseDir = baseDir;
  }
  return components;
}

// The exact string `none` is a project's declaration that no internal check runs; any other string is refused. Checked
// per layer, before the merge, so an invalid inherited value cannot hide behind a valid override.
const CHECK_FORMS = 'checks must be a map of check names to commands, or the single string "none" to declare that no internal check runs';
function checkChecks(value, MANIFEST) {
  if (typeof value === 'string' && value !== 'none') throw new Error(`${MANIFEST}: ${CHECK_FORMS}; it is "${value}"`);
}

// A project's own `none` overrides an inherited check map, and its own map (an empty one included) overrides an inherited `none`.
function mergeChecks(base, own) {
  if (own === 'none') return 'none';
  if (own !== null && typeof own === 'object' && !Array.isArray(own)) return { ...(base !== null && typeof base === 'object' ? base : {}), ...own };
  return base === 'none' ? 'none' : { ...base, ...own };
}

// The layer that carried `checks: none`, as the release names it: relative to the project when it is inside it, and the
// shipped profile form `hb:<name>` when it comes from there.
function declarationFile(file, projectDir) {
  for (const [root, prefix] of [[projectDir, ''], [PROFILES, 'hb:']]) {
    const rel = path.relative(root, file);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return `${prefix}${rel.split(path.sep).join('/')}`;
  }
  return file.split(path.sep).join('/');
}

// Checked per layer, before the merge, so an invalid inherited value cannot hide behind a valid override.
function checkOptimisation(o, MANIFEST) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new Error(`${MANIFEST}: optimisation must be an object`);
  for (const [k, v] of Object.entries(o)) {
    if (k !== 'halfLifeDays') throw new Error(`${MANIFEST}: optimisation.${k} is not a setting`);
    if (!(Number.isFinite(v) && v > 0)) throw new Error(`${MANIFEST}: optimisation.halfLifeDays must be a positive number`);
  }
}

// DH-1555: these keyed settings are checked per layer as well as merged, so a key a newer base adds is refused naming that base.
function checkImprovement(o, fail) {
  for (const [k, v] of Object.entries(o ?? {})) {
    if (!Object.hasOwn(ALLOWED, k)) fail(`improvement.${k} is not a setting`);
    if (!ALLOWED[k].includes(v)) fail(`improvement.${k} must be ${ALLOWED[k].slice(0, -1).join(', ')} or ${ALLOWED[k].at(-1)}`);
  }
}
function checkTestBudget(o, fail) {
  for (const [k, v] of Object.entries(o ?? {})) {
    if (!['suiteSeconds', 'fileSeconds', 'fileWriteMB'].includes(k)) fail(`testBudget.${k} is not a setting`);
    if (v !== null && !(typeof v === 'number' && v > 0)) fail(`testBudget.${k} must be a positive number or null`);
  }
}
// DH-1137: whether run and host-check worktrees get the Git LFS content or its pointer files. DH-2912: `needs` names the
// files the checks read and leaves the others pointers.
function checkLfs(o, fail) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) fail('lfs must be an object');
  for (const [k, v] of Object.entries(o)) {
    if (k === 'needs') {
      if (!Array.isArray(v) || !v.every((n) => typeof n === 'string' && n.trim())) fail('lfs.needs must be an array of file names or patterns; [] means that the checks read no Git LFS file');
      continue;
    }
    if (k !== 'runs') fail(`lfs.${k} is not a setting`);
    if (!['pointers', 'content'].includes(v)) fail('lfs.runs must be pointers or content');
  }
  if (o.needs && o.runs === 'content') fail('lfs.needs leaves every other Git LFS file a pointer, so it cannot stand beside "runs": "content"; keep one of them');
}

// The delivery retrospective's cadence (DH-1459): hb pump starts hornbook-retro at the first threshold reached since the
// last one. A threshold is a positive integer or null to leave it out; `off: true` switches the cadence off.
export const DELIVERY_RETRO = { everyHours: 72, everyAccepted: 10, everyLanded: 10, off: false };
function checkDeliveryRetro(d, MANIFEST) {
  if (d === null || typeof d !== 'object' || Array.isArray(d)) throw new Error(`${MANIFEST}: deliveryRetro must be an object`);
  for (const [k, v] of Object.entries(d)) {
    if (!Object.hasOwn(DELIVERY_RETRO, k)) throw new Error(`${MANIFEST}: deliveryRetro.${k} is not a setting; use everyHours, everyAccepted, everyLanded or off`);
    if (k === 'off' ? typeof v !== 'boolean' : !(v === null || (Number.isInteger(v) && v > 0))) throw new Error(`${MANIFEST}: deliveryRetro.${k} must be ${k === 'off' ? 'true or false' : 'a positive integer or null'}`);
  }
}
// The cadence a manifest sets, with the defaults for what it leaves out; read live by the pump from the project's file.
export function deliveryRetroSetting(manifest, MANIFEST = 'the manifest') {
  if (manifest?.deliveryRetro === undefined) return { ...DELIVERY_RETRO };
  checkDeliveryRetro(manifest.deliveryRetro, MANIFEST);
  return { ...DELIVERY_RETRO, ...manifest.deliveryRetro };
}

// `release` is what hb release reads (DH-988): the commands it runs after the activating upgrade, in order, and the
// repo-relative files or folders its commit may also hold; `after` (DH-989) lists the commands it runs after the push.
// A path is a plain POSIX one: no `..`, no drive, no empty segment.
const repoRelative = (p) => typeof p === 'string' && !!p.trim() && !p.startsWith('/') && !/^[A-Za-z]:/.test(p) && !p.includes('\\') && p.split('/').every((s) => s && s !== '.' && s !== '..');
function checkRelease(r, fail) {
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!object(r)) fail('release must be an object');
  for (const [k, v] of Object.entries(r)) {
    if (k === 'checks') {
      if (!object(v) || !Object.keys(v).length || Object.entries(v).some(([name, c]) => !name.trim() || typeof c !== 'string' || !c.trim())) fail('release.checks must be a nonempty map of names to nonempty command strings');
    } else if (k === 'include') {
      if (!Array.isArray(v) || !v.every(repoRelative)) fail('release.include must be an array of repo-relative paths (no leading /, drive, backslash or .. segment)');
    } else if (k === 'after') {
      if (!Array.isArray(v) || !v.length || v.some((c) => typeof c !== 'string' || !c.trim())) fail('release.after must be a nonempty array of nonempty command strings');
    } else fail(`release.${k} is not a setting; use release.checks, release.include or release.after`);
  }
}

// A project adds vendors to a shipped provider that has `keys`, such as pi, and sets nothing else: a new provider id is a hb
// table entry (the pinned Archon registers a fixed few), and `unsupported`, `nodeLines` and `nonLoopNodeLines` stay hb's. Checked per layer, like the others.
const VENDOR = /^[a-z][a-z0-9-]*$/;
const VARIABLE = /^[A-Z][A-Z0-9_]*$/;
function checkProviders(p, MANIFEST) {
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const fail = (msg) => { throw new Error(`${MANIFEST}: ${msg}`); };
  if (!object(p)) fail('providers must be an object');
  const open = Object.keys(PROVIDER_TABLE).filter((id) => PROVIDER_TABLE[id].keys);
  for (const [id, entry] of Object.entries(p)) {
    if (!open.includes(id)) fail(`providers.${id} is not a provider that takes vendors; use ${open.join(' or ')}`);
    if (!object(entry)) fail(`providers.${id} must be an object with keys`);
    for (const field of Object.keys(entry)) if (field !== 'keys') fail(`providers.${id}.${field} is not a setting; a project sets only providers.${id}.keys`);
    if (!object(entry.keys)) fail(`providers.${id}.keys must be an object of vendor: variable`);
    for (const [vendor, variable] of Object.entries(entry.keys)) {
      const at = `providers.${id}.keys.${vendor}`;
      if (!VENDOR.test(vendor)) fail(`${at}: vendor name must match ${VENDOR}`);
      const shipped = PROVIDER_TABLE[id].keys;
      if (Object.hasOwn(shipped, vendor)) {
        if (variable !== shipped[vendor]) fail(`${at}: ${vendor} is shipped with ${shipped[vendor]}; a project cannot give it another variable`);
      } else if (variable !== null && !(typeof variable === 'string' && VARIABLE.test(variable))) fail(`${at}: the variable must be null or a name matching ${VARIABLE}`);
    }
  }
}

// By provider, then by vendor; both layers passed checkProviders.
function mergeProviders(base = {}, own = {}) {
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(own)])].map((id) => [id, { keys: { ...base[id]?.keys, ...own[id]?.keys } }]));
}

// The optional providerProfiles policy (DH-1169): a profiles map, a nonempty ordered allowed list and failover. The whole
// policy is inherited or replaced whole, never merged key by key. Checked per layer for shape, then again on the merged
// manifest, where a Pi vendor is checked against the shipped table plus the project's own providers. A credential is
// never a reference: no value is repeated in a refusal.
const PROFILE_ID = /^[a-z][a-z0-9-]*$/;
const SOURCE_VAR = /^[A-Z][A-Z0-9_]*$/;
const PROFILE_FIELDS = new Set(['modelSet', 'mapping', 'modelClass', 'accounts']);
const ACCOUNT_FIELDS = { claude: new Set(['claudeConfigDir', 'apiKeyEnv']), codex: new Set(['codexHome']), pi: new Set(['apiKeyEnv']) };
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function checkApiKeyEnv(value, provider, at, fail) {
  if (!object(value) || !Object.keys(value).length) fail(`${at} must be a nonempty map of ${provider === 'pi' ? 'vendors' : 'anthropic'} to source variable names`);
  for (const [key, source] of Object.entries(value)) {
    if (provider === 'claude' && key !== 'anthropic') fail(`${at}.${key} is not a reference; the Claude API route reads anthropic`);
    if (provider === 'pi' && !VENDOR.test(key)) fail(`${at}.${key}: vendor name must match ${VENDOR}`);
    // Only the shape here; the merged manifest checks the vendor against the shipped and project tables.
    if (!(typeof source === 'string' && SOURCE_VAR.test(source))) fail(`${at}.${key} must name an environment variable, not a credential value`);
  }
}
export function checkAccounts(accounts, id, fail) {
  const at = `providerProfiles.profiles.${id}.accounts`;
  if (!object(accounts)) fail(`${at} must be an object of provider account references`);
  for (const [provider, entry] of Object.entries(accounts)) {
    const fields = ACCOUNT_FIELDS[provider];
    if (!fields) fail(`${at}.${provider} is not a provider; use claude, codex or pi`);
    if (!object(entry)) fail(`${at}.${provider} must be an object of account references`);
    for (const [field, value] of Object.entries(entry)) {
      const where = `${at}.${provider}.${field}`;
      if (!fields.has(field)) fail(`${where} is not a supported ${provider} account reference; use ${[...fields].join(' or ')}`);
      if (field === 'claudeConfigDir' || field === 'codexHome') {
        if (typeof value !== 'string' || !(path.isAbsolute(value) || value.startsWith('~/')) || /\$[\w{]/.test(value)) {
          fail(`${where} must be an absolute folder path or start with ~/`);
        }
      } else checkApiKeyEnv(value, provider, where, fail);
    }
    if (provider === 'claude' && entry.claudeConfigDir !== undefined && entry.apiKeyEnv !== undefined) fail(`${at}.claude sets both claudeConfigDir and apiKeyEnv; the subscription folder and the API route are exclusive`);
  }
}
export function checkProviderProfiles(p, MANIFEST = 'the manifest', vendors = null) {
  const fail = (msg) => { throw new Error(`${MANIFEST}: ${msg}`); };
  if (!object(p)) fail('providerProfiles must be an object with profiles, allowed and optional failover');
  for (const k of Object.keys(p)) if (!['profiles', 'allowed', 'failover'].includes(k)) fail(`providerProfiles.${k} is not a setting; use profiles, allowed or failover`);
  if (p.failover !== undefined && typeof p.failover !== 'boolean') fail('providerProfiles.failover must be true or false');
  if (!object(p.profiles) || !Object.keys(p.profiles).length) fail('providerProfiles.profiles must be a nonempty map of profile ids to definitions');
  for (const [id, def] of Object.entries(p.profiles)) {
    const at = `providerProfiles.profiles.${id}`;
    if (!PROFILE_ID.test(id)) fail(`${at}: a profile id must match ${PROFILE_ID}`);
    if (!object(def)) fail(`${at} must be an object`);
    for (const k of Object.keys(def)) if (!PROFILE_FIELDS.has(k)) fail(`${at}.${k} is not a setting; use modelSet, mapping, modelClass or accounts`);
    if ((def.modelSet === undefined) === (def.mapping === undefined)) fail(`${at} must set exactly one of modelSet or mapping`);
    if (def.modelSet !== undefined) {
      if (typeof def.modelSet !== 'string' || !modelSets().includes(def.modelSet)) fail(`${at}.modelSet must be a shipped set; use one of ${modelSets().join(', ')}`);
    } else if (!object(def.mapping) || !Object.keys(def.mapping).length || Object.values(def.mapping).some((v) => typeof v !== 'string' || !v.trim())) {
      fail(`${at}.mapping must be a nonempty map of model keys to "<provider>/<model> [effort]" strings`);
    }
    if (def.modelClass !== undefined && !(typeof def.modelClass === 'string' && def.modelClass.trim())) fail(`${at}.modelClass must be a nonempty label`);
    if (def.accounts !== undefined) checkAccounts(def.accounts, id, fail);
  }
  if (!Array.isArray(p.allowed) || !p.allowed.length) fail('providerProfiles.allowed must be a nonempty ordered list of profile ids');
  const seen = new Set();
  for (const [i, id] of p.allowed.entries()) {
    if (typeof id !== 'string' || !Object.hasOwn(p.profiles, id)) fail(`providerProfiles.allowed[${i}] names ${JSON.stringify(id)}, which is not a defined profile`);
    if (seen.has(id)) fail(`providerProfiles.allowed names ${id} more than once; list each profile once`);
    seen.add(id);
  }
  if (vendors) for (const [id, def] of Object.entries(p.profiles)) {
    for (const [vendor, source] of Object.entries(def.accounts?.pi?.apiKeyEnv ?? {})) {
      const at = `providerProfiles.profiles.${id}.accounts.pi.apiKeyEnv.${vendor}`;
      if (!Object.hasOwn(vendors, vendor)) fail(`${at} is not a Pi vendor; use ${Object.keys(vendors).join(', ')}`);
      if (vendors[vendor] === null) fail(`${at}: vendor ${vendor} needs no key, so omit the entry`);
    }
  }
}

// The shipped profiles pin every outside component, so an update is an edit of its pin. Checked per file, before
// the merge, so a project's own override cannot hide a range in the profile it extends.
export function checkShippedPins(file, components) {
  const where = path.relative(builderRoot, file).split(path.sep).join('/');
  for (const [id, c] of Object.entries(components)) {
    if (!c?.source || c.source.type === 'local') continue;
    const s = c.source;
    const fail = (msg) => { throw new Error(`${where}: ${id}: ${msg}`); };
    if (s.type === 'github-release' && s.commit !== undefined) fail(`commit "${s.commit}" is for a git source; a release is pinned by source.constraint alone, so remove source.commit`);
    if (s.commit !== undefined && s.constraint !== undefined) fail(`constraint "${s.constraint}" and commit "${s.commit}" both pin this source; keep the constraint for a release tag or the commit for a source without tags`);
    if (s.commit !== undefined) {
      if (!COMMIT.test(s.commit)) fail(`commit "${s.commit}" is not 40 lowercase hex characters; set source.commit to the full commit id`);
    } else if (!EXACT.test(s.constraint ?? '')) {
      const pin = s.constraint === undefined || s.constraint === null ? 'has no pin' : `constraint "${s.constraint}" is not one exact version`;
      fail(`${pin}; set source.constraint to one exact version x.y.z${s.type === 'github-release' ? '' : ', or source.commit to a full commit id for a source without release tags'}`);
    }
  }
}

function resolveExtends(ref, baseDir) {
  const file = ref.startsWith('hb:') ? path.join(builderRoot, 'profiles', ref.slice(3)) : path.resolve(baseDir, ref);
  return (exists(file) && fs.statSync(file).isDirectory() && baseManifestPath(file)) || file;
}

// Refusals say what is wrong and never repeat the text: a reference can carry a credential.
// A `//` after the scheme needs a version part, so an unversioned subpath is refused rather than read as URL text.
export function parseGitRef(text, MANIFEST = 'the manifest') {
  const refuse = (why) => {
    throw new Error(`${MANIFEST}: git reference ${why}`);
  };
  if (SCHEME.test(text)) {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*@/.test(text)) refuse('has user information; sign in with git\'s credential helper or SSH key instead');
    if (/[?#]/.test(text)) refuse('has a query string or fragment');
  }
  let repo = text;
  let constraint = null;
  let subpath = null;
  const at = text.lastIndexOf('@');
  if (at >= 0) {
    const tail = text.slice(at + 1);
    const cut = tail.indexOf('//');
    if (cut >= 0) [constraint, subpath] = [tail.slice(0, cut), tail.slice(cut + 2)];
    else if (!/[/:]/.test(tail)) constraint = tail;
    if (constraint !== null) repo = text.slice(0, at);
  }
  if (constraint === '') refuse('has an empty version after @');
  if (subpath !== null && (!subpath || /^([/\\]|[A-Za-z]:)/.test(subpath) || subpath.split(/[/\\]/).includes('..'))) {
    refuse('has a path after // that is empty, absolute or contains ..');
  }
  let url;
  if (/^[^@/:]+@[^/:]+:/.test(repo)) {
    if (repo.split('@')[0] !== 'git') refuse('names a user other than git');
    url = repo;
  } else if (SCHEME.test(repo) || /^(?:[A-Za-z]:[\\/]|[\\/])/.test(repo)) url = repo;
  else if (/^[A-Za-z0-9][^/:@\s]*\/[^/:@\s]+$/.test(repo)) url = `https://github.com/${repo}`;
  else if (repo.startsWith('.')) refuse('is a relative path; use an absolute path, a URL or owner/repo');
  else refuse('is not owner/repo, a URL or an absolute path');
  // A UNC prefix (\\server or //server) opens the path and is not a subpath separator.
  const rest = SCHEME.test(url) ? url.replace(SCHEME, '') : url.replace(/^(?:\\\\|\/\/)/, '');
  if (constraint === null && rest.includes('//')) refuse('has a // path with no version part; write git:<repo>@<version>//<path>');
  return { url, constraint, path: subpath };
}

// The manifest of a shared harness, under both of its names, relative to its repository's root. `sub` is the reference's folder.
export const gitManifestPaths = (sub) => MANIFEST_NAMES.map((f) => path.join(sub ?? '', f).split(path.sep).join('/'));

// Every path a build reads from a shared harness: its manifest and the folders of its own local components. A new manifest
// field that names a file of a shared harness must be added here, or a smaller copy lacks that file.
// An absolute path or one outside the repository is left to the build's own check. undefined: the whole repository.
function gitNeededPaths(root, file, sub) {
  const needed = gitManifestPaths(sub);
  for (const c of Object.values(readJson(file)?.components ?? {})) {
    const from = c?.source?.type === 'local' ? c.source.path : null;
    if (typeof from !== 'string' || path.isAbsolute(from)) continue;
    const rel = path.relative(root, path.resolve(path.dirname(file), from));
    if (!rel) return undefined;
    if (rel.split(path.sep)[0] !== '..') needed.push(rel.split(path.sep).join('/'));
  }
  return [...new Set(needed)];
}

// DH-2866: what a layer's component entries do to the components below it. An entry with a source of its own replaces the
// component, so its content is the layer's; any other new value but `enabled` only changes it.
function layerChanges(below, entries) {
  const out = { brings: [], replaces: [], changes: [], switchesOn: [], switchesOff: [], leavesOut: [] };
  for (const [id, c] of Object.entries(entries)) {
    const was = below[id];
    if (c === null) { if (was) out.leavesOut.push(id); continue; }
    if (!was) { out.brings.push(id); continue; }
    if (c.source) out.replaces.push(id);
    else if (Object.keys(c).some((k) => k !== 'enabled' && !isDeepStrictEqual(c[k], was[k]))) out.changes.push(id);
    const on = c.enabled === undefined ? was.enabled !== false : c.enabled !== false;
    if (on !== (was.enabled !== false)) out[on ? 'switchesOn' : 'switchesOff'].push(id);
  }
  return out;
}

// DH-2911: what a layer may set beside policy.append: the bytes a harness keeps free for a project's own rules, what a rule that does not
// fit does to the build, and the room the backlog summary keeps.
const POLICY_SETTINGS = {
  reserveBytes: [(v) => Number.isInteger(v) && v >= 0 && v <= 8500, 'a whole number of bytes from 0 to 8500'],
  overflow: [(v) => v === 'warn' || v === 'stop', '"warn" or "stop"'],
  summary: [(v) => v === 'full' || v === 'short', '"full" or "short"'],
};
function checkPolicy(policy, fail) {
  if (policy === null) return;
  if (typeof policy !== 'object' || Array.isArray(policy)) fail('policy must be an object');
  for (const [key, value] of Object.entries(policy)) {
    if (key === 'append') continue;
    if (!Object.hasOwn(POLICY_SETTINGS, key)) fail(`policy.${key} is not a setting; use append, ${Object.keys(POLICY_SETTINGS).join(', ')}`);
    const [valid, what] = POLICY_SETTINGS[key];
    if (!valid(value)) fail(`policy.${key} must be ${what}`);
  }
}

// The line of each policy.append entry in a manifest's text, by position, so two rules with the same text stay apart. The text has
// already passed JSON.parse; a repeated key starts the list again, because the parser keeps the last one.
function appendLines(text) {
  const open = [];
  let lines = [];
  let line = 1;
  for (const [token] of text.matchAll(/\n|"(?:[^"\\]+|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    const top = open.at(-1);
    if (token === '\n') line++;
    else if (token === '}' || token === ']') open.pop();
    else if (token === ',') { if (top.object) top.key = null; }
    else if (token === ':') continue;
    else if (top?.object && top.key === null) top.key = JSON.parse(token);
    else {
      const at = open.map((o) => (o.object ? o.key : '[]')).join('\n');
      if (at === 'policy' || at === 'policy\nappend') lines = [];
      else if (at === 'policy\nappend\n[]') lines.push(line);
      if (token === '{' || token === '[') open.push({ object: token === '{', key: null });
    }
  }
  return lines;
}

// The checks each layer passes before the merge; `name` prefixes the message and names the layer.
function checkLayer(raw, name) {
  const fail = (msg) => { throw new Error(`${name}: ${msg}`); };
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if ('testBudget' in raw && !object(raw.testBudget)) fail('testBudget must be an object');
  if ('checks' in raw) checkChecks(raw.checks, name);
  if ('optimisation' in raw) checkOptimisation(raw.optimisation, name);
  if ('deliveryRetro' in raw) checkDeliveryRetro(raw.deliveryRetro, name);
  if ('providers' in raw) checkProviders(raw.providers, name);
  if ('providerProfiles' in raw) checkProviderProfiles(raw.providerProfiles, name);
  if ('limits' in raw && !object(raw.limits)) fail('limits must be an object');
  if ('improvement' in raw && !object(raw.improvement)) fail('improvement must be an object');
  checkImprovement(raw.improvement, fail);
  checkTestBudget(raw.testBudget, fail);
  if ('lfs' in raw) checkLfs(raw.lfs, fail);
  if ('policy' in raw) checkPolicy(raw.policy, fail);
}

// The settings in `text`; a text that is no JSON is refused under the name `where`, without quoting it.
function parseSettings(text, where) {
  try { return JSON.parse(text); } catch (e) { throw new Error(`${where}: invalid JSON${settingsFault(text, e)}`); }
}

// Merge order is base first, then the extending project; components merge by id.
// A git base is used at the commit its lock entry pins. refresh re-resolves every git base; a reference with no pin is pinned.
// offline never fetches: a git base is read from its lock pin and a complete store snapshot only (the outdated check).
export function loadManifest(projectDir, { refresh = false, locked = false, offline = false } = {}) {
  const MANIFEST = manifestName(projectDir);
  const LOCK = path.basename(lockPath(projectDir));
  const root = path.resolve(projectDir, MANIFEST);
  // The lock is read only when a git base is loaded, so a build with no git base never parses it.
  let pinsRead;
  const pinsOf = () => (pinsRead ??= readJson(lockPath(projectDir), {}).bases ?? {});
  const bases = {};
  // The most derived layer that carried `checks: none`, which is the one the merged declaration comes from when the
  // merge keeps it. A git base is named by its reference, not by the cache path it was read from.
  let checksNoneAt = null;
  // DH-2227: per loaded layer, the git reference of the layer that set each component's source (null for a non-git layer);
  // build-time only, so it stays out of the components and the lock.
  const origins = new WeakMap();
  // DH-2866: the layers, the project first; a folder layer is known by its own name and version, never by its path.
  const layers = [];
  // DH-2911: who added each policy.append line and where it stands, in the order of the merged list, and the layer whose overflow counts.
  const policySources = { lines: [], overflow: null };
  // A repeated link is named with the links from its first appearance, so the message reads A -> B -> A.
  const link = (chain, id, label) => {
    const at = chain.findIndex((l) => l.id === id);
    if (at >= 0) throw new Error(`${MANIFEST}: extends cycle: ${[...chain.slice(at), { label }].map((l) => l.label).join(' -> ')}`);
    return [...chain, { id, label }];
  };
  const loadGit = (ref, chain) => {
    const { url, constraint, path: sub } = parseGitRef(ref.slice(GIT.length), MANIFEST);
    const next = link(chain, JSON.stringify([url, constraint, sub]), ref);
    let file;
    try {
      const pins = refresh && !offline ? {} : pinsOf();
      if (offline && !pins[ref]) throw new Error(`${ref} is not in the store; run hb build or hb update`);
      if (locked && !pins[ref]) throw new Error('missing locked base; run hb update first');
      const pin = !pins[ref] ? pinRemote(ref, { url, constraint }) : pins[ref];
      if (!SHA.test(pin.commit ?? '') || typeof pin.version !== 'string') throw new Error('the pinned commit is not a 40-character SHA; run hb update');
      bases[ref] = { version: pin.version, tag: pin.tag ?? null, commit: pin.commit };
      const copyOf = (paths) => {
        const dir = offline ? storedSnapshot(pin.commit, paths) : snapshotGit({ url }, pin.commit, paths);
        if (!dir) throw new Error(`${ref} is not in the store; run hb build or hb update`);
        return dir;
      };
      const first = copyOf(gitManifestPaths(sub));
      file = baseManifestPath(path.join(first, sub ?? ''));
      if (!file) throw new Error(`no ${MANIFEST} at ${sub ?? 'the repository root'}`);
      file = path.join(copyOf(gitNeededPaths(first, file, sub)), path.relative(first, file));
    } catch (err) {
      throw new Error(`${MANIFEST}: ${ref}: ${err.message}`);
    }
    return load(file, next, ref, ref);
  };
  // DH-1555: a git layer's setting error names the running hb and, when the lock pins another commit, the locked way out.
  const gitHint = (ref) => {
    let pin;
    try { pin = pinsOf()[ref]; } catch { /* an unreadable lock offers no locked way out */ }
    const version = readJson(path.join(builderRoot, 'package.json')).version;
    return `This hb is ${version}; ${pin?.commit && pin.commit !== bases[ref].commit ? `keep the locked ${pin.version} with hb upgrade --locked, or update hb` : 'update hb'}.`;
  };
  // `gitRef` is set only on the layer a git reference resolved to; a layer under it has its own file or reference.
  const load = (file, chain, from, gitRef = null) => {
    const text = fs.readFileSync(file, 'utf8');
    // A layer other than the project's own is named, so its error does not read as a fault in the project's manifest.
    const where = gitRef ? `${MANIFEST}: ${gitRef} (resolved ${bases[gitRef].version} at ${bases[gitRef].commit.slice(0, 12)})`
      : file === root ? MANIFEST : `${MANIFEST}: ${file}`;
    const raw = parseSettings(text, where);
    // `in` quotes a value that is no object in its error.
    if (raw === null || typeof raw !== 'object') throw new Error(`${where}: expected a JSON object`);
    if ('bases' in raw) throw new Error(`${MANIFEST}: bases is written by hb into ${LOCK}; remove it`);
    const rel = path.relative(PROFILES, file);
    const shipped = rel && rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel);
    if (shipped) checkShippedPins(file, raw.components ?? {});
    try {
      checkLayer(raw, where);
    } catch (err) {
      throw gitRef ? new Error(`${err.message}. ${gitHint(gitRef)}`) : err;
    }
    // Layers load from the most derived to the base, so the first one that says none is the one the project's own text wins from.
    if (raw.checks === 'none' && !checksNoneAt) checksNoneAt = from ? { ref: from } : { file };
    const dir = path.dirname(file);
    const own = { ...raw, components: absolutize(structuredClone(raw.components ?? {}), dir) };
    const setBy = (inherited) => {
      const out = { ...inherited };
      for (const [id, c] of Object.entries(own.components)) {
        if (c === null) delete out[id];
        else if (c.source) out[id] = gitRef;
      }
      return out;
    };
    // Called base first, as the merge adds the policy lines.
    const note = (below) => {
      const name = raw.name ?? null;
      const version = gitRef ? bases[gitRef].version : shipped ? readJson(path.join(builderRoot, 'package.json')).version : raw.version ?? null;
      layers.unshift({ name, version, origin: file === root ? 'project' : gitRef ?? (shipped ? 'shipped' : 'folder'), ...layerChanges(below, own.components) });
      const at = path.basename(file) + (file === root ? '' : ` of ${name ?? 'the shared harness'}${version ? ` ${version}` : ''}`);
      const owner = file === root ? 'project' : shipped ? 'base' : 'harness';
      const lines = appendLines(text);
      policySources.lines.push(...[...(raw.policy?.append ?? [])].map((_, i) => ({ owner, at: `${at} line ${lines[i]}` })));
      if (raw.policy?.overflow !== undefined) policySources.overflow = at;
    };
    if (!raw.extends) {
      note({});
      own.components = Object.fromEntries(Object.entries(own.components).filter(([, c]) => c));
      origins.set(own, setBy({}));
      return own;
    }
    if (from && !raw.extends.startsWith('hb:') && !raw.extends.startsWith(GIT)) {
      throw new Error(`${MANIFEST}: ${from}: a git base may extend only hb:<name> or a git: reference`);
    }
    // A git base's relative paths would resolve inside the cache, so only the two forms above are allowed under it.
    let base;
    if (raw.extends.startsWith(GIT)) base = loadGit(raw.extends, chain);
    else {
      const target = resolveExtends(raw.extends, dir);
      base = load(target, link(chain, target, target), from);
    }
    note(base.components);
    const components = { ...base.components };
    for (const [id, c] of Object.entries(own.components)) {
      if (c === null) delete components[id];
      else components[id] = { ...components[id], ...c };
    }
    const archon = { ...base.archon, ...own.archon };
    // An inherited plugin list drops only the ids this layer removes (`"<id>": null`), so removing a plugin never breaks the build; any other id that is no plugin stays, and the build refuses it by name, as for a project's own list.
    if (Array.isArray(base.archon?.workflowPlugins) && !('workflowPlugins' in (own.archon ?? {}))) archon.workflowPlugins = base.archon.workflowPlugins.filter((id) => own.components[id] !== null);
    const merged = {
      ...base,
      ...own,
      components,
      archon,
      checks: mergeChecks(base.checks, own.checks),
      testBudget: { ...base.testBudget, ...own.testBudget },
      optimisation: { ...base.optimisation, ...own.optimisation },
      limits: { ...base.limits, ...own.limits },
      ...((base.improvement || own.improvement) && { improvement: { ...base.improvement, ...own.improvement } }),
      ...((base.providers || own.providers) && { providers: mergeProviders(base.providers, own.providers) }),
      policy: { ...base.policy, ...own.policy, append: [...(base.policy?.append ?? []), ...(own.policy?.append ?? [])] },
    };
    origins.set(merged, setBy(origins.get(base)));
    return merged;
  };
  const manifest = load(root, [{ id: root, label: root }], null);
  validate(manifest, MANIFEST);
  const checksNone = manifest.checks === 'none' && checksNoneAt
    ? { file: checksNoneAt.ref ?? declarationFile(checksNoneAt.file, path.resolve(projectDir)), line: 'checks: none' } : null;
  const componentBases = Object.fromEntries(Object.entries(origins.get(manifest)).filter(([id, ref]) => ref && manifest.components[id]));
  // The release takes its name and version from the merged manifest, so the project's layer does too.
  Object.assign(layers[0], { name: manifest.name, version: manifest.version });
  // Only a harness between the project and the shipped one gives a record; every other project's release stays as it was.
  const harness = layers.some(({ origin }) => origin !== 'project' && origin !== 'shipped');
  return { ...manifest, bases, componentBases, policySources, ...(harness && { layers }), ...(checksNone && { checksNone }) };
}

// A patch must never write one of these keys: an assignment to it reaches a prototype, directly or through a
// constructor. mergePatch refuses them too, so an overlay that bypassed this check still cannot pollute.
export const COMPONENT_TEXTS = ['description', 'rationale', 'effect'];
export const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// An overlay file key is relative to the component's destination folder, so an absolute or drive path or a `..`
// segment would write outside the release.
const overlayPath = (key) => !key || /^[\\/]/.test(key) || /^[A-Za-z]:/.test(key) || key.split(/[/\\]/).includes('..');

function checkPatchKeys(id, file, patch, fail, at = '') {
  for (const [k, v] of Object.entries(patch)) {
    if (PROTOTYPE_KEYS.has(k)) fail(`${id}: overlay.${file}${at}: patch key "${k}" must not name a prototype`);
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) checkPatchKeys(id, file, v, fail, `${at}.${k}`);
  }
}

export function validateTiers(tiers, fail = message => { throw new Error(message); }) {
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const argv = (v) => Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x.trim());
  if (!object(tiers) || Object.keys(tiers).some((k) => !['quick', 'full', 'singleTest', 'baselineSetup', 'afterFix', 'reportOnly'].includes(k))) fail('checkTiers must contain quick, full, singleTest and optional baselineSetup, afterFix and reportOnly');
  const literal = (v) => typeof v === 'string' && v.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part));
  const report = tiers.reportOnly;
  if (report !== undefined && (!object(report) || Object.keys(report).some(k => !['directory', 'edits', 'checks'].includes(k))
    || (report.directory === undefined && report.edits === undefined) || (report.directory !== undefined && !literal(report.directory))
    || (report.edits !== undefined && !(Array.isArray(report.edits) && report.edits.length && report.edits.every(literal))))) {
    fail('checkTiers.reportOnly requires checks and a directory, a nonempty edits list or both, each path literal and relative');
  }
  for (const tier of ['quick', 'full', 'afterFix', ...(report ? ['reportOnly'] : [])]) {
    const checks = tier === 'reportOnly' ? report.checks : tiers[tier];
    if (tier === 'afterFix' && checks === undefined) continue;
    if (!object(checks) || !Object.keys(checks).length || Object.entries(checks).some(([k, v]) => !k.trim() || typeof v !== 'string' || !v.trim())) fail(`checkTiers.${tier} must be a nonempty map of commands`);
  }
  if (!argv(tiers.singleTest) || tiers.singleTest.filter((x) => x === '{test}').length !== 1 || tiers.singleTest.some((x) => x !== '{test}' && x.includes('{test}'))) fail('checkTiers.singleTest must contain exactly one whole-argument {test}');
  if (tiers.baselineSetup !== undefined && !argv(tiers.baselineSetup)) fail('checkTiers.baselineSetup must be a nonempty argv array');
}

export function validate(m, MANIFEST = 'the manifest') {
  const fail = (msg) => {
    throw new Error(`${MANIFEST}: ${msg}`);
  };
  if (!m.name) fail('name is required');
  // The release id `<name>-<version>` names folders under the state folder's build and releases folders; a separator or a
  // `..` segment would resolve outside them.
  if (/[\\/]/.test(m.name) || m.name === '..') fail('name must not contain a path separator or be ".."');
  if (!/^\d+\.\d+\.\d+$/.test(m.version ?? '')) fail('version must be x.y.z');
  if (m.implementMaxTries !== undefined && (!Number.isInteger(m.implementMaxTries) || m.implementMaxTries < 1)) fail('implementMaxTries must be a positive integer');
  if (m.jev !== undefined && typeof m.jev !== 'boolean') fail('jev must be true or false');
  // DH-1670: this project's heavy-check slot limit; HB_HEAVY_CHECKS=0 stays the only way to turn the limit off.
  if (m.heavyChecks !== undefined && !(Number.isInteger(m.heavyChecks) && m.heavyChecks > 0)) fail('heavyChecks must be a positive integer');
  const slots = slotsProblem(m.slots);
  if (slots) fail(slots);
  // DH-2142: the agent pool's places and role caps.
  const pool = agentPoolProblem(m.agentPool);
  if (pool) fail(pool);
  // DH-1351: the folders go into a policy line, where Archon would read `$` or `{{ }}` in a prompt.
  if (m.designReferences !== undefined && !(Array.isArray(m.designReferences) && m.designReferences.every((p) => typeof p === 'string' && p.trim() && !/\$|\{\{|\}\}/.test(p)))) {
    fail('designReferences must be an array of nonempty folder paths with no $, {{ or }}');
  }
  // DH-3070: a change to one of these paths makes hb name the tryout after its build.
  if (m.tryout !== undefined && !(Array.isArray(m.tryout?.paths) && Object.keys(m.tryout).length === 1 && m.tryout.paths.every((p) => typeof p === 'string' && p.trim()))) {
    fail('tryout must be { "paths": [...] } with nonempty file or folder paths');
  }
  for (const [id, c] of Object.entries(m.components)) {
    // A switch or another partial entry changes a component of the harness below; here there is none to change.
    if (c.kind === undefined && c.source === undefined) fail(`components.${id}: no harness this project extends has a component ${id}, so there is nothing for this entry to change; correct the name, or remove the entry with hb component remove ${id}`);
    if (!KINDS.has(c.kind)) fail(`${id}: unknown kind ${c.kind}`);
    if (!['git', 'local', 'github-release'].includes(c.source?.type)) fail(`${id}: unknown source type`);
    if (c.kind === 'tool' && c.source.type !== 'github-release') fail(`${id}: tools need a github-release source`);
    if (c.source.type === 'github-release') {
      if (!c.assets) fail(`${id}: assets required`);
      if (typeof c.assets !== 'object' || Array.isArray(c.assets)) fail(`${id}: assets must be an object of platform to file name`);
      // The name is joined into the release URL and the tool folder, so it must be one file name and not a path.
      for (const [platform, name] of Object.entries(c.assets)) {
        if (!bareFileName(name)) fail(`${id}: assets.${platform} "${name}" must be a bare file name: not empty, no folder or drive, and not "." or ".."`);
      }
      if (c.bin !== undefined && (!c.bin || typeof c.bin !== 'object' || Array.isArray(c.bin))) fail(`${id}: bin must be an object of platform to executable path`);
      for (const [platform, bin] of Object.entries(c.bin ?? {})) {
        if (!toolBinPath(bin)) fail(`${id}: bin.${platform} ${JSON.stringify(bin)} must be a file name or one folder and a file name: not empty, absolute or a drive, no "." or ".." part, and no deeper folder`);
      }
    }
    // null is the natural way to extend a component that has an overlay with none; a patch object still deletes a key with null.
    if (c.overlay !== undefined && c.overlay !== null && (typeof c.overlay !== 'object' || Array.isArray(c.overlay))) fail(`${id}: overlay must be null or an object of file patches`);
    for (const [file, patch] of Object.entries(c.overlay ?? {})) {
      if (overlayPath(file)) fail(`${id}: overlay file key "${file}" must be a relative path inside the component's folder`);
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) fail(`${id}: overlay.${file} must be an object patch`);
      checkPatchKeys(id, file, patch, fail);
    }
    // DH-1618: a plugin's Codex hooks file, a path inside the component that the build reads and copies with its folder.
    if (c.codexHooks !== undefined) {
      if (c.kind !== 'plugin') fail(`${id}: codexHooks is for a plugin component`);
      if (!repoRelative(c.codexHooks)) fail(`${id}: codexHooks ${JSON.stringify(c.codexHooks)} must be a relative path inside the component, with no "." or ".." part`);
    }
    if (c.licenseDecision !== undefined &&!(typeof c.licenseDecision === 'string' && c.licenseDecision.trim())) fail(`${id}: licenseDecision must be a reason string`);
    // DH-1391: the texts the Setup view shows for the component.
    for (const f of COMPONENT_TEXTS) if (c[f] !== undefined && !(typeof c[f] === 'string' && c[f].trim())) fail(`${id}: ${f} must be a nonblank string`);
    if (c.source.commit !== undefined) {
      if (c.source.type !== 'git') fail(`${id}: commit is for a git source`);
      if (c.source.constraint !== undefined) fail(`${id}: constraint and commit both pin one source; keep one`);
      if (!COMMIT.test(c.source.commit)) fail(`${id}: commit "${c.source.commit}" is not 40 lowercase hex characters`);
    }
  }
  if (m.modelSet != null) {
    if (typeof m.modelSet !== 'string') fail('modelSet must be a set name or null');
    if (!modelSets().includes(m.modelSet)) fail(`modelSet ${m.modelSet} is not a model set; use one of ${modelSets().join(', ')}`);
  }
  if (m.modelClasses !== undefined) {
    const problem = modelClassesProblem(m.modelClasses);
    if (problem) fail(problem);
  }
  // DH-1429: the steps that render their lean prompt variant on a frontier-class model; the build refuses an unknown step.
  if (m.leanPrompts !== undefined) {
    if (!Array.isArray(m.leanPrompts)) fail('leanPrompts must be an array of <workflow>.<step> IDs');
    m.leanPrompts.forEach((id, i) => {
      if (!(typeof id === 'string' && id.trim())) fail(`leanPrompts[${i}] must be a nonblank <workflow>.<step> ID`);
    });
  }
  if (m.providerProfiles !== undefined) {
    checkProviderProfiles(m.providerProfiles, MANIFEST, { ...PROVIDER_TABLE.pi.keys, ...(m.providers?.pi?.keys ?? {}) });
  }
  resolveLimits(m.limits, MANIFEST);
  checkImprovement(m.improvement, fail);
  if (m.optimisation !== undefined) checkOptimisation(m.optimisation, MANIFEST);
  if (m.deliveryRetro !== undefined) checkDeliveryRetro(m.deliveryRetro, MANIFEST);
  checkTestBudget(m.testBudget, fail);
  // `none` declares that no internal check runs, so a tier map has nothing to run: the two forms cannot be combined.
  if (m.checks === 'none' && m.checkTiers !== undefined) fail(`${CHECK_FORMS}; "none" cannot be combined with checkTiers, so keep one form`);
  if (m.checkSetup !== undefined && !(Array.isArray(m.checkSetup) && m.checkSetup.length && m.checkSetup.every((x) => typeof x === 'string' && x.trim()))) fail('checkSetup must be a nonempty argv array of nonempty strings');
  if (m.lfs !== undefined) checkLfs(m.lfs, fail);
  // DH-1552: the free space one run needs where Archon creates run worktrees, checked before every worktree launch.
  if (m.disk !== undefined) {
    if (m.disk === null || typeof m.disk !== 'object' || Array.isArray(m.disk)) fail('disk must be an object');
    for (const [k, v] of Object.entries(m.disk)) {
      if (k !== 'runGB') fail(`disk.${k} is not a setting`);
      if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) fail('disk.runGB must be a positive number of GB');
    }
  }
  // DH-1731: "run": { "memoryTmp": false } keeps workflow runs on the caller's temp folder (src/run-memory-tmp.mjs).
  // DH-2995: "run": { "rebuildable": ["dist"] } names ignored files a cut-off run may lose (src/unsaved-files.mjs).
  if (m.run !== undefined) {
    if (m.run === null || typeof m.run !== 'object' || Array.isArray(m.run)) fail('run must be an object');
    for (const [k, v] of Object.entries(m.run)) {
      if (k === 'rebuildable') {
        const problem = rebuildableProblem(v);
        if (problem) fail(problem);
      } else if (k !== 'memoryTmp') fail(`run.${k} is not a setting`);
      else if (typeof v !== 'boolean') fail(`run.memoryTmp must be true or false, not ${JSON.stringify(v)}`);
    }
  }
  if (m.checkTiers !== undefined) validateTiers(m.checkTiers, fail);
  validateHostCheckOmitEnv(m, fail);
  if (m.checkLimitSeconds !== undefined && !(typeof m.checkLimitSeconds === 'number' && m.checkLimitSeconds > 0)) fail('checkLimitSeconds must be a positive number of seconds');
  if (m.checkQuietSeconds !== undefined) validateQuiet(m, fail);
  if (m.release !== undefined) checkRelease(m.release, fail);
}

// What is wrong with a run.rebuildable value, or null. An entry is a plain name or a path from the project's top folder.
export function rebuildableProblem(list) {
  if (!Array.isArray(list)) return `run.rebuildable must be a list of folder or file names, not ${JSON.stringify(list)}`;
  const wrong = list.find((e) => typeof e !== 'string' || !e.trim() || /[\\*]|^[a-z]:/i.test(e) || e.split('/').some((part) => ['', '.', '..'].includes(part)));
  return wrong === undefined ? null : `run.rebuildable takes a name ("dist") or a path from the project's top folder ("packages/app/coverage"), with / between folders and without a leading or closing /, ".", "..", "\\" or "*", not ${JSON.stringify(wrong)}`;
}

// checkQuietSeconds (DH-2909): the seconds a check may print nothing, one number for every check or an object of check names.
function validateQuiet({ checkQuietSeconds: quiet, checks, checkTiers: tiers }, fail) {
  const good = (s) => typeof s === 'number' && Number.isFinite(s) && s > 0;
  if (good(quiet)) return;
  if (!quiet || typeof quiet !== 'object' || Array.isArray(quiet)) fail('checkQuietSeconds must be a positive number of seconds, or an object of check names and such numbers');
  const names = new Set([checks === 'none' ? null : checks, tiers?.quick, tiers?.full, tiers?.afterFix, tiers?.reportOnly?.checks].flatMap((x) => Object.keys(x ?? {})));
  for (const [name, seconds] of Object.entries(quiet)) {
    if (!names.has(name)) fail(`checkQuietSeconds names the unknown check ${name}; ${names.size ? `the checks are: ${[...names].join(', ')}` : 'the project has no checks'}`);
    if (!good(seconds)) fail(`checkQuietSeconds.${name} must be a positive number of seconds`);
  }
}

// The limit of each check, in seconds (DH-166): checkLimitSeconds when set, else 60 minutes or 15 times suiteSeconds when
// that is larger. The gate applies the same rule when check-limit.json is absent.
export const checkLimitSeconds = (m) => m.checkLimitSeconds ?? Math.max(3600, 15 * (m.testBudget?.suiteSeconds ?? 0));

export const readProjectManifest = (dir) => parseSettings(fs.readFileSync(manifestPath(dir), 'utf8'), manifestName(dir));
export const writeProjectManifest = (dir, m) => writeJson(manifestPath(dir), m);

// A person is human:<name> and an agent <host>:<name>; the shape integration.allow accepts.
const ACTOR = /^[a-z]+:\S+$/;

// An upgraded or reapplied project that records no integration entry gets one for `branch`, the one its backlog records
// (null when that cannot be read, then main), so its first integration does not refuse. Only an absent entry is written:
// one that exists, even naming nobody, is the person's to change, and one that lets nobody land on that branch is named
// with both ways out, because either name can be the wrong one (DH-2723). The caller prints the one line; a malformed
// actor is treated as no actor, so nothing invalid reaches integration.allow.
export function ensureIntegrationAllow(dir, actor, { command = 'hb upgrade', branch = null } = {}) {
  const name = manifestName(dir);
  const m = readProjectManifest(dir);
  const target = branch ?? 'main';
  if (Object.hasOwn(m, 'integration') && branch && !landers(JSON.stringify(m), branch).length) {
    return { status: 'existing', line: `warn: integration.allow in ${name} lets nobody land on ${branch}, the branch the backlog records; nothing was changed. If ${branch} is right, let ${name} hold exactly one entry for it: { "target": ${JSON.stringify(branch)}, "actors": ["<host>:<name>"] }. If the backlog names the wrong branch, run hb task set integration <branch>.` };
  }
  if (Object.hasOwn(m, 'integration')) return { status: 'existing', line: `integration.allow: ${name} already has an integration entry; left unchanged.` };
  if (!ACTOR.test(actor ?? '')) {
    const given = actor ? ` (${JSON.stringify(actor)} is not <host>:<name>, so nothing was written)` : '';
    return { status: 'no-actor', line: `integration.allow is missing from ${name}; run ${command} --as <host:name> so that actor may integrate into ${target}${given}.` };
  }
  m.integration = { allow: [{ target, actors: [actor] }] };
  writeProjectManifest(dir, m);
  return { status: 'written', line: `integration.allow now names ${actor} for ${target}; save ${name} with the setup files.` };
}
