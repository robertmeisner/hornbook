import fs from 'node:fs';
import path from 'node:path';
import { builderRoot } from './identity.mjs';
import { guideIndex } from './guide-index.mjs';
import { readTopics } from './guide.mjs';
import { readProjectManifest, writeProjectManifest } from './manifest.mjs';
import { lockName, manifestName, stateRel } from './names.mjs';
import { STATE_GIT_FILES, exists, readJson, writeJson } from './util.mjs';

// Identify the source layout independently of version records that may be missing or damaged.
export function sourceCheckout(project) {
  return ['.git', 'bin/hb.mjs', 'src/build.mjs', 'src/identity.mjs'].every((f) => exists(path.join(project, f)));
}

export function ownCheckout(project) {
  return sourceCheckout(project) && fs.realpathSync(project) === fs.realpathSync(builderRoot);
}

const quote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
export function refuseShared(project, command, args = []) {
  if (sourceCheckout(project) && !ownCheckout(project)) {
    const cli = path.join(path.resolve(project), 'bin/hb.mjs');
    throw new Error(`source checkout must use its own hb; nothing written. Run: node ${quote(cli)} ${command} --project ${quote(path.resolve(project))}${args.length ? ` ${args.map(quote).join(' ')}` : ''}`);
  }
}

const guidePattern = /^Applies to builder ([^\r\n]*)\.(\r?)$/gm;
function guideVersion(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/).filter((line) => line.startsWith('Applies to builder'));
  const match = lines.length === 1 && /^Applies to builder (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.$/.exec(lines[0]);
  if (!match) throw new Error(`${file}: expected exactly one valid Applies to builder line`);
  return { text, version: match[1] };
}

function versionRecord(file, name) {
  const data = readJson(file);
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!object(data) || (name === 'package-lock.json' && Object.hasOwn(data, 'packages') &&
    (!object(data.packages) || (Object.hasOwn(data.packages, '') && !object(data.packages['']))))) {
    throw new Error(`${file}: expected an object with object packages and root package when present`);
  }
  return data;
}

export function prepareSourceManifest(project, version) {
  const manifest = readProjectManifest(project);
  if (manifest.version !== version) {
    manifest.version = version;
    writeProjectManifest(project, manifest);
  }
}

export function prepareSource(project, version) {
  prepareSourceManifest(project, version);
  const guide = path.join(project, 'docs/guide.md');
  const current = guideVersion(guide);
  // DH-1783: the Topics list is rebuilt from the topic pages here, at every source build; written only when the text changes.
  const indexed = guideIndex(current.text, readTopics(project));
  const text = current.version === version ? indexed : indexed.replace(guidePattern, `Applies to builder ${version}.$2`);
  if (text !== current.text) fs.writeFileSync(guide, text);
  for (const name of ['package.json', 'package-lock.json']) {
    const file = path.join(project, name);
    if (!exists(file)) continue;
    const data = versionRecord(file, name);
    if (data.version === version && (!data.packages?.[''] || data.packages[''].version === version)) continue;
    data.version = version;
    if (data.packages?.['']) data.packages[''].version = version;
    writeJson(file, data);
  }
  if (!sourceAgrees(project, version)) throw new Error('source version records do not agree after preparation');
}

export function sourceAgrees(project, version) {
  try {
    if (typeof version !== 'string' || readProjectManifest(project).version !== version) return false;
    if (guideVersion(path.join(project, 'docs/guide.md')).version !== version) return false;
    for (const name of ['package.json', 'package-lock.json']) {
      const file = path.join(project, name);
      if (!exists(file)) { if (name === 'package.json') return false; continue; }
      const data = versionRecord(file, name);
      if (data.version !== version || (data.packages?.[''] && data.packages[''].version !== version)) return false;
    }
    return true;
  } catch { return false; }
}

export function checkSourcePayload(dir, id, version) {
  if (!exists(dir)) return;
  try {
    const release = readJson(path.join(dir, 'release.json'));
    if (release.id !== id || release.version !== version || release.builder?.version !== version || guideVersion(path.join(dir, 'skills/hb-guide/guide.md')).version !== version) throw new Error('version records disagree');
  } catch (err) {
    // The refusal restores the settings file, so the same bump would reach this ID and refuse again: name a version past it.
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    const next = m ? `, for example ${m[1]}.${m[2]}.${Number(m[3]) + 1}` : '';
    throw new Error(`${dir}: inconsistent retained release ${id} (${err.message}); it is preserved for investigation and its ID stays taken, so repeating the same bump refuses again. Set "version" in the project settings file to a later one${next}, then run node bin/hb.mjs build and node bin/hb.mjs apply`);
  }
}

// The version records prepareSource rewrites, and saveReleaseFiles restores: one list so a saved record is a staged one.
export const sourceVersionRecords = ['package.json', 'package-lock.json', 'docs/guide.md'];

export function saveReleaseFiles(project, own) {
  const files = [manifestName(project), lockName(project), ...Object.keys(STATE_GIT_FILES).map((f) => stateRel(project, f)), ...(own ? sourceVersionRecords : [])];
  return Object.fromEntries(files.map((f) => [f, exists(path.join(project, f)) ? fs.readFileSync(path.join(project, f)) : null]));
}

export function restoreReleaseFiles(project, saved, original) {
  const failures = [];
  for (const [name, data] of Object.entries(saved)) {
    try {
      const file = path.join(project, name);
      const present = exists(file);
      if (data !== null && (!present || !fs.readFileSync(file).equals(data))) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); }
      else if (data === null && present) fs.rmSync(file, { force: true });
    } catch (err) { failures.push(`${name}: ${err.message}`); }
  }
  if (failures.length) throw new Error(`${original?.message ?? 'release preparation failed'}; incomplete restoration: ${failures.join('; ')}`, { cause: original });
}

export function releaseFailure(project, saved, switched, id, err) {
  if (switched) throw new Error(`${err.message}; ${id} is active (active.json was replaced)`, { cause: err });
  restoreReleaseFiles(project, saved, err);
  throw err;
}
