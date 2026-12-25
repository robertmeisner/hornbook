// hb ablate (DH-1427): what each instruction item is worth. `list` names the removable items (each `##` section of the
// project's AGENTS.md, each installed hb-* skill and each skill the project names in `ablate.skills`), `plan` writes one variant per item with that item absent, and
// `report` compares the replay benchmark's cards (DH-1412, hb bench-replay run) for the full set and for each variant.
// Read only toward the project; no model call. Nothing is removed: proposals are for the coordinator to file as tasks.
import fs from 'node:fs';
import path from 'node:path';
import { manifestPath } from './names.mjs';
import { exists, readJson, walk, writeFile, writeJson } from './util.mjs';

const SURFACES = ['.claude/skills', '.agents/skills'];
// Fewer replayed tasks than this is not read as a result.
const MIN_TASKS = 5;
export const NOT_ENOUGH = 'not enough evidence';
export const NO_BENEFIT = 'no benefit: propose removal or shortening';
export const KEEP = 'keep';

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';

// The `##` sections of AGENTS.md as character ranges: a section runs to the next heading of level 1 or 2 outside a code
// fence, so a `##` line inside a fence stays in its section. Duplicate headings get -2, -3 on their id.
function agentsSections(text) {
  const sections = [];
  const seen = new Map();
  let fence = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (marker && (!fence || marker[0] === fence[0] && marker.length >= fence.length)) fence = fence ? null : marker;
    else if (!fence && /^#{1,2}(\s|$)/.test(line)) {
      if (sections.length && sections.at(-1).end === null) sections.at(-1).end = at;
      if (line.startsWith('## ')) {
        const base = slug(line.slice(3));
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        sections.push({ id: `agents:${count > 1 ? `${base}-${count}` : base}`, heading: line.slice(3).trim(), start: at, end: null });
      }
    }
    at += line.length + 1;
  }
  if (sections.length && sections.at(-1).end === null) sections.at(-1).end = text.length;
  return sections;
}

// The project's own skills (DH-1658): `ablate.skills` in its manifest lists names or `<prefix>*` patterns. Only declared
// ones count, since outside components such as Ponytail install skills on the same surfaces.
function ownSkill(project) {
  const skills = readJson(manifestPath(project), {})?.ablate?.skills;
  if (skills === undefined) return () => false;
  if (!Array.isArray(skills) || !skills.every((s) => typeof s === 'string' && /^[A-Za-z0-9._-]+\*?$/.test(s))) {
    throw new Error(`${path.basename(manifestPath(project))} ablate.skills must be a list of skill names or <prefix>* patterns (letters, digits, ., _, -)`);
  }
  return (name) => skills.some((s) => (s.endsWith('*') ? name.startsWith(s.slice(0, -1)) : name === s));
}

// Every installed copy of each hb-* or own skill, by name: { name: ['.claude/skills/hb-x', '.agents/skills/hb-x'] }.
function skillCopies(project) {
  const own = ownSkill(project);
  const copies = new Map();
  for (const surface of SURFACES) {
    const dir = path.join(project, surface);
    if (!exists(dir)) continue;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if ((e.name.startsWith('hb-') || own(e.name)) && (e.isDirectory() || e.isSymbolicLink() && fs.statSync(path.join(dir, e.name)).isDirectory())) {
        copies.set(e.name, [...(copies.get(e.name) ?? []), `${surface}/${e.name}`]);
      }
    }
  }
  return new Map([...copies].sort(([a], [b]) => a.localeCompare(b)));
}

const chars = (file) => fs.readFileSync(file, 'utf8').length;

export function ablationItems(projectDir) {
  const project = path.resolve(projectDir);
  const agentsFile = path.join(project, 'AGENTS.md');
  const text = exists(agentsFile) ? fs.readFileSync(agentsFile, 'utf8') : '';
  const items = agentsSections(text).map((s) => ({ id: s.id, kind: 'agents-section', size: s.end - s.start, heading: s.heading, source: 'AGENTS.md' }));
  for (const [name, paths] of skillCopies(project)) {
    // The size is that of the first surface's copy: the copies of one release skill are the same files.
    const size = walk(path.join(project, paths[0])).reduce((sum, f) => sum + chars(path.join(project, paths[0], f)), 0);
    items.push({ id: `skill:${name}`, kind: 'skill', size, source: paths });
  }
  return items;
}

