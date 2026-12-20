import path from 'node:path';
import { profileEnv } from './provider-profiles.mjs';
import { HB_VAR, claudeConfig, claudeEnv, shellFolder } from './claude-config.mjs';
import { pathKey } from './node-env.mjs';
import { git, run } from './util.mjs';

// A Claude CLI that never answers must not hold a run or a preflight; run() ends the process tree at the limit.
const LIST_TIMEOUT_MS = 30000;
const listPlugins = (cwd, env, timeout) => run('claude', ['plugin', 'list', '--json'], { cwd, env, timeout, allowFail: true });

// The opening of every workflow plugin refusal; the pump reads a start or probe answer by it (DH-2197).
export const WORKFLOW_PLUGINS_NOT_READY = 'Workflow plugins are not ready:';

// The sentence that marks a refusal whose only problem is a plugin list that timed out (DH-2216): a busy machine, not
// untrusted folders, so no trust or commit step follows it and the pump and hb brief offer the retry instead.
const ONLY_TIMED_OUT = 'The plugin list only timed out, so the state of the plugins is unknown';
export const pluginListTimedOut = (text) => String(text ?? '').includes(ONLY_TIMED_OUT);

// The main checkout a workflow plugin refusal names, or null when it names none.
export function refusalCheckout(text) {
  const m = /main checkout ("(?:[^"\\]|\\.)*")/.exec(String(text ?? ''));
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
}

export function requiredWorkflowPlugins(release, steps) {
  const ids = release.archon?.workflowPlugins;
  if (!Array.isArray(ids) || !ids.length) return [];
  const declared = new Set(steps.filter((step) => step.provider === 'claude' && !step.loop).flatMap((step) => step.plugins ?? []));
  return ids.map((id) => release.plugins?.find((plugin) => plugin.id === id))
    .filter((plugin) => plugin?.name && declared.has(plugin.name + '@skills-dir'));
}

// One offline list in the main checkout, under the same configuration the run hands to Archon.
// Report every unmet plugin and the first known failing name for the refusal reproduction.
export function workflowPluginsProblem(project, release, plugins, { selection, base, baseRef, noWorktree, env = process.env, timeoutMs = LIST_TIMEOUT_MS, list = (cwd, chosenEnv) => listPlugins(cwd, chosenEnv, timeoutMs) } = {}) {
  if (!plugins.length) return null;
  const folderEnv = selection?.configDir ? { ...env, [HB_VAR]: selection.configDir } : env;
  const config = claudeConfig(selection ? { models: selection.profile.models } : release.archon, folderEnv);
  const baseEnv = claudeEnv(config, folderEnv).env;
  const chosen = selection ? profileEnv(selection, baseEnv).env : baseEnv;
  // Resolve relative step PATH entries from the project, even though Claude lists from the main checkout.
  const key = pathKey(chosen);
  const lookup = chosen[key]?.split(path.delimiter).map((dir) =>
    path.isAbsolute(dir) ? dir : path.resolve(project) + path.sep + dir).join(path.delimiter);
  const named = chosen.CLAUDE_CONFIG_DIR;
  const common = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const checkout = common.ok ? path.dirname(common.stdout.trim()) : project;
  const problems = [];
  let pluginName;
  let rows;
  let timedOut = false;
  try {
    const result = list(checkout, lookup === undefined ? chosen : { ...chosen, [key]: lookup });
    if (result.error?.code === 'ETIMEDOUT') { timedOut = true; throw new Error('timed out after ' + timeoutMs / 1000 + ' s'); }
    if (!result.ok) throw new Error(result.error?.message || result.stderr?.trim() || 'command exited ' + result.status);
    try { rows = JSON.parse(result.stdout); } catch { throw new Error('output is not JSON'); }
    if (!Array.isArray(rows)) throw new Error('output is not an array');
  } catch (err) {
    rows = undefined;
    problems.push('claude plugin list --json is unreadable: ' + err.message);
  }
  for (const plugin of plugins) {
    const { id } = plugin;
    const name = plugin.name + '@skills-dir';
    const fail = (message) => {
      problems.push(id + ' (' + name + ')' + message);
      pluginName ??= plugin.name;
    };
    if (!plugin.dir) { fail(': release plugin folder is missing'); continue; }
    const entry = rows?.find((row) => row?.id === name);
    // A list that timed out says nothing about a plugin, so it gets no verdict.
    if (!timedOut && (!entry || entry.enabled !== true || entry.errors?.length)) fail(' is missing, disabled or reports errors');
    if (!noWorktree) {
      // baseRef is the base on the run's workflow route (DH-1074); origin's tracking ref otherwise.
      const ref = base ? baseRef ?? 'origin/' + base : 'origin/<no base branch>';
      const tree = base && git(project, 'ls-tree', '-r', '--name-only', ref, '--', ':(literal).claude/skills/' + plugin.dir + '/');
      if (!tree?.ok || !tree.stdout.trim()) fail(': .claude/skills/' + plugin.dir + '/ has no readable files on ' + ref);
    }
  }
  if (!problems.length) return null;
  if (timedOut && problems.length === 1) {
    const message = WORKFLOW_PLUGINS_NOT_READY + ' ' + problems[0] + '. Claude config folder: ' + (config?.dir ?? 'default') + '. '
      + ONLY_TIMED_OUT + ': run the same command again, and a pump checks again on its next cycle. '
      + 'Or opt out with archon.workflowPlugins: []. Nothing launched.';
    return { message, pluginName };
  }
  const folders = plugins.map((plugin) => plugin.dir).filter(Boolean);
  const message = WORKFLOW_PLUGINS_NOT_READY + ' ' + problems.join('; ') + '. Claude config folder: ' + (config?.dir ?? 'default') + '. '
    + 'Accept Claude Code workspace trust once in the main checkout ' + JSON.stringify(checkout) + ' under this folder: '
    + (selection?.configDir && !named ? 'with CLAUDE_CONFIG_DIR unset, ' : '') + 'start '
    + (named ? 'CLAUDE_CONFIG_DIR=' + shellFolder(named) + ' ' : '') + 'claude there and accept its trust dialog. '
    + 'Commit and push ' + folders.map((dir) => '.claude/skills/' + dir + '/').join(', ') + ' to the run base branch ' + JSON.stringify(base || '(none; choose a branch)') + '. '
    + 'Or opt out with archon.workflowPlugins: []. Nothing launched.';
  return { message, pluginName };
}
