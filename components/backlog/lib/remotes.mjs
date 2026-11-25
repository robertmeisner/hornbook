import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commonDir } from './cache.mjs';
import { manifestName } from './names.mjs';

const refuse = (why) => new Error(`workflowRemote routing refused: ${why}`);
const hash = (value) => createHash('sha256').update(value).digest('hex');
export const quietRouteTrace = { GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' };
export const quietHostedTrace = { ...quietRouteTrace, GIT_TRACE: '0', GIT_TRACE_CURL: '0', GIT_CURL_VERBOSE: undefined };
const real = (dir) => { try { return fs.realpathSync(dir); } catch { return null; } };
const gitContext = { GIT_DIR: undefined, GIT_COMMON_DIR: undefined, GIT_WORK_TREE: undefined };

export function guardWorkflowGitContext(env) {
  const override = Object.keys(gitContext).find((key) => env[key] !== undefined);
  if (override) throw refuse(`unset ${override} and select the project checkout directly`);
}

function* parents(dir) {
  while (path.dirname(dir) !== dir) {
    dir = path.dirname(dir);
    yield dir;
  }
}

// Linked worktrees share the primary checkout's manifest. Their own manifest can be part of a proposed change.
export function workflowConfig(project, git) {
  const options = { allowFail: true, env: { ...quietRouteTrace, ...gitContext } };
  const dir = real(project) ?? path.resolve(project);
  if ([dir, ...parents(dir)].some((candidate) => fs.existsSync(path.join(candidate, '.git')))) {
    // A .git entry alone does not identify a worktree. Git can skip an empty intermediate directory.
    const top = git(dir, ['rev-parse', '--show-toplevel'], { ...options, raw: true });
    const checkout = top.ok && real(top.out.replace(/\r?\n$/, ''));
    if (!checkout || !commonDir(checkout)) throw refuse('the checkout root could not be identified');
    const gitCommonDir = (cwd) => {
      const result = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { ...options, raw: true });
      return result.ok && real(result.out.replace(/\r?\n$/, ''));
    };
    const invokedCommon = gitCommonDir(dir);
    const checkoutCommon = gitCommonDir(checkout);
    if (!invokedCommon || !checkoutCommon) throw refuse('the common Git directory could not be identified');
    if (invokedCommon !== checkoutCommon) {
      throw refuse(`the checkout root belongs to a different Git repository (invocation: ${JSON.stringify(invokedCommon)}, checkout: ${JSON.stringify(checkoutCommon)})`);
    }
    project = checkout;
  }
  let primary = project;
  const common = commonDir(project);
  if (common && !fs.statSync(path.join(project, '.git')).isDirectory()) {
    const local = git(project, ['rev-parse', '--absolute-git-dir'], options);
    if (!local.ok) throw refuse('the checkout Git directory could not be identified');
    // A primary checkout can have a .git pointer too. Git may list its data directory as the main worktree.
    const shared = real(common);
    if (!shared) throw refuse('the common Git directory could not be identified');
    if (real(local.out) !== shared) {
      const worktrees = git(project, ['worktree', 'list', '--porcelain', '-z'], options);
      const first = worktrees.out.split('\0');
      let root = first[0]?.startsWith('worktree ') && first[0].slice(9);
      const unidentified = () => refuse('the primary checkout could not be identified; run from the primary checkout');
      if (!worktrees.ok || !root || first[1] === 'bare') throw unidentified();
      if (real(root) === shared) {
        const pointsToPrimary = (dir) => {
          if (real(commonDir(dir)) !== shared) return false;
          const pointer = git(dir, ['rev-parse', '--absolute-git-dir'], options);
          return pointer.ok && real(pointer.out) === shared;
        };
        // A separate Git directory has no backlink to its primary checkout.
        const configured = git(project, ['config', '--file', path.join(shared, 'config'), '--no-includes', '--null', '--get-all', 'core.worktree'], { ...options, raw: true });
        if (configured.ok) {
          const [worktree, end, ...extra] = configured.out.split('\0');
          if (!worktree || end !== '' || extra.length) throw unidentified();
          root = path.resolve(shared, worktree);
          if (!pointsToPrimary(root)) throw unidentified();
        } else {
          if (configured.status !== 1 || configured.err) throw unidentified();
          // An enclosing checkout or the parent of a registered ledger can have a direct pointer to the common Git directory.
          const ledgerParents = worktrees.out.split('\0\0').flatMap((record) => {
            const [entry, ...fields] = record.split('\0');
            if (!entry.startsWith('worktree ') || fields.includes('prunable') || fields.some((field) => field.startsWith('prunable '))) return [];
            const checkout = entry.slice(9);
            if (path.basename(checkout) !== 'backlog' || !fields.some((field) => /^branch refs\/heads\/hb\/(?:backlog|ledger\/[a-f0-9]{64})$/.test(field))) return [];
            return [path.dirname(checkout)];
          });
          const candidates = [...new Set([...parents(project), ...parents(shared), ...ledgerParents].map(real))]
            .filter((dir) => dir && pointsToPrimary(dir));
          if (candidates.length !== 1) throw unidentified();
          [root] = candidates;
        }
      }
      if (real(commonDir(root)) !== shared) throw unidentified();
      primary = root;
    }
  }
  const file = path.join(primary, manifestName(primary));
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return { primary, checkout: project, alias: 'origin' }; throw refuse('the primary project manifest could not be read as JSON'); }
  const alias = Object.hasOwn(manifest ?? {}, 'workflowRemote') ? manifest.workflowRemote : 'origin';
  if (typeof alias !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(alias)) throw refuse('set workflowRemote to a configured Git remote alias');
  return { primary, checkout: project, alias };
}

