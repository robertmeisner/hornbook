// The private store of a project opened by its address (hb ui --remote, DH-3071): a folder with the newest backlog
// revision, the runs it recorded and the documents of the default branch, without a checked-out file. The backlog lies
// where a checkout has it, so hb's readers find it. The address is in the environment of the one Git call that needs
// it, never in the store, a message or an error.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { recordFetch } from '../components/backlog/lib/cache.mjs';
import { BRANCH } from '../components/backlog/lib/ledger.mjs';
import { originRoute, quietHostedTrace, remoteGit } from '../components/backlog/lib/remotes.mjs';
import { inherited, withConfigEntry, withLongPaths } from './git-longpaths.mjs';
import { wantedDocuments } from './ui-documents.mjs';
import { writeRecordedRuns } from './ui-remote-runs.mjs';
import { sha256, userHome } from './util.mjs';

// Beside the user store, never inside it: a project may not lie there (assertStoreSeparate, src/names.mjs).
export const storeOf = (address) => path.join(userHome(), '.hornbook-remotes', sha256(address).slice(0, 16));

// Whether `dir` holds a store Git can read. A first start that was cut off leaves half of one, and an earlier hb on Windows
// one marked as having no work tree, which hb's readers refuse. The next fetch makes both whole and keeps what is there.
export function hasStore(dir) {
  const read = (name) => fs.readFileSync(path.join(dir, '.git', name), 'utf8');
  try { return !!read('HEAD') && !/^\s*bare = true\s*$/m.test(read('config')); } catch { return false; }
}

// What the pages say of the part beside the backlog that could not be read.
export const UNREAD = { runs: 'The recorded runs could not be read.', documents: 'Git could not fetch the documents of the default branch.' };

const LEDGER = originRoute.ref(BRANCH), CODE = 'refs/hb/code', REMOTE = 'hb-address';
const invalid = () => new Error('Use an HTTPS, SSH or local file repository address without passwords, tokens or query parameters.');

