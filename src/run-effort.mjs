// The effort a run's steps get, and the workflow source written with it.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeLoginCommand, removedNote } from './claude-config.mjs';
import { DEEPSEEK, EFFORTS, PROVIDER_TABLE, nodePlugins, onDeepseek, parseNodes } from './models.mjs';
import { resolveRunProfile, variantText, writeProfileWorkflowSource } from './provider-profiles.mjs';
import { releasePath } from './project.mjs';
import { INTEGRATE } from './integrate.mjs';
import { exists } from './util.mjs';
import { currentWorkflow, workflowFile, workflowLayout } from './names.mjs';
import { lessThinking } from './economy-savings.mjs';
import { removeTempDir } from './run-preflight.mjs';
import { activeRelease } from './archon.mjs';
import { sha256 } from './run-proposal.mjs';
import { workflowEstimate } from './run-prepare.mjs';

const minutesText = (seconds) => {
  const total = Math.round(Number(seconds) / 60);
  if (!Number.isFinite(total) || total < 0) return 'unknown';
  if (total < 1) return '<1m';
  return total >= 60 ? `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m` : `${total}m`;
};

const scalar = (text) => {
  const value = String(text ?? '').trim();
  const match = /^(?:"([^"]*)"|'([^']*)'|(.*?))(?:\s+#.*)?$/.exec(value);
  return match ? (match[1] ?? match[2] ?? match[3]) : value;
};

// The AI steps of a rendered workflow file. A mapped release writes provider/model next to each AI node; an unmapped one
// has only the file's top level, filled from the manifest's archon, which applies to every step. The per-node line wins,
// exactly as Archon reads it. `capped` is true for a Claude step that is not a loop and carries its own maxBudgetUsd:
// the only step Archon stops inside the step at a dollar cap. A step that runs a saved command starts a model too, but
// parseNodes does not mark it `ai`: the models file does not reach it (DH-2626).
export function renderedSteps(text) {
  const parsed = parseNodes(text);
  const { lines, nodes } = parsed;
  const top = {};
  for (const line of lines) {
    const m = /^(["']?)(provider|model|effort)\1:\s*(.*)$/.exec(line);
    if (m) top[m[2]] = scalar(m[3]);
  }
  const own = (node, name) => {
    const key = node.keys.find((k) => k.name === name && !k.claudeOnly);
    return key ? scalar((lines[key.line].match(/:\s*(.*)$/) ?? [])[1]) : undefined;
  };
  return nodes.filter((n) => n.ai || n.keys.some((k) => k.name === 'command' && !k.claudeOnly)).map((node) => {
    const provider = own(node, 'provider') ?? top.provider ?? 'unknown';
    const plugins = provider === 'claude' && !node.loop ? nodePlugins(parsed, node) : [];
    return {
      node: node.id,
      provider,
      model: own(node, 'model') ?? top.model ?? 'unknown',
      loop: node.loop,
      capped: provider === 'claude' && !node.loop && node.keys.some((k) => k.name === 'maxBudgetUsd' && !k.claudeOnly),
      ...(plugins.length && { plugins }),
    };
  });
}

// The effort a task's card names, validated: an empty value reads as absent, and a hand-edited value outside the levels
// is refused before any launch. The field is not versioned, so setting it leaves the task's approval as it is.
export function cardEffort(shown) {
  const raw = shown?.meta?.effort;
  const level = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!level) return null;
  if (!EFFORTS.includes(level)) throw new Error(`${shown.id} names effort ${JSON.stringify(raw)} on its card; use one of ${EFFORTS.join(', ')}. Correct it and save: hb task save ${shown.id} --as <actor>`);
  return level;
}

function workflowEffort(text, release) {
  return parseNodes(text).lines.map((line) => line.match(/^effort:\s*(\S+)/)).find(Boolean)?.[1] ?? release.archon?.effort;
}

// The text a run starts from: the selected profile's compiled variant, or the release's own workflow.
const releaseText = (releaseDir, workflow, profile) =>
  profile ? variantText(releaseDir, profile, workflow) : fs.readFileSync(workflowFile(releaseDir, workflow), 'utf8');

// The effort a run is told it starts with, which its provenance records. An inherited HB_RUN_EFFORT is replaced, or
// dropped when the release names no level.
export function withEffort({ HB_RUN_EFFORT: _inherited, ...env }, { level, source }) {
  return level ? { ...env, HB_RUN_EFFORT: `${level} (${source})` } : env;
}

// The build a launch of this release starts with (DH-2925): the run's level, the build step's own one where a model mapping
// gave it another, its provider, and the steps that got a short text. A loop step has no level of its own.
function buildStart(project, release, selection, workflow) {
  const text = releaseText(releasePath(project, release.id), workflow, selection?.id);
  const level = workflowEffort(text, release);
  const { lines, nodes } = parseNodes(text);
  const node = nodes.find((n) => n.id === 'implement');
  const key = node && !node.loop && effortKey(node);
  return { level, build: key ? lineValue(lines[key.line]) : level, provider: renderedSteps(text).find((s) => s.node === 'implement')?.provider,
    short: selection ? release.shortSteps?.profiles?.[selection.id] : release.shortSteps?.default };
}
// The same for the task builds a pump starts, with the profile it was given or the release's default one.
export function economyStart(project, profile, env = process.env) {
  const release = activeRelease(project), workflow = 'hornbook-task';
  return buildStart(project, release, resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: workflowSteps(project, workflow), env }), workflow);
}

