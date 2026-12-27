// The dashboard's historical read of a caller-prepared bare ledger. Only the bundled backlog reads its contents.
import { devNull } from 'node:os';
import { isId } from '../components/backlog/lib/cache.mjs';
import { byOrdinal, priorityOf } from '../components/backlog/lib/groom.mjs';
import { git, gitEnv, pointReader, readLedger, setGitEnv } from '../components/backlog/lib/ledger.mjs';
import { buildModel, deriveTask, effectiveRoles } from '../components/backlog/lib/state.mjs';

// The store supplies ledger ancestry (for frozen handovers) but no evidence about code. Never send a receipt's
// branch, range or command to Git. Historical derivation marks the questions it cannot settle from receipts.
function ledgerEvidence(store, ledger) {
  let index;
  return {
    hasCommit: () => false,
    revCount: () => null,
    isAncestor(a, b) {
      index ??= new Map(git(store, ['rev-list', '--first-parent', ledger, '--']).out.split('\n').map((id, i) => [id, i]));
      return index.has(a) && index.has(b) && index.get(a) >= index.get(b);
    },
  };
}

function snapshot(store, ledger) {
  const [bare, shallow] = git(store, ['rev-parse', '--is-bare-repository', '--is-shallow-repository']).out.split('\n');
  if (bare !== 'true') throw new Error('expected a bare ledger repository');
  const object = git(store, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: ledger + '\n' }).out;
  if (object !== ledger + ' commit') throw new Error('expected an exact ledger commit');

  const snap = readLedger(store, ledger);
  // readLedger also returns empty text for a missing blob. Only Git's empty blob can really have that text.
  const files = new Map();
  let empty;
  for (const [name, blob, text] of snap.files) {
    if (text === '') {
      empty ??= git(store, ['hash-object', '--stdin'], { input: '' }).out;
      if (blob !== empty) throw new Error(`unreadable ledger file: ${name}`);
    }
    files.set(name, text);
  }
  const order = new Map(snap.order.map(([name, index, commit]) => [name, { index, commit }]));
  const model = buildModel(files, order);
  if (model.errors.length) throw new Error(model.errors.join('\n'));
  if (model.hbError) throw new Error(model.hbError);
  if (!model.tasks.size && !files.get('config.yml')?.trim()) throw new Error('uninitialized ledger');
  // pointReader frames each commit:path request with a newline.
  for (const task of model.tasks.values()) {
    if (/[\r\n]/.test(task.file)) throw new Error('invalid ledger task filename');
  }
  model.point = pointReader(store);
  model.ask = ledgerEvidence(store, ledger);
  const memo = new Map();
  const details = new Map();
  const tasks = [];
  const common = { ledger, newer: model.newer, incompleteHistory: shallow === 'true' };
  function visit(task) {
    const { id, meta, sections } = task;
    const d = deriveTask(model, id, { repo: store, memo, historical: true });
    const roles = d.roles ?? effectiveRoles(model, task);
    const { stage, condition, parent, children, claim, historicalGaps = [] } = d;
    const facts = {
      id, stage, condition, parent, historicalGaps, stageSince: d.stageSince ?? null,
      paused: d.paused ?? null, regrill: d.regrill ?? null, declined: d.declined ?? null,
      groomHold: d.groomHold ?? null, startHold: d.startHold ?? null,
    };
    tasks.push({
      ...facts, title: meta.title, children: children.map((c) => c.id),
      ordinal: meta.ordinal ?? null, priority: priorityOf(task), labels: [].concat(meta.labels ?? []),
      parent_task_id: String(meta.parent_task_id ?? '').trim() || null,
      dependencies: [].concat(meta.dependencies ?? []), references: [].concat(meta.references ?? []),
      claimant: claim?.actor.id ?? null, coordinator: roles.coordinator.holder || null,
    });
    const derived = { ...facts, children, claim, roles, open: d.open, advice: d.advice, ignored: d.ignored };
    details.set(id, { ...common, id, meta, sections, owner: roles.owner.holder || null, derived });
    for (const child of children) visit(model.tasks.get(child.id));
  }
  for (const task of byOrdinal(model)) if (!model.parents.has(task.id)) visit(task);
  return { ...common, tasks, details };
}

// Keep the method out of the data sent through a worker port.
export function withTaskLookup({ details, ...data }) {
  return {
    ...data,
    show(id) {
      if (!details.has(id)) throw new Error(`no task ${id} at ${data.ledger}`);
      return details.get(id);
    },
  };
}

// Returns the List fields for all tasks (including CLOSED) and show(id) for the same revision. Both carry
// ledger-wide newer receipt warnings and incompleteHistory. Per-task historicalGaps are on the row and its derived state.
export function readRemoteLedger(store, ledger) {
  return withTaskLookup(readRemoteLedgerData(store, ledger));
}

// Finish every Git read synchronously before restoring the backlog library's per-call environment.
export function readRemoteLedgerData(store, ledger) {
  if (!isId(ledger)) throw new Error('expected a full ledger commit id');
  const previous = gitEnv();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  setGitEnv({
    ...env, GIT_DIR: '.', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull,
    GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1',
  });
  try {
    return snapshot(store, ledger);
  } finally {
    setGitEnv(previous);
  }
}
