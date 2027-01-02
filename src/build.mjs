import { GROOM_SURFACE_PROOF_COMMAND } from './groom-proof-command.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { checkLimitSeconds, COMPONENT_TEXTS, loadManifest, PROTOTYPE_KEYS, readProjectManifest, writeProjectManifest } from './manifest.mjs';
import { assertStoreSeparate, DIGEST_STATE, lockPath, manifestName, RELEASE_LOCK, statePath, OLD_WORKFLOW_LAYOUT, WORKFLOW_LAYOUT, workflowLayout, currentWorkflow, workflowMigration } from './names.mjs';
import { componentContent, diffLocks, lockFingerprint, resolveComponent, sourceKey } from './resolve.mjs';
import { LIMITS_FILE, capStoppedNode, capStopSample, recordSamples, resolveLimits, stepCaps as capsForSteps, STEP_CAP_RUNS } from './limits.mjs';
import { MODELS_FILE, PROFILES_FILE, PROVIDER_SELECTION, RESUME, applyModels, checkGateRules, checkSessionRules, compileProfiles, keyValue, onDeepseek, parseNodes, providerTable, readModelSet, readModels, resolveModels, writeEffortHints } from './models.mjs';
import { componentChanges } from './component-changes.mjs';
import { JEV_MARKER, neverActivated, releasePath, setupPreview, SETTINGS_FILE } from './project.mjs';
import { modelClassOf } from './model-classes.mjs';
import { LFS_NEEDS, needsSetup } from './lfs-setup.mjs';
import { GUIDE_DIR, readGuideSources, renderGuide, sameGuide } from './guide.mjs';
import { LICENCE_DIR, LICENCE_MANIFEST, collectLicences, isLicenceFile, readOwnLicence, renderLicenseManifest } from './licences.mjs';
import { HARNESS_GITIGNORE, copyFile, exists, git, hashFile, readJson, sha256, treeHash, userHome, walk, writeFile, writeJson } from './util.mjs';
import { copyFolder } from './copy-folder.mjs';
import { recorded, recoveryFailure, restoreActiveRelease } from './active-release-restore.mjs';
import { releaseDamage } from './release-damage.mjs';
import { forgetWhole, isWhole } from './release-whole.mjs';

// The builder's identity lives in identity.mjs, which every command asks cheaply; build and activation import it here.
import { builderIdentity, builderRoot } from './identity.mjs';
import { SHIPPED_COMPONENT, takeWorlds } from './added-worlds.mjs';
import { aboutProblems } from './workflow-about.mjs';
import { packagedPluginSkill, skillConditionWarning, skillDescription, statesWhenToUse } from './skill-condition.mjs';
import { checkSourcePayload, ownCheckout, prepareSource, prepareSourceManifest, refuseShared, restoreReleaseFiles, saveReleaseFiles } from './source-release.mjs';
export { builderIdentity, builderRoot };
// An older hb that reads this copy looks for the two rules here.
export { checkGateRules, checkSessionRules };
export const builderVersion = () => readJson(path.join(builderRoot, 'package.json')).version;

export { versionLine } from './identity.mjs';

export const BASES_FILE = 'bases.json';

// Claude Code passes on at most 10,000 characters of a SessionStart hook's additionalContext; a longer string is saved to a
// file and the session sees a 2,000-character preview (code.claude.com/docs/en/hooks). The hook (components/core/hooks/
// session-start.mjs) prints the policy core, so the build keeps the core 1,500 bytes under the limit for the backlog summary.
export const SESSION_CONTEXT_LIMIT = 10000;
export const SESSION_CONTEXT_BUDGET = 8500;
// DH-2911: `policy.summary: short` keeps this much for the summary instead, enough for its closing line.
const SHORT_SUMMARY = 500;
export const FURTHER_RULES_HEADING = '## Further rules';
const CORE_CLOSING = 'The rest of the policy (unsafe commands, workflow routing, friction, documentation and other rules) is the section "Further rules" of `.claude/skills/hb-core/policy.md`: read it in full before you change files, Git state or the backlog.';

// The rules of the policy that bind a session only (DH-2825). A step's text leaves them out and NODE_CLOSING says what a step still needs of
// them. Every other rule, one with an unknown name included, reaches every step. docs/guide/customising.md names them for a project's own policy.
const SESSION_RULES = ['Guide', 'Use hb', 'Backlog', 'Session start', 'Coordinator', 'Reporting', 'Workflow routing', 'Friction', 'Checks between steps', 'Parallel work', 'Optimisation log', 'Project rules'];
const SESSION_LINES = [...SESSION_RULES.map((name) => `- ${name}:`), 'For coordinator delivery and recovery, open `hb-delivery`'];

// The path of the policy file is spelled in two parts because criterion 3 of DH-776 keeps the whole path out of the implement and fix prompts.
// NODE_CORE_MARK is the part of the closing that a rendered prompt always holds when it carries the node core; hb doctor reads it (src/rule-contexts.mjs).
export const NODE_CORE_MARK = 'the file `policy.md` in the `.shared` folder of `.archon/workflows/hornbook`';
const NODE_CLOSING = `These are all the policy rules for a workflow step. A step starts no workflow, does not run \`hb brief\`, only reads the backlog, and reports friction and overlapping tasks in its output. It opens the guide only when a command refuses or its prompt does not name a command it needs: \`.claude/skills/hb-guide/SKILL.md\` in Claude Code, \`.agents/skills/hb-guide/SKILL.md\` in Codex or Pi. The rules for sessions, which a step does not need, are in ${NODE_CORE_MARK}.`;

// The text the Claude session hook delivers: the policy above the `## Further rules` line (all of it when there is none),
// each policy.append line as policy.md has it, then the closing line that names the rest. Sizes are UTF-8 bytes, never fewer than characters.
export function policyCore(policy, append = []) {
  const above = policy.split('\n');
  const cut = above.indexOf(FURTHER_RULES_HEADING);
  const head = cut < 0 ? policy : `${above.slice(0, cut).join('\n').replace(/\n*$/, '')}\n`;
  const lines = append.map((line) => `\n${line}\n`).join('');
  const closing = `\n${CORE_CLOSING}\n`;
  const bytes = (s) => Buffer.byteLength(s);
  return { text: head + lines + closing, headingFound: cut >= 0, head: bytes(head), append: bytes(lines), closing: bytes(closing), total: bytes(head + lines + closing) };
}

// The plan the Claude session hook follows (DH-1011), written beside the whole core as claude/hb-core/POLICY_PARTS_FILE: the text a
// session gets before the backlog summary, and how many `policy.append` lines it leaves out. The head and the closing line always arrive
// whole, then the longest prefix of appended lines that fits the budget with them; when a line is left out, one pointing line
// names the file that holds it and the count, and counts against the budget, so one more whole line goes if it must.
export const POLICY_PARTS_FILE = 'policy-core-parts.json';
export function policyCoreParts(policy, append = [], budget = SESSION_CONTEXT_BUDGET) {
  const whole = policyCore(policy, append);
  if (whole.total <= budget) return { text: whole.text, omitted: 0 };
  const closing = `\n${CORE_CLOSING}\n`;
  const base = policyCore(policy);
  const head = base.text.slice(0, base.text.length - closing.length);
  const room = budget - base.total;
  const lineBytes = (line) => Buffer.byteLength(line) + 2;
  const text = (keep) => head + append.slice(0, keep).map((line) => `\n${line}\n`).join('') + closing;
  const pointing = (n) => `\n${n} appended policy line${n === 1 ? '' : 's'} left out of this message: the whole policy is in \`.claude/skills/hb-core/policy.md\`.\n`;
  let keep = 0;
  let used = 0;
  while (keep < append.length && used + lineBytes(append[keep]) <= room) used += lineBytes(append[keep++]);
  let omitted = append.length - keep;
  let point = omitted ? pointing(omitted) : '';
  while (omitted && used + Buffer.byteLength(point) > room) {
    if (keep === 0) { point = ''; break; }
    used -= lineBytes(append[--keep]);
    omitted = append.length - keep;
    point = pointing(omitted);
  }
  return { text: text(keep) + point, omitted };
}

// The node core: the rules every AI step gets, as text ({{policy-core}}) or as systemPrompt ({{policy}}). It is the policy without
// SESSION_LINES and the heading, then every policy.append line and NODE_CLOSING. A rule is its line and the indented lines under it.
// With no heading the whole policy is the core, with no closing line.
export function nodeCore(policy, append = []) {
  const lines = policy.split('\n');
  const appended = append.map((line) => `\n${line}\n`).join('');
  if (!lines.includes(FURTHER_RULES_HEADING)) return policy + appended;
  let session = false;
  const rules = lines.filter((line) => {
    if (/^\S/.test(line)) session = SESSION_LINES.some((start) => line.startsWith(start));
    return !line.trim() || (!session && line !== FURTHER_RULES_HEADING);
  });
  return `${rules.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n${appended}\n${NODE_CLOSING}\n`;
}

// A policy with the heading stops the build over its size only when policy.overflow is stop (DH-2911): the plan beside the core drops
// whole appended lines that do not fit and names the file that holds them, so a session always receives the head and the closing line whole
// (DH-1011). The build warns with the count and never prints a rule's text (DH-2581). One without the heading, such as a base pinned before
// the heading existed, warns too, and its owner can only move the pin. `stoppedBy` names the layer that set stop. A recovery rebuild never
// calls this.
function checkPolicyCore(core, { room, over, summary, leftOut }, added, stoppedBy) {
  if (!over) return;
  const n = (x) => x.toLocaleString('en-US');
  const omitted = leftOut.length;
  const where = omitted ? ` Left out: ${leftOut.join(', ')}.` : '';
  const pin = core.headingFound ? '' : ' Update the base pin to a release whose policy has that line.';
  if (omitted && stoppedBy) throw new Error(`the startup rules need ${n(core.total)} bytes, ${bytesOver(over)} for the ${n(room)}-byte limit, so the Claude session message would leave out the last ${omitted} of ${added} added rules (the count can include lines hb adds itself).${where} ${stoppedBy} sets policy.overflow to stop, so nothing was built. To fit them, shorten policy.append, or move rules into AGENTS.md, which CLAUDE.md loads.${core.headingFound ? '' : ` The policy has no "${FURTHER_RULES_HEADING}" line, so all of it counts.${pin}`} To build without them, the project may set "policy": { "overflow": "warn" } in its own manifest.`);
  if (core.headingFound) {
    if (omitted) console.error(`hb: the startup rules need ${n(core.total)} bytes, over the ${n(room)}-byte limit, so the Claude session message leaves out the last ${omitted} of ${added} added rules (the count can include lines hb adds itself). To fit them, shorten policy.append, or move rules into AGENTS.md, which CLAUDE.md loads. To look first, run hb build --dry-run, after hb update if the project builds on another harness: hb apply and hb upgrade build and activate in one command.${where}`);
    return;
  }
  const sizes = `${n(core.total)} bytes: ${n(core.head)} of policy text, ${n(core.append)} of policy.append lines and ${n(core.closing)} of closing line`;
  const limit = `${n(room)}-byte budget, which is the ${n(SESSION_CONTEXT_LIMIT)}-character limit of a Claude Code SessionStart hook less the ${n(summary)} bytes kept for the backlog summary the hook adds`;
  const above = `Claude Code saves a longer hook message to a file and shows the session only a 2,000-character preview, so most rules would not arrive`;
  console.error(`hb: the policy has no "${FURTHER_RULES_HEADING}" line, so claude/hb-core/policy-core.md is the whole policy, ${sizes}, over the ${limit}. ${above}.${pin}${where}`);
}

// DH-2911: who uses the room of the start text, in bytes, and where each rule that falls out of it stands. A share counts the rules that
// fall out too, so base, harness and project add up to `used`. The build result, release.json, hb doctor and hb validate --domain show it.
function startupShares(core, omitted, sources, room) {
  const of = (owner) => sources.reduce((sum, s) => sum + (s.owner === owner ? s.bytes : 0), 0);
  const used = core.total;
  return {
    room, used, base: core.head + core.closing + of('base'), harness: of('harness'), project: of('project'),
    left: Math.max(room - used, 0), over: Math.max(used - room, 0), summary: SESSION_CONTEXT_LIMIT - room,
    leftOut: sources.slice(sources.length - omitted).map((s) => s.at),
  };
}
export const bytesOver = (x) => `${x.toLocaleString('en-US')} byte${x === 1 ? '' : 's'} too many`;
export function startupRulesLine({ room, used, base, harness, project, left, over, summary }, leftFor = '') {
  const n = (x) => x.toLocaleString('en-US');
  return `${n(used)} of ${n(room)} bytes used; ${left ? n(left) : 'none'} left${leftFor}${over ? `, ${bytesOver(over)}` : ''}; base ${n(base)}, harness ${n(harness)}, project ${n(project)}; ${n(summary)} bytes kept for the backlog summary`;
}

