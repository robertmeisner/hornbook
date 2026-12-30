// Which safety rules and instructions reach each kind of AI session, and how (DH-780): `enforced` (a hook or refusal acts),
// `advisory` (text a model may ignore), `absent`, `partial` (some workflow nodes only) or `unmeasured`. Pure: hb doctor reads
// the machine and the installed workflow files and passes the facts in, so the answer is the same in a test and in doctor.
import { NODE_CORE_MARK } from './build.mjs';
import { nodePlugins, parseNodes } from './models.mjs';
import { pinnedRtk } from './tools.mjs';

// What each Archon version's Codex provider does with a node's `systemPrompt`, from a static reading of the provider, not a run
// (docs/evidence.md): 0.13.2 DH-8 and DH-93, 0.14.0 DH-910, 0.17.1 DH-1144, 0.17.2 DH-1252, 0.18.0 DH-1802, 0.19.0 DH-1995, 0.20.2 DH-2447, 0.21.2 DH-3107. Data per version read: a version not here stays
// unmeasured, and a new row is added only after that provider is read.
// shortcut: only `prepends` is used, so a row read as `ignores` or `undetermined` shows unmeasured; build the `ignores` cell when
// a version reads so (the implement and fix steps carry the policy as prompt text, so a plain `absent` would be false).
export const CODEX_SYSTEM_PROMPT_READ = { '0.13.2': 'prepends', '0.14.0': 'prepends', '0.17.1': 'prepends', '0.17.2': 'prepends', '0.18.0': 'prepends', '0.19.0': 'prepends', '0.20.2': 'prepends', '0.21.2': 'prepends' };

export const RULES = ['policy', 'read-guard', 'ponytail', 'shell-guard', 'rtk'];
export const CONTEXTS = { claudeSession: 'claude session', codexSession: 'codex session', claudeStep: 'claude step', codexStep: 'codex step' };
export const STATES = ['enforced', 'advisory', 'absent', 'partial', 'unmeasured'];

const cell = (state, reason, without) => ({ state, reason, ...(without && { without }) });

