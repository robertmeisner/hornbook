import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { coverageDigest, checksOf, landingExecution, keptRecord, setupOf, validSetup } from './integrate.mjs';
import { validateTiers } from './manifest.mjs';
import { sharedWorkflowFile } from './names.mjs';
import { releasePath } from './project.mjs';
import { resultsList } from './rerun-alone.mjs';
import { git, readJson, sha256 } from './util.mjs';

const DOCUMENT = /^[^/\\\x00-\x1f]+\.md$/;
// The usual names for agent instructions: a changed one works on every later run, which no short check shows.
const AGENT_FILE = /^(?:agents(?:\.override)?|claude(?:\.local)?|gemini|skill)\.md$/i;
const AGENT_FOLDER = /^(?:skills|agents|commands|policy)$/i;

// Why one changed file, a raw diff entry, is neither a new report nor, where the policy lists `edits`, an edited document.
function fileGap(change, file, { directory, edits }) {
  const within = (folder) => folder !== undefined && file.startsWith(folder + '/');
  const added = change.endsWith(' A'), folders = file.split('/'), last = folders.pop();
  if (within(directory) && (added || !edits?.some((e) => e === file || within(e)))) {
    const name = file.slice(directory.length + 1);
    if (!/^:000000 100644 0+ [0-9a-f]+ A$/.test(change)) return [change.endsWith(' D') ? 'deleted' : added ? 'mode' : 'edited', file];
    if (!DOCUMENT.test(name)) return [name.includes('/') ? 'nested' : 'name', file];
  } else {
    if (!edits) return ['outside', file];
    if (!edits.includes(file) && !edits.includes(folders.join('/'))) return [edits.some(within) ? 'edit-nested' : 'unlisted', file];
    if (added) return ['edit-new', file];
    if (change.endsWith(' D')) return ['edit-deleted', file];
    if (!/^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/.test(change)) return ['edit-mode', file];
    if (!DOCUMENT.test(last)) return ['edit-name', file];
  }
  if (!edits) return null;
  const folder = folders.find((x) => AGENT_FOLDER.test(x));
  return AGENT_FILE.test(last) ? ['agent-file', file] : folder ? ['agent-folder', file, folder] : null;
}

// The first cause a lane's changes do not fit the short route of `policy`, checkTiers.reportOnly, as [code, ...detail] that
// src/lane-selection.mjs words; null when they do.
export function additionsGap(project, base, candidate, policy) {
  if (![base, candidate].every(ref => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref))) return ['unreadable'];
  const diff = git(project, 'diff-tree', '-r', '--raw', '-z', '--no-renames', '--no-relative', '--ignore-submodules=none', base, candidate, '--');
  if (!diff.ok || diff.error) return ['unreadable'];
  if (!diff.stdout) return ['no-change'];
  const fields = diff.stdout.slice(0, -1).split('\0');
  if (!diff.stdout.endsWith('\0') || fields.length % 2) return ['unreadable'];
  for (let i = 0; i < fields.length; i += 2) {
    const gap = fileGap(fields[i], fields[i + 1], policy);
    if (gap) return gap;
  }
  return git(project, 'merge-base', '--is-ancestor', base, candidate).ok ? null : ['chain'];
}
export const reportAdditions = (...args) => !additionsGap(...args);

export const freshChecks = fresh => Object.fromEntries(fresh.map(([name, command, tier]) => [tier + ':' + name, command]));
export const tierDigest = tiers => sha256(JSON.stringify(tiers));

