// Says whether a tested commit of main may be published, writes its release notes and prints the two commands left to run.
// It only reads GitHub: it tags, pushes and releases nothing. The steps around it: docs/guide/maintainers.md, "Publishing a version".
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { versionNotes } from '../src/version-notes.mjs';

const repo = 'robertmeisner/hornbook';
const site = `https://github.com/${repo}`;
const sha = /^[a-f0-9]{40}$/;
const workflow = '.github/workflows/ci.yml';
const platforms = ['ubuntu-latest', 'windows-latest', 'macos-latest'];
const parts = n => Array.from({ length: n }, (_, i) => `${i + 1}/${n}`);
const positive = n => Number.isSafeInteger(n) && n > 0;

function inputs(args) {
  const string = { type: 'string' };
  try {
    const { values } = parseArgs({ args, options: { run: string, commit: string } });
    if (args.length === 4 && /^[1-9]\d*$/.test(values.run) && positive(Number(values.run))
        && sha.test(values.commit)) return values;
  } catch { /* Never echo unrecognized arguments. */ }
  throw Error('usage: node scripts/verify-release.mjs --run <positive-id> --commit <full-sha>');
}

function successful(item, label) {
  if (item?.status !== 'completed' || item.conclusion !== 'success') throw Error(`${label} did not complete successfully`);
}

