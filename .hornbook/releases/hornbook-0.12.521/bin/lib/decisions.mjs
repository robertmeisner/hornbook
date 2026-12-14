// Decision records: the rules for writing, superseding and reading them. No I/O.
// A decision is one Markdown file in decisions/ at the ledger root, in the form Backlog.md 1.55.3 reads (front matter, then Context, Decision, Consequences).
import { parseYaml, taskFileName } from './format.mjs';
import { oneLine, scrub } from './jev.mjs';

export const DIR = 'decisions';
export const STATUSES = ['proposed', 'accepted', 'rejected'];
const OPEN = ['proposed', 'accepted'];
const SECTIONS = ['Context', 'Decision', 'Consequences'];
const ID = /^decision-(\d+)$/;

const quote = (s) => `'${s.replace(/'/g, "''")}'`;
// The evidence scrub, LF line ends and trimmed ends, as improvement bodies get them.
const clean = (text) => scrub(text).replace(/\r\n?/g, '\n').trim();

// The front matter lines (without the --- fences) and the text after the closing fence.
function split(raw) {
  const lines = raw.split('\n');
  const end = lines[0].trimEnd() === '---' ? lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---') : -1;
  if (end < 0) throw new Error('no front matter');
  return { head: lines.slice(1, end), body: lines.slice(end + 1) };
}

// The text under each of the three headings; a section the file lacks is null.
function sectionsOf(body) {
  const found = {};
  let current = null;
  for (const line of body) {
    const h = line.match(/^## (Context|Decision|Consequences)\s*$/);
    if (h) { current = h[1].toLowerCase(); found[current] = []; } else if (current) found[current].push(line);
  }
  return Object.fromEntries(SECTIONS.map((s) => s.toLowerCase()).map((k) => [k, found[k] ? found[k].join('\n').trim() : null]));
}

// Every decision file of the ledger, in number order.
export function readDecisions(files) {
  const list = [];
  for (const [path, raw] of files) {
    if (!path.startsWith(`${DIR}/`) || !path.endsWith('.md')) continue;
    try {
      const { head, body } = split(raw);
      const fields = parseYaml(head.join('\n'));
      const n = Number(String(fields.id ?? '').match(ID)?.[1]);
      if (!n) throw new Error(`no decision id (${fields.id ?? 'missing'})`);
      list.push({ id: fields.id, n, path, raw, fields, sections: sectionsOf(body) });
    } catch (e) { throw new Error(`${path}: ${e.message}`); }
  }
  return list.sort((a, b) => a.n - b.n);
}

// A line of text the heading rule refuses: `##` as its first non-blank characters, indented or in a code block included.
const headingLine = (text) => text.split('\n').findIndex((l) => /^\s*##/.test(l));

// One earlier decision's file with `add` appended to its front matter and, when `status` is given, its status line replaced.
function amend(raw, add, status) {
  const lines = raw.split('\n');
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  const cr = (i) => (lines[i].endsWith('\r') ? '\r' : '');
  if (status) {
    const at = lines.findIndex((l, i) => i > 0 && i < end && /^status:/.test(l));
    if (at < 0) throw new Error('has no status line');
    lines[at] = `status: ${status}${cr(at)}`;
  }
  lines.splice(end, 0, `${add}${cr(end)}`);
  return lines.join('\n');
}

// The next decision as a ledger change: { id, changes: [[path, text]], decisionStatus: [{id, from, to}], message }.
// `input` holds the raw option values; a refusal throws and nothing is written. `now` is an ISO time.
export function plan(decisions, input, now) {
  const { status = 'accepted', supersedes, partlySupersedes, replaces } = input;
  if (!STATUSES.includes(status)) throw new Error(`--status must be ${STATUSES.join(', ')}, not ${status}`);
  const title = oneLine(input.title ?? '');
  const context = clean(input.context ?? '');
  const decision = clean(input.decision ?? '');
  const consequences = input.consequences === undefined ? undefined : clean(input.consequences);
  const clause = replaces === undefined ? undefined : oneLine(replaces);
  if (!title) throw new Error('--title needs text');
  if (!context) throw new Error('the context file is empty');
  if (!decision) throw new Error('the decision file is empty');
  if (consequences === '') throw new Error('the consequences file is empty');
  for (const [name, text] of [['context', context], ['decision', decision], ['consequences', consequences ?? '']]) {
    const i = headingLine(text);
    if (i >= 0) throw new Error(`the ${name} text has a line that starts with ##, which would form a section: line ${i + 1}: ${text.split('\n')[i]}`);
  }
  if (supersedes !== undefined && partlySupersedes !== undefined) throw new Error('--supersedes and --partly-supersedes cannot be given together');
  if (replaces !== undefined && partlySupersedes === undefined) throw new Error('--replaces needs --partly-supersedes');
  if (partlySupersedes !== undefined && !clause) throw new Error('--partly-supersedes needs --replaces with text');
  const targetId = supersedes ?? partlySupersedes;
  if (targetId !== undefined && status !== 'accepted') throw new Error('a decision that supersedes another must be accepted');
  const target = targetId === undefined ? null : decisions.find((d) => d.id === targetId);
  if (targetId !== undefined) {
    if (!target) throw new Error(`no decision ${targetId}`);
    if (!OPEN.includes(target.fields.status)) throw new Error(`${targetId} is ${target.fields.status}; only a proposed or accepted decision can be superseded`);
    if (supersedes !== undefined && target.fields.superseded_by) throw new Error(`${targetId} is already superseded by ${target.fields.superseded_by}`);
    if (partlySupersedes !== undefined && target.fields.partly_superseded_by) throw new Error(`${targetId} is already partly superseded by ${target.fields.partly_superseded_by}`);
  }
  const id = `decision-${Math.max(0, ...decisions.map((d) => d.n)) + 1}`;
  const front = [
    `id: ${id}`, `title: ${quote(title)}`, `date: ${quote(now)}`, `status: ${status}`,
    ...(input.task ? [`task: ${input.task}`] : []),
    ...(supersedes ? [`supersedes: ${quote(supersedes)}`] : []),
    ...(partlySupersedes ? [`partly_supersedes: ${quote(partlySupersedes)}`, `replaces: ${quote(clause)}`] : []),
  ];
  const sections = [['Context', context], ['Decision', decision], ...(consequences === undefined ? [] : [['Consequences', consequences]])];
  const text = `---\n${front.join('\n')}\n---\n\n${sections.map(([h, t]) => `## ${h}\n\n${t}\n\n`).join('')}`;
  const changes = [[`${DIR}/${taskFileName(id, title)}`, text]];
  const decisionStatus = [];
  if (supersedes) {
    changes.push([target.path, amend(target.raw, `superseded_by: ${quote(id)}`, 'superseded')]);
    decisionStatus.push({ id: targetId, from: target.fields.status, to: 'superseded' });
  } else if (partlySupersedes) changes.push([target.path, amend(target.raw, `partly_superseded_by: ${quote(id)}`)]);
  return { id, changes, decisionStatus, message: `Decision ${id}: ${title}` };
}

// One list line: id, status, task and title.
export const listLine = (d) => `${d.id}  ${d.fields.status ?? ''}  ${d.fields.task || '-'}  ${d.fields.title ?? ''}`;
