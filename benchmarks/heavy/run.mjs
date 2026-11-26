import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setImmediate as immediate, setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { readRelease } from '../../src/project.mjs';
import { sha256 } from '../../src/util.mjs';
import { saveComparison } from './analysis.mjs';
import { localClaudeEnv } from './model.mjs';
import { makePlan } from './plan.mjs';
import { runSandbox, withLocalRoute } from './sandbox.mjs';
import { benchmarkCard, instructionPath, operatorAuthorization, taskToPatch } from './task.mjs';

const datasetName = 'swe-bench/swe-bench-verified';
const adapter = 'harbor-swebench-v0.27.0';
const exportFiles = ['environment/Dockerfile', 'instruction.md', 'solution/solve.sh', 'task.toml', 'tests/config.json', 'tests/test.sh'];
const exportEntries = [...exportFiles, 'environment', 'solution', 'tests'].sort();
const commit = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
const instanceId = /^[\w.-]+__[\w.-]+-\d+$/;
const workdir = '/work/project';
const operator = 'human:benchmark-operator';
const roles = { operator, po: 'claude:benchmark-po', coordinator: 'claude:benchmark-coordinator', implementer: 'claude:benchmark-implementer' };
const issueLines = text => text.trim().split(/\r?\n/).map(line => line.trimStart()).join('\n');

function trustedFile(root, name) {
  let path = root;
  for (const piece of name.split('/')) {
    path = join(path, piece);
    if (lstatSync(path).isSymbolicLink()) throw new Error(`Symbolic link in staged input: ${name}`);
  }
  if (!lstatSync(path).isFile()) throw new Error(`Expected a staged file: ${name}`);
  return readFileSync(path);
}

export function admitLocal(project, config) {
  const { gatewayService, solverImage, providers } = config;
  if (config.mode !== 'local' || config.provider !== 'claude' || providers !== undefined ||
      !imageId.test(solverImage ?? '') || !imageId.test(gatewayService?.image ?? '') ||
      !Array.isArray(gatewayService.argv) || !gatewayService.argv.length ||
      gatewayService.argv.some(arg => typeof arg !== 'string') ||
      ![gatewayService.cpus, gatewayService.memoryMb].every(n => Number.isSafeInteger(n) && n > 0) ||
      !Number.isSafeInteger(config.authorizationSeconds) || config.authorizationSeconds < 1 ||
      config.authorizationSeconds > 86_400) throw new Error('Expected a bounded local Claude Code configuration and pinned images');
  const gateway = new URL(config.gateway);
  if (gateway.hostname !== 'benchmark-gateway') throw new Error('Expected the isolated benchmark-gateway hostname');
  const plan = makePlan(project, config);
  const instances = validateStagedInputs(config, plan);
  plan.execution = { solverImage, gatewayImage: gatewayService.image, gatewayCpus: gatewayService.cpus,
    gatewayMemoryMb: gatewayService.memoryMb, authorizationSeconds: config.authorizationSeconds };
  return { plan, instances };
}