// How many parts each platform has in a full run, from the list of its jobs in ci.yml.
function fullRun(yml, commit) {
  let list;
  try { list = JSON.parse(/^ {8}include: >-\n {10}\$\{\{ fromJSON\(inputs\.full && '([^']*)' \|\|/m.exec(yml)[1]); } catch { /* Refused below. */ }
  if (!Array.isArray(list)) throw Error(`cannot read the jobs of a full run in ${workflow} at ${commit}`);
  const totals = new Map(platforms.map(os => {
    const listed = list.filter(job => job?.os === os).map(job => job.part);
    if (!listed.length || parts(listed.length).some(part => !listed.includes(part))) throw Error(`${workflow} at ${commit} does not list parts 1 to n of n once for ${os}`);
    return [os, listed.length];
  }));
  if (list.some(job => !totals.has(job?.os))) throw Error(`${workflow} at ${commit} lists a job of another system`);
  return totals;
}

export function verify(args, execute = execFileSync) {
  const { run, commit } = inputs(args);
  function read(endpoint, ...flags) {
    try {
      return JSON.parse(execute('gh', ['api', '--hostname', 'github.com', '--method', 'GET', `repos/${repo}/${endpoint}`, ...flags],
        { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 60000 }));
    } catch {
      throw Error(`cannot read ${endpoint} with authenticated gh on github.com`);
    }
  }
  function tip() {
    if (read('branches/main')?.commit?.sha !== commit) throw Error('main on GitHub does not stand at the expected SHA');
  }
  function text(name) {
    const file = read(`contents/${name}?ref=${commit}`);
    if (file?.encoding !== 'base64') throw Error(`cannot read ${name} at ${commit}`);
    return Buffer.from(file.content, 'base64').toString('utf8');
  }
  // GitHub answers with every tag that starts with the prefix.
  const tags = prefix => read(`git/matching-refs/tags/${prefix}`, '--paginate', '--slurp').flat().map(t => t.ref.slice('refs/tags/'.length));
  const endpoint = `actions/runs/${run}`;
  function currentAttempt() {
    const r = read(endpoint);
    if (r?.id !== Number(run)) throw Error('wrong run ID');
    if (r.repository?.full_name !== repo) throw Error('wrong repository');
    if (r.path !== workflow) throw Error('wrong workflow');
    if (r.event !== 'workflow_dispatch') throw Error('expected workflow_dispatch');
    if (r.head_branch !== 'main') throw Error('wrong branch: expected a run of main');
    if (r.head_sha !== commit) throw Error('wrong run SHA');
    if (!positive(r.run_attempt)) throw Error('invalid run attempt');
    successful(r, 'run');
    return r;
  }

  tip();
  const { run_attempt: attempt, run_started_at: startedAt } = currentAttempt();
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) throw Error('invalid run start time');
  const pages = read(`${endpoint}/attempts/${attempt}/jobs`, '--paginate', '--slurp');
  if (!Array.isArray(pages) || pages.some(p => !Array.isArray(p?.jobs) || !p.jobs.length)) throw Error('invalid jobs page');
  const jobs = pages.flatMap(p => p.jobs);
  const named = jobs.map(j => /^test \(([a-z]+-latest), [1-9]\d*\/([1-9]\d*)\)$/.exec(j?.name));
  if (named.includes(null)) throw Error('job name without a platform and part');
  if (pages.some(p => p.total_count !== jobs.length)) throw Error('incomplete or inconsistent job coverage');
  // The workflow alone sets the jobs: a full run has exactly those that ci.yml lists at the tested commit.
  const totals = fullRun(text(workflow), commit);
  for (const [os, total] of totals) {
    const found = new Set(named.filter(([, system]) => system === os).map(([, , n]) => Number(n)));
    if (found.size === 1 && !found.has(total)) throw Error(`wrong number of parts for ${os}: expected ${total}, found ${[...found][0]}`);
  }
  const required = [...totals].flatMap(([os, total]) => parts(total).map(part => `test (${os}, ${part})`));
  const expected = new Set(required);
  const ids = new Set();
  for (const job of jobs) {
    if (!positive(job?.id) || ids.has(job.id)) throw Error('invalid or duplicate job ID');
    ids.add(job.id);
    if (!expected.delete(job.name)) throw Error(`${required.includes(job.name) ? 'duplicate' : 'unexpected'} platform part: ${job.name}`);
    if (job.run_id !== Number(run) || job.run_attempt !== attempt) throw Error('wrong job run or attempt');
    if (job.head_sha !== commit) throw Error('wrong job SHA');
    // Repeating only the failed jobs lists the others again under the new attempt number; their start time stays older.
    const jobStarted = Date.parse(job.started_at);
    if (Number.isNaN(jobStarted)) throw Error(`${job.name} has no readable start time`);
    if (jobStarted < started) throw Error(`${job.name} started before the current attempt`);
    successful(job, job.name);
    for (const name of ['npm test', 'smoke']) {
      const steps = Array.isArray(job.steps) ? job.steps.filter(s => s?.name === name) : [];
      if (steps.length !== 1) throw Error(`${job.name} missing or duplicate ${name}`);
      successful(steps[0], `${job.name} ${name}`);
    }
  }
  if (expected.size) throw Error(`incomplete or inconsistent job coverage: ${[...expected].join(', ')} ${expected.size === 1 ? 'is' : 'are'} missing`);

  const { version } = JSON.parse(text('package.json'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error(`package.json at ${commit} has no usable version`);
  const entry = versionNotes(text('CHANGELOG.md'), version, repo);
  if (!entry) throw Error(`CHANGELOG.md at ${commit} has no entry for ${version}`);
  const tag = `v${version}`;
  const published = tags('v');
  const existing = [...published, ...tags(version)];
  for (const name of [tag, version]) if (existing.includes(name)) throw Error(`tag ${name} already exists on GitHub`);
  const previous = published.filter(name => /^v\d+\.\d+\.\d+$/.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  if (currentAttempt().run_attempt !== attempt) throw Error('run attempt changed');
  tip();

  const notes = [
    `New here? Hornbook has one AI agent build what you ask for, and another one, which did not build it, look for faults. Then your project's own checks run, and what passes goes into your project. [The README](${site}#readme) shows how to start.`,
    entry,
    `[Tested in full on Linux, Windows and macOS](${site}/actions/runs/${run})${previous ? ` · [All changes since ${previous}](${site}/compare/${previous}...${tag})` : ''}`,
  ].join('\n\n');
  // Forward slashes work in Bash and in PowerShell.
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'hb-release-')), 'notes.md').split(path.sep).join('/');
  writeFileSync(file, `${notes}\n`);
  return [
    `eligible commit=${commit} version=${version} run=${run} attempt=${attempt}`,
    `Nothing was tagged, pushed or released. Read the notes in ${file}`,
    'To publish this version, run these two commands in the public copy, one after the other:',
    `git push --atomic ${site}.git ${commit}:refs/tags/${tag} ${commit}:refs/tags/${version}`,
    `gh release create ${tag} --repo ${repo} --verify-tag --title ${tag} --notes-file ${file.includes("'") ? `"${file}"` : `'${file}'`}`,
  ].join('\n');
}

// Node resolves links in import.meta.url but not in argv[1], so compare resolved paths; one that does not resolve is no direct start.
const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  try {
    console.log(verify(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
