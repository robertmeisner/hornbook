// What a run makes for the project to keep (DH-1635). A step lists files in <artifacts>/deliverables.json; after a final
// run hb copies each declared artifact into the main checkout under hb-deliverables/<task>/<run>/files/, checks its
// sha256 and writes a manifest beside it. Files the run committed (`project` entries, and a `files` entry that is only on
// the run's branch, added or changed there) are recorded, not copied. Never
// throws to its caller and never changes a run's verdict.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { taskIdOf } from './suggestions.mjs';
import { bareFileName, exists, git, readJson, run, writeJsonAtomic } from './util.mjs';

export const DECLARATION = 'deliverables.json';
export const FOLDER = 'hb-deliverables';
const KEPT = ['preserved', 'in-project'];
const RECOVERY = {
  missing: () => 'the run did not write this file; start a new run of the task to make it',
  unsafe: () => "correct the step's declaration in a new run; a re-check of this run gives the same result",
  conflict: (r) => `move ${r.location} aside, then run hb run --check ${r.run}`,
  failed: (r) => `hb could not keep this file (${r.error}); fix that cause, then run hb run --check ${r.run}`,
};

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const lstat = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; } };
const posix = (p) => p.split(path.sep).join('/');

// The main checkout, never a linked worktree: the parent of the common git directory, as engineUsed reads it.
function mainCheckout(project) {
  const common = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return common.ok ? path.dirname(common.stdout.trim()) : path.resolve(project);
}

const previewPath = (p) => typeof p === 'string' && relative(p)
  && path.posix.normalize(p.replaceAll('\\', '/')).split('/')[0].toLowerCase() !== REFERENCES;

// [{ path, source, preview? }], empty when it lists nothing, or null when the declaration is malformed.
function entriesOf(text) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).some((k) => k !== 'files' && k !== 'project' && k !== 'previews')) return null;
  const list = (key) => (key in d ? d[key] : []);
  if (![list('files'), list('project')].every((l) => Array.isArray(l) && l.every((e) => typeof e === 'string'))) return null;
  const files = list('files');
  const previews = Array.isArray(d.previews) && d.previews.every(p => previewPath(p) && files.includes(p))
    ? new Set(d.previews) : new Set();
  const entries = files.map(p => ({ path: p, source: 'artifact', preview: previews.has(p) }));
  for (const p of list('project')) entries.push({ path: p, source: 'project' });
  return entries;
}

const relative = (p) => p !== '' && !p.includes('\0') && !path.isAbsolute(p) && !path.win32.isAbsolute(p) && !p.split(/[\\/]/).includes('..');

// The artifact's bytes, or its status. Every component is checked, so a linked folder cannot bring in a file from outside.
function artifactBytes(artifacts, rel) {
  let at = artifacts;
  for (const part of path.normalize(rel).split(path.sep).filter((s) => s && s !== '.')) {
    at = path.join(at, part);
    const st = lstat(at);
    if (!st) return { status: 'missing' };
    if (st.isSymbolicLink()) return { status: 'unsafe' };
  }
  return lstat(at).isFile() ? { bytes: fs.readFileSync(at) } : { status: 'unsafe' };
}

// Copies bytes to dest once; an existing different file stays as it is.
function keep(bytes, dest) {
  const st = lstat(dest);
  if (st) return st.isFile() && sha256(fs.readFileSync(dest)) === sha256(bytes) ? 'preserved' : 'conflict';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx' });
    if (sha256(fs.readFileSync(tmp)) !== sha256(bytes)) throw new Error('the copy does not match its source');
    fs.renameSync(tmp, dest);
  } finally { fs.rmSync(tmp, { force: true }); }
  return 'preserved';
}

