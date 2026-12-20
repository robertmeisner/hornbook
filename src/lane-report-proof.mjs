import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { checksOf, checkExecution, keptRecord, setupOf, validSetup } from './integrate.mjs';
import { validateTiers } from './manifest.mjs';
import { sharedWorkflowFile } from './names.mjs';
import { releasePath } from './project.mjs';
import { resultsList } from './rerun-alone.mjs';
import { git, readJson, sha256 } from './util.mjs';

export function reportAdditions(project, base, candidate, directory) {
  if (![base, candidate].every(ref => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref))) return false;
  const diff = git(project, 'diff-tree', '-r', '--raw', '-z', '--no-renames', '--no-relative', '--ignore-submodules=none', base, candidate, '--');
  if (!diff.ok || diff.error || !diff.stdout.endsWith('\0')) return false;
  const fields = diff.stdout.slice(0, -1).split('\0');
  if (fields.length % 2) return false;
  for (let i = 0; i < fields.length; i += 2) {
    const file = fields[i + 1];
    if (!/^:000000 100644 0+ [0-9a-f]+ A$/.test(fields[i]) || !file.startsWith(directory + '/')
      || !/^[^/\\\x00-\x1f]+\.md$/.test(file.slice(directory.length + 1))) return false;
  }
  return git(project, 'merge-base', '--is-ancestor', base, candidate).ok;
}

export const freshChecks = fresh => Object.fromEntries(fresh.map(([name, command, tier]) => [tier + ':' + name, command]));
export const tierDigest = tiers => sha256(JSON.stringify(tiers));

function retained(project, lane, contract, fresh) {
  const { tiers, release, command, candidate } = contract;
  const r = lane.result;
  if (!r || r.head !== candidate || r.release !== release || r.tierDigest !== tierDigest(tiers)
    || !equal(r.checkSetup, command) || !/^lane-[a-z0-9]+-[a-f0-9]{8}$/.test(lane.id)) return false;
  const expected = fresh ?? Object.entries(tiers.full);
  if (!equal(r.checks, fresh ? freshChecks(fresh) : tiers.full) || r.records.length !== expected.length) return false;
  return expected.every(([name, cmd, stage], i) => {
    const c = r.records[i], { tier, source, release: ran, wholeSuite, results } = c.timing;
    if (source !== 'lane' || ran !== release || c.name !== name || c.timedOut || c.wholeSuiteOwed
      || !equal(c.setup ?? null, r.setup) || !keptRecord(project, lane.id, c, contract)) return false;
    const log = path.join(project, c.output);
    const original = readJson(log.replace(/\.log$/, '.json'));
    if (wholeSuite === true) {
      if (!['quick', 'afterFix'].includes(tier) || !/^results-[a-f0-9]{16}\.json$/.test(results)) return false;
      const dir = path.dirname(log);
      if (!resultsList(path.join(dir, results)) || !fs.existsSync(path.join(dir, 'whole-suite-' + results.slice(8, -5)))) return false;
      original.timing.wholeSuite = true;
    }
    if (!equal(c, original)) return false;
    if (fresh) return tier === stage && c.command === cmd && !c.suiteExitCode;
    return tier === 'full' ? c.command === cmd : wholeSuite === true && c.command === tiers[tier]?.[name];
  });
}

// Read the installed policy and both commits again at each decision. Never follow a focused pass to an older lane.
export function reportProof(project, lane, candidate, release, closed, repeat = false) {
  try {
    const tiers = readJson(sharedWorkflowFile(releasePath(project, release), 'check-tiers.json'), {});
    if (!tiers.reportOnly) return null;
    validateTiers(tiers);
    const { directory, checks } = tiers.reportOnly;
    const command = setupOf(project, release), execution = checkExecution(project, release);
    if (!execution || !validSetup(command) || !equal(tiers.full, checksOf(project, release))
      || lane.steps[0]?.base !== lane.base || !reportAdditions(project, lane.base, candidate, directory)) return null;
    const matches = closed(project).filter(l => l?.outcome === 'landed' && l.integration === lane.integration
      && l.route === lane.route && l.pushed === lane.base);
    if (matches.length !== 1) return null;
    const [base] = matches;
    const contract = { tiers, release, command, execution, candidate: lane.base };
    if (!base.recorded || !base.closed || base.steps.at(-1)?.merge !== lane.base || base.pushProof?.run !== base.id
      || base.pushProof.to !== lane.base || base.pushProof.from !== base.base || base.result.reportBase
      || !retained(project, base, contract)) return null;
    const reportBase = { lane: base.id, commit: lane.base, release };
    const fresh = [...Object.entries(tiers.quick).map(([k, v]) => [k, v, 'quick']),
      ...Object.entries(checks).map(([k, v]) => [k, v, 'report'])];
    if (repeat && (!equal(lane.result.reportBase, reportBase) || !retained(project, lane, { ...contract, candidate }, fresh))) return null;
    return { reportBase, fresh };
  } catch { return null; }
}
