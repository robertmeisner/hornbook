import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { sha256 } from '../../src/util.mjs';
import { datasetName, validateStagedInputs } from './dataset.mjs';
import { runSandbox } from './sandbox.mjs';

// The trusted oracle for one pinned public issue: https://github.com/astropy/astropy/issues/12906
export const oracle = {
  id: 'astropy-separability-v1',
  instance: 'astropy__astropy-12907',
  revision: '78f471bf655a3137b2e8a75af1501690ec009ec3',
  base: 'd16bfe05a744909de4b27f5875fe0d4ed41ce607',
};
const T = true, F = false;
const separable = [[T, T, F, F], [T, T, F, F], [F, F, T, F], [F, F, F, T]];
const tan = ['Pix2Sky_TAN'], ten = ['Linear1D', 10], five = ['Linear1D', 5];
// Expected matrices stay on the trusted side; the sandbox receives only the case name, attempt and model.
export const cases = [
  { case: 'flat-control', model: ['&', ['&', tan, ten], five], expected: separable },
  { case: 'right-nested', model: ['&', tan, ['&', ten, five]], expected: separable },
];
export const caseSetSha256 = sha256(JSON.stringify({ ...oracle, cases }));
export const grading = { method: 'oracle', oracle: oracle.id, caseSetSha256 };

const python = '/opt/miniconda3/envs/testbed/bin/python';
const replyLimit = 4096;

// Runs inside the offline candidate sandbox. The reply channel is the container's original stdout;
// every later write to stdout or stderr, the harness's own and the candidate's, is a diagnostic only.
export const probeHarness = String.raw`
import json, os, subprocess, sys
reply = os.dup(1)
os.dup2(2, 1)
head, _, diff = sys.stdin.buffer.read().partition(b'\n')
request = json.loads(head)
workdir, base = sys.argv[1:3]
os.chdir(workdir)
git = lambda *args, **opts: subprocess.run(['git', *args], **opts)
if (git('rev-parse', 'HEAD', capture_output=True).stdout.decode().strip() != base or
        git('symbolic-ref', '-q', 'HEAD').returncode != 1 or git('diff', '--quiet', 'HEAD', '--').returncode != 0):
    sys.exit(3)
if diff and git('apply', '--whitespace=nowarn', '-', input=diff).returncode != 0:
    sys.exit(4)
bound = {'case': request['case'], 'attempt': request['attempt']}
try:
    from astropy.modeling import models
    from astropy.modeling.separable import separability_matrix
    build = lambda spec: build(spec[1]) & build(spec[2]) if spec[0] == '&' else getattr(models, spec[0])(*spec[1:])
    value = separability_matrix(build(request['model']))
    line = json.dumps({**bound, 'matrix': value.tolist() if hasattr(value, 'tolist') else value})
except Exception:
    line = json.dumps({**bound, 'raised': True})
os.write(reply, (line + '\n').encode())
`;

// Accept one bounded, typed reply bound to the outstanding case and attempt.
export function readReply(stdout, request, expected) {
  if (typeof stdout !== 'string' || stdout === '') return { reason: 'oracle-reply-missing' };
  const invalid = { reason: 'oracle-reply-invalid' };
  if (stdout.length > replyLimit || stdout.indexOf('\n') !== stdout.length - 1) return invalid;
  let reply;
  try { reply = JSON.parse(stdout); } catch { return invalid; }
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return invalid;
  const keys = Object.keys(reply).sort().join();
  if (!(keys === 'attempt,case,matrix' || (keys === 'attempt,case,raised' && reply.raised === true))) return invalid;
  if (reply.case !== request.case || reply.attempt !== request.attempt) return { reason: 'oracle-reply-binding' };
  if (reply.raised) return { observed: 'raised', pass: false };
  const { matrix } = reply;
  if (!Array.isArray(matrix) || matrix.length !== expected.length || matrix.some((row, i) =>
    !Array.isArray(row) || row.length !== expected[i].length || row.some(cell => typeof cell !== 'boolean'))) return invalid;
  return { observed: matrix, pass: isDeepStrictEqual(matrix, expected) };
}