// hb-deliverables/ stays out of git: its .gitignore ignores everything in it.
function ignoreFolder(checkout) {
  const ignore = path.join(checkout, FOLDER, '.gitignore');
  if (exists(ignore)) return;
  fs.mkdirSync(path.dirname(ignore), { recursive: true });
  try { fs.writeFileSync(ignore, '*\n', { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

// A file committed at the end of the run's branch: its sha256, or its status.
function committed(checkout, ref, rel) {
  if (!ref || !git(checkout, 'rev-parse', '-q', '--verify', `${ref}^{commit}`).ok) return { status: 'missing', gone: true };
  const listed = git(checkout, '--literal-pathspecs', 'ls-tree', '-z', ref, '--', rel);
  const want = posix(path.normalize(rel));
  const entry = listed.stdout.split('\0').map((l) => l.match(/^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s)).find((m) => m && m[4] === want);
  if (!entry) return { status: 'missing' };
  if (!['100644', '100755'].includes(entry[1])) return { status: 'unsafe' };
  return { sha256: sha256(run('git', ['cat-file', 'blob', entry[3]], { cwd: checkout, encoding: 'buffer' }).stdout) };
}

// A listed loose file the run put on its own branch instead (DH-3065): counted only when the branch added or changed it
// since the run began, so a file the run merely found is still missing. Without a recorded start nothing is counted.
function madeOnBranch(ctx, rel) {
  if (!ctx.baseline) return null;
  const now = committed(ctx.checkout, ctx.ref, rel);
  if (now.gone) return ctx.prior.find((i) => i.source === 'project' && i.path === rel && i.status === 'in-project') ?? null;
  const then = committed(ctx.checkout, ctx.baseline, rel);
  return !now.sha256 || then.gone || now.sha256 === then.sha256 ? null
    : { path: rel, source: 'project', status: 'in-project', location: posix(path.normalize(rel)), sha256: now.sha256 };
}

function itemOf(entry, ctx) {
  const base = { path: entry.path, source: entry.source };
  const out = (status, location = null, sum = null, error) => {
    const item = { ...base, status, location, sha256: sum, ...(error && { error }) };
    if (status === 'preserved' && entry.preview) item.preview = true;
    return KEPT.includes(status) ? item : { ...item, recovery: RECOVERY[status]({ location, run: ctx.run, error }) };
  };
  try {
    if (!relative(entry.path)) return out('unsafe');
    if (entry.source === 'project') {
      const found = committed(ctx.checkout, ctx.ref, entry.path);
      // A branch removed after an earlier check keeps that check's result.
      const before = found.gone && ctx.prior.find((i) => i.source === 'project' && i.path === entry.path && i.status === 'in-project');
      if (before) return before;
      return found.status ? out(found.status) : out('in-project', posix(path.normalize(entry.path)), found.sha256);
    }
    const src = artifactBytes(ctx.artifacts, entry.path);
    if (src.status) return (src.status === 'missing' && madeOnBranch(ctx, entry.path)) || out(src.status);
    const dest = path.join(ctx.dir, 'files', entry.path);
    return out(keep(src.bytes, dest), posix(path.relative(ctx.checkout, dest)), sha256(src.bytes));
  } catch (e) {
    return out('failed', null, null, String(e.message).split('\n')[0]);
  }
}

// null when the run has no task or no declaration; otherwise { run, task, status, items, manifest }, where status is
// `complete` when every item is preserved or in-project. A run whose artifacts folder is gone gives its manifest's result.
export function preserveDeliverables(record, { project = record?.workingPath } = {}) {
  const task = taskIdOf(record);
  if (!task || !bareFileName(record?.run) || !project) return null;
  const { run: runId } = record;
  let manifest = null;
  try {
    const checkout = mainCheckout(project);
    const dir = path.join(checkout, FOLDER, task, runId);
    const file = path.join(dir, 'manifest.json');
    manifest = posix(path.relative(checkout, file));
    let prior = null;
    try { prior = readJson(file, null); } catch { /* an unreadable manifest is written again */ }
    const result = (m) => m && { ...m, manifest };
    if (!record.artifacts || !exists(record.artifacts)) return result(prior);
    const declaration = path.join(record.artifacts, DECLARATION);
    if (!lstat(declaration)) return null;
    const entries = lstat(declaration).isFile() ? entriesOf(fs.readFileSync(declaration, 'utf8')) : null;
    // Nothing to keep writes nothing, unless an earlier check left a manifest to replace.
    if (entries?.length === 0 && !lstat(file)) return { run: runId, task, status: 'complete', items: [], manifest: null };
    ignoreFolder(checkout);
    const ctx = { run: runId, checkout, dir, artifacts: record.artifacts, ref: record.provenance?.branch ?? null, baseline: record.provenance?.baseline ?? null, prior: Array.isArray(prior?.items) ? prior.items : [] };
    const items = entries ? entries.map((e) => itemOf(e, ctx))
      : [{ path: DECLARATION, source: 'artifact', status: 'unsafe', location: null, sha256: null, recovery: RECOVERY.unsafe() }];
    const next = { run: runId, task, status: items.every((i) => KEPT.includes(i.status)) ? 'complete' : 'incomplete', items };
    if (JSON.stringify(prior) !== JSON.stringify(next)) { fs.mkdirSync(dir, { recursive: true }); writeJsonAtomic(file, next); }
    return result(next);
  } catch (e) {
    const error = String(e.message).split('\n')[0];
    return { run: runId, task, status: 'incomplete', manifest: null,
      items: [{ path: DECLARATION, source: 'artifact', status: 'failed', location: null, sha256: null, error, recovery: RECOVERY.failed({ run: runId, error }) }] };
  }
}

// The run's declared files whose only copy is its artifacts (DH-1637): [{ run, task, path }], recomputed from the
// declaration and hb-deliverables/ without trusting a manifest. Reads only. No task, no declaration, a declaration hb
// rejects and a file that is gone or unsafe hold nothing; a file hb cannot read holds the run, naming it.
export function deliverablesHeld(artifacts, project) {
  const run = path.basename(path.resolve(artifacts));
  const held = (task, p) => [{ run, task, path: p }];
  let task = null;
  try {
    const declaration = path.join(artifacts, DECLARATION);
    const provenance = path.join(artifacts, 'provenance.json');
    if (!lstat(declaration) || !lstat(provenance)) return [];
    try { task = taskIdOf({ provenance: readJson(provenance) }); } catch { return held(null, 'provenance.json'); }
    if (!task) return [];
    const entries = lstat(declaration).isFile() ? entriesOf(fs.readFileSync(declaration, 'utf8')) : null;
    const checkout = mainCheckout(project);
    const out = [];
    for (const e of (entries ?? []).filter((x) => x.source === 'artifact' && relative(x.path))) {
      try {
        const src = artifactBytes(artifacts, e.path);
        if (src.status) continue;
        const dest = path.join(checkout, FOLDER, task, run, 'files', e.path);
        if (!lstat(dest)?.isFile() || sha256(fs.readFileSync(dest)) !== sha256(src.bytes)) out.push({ run, task, path: e.path });
      } catch { out.push({ run, task, path: e.path }); }
    }
    return out;
  } catch { return held(task, DECLARATION); }
}

// A task's protected references (DH-1636): fixed copies of files the task depends on, under
// hb-deliverables/<task>/references/, each recorded in that folder's manifest.json.
const REFERENCES = 'references';
const referencesManifest = (checkout, task) => path.join(checkout, FOLDER, task, REFERENCES, 'manifest.json');

// The manifest's items; [] when there is none. An unreadable or malformed manifest throws, naming it.
function referenceItems(checkout, task) {
  const file = referencesManifest(checkout, task);
  let items;
  try { items = readJson(file, { items: [] }).items; } catch (e) { throw new Error(`cannot read the references manifest ${file}: ${String(e.message).split('\n')[0]}`); }
  if (!Array.isArray(items) || items.some((i) => !i || !bareFileName(i.name) || typeof i.file !== 'string' || !/^[0-9a-f]{64}$/.test(i.sha256))) {
    throw new Error(`cannot read the references manifest ${file}: it is not a list of references`);
  }
  return items;
}

const roleHolders = (show, role) => (show.roles ? show.roles[role]?.actors ?? [] : role === 'coordinator' ? [show.meta?.coordinator, ...(show.coordinators ?? [])] : [show.meta?.[role]]);

// Copies one file into the task's references and records it; `show` is the task as `hb task show --json` gives it.
// `tryout` is the run whose confirmation keeps its own tried repair (DH-3115); an entry someone else protects too, by hand
// or from another run, loses that mark for good, so no later confirmation takes it back.
// Returns { added, item, manifest }. A refusal throws, naming its cause, before anything is written.
export function protectReference(project, source, { task, actor, show, tryout, now = new Date() }) {
  if (!bareFileName(task) || show?.id !== task) throw new Error(`task ${task} does not exist`);
  if (['DONE', 'CLOSED'].includes(show.derived?.stage)) throw new Error(`${task} is ${show.derived.stage}; only an open task takes references`);
  if (![...roleHolders(show, 'coordinator'), ...roleHolders(show, 'po')].includes(actor)) throw new Error(`${actor} is neither ${task}'s coordinator nor its PO`);
  const from = path.resolve(String(source));
  const st = lstat(from);
  if (!st) throw new Error(`${from} does not exist`);
  if (st.isSymbolicLink()) throw new Error(`${from} is a symbolic link; protect the file it points to`);
  if (!st.isFile()) throw new Error(`${from} is not a regular file`);
  const checkout = mainCheckout(project);
  const items = referenceItems(checkout, task);
  const bytes = fs.readFileSync(from);
  const sum = sha256(bytes);
  const manifest = referencesManifest(checkout, task);
  const same = items.find((i) => i.sha256 === sum);
  if (same) {
    if (same.tryout && same.tryout !== tryout) {
      delete same.tryout;
      writeJsonAtomic(manifest, { task, items });
    }
    return { added: false, item: same, manifest };
  }
  const name = `${sum.slice(0, 12)}-${path.basename(from)}`;
  const dest = path.join(path.dirname(manifest), name);
  ignoreFolder(checkout);
  if (keep(bytes, dest) !== 'preserved') throw new Error(`${dest} already holds other bytes; move it aside`);
  const item = { name, file: posix(path.relative(checkout, dest)), sha256: sum, source: from, actor, at: now.toISOString(), ...(tryout && { tryout }) };
  writeJsonAtomic(manifest, { task, items: [...items, item] });
  return { added: true, item, manifest };
}

// Takes back the references that only an earlier, stopped confirmation of the tryout run `tryout` kept, except the
// sha256 sums in `keep`. The manifest goes first: a run reads that, and a file left without its entry reaches no build.
export function takeBackReferences(project, { task, tryout, keep }) {
  const checkout = mainCheckout(project);
  const items = referenceItems(checkout, task);
  const gone = items.filter((i) => i.tryout === tryout && !keep.includes(i.sha256));
  if (!gone.length) return;
  const manifest = referencesManifest(checkout, task);
  writeJsonAtomic(manifest, { task, items: items.filter((i) => !gone.includes(i)) });
  for (const { name } of gone) fs.rmSync(path.join(path.dirname(manifest), name), { force: true });
}

// One run-message line per protected reference of the task, for the provenance gate to verify and copy (DH-1636).
export function referenceLines(project, task) {
  const checkout = mainCheckout(project);
  const dir = path.dirname(referencesManifest(checkout, task));
  return referenceItems(checkout, task).map((i) => `Reference: source ${JSON.stringify(path.join(dir, i.name))} (SHA-256 ${i.sha256}) as ${JSON.stringify(i.name)}. The provenance gate verifies and copies it to $ARTIFACTS_DIR/references/${i.name}; read that copy.`);
}

// Protected references and preserved outputs, one task or all: { kind, path, sha256, task, run?, status?, preview? }.
export function listDeliverables(project, { task } = {}) {
  const checkout = mainCheckout(project);
  const root = path.join(checkout, FOLDER);
  if (task !== undefined && !bareFileName(task)) throw new Error(`invalid task id ${task}`);
  const tasks = task !== undefined ? [task] : (exists(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : []);
  const out = [];
  for (const t of tasks) {
    for (const i of referenceItems(checkout, t)) out.push({ kind: 'reference', path: i.file, sha256: i.sha256, task: t });
    const dir = path.join(root, t);
    const runs = exists(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== REFERENCES).map((d) => d.name).sort() : [];
    for (const r of runs) {
      const file = path.join(dir, r, 'manifest.json');
      if (!exists(file)) continue;
      let m;
      try { m = readJson(file); } catch (e) { throw new Error(`cannot read ${file}: ${String(e.message).split('\n')[0]}`); }
      for (const i of Array.isArray(m?.items) ? m.items : []) {
        const item = { kind: 'output', path: i.location ?? null, sha256: i.sha256 ?? null, task: t, run: r, status: i.status };
        if (i.preview === true && i.source === 'artifact' && i.status === 'preserved' && previewPath(i.path)) item.preview = true;
        out.push(item);
      }
    }
  }
  return out;
}

// Where the copies hb keeps of deliverables and references lie (DH-2910). A committed one has no copy of its own.
export const keptFiles = (project) => listDeliverables(project).filter((i) => i.path && (i.kind === 'reference' || i.status === 'preserved')).map((i) => path.join(mainCheckout(project), i.path));