// The effort of a task build: the card's level, or one below the run's own for a small task the economy pump starts
// (DH-2925), whose `note` is the one line that says why such a build keeps its level. `override` is the level to write.
export function taskEffort(project, release, selection, workflow, task, { effortCard, economyTask }) {
  const economy = economyTask && lessThinking(project, economyTask, buildStart(project, release, selection, workflow));
  const override = economy?.level ?? effortCard;
  return { ...runEffort(project, release, selection, workflow, task, override, economy?.level && 'economy'), override,
    ...(economy?.reason && { note: `economy: this build keeps its level: ${economy.reason}` }) };
}

// A level given here is the build's; `review` is the level the review has beside it in the text that will be launched.
export function runEffort(project, release, selection, workflow, task, level, source) {
  if (level) {
    const text = releaseText(releasePath(project, release.id), workflow, selection?.id);
    return { level, source: source || `task ${task}`, review: reviewEffort(rewriteEffort(text, { from: workflowEffort(text, release), to: level }), level) };
  }
  if (selection) {
    const text = variantText(releasePath(project, release.id), selection.id, workflow);
    return { level: workflowEffort(text, release), source: `profile ${selection.id}` };
  }
  return { level: release?.archon?.effort ?? null, source: 'manifest' };
}
export const effortLines = ({ level, source, review, note }) => [`effort: ${level} (${source})${review && review !== level ? `; review at ${review}` : ''}`, ...(note ? [note] : [])];
// The same lines read back from what a launch printed, as one text for the pump's log; '' when it printed none.
export const printedEffort = (text) => text.split(/\r?\n/).filter((line) => /^(effort|economy: this build keeps its level): /.test(line)).join('; ');

const lineValue = (line) => scalar((line.match(/:\s*(.*)$/) ?? [])[1]);
// A review round of the built workflow, or its fresh twin. A loop step has no effort of its own, so it is never one.
const isReview = (node) => node.ai && !node.loop && node.id.replace(/-r\d+$/, '').replace(/-fresh$/, '') === 'review';
const effortKey = (node) => node.keys.find((k) => k.name === 'effort' && !k.claudeOnly);

function reviewEffort(text, fallback) {
  const { lines, nodes } = parseNodes(text);
  const review = nodes.find(isReview);
  const key = review && effortKey(review);
  return key ? lineValue(lines[key.line]) : fallback;
}

