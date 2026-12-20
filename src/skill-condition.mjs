// Every skill says when to use it (DH-2402): an agent picks a skill by its one-line description in the skill list, so the
// description states the condition, as the coordinator skill's "load this skill whenever you act as coordinator" does.
// The shipped-skill test and the release build's warning both use this check.

export const SKILL_CONDITION_RULE = 'a skill\'s description says when to use it, as "Use when ..." or "Load this skill whenever ..." does';

// A use or load verb followed in the same sentence by a condition word.
const VERB = /\b(?:use|load)\b/i;
const CONDITION = /\b(?:when|whenever|before|after|if|for every)\b/i;

export function statesWhenToUse(description) {
  if (typeof description !== 'string') return false;
  return description.split(/(?<=[.!?])\s+/).some((sentence) => {
    const verb = sentence.match(VERB);
    return Boolean(verb) && CONDITION.test(sentence.slice(verb.index + verb[0].length));
  });
}

// The description: value of a SKILL.md front matter, or null when there is none or it cannot be read. It never throws, so
// a skill description can never stop a build (a YAML form this reader does not know reads as no description).
// shortcut: reads plain, quoted and block (| or >) values with whitespace folded to single spaces, which is all the check
// needs; it is not a YAML parser, so use one if a caller ever needs the exact value.
export function skillDescription(text) {
  try {
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');
    if (lines[0] !== '---') return null;
    const end = lines.indexOf('---', 1);
    if (end < 0) return null;
    const front = lines.slice(1, end);
    const at = front.findIndex((l) => /^["']?description["']?:(?:\s|$)/.test(l));
    if (at < 0) return null;
    const rest = front[at].replace(/^["']?description["']?:/, '').trim();
    const more = [];
    for (const l of front.slice(at + 1)) {
      if (/^\S/.test(l)) break; // the next key
      more.push(l.trim());
    }
    const fold = (parts) => parts.join(' ').replace(/\s+/g, ' ').trim();
    let value;
    if (/^[|>]/.test(rest)) value = fold(more);
    else if (rest[0] === '"') {
      const all = fold([rest, ...more]);
      const close = all.match(/^"((?:[^"\\]|\\.)*)"/);
      value = close ? close[1].replace(/\\(.)/g, '$1') : null;
    } else if (rest[0] === "'") {
      const close = fold([rest, ...more]).match(/^'((?:[^']|'')*)'/);
      value = close ? close[1].replace(/''/g, "'") : null;
    } else value = fold([rest.replace(/\s+#.*$/, ''), ...more]);
    return value || null;
  } catch {
    return null;
  }
}

export const skillConditionWarning = (skill, component) =>
  `hb: warning: skill ${skill} (component ${component}) does not say when to use it; ${SKILL_CONDITION_RULE}, so an agent reading the skill list knows when to load it. The build goes on.`;

// Only these upstream revisions have the known plain or folded headers.
export function packagedPluginSkill({ source, commit }, file, text) {
  if (source.type !== 'git' || source.url || source.path) return text;
  let condition;
  if (source.repo === 'google/elephant-goldfish-model' && commit === '95a088f4348798a1e0053d026d27d9b4b81ec613' &&
      /^skills\/egm-(bootstrap|brainstorm|resolve|review)\/SKILL\.md$/.test(file)) {
    condition = `Use only when the user explicitly invokes /${file.split('/')[1]}.`;
  } else if (source.repo === 'DietrichGebert/ponytail' && commit === '4b36f09c2754e7663f93afe1ee8b79b684e59356' &&
      file === 'skills/ponytail-review/SKILL.md') {
    condition = 'Use when the user asks for a change review.';
  } else return text;
  return text.replace(/^description: .+(?:\r?\n  .+)*/m, '$& ' + condition)
    .replace(/\r?\n---(\r?\n)/, '$&<!-- Modified by Hornbook to clarify when to use this skill. -->$1');
}