export function guardWorkflowRemote(alias, command, supported = false) {
  if (alias !== 'origin' && !supported) throw refuse(`hb ${command} is unavailable while private workflow routing is staged (DH-1076)`);
}

export const originRoute = {
  alias: 'origin',
  ref: (branch) => `refs/remotes/origin/${branch}`,
  branch: 'hb/backlog',
  detail: (text) => text.trim(),
  run: (git, cwd, args, refs, env) => git(cwd, [...args, 'origin', ...refs], { allowFail: true, env }),
};

export const workflowRef = (model, branch) => (model.route ?? originRoute).ref(branch);

function endpoint(cwd, url, git) {
  if (!url || /[\r\n\0]/.test(url) || url.includes('::') && !url.includes('://')) throw refuse('a Git endpoint is ambiguous or unsupported');
  const scp = !url.includes('://') && !path.isAbsolute(url) && /^(?:([^@/:]+)@)?([^/:]+):(.+)$/.exec(url);
  if (scp || (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^file:\/\//i.test(url))) {
    let host, repo, identity, sshPath;
    if (scp) {
      const [, user = '', name, location] = scp;
      host = name.toLowerCase();
      repo = location;
      sshPath = repo;
      identity = ['scp', user, host, repo].join('\0');
    } else {
      let parsed;
      try { parsed = new URL(url); } catch { throw refuse('a hosted Git endpoint is invalid'); }
      if (!['https:', 'http:', 'ssh:', 'git:'].includes(parsed.protocol) || !parsed.hostname || parsed.hash || parsed.search) throw refuse('a hosted Git endpoint is ambiguous or unsupported');
      host = parsed.hostname;
      repo = parsed.pathname;
      // URL parsing can collapse dot segments which Git still passes to the SSH server.
      if (parsed.protocol === 'ssh:') sshPath = url.slice(url.indexOf('://') + 3).replace(/^[^/]*/, '');
      identity = [parsed.protocol, host, parsed.port, parsed.protocol === 'ssh:' ? parsed.username : '', repo].join('\0');
    }
    try {
      repo = decodeURIComponent(repo);
      if (sshPath !== undefined) sshPath = decodeURIComponent(sshPath);
    } catch { throw refuse('a hosted Git endpoint has an invalid path'); }
    if (sshPath?.split(/[\\/]/).some((part) => part === '.' || part === '..')) throw refuse('an SSH Git endpoint has an ambiguous path');
    const repository = path.posix.normalize(`/${repo}`).replace(/\/$/, '').replace(/\.git$/i, '');
    return { identity, repository: `${host.replace(/\.$/, '')}${repository}`, url, hosted: true };
  }
  try {
    // Git file transports differ in their handling of URL escaping. Accept a literal local path or an unescaped file URL.
    if (url.startsWith('~') || url.split(/[\\/]/).includes('..') || (/^file:\/\//i.test(url) && /[%?#]/.test(url))) throw new Error();
    const local = fs.realpathSync(/^file:\/\//i.test(url) ? fileURLToPath(url) : path.resolve(cwd, url));
    // A worktree path and its .git directory address the same repository.
    const gitdir = fs.realpathSync(commonDir(local) ?? local);
    const stat = fs.statSync(gitdir, { bigint: true });
    // A directory alone is insufficient: the transport can also try a sibling with a .git suffix.
    if (!stat.isDirectory() || !git(cwd, ['--git-dir', gitdir, 'rev-parse', '--git-dir'], { allowFail: true }).ok) throw new Error();
    const identity = `local:${stat.dev}:${stat.ino}`;
    return { identity, repository: identity, url: gitdir };
  } catch { throw refuse('a local Git endpoint could not be resolved to a Git repository'); }
}

function configured(cwd, alias, git, resolve) {
  const config = git(cwd, ['config', '--null', '--get-regexp', `^remote\\.${alias.replaceAll('.', '\\.')}\\.(url|pushurl|vcs|uploadpack|receivepack)$`], { allowFail: true, raw: true });
  if (!config.ok) throw refuse(`configure the ${alias} remote with readable fetch and push destinations`);
  const entries = config.out.split('\0').filter(Boolean).map((line) => {
    const i = line.indexOf('\n');
    return [line.slice(0, i).split('.').at(-1), line.slice(i + 1)];
  });
  if (entries.some(([key, value]) => !['url', 'pushurl'].includes(key) || !value || /[\r\n]/.test(value))) {
    throw refuse(`${alias} has ambiguous URLs or custom Git pack commands`);
  }
  const count = (kind) => entries.filter(([key]) => key === kind).length;
  const urls = (push) => {
    const res = git(cwd, ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), alias], { allowFail: true, raw: true });
    if (!res.ok || !res.out) throw refuse(`configure the ${alias} remote with readable fetch and push destinations`);
    const values = res.out.replace(/\n$/, '').split('\n');
    if (values.length > ((push && count('pushurl')) || count('url'))) throw refuse(`${alias} has ambiguous rewritten Git URLs`);
    return values.map(resolve);
  };
  return { fetch: urls(false), push: urls(true) };
}

export function resolveWorkflowRoute(project, { primary, alias }, git) {
  if (alias === 'origin') return originRoute;
  const routeGit = (cwd, args, options) => git(cwd, args, { ...options, env: { ...quietRouteTrace, ...options?.env } });
  const verify = (cwd) => {
    const endpoints = new Map();
    const resolve = (url) => {
      if (!endpoints.has(url)) endpoints.set(url, endpoint(cwd, url, routeGit));
      return endpoints.get(url);
    };
    const { fetch, push } = configured(cwd, alias, routeGit, resolve);
    if (fetch.length !== 1 || push.length !== 1 || fetch[0].identity !== push[0].identity) throw refuse(`${alias} must have one fetch and one push destination for the same repository`);
    const origin = configured(cwd, 'origin', routeGit, resolve);
    if ([...origin.fetch, ...origin.push].some((other) => other.repository === fetch[0].repository
      || (other.hosted && fetch[0].hosted && other.repository.toLowerCase() === fetch[0].repository.toLowerCase()))) {
      throw refuse(`${alias} must be distinct from origin's fetch and push destinations`);
    }
    return { fetch: fetch[0], push: push[0] };
  };
  const expected = verify(primary).fetch;
  const check = (cwd) => {
    const actual = verify(cwd);
    if (actual.fetch.identity !== expected.identity) throw refuse(`${alias} resolves to a different repository in this Git invocation`);
    return actual;
  };
  if (project !== primary) check(project);
  const key = hash(`${alias}\0${expected.identity}`);
  const prefix = `refs/hb/workflow/${key}`;
  return {
    alias, key, primary, prefix,
    ref: (branch) => `${prefix}/${branch}`,
    branch: `hb/ledger/${key}`,
    detail: () => `Git did not complete the request to ${alias}; check its access and repository hooks`,
    matchesReadOnly: (cwd, value) => {
      try { return endpoint(cwd, value, routeGit).repository === expected.repository; } catch { return false; }
    },
    run(_git, cwd, args, refs) {
      const actual = check(cwd);
      const selected = args[0] === 'push' ? actual.push : actual.fetch;
      // A one-use alias and explicit pushurl make Git's rewrite a single substitution. A change to the configured
      // remote after validation cannot change this command's destination, and pushInsteadOf never applies to it.
      const alias = `hb-bound-${randomBytes(16).toString('hex')}`;
      const token = `${alias}:`;
      // Supply the destination via the environment so credentials stay out of argv and diagnostics.
      const settings = [
        [`url.${selected.url}.insteadOf`, token],
        [`remote.${alias}.url`, token],
        [`remote.${alias}.pushurl`, token],
        [`remote.${alias}.fetch`, `+refs/heads/*:${prefix}/*`],
      ];
      if (selected.hosted && /^https?:/i.test(selected.url)) {
        settings.push(['http.followRedirects', 'false'], [`http.${selected.url}.followRedirects`, 'false']);
      }
      try {
        const isolated = args[0] === 'push' ? ['--recurse-submodules=no', '--no-follow-tags']
          : args[0] === 'fetch' ? ['--recurse-submodules=no', '--no-tags', '--no-prune-tags'] : [];
        const env = selected.hosted ? quietHostedTrace : undefined;
        return routeGit(cwd, [...args, ...isolated, alias, ...refs], { allowFail: true, config: settings, env });
      } catch { throw refuse(`Git could not run the bound request to ${this.alias}`); }
    },
  };
}
