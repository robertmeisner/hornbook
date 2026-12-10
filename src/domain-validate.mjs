// hb validate --domain <folder> (DH-1617): checks a domain harness folder before it is tagged, with no consuming project.
// It runs the domain's own script tests, builds a release in a scratch project that extends the folder, and checks that
// release. It installs no tools and writes nothing in the folder; the scratch project is removed in every case.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRelease } from './build.mjs';
import { checkLimitSeconds } from './manifest.mjs';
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
  return { domain, release, ok: results.every((r) => r.ok), results };
}