const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
// The real path of the nearest folder that exists, with the rest appended, so a symlinked --out is judged where it lands.
function realish(p) {
  const rest = [];
  let at = p;
  while (!exists(at) && path.dirname(at) !== at) { rest.unshift(path.basename(at)); at = path.dirname(at); }
  return path.join(fs.realpathSync(at), ...rest);
}

// One folder per item under out: variant.json ({ item, kind, removed }) and files/, the project's AGENTS.md and hb-* skill
// copies with that item absent and every other file copied byte for byte. A removed section is cut from AGENTS.md; a removed
// skill's folder is left out on every surface and listed in `removed`, for a replay to delete from its worktree.
export function writeVariants(projectDir, outDir) {
  if (!outDir) throw new Error('ablate plan needs --out <dir>, a new or empty folder outside the project');
  const project = fs.realpathSync(path.resolve(projectDir));
  const out = realish(path.resolve(outDir));
  if (inside(project, out)) throw new Error(`ablate plan: --out ${outDir} is inside the project; name a folder outside ${project}`);
  if (exists(out) && (!fs.statSync(out).isDirectory() || fs.readdirSync(out).length)) throw new Error(`ablate plan: --out ${outDir} is not empty; name a new or empty folder`);
  const items = ablationItems(project);
  const agentsFile = path.join(project, 'AGENTS.md');
  const agents = exists(agentsFile) ? fs.readFileSync(agentsFile) : null;
  const sections = agents ? agentsSections(agents.toString('utf8')) : [];
  const skills = skillCopies(project);
  const variants = items.map((item) => {
    const folder = item.id.replace(':', '-');
    const files = path.join(out, folder, 'files');
    const section = sections.find((s) => s.id === item.id);
    if (agents) {
      // Cut by character range, then encode, so the rest of the file keeps its exact bytes.
      const text = agents.toString('utf8');
      writeFile(path.join(files, 'AGENTS.md'), section ? text.slice(0, section.start) + text.slice(section.end) : agents);
    }
    const removed = [];
    for (const [name, paths] of skills) {
      for (const rel of paths) {
        if (item.id === `skill:${name}`) { removed.push(rel); continue; }
        fs.cpSync(path.join(project, rel), path.join(files, rel), { recursive: true });
      }
    }
    writeJson(path.join(out, folder, 'variant.json'), { item: item.id, kind: item.kind, removed });
    return { id: item.id, kind: item.kind, folder };
  });
  return { out, variants };
}

// One arm's cards of a replay work folder (default harness: the direct arm reads no project instructions).
function readCards(work, arm) {
  const dir = path.join(work, 'cards');
  if (!exists(dir)) return null;
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { throw new Error(`ablate report: cannot read the card ${path.join(dir, f)}: ${e.message}`); }
  }).filter((c) => typeof c?.task === 'string' && c.arm === arm);
}

