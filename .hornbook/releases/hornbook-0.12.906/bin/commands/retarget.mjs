import fs from 'node:fs';
import path from 'node:path';
import { commonDir, isId } from '../lib/cache.mjs';
import { parseTask, setField, sha256, taskVersion } from '../lib/format.mjs';
import { expectedChildren, parallelSettings, pathHolders, runRows } from '../lib/groom.mjs';
import { checkMergeSuffix, landers } from '../lib/landing-gap.mjs';
import { BRANCH, fetchLedger, git } from '../lib/ledger.mjs';
import { MANIFEST_NAMES, statePath } from '../lib/names.mjs';
import { readRunJournal } from '../lib/run-journal.mjs';
import { lastGroomSplit } from '../lib/split.mjs';
import { countedReceipts, liveBranch, makeActor, takenBack, versionContinues } from '../lib/state.mjs';
import { ownershipOverlap } from './editing.mjs';
import { assertTaskTarget, call, decides, LEDGER_COMMIT, listedHeads, load, newReceipt, out, print, remoteGit, task, write } from '../task.mjs';

// Follow the handoff from reservation to attempt to named run without settling any of them.
function activity(ids) {
  const dir = path.join(commonDir(call.project), 'hb');
  const busy = new Map(ids.map(id => [id, []]));
  for (const [id, reasons] of busy) {
    const key = id.replace(/[^\w.-]/g, '_');
    try {
      if (fs.lstatSync(path.join(dir, `start-${key}.lock`), { throwIfNoEntry: false }))
        reasons.push('launch reserved');
      const file = path.join(dir, `launch-${key}.json`);
      const attempt = JSON.parse(fs.readFileSync(file, 'utf8'));
      reasons.push(attempt?.task === id && attempt.workflow ? `pending launch ${attempt.workflow}` : 'unknown launch state');
    } catch (e) {
      if (e.code !== 'ENOENT') reasons.push('unknown launch state');
    }
  }
  // The host writes the named run in the checkout that launched it. The first entry
  // can be a bare repository or separate Git directory, so use the resolved primary.
  const { out } = git(call.project, ['worktree', 'list', '--porcelain', '-z'], { raw: true });
  if (!out.startsWith('worktree ') || !out.endsWith('\0\0')) throw new Error('unknown worktree list');
  const projects = new Set([call.primary]);
  for (const record of out.split('\0\0').slice(1, -1)) {
    const root = /^worktree ([^\0]+)/.exec(record)?.[1];
    if (!root || !path.isAbsolute(root) || root.includes('\uFFFD')) throw new Error('unknown worktree journal location');
    projects.add(path.normalize(root));
  }
  for (const project of projects) journalActivity(readRunJournal(project), busy);
  return busy;
}

function journalActivity(rows, busy) {
  for (const row of rows) {
    const id = row.deliveryLaunch?.task ?? row.task;
    if (busy.has(id) && !row.deliveryLaunch && !(typeof row.run === 'string' && row.run))
      busy.get(id).push('unknown run state');
  }
  const { runs, intents } = runRows(rows);
  for (const id of intents.values()) busy.get(id)?.push('pending delivery launch');
  for (const [run, state] of runs) {
    if (state.started && !state.ended) busy.get(state.task)?.push(`run ${run} ${state.paused ? 'paused' : 'unfinished'}`);
  }
}

const local = args => git(call.project, args, { raw: true, allowFail: true, env: { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } });
const taskRef = id => `refs/heads/hb/task/${id}`;

// As for a groom split, a released task can still have work of its own.
function unfinished(heads, id, from, derived) {
  const head = heads.get(taskRef(id));
  if (!head) return derived.inputs.taskBranch ? 'unknown task branch head' : null;
  const base = derived.batchBaseline ?? heads.get('refs/heads/' + from);
  if (head === base) return null;
  const comparison = base && local(['merge-base', '--is-ancestor', head, base]);
  if (comparison?.ok) return null;
  return comparison?.status === 1 ? 'unfinished task branch commits' : 'unknown task branch history';
}

