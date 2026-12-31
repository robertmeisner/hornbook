import path from 'node:path';
import { guardActor } from '../bin/hb-gates.mjs';
import { checkWorkflow } from '../bin/hb-project.mjs';
import { readLedger } from '../components/backlog/lib/ledger.mjs';
import { builderIdentity } from './identity.mjs';
import { assertStoreSeparate, manifestPath } from './names.mjs';
import { withWaitingLine } from './progress.mjs';
import { readActive } from './project.mjs';
import { targetBranch } from './release-target.mjs';
import { releaseGate } from './session.mjs';
import { refuseShared } from './source-release.mjs';
import { exists, run, sha256, userHome } from './util.mjs';
import { checkLedger, ledgerInputs, neverAccepted } from './upgrade.mjs';
import { checkConversions, previewGit, readerScratch } from './upgrade-preview-git.mjs';
import { installedReader, prospectiveReader } from './upgrade-readers.mjs';

// A shallow boundary looks like a root to the receipt-order walk, but the object still names its parent.
function checkLedgerHistory(project, commit) {
  const read = (...args) => run('git', args, { cwd: project }).stdout.trimEnd();
  if (read('rev-parse', '--is-shallow-repository') === 'false') return;
  const root = read('rev-list', '--first-parent', '--max-parents=0', commit);
  const headers = read('cat-file', 'commit', root).split('\n\n', 1)[0];
  if (/^parent /m.test(headers)) throw new Error();
}

export const previewUpgrade = (project, opts = {}) => withWaitingLine(step => preview(project, opts, step));