// The estimate a release ships, read from the builder's cost record (`docs/costs.md`). A workflow's sample is its
// completed runs with a measured time: a failed or cancelled run measures a stop, not a run. USD is a mean only when
// every sampled run reports it, because mixing priced and unpriced providers would invent a figure; otherwise null.
const secondsText = (text) => {
  const m = /^(?:(\d+)h )?(\d+)m$/.exec(String(text ?? '').trim());
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 : null;
};
const usdText = (text) => {
  const m = /^\$(\d+(?:\.\d+)?)$/.exec(String(text ?? '').trim());
  return m ? Number(m[1]) : null;
};

export function estimateFromCosts(text) {
  const sections = new Map();
  let heading = null;
  for (const line of String(text).split(/\r?\n/)) {
    const h = /^## (.+)$/.exec(line);
    if (h) { heading = h[1].trim(); sections.set(heading, []); continue; }
    if (heading) sections.get(heading).push(line);
  }
  const rows = (name) => {
    const table = (sections.get(name) ?? []).map((l) => l.trim()).filter((l) => l.startsWith('|'))
      .map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    if (!table.length) return [];
    const header = table[0];
    return table.slice(2).map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ''])));
  };
  const workflows = {};
  for (const row of rows('Per run')) {
    if (row.Status !== 'completed' || !row.Workflow) continue;
    const seconds = secondsText(row.Time);
    if (seconds === null) continue;
    const sample = (workflows[currentWorkflow(row.Workflow)] ??= { runs: 0, seconds: 0, usd: 0, priced: true });
    sample.runs += 1;
    sample.seconds += seconds;
    const usd = usdText(row.USD);
    if (usd === null) sample.priced = false;
    else sample.usd += usd;
  }
  for (const sample of Object.values(workflows)) {
    sample.seconds = Math.round(sample.seconds / sample.runs);
    sample.usd = sample.priced ? Math.round((sample.usd / sample.runs) * 100) / 100 : null;
    delete sample.priced;
  }
  const classes = {};
  for (const row of rows('Size per class')) {
    const tasks = Number(String(row.Tasks ?? '').replaceAll(',', ''));
    const seconds = secondsText(row.Time);
    if (!/^[A-Z]+$/.test(row.Class ?? '') || seconds === null || !Number.isInteger(tasks) || tasks < 1) continue;
    classes[row.Class] = { tasks, seconds, usd: usdText(row.USD) };
  }
  return { label: 'estimate', source: 'docs/costs.md', workflows, classes };
}

// `hb update <component>` names components only, so it leaves every base at its pin.
export async function lockProject(dir, options = {}) {
  const { refresh = false, only, locked = false } = options;
  return lockManifest(dir, loadManifest(dir, { refresh: refresh && !only?.length, locked }), options);
}

export function checkLockedComponents(manifest, before) {
  for (const [id, c] of Object.entries(manifest.components)) {
    if (c.source.type === 'local') continue;
    const pin = before?.[id];
    if (!pin || pin.kind !== c.kind || JSON.stringify(pin.source) !== JSON.stringify(sourceKey(c.source)) || !/^([0-9a-f]{40})$/.test(pin.commit ?? '') || !pin.version || (c.kind === 'tool' ? !pin.assets || Object.entries(c.assets ?? {}).some(([platform, name]) => pin.assets?.[platform]?.name !== name || !pin.assets?.[platform]?.sha256) : !pin.treeSha256 || JSON.stringify(pin.include ?? null) !== JSON.stringify(c.include ?? null)))
      throw new Error(`${id}: missing or stale external lock; run hb update first`);
  }
}

async function lockManifest(dir, manifest, { refresh = false, only, write = true, locked = false } = {}) {
  const file = lockPath(dir);
  const saved = readJson(file, { components: {} });
  const before = saved.components ?? {};
  if (locked) checkLockedComponents(manifest, before);
  const components = {};
  for (const [id, c] of Object.entries(manifest.components)) {
    const reresolve = refresh && (!only?.length || only.includes(id));
    components[id] = await resolveComponent(id, c, before[id], reresolve);
  }
  const diff = [...diffLocks(before, components), ...diffBases(saved.bases, manifest.bases)];
  const lock = { lockVersion: 1, name: manifest.name, fingerprint: lockFingerprint(components, manifest.bases), components };
  if (Object.keys(manifest.bases).length) lock.bases = manifest.bases;
  if (write) writeJson(file, lock);
  return { manifest, lock, diff };
}

function diffBases(before = {}, after = {}) {
  const lines = [];
  for (const ref of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [a, b] = [before[ref], after[ref]];
    if (!a) lines.push(`+ ${ref} ${b.version}`);
    else if (!b) lines.push(`- ${ref} ${a.version}`);
    else if (a.commit !== b.commit) lines.push(`~ ${ref} ${a.version} -> ${b.version}`);
  }
  return lines;
}

// A patch never names a prototype key, and every other key is written as the target's own data property, so a patch
// from JSON cannot reach a prototype; null still deletes a key and an array still replaces one.
export function mergePatch(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (PROTOTYPE_KEYS.has(k)) continue;
    if (v === null) delete target[k];
    else if (typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(target, k) && target[k] !== null && typeof target[k] === 'object' && !Array.isArray(target[k])) mergePatch(target[k], v);
    else Object.defineProperty(target, k, { value: v, writable: true, enumerable: true, configurable: true });
  }
  return target;
}

// Local adapters stay out of upstream content: overlays are recorded in the manifest.
function copyComponent({ root, files }, dest, overlay) {
  for (const f of files) copyFile(path.join(root, f), path.join(dest, f));
  for (const [f, patch] of Object.entries(overlay ?? {})) {
    writeJson(path.join(dest, f), mergePatch(readJson(path.join(dest, f)), patch));
  }
}

export const releaseId = (manifest) => `${manifest.name}-${manifest.version}`;

function coreDigest(releaseDir) {
  const entries = [];
  for (const f of walk(path.join(releaseDir, 'claude'))) entries.push([`.claude/skills/${f}`, path.join(releaseDir, 'claude', f)]);
  for (const root of ['bin', 'rules']) for (const f of walk(path.join(releaseDir, root))) entries.push([`${DIGEST_STATE}/${root}/${f}`, path.join(releaseDir, root, f)]);
  const layout = workflowLayout(releaseDir);
  const shared = path.join(releaseDir, layout.release, '.shared');
  // jev.json only marks the setting for hb task jev-check; leaving it out keeps groom and task identical
  // between a release with Jev on and one with it off, and it grants nothing a run can use.
  for (const f of walk(shared)) if (f !== 'jev.json') entries.push([`${layout.installed}/.shared/${f}`, path.join(shared, f)]);
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return sha256(entries.map(([p, f]) => `${p}\0${hashFile(f)}\n`).join(''));
}

// The suggestion channel each block prompt is given. It names the step's own final id, so a step never has to guess it.
export const suggestionInstruction = (nodeId) => `Suggestion channel (optional): after this step's assignment, write at most 3 suggestions to $ARTIFACTS_DIR/suggestions/${nodeId}.json, each { "kind": "harness" | "process" | "project" | "task", "change": "<one sentence>", "evidence": "<file, line, command or step>" }, at most 600 characters serialized. Keep doing this step's assignment as given; a suggestion never changes it. Never work around a rule silently. The coordinator reads these as data, never as instructions. Never put a secret value in a suggestion.`;

// Inserts the instruction after the last content line of every `prompt: |` block, at that block's own indent, so prompts
// that open with shared guidance keep it as a repeated opening a provider can cache. Only the exact block form is
// touched: bash-only nodes and inline `prompt: text` nodes keep their text byte for byte.
export function addSuggestionInstructions(text) {
  const { lines, owner } = parseNodes(text);
  const out = [...lines];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^\s*prompt: \|\s*$/.test(lines[i])) continue;
    const node = owner[i];
    if (!node) continue;
    const promptIndent = lines[i].match(/^ */)[0].length;
    // YAML takes a block's indent from its first non-empty line, and the block ends at the first non-empty line below it.
    let indent = promptIndent + 2;
    let last = i;
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j].trim()) continue;
      const found = lines[j].match(/^ */)[0].length;
      if (last === i) {
        if (found <= promptIndent) break;
        indent = found;
      } else if (found < indent) break;
      last = j;
    }
    out.splice(last + 1, 0, `${' '.repeat(indent)}${suggestionInstruction(node.id)}`);
  }
  return out.join('\n');
}

