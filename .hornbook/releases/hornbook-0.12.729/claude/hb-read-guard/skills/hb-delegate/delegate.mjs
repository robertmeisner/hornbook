import { constants, realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { json } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

function parse(argv) {
  const [kind, ...args] = argv;
  if (!['bulk-read', 'code-write'].includes(kind)) throw Error('expected bulk-read or code-write');
  const textKey = kind === 'bulk-read' ? '--question' : '--spec';
  const fileKey = kind === 'bulk-read' ? '--file' : '--reference';
  let text, output;
  const files = [];
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = args.slice(i, i + 2);
    if (!value || value.startsWith('--')) throw Error('each option needs a value');
    if (key === textKey && text === undefined) text = value;
    else if (key === fileKey) files.push(value);
    else if (key === '--output' && kind === 'code-write' && output === undefined) output = value;
    else throw Error('unknown or repeated option');
  }
  if (!text?.trim() || !files.length || (kind === 'code-write' && !output)) throw Error('missing required options');
  return { kind, text, files, output };
}

const maxOutput = 4096;
const deepseekModel = 'deepseek-flash';

// Reserve for the entire advertised context at uncached peak rates, including failed generations.
function deepseekCost(model) {
  if (model === 'deepseek-v4-pro') return 1.32 + maxOutput * 3.96 / 1e6;
  if ([deepseekModel, 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(model)) return 0.30 + maxOutput * 1.20 / 1e6;
  throw Error('no spend bound for the configured DeepSeek model');
}
const allowancePath = env => path.join(env.HB_HOME ?? os.homedir(), 'delegation-allowance.json');
const positive = value => Number.isFinite(value) && value > 0;

function posixOperator() {
  if (['linux', 'darwin'].includes(process.platform) && constants.O_NOFOLLOW && constants.O_NONBLOCK) {
    try {
      const operator = os.userInfo();
      if (Number.isInteger(operator.uid) && operator.uid >= 0 && operator.username) return operator;
    } catch { /* No verifiable operator identity. */ }
  }
  throw Error('delegation requires verifiable POSIX ownership and permissions');
}

function ownedFile(stat, uid, mode) {
  return stat.isFile() && stat.uid === uid && (stat.mode & 0o7777) === mode;
}

async function approve(args, env, operator) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('approval requires an interactive terminal');
  const spendUsd = Number(args[1]);
  if (args.length !== 4 || args[0] !== '--spend-usd' || !positive(spendUsd) || args[2] !== '--provider' || args[3] !== 'deepseek') {
    throw Error('use approve --spend-usd <N> --provider deepseek');
  }
  try {
    const approval = { provider: 'deepseek', spendUsd, person: operator.username };
    await atomicWrite(allowancePath(env), JSON.stringify(approval) + '\n', operator.uid);
  } catch { throw Error('cannot record delegation allowance'); }
}

async function requireAllowance(env, operator) {
  try {
    const file = await fs.open(allowancePath(env), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!ownedFile(await file.stat(), operator.uid, 0o600)) throw Error();
      const approval = JSON.parse(await file.readFile('utf8'));
      if (approval?.provider === 'deepseek' && positive(approval.spendUsd) &&
          approval.person === operator.username && Object.keys(approval).length === 3) return approval.spendUsd;
    } finally { await file.close(); }
  } catch { /* Missing and invalid allowances have the same recovery. */ }
  throw Error('record an allowance with delegate.mjs approve --spend-usd <N> --provider deepseek');
}

async function configuration(cwd) {
  try {
    const manifests = [];
    for (const name of ['hornbook.json', 'harness.json']) {
      try { await fs.lstat(path.join(cwd, name)); manifests.push(name); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    if (manifests.length !== 1) throw Error();
    const { content } = await inputFile(cwd, manifests[0]);
    const config = JSON.parse(content)?.delegation;
    if (config?.provider !== 'deepseek' || (config.model !== undefined &&
        (typeof config.model !== 'string' || !config.model.trim()))) throw Error();
    return config.model ?? deepseekModel;
  } catch { throw Error('invalid delegation configuration: set delegation.provider to deepseek in one readable hornbook.json or legacy harness.json'); }
}

function inside(root, file) {
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw Error();
  return relative.split(path.sep).join('/');
}

function namedPath(root, supplied) {
  // Resolving ".." lexically can select a different file when it follows a symlink.
  if (supplied.split(path.sep).includes('..')) throw Error();
  return path.resolve(root, supplied);
}

async function inputFile(root, input) {
  try {
    const named = namedPath(root, input);
    const name = inside(root, named);
    const resolved = await fs.realpath(named);
    inside(root, resolved);
    const file = await fs.open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) throw Error();
      return { name, content: await file.readFile('utf8') };
    } finally { await file.close(); }
  } catch { throw Error('cannot read named input inside the project'); }
}

