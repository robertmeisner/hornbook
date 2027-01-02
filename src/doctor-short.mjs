// The short screen of hb doctor (DH-3065): the verdict, then every warning, drift and next step. The rows behind them
// stand in printDoctor (src/doctor.mjs), which hb doctor --all prints.
import { doctorNext } from './doctor.mjs';
import { warningLines } from './doctor-warnings.mjs';
import { originPushLine } from './origin-push.mjs';
import { named } from './release-damage.mjs';
import { comparisonLine } from './release-target.mjs';

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What hb could not read or verify, each with its clause for the first line and the line with the reason (DH-3072). Without an
// installed Archon there is no project list or spend to read, so neither is an open item then.
function unread(r) {
  const archon = (r.components ?? []).some((c) => c.id === 'archon' && c.installed === true);
  return [
    r.backlog?.state === 'unavailable' && ['the backlog cannot be read', `backlog unavailable: ${r.backlog.reason}`],
    r.damaged && ['the active release is damaged', `release ${r.active} is damaged: ${damageText(r.damage)}`],
    r.remotes?.unavailable && ['the remotes cannot be read', `remotes unavailable: ${r.remotes.unavailable}`],
    archon && r.archonProjects?.unavailable && ["Archon's project list cannot be read", `archon projects unavailable: ${r.archonProjects.unavailable}`],
    archon && r.spend?.unavailable && ["today's spend cannot be read", `spend unavailable: ${r.spend.unavailable}`],
  ].filter(Boolean);
}
function damageText({ changed = true, added = [] } = {}) {
  return [changed && 'some of its files are changed or missing', added.length && `files that are not part of it were added: ${named(added)}`].filter(Boolean).join('; ');
}
const failedPlugins = (r) => (r.components ?? []).filter((c) => String(c.active).startsWith('error: '));
const mismatches = (r) => (r.backlog?.state === 'ok' && r.backlog.mismatches) || [];
const openPush = (r) => r.originPush && r.originPush.state !== 'off';
// Until the setup is committed its step already names the commands that save the files, so the line keeps the finding.
const shown = (r, line) => (r.release?.setup?.state === 'uncommitted' && line.includes('the committed tree (HEAD) lacks ') ? line.split('; save them: ')[0] : line);

// The active release in Git and against this hb.
function releaseState({ release, versions }) {
  return [
    release?.setup && (release.setup.state === 'unfetched' ? 'the integration branch is not fetched here yet'
      : `the setup is not ${release.setup.state === 'unpushed' ? 'pushed' : 'saved'} yet`),
    versions?.base?.order === 'newer' && 'this hb is older than the base that supplies the workflows',
    versions?.merge ? 'this checkout is behind a newer release'
      : versions?.integrationError ? 'the integration branch cannot be read'
        : versions?.order === 'older' ? 'this hb is older than the release'
          : !release?.setup && release?.next && (release.short ? 'the active release cannot be compared, because this clone holds only part of the history'
            : 'the active release is not confirmed on the integration branch'),
  ];
}

// Whatever a line below asks somebody to do counts here, so the first line never says otherwise.
function verdict(r) {
  const steps = r.nextSteps ?? [], mine = steps.filter((i) => i.actor === 'person').length;
  const plugins = failedPlugins(r).length, branches = mismatches(r).length;
  const open = [
    ...unread(r).map(([clause]) => clause),
    ...releaseState(r),
    openPush(r) && 'a push to origin is still open',
    r.warnings.length && count(r.warnings.length, 'warning'),
    r.drift.length && `${count(r.drift.length, 'installed file or setting', 'installed files or settings')} not as the release has it`,
    plugins && `${count(plugins, 'plugin')} with an error`,
    branches && count(branches, 'branch mismatch', 'branch mismatches'),
    mine && `${count(mine, 'step')} for a person`,
    steps.length > mine && `${count(steps.length - mine, 'step')} for an agent`,
  ].filter(Boolean);
  const release = r.active ? `release ${r.active} is active` : 'no release is active yet';
  const refused = r.beforeApply?.[0];
  return ['hb doctor: ' + release, refused && `hb apply would refuse: ${refused.line}`, open.length ? open.join(', ') : !refused && 'nothing needs repair'].filter(Boolean).join('; ');
}

export function shortDoctorLines(r) {
  const mine = (r.nextSteps ?? []).filter((i) => i.actor === 'person');
  const claudeSetup = (i) => ['claude-trust', 'claude-rtk-hook', 'claude-rtk-version'].includes(i.id) || i.id?.startsWith('claude-trust-');
  const extra = mine.filter(claudeSetup);
  return [
    verdict(r),
    ...warningLines(r).map((line) => shown(r, line)),
    ...unread(r).map(([, line]) => line),
    ...(openPush(r) ? [originPushLine(r.originPush)] : []),
    ...failedPlugins(r).map((c) => `plugin ${c.id} ${c.active}`),
    ...mismatches(r).map((m) => `branch mismatch ${m.task} ${m.field}: ${m.actual}; configured ${m.configured}`),
    ...r.drift.map((d) => `drift ${d}`),
    ...(r.manual ?? []),
    ...(r.nextStepsNote ? [r.nextStepsNote] : []),
    ...(r.release?.next && !r.release.setup && !r.release.short ? [comparisonLine(r.release)] : []),
    // Before the steps: the last line of hb doctor is what to do next.
    'every row, with the reason and the check of each step: hb doctor --all',
    ...mine.filter((i) => !claudeSetup(i)).map((i) => `you: ${i.step}`),
    ...(extra.length ? ['Claude Code setup:', ...extra.map((i) => `you: ${i.step}`)] : []),
    ...doctorNext(r).map((line) => `next: ${line}`),
  ];
}
