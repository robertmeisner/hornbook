import path from 'node:path';
import { guardActor } from '../bin/hb-gates.mjs';
import { checkWorkflow } from '../bin/hb-project.mjs';
import { readLedger } from '../components/backlog/lib/ledger.mjs';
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
    active: null, candidate: null, changes: null, gaps: [] };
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
      snapshot.ledger = readLedger(project, commit, null);
      const settings = snapshot.ledger.files.find(([name]) => name === 'hb.json');
      const branch = (settings && JSON.parse(settings[2]).integration) ?? integrationBranch(project);
      if (!branch || !git(project, 'check-ref-format', 'refs/heads/' + branch).ok) throw new Error();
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
        Object.assign(report, await checkLedger(project, active, next, { preview: true, snapshot, activeDir: old }));
        if (report.gaps.length) report.reason = report.gaps[0].reason;
        else report.status = report.changes.length ? 'changes' : 'agreement';
      });
    });
  } catch {
    report.status = 'unavailable';
    report.reason = reason;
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
    ...r.gaps.map(g => `${g.id} ${g.reason}\n  before ${describe(g.before)}\n  after ${describe(g.after)}`),
  ].filter(Boolean).join('\n');
}

function describe(facts) {
  if (!facts) return 'unavailable';
  const held = h => h ? `${h.by} at ${h.at}${h.until ? ' until ' + h.until : ''}` : 'none';
  const claim = facts.claim ? facts.claim.holder + ' ' + facts.claim.receipt : 'none';
  return `${facts.stage} claim ${claim}, condition ${facts.condition ?? 'none'}, pause ${facts.pause ?? 'none'}, groom hold ${held(facts.groomHold)}, start hold ${held(facts.startHold)}, task tip ${facts.taskTip ?? 'none'}`;
}

export function formatChanges(changes) {
  return changes.flatMap(c => [
    `${c.id} ${c.before.stage} -> ${c.after.stage} (${c.direction}${c.advancesWhileClaimed ? ', advances while claimed' : ''})  before ${describe(c.before)}`,
    '  after ' + describe(c.after),
    ...c.findings.map(f => `  ${f.ref} ${f.change}`),
  ]).join('\n');
}