async function preview(project, opts, step) {
  const report = { status: 'unavailable', reason: null, route: null, ledger: null, refsDigest: null, integration: null,
    active: null, candidate: null, changes: null, gaps: [] };
  const unsafe = 'unsafe or unavailable local Git configuration';
  let reason = unsafe;
  try {
    await previewGit(project, async (conversions, beforeDiff) => {
      step('reading the project and its backlog');
      reason = 'project, actor or release check refused';
      assertStoreSeparate(project, userHome());
      guardActor(project, 'upgrade', process.argv.slice(2), true);
      refuseShared(project, 'upgrade');
      const active = readActive(project);
      const builder = builderIdentity({ writeCache: false });
      if (releaseGate({ project, cmd: 'upgrade', active, opts, me: builder, writeFree: true }).refuse) throw new Error();
      reason = 'workflow route or local refs unavailable';
      const config = checkWorkflow(project, 'upgrade');
      if (config.manifestError) throw new Error();
      const snapshot = ledgerInputs(project, true, config);
      const { route, refs, commit } = snapshot;
      report.route = route.key ? 'private:' + route.key : 'origin';
      if (!refs && !exists(manifestPath(project))) throw new Error();
      if (refs) report.refsDigest = sha256(JSON.stringify([...refs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
      if (!commit) {
        report.status = 'no backlog';
        return;
      }
      report.ledger = commit;
      reason = 'ledger history unavailable or incomplete';
      checkLedgerHistory(project, commit);
      snapshot.ledger = readLedger(project, commit, null);
      reason = 'ledger integration settings unavailable or invalid';
      const settings = snapshot.ledger.files.find(([name]) => name === 'hb.json');
      const branch = targetBranch(project, route, settings ? JSON.parse(settings[2]) : null);
      if (!branch) throw new Error();
      reason = 'integration history unavailable';
      report.integration = refs.get(route.ref(branch)) ?? (route.key ? null : refs.get('refs/heads/' + branch) ?? null);
      if (!report.integration) throw new Error();
      await readerScratch(project, async scratch => {
        step('checking the two backlog readers');
        const old = path.join(scratch, 'active'), next = path.join(scratch, 'candidate');
        reason = 'active release or committed activation unavailable';
        report.active = installedReader(project, active.release, report.integration, old, active);
        reason = opts.candidate ? 'candidate release or committed activation unavailable' : 'pinned backlog reader refused';
        report.candidate = opts.candidate ? installedReader(project, opts.candidate, report.integration, next) : prospectiveReader(project, builder, next);
        reason = route.key ? 'incompatible reader or unreadable evidence on private workflow route' : 'incompatible reader or unreadable backlog evidence';
        step('comparing the tasks');
        const patches = conversions.size ? new Set() : null;
        // A reader takes a diff that did not start for missing evidence, so the first refusal is kept and stops every later diff.
        let stopped = null;
        const guarded = beforeDiff && (ranges => {
          try { if (!stopped) beforeDiff(ranges); } catch (error) { stopped = error; }
          if (stopped) throw stopped;
        });
        const comparison = await checkLedger(project, active, next, { preview: true, snapshot, activeDir: old, patches, beforeDiff: guarded })
          .catch(error => { if (!stopped) throw error; });
        if (stopped) {
          reason = unsafe;
          throw stopped;
        }
        reason = 'cannot rule out system conversion of a compared patch';
        step('checking the compared files');
        checkConversions(project, conversions, patches);
        Object.assign(report, comparison);
        if (report.gaps.length) report.reason = report.gaps[0].reason;
        else report.status = report.changes.length ? 'changes' : 'agreement';
      });
    }, step);
  } catch (error) {
    report.status = 'unavailable';
    const detail = error.setting ?? error.problem;
    report.reason = detail ? `${reason}: ${detail}` : reason;
  }
  return report;
}

export function formatImpact(r) {
  const reader = x => x ? [
    x.id ?? x.kind, '  Builder revision ' + (x.revision ?? 'unknown'), '  Source revision  ' + (x.sourceRevision ?? 'unknown'),
    '  Builder hash     ' + (x.builderHash ?? 'unknown'), '  Reader hash      ' + x.readerHash, '  Activation       ' + (x.activation ?? 'none'),
  ].join('\n') : 'unavailable';
  return [
    'Upgrade preview — ' + r.status + (r.reason ? ' (' + r.reason + ')' : ''),
    r.changes && formatChanges(r.changes),
    r.changes && howToAccept(r.changes),
    ...r.gaps.map(g => `${g.id} ${g.reason}\n  before ${describe(g.before)}\n  after ${describe(g.after)}`),
    'Active ' + reader(r.active), 'Candidate ' + reader(r.candidate),
    'Local route ' + (r.route ?? 'unknown'), 'Ledger ' + (r.ledger ?? 'unavailable'),
    'Integration ' + (r.integration ?? 'unavailable'), 'Refs ' + (r.refsDigest ?? 'unavailable'),
  ].filter(Boolean).join('\n');
}

// The preview builds no candidate, so it knows no fingerprint; the refusal of hb upgrade prints the whole command.
function howToAccept(changes) {
  const moves = changes.filter((c) => c.before.stage !== c.after.stage).map((c) => ({ id: c.id, active: c.before.stage, candidate: c.after.stage }));
  if (!moves.length) return null;
  return neverAccepted(moves, new Map(changes.map((c) => [c.id, c.held]))) ?? 'hb upgrade stops on a changed stage. Settle the tasks first, or accept the change with the command it prints: hb upgrade --accept <fingerprint> --reason "<why>" --as <coordinator or PO>';
}

function describe(facts) {
  if (!facts) return 'unavailable';
  // Of a task finished in both releases only the stage is compared, so nothing else is known here.
  if (!Object.hasOwn(facts, 'claim')) return facts.stage;
  const held = h => h ? `${h.by} at ${h.at}${h.until ? ' until ' + h.until : ''}` : 'none';
  const claim = facts.claim ? facts.claim.holder + ' ' + facts.claim.receipt : 'none';
  return `${facts.stage} claim ${claim}, condition ${facts.condition ?? 'none'}, pause ${facts.pause ?? 'none'}, groom hold ${held(facts.groomHold)}, start hold ${held(facts.startHold)}, task tip ${facts.taskTip ?? 'none'}`;
}

export function formatChanges(changes) {
  return changes.flatMap(c => [
    `${c.id} ${c.before.stage} -> ${c.after.stage} (${c.direction}${c.advancesWhileClaimed ? ', advances while claimed' : ''})`,
    '  before ' + describe(c.before),
    '  after ' + describe(c.after),
    ...c.findings.map(f => `  ${f.ref} ${f.change}`),
  ]).join('\n');
}