// Shared by local admission and the offline verifier handoff. This starts no solver or verifier.
export function validateStagedInputs(config, plan) {
  const { dataset } = config;
  if (!hash.test(dataset?.snapshotSha256 ?? '') || typeof dataset.snapshot !== 'string') {
    throw new Error('Expected an independently recorded dataset snapshot digest');
  }
  const raw = readFileSync(dataset.snapshot);
  if (sha256(raw) !== dataset.snapshotSha256) throw new Error('Dataset snapshot digest mismatch');
  const snapshot = JSON.parse(raw);
  if (snapshot.dataset !== datasetName || snapshot.adapter !== adapter || snapshot.revision !== dataset.revision ||
      !snapshot.instances || Array.isArray(snapshot.instances)) throw new Error('Dataset snapshot identity mismatch');
  const staged = readdirSync(dataset.path, { withFileTypes: true }).filter(entry => instanceId.test(entry.name));
  const ids = Object.keys(snapshot.instances).sort();
  if (staged.some(entry => !entry.isDirectory()) || ids.join() !== staged.map(entry => entry.name).sort().join()) {
    throw new Error('Staged export does not match snapshot instance IDs');
  }
  if (plan.dataset.name !== datasetName || plan.dataset.revision !== dataset.revision ||
      !plan.ids.length || new Set(plan.ids).size !== plan.ids.length || plan.ids.some(id => !ids.includes(id))) {
    throw new Error('Plan selection does not match the staged snapshot');
  }
  if (!Number.isSafeInteger(plan.perArm.seconds) || plan.perArm.seconds < 1 || plan.perArm.seconds > 86_400 ||
      !Number.isSafeInteger(plan.perArm.cpus) || plan.perArm.cpus < 1 || !Number.isSafeInteger(plan.perArm.cpus * 1e9) ||
      !Number.isSafeInteger(plan.perArm.memoryMb) || plan.perArm.memoryMb < 1 ||
      !Number.isSafeInteger(plan.perArm.memoryMb * 1024 * 1024)) throw new Error('Invalid solver resource limits');
  const selected = new Map();
  for (const id of ids) {
    const root = join(dataset.path, id);
    if (readdirSync(root, { recursive: true }).sort().join('\0') !== exportEntries.join('\0') ||
        Object.keys(snapshot.instances[id] ?? {}).sort().join('\0') !== exportFiles.join('\0')) {
      throw new Error(`Staged export files do not match the snapshot for ${id}`);
    }
    const files = Object.fromEntries(exportFiles.map(path => [path, trustedFile(root, path)]));
    if (exportFiles.some(path => sha256(files[path]) !== snapshot.instances[id][path])) {
      throw new Error(`Staged export digest mismatch for ${id}`);
    }
    if (plan.ids.includes(id)) selected.set(id, files);
  }
  const instances = plan.ids.map(id => {
    const files = selected.get(id);
    const row = JSON.parse(files['tests/config.json']);
    const expected = { FAIL_TO_PASS: row.FAIL_TO_PASS, PASS_TO_PASS: row.PASS_TO_PASS };
    const instruction = new TextDecoder('utf-8', { fatal: true }).decode(files['instruction.md']);
    const source = config.sources?.[id];
    if (row.instance_id !== id || !commit.test(row.base_commit ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(row.repo ?? '') ||
        !instruction.trim() || typeof row.problem_statement !== 'string' ||
        issueLines(instruction) !== issueLines(row.problem_statement) || !expected.FAIL_TO_PASS?.length ||
        !Object.values(expected).every(tests => Array.isArray(tests) && tests.every(name => typeof name === 'string')) ||
        typeof source?.path !== 'string' || !imageId.test(source.verifierImage ?? '') ||
        !Number.isSafeInteger(source.verifierSeconds) || source.verifierSeconds <= 0 || source.verifierSeconds > 86_400) {
      throw new Error(`Invalid selected instance inputs for ${id}`);
    }
    return { id, repo: row.repo, base: row.base_commit, instruction, instructionSha256: sha256(files['instruction.md']),
      source, expected, testSha256: sha256(files['tests/test.sh']), configSha256: sha256(files['tests/config.json']) };
  });
  Object.assign(plan.dataset, { adapter, snapshotSha256: dataset.snapshotSha256 });
  plan.instances = Object.fromEntries(instances.map(({ id, repo, base, instructionSha256, source }) =>
    [id, { repo, base, instructionSha256, verifierImage: source.verifierImage, verifierSeconds: source.verifierSeconds }]));
  return instances;
}

function execUnavailable({ code, stderr }) {
  return code === null || [125, 126, 127].includes(code) ||
    stderr?.toString().startsWith('Error response from daemon:') === true;
}

function checked(result, label, accepted = [0]) {
  if (result.timeout) throw Object.assign(new Error(`${label} timed out`), { timeout: true });
  const unavailable = execUnavailable(result);
  if (unavailable || !accepted.includes(result.code)) throw Object.assign(new Error(`${label} failed`), { unavailable });
  return result.stdout;
}

function host(command, args) {
  const result = spawnSync(command, args, {
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    maxBuffer: 256 * 1024 * 1024, timeout: 60_000,
  });
  return checked({ code: result.status, stdout: result.stdout, timeout: result.error?.code === 'ETIMEDOUT' }, command);
}

function sourceObjects(scratch, instance) {
  const repo = join(scratch, instance.id);
  host('git', ['init', '--bare', '--template=', repo]);
  host('git', ['-C', repo, '-c', 'protocol.file.allow=always', 'fetch', '--depth=1', '--no-tags',
    pathToFileURL(resolve(instance.source.path)).href, instance.base]);
  if (host('git', ['-C', repo, 'rev-parse', 'FETCH_HEAD^{commit}']).toString().trim() !== instance.base ||
      host('git', ['-C', repo, 'rev-list', '--count', 'FETCH_HEAD']).toString().trim() !== '1') {
    throw new Error(`Repository snapshot mismatch for ${instance.id}`);
  }
  const shallow = readdirSync(repo).includes('shallow') ? ['shallow'] : [];
  return host('tar', ['-cf', '-', '-C', repo, 'objects', ...shallow]);
}

const probeScript = String.raw`
const fs = require('node:fs');
const dns = require('node:dns').promises;
const net = require('node:net');
const [canary, origin, model] = process.argv.slice(1);
const entries = Object.keys(process.env);
const route = fs.readFileSync('/proc/net/route', 'utf8');
const ipv6 = fs.readFileSync('/proc/net/ipv6_route', 'utf8');
if (entries.some(key => !['PATH', 'HOME'].includes(key)) || fs.existsSync(canary) ||
    ['/var/run/docker.sock', '/run/docker.sock', '/solution', '/tests', '/testbed', '/logs/verifier']
      .some(path => fs.existsSync(path)) ||
    /^\S+\s+00000000\s/im.test(route) ||
    ipv6.split('\n').some(line => /^0{32} 00 /.test(line) && !line.trim().endsWith(' lo'))) process.exit(42);
(async () => {
  // IANA TEST-NET is outside the bridge and has no public service to contact.
  const unreachable = await new Promise(resolve => {
    const socket = net.connect({ host: '192.0.2.1', port: 443 });
    socket.setTimeout(1000, () => socket.destroy());
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', err => resolve(['ENETUNREACH', 'EHOSTUNREACH', 'EACCES', 'EPERM'].includes(err.code)));
    socket.once('close', () => resolve(false));
  });
  if (!unreachable) process.exit(42);
  if (!origin) return;
  try {
    await dns.lookup('benchmark-gateway');
    const res = await fetch(new URL('/v1/messages', origin), {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply OK.' }] }),
    });
    const msg = await res.json();
    if (!res.ok || msg.type !== 'message' || msg.model !== model || !msg.content?.length ||
        !Number.isSafeInteger(msg.usage?.input_tokens) || !Number.isSafeInteger(msg.usage?.output_tokens)) process.exit(43);
  } catch { process.exit(43); }
})();
`;

async function routeProbe(container, canary, signal, { gateway = '', model = '' } = {}) {
  const limit = gateway ? 6 : 1;
  for (let attempt = 0; attempt < limit; attempt++) {
    signal.throwIfAborted();
    const result = container.exec(['node', '-e', probeScript, canary, gateway, model], { timeout: 25_000 });
    if (result.code === 0) return;
    if (result.code !== 43) throw new Error('Gateway or solver isolation probe failed');
    if (attempt + 1 < limit) await delay(2000, undefined, { signal });
  }
  throw new Error('Credential-free local model route probe failed');
}

export function stageSolver(container, objects, instance, plan, releaseTar) {
  checked(container.exec(['mkdir', workdir]), 'Project creation');
  const { exec } = container;
  const inside = (argv, opts = {}) => exec(argv, { ...opts, cwd: workdir });
  const git = (...args) => checked(inside(['git', ...args]), 'Attempt Git');
  git('init', '--initial-branch=main', '--template=');
  checked(inside(['tar', '-xf', '-', '-C', '.git'], { input: objects, timeout: 60_000 }), 'Source staging');
  git('reset', '--hard', instance.base);
  if (git('rev-parse', 'HEAD').trim() !== instance.base) throw new Error('Attempt source revision changed');
  git('config', 'user.name', 'Benchmark');
  git('config', 'user.email', 'benchmark@localhost');
  checked(exec(['tee', instructionPath], { input: instance.instruction }), 'Instruction staging');
  const route = Object.entries(localClaudeEnv(plan.release.gateway, plan.model)).map(([k, v]) => `${k}=${v}`);
  const env = ['/usr/bin/env', 'ARCHON_HOME=/home/bench/archon', ...route];
  let deadline = null;
  const invoke = (argv, options = {}) => {
    const left = deadline === null ? 60_000 : Math.ceil(deadline - performance.now());
    if (left <= 0) return { timeout: true };
    return inside([...env, ...argv], { ...options, timeout: left });
  };
  const hb = (...args) => {
    const result = invoke(['hb', ...args]);
    const waiting = args[1] === '--wait';
    const out = checked(result, 'Attempt Hornbook', waiting ? [0, 1] : [0]);
    const end = waiting ? out.indexOf('\n}\n') : -1;
    return JSON.parse(end < 0 ? out : out.slice(0, end + 2));
  };
  let baseline = instance.base;
  if (releaseTar) {
    git('init', '--bare', '--initial-branch=main', '--template=', '/work/origin.git');
    git('--git-dir=/work/origin.git', 'config', 'receive.shallowUpdate', 'true');
    git('remote', 'add', 'origin', '/work/origin.git');
    checked(exec(['mkdir', '/work/release']), 'Release staging');
    checked(exec(['tar', '-xf', '-', '-C', '/work/release'], { input: releaseTar, timeout: 60_000 }), 'Release staging');
    if (hb('install', '/work/release', '--json').id !== plan.release.id) throw new Error('Installed release differs from admission');
    checked(exec(['mkdir', '-p', '/home/bench/.hornbook/tools']), 'Tool store creation');
    checked(exec(['cp', '-R', '/opt/benchmark/tools/.', '/home/bench/.hornbook/tools/'], { timeout: 60_000 }), 'Tool staging');
    hb('tools', '--json');
    git('diff', '--quiet', instance.base, '--');
    const files = JSON.parse(checked(inside(['node', '-e', `
      const fs = require('node:fs');
      const ledgers = ['.hornbook/ledger.json', '.harness/ledger.json']
        .filter(file => fs.existsSync(file)).map(file => JSON.parse(fs.readFileSync(file, 'utf8')))
        .filter(ledger => ledger.release === process.argv[1]);
      if (ledgers.length !== 1) process.exit(1);
      console.log(JSON.stringify(Object.keys(ledgers[0].files)));
    `, plan.release.id]), 'Release file inventory'));
    if (!files.length) throw new Error('Installed release records no owned files');
    git('add', '--all');
    git('--literal-pathspecs', 'add', '--force', '--', ...files);
    git('commit', '-m', 'Activate benchmark Hornbook release');
    baseline = git('rev-parse', 'HEAD').trim();
    git('push', '-u', 'origin', 'main');
    hb('task', 'init', '--prefix', 'BENCH', '--as', roles.coordinator, '--json');
  }
  return { hb, baseline, invoke,
    timedGit: (...args) => checked(invoke(['git', ...args], { binary: args[0] === 'diff' }), 'Attempt Git'),
    start: () => { deadline = performance.now() + plan.perArm.seconds * 1000; } };
}

async function authorize(container, project, instance, seconds, signal) {
  const command = `docker exec -it -w ${workdir} ${container.id} /usr/bin/env -i HOME=/home/bench PATH=/usr/local/bin:/usr/bin:/bin ARCHON_HOME=/home/bench/archon sh`;
  console.error(`\n${instance.id}: open a second terminal and run:\n${command}\n` +
    'Create and authorize BENCH-1 using the commands in benchmarks/heavy/README.md, then press Enter here.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), seconds * 1000);
  const deadline = performance.now() + seconds * 1000;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const close = () => input.close();
  controller.signal.addEventListener('abort', close, { once: true });
  signal.addEventListener('abort', close, { once: true });
  const args = { ...roles, id: 'BENCH-1', hb: project.hb };
  try {
    signal.throwIfAborted();
    for await (const _ of input) {
      const list = project.hb('task', 'list', '--all', '--json');
      if (list.tasks.length === 1 && list.tasks[0].id === args.id && list.tasks[0].stage === 'IDEA') {
        const grants = operatorAuthorization(args);
        if (grants && performance.now() <= deadline) return { ...args, grants };
      }
      console.error('The expected task and effective operator authorizations are still missing.');
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', close);
    input.close();
  }
  throw new Error('Operator authorization ended before either arm started');
}

const verifierSetup = String.raw`
set -eu
base="$1"
test_hash="$2"
config_hash="$3"
cd /testbed
test "$(git rev-parse HEAD)" = "$base"
git diff --quiet HEAD --
test ! -w /tests
test ! -w /tests/test.sh
test ! -w /tests/config.json
printf '%s  /tests/test.sh\n%s  /tests/config.json\n' "$test_hash" "$config_hash" | sha256sum -c >/tmp/check.log
test "$(grep -Fxc 'cat > parser.py <<EOF' /tests/test.sh)" = 1
`;

// Execute the pinned adapter's two shell sections verbatim. Only test log bytes cross the container boundary.
const verifierTests = verifierSetup + String.raw`
cat >/tmp/candidate.diff
if test -s /tmp/candidate.diff; then
  git apply --whitespace=nowarn /tmp/candidate.diff
fi
exec 5>&1
exec 6>/dev/null
BASH_XTRACEFD=6
# Pip's isolated Python build loads shared libraries, so its temp files cannot live on Docker's noexec tmpfs.
TMPDIR=$(mktemp -d /logs/verifier/pip.XXXXXX)
export TMPDIR
export PIP_CONFIG_FILE=/dev/null PIP_NO_INDEX=1 PIP_FIND_LINKS=/opt/benchmark/wheels
# Keep the adapter's test stream outside the candidate's writable filesystem.
tee() {
  if [[ "$#" = 1 && -v LOG_FILE && "$1" = "$LOG_FILE" ]]; then /bin/cat >&5
  else command tee "$@"
  fi
}
test_status=
in_test=0
observe_status() {
  case "$2" in
    'set +x') if [[ -v LOG_FILE ]]; then in_test=1; fi ;;
    'true'|'exec 1>&3 2>&4')
      if [[ "$in_test" = 1 ]]; then test_status="$1"; in_test=0; fi ;;
  esac
}
set -- # Conda's sourced activation script inherits the caller's positional arguments.
# Capture the test status before the pinned script's "|| true" can discard it.
set -T
trap 'observe_status "$?" "$BASH_COMMAND"' DEBUG
. <(sed '/^cat > parser.py <<EOF$/,$d' /tests/test.sh) >/dev/null 2>&1
trap - DEBUG
wait "$!"
[[ "$test_status" = 0 || "$test_status" = 1 ]]
`;

const verifierScore = verifierSetup + String.raw`
test ! -e /logs/verifier/report.json
test ! -e /logs/verifier/reward.txt
export LOG_FILE=/tmp/harbor-tests.log
cat >"$LOG_FILE"
sed -n '/^cat > parser.py <<EOF$/,$p' /tests/test.sh >/tmp/harbor-score.sh
cd /
export UV_OFFLINE=1 UV_CACHE_DIR=/opt/benchmark/uv-cache
status=0
/bin/bash -euo pipefail /tmp/harbor-score.sh >/tmp/verifier.log 2>&1 || status=$?
test "$status" = 0 || test "$status" = 1
if test -f /logs/verifier/report.json; then
  # Harbor can report failures for tests the process never reached.
  sed -n '1,4p' /parser.py >/tmp/observed.py
  cat >>/tmp/observed.py <<'PY'
import json
import os
from swebench.harness.grading import get_logs_eval
from swebench.harness.test_spec.test_spec import make_test_spec

with open("/tests/config.json") as config:
    spec = make_test_spec(json.load(config))
observed, found = get_logs_eval(spec, os.environ["LOG_FILE"])
if not found or not set(spec.FAIL_TO_PASS + spec.PASS_TO_PASS).issubset(observed):
    raise SystemExit(1)
PY
  uv run /tmp/observed.py >/tmp/observed.log 2>&1
fi
printf '%s\n' "$status"
if test -f /logs/verifier/reward.txt && test -f /logs/verifier/report.json; then
  cat /logs/verifier/reward.txt /logs/verifier/report.json
fi
`;

export function validatedScore(id, result, expected) {
  if (result?.status !== 'exited') return { status: 'infrastructure-failure', reason: 'verifier-setup' };
  const failure = { status: 'infrastructure-failure', reason: 'verifier-report' };
  if (typeof result.stdout !== 'string') return failure;
  try {
    const fields = /^(0|1)\r?\n(0|1)\r?\n([\s\S]+)$/.exec(result.stdout);
    if (!fields) return failure;
    const [, exit, reward, raw] = fields;
    const report = JSON.parse(raw);
    if (Object.keys(report).length !== 1 || !Object.hasOwn(report, id)) return failure;
    const row = report[id];
    if (row.patch_is_None !== false || row.patch_exists !== true || row.patch_successfully_applied !== true ||
        typeof row.resolved !== 'boolean' || Number(row.resolved) !== Number(reward) ||
        Number(row.resolved) !== 1 - Number(exit)) return failure;
    const groups = ['FAIL_TO_PASS', 'PASS_TO_PASS'];
    let fullyResolved = true;
    for (const name of groups) {
      const group = row.tests_status?.[name];
      if (!Array.isArray(group?.success) || !Array.isArray(group.failure)) return failure;
      const represented = [...group.success, ...group.failure];
      const wanted = expected[name];
      if ((name === 'FAIL_TO_PASS' && !represented.length) || represented.some(item => !wanted.includes(item)) ||
          wanted.some(item => !represented.includes(item)) ||
          new Set(represented).size !== represented.length) return failure;
      fullyResolved &&= !group.failure.length;
    }
    if (row.resolved !== fullyResolved) return failure;
    return { status: 'scored', success: row.resolved, reportSha256: sha256(raw) };
  } catch {
    return failure;
  }
}

export function verify(instance, plan, patch, sandbox = runSandbox) {
  const start = performance.now();
  const run = (script, input, seconds) => sandbox({
    image: instance.source.verifierImage, cpus: plan.perArm.cpus, memoryMb: plan.perArm.memoryMb,
    seconds, writable: true, input,
    argv: ['/bin/bash', '-c', script, 'verify', instance.base, instance.testSha256, instance.configSha256],
  });
  const tests = run(verifierTests, patch, instance.source.verifierSeconds);
  const seconds = instance.source.verifierSeconds - Math.floor((performance.now() - start) / 1000);
  if (tests.status !== 'exited' || !tests.stdout?.trim() || seconds < 1) {
    return { status: 'infrastructure-failure', reason: 'verifier-setup' };
  }
  return validatedScore(instance.id, run(verifierScore, tests.stdout, seconds), instance.expected);
}

function usageOf(values) {
  const sum = key => values.length && values.every(item => Number.isSafeInteger(item?.[key]) && item[key] >= 0)
    ? values.reduce((total, item) => total + item[key], 0) : null;
  return { inputTokens: sum('input'), outputTokens: sum('output') };
}

export function solveHarness(project, instance, plan, auth, evidence) {
  const { hb } = project;
  const { id, grants } = auth;
  evidence.delegations = grants;
  const task = hb('task', 'show', id, '--json');
  if (!/^tasks\/[\w .-]+\.md$/.test(task.file)) throw new Error('Invalid benchmark task-card path');
  const card = benchmarkCard(task.raw, instance.instruction, ['.']);
  checked(project.invoke(['tee', `backlog/${task.file}`], { input: card }), 'Task card staging');
  const usage = [];
  let patch;
  let failure;
  try {
    hb('task', 'save', id, '--as', roles.coordinator, '--json');
    hb('task', 'goal-fit', id, 'yes', 'Evaluate the selected public issue under standard Hornbook gates.',
      '--as', roles.coordinator, '--json');
    patch = taskToPatch({
      ...auth, git: project.timedGit, releaseId: plan.release.id, expectedBaseline: project.baseline,
      channel: 'Benchmark READY decision under the recorded PO delegation',
      onRun(workflow, run, result) {
        evidence[workflow] = { run, verdict: result.verdict, gates: result.gates };
        usage.push(result.tokens?.run);
        if (workflow === 'hornbook-groom' && result.verdict === 'passed') {
          const { sections } = hb('task', 'show', id, '--json');
          if (![sections.scope, sections.description].some(section => section.includes(instructionPath))) {
            throw new Error('Groomed task lost its link to the pinned benchmark instruction');
          }
        }
      },
      onReceipt(receipt) { evidence.buildReceipt = receipt; },
    });
  } catch (error) {
    const cause = error.cause ?? error;
    const status = cause.timeout ? 'timeout' : cause.unavailable ? 'infrastructure-failure' : 'gate-failure';
    const stage = { 'patch extraction': 'patch', 'actor delegation': 'build' }[error.stage] ?? error.stage ?? 'groom';
    failure = { status, reason: cause.unavailable ? 'launch' : stage };
  }
  return { patch, failure, ...usageOf(usage) };
}

export function solvePlain(project, instance, plan) {
  const { timedGit } = project;
  const result = project.invoke(['claude', '-p', '--model', plan.model, '--output-format', 'json',
    '--permission-mode', 'bypassPermissions', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], {
    input: `Plan and implement the following task in this checkout in this one session. Leave the resulting patch in the checkout.\n\n${instance.instruction}`,
  });
  let answer;
  try { answer = JSON.parse(result.stdout); } catch { /* CLI produced no structured usage */ }
  const usage = answer?.usage;
  const input = Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens
    + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) : null;
  const launchFailed = result.code === null || (answer?.type !== 'result' && execUnavailable(result));
  const failure = result.timeout ? { status: 'timeout' }
    : launchFailed ? { status: 'infrastructure-failure', reason: 'launch' }
    : result.code !== 0 || answer?.is_error || answer?.type !== 'result' ? { status: 'agent-failure' } : null;
  if (failure) return { failure, ...usageOf([{ input, output: usage?.output_tokens }]) };
  timedGit('add', '--all');
  const patch = timedGit('diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', instance.base, '--');
  return { patch, ...usageOf([{ input, output: usage?.output_tokens }]) };
}

export async function runPair({ withSolver, prepare, authorize, probe, solve, grade, signal, now = () => performance.now() }) {
  const attempts = {};
  const evidence = {};
  for (const arm of ['harness', 'plain']) {
    if (signal) {
      // Docker commands block the event loop. Let Node dispatch queued signals before opening another arm.
      await immediate();
      if (signal.aborted) break;
    }
    let phase = 'launch';
    let metrics;
    const failedCleanup = error => {
      attempts[arm] = { ...metrics, status: 'infrastructure-failure', reason: 'cleanup' };
      return { attempts, evidence, cleanupError: error, ...(phase === 'authorization' && { stopped: true }) };
    };
    let result;
    try {
      result = await withSolver(async container => {
        const project = prepare(container, arm);
        phase = 'authorization';
        const auth = arm === 'harness' ? await authorize(container, project) : undefined;
        phase = 'isolation';
        await probe(container);
        if (signal) {
          await immediate();
          signal.throwIfAborted();
        }
        phase = 'launch';
        const started = now();
        project.start();
        let outcome;
        try { outcome = solve(project, arm, auth); }
        catch (error) {
          outcome = { failure: { status: error.timeout ? 'timeout' : 'infrastructure-failure', reason: 'launch' } };
        }
        const { patch, failure, inputTokens, outputTokens } = outcome;
        metrics = { wallMs: Math.max(0, Math.round(now() - started)), inputTokens, outputTokens, nanoUsd: 0 };
        return { patch, failure };
      });
    } catch (error) {
      if (error.cleanup) return failedCleanup(error);
      attempts[arm] = { status: 'infrastructure-failure', reason: phase };
      if (phase === 'authorization') return { attempts, evidence, stopped: true };
      break;
    }
    const { patch, failure } = result;
    let score = failure;
    if (!score) {
      try { score = grade(patch); }
      catch (error) {
        if (error.cleanup) return failedCleanup(error);
        score = { status: 'infrastructure-failure', reason: 'verifier-setup' };
      }
    }
    if (score.reportSha256) evidence[arm] = score.reportSha256;
    attempts[arm] = { ...score, ...metrics };
  }
  return { attempts, evidence };
}

export async function runBatch(scorecards, plan, instances, run, { route = use => use(), signal } = {}) {
  const attempts = {};
  plan.evidence = {};
  let stopped;
  let file;
  let failure;
  let saveError;
  try {
    await route(async withSolver => {
      for (const instance of instances) {
        const pairSignal = AbortSignal.any(signal ? [signal] : []);
        if (signal) await immediate();
        pairSignal.throwIfAborted();
        const evidence = plan.evidence[instance.id] = {};
        let pair;
        try { pair = await run(instance, evidence, pairSignal, withSolver); }
        catch (error) {
          if (!error.cleanup) throw error;
          const excluded = { status: 'infrastructure-failure', reason: 'cleanup' };
          pair = { attempts: { plain: excluded, harness: excluded }, cleanupError: error };
        }
        if (pair.evidence) evidence.reports = pair.evidence;
        attempts[instance.id] = pair.attempts;
        if (pair.stopped) stopped = instance.id;
        if (pair.cleanupError) throw pair.cleanupError;
        pairSignal.throwIfAborted();
        if (stopped) break;
      }
    });
  } catch (error) {
    failure = error;
  } finally {
    try { file = saveComparison(scorecards, randomUUID(), plan, attempts); }
    catch (error) { saveError = error; }
  }
  if (signal) {
    await immediate();
    failure ??= signal.reason;
  }
  if (failure || saveError) {
    const message = [
      failure?.message,
      stopped && `Operator authorization stopped at ${stopped}.`,
      saveError ? `Partial score card could not be written: ${saveError.message}` : `Partial score card: ${file}`,
    ].filter(Boolean).join('\n');
    const cause = failure && saveError ? new AggregateError([failure, saveError]) : failure ?? saveError;
    throw Object.assign(new Error(message, { cause }), { cleanup: failure?.cleanup === true });
  }
  return { file, stopped };
}

async function execute(project, config, scorecards, probeOnly, signal) {
  const { plan, instances } = admitLocal(project, config);
  const scratch = mkdtempSync(join(tmpdir(), 'hb-heavy-'));
  let results;
  try {
    const canary = join(scratch, 'host-canary');
    writeFileSync(canary, randomUUID(), { mode: 0o600 });
    const release = readRelease(project, plan.release.id);
    if (release.release?.content !== plan.release.content || release.release?.lockFingerprint !== plan.release.lockFingerprint) {
      throw new Error('Installed release changed since admission');
    }
    const releaseTar = host('tar', ['-cf', '-', '--exclude=.git', '--exclude=node_modules', '-C', release.dir, '.']);
    const objects = new Map(instances.map(instance => [instance.id, sourceObjects(scratch, instance)]));
    const services = {
      gateway: { ...config.gatewayService, seconds: 60 },
      solver: { ...plan.perArm, image: config.solverImage },
    };
    const route = { gateway: plan.release.gateway, model: plan.model };
    const withVerifiedRoute = use => withLocalRoute(services, async (gateway, withSolver) => {
      await routeProbe(gateway, canary, signal);
      return use(withSolver);
    });
    if (probeOnly) {
      await withVerifiedRoute(withSolver => withSolver(container => routeProbe(container, canary, signal, route)));
    } else {
      results = await runBatch(scorecards, plan, instances, async (instance, harness, pairSignal, withSolver) => {
        let baseline;
        try { baseline = verify(instance, plan, ''); }
        catch (error) {
          if (error.cleanup) throw error;
          baseline = { status: 'infrastructure-failure', reason: 'verifier-setup' };
        }
        if (baseline.status !== 'scored' || baseline.success) {
          const failure = { status: 'infrastructure-failure', reason: baseline.reason ?? 'verifier-setup' };
          return { attempts: { plain: failure, harness: failure } };
        }
        harness.baselineReport = baseline.reportSha256;
        return runPair({
          withSolver,
          signal: pairSignal,
          prepare: (container, arm) => stageSolver(container, objects.get(instance.id), instance, plan,
            arm === 'harness' ? releaseTar : null),
          authorize: (container, project) => authorize(container, project, instance, config.authorizationSeconds, pairSignal),
          probe: container => routeProbe(container, canary, pairSignal, route),
          solve: (project, arm, auth) => arm === 'plain' ? solvePlain(project, instance, plan)
            : solveHarness(project, instance, plan, auth, harness),
          grade: patch => verify(instance, plan, patch),
        });
      }, { route: withVerifiedRoute, signal });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  await immediate();
  if (signal.aborted && !results?.stopped) {
    if (!results) signal.throwIfAborted();
    throw new Error(`${signal.reason.message}\nPartial score card: ${results.file}`, { cause: signal.reason });
  }
  if (probeOnly) return 'Local model route and container isolation probe passed. Attempt resources removed.';
  if (results.stopped) throw new Error(`Operator authorization stopped at ${results.stopped}. Partial score card: ${results.file}`);
  return results.file;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('Benchmark interrupted'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const [, , project, config, output] = process.argv;
    if (!project || !config || !output || process.argv.length !== 5) {
      throw new Error('Usage: node benchmarks/heavy/run.mjs <project> <config.json> <scorecards|--probe>');
    }
    console.log(await execute(project, JSON.parse(readFileSync(config, 'utf8')), output, output === '--probe', controller.signal));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
