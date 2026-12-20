import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../lib/format.mjs';
import { BRANCH, configEnv, git, gitEnv, setGitEnv, staleRefs } from '../lib/ledger.mjs';
import { compare } from '../lib/rejoin.mjs';
import { makeActor } from '../lib/state.mjs';
import { verifyHistory } from './setup.mjs';
import { call, checksNoneDeclaration, checksNoneRefusal, coordinatorFor, roleFor, LEDGER_COMMIT, listedHeads, load, print, routeRef, write } from '../task.mjs';

// GIT_ALLOW_PROTOCOL overrides Git's config, so check the existing file policy first.
function fileAllowed(env) {
  if (env.GIT_ALLOW_PROTOCOL !== undefined && !env.GIT_ALLOW_PROTOCOL.split(':').includes('file')) return false;
  for (const key of ['protocol.file.allow', 'protocol.allow']) {
    const policy = git(call.project, ['config', '--get', key], { allowFail: true, raw: true });
    if (policy.status === 1) continue;
    if (!policy.ok) return false;
    const value = policy.out.replace(/\r?\n$/, '').toLowerCase();
    if (value !== 'user') return value === 'always';
    break;
  }
  return /^(1|true|yes|on)$/i.test(env.GIT_PROTOCOL_FROM_USER ?? '1');
}

function local(alias, push = false) {
  if (!/^[\w][\w.-]*$/.test(alias ?? '')) throw new Error('name both trusted private remotes');
  const result = git(call.project, ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), alias], { allowFail: true });
  if (!result.ok || !path.isAbsolute(result.out) || result.out.includes('\n') || !fs.existsSync(result.out))
    throw new Error(`${alias} must name one absolute local private repository`);
  return fs.realpathSync(result.out);
}

function pins(opts, fetch = false) {
  const { trustedSource, trustedDestination, integration: branch } = opts;
  const from = local(trustedSource), to = local(trustedDestination);
  if (from === to || (call.route.key && trustedSource === 'origin') || trustedDestination !== call.route.alias || local(trustedDestination, true) !== to)
    throw new Error('use distinct private copies and the configured shared workflow destination');
  const read = dir => {
    // Git rewrites a URL once. Bind a fresh token so the real path cannot be rewritten again.
    const token = `hb-local-${randomUUID()}:`;
    const options = { allowFail: true, config: [[`url.${dir}.insteadOf`, token]] };
    const refs = [BRANCH, branch, 'hb/task/*'].map(b => `refs/heads/${b}`);
    const result = git(call.project, ['ls-remote', '--heads', token, ...refs], options);
    const heads = listedHeads(result.out);
    const ledger = heads.get(refs[0]), integration = heads.get(refs[1]);
    if (!result.ok || !ledger || !integration) throw new Error('cannot pin both ledgers and integration branches');
    const tasks = [...heads].filter(([ref]) => ref.startsWith('refs/heads/hb/task/'));
    if (fetch) {
      const specs = dir === from ? refs.slice(0, 2).concat(tasks.map(([ref]) => ref))
        : [refs[0], `+${refs[1]}:${routeRef(branch)}`];
      const got = git(call.project, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', token, ...specs], options);
      if (!got.ok) throw new Error('cannot fetch pinned local history');
      staleRefs(call.project);
    }
    return { ledger, integration, tasks };
  };
  const src = read(from), dst = read(to);
  return { source: src.ledger, destination: dst.ledger, branch, sourceIntegration: src.integration, integration: dst.integration,
    trustedSource, trustedDestination, identity: sha256(JSON.stringify([from, to])), sourceTasks: src.tasks, sharedTasks: dst.tasks };
}

export default {
  rejoin(opts) {
    if (!opts.as || opts.out || opts.noFetch || opts.ref || opts.now || opts._.length || (opts.dryRun && opts.confirm !== undefined)
      || !opts.integration || opts.integration.startsWith('hb/') || !git(call.project, ['check-ref-format', `refs/heads/${opts.integration}`], { allowFail: true }).ok)
      throw new Error('use rejoin --trusted-source REMOTE --trusted-destination REMOTE --integration BRANCH --as ACTOR [--confirm DIGEST]');
    if (call.manifestError) throw call.manifestError;
    const actor = makeActor(opts, call.env);
    const env = gitEnv();
    if (!fileAllowed(env)) throw new Error('local Git transport is disabled');
    setGitEnv(configEnv({ ...env, GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1' },
      [['fetch.recurseSubmodules', 'false'], ['push.recurseSubmodules', 'no']]));
    const pinned = pins(opts, true);
    const unchanged = () => {
      if (JSON.stringify(pins(opts)) !== JSON.stringify(pinned)) throw new Error('remote heads changed, preview again');
    };
    const ancestor = git(call.project, ['merge-base', pinned.source, pinned.destination], { allowFail: true });
    if (!ancestor.ok) throw new Error('unrelated ledger histories or missing shared history');
    const read = commit => load({ [LEDGER_COMMIT]: commit });
    const base = read(ancestor.out), source = read(pinned.source);
    source.refs = new Map(pinned.sourceTasks.map(([ref, sha]) => [routeRef(ref.slice(11)), sha]));
    source.refs.set(routeRef(pinned.branch), pinned.sourceIntegration);
    const { sourceTasks, sharedTasks, ...heads } = pinned;
    const report = {
      ...heads, taskHeadsDigest: sha256(JSON.stringify([sourceTasks, sharedTasks])), ancestor: ancestor.out,
      actor: actor.id, transfer: [], retained: [], omitted: [], blocked: [],
    };
    const preview = opts.confirm === undefined;
    const result = write({ ...opts, dryRun: preview }, actor, (shared, files) => {
      if (shared.commit !== pinned.destination || shared.refs.get(routeRef(pinned.branch)) !== pinned.integration)
        throw new Error('destination heads changed, preview again');
      for (const model of [source, shared]) {
        const { problems } = verifyHistory(model, { current: model === shared, foreign: model === source });
        if (problems.length || model.newer.length) {
          const side = model === source ? 'source' : 'destination';
          throw new Error(`invalid ledger evidence on ${side}, run hb task verify there before rejoining`);
        }
      }
      if (![...shared.tasks.values()].some(t => coordinatorFor(shared, t, actor.id))) throw new Error('shared coordinator required');
      const plan = compare(base, source, shared, files, report, (t, role, id) => roleFor(shared, t, role, id));
      const none = checksNoneDeclaration();
      if (none && [...plan.changes.values()].some(text => JSON.parse(text).type === 'verify'))
        throw new Error(checksNoneRefusal(none));
      if (report.blocked.length) {
        print(opts, report);
        throw new Error(report.blocked.join('; '));
      }
      const finalize = changes => {
        report.records = [...changes.keys()].sort();
        report.digest = sha256(JSON.stringify([report, [...changes]]));
        if (!preview && report.digest !== opts.confirm) throw new Error('invalid confirmation or changed plan, preview again');
      };
      if (!preview && !plan.changes.size) {
        finalize(plan.changes);
        unchanged();
        return null;
      }
      return { ...plan, finalize, preview: report, beforeSend: unchanged,
        message: 'Rejoin verified completions', trailers: { 'Hb-Source': pinned.source, 'Hb-Plan': opts.confirm },
        leases: call.route.key ? [] : [`refs/heads/${BRANCH}:${shared.commit}`] };
    });
    if (preview) unchanged();
    else report.commit = result.commit;
    print(opts, report);
  },
};