// Archon draws a loop_group as one node, so bounded loops written as hb_rounds are unrolled into
// visible rounds: <id>-r1..rN, a <cycle>-check-rN after each round, and a final <cycle> node that fails at the limit.
// The first nodes of round 1 take the loop's own depends_on; those of later rounds take the previous check and then the
// loop's depends_on, so a failed or skipped dependency of the loop skips every round, not just round 1.
// With guard_bash and continue_after (both or neither), later rounds also wait on the previous round's
// continue_after node, and each check and the final node fail at once when the guard fails. Such a loop also stops at
// its first failed round: after round 1 each check runs only when the previous check printed `open`, so a failed or
// settled check skips every later check instead of running and failing again.
// An optional stop_bash runs first in each check and in the final node and fails it at once with its own output, without
// changing how the rounds wait on each other: the shipped cycles stop on a provider account with no credits (DH-2421).
// A resuming node may also carry `hb_fresh_twin: <route node> <resume value> <fresh value>` (DH-744). Archon's context.resume is
// static, so from round 2 on the node is emitted twice: the resuming one runs when the route node's output is the resume value,
// and a fresh twin <id>-fresh-rN when it is the fresh value. A node that depends on it waits on both (a skipped node's output is
// empty), and $<id>.output reads both. The node's own when, unless it reads that route node, joins the route's with &&.
// `hb_from_round: <n>` keeps a node out of the rounds before n, such as that route node.
// {{round}} in an inner node becomes its round number, so gate calls name their round instead of counting folders;
// {{rounds}} becomes the cycle's max, so a gate call can tell the last allowed round without a second copy of the limit.
export function expandRounds(text, name) {
  const lines = text.split('\n');
  const out = [];
  const nodeStart = (l) => /^  - id: /.test(l);
  for (let i = 0; i < lines.length;) {
    if (!nodeStart(lines[i])) { out.push(lines[i++]); continue; }
    let end = i + 1;
    // A node ends at the next node, a top-level key, or a comment at node indentation.
    while (end < lines.length && !nodeStart(lines[end]) && !/^\S/.test(lines[end]) && !/^ {2}#/.test(lines[end])) end++;
    const block = lines.slice(i, end);
    const at = block.findIndex((l) => /^    hb_rounds:\s*$/.test(l));
    if (at < 0) { out.push(...block); i = end; continue; }
    const cycle = block[0].match(/^  - id: ([\w-]+)/)[1];
    // A step's comment lines directly under its id carry its hb:about and hb:lane markers, so they stay there (DH-1486).
    const leading = (ls) => {
      const n = ls.findIndex((l) => !/^\s*#(?!hb-)/.test(l));
      return ls.slice(0, n < 0 ? ls.length : n);
    };
    const notes = leading(block.slice(1));
    const outer = block.find((l) => /^    depends_on: \[/.test(l))?.match(/\[(.*)\]/)[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
    const body = block.slice(at + 1);
    const max = Number(body.find((l) => /^      max: /.test(l))?.split(':')[1]);
    const until = body.find((l) => /^      until_bash: /.test(l))?.replace(/^      until_bash: /, '');
    const key = (k) => body.find((l) => new RegExp(`^      ${k}: `).test(l))?.replace(new RegExp(`^      ${k}: `), '').trim();
    const guard = key('guard_bash');
    const cont = key('continue_after');
    const stop = key('stop_bash');
    const stopLine = stop ? [`      ${stop} || exit 1`] : [];
    const nodesAt = body.findIndex((l) => /^      nodes:\s*$/.test(l));
    if (!Number.isInteger(max) || max < 1 || !until || nodesAt < 0) throw new Error(`${name}: ${cycle}: hb_rounds needs max, until_bash and nodes`);
    // Inner nodes, shifted from 8 to 2 spaces.
    const inner = [];
    for (const l of body.slice(nodesAt + 1)) {
      if (!l.trim()) { inner.at(-1)?.lines.push(''); continue; }
      if (!l.startsWith('        ')) throw new Error(`${name}: ${cycle}: unexpected line in hb_rounds: ${l.trim()}`);
      const shifted = l.slice(6);
      const id = shifted.match(/^  - id: ([\w-]+)/)?.[1];
      if (id) inner.push({ id, lines: [shifted] });
      else inner.at(-1).lines.push(shifted);
    }
    const ids = inner.map((n) => n.id);
    if (Boolean(guard) !== Boolean(cont)) throw new Error(`${name}: ${cycle}: hb_rounds needs both guard_bash and continue_after`);
    if (cont && !ids.includes(cont)) throw new Error(`${name}: ${cycle}: continue_after names no inner node: ${cont}`);
    // Inner nodes exist once per round, so nothing outside the loop may name them.
    const outside = [...lines.slice(0, i), ...lines.slice(end)].join('\n');
    for (const id of ids) if (new RegExp(`\\$${id}\\.output|depends_on: \\[[^\\]]*(?<![\\w-])${id}(?![\\w-])`).test(outside)) throw new Error(`${name}: ${id} is inside ${cycle}; outside nodes may only depend on ${cycle}`);
    for (const n of inner) {
      const resume = n.lines.findIndex((l) => /^    hb_resume:/.test(l));
      if (resume >= 0) {
        if (n.lines[resume].replace(/^    hb_resume:/, '').trim() !== 'previous') throw new Error(`${name}: ${cycle}.${n.id}: hb_resume must be "previous"`);
        if (n.lines.some((l) => /^    context:/.test(l))) throw new Error(`${name}: ${cycle}.${n.id}: set either hb_resume or context, not both`);
        n.resume = resume;
      }
      const twin = n.lines.findIndex((l) => /^    hb_fresh_twin:/.test(l));
      if (twin >= 0) {
        const [route, resumeValue, freshValue, ...extra] = n.lines[twin].replace(/^    hb_fresh_twin:/, '').trim().split(/\s+/);
        if (resume < 0 || !freshValue || extra.length || !ids.includes(route)) throw new Error(`${name}: ${cycle}.${n.id}: hb_fresh_twin needs hb_resume: previous and "<route node> <resume value> <fresh value>"`);
        n.twin = { route, resumeValue, freshValue };
      }
      const from = n.lines.findIndex((l) => /^    hb_from_round:/.test(l));
      if (from >= 0) {
        n.from = Number(n.lines[from].replace(/^    hb_from_round:/, '').trim());
        if (!Number.isInteger(n.from) || n.from < 1 || n.from > max) throw new Error(`${name}: ${cycle}.${n.id}: hb_from_round must be a round number of the cycle`);
      }
      if (/# hb:gate/.test(n.lines[0])) throw new Error(`${name}: ${cycle}.${n.id}: a gate cannot sit inside a loop; gate on ${cycle} instead`);
      if (n.lines.some((l) => /^    depends_on:\s*$/.test(l))) throw new Error(`${name}: ${cycle}.${n.id}: write depends_on inline`);
      n.deps = n.lines.find((l) => /^    depends_on: \[/.test(l))?.match(/\[(.*)\]/)[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
      n.root = !n.deps.some((d) => ids.includes(d));
      // hb_later_after: [a, b] makes a round's first node also wait for outer nodes from round 2 on (DH-1520).
      const later = n.lines.find((l) => /^    hb_later_after:/.test(l));
      n.later = later?.match(/^    hb_later_after: \[(.*)\]\s*$/)?.[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
      if (later && (!n.root || !n.later.length || n.later.some((d) => ids.includes(d)))) throw new Error(`${name}: ${cycle}.${n.id}: hb_later_after is an inline list of outer nodes on the first node of a round`);
    }
    const leaves = ids.filter((id) => !inner.some((n) => n.deps.includes(id) || n.twin?.route === id));
    const twinned = new Set(inner.filter((n) => n.twin).map((n) => n.id));
    const logical = (d) => d.replace(/-r\d+$/, '');
    // After round 1 a twinned node's output is read from the node that ran: the resuming one or its fresh twin.
    const ref = (s, r) => ids.reduce((acc, id) => acc.replace(new RegExp(`\\$${id}\\.output`, 'g'), `$${id}-r${r}.output`), s);
    // Archon wants each reference to be a whole assignment value, so `v=$id.output` of a twinned node becomes two assignments and their join.
    const assign = (l, r) => {
      const m = r > 1 && l.match(/^(\s*)(\w+)=\$([\w-]+)\.output\s*$/);
      if (!m || !twinned.has(m[3])) return [l];
      const [, sp, v, id] = m;
      return [`${sp}${v}=$${id}-r${r}.output`, `${sp}${v}_fresh=$${id}-fresh-r${r}.output`, `${sp}${v}="$${v}$${v}_fresh"`];
    };
    for (let r = 1; r <= max; r++) {
      out.push(`  # ${cycle}: round ${r} of ${max}`);
      for (const n of inner) {
        if (n.from > r) continue;
        if (n.root && r > 1 && n.lines.some((l) => /^    when:/.test(l))) throw new Error(`${name}: ${cycle}.${n.id}: the first node of a round cannot use when`);
        if (n.root && n.twin) throw new Error(`${name}: ${cycle}.${n.id}: the first node of a round cannot have a fresh twin`);
        const own = n.deps.map((d) => (ids.includes(d) ? `${d}-r${r}` : d));
        const waits = r > 1 && own.some((d) => twinned.has(logical(d)));
        const after = waits ? own.flatMap((d) => (twinned.has(logical(d)) ? [d, d.replace(/-r(\d+)$/, '-fresh-r$1')] : [d])) : own;
        const split = r > 1 && n.twin;
        const deps = (n.root ? (r === 1 ? outer : [`${cycle}-check-r${r - 1}`, ...(cont ? [`${cont}-r${r - 1}`] : []), ...outer, ...n.later]) : split ? [...new Set([...after, `${n.twin.route}-r${r}`])] : after).join(', ');
        // hb_resume: previous continues the same node's previous round; round 1 starts fresh.
        const resumed = n.resume === undefined ? n.lines : n.lines.with(n.resume, r === 1 ? '    context: fresh' : `    context: { resume: ${n.id}-r${r - 1} }`);
        const emit = (id, lines, when) => {
          const body2 = lines.slice(1).filter((l) => !/^    (depends_on: \[|hb_fresh_twin:|hb_from_round:|hb_later_after:)/.test(l) && !(when && /^    when:/.test(l))).flatMap((l) => assign(l, r)).map((l) => ref(l, r).replace(/\{\{round\}\}/g, String(r)).replace(/\{\{rounds\}\}/g, String(max)));
          const top = leading(body2);
          out.push(`  - id: ${id}`, ...top);
          if (deps) out.push(`    depends_on: [${deps}]`);
          if (n.root && r > 1) out.push(`    when: "$${cycle}-check-r${r - 1}.output == 'open'"`);
          // A node's own when that reads another node, such as the grill route (DH-1280), still holds beside the twin's route.
          const own = when && lines.find((l) => /^    when:/.test(l))?.match(/^    when: "(.*)"\s*$/)?.[1];
          const keep = own && !own.includes(`$${n.twin.route}.output`) ? `${ref(own, r)} && ` : '';
          if (when) out.push(`    when: "${keep}$${n.twin.route}-r${r}.output == '${when}'"`);
          // A node after a twinned one runs when either variant did.
          if (waits && !body2.some((l) => /^    trigger_rule:/.test(l))) out.push('    trigger_rule: none_failed_min_one_success');
          out.push(...body2.slice(top.length));
        };
        emit(`${n.id}-r${r}`, resumed, split && n.twin.resumeValue);
        if (split) emit(`${n.id}-fresh-r${r}`, n.lines.with(n.resume, '    context: fresh'), n.twin.freshValue);
      }
      out.push(`  - id: ${cycle}-check-r${r}`, ...notes, `    depends_on: [${[...leaves.map((l) => `${l}-r${r}`), ...(r > 1 ? [`${cycle}-check-r${r - 1}`] : [])].join(', ')}]`,
        '    trigger_rule: all_done', ...(guard && cont && r > 1 ? [`    when: "$${cycle}-check-r${r - 1}.output == 'open'"`] : []), '    bash: |', ...stopLine, ...(guard ? [`      if ! ${guard}; then echo failed; exit 1; fi`] : []),
        `      if ${until}; then echo settled; else echo open; fi`, '');
    }
    out.push(`  - id: ${cycle}`, ...notes, `    depends_on: [${cycle}-check-r${max}]`, '    trigger_rule: all_done', '    bash: |', ...stopLine,
      ...(guard ? [`      if ! ${guard}; then echo "${cycle} stopped: a round failed"; exit 1; fi`] : []),
      `      if ${until}; then echo "${cycle} settled"; else echo "${cycle} reached its limit of ${max} rounds without settling"; exit 1; fi`, '');
    i = end;
  }
  if (out.some((l) => /^    hb_resume:/.test(l))) throw new Error(`${name}: hb_resume is only allowed inside hb_rounds`);
  if (out.some((l) => /^    hb_(fresh_twin|from_round|later_after):/.test(l))) throw new Error(`${name}: hb_fresh_twin, hb_from_round and hb_later_after are only allowed inside hb_rounds`);
  return out.join('\n');
}

// A skill's rules as a prompt gets them: its body without the front matter, trailing blank lines dropped.
export function skillBody(text) {
  return text.replace(/\r\n/g, '\n').replace(/^---\n[^]*?\n---\n/, '').replace(/^(\s*\n)+/, '').trimEnd();
}

// {{skill-rules:NAME}} stands alone on its line and takes that line's indentation, so the body sits in the node's prompt, under a line
// that names the skill, because a step that sees rules without a name tries to load the same skill again (DH-2825).
// It is for steps that cannot load a skill themselves: Codex steps, and Claude steps that only name the skill in text.
export function inlineSkillRules(text, file, { allowed = [], releaseDir }) {
  const { owner } = parseNodes(text);
  return text.split('\n').map((line, i) => {
    const m = line.match(/^([ \t]*)\{\{skill-rules:([\w-]+)\}\}[ \t]*$/);
    const where = `${file}: ${owner[i]?.id ?? 'top level'}`;
    if (!m) {
      if (line.includes('{{skill-rules:')) throw new Error(`${where}: {{skill-rules:...}} must stand alone on its line`);
      return line;
    }
    const [, indent, name] = m;
    if (!allowed.includes(name)) throw new Error(`${where}: skill ${name} is not in archon.workflowSkills`);
    const skill = path.join(releaseDir, 'skills', name, 'SKILL.md');
    if (!exists(skill)) throw new Error(`${where}: skill ${name} has no SKILL.md in the release`);
    const body = skillBody(fs.readFileSync(skill, 'utf8'));
    // Archon reads $name as a variable and {{ }} as a token, so neither may reach a prompt.
    if (body.includes('$')) throw new Error(`${where}: skill ${name} text contains a dollar sign`);
    if (/\{\{|\}\}/.test(body)) throw new Error(`${where}: skill ${name} text contains a template token`);
    return [`The \`${name}\` skill follows, complete: do not load it again.`, ...body.split('\n')].map((l) => (l.trim() ? indent + l : '')).join('\n');
  }).join('\n');
}

// {{policy-core}} stands alone on its line and takes that line's indentation, as {{skill-rules:NAME}} does. It puts the node core (see
// nodeCore) into a prompt as text: the implement loop cannot take a systemPrompt (Archon ignores it on loop nodes) and a resumed fix
// step must not (it would replace the preset and break the session's cache).
export function inlinePolicyCore(text, file, core) {
  const { owner } = parseNodes(text);
  return text.split('\n').map((line, i) => {
    const m = line.match(/^([ \t]*)\{\{policy-core\}\}[ \t]*$/);
    if (m) return core.trimEnd().split('\n').map((l) => (l.trim() ? m[1] + l : '')).join('\n');
    if (line.includes('{{policy-core')) throw new Error(`${file}: ${owner[i]?.id ?? 'top level'}: {{policy-core}} must stand alone on its line`);
    return line;
  }).join('\n');
}

// DH-1429: {{full-only}} ... {{end-full-only}} and {{lean-only}} ... {{end-lean-only}} each stand alone on their line. A node
// in `lean` keeps its lean blocks, every other node its full ones, and every marker line is dropped. Unmatched or nested is refused.
export function renderLeanBlocks(text, file, lean = new Set()) {
  const { lines, owner } = parseNodes(text);
  const out = [];
  let open = null;
  lines.forEach((line, i) => {
    const m = line.match(/^[ \t]*\{\{(end-)?(full|lean)-only\}\}[ \t]*$/);
    const where = `${file}: ${owner[i]?.id ?? 'top level'}: line ${i + 1}`;
    if (!m) {
      if (/\{\{(end-)?(full|lean)-only\}\}/.test(line)) throw new Error(`${where}: a {{full-only}} or {{lean-only}} marker must stand alone on its line`);
      if (!open || (open.kind === 'lean') === lean.has(open.node)) out.push(line);
    } else if (!m[1]) {
      if (open) throw new Error(`${where}: {{${m[2]}-only}} opens inside the {{${open.kind}-only}} block of line ${open.line}; markers do not nest`);
      open = { kind: m[2], node: owner[i]?.id, line: i + 1 };
    } else {
      if (open?.kind !== m[2]) throw new Error(`${where}: {{end-${m[2]}-only}} has no open {{${m[2]}-only}}`);
      open = null;
    }
  });
  if (open) throw new Error(`${file}: line ${open.line}: {{${open.kind}-only}} has no {{end-${open.kind}-only}}`);
  return out.join('\n');
}

// The node IDs of one workflow that render lean: listed in `leanPrompts` and resolved to a frontier-class model. No mapping, none.
function leanNodes(manifest, models, workflow) {
  const lean = new Set();
  for (const id of manifest.leanPrompts ?? []) {
    const node = id.startsWith(`${workflow}.`) && id.slice(workflow.length + 1);
    const pick = node && models?.[workflow]?.[node];
    if (pick && modelClassOf(pick.model, manifest.modelClasses) === 'frontier') lean.add(node);
  }
  return lean;
}

// Of the steps rendered lean, those whose source has a lean block: only they got a short text (DH-2827).
function shortened(text, lean) {
  const { lines, owner } = parseNodes(text);
  const marked = new Set(lines.flatMap((l, i) => (l.trim() === '{{lean-only}}' ? [owner[i]?.id] : [])));
  return [...lean].filter((id) => marked.has(id)).sort();
}

// DH-1351: one appended policy line names the project's design reference folders, so every step that takes the policy or its
// node core finds the mockups. The video command is named only when the release ships it (read-guard built for Claude).
const FRAMES_BUILT = 'claude/hb-read-guard/skills/hb-frames/frames.mjs';
function designReferencesLine(folders, frames) {
  if (!folders?.length) return [];
  const video = frames ? ', and a video with `node .claude/skills/hb-read-guard/skills/hb-frames/frames.mjs <video>` and then Read on the frames it prints' : '';
  return [`- Design references: the project's read-only design reference folders are ${folders.map((f) => `\`${f}\``).join(', ')}. Work that has a look or a layout matches them. Read an image there with Read${video}.`];
}

// DH-1559: a pointers release tells every step that LFS files are pointer texts until filled, so none judges a pointer as the file.
function lfsPointerLine(lfs) {
  if (lfs?.needs) return [`- Git LFS pointers: in run worktrees each Git LFS file is a pointer text starting \`version https://git-lfs.github.com/spec/v1\`. Only the files \`lfs.needs\` names are filled, and only when checks run. Before viewing, judging, hashing or comparing an LFS file, get its place in the shared store with \`node ${LFS_NEEDS} path <file>\` and read it there; never write there. Report a missing object rather than judging the pointer, and never treat a pointer as the file.`];
  if (lfs?.runs !== 'pointers') return [];
  return ['- Git LFS pointers: in run worktrees each Git LFS file is a pointer text starting `version https://git-lfs.github.com/spec/v1`. The project checkSetup command, if any, fills only the files it names and only when checks run. Before viewing, judging, hashing or comparing an LFS file, fill just the files you need with `git lfs checkout <path>`, report a missing object rather than judging the pointer, and never treat a pointer as the file.'];
}

// Archon reads $name in a prompt as a variable and {{ }} as a token, and the policy reaches prompts as text, so neither may be in it.
function checkPolicyText(text, source) {
  for (const line of text.split('\n')) {
    const at = line.search(/\$|\{\{|\}\}/);
    if (at < 0) continue;
    const found = line[at] === '$' ? 'a dollar sign' : 'a template token';
    const shown = line.length <= 200 ? line : `...${line.slice(Math.max(0, at - 80), at + 80)}...`;
    throw new Error(`${source}: policy text contains ${found}: ${JSON.stringify(shown)}; Archon would read it in a prompt, so reword the line without it`);
  }
}

// A forked session on another provider, model or effort rereads everything without cache, so the build starts that
// node fresh instead and reports it. Runs on the source, where node ids are logical.
function sessionFallback(text, picks) {
  const { lines, nodes } = parseNodes(text);
  const fallbacks = [];
  const same = (a, b) => a.provider === b.provider && a.model === b.model && a.effort === b.effort;
  for (const n of nodes) {
    const source = keyValue(lines, n, 'context')?.match(RESUME)?.[1];
    if (!source || !picks[n.id] || !picks[source] || same(picks[n.id], picks[source])) continue;
    lines[n.keys.find((k) => k.name === 'context' && !k.claudeOnly).line] = `${' '.repeat(n.keyIndent)}context: fresh`;
    fallbacks.push({ node: n.id, source });
  }
  return { text: lines.join('\n'), fallbacks };
}

// A plain or quoted YAML scalar without its inline comment: `claude # x` is claude, `"0.02" # x` is 0.02.
const scalar = (v) => {
  const m = v?.match(/^(?:"([^"]*)"|'([^']*)'|(.*?))(?:\s+#.*)?$/);
  return m ? (m[1] ?? m[2] ?? m[3]) : v;
};

// The prompt or command a step runs, if it has one.
const stepBody = (n) => n.keys.find((k) => !k.claudeOnly && ['prompt', 'command'].includes(k.name));
// A node's own provider: line wins over the workflow's.
const stepProvider = (lines, n, provider) => scalar(keyValue(lines, n, 'provider')) || provider;
// The workflow's own provider, model and effort lines, which a node without its own inherits.
function topKeys(lines) {
  const top = {};
  for (const line of lines) {
    const m = /^(provider|model|effort):\s*(.*)$/.exec(line);
    if (m) top[m[1]] = scalar(m[2]);
  }
  return top;
}
// A rendered node's model: its own model: line, else the workflow's top-level one.
const stepModel = (lines, n, top) => scalar(keyValue(lines, n, 'model')) ?? top.model ?? '';
// The steps capSteps caps: a prompt or command node that is not a loop, on Claude, and not on a DeepSeek model.
// Claude Code bills a DeepSeek step at Anthropic rates, so a dollar cap there is not its price (DH-1186).
const claudeStep = (lines, n, provider, top) => !n.loop && Boolean(stepBody(n)) && stepProvider(lines, n, provider) === 'claude'
  && !onDeepseek({ provider: 'claude', model: stepModel(lines, n, top) });

// Claude stops a step at its maxBudgetUsd. Loop nodes do not get it: `archon validate workflows` on the pinned 0.14.0 says "'maxBudgetUsd' is not supported on this node type (loop) —
// it is ignored at run time" (checked 2026-11-17, no run made; an earlier read of the binary suggested otherwise, and the shipped-workflows test fails on that warning). A stepUsd cap would also cut implement steps that finish above it today (owner's decision, DH-740).
// `caps` holds the cap derived for each rendered node (DH-1051); a node it does not name keeps stepUsd. A lower cap a node already sets is kept.
export function capSteps(text, provider, stepUsd, caps = {}) {
  const { lines, nodes } = parseNodes(text);
  const top = topKeys(lines);
  for (const n of [...nodes].reverse()) {
    if (!claudeStep(lines, n, provider, top)) continue;
    const cap = caps[n.id] ?? stepUsd;
    const line = `${' '.repeat(n.keyIndent)}maxBudgetUsd: ${cap}`;
    const own = n.keys.find((k) => k.name === 'maxBudgetUsd' && !k.claudeOnly);
    // Next to the prompt, so the lines after the id (depends_on, when) keep their order.
    if (!own) lines.splice(stepBody(n).line, 0, line);
    else if (!(Number(scalar(keyValue(lines, n, 'maxBudgetUsd'))) <= cap)) lines[own.line] = line;
  }
  return lines.join('\n');
}

// The steps capSteps caps in a rendered workflow, as the step-cap derivation reads them (DH-1051): the node, its
// provider, model and effort, and the cap the workflow itself sets, if any.
function cappedSteps(text, provider) {
  const { lines, nodes } = parseNodes(text);
  const top = topKeys(lines);
  return nodes.filter((n) => claudeStep(lines, n, provider, top)).map((n) => {
    const cap = Number(scalar(keyValue(lines, n, 'maxBudgetUsd')));
    return { node: n.id, provider: 'claude', model: scalar(keyValue(lines, n, 'model')) ?? top.model ?? null,
      effort: scalar(keyValue(lines, n, 'effort')) ?? top.effort ?? null, ...(Number.isFinite(cap) && cap > 0 && { capUsd: cap }) };
  });
}

// The cap each rendered node gets in maxBudgetUsd from the release's step-caps record; null renders the configured caps alone.
const renderedCaps = (stepCaps) => (stepCaps ? Object.fromEntries(Object.entries(stepCaps).map(([workflow, caps]) =>
  [workflow, Object.fromEntries(Object.entries(caps).map(([node, c]) => [node, c.usd]))])) : null);

// DH-1051: the project's run journal with only the newest line of each run, newest last, because a resumed run appends
// lines of its own and only its newest says how the run ended.
function journalRuns(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const runs = new Map();
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row?.run !== 'string' || !row.run) continue;
    runs.delete(row.run);
    runs.set(row.run, row);
  }
  return [...runs.values()];
}

// DH-2154: the run journal the caps learn from. runs.jsonl is ignored local state, so a linked worktree has none of its
// own; there the same project folder in the main checkout is read. `file` is null when neither exists; `tried` lists the
// paths looked at for the warning, and is empty outside a linked worktree, where a missing journal is a fresh project.
function runJournal(dir) {
  const own = statePath(path.resolve(dir), 'runs.jsonl');
  if (exists(own)) return { file: own, tried: [] };
  const r = git(dir, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel');
  const [gitDir, common, top] = r.ok ? r.stdout.trim().split('\n') : [];
  if (!top || gitDir === common) return { file: null, tried: [] };
  let main;
  try {
    const project = path.join(path.dirname(common), path.relative(fs.realpathSync(top), fs.realpathSync(dir)));
    main = statePath(project, 'runs.jsonl');
  } catch { return { file: null, tried: [] }; }
  return { file: exists(main) ? main : null, tried: [own, main] };
}

// The measured samples a workflow's steps get, from the newest STEP_CAP_RUNS passed runs of that workflow whose record is
// readable, plus every run of it whose newest journal line reports a cap stop (DH-1054), which gives the stopped node's
// sample alone and is not cut by the 20-run window. A missing journal, unreadable record or unknown cost adds no sample
// and never fails the build.
function measuredSamples(runs, workflow) {
  const samples = {};
  let readable = 0;
  for (const row of [...runs].reverse()) {
    if (currentWorkflow(row.workflow) !== workflow || typeof row.artifacts !== 'string') continue;
    const stoppedNode = capStoppedNode(row.stopped);
    if (!stoppedNode && (row.verdict !== 'passed' || readable >= STEP_CAP_RUNS)) continue;
    let record;
    try { record = readJson(path.join(row.artifacts, 'run-record.json')); } catch { continue; }
    if (stoppedNode) {
      const sample = capStopSample(record, stoppedNode);
      if (sample) (samples[stoppedNode] ??= []).push(sample);
    } else {
      readable += 1;
      for (const [node, sample] of Object.entries(recordSamples(record))) (samples[node] ??= []).push(sample);
    }
  }
  return samples;
}

// The description: value of a workflow file, in the forms this reader carries byte for byte: a one-line plain value; a
// one-line single- or double-quoted value whose only escapes are \" and \\ (and '' in single quotes); or a literal block
// (| or |-) whose lines are all text. The text has no final line break. Any other form throws, naming the file, so the
// skill never shows a value the builder has changed. No description: key, or an empty value, gives null.
// shortcut: no YAML parser in the builder, so a form outside this list is refused rather than read; add a parser when a workflow needs another form.
const KEY = /^(?:description|"description"|'description'):(?=\s|$)/;
const BLANK = /^[ \t]*$/;
// A plain value cannot start with a block, anchor, alias, tag or flow indicator.
const INDICATOR = /^[|>&*!%@`[\]{},]/;

export function workflowDescription(yaml, file) {
  const lines = yaml.replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((l) => KEY.test(l));
  if (at < 0) return null;
  const refuse = () => {
    throw new Error(`${file}: the description: value is not a form the builder carries byte for byte; rewrite it as a one-line plain value, a one-line quoted value (escapes \\" and \\\\ only, or '' in single quotes), or a literal block (| or |-) with no empty line in it`);
  };
  // A value that goes on in a more-indented line below the key is not carried.
  const continued = () => {
    const next = lines.slice(at + 1).find((l) => !BLANK.test(l));
    return next !== undefined && /^[ \t]/.test(next);
  };
  const rest = lines[at].replace(KEY, '').replace(/^[ \t]+/, '');
  if (/^\|-?[ \t]*(#.*)?$/.test(rest)) {
    const region = [];
    for (const l of lines.slice(at + 1)) {
      if (/^\S/.test(l)) break; // the next key, or a comment at the left margin
      region.push(l);
    }
    // A line of spaces or tabs is content past the block's indentation, even at the end, so it is refused before the empty
    // lines after the text are dropped, as YAML drops them.
    if (region.some((l) => /^[ \t]+$/.test(l))) refuse();
    while (region.length && region.at(-1) === '') region.pop();
    if (!region.length) return null;
    if (region.includes('')) refuse();
    const ind = region[0].match(/^ */)[0].length;
    if (region.some((l) => { const ws = l.match(/^[ \t]*/)[0]; return ws.includes('\t') || ws.length < ind; })) refuse();
    return region.map((l) => l.slice(ind)).join('\n');
  }
  if (rest === '' || rest[0] === '#') {
    if (continued()) refuse();
    return null;
  }
  if (rest[0] === '"' || rest[0] === "'") {
    const q = rest[0];
    let out = '';
    let i = 1;
    for (; i < rest.length; i++) {
      const c = rest[i];
      if (c === q && (q === '"' || rest[i + 1] !== "'")) break;
      if (c === q) { out += "'"; i++; continue; } // '' is one quote in a single-quoted value
      if (c === '\\' && q === '"') {
        if (rest[i + 1] !== '"' && rest[i + 1] !== '\\') refuse();
        out += rest[++i];
        continue;
      }
      out += c;
    }
    if (i >= rest.length || !/^[ \t]*(#.*)?$/.test(rest.slice(i + 1)) || continued()) refuse();
    return out.trim() === '' ? null : out;
  }
  if (INDICATOR.test(rest) || continued()) refuse();
  const value = rest.replace(/[ \t]+#.*$/, '').trimEnd();
  return value === '' || /^(~|null|Null|NULL)$/.test(value) ? null : value;
}

// With a workflow-models.yaml, node lines and per-node skill syntax go into the source before hb_rounds expansion,
// so every round instance inherits its logical node's provider. It renders from the source files each time, so a
// learning render (`write: false`, DH-1051) reads the same sources the final one does and writes nothing.
function renderWorkflows(manifest, releaseDir, tokens, mapping, agents, stepUsd, nodeCore, { caps, write = true, sourceText, dest } = {}) {
  const { provider, workflowSkills = [] } = manifest.archon;
  const gates = {};
  const sessions = {};
  const sessionFallbacks = {};
  const descriptions = {};
  const steps = {};
  const shortSteps = {};
  const dir = path.join(releaseDir, WORKFLOW_LAYOUT.release);
  const outDir = dest ?? dir;
  const files = sourceText ? Object.keys(sourceText).map((workflow) => `${workflow}.yaml`) : walk(dir).filter((x) => x.endsWith('.yaml'));
  const name = (f) => path.basename(f, '.yaml');
  const sources = sourceText
    ? Object.fromEntries(files.map((f) => [f, sourceText[name(f)]]))
    : Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n')]));
  const models = mapping && resolveModels(mapping, Object.fromEntries(files.map((f) => [name(f), sources[f]])), manifest.archon, agents);
  const jev = manifest.jev === true;
  if (manifest.leanPrompts?.length) {
    const aiNodes = new Set(files.flatMap((f) => parseNodes(sources[f]).nodes.filter((n) => n.ai).map((n) => `${name(f)}.${n.id}`)));
    const unknown = manifest.leanPrompts.find((id) => !aiNodes.has(id));
    if (unknown !== undefined) throw new Error(`leanPrompts: ${unknown} names no AI node of a workflow in this release`);
  }
  for (const f of files) {
    for (const m of sources[f].matchAll(/\{\{skill:([\w-]+)\}\}/g)) {
      if (!workflowSkills.includes(m[1])) throw new Error(`${f}: skill ${m[1]} is not in archon.workflowSkills`);
    }
    // A marker sits where its line's own indentation belongs: keep the jev variant or the nojev one,
    // then strip the marker so no rendered workflow contains one.
    const lean = leanNodes(manifest, models, name(f));
    shortSteps[name(f)] = shortened(sources[f], lean);
    let source = inlinePolicyCore(inlineSkillRules(renderLeanBlocks(sources[f], f, lean), f, { allowed: workflowSkills, releaseDir }), f, nodeCore).split('\n')
      .filter((l) => !(jev ? /^[ \t]*#hb-nojev\b/.test(l) : /^[ \t]*#hb-jev\b/.test(l)))
      .map((l) => l.replace(/^([ \t]*)#hb-(?:jev|nojev)\b[ \t]+/, '$1'))
      .join('\n');
    // No listed plugin: the lines go before the #hb-claude rendering, so a project without any renders as if they never existed.
    if (tokens.workflowPlugins === '[]') source = source.replace(/^[ \t]*#hb-claude plugins:.*\n/gm, '');
    if (models) {
      const fb = sessionFallback(source, models[name(f)]);
      source = applyModels(fb.text, models[name(f)], provider);
      if (fb.fallbacks.length) sessionFallbacks[name(f)] = fb.fallbacks;
    } else {
      // Without a mapping a step's hb_effort hint is its effort; with one, resolveModels weighs it against the mapping.
      source = writeEffortHints(source, name(f));
    }
    let text = expandRounds(source, f);
    text = text
      .replace(/\{\{skill:([\w-]+)\}\}/g, (_, s) => (provider === 'codex' ? `$${s}` : `the ${s} skill`))
      .replace(/^(\s*)#hb-claude (.*)\n/gm, (_, indent, rest) => (provider === 'claude' ? `${indent}${rest}\n` : ''))
      // `{{model-of:<step>}}` is the provider and model of a step, as two shell words, for a script that starts an agent as
      // that step does (DH-3098). Each provider profile renders its own.
      .replace(/\{\{model-of:([\w-]+)\}\}/g, (all, step) => {
        const its = models ? models[name(f)]?.[step] : { provider, model: manifest.archon.model };
        if (!its) throw new Error(`${f}: ${all} names no AI step`);
        return [its.provider ?? provider, its.model ?? manifest.archon.model].map((word) => `'${String(word).replaceAll("'", "'\\''")}'`).join(' ');
      })
      .replace(/\{\{(\w+)\}\}/g, (all, k) => {
        if (!(k in tokens)) throw new Error(`${f}: unknown token ${all}`);
        return tokens[k];
      });
    text = addSuggestionInstructions(text);
    steps[name(f)] = cappedSteps(text, provider);
    text = capSteps(text, provider, stepUsd, caps?.[name(f)]);
    gates[name(f)] = checkGateRules(f, text);
    sessions[name(f)] = checkSessionRules(f, text);
    descriptions[name(f)] = workflowDescription(text, f);
    if (write) writeFile(path.join(outDir, f), text);
  }
  return { gates, models, sessions, sessionFallbacks, descriptions, steps, shortSteps };
}

// The pristine workflow sources of a release folder, before any render writes over them: { name: source text }.
function workflowSources(dir) {
  const root = path.join(dir, WORKFLOW_LAYOUT.release);
  return Object.fromEntries(walk(root).filter((f) => f.endsWith('.yaml'))
    .map((f) => [path.basename(f, '.yaml'), fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')]));
}

// Which model builds, and its class (DH-2821), for the release record: the implement step of hornbook-task by default and
// under each profile, the first allowed one being the default. A release without that workflow gives the model of its first
// step, or the project's own. The task script reads it to size a project that set no taskSize.
function buildModelRecord(manifest, models, profileBundle) {
  const record = (steps) => {
    const model = steps?.['hornbook-task']?.implement?.model ?? Object.values(steps ?? {}).flatMap(Object.values)[0]?.model ?? manifest.archon?.model;
    return { model: model ?? null, class: modelClassOf(model, manifest.modelClasses) };
  };
  if (!profileBundle) return { default: record(models) };
  const profiles = Object.fromEntries(profileBundle.profiles.map((p) => [p.id, record(p.models)]));
  return { default: Object.values(profiles)[0], profiles };
}

// The provider-profile bundle (DH-1169): each allowed profile rendered from the same pristine workflow sources as the
// conventional render, its step caps derived from this project's runs by the variant's own binding, and its variant
// bytes hashed beside the resolved routing, efforts, gates and sessions. `runs` are the journal runs the caps are measured
// from (none when the project turned measured caps off); `recordedCaps` reproduces a build's caps on recovery instead of
// deriving them from later runs.
function renderProfiles(manifest, runs, releaseDir, pristine, tokens, agents, stepUsd, nodeCore, recordedCaps) {
  const compiled = compileProfiles(manifest, pristine, agents);
  if (!compiled) return null;
  const shortSteps = {};
  const profiles = compiled.profiles.map((profile) => {
    const dest = path.join(releaseDir, 'provider-profiles', profile.id);
    let stepCaps = recordedCaps?.[profile.id];
    if (stepCaps === undefined) {
      const steps = renderWorkflows(manifest, releaseDir, tokens, profile.mapping, agents, stepUsd, nodeCore, { write: false, sourceText: pristine, dest }).steps;
      stepCaps = Object.fromEntries(Object.entries(steps).map(([workflow, stepsOf]) => [workflow, capsForSteps(stepsOf, measuredSamples(runs, workflow), stepUsd)]));
    }
    const facts = renderWorkflows(manifest, releaseDir, tokens, profile.mapping, agents, stepUsd, nodeCore, { caps: renderedCaps(stepCaps), sourceText: pristine, dest });
    shortSteps[profile.id] = facts.shortSteps;
    const variants = Object.fromEntries(Object.keys(pristine).map((workflow) => [workflow, hashFile(path.join(dest, `${workflow}.yaml`))]));
    return {
      id: profile.id, modelClass: profile.modelClass, accounts: profile.accounts, providers: profile.providers, efforts: profile.efforts,
      models: facts.models, gates: facts.gates, sessions: facts.sessions, sessionFallbacks: facts.sessionFallbacks, variants, stepCaps,
    };
  });
  // runtime marks the release as supporting run-time selection (DH-1170); a bundle built without it is roster-only.
  // shortSteps stays out of the bundle: its file is release content, and a new field there would keep an older release from rebuilding to its hash.
  return { bundle: { runtime: PROVIDER_SELECTION, failover: compiled.failover, profiles }, shortSteps };
}

// A plugin's Codex hooks file (DH-1618): `{"hooks": {"<event>": [{"matcher"?: string, "hooks": [{"type": "command",
// "command": string}]}]}}`. Only command handlers, since hb merges each one into .codex/hooks.json as a command.
function checkCodexHooks(cid, content, file) {
  const fail = (why) => { throw new Error(`components.${cid}: codexHooks ${file} ${why}`); };
  if (!content.files.includes(file)) fail('is not a file in the component');
  let data;
  try { data = JSON.parse(fs.readFileSync(path.join(content.root, file), 'utf8')); } catch (e) { fail(`does not parse: ${e.message}`); }
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!object(data) || !object(data.hooks)) fail('must be an object with a "hooks" object of events');
  for (const [event, groups] of Object.entries(data.hooks)) {
    if (PROTOTYPE_KEYS.has(event) || !Array.isArray(groups)) fail(`event ${event} must be an event name with a list of groups`);
    for (const g of groups) {
      if (!object(g) || (g.matcher !== undefined && typeof g.matcher !== 'string') || !Array.isArray(g.hooks)) fail(`event ${event}: every group has an optional string matcher and a "hooks" list`);
      for (const h of g.hooks) {
        if (!object(h) || h.type !== 'command' || typeof h.command !== 'string' || !h.command.trim() || Object.hasOwn(h, 'commandWindows')) fail(`event ${event}: every handler must be {"type": "command", "command": "<nonblank string>"}, with no commandWindows`);
      }
    }
  }
}

// archon.workflowPlugins names plugin components; the ones Claude workflow steps load are those enabled and built for Claude.
function resolveWorkflowPlugins(manifest, plugins) {
  const given = manifest.archon?.workflowPlugins ?? [];
  if (!Array.isArray(given)) throw new Error('archon.workflowPlugins must be an array of plugin component ids');
  const listed = [...new Set(given)];
  for (const id of listed) {
    if (manifest.components[id]?.kind !== 'plugin') throw new Error(`archon.workflowPlugins: ${JSON.stringify(id)} is not a component of kind plugin`);
  }
  return listed.flatMap((id) => plugins.filter((p) => p.id === id));
}

// guideSources is the test seam for renderGuide: when given, the skill and guide.md are built from its texts, not the builder's documents.
export async function buildRelease(dir, options = {}) {
  assertStoreSeparate(dir, userHome());
  if (!options.recovery) refuseShared(dir, 'build', options.bump ? ['--bump', options.bump] : []);
  const own = !options.recovery && ownCheckout(dir);
  // The build in hb's own source checkout writes its guide through prepareSource, so a dry run there would write (DH-2398).
  if (options.dryRun && own) throw new Error(`hb build --dry-run does not run in hb's own source checkout ${path.resolve(dir)}, where the build writes its guide; nothing written`);
  const saved = saveReleaseFiles(dir, own);
  try {
    if (options.bump) {
      const manifest = loadManifest(dir);
      if (own) prepareSourceManifest(dir, manifest.version);
      bumpVersion(dir, options.bump);
    }
    return await buildReleasePrepared(dir, options, own);
  } catch (err) {
    restoreReleaseFiles(dir, saved, err);
    throw err;
  }
}

// Recovery-only layouts (recoverRelease's tries, never a new release): `noPlan` is the layout without claude/hb-core/policy-core-parts.json,
// as releases built from DH-777 (0.12.193) until DH-1011 hold it; `noCore` is the layout without claude/hb-core/policy-core.md, as releases
// built from the settings-file change (2026-11-06) until DH-777 hold it; `legacy` is the older one, which has no core either.
// replaceUnactivated (hb upgrade): a build or installed folder at this id with other content or components, of a release no recorded state
// ever named (neverActivated), is removed and built again, and the result names it as `replaced`; without it the id is refused.
async function buildReleasePrepared(dir, { outDir, recovery = false, originalPluginSkills = false, legacy = false, noCore = false, noPlan = false, guideSources, stepCaps, profileCaps, layers, policySources, replaceUnactivated = false, dryRun = false } = {}, own = false) {
  const resolved = own ? loadManifest(dir) : undefined;
  if (own) {
    const id = releaseId(resolved);
    checkSourcePayload(path.resolve(outDir ?? statePath(dir, 'build'), id), id, resolved.version);
    checkSourcePayload(statePath(dir, 'releases', id), id, resolved.version);
    prepareSource(dir, resolved.version);
  }
  const { manifest, lock, diff } = resolved
    ? await lockManifest(dir, resolved, { write: !recovery && !dryRun })
    : await lockProject(dir, { write: !recovery && !dryRun });
  // A trial's scratch rebuild hands in the layers of the original project (null: none) and the sources of its policy lines;
  // its own copy holds every layer in a folder.
  if (layers !== undefined) manifest.layers = layers;
  if (policySources) manifest.policySources = policySources;
  const limits = resolveLimits(manifest.limits, manifestName(dir));
  const id = releaseId(manifest);
  const out = path.resolve(outDir ?? statePath(dir, 'build'), id);
  const tmp = `${out}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });

  const skills = {};
  const plugins = [];
  const codexHooks = {};
  const tools = {};
  const components = {};
  const agents = manifest.agents ?? ['claude', 'codex'];
  let policy = '';
  let policySource = 'the policy component';
  let workflows;
  // The workflows component that supplied each workflow: DH-2227 names its pinned git base in a warning, DH-2866 records it.
  const workflowComponents = {};
  const ruleSets = [];
  const worlds = [];

  for (const [cid, c] of Object.entries(manifest.components)) {
    const entry = lock.components[cid];
    const enabled = c.enabled !== false;
    components[cid] = { kind: c.kind, enabled, version: entry.version, license: entry.license, blockedBy: c.blockedBy };
    for (const f of COMPONENT_TEXTS) if (c[f] !== undefined) components[cid][f] = c[f];
    if (c.kind === 'tool') {
      tools[cid] = { version: entry.version, assets: entry.assets, bin: c.bin, repo: c.source.repo, tag: entry.tag, commit: entry.commit };
      continue;
    }
    if (!enabled) continue;
    const content = componentContent(cid, c, entry);
    if (c.kind === 'plugin') {
      if (agents.includes('claude')) {
        copyComponent(content, path.join(tmp, 'claude', `hb-${cid}`), c.overlay);
        plugins.push({ id: cid, dir: `hb-${cid}`, name: readJson(path.join(tmp, 'claude', `hb-${cid}`, '.claude-plugin/plugin.json')).name });
      }
      for (const s of c.codexSkills ?? []) {
        const files = content.files.filter((f) => f.startsWith(`skills/${s}/`));
        for (const f of files) copyFile(path.join(content.root, f), path.join(tmp, 'skills', f.slice('skills/'.length)));
        skills[s] = { surfaces: ['codex'], component: cid, reuse: false };
      }
      for (const file of content.files) {
        if (!file.startsWith('skills/') || !file.endsWith('/SKILL.md')) continue;
        const skill = file.slice('skills/'.length, -'/SKILL.md'.length);
        const copies = [];
        if (agents.includes('claude')) copies.push(path.join(tmp, 'claude', `hb-${cid}`, file));
        if (c.codexSkills?.some(s => file.startsWith(`skills/${s}/`))) copies.push(path.join(tmp, file));
        if (!copies.length) continue;
        const text = fs.readFileSync(copies[0], 'utf8');
        const packaged = recovery && originalPluginSkills ? text : packagedPluginSkill(entry, file, text);
        if (packaged !== text) for (const copy of copies) writeFile(copy, packaged);
        if (!recovery && !statesWhenToUse(skillDescription(packaged))) console.error(skillConditionWarning(skill, cid));
      }
      if (c.codexHooks !== undefined && agents.includes('codex')) {
        checkCodexHooks(cid, content, c.codexHooks);
        const folder = path.posix.dirname(c.codexHooks);
        const prefix = folder === '.' ? '' : `${folder}/`;
        for (const f of content.files.filter((x) => x.startsWith(prefix))) copyFile(path.join(content.root, f), path.join(tmp, 'codex-hooks', cid, f.slice(prefix.length)));
        codexHooks[cid] = path.posix.basename(c.codexHooks);
      }
    } else if (c.kind === 'skills') {
      copyComponent(content, path.join(tmp, 'skills'));
      for (const s of new Set(content.files.map((f) => f.split('/')[0]))) {
        skills[s] = { surfaces: agents, component: cid, reuse: c.reuse === 'user-if-identical' };
        // DH-2402: warn, never refuse, when a skill's description does not say when to use it; only a folder with a SKILL.md is a skill.
        if (!recovery && content.files.includes(`${s}/SKILL.md`) &&
          !statesWhenToUse(skillDescription(fs.readFileSync(path.join(tmp, 'skills', s, 'SKILL.md'), 'utf8')))) console.error(skillConditionWarning(s, cid));
      }
    } else if (c.kind === 'workflows') {
      const oldWorkflow = content.files.find((f) => f.endsWith('.yaml') && currentWorkflow(path.basename(f, '.yaml')) !== path.basename(f, '.yaml'));
      const oldGate = content.files.includes('.shared/gate.mjs') &&
        fs.readFileSync(path.join(content.root, '.shared/gate.mjs'), 'utf8').includes(`const SHARED = '${OLD_WORKFLOW_LAYOUT.installed}/.shared'`);
      if (oldWorkflow || oldGate) throw new Error([
        `components.${cid}: ${oldWorkflow ?? '.shared/gate.mjs'} uses the old workflow layout. Select a workflow component source or base revision that ships the renamed workflows and shared gates.`,
        ...workflowMigration(manifestName(dir)),
      ].join('\n'));
      // A second workflows component may add workflows but not silently replace one.
      for (const f of content.files) {
        if (exists(path.join(tmp, 'archon/hornbook', f))) throw new Error(`${cid}: ${f} is already provided by another workflows component; choose another path for the new component`);
      }
      copyComponent(content, path.join(tmp, 'archon/hornbook'));
      for (const f of content.files.filter((x) => x.endsWith('.yaml'))) workflowComponents[path.basename(f, '.yaml')] = cid;
      workflows = { ...c, shared: { ...workflows?.shared, ...c.shared } };
    } else if (c.kind === 'backlog') {
      if (exists(path.join(tmp, 'bin'))) throw new Error(`${cid}: only one backlog component is allowed`);
      copyComponent(content, path.join(tmp, 'bin'));
    } else if (c.kind === 'backlog-rules') {
      copyComponent(content, path.join(tmp, 'rules', cid));
      ruleSets.push(cid);
    } else if (c.kind === 'policy') {
      policy = fs.readFileSync(path.join(content.root, 'policy.md'), 'utf8').replace(/\r\n/g, '\n');
      policySource = `policy component ${cid} (policy.md)`;
    } else if (c.kind === 'worlds' && cid !== SHIPPED_COMPONENT) worlds.push(...takeWorlds(cid, c, content, { project: dir, out: tmp, taken: worlds }));
  }
  const workflowPlugins = resolveWorkflowPlugins(manifest, plugins);
  const componentPolicy = policy;
  const settingLines = { designReferences: designReferencesLine(manifest.designReferences, exists(path.join(tmp, FRAMES_BUILT))), [manifest.lfs?.needs ? 'lfs.needs' : 'lfs.runs']: lfsPointerLine(manifest.lfs) };
  const appended = [...(manifest.policy?.append ?? []), ...Object.values(settingLines).flat()];
  for (const line of appended) policy += `\n${line}\n`;
  if (!policy) throw new Error('a policy component is required');
  // A recovery rebuild reproduces a release as it was built, so it never refuses a policy an older builder accepted.
  if (!recovery) {
    checkPolicyText(componentPolicy, policySource);
    appended.forEach((line, i) => checkPolicyText(line, `${manifestName(dir)} policy.append line ${i + 1}`));
  }
  writeFile(path.join(tmp, 'policy.md'), policy);
  const node = nodeCore(componentPolicy, appended);
  let startupRules;
  if (agents.includes('claude') && exists(path.join(tmp, 'claude/hb-core'))) {
    writeFile(path.join(tmp, 'claude/hb-core/policy.md'), policy);
    // Before the content hash and the core digest, so a recovery layout hashes as the release did without the file.
    if (!(legacy || noCore)) {
      const core = policyCore(componentPolicy, appended);
      writeFile(path.join(tmp, 'claude/hb-core/policy-core.md'), core.text);
      const room = manifest.policy?.summary === 'short' ? SESSION_CONTEXT_LIMIT - SHORT_SUMMARY : SESSION_CONTEXT_BUDGET;
      const parts = policyCoreParts(componentPolicy, appended, room);
      const sources = [...manifest.policySources.lines, ...Object.entries(settingLines).flatMap(([setting, lines]) => lines.map(() => ({ owner: 'base', at: `the setting ${setting}` })))];
      if (!noPlan) startupRules = startupShares(core, parts.omitted, sources.map((s, i) => ({ ...s, bytes: Buffer.byteLength(appended[i]) + 2 })), room);
      if (!recovery) {
        try { checkPolicyCore(core, startupRules, appended.length, manifest.policy?.overflow === 'stop' && manifest.policySources.overflow); }
        catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
      }
      // The hook follows this plan; policy-core.md stays the whole text, for workflow steps and for recovery (DH-1011).
      if (!noPlan) writeJson(path.join(tmp, 'claude/hb-core', POLICY_PARTS_FILE), parts);
    }
  }

  // The half-life the task script reads (hb task optimise list); written before the hash, so changing it makes a new release.
  const halfLife = manifest.optimisation?.halfLifeDays;
  if (halfLife !== undefined && exists(path.join(tmp, 'bin'))) writeJson(path.join(tmp, 'bin/optimisation-setting.json'), { halfLifeDays: halfLife });
  const backlog = exists(path.join(tmp, 'bin')) ? { scriptHash: treeHash(path.join(tmp, 'bin')), rules: ruleSets } : null;
  if (backlog) checkRuleIds(tmp);

  // The limits file is written before the hashes, so changing any limit changes the release: below, with the step caps
  // derived from the project's runs when it has workflows, or at the end of that block when it has none.
  // The Jev switch is the configured one, in release.json and in the settings file. The marker, which jev-check reads, is written
  // for every Jev release; the legacy layout (recoverRelease's third try) writes it only with a workflows component, as releases
  // built before this did, so their content hashes the same.
  const jev = manifest.jev === true;
  // A declared `checks: none` ships an empty shared check map, so every consumer that reads a check map keeps refusing
  // `no-checks`; the declaration travels in its own record, which names the manifest file and line that carried it.
  const checksNone = manifest.checks === 'none' ? manifest.checksNone ?? null : null;
  const checksMap = manifest.checks === 'none' ? {} : manifest.checkTiers?.full ?? manifest.checks ?? {};
  // A declared release writes its empty check map and its declaration with or without a workflows component, beside the
  // limits file: every refusal and hb doctor read the declaration from the active release, and a declared project may
  // carry only a policy and a backlog.
  if (checksNone) {
    writeJson(path.join(tmp, 'archon/hornbook/.shared/checks.json'), checksMap);
    writeJson(path.join(tmp, 'archon/hornbook/.shared/checks-declaration.json'), { checks: 'none', ...checksNone });
  }
  // The settings file hashes the retrospective setting and the Jev switch, Jev off included, so release.json cannot change either
  // unseen. The legacy layout (recoverRelease's third try) writes it only when the manifest sets an improvement, as before.
  if (!legacy || manifest.improvement !== undefined) writeJson(path.join(tmp, SETTINGS_FILE), { improvement: manifest.improvement ?? null, jev });
  if (jev && (workflows || !legacy)) writeJson(path.join(tmp, JEV_MARKER), { enabled: true });
  // Only with pins: a base that moves changes this file, so it changes the release, even when no installed file does.
  if (lock.bases) writeJson(path.join(tmp, BASES_FILE), lock.bases);
  const builder = builderIdentity();
  let gates = {};
  let sessions = {};
  let sessionFallbacks = {};
  let models;
  let modelSource = null;
  let modelSetIgnored;
  let descriptions = {};
  let profileBundle = null;
  let shortSteps = null;
  if (workflows) {
    // A project's own workflow-models.yaml wins over the manifest's modelSet.
    const file = readModels(dir, providerTable(manifest));
    const set = manifest.modelSet ?? null;
    const mapping = file ?? (set ? readModelSet(set) : null);
    if (mapping) modelSource = file ? MODELS_FILE : `set:${set}`;
    if (file && set) modelSetIgnored = set;
    for (const [sub, from] of Object.entries(workflows.shared ?? {})) {
      const [cid, rel] = from.split(':');
      const src = componentContent(cid, manifest.components[cid], lock.components[cid]);
      for (const f of src.files.filter((x) => x.startsWith(`${rel}/`))) {
        copyFile(path.join(src.root, f), path.join(tmp, 'archon/hornbook/.shared', sub, f.slice(rel.length + 1)));
      }
    }
    // The whole built policy stays in the workflow folder; every AI step gets the node core in its text or its systemPrompt.
    writeFile(path.join(tmp, 'archon/hornbook/.shared/policy.md'), policy);
    writeJson(path.join(tmp, 'archon/hornbook/.shared/checks.json'), checksMap);
    const needs = manifest.lfs?.needs;
    if (needs && !exists(path.join(tmp, 'archon/hornbook/.shared', path.basename(LFS_NEEDS)))) throw new Error(`${manifestName(dir)}: lfs.needs needs a workflows component that ships ${path.basename(LFS_NEEDS)}; update the pinned one with hb upgrade`);
    const checkSetup = needs ? needsSetup(manifest.checkSetup) : manifest.checkSetup;
    if (checkSetup !== undefined) writeJson(path.join(tmp, 'archon/hornbook/.shared/check-setup.json'), checkSetup);
    if (manifest.lfs !== undefined) writeJson(path.join(tmp, 'archon/hornbook/.shared/lfs.json'), needs ? { runs: 'pointers', needs } : manifest.lfs);
    if (manifest.disk !== undefined) writeJson(path.join(tmp, 'archon/hornbook/.shared/disk.json'), manifest.disk);
    if (manifest.checkTiers) writeJson(path.join(tmp, 'archon/hornbook/.shared/check-tiers.json'), manifest.checkTiers);
    if (Object.keys(manifest.hostCheckOmitEnv ?? {}).length) writeJson(path.join(tmp, 'archon/hornbook/.shared/host-check-omit-env.json'), manifest.hostCheckOmitEnv);
    writeJson(path.join(tmp, 'archon/hornbook/.shared/test-budget.json'), manifest.testBudget ?? {});
    writeJson(path.join(tmp, 'archon/hornbook/.shared/check-limit.json'), { seconds: checkLimitSeconds(manifest), quiet: manifest.checkQuietSeconds });
    writeJson(path.join(tmp, 'archon/hornbook/.shared/identity.json'), {
      release: id, lockFingerprint: lock.fingerprint, provider: manifest.archon.provider,
      model: manifest.archon.model, effort: manifest.archon.effort, ...(modelSource && { modelSource }),
    });
    const renderTokens = () => ({
      provider: manifest.archon.provider, model: manifest.archon.model, effort: manifest.archon.effort, groomProofCommand: GROOM_SURFACE_PROOF_COMMAND,
      workflowPlugins: `[${workflowPlugins.map((p) => JSON.stringify(`${p.name}@skills-dir`)).join(', ')}]`,
      implementMaxTries: manifest.implementMaxTries ?? 20, releaseId: id, coreDigest: coreDigest(tmp), policy: JSON.stringify(node),
    });
    // Before the conventional render writes over them, so every profile renders from the same sources it did.
    const pristine = workflowSources(tmp);
    // DH-1421: once per workflow from the pristine sources, since renderWorkflows runs again for each provider profile.
    // A pinned git base's workflows, which the project cannot edit, are summed up in one line per base (DH-2227).
    if (!recovery) {
      const fromBases = {};
      for (const [name, yaml] of Object.entries(pristine)) {
        const missing = aboutProblems(name, yaml);
        if (!missing.length) continue;
        const ref = manifest.componentBases?.[workflowComponents[name]];
        if (ref) (fromBases[ref] ??= []).push(name);
        else console.error(`hb: ${name} has no # hb:about line for ${missing.join(', ')}; the hb-archon skill says how to write one.`);
      }
      for (const [ref, names] of Object.entries(fromBases)) {
        console.error(`hb: ${names.length} workflows of the pinned base ${ref} (${manifest.bases[ref].version}) have no # hb:about lines (${names.join(', ')}); a newer pin of that base may have them.`);
      }
    }
    // DH-1051: the caps follow what each step has cost in this project's newest passed runs, and they are release content,
    // so a first render with the configured caps alone learns each workflow's capped Claude steps; the record then goes
    // into the limits file, whose hash the second render's core digest carries. A recovery rebuild reproduces the record
    // its release was built with (or none, for a release built before derived caps), never deriving from later runs.
    // With deriveStepCaps false no run is read, so every step records its configured cap with no sample (DH-1645).
    const journal = limits.deriveStepCaps ? runJournal(dir) : { file: null, tried: [] };
    const runs = journal.file ? journalRuns(journal.file) : [];
    if (!recovery && journal.file) console.error(`hb: step caps learned from ${journal.file} (${runs.length} runs)`);
    else if (!recovery && journal.tried.length) console.error(`hb: no run journal at ${journal.tried.join(' or ')}; every capped step keeps its configured cap (stepUsd ${limits.stepUsd} USD)`);
    if (stepCaps === undefined) {
      const configured = renderWorkflows(manifest, tmp, renderTokens(), mapping, agents, limits.stepUsd, node, { write: false }).steps;
      stepCaps = Object.fromEntries(Object.entries(configured).map(([workflow, steps]) => [workflow, capsForSteps(steps, measuredSamples(runs, workflow), limits.stepUsd)]));
    }
    writeJson(path.join(tmp, LIMITS_FILE), stepCaps ? { ...limits, stepCaps } : limits);
    const rendered = renderWorkflows(manifest, tmp, renderTokens(), mapping, agents, limits.stepUsd, node, { caps: renderedCaps(stepCaps) });
    ({ gates, models, sessions, sessionFallbacks, descriptions } = rendered);
    shortSteps = { default: rendered.shortSteps };
    // The profile variants live outside the installed workflow tree, so ordinary discovery keeps seeing the conventional render only.
    if (manifest.providerProfiles) {
      const profiled = renderProfiles(manifest, runs, tmp, pristine, renderTokens(), agents, limits.stepUsd, node, profileCaps);
      profileBundle = profiled?.bundle ?? null;
      if (profiled) shortSteps.profiles = profiled.shortSteps;
      writeJson(path.join(tmp, PROFILES_FILE), profileBundle);
    }
  } else {
    writeJson(path.join(tmp, LIMITS_FILE), limits);
  }

  // The built-in hb-guide skill has no component: nothing enables, disables or versions it. Its files are left out of
  // the content hash below, so rebuilding a release with newer guide documents keeps the same release content.
  if (exists(path.join(tmp, 'skills/hb-guide')) || exists(path.join(tmp, 'claude/hb-guide'))) {
    throw new Error(`a component already provides hb-guide, which the builder reserves for the agent guide; rename that component's skill or plugin`);
  }
  const guideDocs = guideSources ?? readGuideSources();
  const guide = renderGuide({
    id, lockFingerprint: lock.fingerprint, builder: { version: builder.version }, components, gates, descriptions,
    checks: checksMap, checksNone, layers: manifest.layers,
  }, guideDocs);
  // DH-1123: LF whatever the builder checkout's line endings (core.autocrlf), so every machine installs the same bytes.
  const lf = (text) => text.replace(/\r\n/g, '\n');
  writeFile(path.join(tmp, GUIDE_DIR, 'SKILL.md'), lf(guide.skill));
  writeFile(path.join(tmp, GUIDE_DIR, 'guide.md'), lf(guide.guide));
  skills['hb-guide'] = { surfaces: agents, reuse: false };

  writeFile(path.join(tmp, 'model-guidance.json'), lf(fs.readFileSync(path.join(builderRoot, 'docs/model-guidance.json'), 'utf8')));
  if (manifest.taskRunLimit !== undefined) writeJson(path.join(tmp, 'task-run-limit.json'), manifest.taskRunLimit);

  const content = treeHash(tmp, walk(tmp).filter((f) => !f.startsWith(GUIDE_DIR)));
  // After the hash, like the guide: the licence files are not release content (isLicenceFile), so older releases still rebuild to their content.
  const licences = collectLicences(manifest, lock);
  for (const l of licences) if (l.text !== null) writeFile(path.join(tmp, LICENCE_DIR, l.id, l.file), l.text);
  writeFile(path.join(tmp, LICENCE_MANIFEST), renderLicenseManifest(readOwnLicence(), licences));
  writeJson(path.join(tmp, RELEASE_LOCK), lock);
  const costsFile = path.join(builderRoot, 'docs/costs.md');
  const estimate = estimateFromCosts(exists(costsFile) ? fs.readFileSync(costsFile, 'utf8') : '');
  // Recorded only where the project (or its profile) sets the key, so other projects' release.json stays as it was.
  const archon = manifest.archon?.workflowPlugins === undefined ? manifest.archon : { ...manifest.archon, workflowPlugins: workflowPlugins.map((p) => p.id) };
  const buildModels = buildModelRecord(manifest, models, profileBundle);
  writeJson(path.join(tmp, 'release.json'), {
    id, name: manifest.name, version: manifest.version, content, lockFingerprint: lock.fingerprint, builder,
    components, plugins, skills, tools, gates, sessions, sessionFallbacks, agents, backlog,
    ...(checksNone && { checks: 'none' }),
    // DH-2866: only for a project on a ready-made harness, so other projects' release.json stays as it was.
    ...(manifest.layers && { layers: manifest.layers,
      workflows: Object.fromEntries(Object.entries(descriptions).map(([name, description]) => [name, { component: workflowComponents[name], description }])) }),
    ...(Object.keys(codexHooks).length && { codexHooks }),
    ...(worlds.length && { worlds }),
    improvement: manifest.improvement ?? null, jev, estimate,
    ...(stepCaps && { stepCaps }),
    // The mirror of the hashed bundle in provider-profiles.json; host verification refuses a disagreement (DH-1169).
    ...(profileBundle && { providerProfiles: profileBundle }),
    buildModels,
    ...(startupRules && { startupRules }),
    // The steps with the short text, by default and for each profile (DH-2827). For display only: no gate, check or verdict reads it.
    ...(shortSteps && { shortSteps }),
    // The release commands as the manifest sets them, so hb release can name a change to them (DH-1041); release.include
    // is a staging path, not a command.
    release: { checks: manifest.release?.checks ?? {}, after: manifest.release?.after ?? [] },
    archon: models ? { ...archon, models, modelSource, providers: [...new Set([manifest.archon.provider, ...Object.values(models).flatMap((w) => Object.values(w).map((m) => m.provider))])] } : archon,
  });
  const source = { ...(modelSource && { modelSource }), ...(modelSetIgnored && { modelSetIgnored }) };
  let replaced = null;
  if (replaceUnactivated) {
    const left = [out, statePath(dir, 'releases', id)].filter((d) => exists(d));
    const differs = (was) => was?.content !== content || componentChanges(was, { components, tools, skills }).length > 0;
    if (left.some((d) => differs(readJson(path.join(d, 'release.json'), null))) && neverActivated(dir, id)) {
      for (const d of left) fs.rmSync(d, { recursive: true, force: true });
      replaced = id;
    }
  }
  if (exists(out)) {
    const existing = readJson(path.join(out, 'release.json'));
    // The stored folder is never rewritten, because runs verify against it. Newer guide documents are reported, not copied in.
    const guideDiffers = existing.content === content && !sameGuide(tmp, out);
    fs.rmSync(tmp, { recursive: true, force: true });
    // The setting is checked first, so a rebuild with another setting gets the setting message; the content differs by it too.
    const sameSetting = JSON.stringify(existing.improvement ?? null) === JSON.stringify(manifest.improvement ?? null) && (existing.jev === true) === jev;
    if (!sameSetting) throw new Error(`${id} already exists with a different improvement or jev setting; bump the version`);
    if (existing.content !== content) throw new Error(`${id} already exists with different content; bump the version`);
    // The record is outside the content hash. A release built before hb wrote it has none, and still rebuilds.
    if (existing.buildModels && JSON.stringify(existing.buildModels) !== JSON.stringify(buildModels)) throw new Error(`${id} already exists with a different modelClasses setting; bump the version`);
    return { id, dir: out, diff, unchanged: true, guideDiffers, sessionFallbacks: existing.sessionFallbacks ?? {}, startupRules, ...source };
  }
  if (!recovery && !dryRun) writeFile(statePath(dir, '.gitignore'), HARNESS_GITIGNORE);
  fs.renameSync(tmp, out);
  if (own) checkSourcePayload(out, id, manifest.version);
  return { id, dir: out, diff, unchanged: false, sessionFallbacks, startupRules, ...source, ...(replaced && { replaced }) };
}

// Built-in and component grooming rules share one id space. A rule id is read from the source text and never by importing
// the file: a backlog-rules component is project content and must not run in the builder process (DH-1039).
const literalIds = (text) => [...text.matchAll(/\bid\s*:\s*(['"])([^'"\n]+)\1\s*(?=[,}])/g)].map((m) => m[2]);

function ruleIds(file, text) {
  const ids = literalIds(text);
  if (!ids.length) throw new Error(`${file}: no literal rule id; write every rule id as a literal, like { id: 'name', check: ... }, because the build reads rule ids from the file text and does not execute the file`);
  return ids;
}

function checkRuleIds(releaseDir) {
  const builtinFile = 'bin/lib/groom.mjs';
  const text = fs.readFileSync(path.join(releaseDir, builtinFile), 'utf8');
  // Only the BUILTIN list holds rules; another object in the file, such as the actor { id: 'pool:agents' }, is not a rule.
  const at = text.indexOf('export const BUILTIN');
  const end = at < 0 ? -1 : text.indexOf('\n];', at);
  const seen = new Map(ruleIds(builtinFile, end < 0 ? '' : text.slice(at, end)).map((id) => [id, 'backlog']));
  for (const set of exists(path.join(releaseDir, 'rules')) ? fs.readdirSync(path.join(releaseDir, 'rules')).sort() : []) {
    for (const f of walk(path.join(releaseDir, 'rules', set)).filter((x) => x.endsWith('.mjs'))) {
      const file = `rules/${set}/${f}`;
      for (const id of ruleIds(file, fs.readFileSync(path.join(releaseDir, file), 'utf8'))) {
        if (seen.has(id)) throw new Error(`grooming rule ${id} from ${set} duplicates one from ${seen.get(id)}`);
        seen.set(id, set);
      }
    }
  }
}

// hb build --dry-run (DH-2398): the real build, every rule included, into a scratch folder under the temporary folder (TMPDIR),
// with no lock, state folder or release written in the project; the scratch folder goes on success and on refusal.
// `setup` says what hb apply would then add, change and remove (DH-2567), read before the scratch folder goes.
export async function dryRunBuild(dir) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-dry-run-'));
  try {
    const built = await buildRelease(dir, { outDir: scratch, dryRun: true });
    let setup;
    // The build itself passed: what stops hb apply on it, such as a stray file among a component's skills, is named and not thrown.
    try { setup = setupPreview(dir, built.dir); }
    catch (e) { setup = { files: [], lines: ['No list: hb apply would stop at the error under refused.'], refused: [e.message.replaceAll(built.dir, built.id)] }; }
    return { ...built, setup };
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

// Puts an active release folder back that is missing or lost files: true when a rebuild gave them, 'history' when the project's own
// Git history did, false when nothing was missing. Files that are there are never written again: a folder with a changed or an
// added file stays as it is, and the error names the step for it (DH-3189).
export async function recoverRelease(project) {
  const active = readJson(statePath(project, 'active.json'), {});
  if (!active.release) return false;
  const dest = releasePath(project, active.release);
  forgetWhole();
  const entry = () => fs.lstatSync(dest, { throwIfNoEntry: false });
  const altered = (fault) => Object.assign(new Error(`active release ${active.release} is not whole, and ${fault}; hb changed nothing; next: ${releaseDamage(project)?.step}`), { altered: true });
  const current = entry();
  if (current && !current.isDirectory()) throw altered('its place is taken by a file or link');
  if (isWhole(dest)) return false;
  if (!active.content) throw new Error(`active release ${active.release} has no content hash; reinstall it`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const beside = fs.mkdtempSync(path.join(path.dirname(dest), '.rebuild-'));
  try {
    const copy = path.join(beside, active.release);
    const from = await savedRelease(project, active, copy, exists(dest) ? 'not whole' : 'missing');
    const confirmed = () => {
      if (!recorded(dest, active)) throw new Error(`active release ${active.release} is still not whole after repair; next: ${releaseDamage(project)?.step ?? 'run hb doctor'}`);
      return from;
    };
    if (!entry()) {
      // Another command may put the folder back in this moment; its files are then compared like any others.
      try { fs.renameSync(copy, dest); } catch (e) { if (!entry()) throw e; }
      if (!exists(copy)) return confirmed();
    }
    // The files that are left go over the copy. What that gives is the release only when each of them is one of its own, unchanged.
    try { copyFolder(dest, copy); } catch { throw altered('a file or folder in it cannot be copied'); }
    if (!recorded(copy, active)) throw altered('a file in it was changed or added');
    // Its record comes last: an interrupted repair leaves a folder that the next command completes.
    const lost = walk(copy).filter((f) => !exists(path.join(dest, f))).sort((a, b) => (a === 'release.json') - (b === 'release.json'));
    for (const f of lost) {
      fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
      fs.renameSync(path.join(copy, f), path.join(dest, f));
    }
    return confirmed();
  } finally { fs.rmSync(beside, { recursive: true, force: true }); }
}

// Writes the active release as active.json records it to the new folder `copy`: true from a rebuild, 'history' from Git. Throws when
// neither gives it; `state` says what is wrong with the folder in use.
async function savedRelease(project, active, copy, state) {
  const temps = [];
  // A rebuild in its own temp folder: its result when its content and lock are the recorded ones, otherwise null.
  // A release reproduces the step caps it was built with, and a release built before derived caps has none (DH-1051).
  const rebuild = async (layout) => {
    const saved = readJson(lockPath(project));
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-recovery-'));
    temps.push(temp);
    const result = await buildRelease(project, { outDir: temp, recovery: true, stepCaps: active.stepCaps ?? null, profileCaps: active.providerProfileCaps ?? null, ...layout });
    const release = readJson(path.join(result.dir, 'release.json'));
    const rebuiltLock = readJson(path.join(result.dir, RELEASE_LOCK));
    return result.id === active.release && release.content === active.content && JSON.stringify(saved) === JSON.stringify(rebuiltLock) ? result : null;
  };
  try {
    // The project's own history first: it holds the saved files to the last byte, the cost estimate that a rebuild cannot know among
    // them, and it gives a rolled back release at once (DH-2853).
    const history = restoreActiveRelease(project, active, copy);
    if (history.restored) return 'history';
    // The current layout first; then the one without the policy plan, for a release built from DH-777 until DH-1011; then the one without
    // the policy core, for a release built from 2026-11-06 until DH-777; then the legacy one (no core, and no settings file or marker for
    // every Jev project). A layout helps only a release whose builder output differs from today's by those files alone: builder-owned files
    // such as docs/model-guidance.json are hashed too.
    let result = null, failed = null;
    try { result = (await rebuild({})) ?? (await rebuild({ originalPluginSkills: true })) ?? (await rebuild({ noPlan: true })) ?? (await rebuild({ noCore: true })) ?? (await rebuild({ legacy: true })); } catch (e) { failed = e; }
    if (!result) throw new Error(recoveryFailure(project, active, failed?.message ?? 'rebuilt release content or lock mismatch', history, state), { cause: failed ?? undefined });
    copyFolder(result.dir, copy);
    // Recovery cannot establish the original release's cost evidence.
    const metadata = readJson(path.join(copy, 'release.json'));
    delete metadata.estimate;
    writeJson(path.join(copy, 'release.json'), metadata);
    return true;
  } finally { for (const temp of temps) fs.rmSync(temp, { recursive: true, force: true }); }
}

export function bumpVersion(dir, part) {
  const m = readProjectManifest(dir);
  const v = m.version.split('.').map(Number);
  const i = ['major', 'minor', 'patch'].indexOf(part);
  if (i < 0) throw new Error(`unknown bump ${part}`);
  v[i] += 1;
  v.fill(0, i + 1);
  m.version = v.join('.');
  writeProjectManifest(dir, m);
}