// The production adapter: one fresh offline sandbox per probe, verdict and report computed here.
export function oracleGrade(instance, plan, patch, arm, sandbox = runSandbox) {
  if (instance.id !== oracle.instance || instance.base !== oracle.base) throw new Error('The oracle supports only its pinned instance');
  const diff = Buffer.from(patch ?? '');
  const patchSha256 = sha256(diff);
  const observations = [];
  const trace = [];
  for (const { case: name, model, expected } of cases) {
    const request = { case: name, attempt: randomUUID(), model };
    const result = sandbox({
      image: instance.source.verifierImage, cpus: plan.perArm.cpus, memoryMb: plan.perArm.memoryMb,
      seconds: instance.source.verifierSeconds, writable: true,
      input: Buffer.concat([Buffer.from(JSON.stringify(request) + '\n'), diff]),
      argv: [python, '-c', probeHarness, '/testbed', instance.base],
    });
    if (result?.status !== 'exited') return { status: 'infrastructure-failure', reason: 'verifier-setup' };
    const reply = readReply(result.stdout, request, expected);
    if (reply.reason) return { status: 'infrastructure-failure', reason: reply.reason };
    observations.push({ case: name, attempt: request.attempt, observed: reply.observed, pass: reply.pass });
    trace.push({
      sandbox: { image: instance.source.verifierImage, network: 'none', received: { request, diffSha256: patchSha256 } },
      trusted: { case: name, expected, observed: reply.observed, verdict: reply.pass ? 'pass' : 'fail' },
    });
  }
  const report = { ...grading, instance: instance.id, arm, patchSha256, cases: observations,
    success: observations.every(item => item.pass) };
  return { status: 'scored', success: report.success, reportSha256: sha256(JSON.stringify(report)), report, trace };
}

// A usable base passes the flat control and fails the right-nested probe.
export const validBase = score => score.status === 'scored' && score.report?.cases.map(item => item.pass).join() === 'true,false';

// The bytes a single quoted heredoc in Harbor's solution/solve.sh writes.
export function embeddedPatch(script) {
  const lines = script.toString('utf8').split('\n');
  const openers = lines.flatMap((line, i) => /<<\s*'(\w+)'\s*$/.test(line) ? [i] : []);
  if (openers.length !== 1) throw new Error('Expected one quoted heredoc in solution/solve.sh');
  const [start] = openers;
  const tag = /<<\s*'(\w+)'\s*$/.exec(lines[start])[1];
  const end = lines.indexOf(tag, start + 1);
  if (end < 0) throw new Error('Unterminated heredoc in solution/solve.sh');
  return Buffer.from(lines.slice(start + 1, end).map(line => line + '\n').join(''));
}

export function oracleProof(config, referencePath, referenceSha256, sandbox = runSandbox) {
  const plan = { mode: 'oracle-proof', ids: [oracle.instance], dataset: { name: datasetName, revision: config.dataset?.revision },
    perArm: config.perArm };
  const [instance] = validateStagedInputs(config, plan);
  if (config.dataset.revision !== oracle.revision || instance.base !== oracle.base) throw new Error('Expected the pinned oracle instance');
  const snapshot = JSON.parse(readFileSync(config.dataset.snapshot));
  const solution = readFileSync(join(config.dataset.path, instance.id, 'solution/solve.sh'));
  if (sha256(solution) !== snapshot.instances[instance.id]['solution/solve.sh']) throw new Error('solution/solve.sh differs from the snapshot');
  const reference = readFileSync(referencePath);
  if (sha256(reference) !== referenceSha256 || !reference.equals(embeddedPatch(solution))) {
    throw new Error('Reference patch differs from the recorded digest or the staged solution');
  }
  const runs = { base: oracleGrade(instance, plan, '', 'base', sandbox),
    reference: oracleGrade(instance, plan, reference, 'reference', sandbox) };
  const passed = validBase(runs.base) && runs.reference.status === 'scored' && runs.reference.success;
  return { passed, grading, instance: instance.id, revision: oracle.revision, base: oracle.base,
    verifierImage: instance.source.verifierImage, snapshotSha256: config.dataset.snapshotSha256, referenceSha256, runs };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [, , config, reference, digest] = process.argv;
    if (!config || !reference || !/^[a-f0-9]{64}$/.test(digest ?? '') || process.argv.length !== 5) {
      throw new Error('Usage: node benchmarks/heavy/oracle.mjs <config.json> <reference.diff> <reference-sha256>');
    }
    const proof = oracleProof(JSON.parse(readFileSync(config, 'utf8')), reference, digest);
    console.log(JSON.stringify(proof, null, 2));
    if (!proof.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
