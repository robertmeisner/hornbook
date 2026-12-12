// Accepted work that needed a fix later (DH-1960): of the tasks accepted in a window, how many a repair task links to with
// `hb task fixes`, found at the acceptance look or after it, and how many days a flaw found after it took to surface.
// Only the counted `fixes` receipts count; a line typed into the notes counts nothing. No AI judgement.
import { parseReliableCreatedDate } from '../components/backlog/lib/flow-history.mjs';
import { countedReceipts, validateReceipt } from '../components/backlog/lib/state.mjs';

const DAY = 86400000n * 1000000n;
const SOURCE = 'pinned local ledger history (counted fixes receipts)';

export const laterFixesCatalogue = {
  'quality.later_fixes': {
    name: 'Accepted work that needed a fix',
    definition: 'Of the tasks with an evidenced DONE in the window, the distinct tasks a counted repair link (hb task fixes) names, found at acceptance and found after acceptance; eligible is the accepted-task count; a repair line typed into the notes counts nothing',
    unit: 'tasks',
    source: SOURCE,
  },
  'quality.later_fix_days': {
    name: 'Median days until a later fix',
    definition: 'Median whole days from the evidenced DONE of a task accepted in the window to the creation of each repair task found after acceptance',
    unit: 'days',
    source: SOURCE,
  },
};
export const LATER_FIX_MEASURES = Object.keys(laterFixesCatalogue);

// Every counted repair link at the ledger's tip, keyed to the repaired task, so a task partition sees the links of the repairs
// whose receipts sit on other tasks. Read once per ledger; a repair whose receipts cannot be counted is a coverage gap.
const cache = new WeakMap();
export function repairLinks(ledger) {
  if (ledger.repairLinks) return ledger.repairLinks;
  const model = ledger.tipModel;
  if (!model) return { links: [], gap: true };
  if (cache.has(model)) return cache.get(model);
  const links = [];
  let gap = false;
  for (const [repair, list] of model.receipts) {
    if (!list.some((r) => r?.type === 'fixes')) continue;
    let counted;
    try { counted = countedReceipts(model, repair).valid; } catch { gap = true; continue; }
    for (const r of counted) {
      if (r.type !== 'fixes' || validateReceipt(r).length) continue;
      links.push({ task: r.repaired, repair, found: r.found, created: parseReliableCreatedDate(model.tasks.get(repair)?.meta.created_date) });
    }
  }
  const result = { links, gap };
  cache.set(model, result);
  return result;
}

export const unavailableLaterFixRows = () => LATER_FIX_MEASURES.map((measureId) => ({ measureId, dimensions: {}, value: null, sampleSize: 0, eligibleCount: null, sourceCoverage: 'unavailable' }));

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// One window's rows: per found kind the distinct accepted tasks with such a link, and the median days to a later fix.
export function laterFixRows(ledger, [since, until], gaps) {
  const { links, gap: linkGap } = repairLinks(ledger);
  const accepted = new Map();
  for (const c of ledger.completions) if (since <= c.at && c.at < until && !accepted.has(c.task)) accepted.set(c.task, c.at);
  const tasks = { acceptance: new Set(), after: new Set() };
  const days = [];
  let undated = 0;
  for (const link of links) {
    const at = accepted.get(link.task);
    if (at === undefined) continue;
    tasks[link.found].add(link.task);
    if (link.found !== 'after') continue;
    if (link.created === null) { undated += 1; continue; }
    // Whole days, never below zero: the DONE commit can follow the acceptance receipt by a little.
    days.push(link.created > at ? Number((link.created - at) / DAY) : 0);
  }
  const gap = gaps || linkGap;
  const rows = ['acceptance', 'after'].map((found) => ({
    measureId: 'quality.later_fixes', dimensions: { found },
    value: gap && !accepted.size ? null : tasks[found].size,
    sampleSize: accepted.size,
    eligibleCount: gap ? null : accepted.size,
    sourceCoverage: gap ? (accepted.size ? 'partial' : 'unavailable') : 'complete',
  }));
  rows.push({
    measureId: 'quality.later_fix_days', dimensions: {},
    value: days.length ? median(days) : null,
    sampleSize: days.length,
    eligibleCount: gap ? null : days.length + undated,
    sourceCoverage: gap || undated ? (days.length ? 'partial' : 'unavailable') : 'complete',
  });
  return rows;
}
