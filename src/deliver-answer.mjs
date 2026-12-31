// What hb deliver prints for a person (DH-3065): the result document without its two largest parts, and the two plain
// lines every stop ends with, the outcome and the one next step. --json prints the whole document; the lines stay.
import { LANE_QUESTION } from '../components/backlog/lib/next-step.mjs';
import { YES_TOGETHER } from './pump-gather.mjs';

const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

// hb task show and hb task status print these two; the rest of the document is what the stop itself says.
export const shortResult = ({ status, taskDetails, ...rest }) => rest;

// A next action up to the end of its first command, so the condition before it stays and later steps go; the whole text
// when it holds no command. A command ends at punctuation before a space, outside quotes and brackets; the three dots of
// a form (`<task>...`) belong to it. The words about giving every yes at once are no part of one (DH-3161).
export function firstStep(text) {
  const all = flat(text).replace(YES_TOGETHER, '');
  const at = /(?<![\w"'.-])(?:hb|git|claude|codex) (?=[a-z-])/.exec(all);
  if (!at) return { text: all, command: null };
  let end = at.index, quote = null, open = 0;
  for (; end < all.length; end++) {
    const c = all[end];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || (c === "'" && all[end - 1] === ' ')) quote = c;
    else if (c === '(') open++;
    else if (c === ')') open--;
    else if (open < 1 && (/[;,:]/.test(c) || (c === '.' && all[end - 1] !== '.')) && (end + 1 === all.length || all[end + 1] === ' ')) break;
  }
  return { text: `${at.index ? '' : 'run '}${all.slice(0, end)}`, command: all.slice(at.index, end) };
}

// The step as the last line says it; where no command helps, the line names who acts.
function next(action, actor) {
  const { text, command } = firstStep(action);
  const said = /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
  return command || /\b[a-z]+:[\w<]/.test(said) || !actor ? said : `${actor} acts: ${said}`;
}

// The first command of hb task next-step (or of a landing's own lines), with the sentences that lead to it.
function ownStep(lines) {
  const at = lines.findIndex((l) => l.startsWith('hb '));
  return lines.slice(0, at < 0 ? 1 : at + 1).join(' ');
}

const OUTCOME = {
  'confirmation-required': () => 'has a weighing of its findings to confirm',
  'approval-required': (r) => `waits for approval of version ${r.version.slice(0, 12)}`,
  'fast-lane-proposed': () => 'can take the fast lane, if you confirm it',
  'admission-required': () => 'needs a capacity decision before its next launch',
  'attestation-required': (r) => `needs its diff attested: ${flat(r.reason)}`,
  'acceptance-required': () => 'is integrated and waits for acceptance',
};

// `step` is hb task next-step's answer for the same actor, read at acceptance: { mine, lines }.
export function deliverLines(r, { actor, step } = {}) {
  if (r.outcome === 'complete') return [`hb: ${flat(r.reason)}`, 'next: nothing is left to do'];
  if (r.outcome === 'landed') {
    const lines = (r.lines ?? []).filter((l) => l.startsWith('next: ')).map((l) => l.slice('next: '.length));
    return [`hb: landed ${r.landed.join(' ')}${r.left?.length ? `; left out ${r.left.map((l) => l.task).join(' ')}` : ''}`,
      `next: ${lines.length ? ownStep(lines) : `the owner accepts ${r.landed.join(' ')}`}`];
  }
  if (r.outcome === 'approval-required') return [`hb: ${r.task} ${OUTCOME[r.outcome](r)}`, `next: read the sections of version ${r.version.slice(0, 12)}; ${r.status?.fastLane?.selected ? `${LANE_QUESTION}; ` : ''}${r.goalFitCommand
    ? `then, before the approval, the coordinator records the goal fit: ${r.goalFitCommand}` : `if you approve exactly them: ${r.command}`}`];
  if (r.outcome !== 'blocked') return [`hb: ${r.task} ${(OUTCOME[r.outcome] ?? (() => `stopped at ${r.outcome}`))(r)}`,
    `next: ${step?.lines?.length ? ownStep(step.lines) : next(r.nextAction, actor)}`];
  // A batch in which nothing was built has only its tasks' own steps.
  const first = !r.built?.length && r.left?.find((l) => l.nextAction);
  return [`hb: blocked: ${flat(r.reason)}`, `next: ${first ? `for ${first.task}, ` : ''}${next(first ? first.nextAction : r.nextAction, actor)}`];
}