// Check the original spelling too. URL normalisation can hide userinfo, control characters or option-like SSH hosts.
export function transport(address) {
  if (typeof address !== 'string' || address !== address.trim() || /[\x00-\x1f\x7f\\?#]/.test(address)) throw invalid();
  const url = /^(https|ssh|file):\/\/([^/]*)(\/.+)$/.exec(address);
  if (!url) {
    // SCP paths are literal. A second colon can introduce a remote helper, and a drive is not a host.
    if (/^(?:[\w.+][\w.+-]*@)?(?:[\w.][\w.-]*|\[[a-fA-F0-9:.]+\]):(?!:|\/\/)[^@]+$/.test(address)
      && !/^[a-z]:/i.test(address)) return 'ssh';
    throw invalid();
  }
  const [, protocol, authority, location] = url;
  let parsed, decoded;
  try {
    parsed = new URL(address);
    decoded = decodeURIComponent(location);
  } catch { throw invalid(); }
  if (/[\x00-\x1f\x7f]/.test(decoded)) throw invalid();
  if (protocol === 'file') {
    if (!/^(localhost)?$/i.test(authority) || /^\/[\\/]/.test(decoded)) throw invalid();
  } else {
    if (!parsed.hostname || parsed.hostname.startsWith('-') || /[%\s]/.test(authority)) throw invalid();
    if (authority.includes('@') && (protocol !== 'ssh' || !/^[\w.+][\w.+-]*@[^@]+$/.test(authority))) throw invalid();
  }
  return protocol;
}

// Only the policy query needs the caller's command settings. Neither command inherits the calling repository.
function environments(base, protocol, dir, address) {
  const clean = { ...base };
  for (const key of Object.keys(clean)) {
    if (/^(GIT_TRACE|GIT_REDIRECT_|GCM_TRACE)/i.test(key)
      || /^GIT_(CURL_VERBOSE|CONFIG|DIR|COMMON_DIR|WORK_TREE|IMPLICIT_WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(key)
      || /^GIT_(SHALLOW_FILE|GRAFT_FILE|NAMESPACE|REPLACE_REF_BASE|PREFIX|QUARANTINE_PATH)$/i.test(key)) delete clean[key];
  }
  const query = withLongPaths({
    // With forward slashes on every system: from another spelling `git init` makes a store without a work tree.
    ...clean, ...quietHostedTrace, GIT_DIR: dir.split(path.sep).join('/'),
    GIT_ALLOW_PROTOCOL: protocol, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never', HB_NO_QUESTIONS: '1',
  });
  const env = { ...query };
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(PARAMETERS|COUNT|(KEY|VALUE)_\d+)$/i.test(key)) delete env[key];
  }
  const settings = [
    ['core.hooksPath', path.join(dir, 'no-hooks')], ['core.logAllRefUpdates', 'false'],
    ['credential.interactive', 'false'], ['http.followRedirects', 'false'],
    // Git tidies the store itself once in a while, and is done before the fetch is.
    ['gc.autoDetach', 'false'], ['maintenance.autoDetach', 'false'],
    ...(address ? [[`remote.${REMOTE}.url`, address]] : []),
  ];
  const longPaths = inherited(query);
  if (longPaths !== undefined) settings.push(['core.longpaths', longPaths]);
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(settings.length);
  return { query, env };
}

// GIT_ALLOW_PROTOCOL overrides Git's policy. Check it first, then restrict even rewritten URLs to one protocol.
function allowed(protocol, config, env) {
  const policies = new Map(config.split('\0').filter(Boolean).map(entry => {
    const split = entry.indexOf('\n');
    if (split < 0) throw new Error('Invalid Git policy');
    return [entry.slice(0, split), entry.slice(split + 1).toLowerCase()];
  }));
  const policy = policies.get(`protocol.${protocol}.allow`) ?? policies.get('protocol.allow')
    ?? (protocol === 'file' ? 'user' : 'always');
  return policy === 'always' || (policy === 'user' && /^(1|true|yes|on)$/i.test(env.GIT_PROTOCOL_FROM_USER ?? '1'));
}

async function git(args, { cwd, env, input = '' }) {
  const cmd = remoteGit(args, env, cwd);
  const child = spawn(cmd.command, cmd.args, { cwd, env: cmd.env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const parts = [];
  child.stdout.on('data', (part) => parts.push(part));
  child.stdin.on('error', () => {}).end(input);
  const [code] = await once(child, 'close');
  if (args[0] === 'config' && code === 1) return ''; // No matching policy.
  if (code !== 0) throw new Error('Git failed');
  return Buffer.concat(parts);
}

// A reading that was stopped leaves Git's lock files, and nobody else would remove them.
const LOCKED_MS = 20 * 60000;
function dropOldLocks(store) {
  for (const name of ['shallow', 'config', 'HEAD', 'packed-refs', LEDGER, CODE]) {
    const lock = path.join(store, `${name}.lock`);
    try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCKED_MS) fs.rmSync(lock); } catch { /* none, or in use */ }
  }
}

// Every failure says one of these sentences alone, as Git's own words can hold the address.
const said = async (failure, work) => { try { return await work(); } catch (e) { throw e?.plain ? e : Object.assign(new Error(failure), { plain: true }); } };

// The Git calls of one store: `ask` reads the store alone, `fetch` and `list` ask the address.
function storeGit({ dir, address }, { env = process.env, run = git }) {
  const store = path.join(dir, '.git'), protocol = transport(address);
  const { query, env: isolated } = environments(env, protocol, store, address);
  const { env: local } = environments(env, protocol, store);
  const bytes = (args, input) => run(args, { cwd: dir, env: local, input }), ask = async (...of) => String(await bytes(...of));
  return {
    store, ask, bytes, protocol, query,
    list: async () => String(await run(['ls-remote', '--symref', REMOTE, 'HEAD', `refs/heads/${BRANCH}`], { cwd: dir, env: isolated })),
    // Files asked for by name (`input`) are asked for without telling what is here: the other side takes a commit it hears
    // of for one with all its files, and would send none.
    fetch: (flags, refs, input) => run(['fetch', '--quiet', '--no-tags', '--no-prune-tags', '--no-recurse-submodules',
      '--no-write-fetch-head', '--refmap=', ...flags, REMOTE, ...refs], { cwd: dir, env: input ? withConfigEntry(isolated, 'fetch.negotiationAlgorithm', 'noop') : isolated, input }),
    has: (ref) => ask(['rev-parse', '--quiet', '--verify', `${ref}^{commit}`]).then((out) => out.trim() || null, () => null),
  };
}

// Brings the newest backlog revision into the store of `project` ({ dir, address }), alone and first, as every page but
// Documents needs only that. Answers { ledger, code }, `code` being the commit of the default branch, or null in a
// repository that holds no code. The first fetch brings that one revision, a later one what came after it.
export async function fetchBacklog(project, options = {}) {
  const { env = process.env, run = git } = options, { dir } = project;
  const { store, protocol, query, list, fetch, has } = storeGit(project, options);
  const refusal = 'Git transport policy forbids this backlog fetch.';
  if (env.GIT_ALLOW_PROTOCOL !== undefined && !env.GIT_ALLOW_PROTOCOL.split(':').includes(protocol)) throw new Error(refusal);
  await said('The private folder for this backlog could not be prepared.', async () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    dropOldLocks(store);
    if (!hasStore(dir)) await run(['init', '--quiet', '--template='], { cwd: dir, env: query });
  });
  await said(refusal, async () => {
    const config = String(await run(['config', '--null', '--get-regexp', `^protocol(\\.${protocol})?\\.allow$`], { cwd: dir, env: query }));
    if (!allowed(protocol, config, query)) throw new Error();
  });
  return said('Git could not fetch the backlog. Check the access to the repository, and sign in through Git in a terminal.', async () => {
    const listed = await list(), of = (name) => new RegExp(`^([0-9a-f]{40,64})\t${name}$`, 'm').exec(listed)?.[1] ?? null;
    const ledger = of(`refs/heads/${BRANCH}`), code = of('HEAD');
    if (!ledger) throw Object.assign(new Error('Git could not fetch the backlog: the repository has no hb/backlog branch.'), { plain: true });
    const known = await has(LEDGER);
    // Never filtered: without --no-filter Git would repeat the filter of the documents here.
    if (known !== ledger) await fetch(['--no-filter', ...(known ? [] : ['--depth=1'])], [`+refs/heads/${BRANCH}:${LEDGER}`]);
    recordFetch(store, null);
    // The default branch of a repository without code can be the backlog itself.
    return { ledger: await has(LEDGER), code: code === ledger || new RegExp(`^ref: refs/heads/${BRANCH}\tHEAD$`, 'm').test(listed) ? null : code };
  });
}

