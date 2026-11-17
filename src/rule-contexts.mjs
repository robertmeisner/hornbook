// Which safety rules and instructions reach each kind of AI session, and how (DH-780): `enforced` (a hook or refusal acts),
// `advisory` (text a model may ignore), `absent`, `partial` (some workflow nodes only) or `unmeasured`. Pure: hb doctor reads
// the machine and the installed workflow files and passes the facts in, so the answer is the same in a test and in doctor.
import { NODE_CORE_MARK } from './build.mjs';
import { parseNodes } from './models.mjs';

// The Archon version whose Codex provider was read to see that it prepends `systemPrompt` to the turn input (DH-8, DH-93):
// a static reading of the provider, not a run, and not re-checked on the pinned 0.14.0 (docs/evidence.md).
export const CODEX_SYSTEM_PROMPT_OBSERVED = '0.13.2';

export const RULES = ['policy', 'read-guard', 'ponytail', 'shell-guard', 'rtk'];
export const CONTEXTS = { claudeSession: 'claude session', codexSession: 'codex session', claudeStep: 'claude step', codexStep: 'codex step' };
export const STATES = ['enforced', 'advisory', 'absent', 'partial', 'unmeasured'];

const cell = (state, reason, without) => ({ state, reason, ...(without && { without }) });