// The release's rendered hornbook-task YAML with one run's effort: the top-level effort and every AI step whose value is the
// workflow's own effort carry `to`, while a step a model mapping or an effort hint gave another effort keeps it. A lower
// level never reaches the review (DH-2834): it keeps `from`, written on it where it had no line of its own. Only effort
// lines change. `keepReview: false` is the form of the runs started before DH-2834.
export function rewriteEffort(text, { from, to, keepReview = true }) {
  const { lines, nodes } = parseNodes(text);
  const keeps = keepReview && EFFORTS.indexOf(to) < EFFORTS.indexOf(from);
  const replace = (line) => line.slice(0, line.indexOf(':') + 1) + ` ${to}`;
  const top = lines.findIndex((line) => /^effort:/.test(line));
  if (top >= 0 && lineValue(lines[top]) === from) lines[top] = replace(lines[top]);
  // Last node first, so an added line moves no line still to be read.
  for (const node of nodes.filter((n) => n.ai).reverse()) {
    const key = effortKey(node);
    if (keeps && isReview(node)) {
      if (!key) lines.splice(node.keys[0].line, 0, `${' '.repeat(node.keyIndent)}effort: ${from}`);
    } else if (key && lineValue(lines[key.line]) === from) lines[key.line] = replace(lines[key.line]);
  }
  return lines.join('\n');
}

// The text of an earlier run whose card set a level, found by the digest it was launched with, or null. Runs started before
// DH-2834 had the review lowered with the build, so both forms are tried.
export function launchedText(text, { from, source }) {
  for (const to of EFFORTS) for (const keepReview of [true, false]) {
    const rewritten = rewriteEffort(text, { from, to, keepReview });
    if (sha256(rewritten) === source) return rewritten;
  }
  return null;
}

// A temporary workflow source (the folder `--workflow-source` reads) holding one workflow with a run's own changes: the
// task effort override and/or the selected provider profile's compiled variant. The installed tree and the release are
// never edited; the caller removes the folder when the run ends. Returns the folder and the digest of the text written.
export function writeWorkflowSource(project, release, workflow, { level = null, profile = null } = {}) {
  const releaseDir = releasePath(project, release.id);
  const text = releaseText(releaseDir, workflow, profile);
  const from = workflowEffort(text, release);
  const composed = level ? rewriteEffort(text, { from, to: level }) : text;
  const dir = profile ? writeProfileWorkflowSource(releaseDir, workflow, composed) : fs.mkdtempSync(path.join(os.tmpdir(), 'hb-workflow-source-'));
  try {
    if (!profile) {
      const target = path.join(dir, workflowLayout(releaseDir).installed, workflow, `${workflow}.yaml`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, composed);
    }
  } catch (e) { removeTempDir(dir); throw e; }
  return { dir, source: createHash('sha256').update(composed).digest('hex') };
}

// A model-free workflow asks for no model key at preflight or launch (DH-2399): its installed file renders no AI step, or it
// is a hornbook-integrate the release maps no step for. A workflow hb cannot read keeps the key check.
export function modelFree(project, workflow, models) {
  if (currentWorkflow(workflow) === INTEGRATE && !Object.keys(models?.[INTEGRATE] ?? {}).length) return true;
  try { return !workflowSteps(project, workflow).length; } catch { return false; }
}

// The AI steps the run would take, as the installed release renders them.
// With the release, a step whose pick carries a key variable names it (the pick of a round node is its logical node's).
export function workflowSteps(project, workflow, release, root = 'installed') {
  if (!/^[A-Za-z0-9][\w-]*$/.test(workflow)) throw new Error(`invalid workflow name ${JSON.stringify(workflow)}`);
  const file = workflowFile(project, workflow, root);
  if (!exists(file)) throw new Error(`the active release has no workflow ${workflow}; hb apply installs the release's workflows`);
  const picks = release?.archon?.models?.[workflow] ?? {};
  return renderedSteps(fs.readFileSync(file, 'utf8')).map((step) => {
    const key = picks[step.node.replace(/-r\d+$/, '').replace(/-fresh$/, '')]?.key;
    return key ? { ...step, key } : step;
  });
}