// The line numbers of a workflow file that are YAML comments (DH-936): `#` first on the line, outside a block scalar's content
// (every line indented deeper than the `key: |` or `key: >` line above it, where a `#` line is prompt text), and not a
// `#hb-claude ` line, which parseNodes reads as a Claude-only key.
// shortcut: a `#` line inside a multi-line quoted scalar reads as a comment; the shipped workflows use block scalars.
function commentLines(lines) {
  const comments = new Set();
  let scalar = null; // the indent of the key line whose block scalar is open
  lines.forEach((l, i) => {
    const indent = l.search(/\S/);
    if (indent < 0 || (scalar !== null && indent > scalar)) return;
    scalar = /^\s*(?:#hb-claude )?[\w-]+:[ \t]+[|>][-+\d]*\s*(?:#[^\n]*)?$/.test(l) ? indent : null;
    if (l[indent] === '#' && !l.startsWith('#hb-claude ', indent)) comments.add(i);
  });
  return comments;
}

// The AI nodes of one installed workflow file, with what the rules need of each: its provider (its own line, else the
// file's), the entries of its own `plugins:` list, whether it carries the policy or Ponytail's rules in its text, and the
// node it resumes.
function aiNodes(workflow, text) {
  const parsed = parseNodes(text);
  const { lines, nodes, owner } = parsed;
  const comments = commentLines(lines);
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
    const read = (name) => { const s = span(node, name); return s ? lines.slice(s.from, s.to).filter((_, i) => !comments.has(s.from + i)).join('\n') : ''; };
    // The rules heading `{{skill-rules:ponytail}}` inlines, inside the node's own prompt: a block-scalar line under `prompt:` or `loop:`.
    const rules = ['prompt', 'loop'].some((name) => read(name).split('\n').slice(1).some((l) => l.trim() === '# Ponytail' && l.search(/\S/) > node.keyIndent));
    return {
      workflow, id: node.id, loop: node.loop,
      provider: /provider:[ \t]*["']?([\w-]+)/.exec(read('provider'))?.[1] ?? fileProvider,
      resume: /resume:[ \t]*["']?([\w-]+)/.exec(read('context'))?.[1] ?? null,
      plugins: nodePlugins(parsed, node),
      // Archon ignores `systemPrompt` on a loop node, which reads .shared/policy.md instead (docs/evidence.md). The implement and
      // fix prompts carry the node core as text, which ends in a closing line holding NODE_CORE_MARK (DH-776).
      // shortcut: a base policy without a `## Further rules` line has no closing line, so its whole text inlined in a prompt is not recognised; its build warns, and a base pin with the line fixes it.
      policy: (Boolean(prompt) && !node.loop) || own.some(({ l, i }) => !comments.has(i) && !(prompt && i >= prompt.from && i < prompt.to) && (l.includes('.shared/policy.md') || l.includes(NODE_CORE_MARK))),
      ponytail: rules,
      egm: ['prompt', 'loop'].some((key) => /\.shared\/egm\/[\w-]+\.md\b/.test(read(key))),
    };
  });
}

// Policy text and Ponytail's rules are prompt text, which a resumed session still holds. A plugin acts only on the node
// whose own `plugins:` list has its id (and Archon ignores `plugins:` on a loop node), so the guards never follow a resume.
function holds(node, byId, own) {
  for (const seen = new Set(); node && !seen.has(node); node = byId.get(`${node.workflow}.${node.resume}`)) {
    if (own(node)) return true;
    seen.add(node);
  }
  return false;
}
const guardName = (f, rule) => f.release?.plugins?.find((p) => p.id === rule)?.name;

const NODE_RULES = {
  policy: { state: 'advisory', has: (n, byId) => holds(n, byId, (x) => x.policy), what: 'the policy text (a systemPrompt: line on a node that is not a loop, or a prompt that names .shared/policy.md or holds the node core)' },
  ponytail: { state: 'advisory', has: (n, byId) => holds(n, byId, (x) => x.ponytail), what: "Ponytail's rules (the # Ponytail heading) in the prompt (its hooks are not checked in steps)" },
};

const RTK_STEP = 'hb-rtk, the pinned RTK, is on the step PATH (src/node-env.mjs), and the policy tells a step to put it in front of programs';
const GUARD_CODEX = 'the guard is a Claude Code plugin';

// The Codex-step cells that no workflow file can change: the guards are Claude Code plugins.
const codexFixed = (rule) => (rule.endsWith('-guard') ? cell('absent', GUARD_CODEX) : null);

function stepCell(rule, provider, f, nodes) {
  const label = provider === 'claude' ? 'Claude' : 'Codex';
  const fixed = provider === 'codex' ? codexFixed(rule) : null;
  if (!nodes) return fixed ?? cell('unmeasured', f.problem ?? 'no installed workflow file was read under .archon/workflows/hornbook');
  const mine = nodes.filter((n) => n.provider === provider);
  if (!mine.length) return cell('absent', `no ${label} AI node in the workflow files`);
  if (fixed) return fixed;
  const pinned = f.release?.tools?.archon?.version;
  if (provider === 'codex' && rule === 'policy' && CODEX_SYSTEM_PROMPT_READ[pinned] !== 'prepends') {
    const read = Object.entries(CODEX_SYSTEM_PROMPT_READ).map(([version, result]) => `${version} ${result}`).join(', ');
    return cell('unmeasured', `Archon's Codex provider was read for systemPrompt in ${read}; the release pins ${pinned ?? 'no Archon version'}, which has no reading that prepends`);
  }
  const name = guardName(f, rule);
  const pluginId = name && `${name}@skills-dir`;
  const config = NODE_RULES[rule] ?? (pluginId && {
    state: 'enforced', has: (n) => !n.loop && n.plugins.includes(pluginId), what: `${pluginId} in its plugins: list`,
  });
  if (!config) return cell('absent', `the release installs no ${rule} plugin`);
  const { state, has, what } = config;
  const byId = new Map(nodes.map((n) => [`${n.workflow}.${n.id}`, n]));
  const without = mine.filter((n) => !has(n, byId)).map((n) => `${n.workflow}.${n.id}`);
  if (!without.length) return cell(state, `every ${label} AI node (${mine.length}) has ${what}`);
  if (without.length === mine.length) return cell('absent', `no ${label} AI node (${mine.length}) has ${what}`);
  return cell('partial', `${mine.length - without.length} of ${mine.length} ${label} AI nodes have ${what}`, without);
}

// The RTK of a step is the pinned one on its PATH as hb-rtk, which the policy's instruction asks the step to use: absent
// when the release pins no enabled RTK or the pinned file is not installed, else the policy cell's state for the provider. Past rewrites belong to individual runs.
function rtkStepCell(provider, f, nodes) {
  const rtk = pinnedRtk(f.release);
  if (!rtk) return cell('absent', 'the release pins no enabled RTK, so hb-rtk is not on the step PATH');
  if (!f.rtkInstalled) return cell('absent', `the pinned rtk ${rtk.version} is not installed (hb tools), so hb-rtk is not on the step PATH`);
  const policy = stepCell('policy', provider, f, nodes);
  return cell(policy.state, `${RTK_STEP}; policy: ${policy.reason}`, policy.without);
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

const TRUST_UNKNOWN = 'project trust unknown (the Codex config file cannot be read)';

// What the policy row's `codex:` text and the Codex-session policy cell both say, in one precedence.
export function codexPolicyText(f) {
  if (f.codexEntries?.some((e) => e.kind === 'toml-block') && f.codexTrusted) return 'config block';
  if (f.blockSkips?.length) return `block skipped (${f.blockSkips[0]})`;
  if (!f.codexEntries?.some((e) => e.kind === 'toml-block') || !f.release?.agents?.includes('codex')) return 'no config block recorded';
  return f.codexTrusted === null ? TRUST_UNKNOWN : 'project not trusted';
}

function codexPolicy(f) {
  const text = codexPolicyText(f);
  if (text === 'config block') return cell('advisory', "the config block puts the policy in the trusted project's developer instructions, which a model may ignore");
  return cell(text === TRUST_UNKNOWN ? 'unmeasured' : 'absent', text);
}

function rtkClaude(f) {
  if (f.claudeError) return cell('unmeasured', 'hook not read, the Claude config folder is unusable');
  if (f.claudeRtk?.unreadable) return cell('unmeasured', 'the user Claude settings are unreadable');
  return f.claudeRtk ? cell('enforced', 'the user Claude settings hold a hook that rewrites Bash commands through rtk') : cell('absent', 'no RTK hook in the user Claude settings');
}

function rtkCodex(f) {
  const status = f.codexHook;
  if (status === 'project hook (trusted)') return cell('unmeasured', `${status}: approved, use unknown`);
  return !status || /unknown/.test(status) ? cell('unmeasured', status ?? 'hook state not read') : cell('absent', status);
}

// `facts`: release (release.json: agents, plugins, skills, tools.archon.version), workflows ({ name: yaml text } of the installed
// files, null when none was read), plugins (claude plugin list rows, null when unreadable), claudeError (an unusable Claude
// config folder), claudeRtk (null, { unreadable: true } or the hook), codexEntries (local.json entries), codexTrusted (true,
// false, or null when the Codex config file exists but cannot be read), codexHook (codexHookStatus), blockSkips (live skips
// of the config block), rtkInstalled (the release's pinned RTK file is on this machine).
export function workflowNodes(workflows, release) {
  if (!workflows) return null;
  const nodes = Object.entries(workflows).flatMap(([name, text]) => aiNodes(name, text));
  const byId = new Map(nodes.map(n => [`${n.workflow}.${n.id}`, n]));
  for (const n of nodes) {
    const policyUnknown = n.provider === 'codex' && CODEX_SYSTEM_PROMPT_READ[release?.tools?.archon?.version] !== 'prepends';
    n.guidance = {
      policy: policyUnknown ? 'unmeasured' : NODE_RULES.policy.has(n, byId) ? 'advisory' : 'absent',
      ponytail: n.ponytail ? 'inlined' : NODE_RULES.ponytail.has(n, byId) ? 'inherited' : 'absent',
      egm: n.egm ? 'reference' : 'absent',
    };
  }
  return nodes;
}

export function ruleContexts(f) {
  const nodes = f.nodes ?? workflowNodes(f.workflows, f.release);
  const step = (rule) => (rule === 'rtk'
    ? { claudeStep: rtkStepCell('claude', f, nodes), codexStep: rtkStepCell('codex', f, nodes) }
    : { claudeStep: stepCell(rule, 'claude', f, nodes), codexStep: stepCell(rule, 'codex', f, nodes) });
  const guard = (rule, behavior) => {
    const name = guardName(f, rule);
    const claudeSession = name ? claudePlugin(f, name, 'enforced', `the ${name} hook ${behavior}`) : cell('absent', `the release installs no ${rule} plugin`);
    return { rule, claudeSession, codexSession: cell('absent', GUARD_CODEX), ...step(rule) };
  };
  const ponytailCodex = Object.values(f.release?.skills ?? {}).some((s) => s.component === 'ponytail' && s.surfaces?.includes('codex'));
  return [
    { rule: 'policy', claudeSession: claudePlugin(f, 'hb-core', 'advisory', 'the hb-core session hook adds the policy text, which a model may ignore'), codexSession: codexPolicy(f), ...step('policy') },
    guard('read-guard', 'refuses an unbounded read of a large file and a find of the whole disk'),
    {
      rule: 'ponytail',
      claudeSession: claudePlugin(f, 'ponytail', 'advisory', "Ponytail's lean-code guidance is loaded; its hooks are not checked"),
      codexSession: ponytailCodex ? cell('advisory', "the release installs Ponytail's skill for Codex, which a model may ignore; its hooks are not checked") : cell('absent', 'the release installs no Ponytail skill for the Codex surface'),
      ...step('ponytail'),
    },
    guard('shell-guard', 'refuses the clearest unsafe shell commands'),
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
