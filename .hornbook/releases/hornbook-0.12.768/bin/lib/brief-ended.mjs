// DH-2294: the store of finished tasks hb brief, the start screen (DH-2627), hb task list (DH-2843) and hb task sizes (DH-2886) share,
// brief-ended.json in the task script's cache folder (lib/cache.mjs), so another release's script starts with an empty one.
// Of a DONE or CLOSED task briefOf and startOf read only its stage, route, condition and claim, a row of list also the
// coordinator in force, the time of a requested new refinement, since when it is in its stage, its pause (DH-2879) and whether the task has a goal-fit record of its own, a row of sizes
// its delivery (state.mjs, noteRecords: the last verified range and the groom and review rounds), and
// deriveTask reads only the stage of a dependency or child; the store keeps those and gives them back instead of deriving
// the task while everything that decided them holds: the task file and its own receipts, those of its parent (whose roles
// decide whether a split child's role change counts) and of the parents above it, the backlog-wide receipts and the ledger
// settings, its dependencies and children (each reused in the same call) and every ref its derivation read, of which only
// an integration tip may have moved forward. Receipts are compared by name, hash and order and never parsed for it.
// What sizes reads of the card against the settings (its size, class and checks finding) is never kept: the default build
// model decides it too, and that comes from the active release, not the ledger.
import { isId } from './cache.mjs';
import { sha256 } from './format.mjs';
import { deriveTask, ended, liveBranch } from './state.mjs';
import { workflowRef } from './remotes.mjs';

const FILE = 'brief-ended.json';
const hashOf = (value) => sha256(JSON.stringify(value));
const commonKey = (model) => hashOf([model.files?.get('hb.json') ?? null, model.files?.get('config.yml') ?? null, model.receipts.marks('*')]);
const taskKey = (model, t) => {
  const parent = model.tasks.get(model.parents.get(t.id));
  return hashOf([t.raw, model.receipts.marks(t.id), parent ? taskKey(model, parent) : null]);
};
// An entry without a whole delivery, as an older or altered one, is worked out again; its range reaches git diff.
const whole = (n) => Number.isInteger(n) && n >= 0;
const deliveryHolds = (d) => !!d && (d.range === null || (isId(d.range?.base) && isId(d.range?.head)))
  && whole(d.groomRounds) && (d.reviewRounds === null || whole(d.reviewRounds));
const sameIds = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

// The refs a task's integration tip is read from (state.mjs, integrationSha): only these may move forward.
function tipRefs(model, t) {
  const branch = liveBranch(model.hb, liveBranch(model.hb, t.meta.integration) || model.hb?.integration || 'main');
  return new Set([workflowRef(model, branch), `refs/heads/${branch}`]);
}

// The store of one call: view(model) gives briefOf, startOf, list or sizes the model it derives through, save() writes the file at most once.
// An unreadable or malformed file counts as empty; with readOnly (or a read-only cache) nothing is written.
export function endedStore(cache, { readOnly = false } = {}) {
  const disk = cache.keptJson(FILE);
  const stored = disk && typeof disk.common === 'string' && disk.entries && typeof disk.entries === 'object' && !Array.isArray(disk.entries) ? disk : { common: null, entries: {} };
  let common = null, kept = {}, changed = false;
  return {
    // A view of `model` for these readers: derived() reads stored entries from a layer over the call's memo (model.memo), and
    // deriveTask's recursion uses the same layer. Everything else is derived into that memo as today; an entry never enters it.
    view(model) {
      common = commonKey(model);
      const entries = stored.common === common ? stored.entries : {};
      const memo = model.memo ?? new Map();
      const checked = new Map();
      const forward = new Map();
      // One ancestry answer per recorded and current tip.
      const movedOn = (from, to) => {
        const k = `${from}..${to}`;
        if (!forward.has(k)) forward.set(k, !!from && !!to && model.ask.isAncestor(from, to));
        return forward.get(k);
      };
      const refsHold = (recorded, tips) => Object.entries(recorded).every(([ref, sha]) => {
        const now = model.refs?.get(ref) ?? null;
        return now === sha || (tips.has(ref) && movedOn(sha, now));
      });
      // The stored state of a task whose entry still holds, else null; a cycle reuses nothing.
      const reuse = (id) => {
        if (checked.has(id)) return checked.get(id);
        checked.set(id, null);
        let hit = null;
        try {
          const e = Object.hasOwn(entries, id) ? entries[id] : null;
          const t = model.tasks.get(id);
          const children = model.children.get(id) ?? [];
          if (e && t && ended(e.task?.stage) && deliveryHolds(e.task.delivery) && e.key === taskKey(model, t) && sameIds(e.children, children)
            && (t.meta.dependencies ?? []).every((d) => model.tasks.has(d) && reuse(d)) && children.every((c) => reuse(c))
            && refsHold(e.refs, tipRefs(model, t))) hit = { id, ...e.task };
        } catch { hit = null; }
        checked.set(id, hit);
        if (hit) kept[id] = entries[id];
        return hit;
      };
      // The tasks being derived, innermost last, and the refs each read itself.
      const deriving = [];
      const reads = new Map();
      const refs = new Map(model.refs ?? []);
      refs.get = (ref) => {
        const sha = Map.prototype.get.call(refs, ref);
        if (deriving.length) reads.get(deriving.at(-1))[ref] = sha ?? null;
        return sha;
      };
      const record = (id, d) => {
        const t = model.tasks.get(id);
        if (!t || d.cycle || !ended(d.stage)) return;
        kept[id] = { key: taskKey(model, t), children: model.children.get(id) ?? [], refs: reads.get(id),
          task: { stage: d.stage, condition: d.condition ?? null, claim: d.claim ?? null, ...(d.route && { route: d.route }),
            ...(d.roles && { roles: { coordinator: { holder: d.roles.coordinator.holder } } }), ...(d.regrill && { regrill: d.regrill }), ...(d.stageSince && { stageSince: d.stageSince }), ...(d.paused && { paused: d.paused }), ownGoalFit: d.ownGoalFit, delivery: d.delivery } };
        changed = true;
      };
      const layered = {
        has(id) {
          if (reuse(id) || memo.has(id)) return true;
          if (!deriving.includes(id)) { deriving.push(id); reads.set(id, {}); }
          return false;
        },
        get: (id) => checked.get(id) ?? memo.get(id),
        set(id, d) {
          memo.set(id, d);
          const i = deriving.lastIndexOf(id);
          if (i >= 0) { record(id, d); deriving.length = i; }
          return layered;
        },
      };
      // Writes go to the model itself, so the facts it keeps lazily stay shared with the rest of the call.
      const view = new Proxy(model, { get: (target, key) => (key === 'refs' ? refs : key === 'derived' ? derived : target[key]) });
      const derived = (id) => deriveTask(view, id, { repo: model.root, memo: layered });
      return view;
    },
    save() {
      const dropped = Object.keys(stored.entries).some((id) => !Object.hasOwn(kept, id));
      if (readOnly || !common || (!changed && !dropped && stored.common === common)) return;
      cache.keepJson(FILE, { common, entries: kept });
    },
  };
}