// A direct quick pass proves its part with no plan and no results (a lint), with no plan and a non-empty all-passed
// results list, or with a plan its results cover exactly (DH-2214). A reason names its file relative to the project.
export function quickCoverage(project, results, list, record) {
  if (record.suiteExitCode || record.timedOut) return 'no direct pass';
  const planFile = `${results}.expected`, rel = (f) => path.relative(path.resolve(project), f).replaceAll(path.sep, '/');
  if (!fs.existsSync(planFile)) {
    if (!fs.existsSync(results)) return null;
    if (!list) return `unreadable quick results ${rel(results)}`;
    if (!list.length) return `empty quick results ${rel(results)}`;
    return list.every(x => x.status === 'passed') ? null : `failed entry in quick results ${rel(results)}`;
  }
  let plan;
  try { plan = readJson(planFile); } catch { return `unreadable quick plan ${rel(planFile)}`; }
  if (!Array.isArray(plan) || !plan.length || new Set(plan).size !== plan.length) return 'empty or ambiguous quick plan';
  if (!list) return `${fs.existsSync(results) ? 'unreadable' : 'missing'} quick results ${rel(results)}`;
  const passed = new Set(list.filter(x => x.status === 'passed').map(x => x.id));
  return list.length === plan.length && plan.every(id => passed.has(id)) ? null : 'incomplete or invalid quick coverage';
}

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
    if (wholeSuite === true || tier === 'quick') {
      if (!['quick', 'afterFix'].includes(tier) || !/^results-[a-f0-9]{16}\.json$/.test(results)) return false;
      const dir = path.dirname(log), file = path.join(dir, results);
      if (!original.timing.coverageDigest || coverageDigest(file) !== original.timing.coverageDigest) return false;
      const list = resultsList(file);
      if (quickCoverage(project, file, list, c)) return false;
      if (wholeSuite === true) {
        if (!list?.length || !fs.existsSync(path.join(dir, 'whole-suite-' + results.slice(8, -5)))) return false;
        original.timing.wholeSuite = true;
      }
    }
    if (!equal(c, original)) return false;
    if (fresh) return tier === stage && c.command === cmd && !c.suiteExitCode;
    return tier === 'full' ? c.command === cmd : wholeSuite === true && c.command === tiers[tier]?.[name];
  });
}

// The part of the starting commit's full pass that is missing, or null: another release, another check policy, or evidence
// that is incomplete or no longer matches.
function baseGap(project, base, contract) {
  try {
    if (!base.recorded || !base.closed || base.steps.at(-1)?.merge !== contract.candidate || base.pushProof?.run !== base.id
      || base.pushProof.to !== contract.candidate || base.pushProof.from !== base.base) return ['evidence', base.id];
    if (base.result.reportBase) return ['short-base', base.id];
    if (retained(project, base, contract)) return null;
    const { release, tierDigest: tiers, checkSetup, checks } = base.result;
    return [release !== contract.release ? 'release' : tiers !== tierDigest(contract.tiers) || !equal(checkSetup, contract.command)
      || !equal(checks, contract.tiers.full) ? 'policy' : 'evidence', base.id];
  } catch { return ['evidence', base.id]; }
}

// The proof alone: null for every refusal, since each caller takes any other value as a pass.
export const reportProof = (...args) => reportDecision(...args).proof;

// Read the installed policy and both commits again at each decision. Never follow a focused pass to an older lane.
// Returns the proof, or null with the first cause that refused it as [code, detail], worded by src/lane-selection.mjs.
export function reportDecision(project, lane, candidate, release, closed, repeat = false) {
  const refuse = (...why) => ({ proof: null, why });
  try {
    const tiers = readJson(sharedWorkflowFile(releasePath(project, release), 'check-tiers.json'), {});
    if (!tiers.reportOnly) return refuse('no-route');
    validateTiers(tiers);
    const policy = tiers.reportOnly;
    const command = setupOf(project, release), execution = landingExecution(project, release);
    if (!execution || !validSetup(command) || !equal(tiers.full, checksOf(project, release))) return refuse('no-route');
    // A lane of contained tasks only has no merge, so it changes no file.
    if (!lane.steps.length) return refuse('no-change');
    if (lane.steps[0].base !== lane.base) return refuse('chain');
    const gap = additionsGap(project, lane.base, candidate, policy);
    if (gap) return refuse(...gap);
    const matches = closed(project).filter(l => l?.outcome === 'landed' && l.integration === lane.integration
      && l.route === lane.route && l.pushed === lane.base);
    if (matches.length !== 1) return refuse(matches.length ? 'many-lanes' : 'no-lane');
    const [base] = matches;
    const contract = { tiers, release, command, execution, candidate: lane.base };
    const missing = baseGap(project, base, contract);
    if (missing) return refuse(...missing);
    const reportBase = { lane: base.id, commit: lane.base, release };
    const fresh = [...Object.entries(tiers.quick).map(([k, v]) => [k, v, 'quick']),
      ...Object.entries(policy.checks).map(([k, v]) => [k, v, 'report'])];
    if (repeat && (!equal(lane.result.reportBase, reportBase) || !retained(project, lane, { ...contract, candidate }, fresh))) return refuse('broken');
    return { proof: { reportBase, fresh }, why: ['proven', policy, base.id] };
  } catch (e) { return refuse('error', e.message); }
}