async function outputFile(root, output) {
  try {
    const named = namedPath(root, output);
    inside(root, named);
    let resolved;
    let mode = 0o600;
    try {
      const stat = await fs.lstat(named);
      if (!stat.isFile() && !stat.isSymbolicLink()) throw Error();
      resolved = await fs.realpath(named).catch(() => { throw Error(); });
      inside(root, resolved);
      const target = await fs.stat(resolved);
      if (!target.isFile()) throw Error();
      mode = target.mode & 0o777;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const parent = await fs.realpath(path.dirname(named));
      if (!(await fs.stat(parent)).isDirectory()) throw Error();
      resolved = path.join(parent, path.basename(named));
    }
    inside(root, resolved);
    return { file: resolved, mode };
  } catch { throw Error('cannot resolve output inside the project'); }
}

async function atomicWrite(destination, text, uid, mode = 0o600) {
  const tmp = await fs.mkdtemp(path.join(path.dirname(destination), '.hb-delegate-'));
  try {
    await fs.chmod(tmp, 0o700);
    const pending = path.join(tmp, 'output');
    const file = await fs.open(pending, 'wx', 0o600);
    try {
      await file.chmod(0o600);
      if (!ownedFile(await file.stat(), uid, 0o600)) throw Error();
      await file.writeFile(text);
      if (mode !== 0o600) await file.chmod(mode);
      if (!ownedFile(await file.stat(), uid, mode)) throw Error();
    } finally { await file.close(); }
    await fs.rename(pending, destination);
  } finally {
    // The rename is the commit point. Cleanup cannot turn a committed write into a reported failure.
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

async function postOnce(url, { method, body, headers, signal }) {
  const response = await new Promise((resolve, reject) => {
    // https.request issues one request and leaves redirects and retry decisions to the caller.
    const request = https.request(url, { method, headers, signal }, resolve);
    request.once('error', reject);
    request.end(body);
  });
  const ok = response.statusCode >= 200 && response.statusCode < 300;
  if (!ok) response.destroy();
  return { ok, json: () => json(response) };
}

async function deepseek(request, inputs, model, key, fetcher) {
  const content = `${request.kind === 'code-write' ? 'Return only the requested code. Specification' : 'Answer the question'}: ${request.text}\nNamed inputs (JSON): ${JSON.stringify(inputs)}`;
  try {
    const res = await fetcher('https://api.deepseek.com/anthropic/v1/messages', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(180_000),
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key },
      body: JSON.stringify({ model, max_tokens: maxOutput, messages: [{ role: 'user', content }] }),
    });
    if (!res.ok || res.redirected) throw Error();
    const data = await res.json();
    if (data.stop_reason !== 'end_turn' || data.refusal || !Array.isArray(data.content) ||
        data.content.some(part => !part || part.refusal ||
          !((part.type === 'text' && typeof part.text === 'string') ||
            (part.type === 'thinking' && typeof part.thinking === 'string')))) throw Error();
    const answer = data.content.filter(part => part.type === 'text').map(part => part.text).join('');
    if (!answer.trim()) throw Error();
    return answer;
  } catch { throw Error('DeepSeek request failed'); }
}

export async function run(argv, { cwd = process.cwd(), env = process.env, fetcher = postOnce } = {}) {
  if (env.WORKFLOW_ID !== undefined || env.ARCHON_NODE_EXECUTION !== undefined) {
    throw Error('delegation is unavailable in a workflow. Use bounded reads or search.');
  }
  const operator = posixOperator();
  if (argv[0] === 'approve') return approve(argv.slice(1), env, operator);
  const request = parse(argv);
  const root = await fs.realpath(cwd).catch(() => { throw Error('cannot resolve project root'); });
  const model = await configuration(root);
  if (!env.DEEPSEEK_API_KEY?.trim()) throw Error('DeepSeek credential is unavailable');
  const cost = deepseekCost(model);
  if (cost > await requireAllowance(env, operator)) throw Error('DeepSeek request exceeds the standing spend allowance');
  const target = request.output && await outputFile(root, request.output);
  const inputs = await Promise.all(request.files.map(file => inputFile(root, file)));
  const answer = await deepseek(request, inputs, model, env.DEEPSEEK_API_KEY, fetcher);
  if (target) {
    try {
      const output = await outputFile(root, request.output);
      if (output.file !== target.file) throw Error();
      await atomicWrite(output.file, answer, operator.uid, output.mode);
    } catch { throw Error('cannot write output inside the project'); }
  }
  return answer;
}

// Node resolves links in import.meta.url but not in argv[1], so compare resolved paths; one that does not resolve is no direct start.
const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  try {
    const answer = await run(process.argv.slice(2));
    if (process.argv[2] === 'bulk-read') process.stdout.write(`${answer}\n`);
  } catch (err) {
    process.stderr.write(`delegate: ${err.message}\n`);
    process.exitCode = 1;
  }
}
