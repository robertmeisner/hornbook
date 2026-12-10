// hb validate --domain <folder> (DH-1617): checks a domain harness folder before it is tagged, with no consuming project.
// It runs the domain's own script tests, builds a release in a scratch project that extends the folder, and checks that
// release, then compares the folder's version with its newest version tag (DH-1823). It installs no tools, writes nothing in
// the folder and creates no tag; the scratch project is removed in every case.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRelease } from './build.mjs';
import { checkLimitSeconds } from './manifest.mjs';
import { compareVersions } from './resolve.mjs';
import { git, readJson, run, writeJson } from './util.mjs';
import { validateRelease } from './validate.mjs';

// Every Git-tracked *.test.mjs file under the folder, in one node --test call from the folder.
function domainTests(domain, manifest) {
  const files = git(domain, 'ls-files', '-z', '--', '*.test.mjs').stdout.split('\0').filter(Boolean);
  if (!files.length) return { name: 'domain tests', ok: true, detail: 'no tracked *.test.mjs file' };
  const seconds = checkLimitSeconds(manifest);
  const env = { ...process.env };
  // Under a parent node --test run this variable would make the child report to that parent instead of printing.
  delete env.NODE_TEST_CONTEXT;
  const r = run(process.execPath, ['--test', ...files], { cwd: domain, env, allowFail: true, timeout: seconds * 1000 });
  const output = `${r.stdout}${r.stderr}`.trim();
  if (r.ok) return { name: 'domain tests', ok: true, detail: `${files.length} test file(s) passed` };
  const why = r.error?.code === 'ETIMEDOUT' ? `timed out after ${seconds} s` : r.error ? r.error.message : `exited ${r.status}`;
  return { name: 'domain tests', ok: false, detail: `${why}\n${output}` };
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

  const results = [domainTests(domain, manifest)];
  let release = null;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-domain-'));
  try {
    const project = path.join(scratch, 'project');
    fs.mkdirSync(project);
    git(project, 'init', '-q');
    // name and version come from the domain, so the release id is the one a consumer's manifest without its own would get.
    writeJson(path.join(project, 'hornbook.json'), { extends: domain });
    let built;
    try {
      built = await buildRelease(project);
      release = built.id;
      results.push({ name: 'build', ok: true, detail: built.id });
    } catch (e) {
      results.push({ name: 'build', ok: false, detail: e.message });
    }
    if (!built) results.push({ name: 'release check', ok: false, detail: 'not run: the build failed' });
    else {
      try {
        const r = await checkRelease(built.dir);
        results.push({ name: 'release check', ok: r?.ok === true, detail: r });
      } catch (e) {
        results.push({ name: 'release check', ok: false, detail: e.message });
      }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
  }
  results.push(versionTag(domain, manifest));
  return { domain, release, ok: results.every((r) => r.ok), results };
}