// The AI nodes of one installed workflow file, with what the rules need of each: its provider (its own line, else the
// file's), its `plugins:` text, whether it carries the policy or Ponytail's rules in its text, and the node it resumes.
function aiNodes(workflow, text) {
  const { lines, nodes, owner } = parseNodes(text);
  const fileProvider = /^provider:[ \t]*["']?([\w-]+)/m.exec(text)?.[1] ?? null;
  // The lines of a key, up to the next key of the node: its value and any block under it.
  const span = (node, name) => {
    const at = node.keys.findIndex((k) => k.name === name && !k.claudeOnly);
    if (at < 0) return null;
    let to = node.keys[at + 1]?.line ?? lines.length;
    for (let i = node.keys[at].line; i < to; i++) if (owner[i] !== node) to = i;
    return { from: node.keys[at].line, to };
  };
  return nodes.filter((n) => n.ai).map((node) => {
    const own = lines.map((l, i) => ({ l, i })).filter(({ i }) => owner[i] === node);
    const prompt = span(node, 'systemPrompt');
    const read = (name) => { const s = span(node, name); return s ? lines.slice(s.from, s.to).join('\n') : ''; };
    return {
      workflow, id: node.id, loop: node.loop,
      provider: /provider:[ \t]*["']?([\w-]+)/.exec(read('provider'))?.[1] ?? fileProvider,
      resume: /resume:[ \t]*["']?([\w-]+)/.exec(read('context'))?.[1] ?? null,
      plugins: read('plugins'),
      // The implement and fix prompts carry the node core as text, which ends in a closing line holding NODE_CORE_MARK (DH-776).
      // shortcut: a base policy without a `## Further rules` line has no closing line, so its whole text inlined in a prompt is not recognised; its build warns, and a base pin with the line fixes it.
      policy: Boolean(prompt) || own.some(({ l }) => l.includes('.shared/policy.md') || l.includes(NODE_CORE_MARK)),
      ponytail: own.some(({ l, i }) => !(prompt && i >= prompt.from && i < prompt.to) && /ponytail/i.test(l)),
    };
  });
}

// Policy text and Ponytail's rules are prompt text, which a resumed session still holds. A plugin acts only on the node
// whose own `plugins:` line names it (and Archon ignores `plugins:` on a loop node), so the guards never follow a resume.
function holds(node, byId, own) {
  for (const seen = new Set(); node && !seen.has(node); node = byId.get(`${node.workflow}.${node.resume}`)) {
    if (own(node)) return true;
    seen.add(node);
  }
  return false;
}
const names = (text, plugin) => new RegExp(`(^|[^\\w-])${plugin}(?![\\w-])`).test(text.replace(/^\s*plugins:/, ''));
const guardNode = (plugin) => (n) => !n.loop && names(n.plugins, plugin);

const NODE_RULES = {
  policy: { state: 'advisory', has: (n, byId) => holds(n, byId, (x) => x.policy), what: 'the policy text (a systemPrompt: line, or the node core in its prompt)' },
  'read-guard': { state: 'enforced', has: guardNode('read-guard'), what: 'a plugins: line naming read-guard' },
  'shell-guard': { state: 'enforced', has: guardNode('shell-guard'), what: 'a plugins: line naming shell-guard' },
  ponytail: { state: 'advisory', has: (n, byId) => holds(n, byId, (x) => x.ponytail), what: "Ponytail's rules in the prompt (its hooks are not checked in steps)" },
};

const RTK_PATH = "the hook runs the rtk on the PATH the run inherits; hb puts only hb on a step's PATH (src/node-env.mjs)";

function stepCell(rule, provider, f, nodes) {
  const label = provider === 'claude' ? 'Claude' : 'Codex';
  if (!nodes) return cell('unmeasured', 'no installed workflow file was read under .archon/workflows/harness');
  const mine = nodes.filter((n) => n.provider === provider);
  if (!mine.length) return cell('absent', `no ${label} AI node in the installed workflow files`);
  if (rule === 'rtk') {
    if (provider === 'codex') return cell('absent', 'Codex hooks need per-hash trust that Archon cannot grant to a step');
    const seen = f.rtkExercised;
    return seen?.value === 'yes'
      ? cell('enforced', `a passed run's step shows a command the hook rewrote; ${RTK_PATH}`)
      : cell('unmeasured', `no passed run shows a rewrite${seen?.reason ? ` (${seen.reason})` : ''}; ${RTK_PATH}`);
  }
  if (provider === 'codex' && rule.endsWith('-guard')) return cell('absent', 'the guard is a Claude Code plugin');
  const pinned = f.release?.tools?.archon?.version;
  if (provider === 'codex' && rule === 'policy' && pinned !== CODEX_SYSTEM_PROMPT_OBSERVED) {
    return cell('unmeasured', `Archon's Codex provider was read to prepend systemPrompt in ${CODEX_SYSTEM_PROMPT_OBSERVED}; the release pins ${pinned ?? 'no Archon version'}, which was not re-checked`);
  }
  const { state, has, what } = NODE_RULES[rule];
  const byId = new Map(nodes.map((n) => [`${n.workflow}.${n.id}`, n]));
  const without = mine.filter((n) => !has(n, byId)).map((n) => `${n.workflow}.${n.id}`);
  if (!without.length) return cell(state, `every ${label} AI node (${mine.length}) has ${what}`);
  if (without.length === mine.length) return cell('absent', `no ${label} AI node (${mine.length}) has ${what}`);
  return cell('partial', `${mine.length - without.length} of ${mine.length} ${label} AI nodes have ${what}`, without);
}

// A Claude Code plugin in the session of the Claude config folder in use; "loaded" is listed, enabled and free of errors.
function claudePlugin(f, plugin, state, reason) {
  if (f.claudeError) return cell('unmeasured', `the Claude config folder is unusable (${f.claudeError})`);
  if (!Array.isArray(f.plugins)) return cell('unmeasured', 'claude plugin list could not be read');
  const seen = f.plugins.find((p) => p.id === `${plugin}@skills-dir`);
  if (!seen) return cell('absent', `${plugin}: not loaded`);
  if (seen.errors?.length) return cell('absent', `${plugin}: error: ${seen.errors[0]}`);
  return seen.enabled ? cell(state, reason) : cell('absent', `${plugin}: disabled`);
}

// What the policy row's `codex:` text and the Codex-session policy cell both say, in one precedence.
export function codexPolicyText(f) {
  if (f.codexEntries?.some((e) => e.kind === 'toml-block') && f.codexTrusted) return 'config block';
  if (f.blockSkips?.length) return `block skipped (${f.blockSkips[0]})`;
  return !f.codexEntries?.some((e) => e.kind === 'toml-block') || !f.release?.agents?.includes('codex') ? 'no config block recorded' : 'project not trusted';
}

function codexPolicy(f) {
  const text = codexPolicyText(f);
  return text === 'config block'
    ? cell('advisory', "the config block puts the policy in the trusted project's developer instructions, which a model may ignore")
    : cell('absent', text);
}

function rtkClaude(f) {
  if (f.claudeError) return cell('unmeasured', 'hook not read, the Claude config folder is unusable');
  if (f.claudeRtk?.unreadable) return cell('unmeasured', 'the user Claude settings are unreadable');
  return f.claudeRtk ? cell('enforced', 'the user Claude settings hold a hook that rewrites Bash commands through rtk') : cell('absent', 'no RTK hook in the user Claude settings');
}

function rtkCodex(f) {
  const status = f.codexHook;
  if (status === 'project hook (trusted)') return cell('enforced', `${status}: .codex/hooks.json rewrites Bash commands through rtk`);
  return !status || /unknown/.test(status) ? cell('unmeasured', status ?? 'hook state not read') : cell('absent', status);
}

const GUARD_CODEX = 'the guard is a Claude Code plugin';

// `facts`: release (release.json: agents, skills, tools.archon.version), workflows ({ name: yaml text } of the installed
// files, null when none was read), plugins (claude plugin list rows, null when unreadable), claudeError (an unusable Claude
// config folder), claudeRtk (null, { unreadable: true } or the hook), codexEntries (local.json entries), codexTrusted,
// codexHook (codexHookStatus), blockSkips (live skips of the config block) and rtkExercised (evidence.mjs).
export function ruleContexts(f) {
  const nodes = f.workflows ? Object.entries(f.workflows).flatMap(([name, text]) => aiNodes(name, text)) : null;
  const step = (rule) => ({ claudeStep: stepCell(rule, 'claude', f, nodes), codexStep: stepCell(rule, 'codex', f, nodes) });
  const ponytailCodex = Object.values(f.release?.skills ?? {}).some((s) => s.component === 'ponytail' && s.surfaces?.includes('codex'));
  return [
    { rule: 'policy', claudeSession: claudePlugin(f, 'hb-core', 'advisory', 'the hb-core session hook adds the policy text, which a model may ignore'), codexSession: codexPolicy(f), ...step('policy') },
    { rule: 'read-guard', claudeSession: claudePlugin(f, 'read-guard', 'enforced', 'the read-guard hook refuses an unbounded read of a large file'), codexSession: cell('absent', GUARD_CODEX), ...step('read-guard') },
    {
      rule: 'ponytail',
      claudeSession: claudePlugin(f, 'ponytail', 'advisory', "Ponytail's lean-code guidance is loaded; its hooks are not checked"),
      codexSession: ponytailCodex ? cell('advisory', "the release installs Ponytail's skill for Codex, which a model may ignore; its hooks are not checked") : cell('absent', 'the release installs no Ponytail skill for the Codex surface'),
      ...step('ponytail'),
    },
    { rule: 'shell-guard', claudeSession: claudePlugin(f, 'shell-guard', 'enforced', 'the shell-guard hook refuses the clearest unsafe shell commands'), codexSession: cell('absent', GUARD_CODEX), ...step('shell-guard') },
    { rule: 'rtk', claudeSession: rtkClaude(f), codexSession: rtkCodex(f), ...step('rtk') },
  ];
}

// The `rules by context` block of hb doctor, one line per cell.
export function contextLines(rows) {
  return [
    'rules by context (enforced: a hook or refusal acts; advisory: text a model may ignore; absent; partial: some workflow nodes only; unmeasured: not read)',
    ...rows.flatMap((r) => Object.entries(CONTEXTS).map(([key, label]) => `  ${r.rule.padEnd(11)} ${label.padEnd(14)} ${r[key].state}: ${r[key].reason}${r[key].without ? `; without ${r[key].without.join(', ')}` : ''}`)),
  ];
}
