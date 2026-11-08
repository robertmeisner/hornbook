import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

export async function run(argv, { cwd = process.cwd(), env = process.env, fetcher = fetch } = {}) {
  const request = parse(argv);
  let config;
  try { config = JSON.parse(await fs.readFile(path.join(cwd, 'harness.json'), 'utf8')).delegation ?? {}; }
  catch { throw Error('cannot read harness.json'); }
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      (config.model !== undefined && (typeof config.model !== 'string' || !config.model.trim()))) throw Error('invalid delegation configuration');
  const provider = config.provider ?? (env.DEEPSEEK_API_KEY ? 'deepseek' : 'codex');
  if (!['deepseek', 'codex'].includes(provider)) throw Error('invalid delegation provider');
  if (provider === 'codex') throw Error('Codex filesystem isolation is unavailable');
  if (!env.DEEPSEEK_API_KEY) throw Error('DeepSeek credential is unavailable');
  let inputs;
  try { inputs = await Promise.all(request.files.map(async file => ({ name: file, content: await fs.readFile(path.resolve(cwd, file), 'utf8') }))); }
  catch { throw Error('cannot read named input'); }
  let response;
  try {
    const res = await fetcher('https://api.deepseek.com/anthropic/v1/messages', {
      method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': env.DEEPSEEK_API_KEY },
      body: JSON.stringify({ model: config.model ?? 'deepseek-flash', max_tokens: 4096, messages: [{ role: 'user', content: `${request.kind === 'code-write' ? 'Return only the requested code. Specification' : 'Answer the question'}: ${request.text}\nNamed inputs (JSON): ${JSON.stringify(inputs)}` }] }),
    });
    if (!res.ok) throw Error();
    const data = await res.json();
    if (!Array.isArray(data.content) || !data.content.length || data.content.some(part => part.type !== 'text' || typeof part.text !== 'string')) throw Error();
    response = data.content.map(part => part.text).join('');
    if (!response) throw Error();
  } catch { throw Error('DeepSeek request failed'); }
  if (request.kind === 'code-write') {
    try { await fs.writeFile(path.resolve(cwd, request.output), response); }
    catch { throw Error('cannot write output'); }
  }
  return response;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { const answer = await run(process.argv.slice(2)); if (process.argv[2] === 'bulk-read') process.stdout.write(`${answer}\n`); }
  catch (err) { process.stderr.write(`delegate: ${err.message}\n`); process.exitCode = 1; }
}
