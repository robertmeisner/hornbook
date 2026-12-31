import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareVersions } from './identity.mjs';

// The protected route for a Claude review step (DH-2135). The dedicated key never enters the review's namespace: a helper in
// the supervisor, outside the namespace's file and process reach, adds it to the client's requests, which reach the helper
// over loopback with a per-run random token. Archon's provider and the client see only the token.
export const KEY_VAR = 'HB_STEP_BOUNDARY_ANTHROPIC_API_KEY';
export const CLAUDE_BIN_VAR = 'HB_STEP_BOUNDARY_CLAUDE_BIN';
// The Claude provider plugin of Archon 0.21.2, pinned like the Codex one in step-boundary.mjs.
export const claudePin = {
  id: 'coleam00/Archon/plugins/provider-claude', plugin: 'archon-provider-claude', descriptor: 'claude',
  hash: 'fb80f1ea383766ecdaa6f117858044c91911106e530bfde2849712fff5929cda',
};
// The variables an ordinary Claude run reads for an Anthropic credential: the dedicated key must be none of them.
const ORDINARY = ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{16,400}$/;
const UPSTREAM = 'https://api.anthropic.com';
const rejection = '{"type":"error","error":{"type":"authentication_error","message":"hb: the dedicated Anthropic key was rejected"}}';

// The key from the environment, or an error that names a variable and never a value. `release` carries the roster whose
// profiles name the variables an ordinary run reads (apiKeyEnv.anthropic.source of a Claude or a Pi account).
export function claudeKey(env, release) {
  const key = env[KEY_VAR];
  if (key === undefined || key === '') throw new Error(`set ${KEY_VAR} to a dedicated Anthropic API key, not an ordinary credential`);
  if (!key.trim()) throw new Error(`${KEY_VAR} is blank; set a dedicated Anthropic API key`);
  if (!KEY_SHAPE.test(key)) throw new Error(`${KEY_VAR} is not a usable Anthropic API key (sk-ant- followed by letters, digits, - or _, with no space or quote)`);
  const rostered = (release?.providerProfiles?.profiles ?? []).flatMap((profile) => {
    // A Claude profile's variable and a Pi profile's Anthropic variable are both ordinary Anthropic credentials.
    return [profile.accounts?.claude, profile.accounts?.pi].flatMap((account) => {
      const source = account?.apiKeyEnv?.anthropic?.source;
      return source ? [[source, `provider profile ${profile.id}`]] : [];
    });
  });
  for (const [name, owner] of [...ORDINARY.map((n) => [n, 'the ordinary credential']), ...rostered]) {
    if (env[name]?.trim() === key) throw new Error(`${KEY_VAR} must differ from ${name} (${owner}); set a dedicated key`);
  }
  return { digest: createHash('sha256').update(key).digest('hex') };
}

// A trusted absolute Claude executable that only its owner can modify.
export function claudeExecutable(env) {
  const file = env[CLAUDE_BIN_VAR];
  if (!file || !path.isAbsolute(file) || path.normalize(file) !== file) throw new Error(`set ${CLAUDE_BIN_VAR} to a trusted absolute Claude executable`);
  try {
    const stats = fs.statSync(file);
    if (!stats.isFile() || stats.mode & 0o022) throw new Error();
    fs.accessSync(file, fs.constants.X_OK);
  } catch { throw new Error(`${CLAUDE_BIN_VAR} must name a readable executable file that only its owner can modify`); }
  return file;
}

// Archon 0.21.2's Claude provider needs this version.
export const CLAUDE_MINIMUM = '2.1.327';
// The version the program reports, or null when it cannot be read. It runs outside the review's namespace here, so it gets
// a search path and no credential.
export function claudeVersion(file, env, timeout = 5000) {
  const { stdout } = spawnSync(file, ['--version'], { env: { PATH: env.PATH ?? process.env.PATH ?? '', DISABLE_AUTOUPDATER: '1' }, encoding: 'utf8', timeout, killSignal: 'SIGKILL', windowsHide: true });
  const version = stdout?.match(/\d+\.\d+\.\d+/)?.[0] ?? null;
  if (version && compareVersions(version, CLAUDE_MINIMUM) < 0) throw new Error(`${CLAUDE_BIN_VAR} is Claude Code ${version}; the protected recheck needs ${CLAUDE_MINIMUM} or newer`);
  return version;
}

// What the confined client needs to reach the helper; the Codex variables are not set for this route.
export const claudeClientEnv = ({ port, token }) => ({
  CLAUDE_BIN_PATH: '/tools/claude', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: token,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
});

const helpers = new Map();
const hop = new Set(['host', 'connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'x-api-key', 'authorization', 'cookie']);

// Starts the helper for one protected run, keyed by the run's control folder. It forwards only /v1/ paths to the Anthropic
// API (`upstream` is for tests), only for a request that carries the run's token. A reply of 401 or 403 means the provider
// rejected the key: the client gets a fixed error without any upstream text and `rejected` settles, for the supervisor to
// end the run. Nothing is retried or sent elsewhere.
export async function startKeyHelper({ dir, key, upstream = UPSTREAM }) {
  if (!KEY_SHAPE.test(key ?? '')) throw new Error(`${KEY_VAR} is not a usable Anthropic API key`);
  if (helpers.has(dir)) throw new Error('a key helper already serves this protected run');
  // Loaded here because nearly every command loads this file and only a protected review needs them.
  const [{ default: http }, { default: https }] = await Promise.all([import('node:http'), import('node:https')]);
  const token = `sk-ant-hb-${randomBytes(24).toString('hex')}`;
  const want = Buffer.from(token);
  const target = new URL(upstream);
  const transport = target.protocol === 'https:' ? https : http;
  let markRejected;
  const rejected = new Promise((resolve) => { markRejected = resolve; });
  const server = http.createServer((req, res) => {
    const sent = Buffer.from(req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, '') ?? '');
    const fail = (code, text) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'hb_helper', message: text } })); };
    if (sent.length !== want.length || !timingSafeEqual(sent, want)) return fail(401, 'hb: the run token is missing or wrong');
    if (!/^\/v1\/[A-Za-z0-9._/-]*(\?[^#\s]*)?$/.test(req.url) || req.url.includes('..')) return fail(403, 'hb: only Anthropic API paths are forwarded');
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !hop.has(name)));
    const out = transport.request({ hostname: target.hostname, port: target.port || undefined, method: req.method, path: req.url, headers: { ...headers, 'x-api-key': key } }, (reply) => {
      if (reply.statusCode === 401 || reply.statusCode === 403) {
        reply.resume();
        res.writeHead(reply.statusCode, { 'content-type': 'application/json' });
        res.end(rejection);
        markRejected();
        return;
      }
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    out.on('error', () => { if (!res.headersSent) fail(502, 'hb: the Anthropic API could not be reached'); else res.destroy(); });
    req.pipe(out);
  });
  await new Promise((resolve, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', resolve); });
  const helper = { port: server.address().port, token, rejected, close: () => { helpers.delete(dir); server.close(); server.closeAllConnections(); } };
  helpers.set(dir, helper);
  return { ...helper, env: claudeClientEnv(helper) };
}

// Ends the helper of a protected run, if it has one. The key lived only in its memory.
export const stopKeyHelper = (dir) => helpers.get(dir)?.close();
export const keyHelperCount = () => helpers.size;
