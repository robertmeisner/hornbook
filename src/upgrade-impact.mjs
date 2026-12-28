import path from 'node:path';
import { guardActor } from '../bin/hb-gates.mjs';
import { checkWorkflow } from '../bin/hb-project.mjs';
import { guardSplitRouting } from '../components/backlog/lib/remotes.mjs';
import { builderIdentity } from './identity.mjs';
import { assertStoreSeparate } from './names.mjs';
import { readActive } from './project.mjs';
import { integrationBranch, releaseGate } from './session.mjs';
import { refuseShared } from './source-release.mjs';
import { git, sha256, userHome } from './util.mjs';
import { checkLedger, ledgerInputs } from './upgrade.mjs';
import { previewGit, readerScratch } from './upgrade-preview-git.mjs';
import { installedReader, prospectiveReader } from './upgrade-readers.mjs';

export async function previewUpgrade(project, opts = {}) {
  const report = { status: 'unavailable', reason: null, route: null, ledger: null, refsDigest: null, integration: null,
    active: null, candidate: null, changes: null };
  let reason = 'unsafe or unavailable local Git configuration';
  try {
    await previewGit(project, async () => {
      reason = 'project, actor or release check refused';
      assertStoreSeparate(project, userHome());
      guardActor(project, 'upgrade', process.argv.slice(2), true);
      refuseShared(project, 'upgrade');
      const active = readActive(project);
      const builder = builderIdentity({ writeCache: false });
      if (releaseGate({ project, cmd: 'upgrade', active, opts, me: builder, writeFree: true }).refuse) throw new Error();
      reason = 'workflow route or local refs unavailable';
      if (checkWorkflow(project, 'upgrade').manifestError) throw new Error();
      const snapshot = ledgerInputs(project, true);
      const { route, refs, commit } = snapshot;
      report.route = route.key ? 'private:' + route.key : 'origin';
      report.refsDigest = sha256(JSON.stringify([...refs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
      if (!commit) {
        report.status = 'no backlog';
        return;
      }
      report.ledger = commit;
      reason = 'ledger or integration history unavailable';
      const settings = git(project, 'cat-file', 'blob', commit + ':hb.json');
      const branch = (settings.ok && JSON.parse(settings.stdout).integration) || integrationBranch(project);
      report.integration = refs.get(route.ref(branch)) ?? (route.key ? null : refs.get('refs/heads/' + branch) ?? null);
      if (!report.integration) throw new Error();
      await readerScratch(project, async scratch => {
        const old = path.join(scratch, 'active'), next = path.join(scratch, 'candidate');
        reason = 'active release or committed activation unavailable';
        report.active = installedReader(project, active.release, report.integration, old, active);
        reason = opts.candidate ? 'candidate release or committed activation unavailable' : 'pinned backlog reader unavailable or different from this hb';
        report.candidate = opts.candidate ? installedReader(project, opts.candidate, report.integration, next) : prospectiveReader(project, builder, next);
        reason = 'incompatible reader for private workflow route';
        if (route.key) for (const dir of [old, next]) guardSplitRouting(path.join(dir, 'bin/lib/remotes.mjs'), 'backlog reader');
        reason = 'incompatible reader or unreadable backlog evidence';
        report.changes = await checkLedger(project, active, next, { preview: true, snapshot, activeDir: old });
        report.status = report.changes.length ? 'changes' : 'agreement';
      });
    });
  } catch (error) {
    report.status = 'unavailable';
    report.reason = error.history ? 'history unavailable' : reason;
    if (error.history) report.history = error.history;
  }
  return report;
}

export function formatImpact(r) {
  const reader = x => x ? `${x.id ?? x.kind} revision ${x.revision ?? 'unknown'} source ${x.sourceRevision ?? 'unknown'} builder ${x.builderHash ?? 'unknown'} reader ${x.readerHash} activation ${x.activation ?? 'none'}` : 'unavailable';
  return [
    'Upgrade preview — ' + r.status + (r.reason ? ' (' + r.reason + ')' : ''),
    'Active ' + reader(r.active), 'Candidate ' + reader(r.candidate),
    'Local route ' + (r.route ?? 'unknown') + ' ledger ' + (r.ledger ?? 'unavailable') + ' integration ' + (r.integration ?? 'unavailable'),
    'Refs ' + (r.refsDigest ?? 'unavailable'),
    r.changes && formatChanges(r.changes),
    r.history && `${r.history.id} ${r.history.before.stage} -> ${r.history.after.stage} before ${describe(r.history.before)} after ${describe(r.history.after)}`,
  ].filter(Boolean).join('\n');
}

function describe(facts) {
  const held = h => h ? `${h.by} at ${h.at}${h.until ? ' until ' + h.until : ''}` : 'none';
  const claim = facts.claim ? facts.claim.holder + ' ' + facts.claim.receipt : 'none';
  return `claim ${claim}, condition ${facts.condition ?? 'none'}, pause ${facts.pause ?? 'none'}, groom hold ${held(facts.groomHold)}, start hold ${held(facts.startHold)}, task tip ${facts.taskTip ?? 'none'}`;
}

export function formatChanges(changes) {
  return changes.flatMap(c => [
    `${c.id} ${c.before.stage} -> ${c.after.stage} (${c.direction}${c.advancesWhileClaimed ? ', advances while claimed' : ''})  before ${describe(c.before)}`,
    '  after ' + describe(c.after),
    ...c.findings.map(f => `  ${f.ref} ${f.change}`),
  ]).join('\n');
}