// A destination outside the usual ledger fetch
// may need its objects, but no tracking ref or FETCH_HEAD needs to move.
function destination(branch, heads) {
  const ref = 'refs/heads/' + branch;
  const unknown = { error: `unknown destination evidence for ${call.route.alias}/${branch}` };
  const tip = heads.get(ref);
  if (!tip) return unknown;
  if (!local(['cat-file', '-e', tip]).ok &&
      !remoteGit(['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', '--recurse-submodules=no'], [ref]).ok) return { tip, ...unknown };
  const files = local(['ls-tree', '--name-only', tip, '--', ...MANIFEST_NAMES]);
  const name = MANIFEST_NAMES.find(n => files.out.split('\n').includes(n));
  if (!files.ok || !name) return { tip, ...unknown };
  const shown = local(['show', `${tip}:${name}`]);
  if (!shown.ok) return { tip, ...unknown };
  let integration;
  try { integration = JSON.parse(shown.out).integration; } catch { return { tip, ...unknown }; }
  const suffix = checkMergeSuffix(integration?.mergeMessageSuffix);
  if (!suffix.ok) return { tip, error: suffix.reason };
  // Match protectedTarget in src/integrate.mjs on the same manifest as the landing list.
  const list = integration?.protected;
  if (list !== undefined) {
    if (!Array.isArray(list) || list.some(b => typeof b !== 'string' || !b || /[*?[\]]/.test(b)))
      return { tip, error: 'malformed integration.protected' };
    if (list.some(b => b.replace(/^refs\/heads\//, '') === branch)) return { tip, error: `${branch} is protected` };
  }
  return { tip, actors: landers(shown.out, branch) };
}

function plan(model, { _: ids, from, to, expectLedger }) {
  if (model.commit !== expectLedger) throw new Error('stale ledger, preview again with the current revision');
  if (model.hbError) throw new Error(model.hbError);
  if (model.taskErrors.length) throw new Error(model.taskErrors.join('\n'));
  const cards = ids.map(id => task(model, id));
  const holders = pathHolders(model), { exclusive } = parallelSettings(model.hb);
  const remote = remoteGit(['ls-remote', '--heads'], ['refs/heads/' + from, 'refs/heads/' + to, ...ids.map(taskRef)]);
  const heads = remote.ok ? listedHeads(remote.out) : new Map();
  const dest = destination(to, heads);
  const busy = activity(ids);
  const runsFile = statePath(call.primary, 'runs.jsonl');
  let journal;
  const read = () => (journal ??= fs.readFileSync(runsFile, 'utf8'));
  const tasks = cards.map(card => {
    const { id, version, meta } = card;
    const { baseline, integration, dependencies = [] } = meta;
    const derived = model.derived(id);
    const { stage, roles, condition, paused, startHold, groomHold } = derived;
    const effective = liveBranch(model.hb, integration);
    const claim = model.lease(id);
    const runs = busy.get(id);
    const reasons = [];
    if (effective !== integration) reasons.push(`retired target ${integration}`);
    else if (integration === to) reasons.push('already targeted');
    else if (integration !== from) reasons.push('different source');
    if (model.children.has(id) || expectedChildren(card) ||
        lastGroomSplit(countedReceipts(model, id).valid, id, version, runsFile, read)) reasons.push('parent');
    if (!['IDEA', 'REFINING', 'READY'].includes(stage)) reasons.push(stage);
    if (groomHold) reasons.push(`groom-hold ${groomHold.reason}`);
    if (startHold) reasons.push(`start-hold ${startHold.reason}`);
    if (condition === 'PAUSED') reasons.push(`paused ${paused?.reason ?? ''}`.trim());
    if (claim) reasons.push(`claimed by ${claim.actor}${claim.expired ? ' (expired)' : ''}`);
    reasons.push(...runs);
    if (!reasons.length && remote.ok) {
      const work = unfinished(heads, id, from, derived);
      if (work) reasons.push(work);
    }
    const conflicts = holders.filter(h => h.id !== id).flatMap(h => {
      const overlap = ownershipOverlap(meta.paths ?? [], h.paths, exclusive);
      return overlap.blocking.length || overlap.shared.length ? [{ task: h.id, ...overlap }] : [];
    });
    const move = !reasons.length;
    const nextStage = move && stage === 'READY' ? 'REFINING' : stage;
    const proposed = move ? { baseline: baseline === from ? to : baseline, integration: to } : null;
    const leads = move ? [...roles.coordinator.actors, ...roles.po.actors] : [];
    const lander = dest.actors?.find(a => !a.startsWith('pool:') && leads.includes(a));
    let blocker = null;
    if (move) {
      if (liveBranch(model.hb, to) !== to) blocker = 'retired destination';
      else if (!lander) blocker = dest.error ?? 'no eligible lander';
    }
    const reason = move ? (stage === 'IDEA' ? 'await selection' : 'fresh review and PO approval required') : reasons.join(', ');
    return { id, version, stage, stored: { baseline, integration }, effective, proposed, nextStage, move, reason,
      dependencies, conflicts, claim, runs, groomHold, startHold, paused, lander, blocker };
  });
  const report = { ledger: model.commit, from, to, remote: call.route.alias, destinationTip: dest.tip ?? null, tasks };
  return { ...report, digest: sha256(JSON.stringify(report)) };
}

function describe(report) {
  const lines = report.tasks.map(t => {
    const fields = p => `baseline=${p.baseline} integration=${p.integration}`;
    return [t.id, t.version, t.stage, fields(t.stored), `effective=${t.effective}`,
      t.move ? `move -> ${fields(t.proposed)} ${t.nextStage}` : 'skip', t.reason, t.blocker,
      t.lander && `lander=${t.lander}`, t.dependencies.length && `depends on ${t.dependencies.join(',')}`,
      t.conflicts.length && `conflicts=${JSON.stringify(t.conflicts)}`].filter(Boolean).join(' ');
  });
  return [`Ledger ${report.ledger}  ${report.from} -> ${report.remote}/${report.to} ${report.destinationTip ?? 'unknown'}`,
    ...lines, `Digest ${report.digest}`, report.commit && `Committed ${report.commit}`].filter(Boolean).join('\n');
}

function changesFor(model, row, actor, reason) {
  const { id, stage, proposed, stored } = row;
  decides(model, id, actor, ['po'], 'change the scope of');
  const card = task(model, id);
  let text = setField(card.raw, 'integration', proposed.integration);
  if (stored.baseline !== proposed.baseline) text = setField(text, 'baseline', proposed.baseline);
  const draft = { taskVersion: taskVersion(parseTask(text)) };
  const changes = [[card.file, text]];
  if (stage === 'IDEA') Object.assign(draft, { filed: true, reason });
  else {
    changes.push(newReceipt('scope-change', id, { reason, regrill: true }, actor, 'po'));
    // A regrill leaves lane selections intact, even when a return move restores an old version.
    const lane = countedReceipts(model, id).valid.findLast(r => r.type === 'fast-lane' && versionContinues(model, id, r.taskVersion, draft.taskVersion));
    if (lane?.attestation === 'observable')
      changes.push(newReceipt('fast-lane', id, { taskVersion: draft.taskVersion, attestation: 'full' }, actor, 'po'));
  }
  changes.push(newReceipt('draft', id, draft, actor, 'drafter'));
  return changes;
}

export default {
  retarget(opts) {
    const { _: ids, from, to, confirm, reason } = opts;
    if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !id || /[*?[\]]/.test(id)))
      throw new Error('select distinct task IDs explicitly');
    if (!opts.as || !isId(opts.expectLedger) || opts.ref !== undefined || opts.noFetch || opts.now !== undefined || opts.out !== undefined)
      throw new Error('use --as ACTOR and --expect-ledger with the full current ledger commit from hb task list --json');
    for (const branch of [from, to]) {
      assertTaskTarget('retarget', 'integration', branch);
      if (branch.startsWith('refs/') || branch === 'HEAD') throw new Error('use a short branch name');
    }
    if (from === to) throw new Error('choose different source and destination branches');
    if (call.manifestError) throw call.manifestError;
    const actor = makeActor(opts, call.env);
    if (confirm === undefined) {
      if (reason !== undefined) throw new Error('--reason requires --confirm');
      const model = load({ [LEDGER_COMMIT]: fetchLedger(call.project, call.route) });
      return print(opts, plan(model, opts), describe);
    }
    if (!reason?.trim()) throw new Error('confirmation needs --reason');
    const checked = model => {
      const report = plan(model, opts);
      if (report.digest !== confirm) {
        const skipped = report.tasks.filter(t => !t.move || t.blocker).map(t => `${t.id} ${t.blocker || t.reason}`);
        throw new Error(['stale plan, preview again', ...skipped].join('; '));
      }
      for (const row of report.tasks) if (row.blocker) throw new Error(`${row.id} ${row.blocker}, preview again`);
      return report;
    };
    let report, owed = [];
    const result = write(opts, actor, model => {
      report = checked(model);
      const moves = report.tasks.filter(t => t.move);
      if (!moves.length) return null;
      owed = moves.map(({ id }) => [id, model.derived(id).open.owed]);
      return {
        message: `Retarget ${moves.map(t => t.id).join(', ')} from ${from} to ${to}`,
        changes: moves.flatMap(row => changesFor(model, row, actor, reason)),
        leases: call.route.key ? [] : [`refs/heads/${BRANCH}:${model.commit}`],
        check(after) {
          for (const row of moves) if (after.derived(row.id).stage !== row.nextStage) throw new Error(`unexpected stage for ${row.id}`);
        },
        beforeSend: () => checked(model),
      };
    });
    if (!result.unchanged) report.commit = result.commit;
    print(opts, report, describe);
    for (const [id, was] of owed) out('stderr', takenBack(id, was, result.after));
  },
};