// Cards of another model, effort (DH-1150) or grader (DH-1656, tests by default) are not compared with each other.
const key = (c) => JSON.stringify([c.task, c.model ?? null, c.effort ?? null, c.grader ?? 'tests']);
const round = (x) => (x === null ? null : Math.round(x * 1e6) / 1e6);
const mean = (values) => {
  const v = values.filter((x) => typeof x === 'number');
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const passRate = (cards) => mean(cards.map((c) => (typeof c.solved === 'boolean' ? Number(c.solved) : null)));
function measure(pairs, pick) {
  const full = pick(pairs.map((p) => p.full));
  const variant = pick(pairs.map((p) => p.variant));
  return { full: round(full), variant: round(variant), change: full === null || variant === null ? null : round(variant - full) };
}

const NOTHING_PASSED = 'no attempt passed in either set, so the tasks say nothing about this item';
const ALL_PASSED = 'every attempt passed in both sets, so the tasks may have been too easy to show harm';

// The fixed rule: under 5 tasks, or no attempt passed in either set, is not enough evidence; no drop in pass rate and no
// rise in review rounds is no benefit; otherwise keep. Wall time and cost are shown but do not decide. `reason` names
// results that never varied (DH-2929), else null.
function row(workKind, pairs) {
  const r = {
    workKind, tasks: pairs.length, passRate: measure(pairs, passRate), reviewRounds: measure(pairs, (cs) => mean(cs.map((c) => c.reviewRounds))),
    wallSeconds: measure(pairs, (cs) => mean(cs.map((c) => c.wallSeconds))), costUsd: measure(pairs, (cs) => mean(cs.map((c) => c.costUsd))),
  };
  const nothingPassed = r.passRate.full === 0 && r.passRate.variant === 0;
  const allPassed = pairs.length > 0 && pairs.every((p) => p.full.solved === true && p.variant.solved === true);
  r.reason = nothingPassed ? NOTHING_PASSED : allPassed ? ALL_PASSED : null;
  r.verdict = r.tasks < MIN_TASKS || r.passRate.change === null || nothingPassed ? NOT_ENOUGH
    : r.passRate.change >= 0 && !(r.reviewRounds.change > 0) ? NO_BENEFIT : KEEP;
  return r;
}

// Per variant folder (variant.json names its item, else the folder name does), the tasks replayed in both the full set and
// the variant, compared overall and per kind of work the cards name.
export function ablationReport({ full: fullDir, variants: variantsDir, arm = 'harness' } = {}) {
  if (!fullDir || !variantsDir) throw new Error('ablate report needs --full <work> and --variants <dir>');
  const fullCards = readCards(path.resolve(fullDir), arm);
  if (!fullCards?.length) throw new Error(`ablate report: ${fullDir} holds no cards folder with a card of the arm ${arm}; it is the replay work folder of the full set`);
  const fullBy = new Map(fullCards.map((c) => [key(c), c]));
  const root = path.resolve(variantsDir);
  if (!exists(root)) throw new Error(`ablate report: ${variantsDir} does not exist`);
  const items = [];
  for (const folder of fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    const dir = path.join(root, folder);
    const meta = readJson(path.join(dir, 'variant.json'), null);
    const cards = readCards(dir, arm);
    if (!meta && !cards) continue;
    const pairs = (cards ?? []).filter((c) => fullBy.has(key(c))).map((c) => ({ full: fullBy.get(key(c)), variant: c }));
    pairs.forEach((p) => { p.kind = p.full.kind ?? p.variant.kind ?? null; });
    const kinds = [...new Set(pairs.map((p) => p.kind).filter((k) => k !== null))].sort();
    const rows = [row(null, pairs), ...kinds.map((k) => row(k, pairs.filter((p) => p.kind === k)))];
    items.push({ id: meta?.item ?? folder, kind: meta?.kind ?? null, folder, verdict: rows[0].verdict, rows });
  }
  const proposed = items.flatMap((i) => i.rows.filter((r) => r.verdict === NO_BENEFIT).map((r) => ({ item: i.id, workKind: r.workKind })));
  return { minTasks: MIN_TASKS, items, proposed };
}

const signed = (x, unit = '') => (x === null ? 'n/a' : `${x > 0 ? '+' : ''}${x}${unit}`);
const pp = (x) => (x === null ? 'n/a' : `${x > 0 ? '+' : ''}${Math.round(x * 1000) / 10} pp`);

export function ablationListText(items) {
  if (!items.length) return 'No removable items: no `##` section in AGENTS.md and no hb-* skill or skill named by ablate.skills installed.';
  return items.map((i) => `${i.id}  ${i.kind}  ${i.size} characters`).join('\n');
}

export function ablationPlanText({ out, variants }) {
  return [`Wrote ${variants.length} variant(s) under ${out}:`, ...variants.map((v) => `- ${v.folder}: ${v.id} absent`)].join('\n');
}

export function ablationText({ items, proposed }) {
  if (!items.length) return 'No variant folder with cards or variant.json.';
  const lines = [`Each change is the variant minus the full set over the tasks both replayed; under ${MIN_TASKS} tasks is ${NOT_ENOUGH}.`, ''];
  for (const i of items) {
    lines.push(`${i.id}: ${i.verdict}`);
    for (const r of i.rows) {
      lines.push(`  ${r.workKind ?? 'all'}: ${r.tasks} tasks; pass rate ${pp(r.passRate.change)}, review rounds ${signed(r.reviewRounds.change)}, wall time ${signed(r.wallSeconds.change, ' s')}, cost ${signed(r.costUsd.change, ' USD')}; ${r.verdict}${r.reason ? `: ${r.reason}` : ''}`);
    }
  }
  lines.push('', proposed.length ? 'Proposed for removal or shortening (file a task for each; nothing was removed):' : 'Nothing proposed for removal.');
  lines.push(...proposed.map((p) => `- ${p.item}${p.workKind ? ` for ${p.workKind} work` : ''}`));
  return lines.join('\n');
}
