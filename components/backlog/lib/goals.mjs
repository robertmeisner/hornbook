// Goal questions and their reviews. No I/O, like lib/optimisation.mjs.
// The questions are the `## Goal questions` section of docs/goals.md, one line each:
// `- Q<n>.<m> <question> (check: <how it is checked>)`, n 0 for the head goal and 1 to 5 for G1 to G5.
// The reviews are goal-reviews.jsonl at the ledger root, one JSON line per review, appended by hb task goals review.
export const REVIEW_FILE = 'goal-reviews.jsonl';
export const ANSWERS = ['yes', 'partly', 'no'];
const HEADING = '## Goal questions';
const LINE = /^- (Q([0-5])\.([1-9]\d*)) (.+?) \(check: (.+)\)$/;

// The questions in file order; a line in the section that starts like a question but does not parse is refused.
export function parseQuestions(text) {
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const start = lines.findIndex((l) => l.trim() === HEADING);
  if (start < 0) return [];
  const questions = [];
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim();
    if (/^#{1,2} /.test(line)) break;
    if (!line.startsWith('- Q')) continue;
    const m = LINE.exec(line);
    if (!m) throw new Error(`docs/goals.md: not a goal question line, - Q<n>.<m> <question> (check: <how>): ${line}`);
    const [, id, goal, , question, check] = m;
    if (questions.some((q) => q.id === id)) throw new Error(`docs/goals.md: question ${id} is listed twice`);
    questions.push({ id, goal: Number(goal), question: question.trim(), check: check.trim() });
  }
  return questions;
}

const numbersIn = (text, pattern) => [...new Set([...text.matchAll(pattern)].map((m) => Number(m[1])))];
const goalNames = (numbers) => `goal${numbers.length > 1 ? 's' : ''} ${numbers.join(', ')}`;

// What to say when a reason names a goal number the goals file does not have (DH-2679), or null. A goal is a line that
// opens with `Goal 1` or `G1`, whatever marks a heading or a list puts before it; a file with no such line numbers its
// goals as a list, `1.` or `2)`.
export function unknownGoals(reason, text) {
  const file = text ?? '';
  const named = numbersIn(file, /^[ \t>#*_|+-]*(?:\d+[.)][ \t]+)?[*_]*(?:[Gg]oal[ \t]+|G)(\d+)\b/gm);
  const known = named.length ? named : numbersIn(file, /^ {0,3}(\d+)[.)][ \t]/gm);
  const unknown = numbersIn(reason, /\b(?:[Gg]oal\s+|G)(\d+)\b/g).filter((n) => !known.includes(n));
  return known.length && unknown.length ? `the reason names ${goalNames(unknown)}, which docs/goals.md does not have; it has ${goalNames(known)}` : null;
}

// The reviews in file order.
export const readReviews = (text) => (text ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l));

export const nextReviewId = (reviews) => `GR${reviews.length + 1}`;

// The release cycle: major.minor of a manifest version, or null.
export const cycleOf = (version) => /^(\d+\.\d+)(?:\.|$)/.exec(version ?? '')?.[1] ?? null;

// Each question with its latest answer, date and evidence (null before any review answers it), and the last review.
export function fold(questions, reviews) {
  const latest = new Map();
  for (const r of reviews) for (const a of r.answers) latest.set(a.id, { answer: a.answer, date: r.time.slice(0, 10), evidence: a.evidence, review: r.id });
  const last = reviews.at(-1);
  return {
    questions: questions.map((q) => ({ ...q, ...(latest.get(q.id) ?? { answer: null, date: null, evidence: null, review: null }) })),
    lastReview: last ? { id: last.id, time: last.time, actor: last.actor, cycle: last.cycle } : null,
  };
}

// `<key>=<value>` pairs; a pair without `=` or with an empty side is refused.
function pairs(values, flag, shape) {
  return [].concat(values ?? []).map((v) => {
    const i = v.indexOf('=');
    const key = v.slice(0, i).trim(), value = v.slice(i + 1).trim();
    if (i < 0 || !key || !value) throw new Error(`--${flag} must be ${shape}, not ${v}`);
    return [key, value];
  });
}

// A review's answers in question order and its --add-to targets by question id; throws to refuse, before anything is written.
export function validateReview(questions, answerFlags, addToFlags) {
  if (!questions.length) throw new Error('docs/goals.md has no `## Goal questions` section with questions to answer');
  const known = new Set(questions.map((q) => q.id));
  const given = new Map();
  for (const [id, rest] of pairs(answerFlags, 'answer', '<id>=<yes|partly|no>:<evidence>')) {
    if (!known.has(id)) throw new Error(`--answer names an unknown question ${id}; the questions are ${[...known].join(', ')}`);
    if (given.has(id)) throw new Error(`--answer gives ${id} twice`);
    const i = rest.indexOf(':');
    const answer = rest.slice(0, i).trim(), evidence = rest.slice(i + 1).trim();
    if (!ANSWERS.includes(answer)) throw new Error(`--answer ${id} must be ${ANSWERS.join(', ')}, not ${i < 0 ? rest : answer}`);
    if (!evidence) throw new Error(`--answer ${id} needs evidence after ${answer}:`);
    given.set(id, { id, answer, evidence });
  }
  const missing = questions.filter((q) => !given.has(q.id)).map((q) => q.id);
  if (missing.length) throw new Error(`a review answers every question; unanswered: ${missing.join(', ')}`);
  const addTo = new Map();
  for (const [id, taskId] of pairs(addToFlags, 'add-to', '<question id>=<task>')) {
    if (!known.has(id)) throw new Error(`--add-to names an unknown question ${id}`);
    if (addTo.has(id)) throw new Error(`--add-to names ${id} twice`);
    addTo.set(id, taskId);
  }
  return { answers: questions.map((q) => given.get(q.id)), addTo };
}