// Brings what the pages show beside the tasks: the runs the backlog recorded, then the documents of the default branch at
// `code`. Of the code only its list of files comes along. Answers for each of the two why it is not there, or null.
export async function fetchBeside(project, code, options = {}) {
  const { ask, bytes, fetch, has } = storeGit(project, options), { dir } = project;
  const failure = (words, work) => said(words, work).then(() => null, (e) => e.message);
  const runs = await failure(UNREAD.runs, () => writeRecordedRuns(dir, bytes, LEDGER));
  if (!code || await has('HEAD') === code) return { runs, documents: null };
  const documents = await failure(UNREAD.documents, async () => {
    await fetch(['--depth=1', '--filter=blob:none'], [`+HEAD:${CODE}`]);
    const at = await has(CODE), wanted = wantedDocuments(await ask(['ls-tree', '-r', '-z', at]));
    const held = await ask(['cat-file', '--batch-check=%(objectname) %(objecttype)'], `${wanted.join('\n')}\n`);
    const missing = held.split('\n').filter((line) => line.endsWith(' missing')).map((line) => line.split(' ')[0]);
    if (missing.length) await fetch(['--depth=1', '--filter=blob:none', '--stdin'], [], `${missing.join('\n')}\n`);
    await ask(['update-ref', '--no-deref', 'HEAD', at]);
  });
  return { runs, documents };
}
