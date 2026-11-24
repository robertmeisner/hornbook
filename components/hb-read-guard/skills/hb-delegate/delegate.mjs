import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import { codex } from './codex.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parse(argv) {
  const [kind, ...options] = argv;
  const codex = options.includes('--codex');
  const args = options.filter(arg => arg !== '--codex');
  if (options.length - args.length > 1) throw Error('repeated --codex option');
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
  return { kind, text, files, output, codex };
}

const providers = ['codex', 'deepseek'];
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
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));

function workflowContext(env) {
  const { WORKFLOW_ID: id, ARCHON_NODE_EXECUTION: node } = env;
  if (id === undefined && node === undefined) return false;
  try {
    if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) && JSON.parse(node)?.runId === id) return true;
  } catch { /* Both markers must agree. */ }
  throw Error('invalid Archon workflow context');
}

async function approve(args, env) {
  if (workflowContext(env) || !process.stdin.isTTY || !process.stdout.isTTY) throw Error('approval requires an interactive terminal');
  const provider = args[3];
  const spendUsd = Number(args[1]);
  if (args.length !== 4 || args[0] !== '--spend-usd' || !positive(spendUsd) || args[2] !== '--provider' || !providers.includes(provider)) {
    throw Error('use approve --spend-usd <N> --provider <codex|deepseek>');
  }
  try {
    await atomicWrite(allowancePath(env), JSON.stringify({ provider, spendUsd, person: os.userInfo().username }) + '\n');
  } catch { throw Error('cannot record delegation allowance'); }
}

async function requireAllowance(provider, env) {
  try {
    const file = await fs.open(allowancePath(env), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== os.userInfo().uid) throw Error();
      const approval = JSON.parse(await file.readFile('utf8'));
      if (approval.provider === provider && positive(approval.spendUsd) && approval.person === os.userInfo().username) return approval.spendUsd;
    } finally { await file.close(); }
  } catch { /* Missing and invalid allowances have the same recovery. */ }
  throw Error(`record an allowance with delegate.mjs approve --spend-usd <N> --provider ${provider}`);
}

async function configuration(cwd) {
  try {
    const manifests = [];
    for (const name of ['hornbook.json', 'harness.json']) {
      try { await fs.lstat(path.join(cwd, name)); manifests.push(name); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    if (manifests.length !== 1) throw Error();
    const data = await readJson(path.join(cwd, manifests[0]));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
    const config = Object.hasOwn(data, 'delegation') ? data.delegation : {};
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error();
    const { provider = 'codex', model } = config;
    if (!providers.includes(provider) || (model !== undefined && (typeof model !== 'string' || !model.trim()))) throw Error();
    return { provider, model };
  } catch { throw Error('invalid delegation configuration: use one readable hornbook.json or legacy harness.json'); }
}

function inside(root, file) {
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw Error();
  return relative.split(path.sep).join('/');
}

async function inputFile(root, input) {
  try {
    const named = path.resolve(root, input);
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
    const named = path.resolve(root, output);
    inside(root, named);
    let resolved;
    try {
      const stat = await fs.lstat(named);
      if (!stat.isFile() && !stat.isSymbolicLink()) throw Error();
      resolved = await fs.realpath(named).catch(() => { throw Error(); });
      if (!(await fs.stat(resolved)).isFile()) throw Error();
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const parent = await fs.realpath(path.dirname(named));
      if (!(await fs.stat(parent)).isDirectory()) throw Error();
      resolved = path.join(parent, path.basename(named));
    }
    inside(root, resolved);
    return resolved;
  } catch { throw Error('cannot resolve output inside the project'); }
}

async function atomicWrite(destination, text) {
  const tmp = await fs.mkdtemp(path.join(path.dirname(destination), '.hb-delegate-'));
  try {
    const pending = path.join(tmp, 'output');
    await fs.writeFile(pending, text, { flag: 'wx', mode: 0o600 });
    await fs.rename(pending, destination);
  } finally { await fs.rm(tmp, { recursive: true, force: true }); }
}

async function deepseek(request, inputs, model, key, fetcher) {
  const content = `${request.kind === 'code-write' ? 'Return only the requested code. Specification' : 'Answer the question'}: ${request.text}\nNamed inputs (JSON): ${JSON.stringify(inputs)}`;
  try {
    const res = await fetcher('https://api.deepseek.com/anthropic/v1/messages', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(180_000),
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key },
      body: JSON.stringify({ model: model ?? deepseekModel, max_tokens: maxOutput, messages: [{ role: 'user', content }] }),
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

export async function run(argv, { cwd = process.cwd(), env = process.env, fetcher = fetch, codexRunner = codex, interactive = process.stdin.isTTY } = {}) {
  if (argv[0] === 'approve') return approve(argv.slice(1), env);
  const request = parse(argv);
  const root = await fs.realpath(cwd).catch(() => { throw Error('cannot resolve project root'); });
  const { provider, model } = await configuration(root);
  const workflow = workflowContext(env);
  if (workflow && provider === 'codex') throw Error('Codex delegation is interactive only. Use bounded reads or search.');
  if (workflow) throw Error('DeepSeek workflow delegation requires launcher approval and a run budget');
  if (request.codex !== (provider === 'codex')) throw Error(provider === 'codex'
    ? 'interactive Codex delegation requires explicit --codex' : '--codex requires the Codex provider');
  if (provider === 'deepseek' && !env.DEEPSEEK_API_KEY) throw Error('DeepSeek credential is unavailable');
  const spendUsd = await requireAllowance(provider, env);
  if (provider === 'codex' && !interactive) throw Error('Codex delegation requires an interactive terminal');
  if (provider === 'deepseek' && deepseekCost(model ?? deepseekModel) > spendUsd) throw Error('DeepSeek request exceeds the standing spend allowance');
  const target = request.output && await outputFile(root, request.output);
  const inputs = await Promise.all(request.files.map(file => inputFile(root, file)));
  const answer = provider === 'deepseek'
    ? await deepseek(request, inputs, model, env.DEEPSEEK_API_KEY, fetcher)
    : await codexRunner(request, inputs, model);
  if (target) {
    try {
      if (await outputFile(root, request.output) !== target) throw Error();
      await atomicWrite(target, answer);
    } catch { throw Error('cannot write output inside the project'); }
  }
  return answer;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const answer = await run(process.argv.slice(2));
    if (process.argv[2] === 'bulk-read') process.stdout.write(`${answer}\n`);
  } catch (err) {
    process.stderr.write(`delegate: ${err.message}\n`);
    process.exitCode = 1;
  }
}