// The AI steps of a selected profile's compiled variant, which is what a profiled run actually executes.
export function profileSteps(project, release, selection) {
  const text = variantText(releasePath(project, release.id), selection.id, selection.workflow);
  return renderedSteps(text).map((step) => {
    const pick = selection.models?.[step.node.replace(/-r\d+$/, '').replace(/-fresh$/, '')];
    return pick?.key ? { ...step, key: pick.key } : step;
  });
}

// What a step needs before it can run: the key variable its pick names (a Pi vendor), the DeepSeek key for a deepseek-*
// model (the release points the whole Archon process at DeepSeek), otherwise the provider's own login. null: a provider
// with vendors whose vendor needs no key. `auth` is injected: agentAuth from doctor.mjs in the CLI, a fake in tests,
// because doctor.mjs already imports this module.
// `env` is the environment the run gets; `named` is the Claude config folder of a run when it is not the default.
export function stepNeed(step, authState, env, named, removed) {
  if (step.key) return { id: step.key, label: step.key, present: Boolean((env[step.key] ?? '').trim()), how: `set ${step.key} in the environment, not in a file${removedNote(step.key, removed)}` };
  if (PROVIDER_TABLE[step.provider]?.keys) return null;
  if (onDeepseek(step)) return { id: 'deepseek', label: DEEPSEEK.key, present: Boolean((env[DEEPSEEK.key] ?? '').trim()), how: `set ${DEEPSEEK.key} in the environment, not in a file` };
  if (step.provider === 'claude') return { id: 'claude', label: 'Claude login', present: authState.claude === true, how: named ? `run ${claudeLoginCommand(named)}` : 'run claude auth login' };
  if (step.provider === 'codex') return { id: 'codex', label: 'local Codex login', present: authState.codex === true, missing: 'missing or unconfirmed', how: 'run codex login for this profile' };
  return { id: step.provider, label: `${step.provider} sign-in`, present: false, how: `install and sign in the ${step.provider} provider` };
}

export const modelFreeLine = (workflow) => `estimate: ${workflow} uses no model, so it has no model cost; what its project checks cost outside hb is unknown`;

export function estimateText(estimate, { workflow, sizeClass, deepseek, free }) {
  if (!estimate) return ['estimate: no estimate is available for this release; original evidence is unavailable', ...(free ? [modelFreeLine(workflow)] : [])];
  const lines = [];
  const source = estimate.source ?? 'docs/costs.md';
  const workflowMean = workflowEstimate(estimate, workflow);
  if (!workflowMean) lines.push(`estimate: no estimate is available for workflow ${workflow}`);
  else {
    const usd = !deepseek && !free && typeof workflowMean.usd === 'number' ? `, about $${workflowMean.usd.toFixed(2)} per run` : '';
    lines.push(`estimate: ${workflow} about ${minutesText(workflowMean.seconds)} per run${usd} (sample: ${workflowMean.runs} completed run${workflowMean.runs === 1 ? '' : 's'}; source: ${source})`);
  }
  if (sizeClass) {
    const classMean = estimate.classes?.[sizeClass];
    if (!classMean) lines.push(`estimate: no estimate is available for task class ${sizeClass}`);
    else {
      const usd = !deepseek && typeof classMean.usd === 'number' ? `, about $${classMean.usd.toFixed(2)} per task` : '';
      lines.push(`estimate: task class ${sizeClass} about ${minutesText(classMean.seconds)} per task${usd} over all its runs, not this run (sample: ${classMean.tasks} task${classMean.tasks === 1 ? '' : 's'}; source: ${source})`);
    }
  }
  if (free) lines.push(modelFreeLine(workflow));
  else if (deepseek) lines.push('estimate: no USD figure is shown because this release runs its AI steps on DeepSeek');
  return lines;
}
