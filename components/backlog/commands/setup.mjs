// hb task commands for setting up and repairing the ledger: docs, init, role-default, set, migrate, redact and verify (DH-2298).
// Shared state and helpers come from task.mjs, which imports this module: read them only inside functions, never at load.
import { documents } from '../lib/documents.mjs';
import { fastLaneSettings } from '../lib/fast-lane.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { STATUSES, TASK_SIZES, canonical, parseTask, renderTask, stringifyYaml, fullTaskFileName, taskFileName, taskVersion } from '../lib/format.mjs';
import { BRANCH, assertCheckoutFree, assertNotElsewhere, checkLastSeen, clearRefs, dirtyFiles, ensureCheckout, fetchLedger, git, ledgerPath, redactionOf, tip, buildCommit } from '../lib/ledger.mjs';
import { commonDir } from '../lib/cache.mjs';
import { byOrdinal, PARALLEL_DEFAULTS, parallelSettings, refuse, runRows } from '../lib/groom.mjs';
import { defaultsSplit, defaultsWarning } from '../lib/build-split.mjs';
import { CLOSED, ROLE_DEFAULTS, STAGE, projectOwner, quotesProblem, starHandoverCoordinator, ended, makeActor, roleDefaults } from '../lib/state.mjs';
import { DEFAULT } from '../lib/next-step.mjs';
import { showState, statePath, stateRel } from '../lib/names.mjs';
import { RedactRefusal, readStrings, rewriteHistory, valueMapper } from '../lib/redact.mjs';
import { guardWorkflowWrite, pushWorkflowRefs } from '../lib/remotes.mjs';
import { CHANNEL_SUMMARY, SUMMARY_FORM, activeRelease, agentOwner, agentOwnerHow, assertRemoteBranch, call, callerGroups, chatWords, defaultBranch, guardWrite, harness, LEDGER_COMMIT, listedHeads, load, loadLocal, newReceipt, out, ownerWrite, print, quotesKept, rawGit, remoteGit, routeName, routeRef, write } from '../task.mjs';

// --out writes the bytes itself, because shells re-encode redirects (PowerShell 5.1 writes UTF-16).
// What the rewritten head reads differently from the old one, once the listed strings and changed fingerprints are mapped:
// its task ids, its ledger errors, and each task's stage, claim and open findings (DH-2191). Names no string.
function redactionProblems(before, after, mapValue) {
  const same = (a, b) => canonical(mapValue(a) ?? null) === canonical(b ?? null);
  const problems = [];
  const ids = [...before.tasks.keys()].sort();
  if (!same(ids, [...after.tasks.keys()].sort())) problems.push('the task ids differ');
  if (!same(before.errors, after.errors)) problems.push(`the ledger errors differ (${before.errors.length} before, ${after.errors.length} after)`);
  for (const id of ids) {
    if (!after.tasks.has(id)) continue;
    const [a, b] = [before.derived(id), after.derived(id)];
    for (const key of ['stage', 'claim', 'open']) if (!same(a[key], b[key])) problems.push(`${id} ${key === 'open' ? 'open findings' : key} ${key === 'stage' ? `${a.stage} became ${b.stage}` : 'differs'}`);
  }
  return problems;
}

// Who may change a harness setting (DH-714): a person; the owner when it is an agent (config.yml role_defaults); a
// ledger-wide owner delegate (a person's delegation, scope "*"). The two shared-file lists also admit the coordinator and
// product owner defaults and a ledger-wide PO delegate; fastLane and taskSize stay open to a ledger-wide delegate of any role and
// pumpConfirm to a ledger-wide PO delegate. Returns { person } or { via }, the words the commit carries, or null.
const SHARED_LISTS = ['parallel.additive', 'parallel.exclusive'];
// The settings of the fast lane, which any ledger-wide delegate may change too.
const LANE_SETTINGS = ['fastLane', 'taskSize'];

function settingVia(model, defaults, actor, key) {
  if (actor.kind === 'human' && actor.id.startsWith('human:')) return { person: true };
  const roles = ['owner', ...(SHARED_LISTS.includes(key) ? ['coordinator', 'po'] : [])];
  const role = roles.find((r) => defaults[r] === actor.id);
  if (role) return { via: `as the ${role} default` };
  const wide = (model.receipts.get('*') ?? []).find((r) => r.type === 'delegation' && r.scope === '*' && r.delegate === actor.id && r.actor?.kind === 'human'
    && (LANE_SETTINGS.includes(key) || r.role === 'owner' || (r.role === 'po' && (SHARED_LISTS.includes(key) || key === 'pumpConfirm'))));
  return wide ? { via: `by delegation ${wide.file} (${wide.role}, every task)` } : null;
}

// The refusal names who may change the key and the command.
const settingRefusal = (defaults, actor, key) => {
  const shared = SHARED_LISTS.includes(key);
  const delegate = shared || key === 'pumpConfirm' ? 'owner or PO' : LANE_SETTINGS.includes(key) ? '' : 'owner';
  const who = ['a person', `the owner (${defaults.owner || 'none named'})`,
    ...(shared ? [`the coordinator (${defaults.coordinator || 'none'}) or product owner (${defaults.po || 'none'}) default`] : []),
    `a ledger-wide ${delegate ? `${delegate} ` : ''}delegate`];
  return refuse(`${actor.id} may not change ${key === 'role-default' ? 'a role default' : key}: it is changed by ${who.join(', ')}: hb task ${key === 'role-default' ? 'role-default <role>=<value>' : `set ${key} <value>`} --channel "<why>" --as <one of them>`);
};

// An agent says why: its --channel text, and the role or delegation it rests on, go into the commit message.
function settingNote(opts, actor, key, admitted) {
  const channel = String(opts.channel ?? '').trim();
  if (admitted.person) return channel ? ` (${channel})` : '';
  if (!channel) throw refuse(`${actor.id} may change ${key} ${admitted.via}, but an agent gives its reason: add --channel "<why and where it was decided>"; nothing was written`);
  return ` (${admitted.via}; channel: ${channel})`;
}

// The branch a new ledger lands tasks on: on the default route the checked-out branch's upstream on origin
// (hb init --local-remote publishes a worktree branch as main), else the primary checkout's branch, else the default.
function projectBranch() {
  const current = rawGit(call.route.primary ?? call.project, ['branch', '--show-current'], { allowFail: true });
  if (current.ok && current.out) {
    const branch = current.out.replace(/\r?\n$/, '');
    if (call.route.key) return branch;
    const upstream = rawGit(call.project, ['for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', `refs/heads/${branch}`], { allowFail: true });
    const [remote, ref = ''] = upstream.ok ? upstream.out.replace(/\r?\n$/, '').split(' ') : [];
    return remote === 'origin' && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : branch;
  }
  if (call.route.key) return 'main';
  const head = rawGit(call.project, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true });
  return head.ok && head.out.startsWith('origin/') ? head.out.slice('origin/'.length).replace(/\r?\n$/, '') : 'main';
}

function migrateManifest(opts) {
  if (opts._.length || opts.stage.length || opts.claim.length) throw new Error('--manifest cannot be combined with a Markdown file, --stage or --claim');
  const data = JSON.parse(fs.readFileSync(path.resolve(call.cwd, opts.manifest), 'utf8'));
  if (data?.schema !== 1 || !Array.isArray(data.tasks) || !data.tasks.length) throw new Error('manifest requires schema 1 and a nonempty tasks array');
  const ids = new Map(), filenames = new Set();
  const nonempty = (s) => typeof s === 'string' && !!s.trim();
  const list = (v) => Array.isArray(v) && v.every(nonempty);
  const lists = new Set(['labels', 'dependencies', 'references', 'paths']);
  const metaKeys = new Set(['id', 'title', 'created_date', 'updated_date', 'labels', 'dependencies', 'references', 'ordinal', 'po', 'owner', 'coordinator', 'implementer', 'baseline', 'integration', 'environment', 'paths', 'permissions', 'parent_task_id', 'next']);
  const sectionKeys = new Set(['description', 'scope', 'excluded', 'acceptance', 'dod', 'plan', 'questions', 'notes', 'summary']);
  for (const t of data.tasks) {
    if (!t || typeof t.meta !== 'object' || !t.meta || Array.isArray(t.meta) || typeof t.sections !== 'object' || !t.sections || Array.isArray(t.sections)) throw new Error('each task needs meta and sections objects');
    const m = t.meta;
    if (!/^[A-Z]+-\d+$/.test(m.id ?? '') || !nonempty(m.title) || /[\r\n]/.test(m.title)) throw new Error('invalid canonical id or title');
    if (ids.has(m.id)) throw new Error(`duplicate task id: ${m.id}`);
    ids.set(m.id, t);
    const filename = fullTaskFileName(m.id, m.title).toLowerCase();
    if (filename.length > 240 || /[. ]\.md$/.test(filename) || filenames.has(filename)) throw new Error('unsafe or duplicate task filename');
    filenames.add(filename);
    for (const [k, v] of Object.entries(m)) if (!metaKeys.has(k) || (lists.has(k) ? !list(v) : k === 'ordinal' ? !Number.isSafeInteger(v) || v < 1 : typeof v !== 'string')) throw new Error(`invalid metadata: ${k}`);
    for (const k of ['po', 'owner', 'coordinator', 'implementer', 'baseline', 'integration', 'environment', 'permissions']) if (!nonempty(m[k])) throw new Error(`missing metadata: ${k}`);
    for (const k of ['dependencies', 'paths']) if (!list(m[k])) throw new Error(`missing metadata list: ${k}`);
    for (const [k, v] of Object.entries(t.sections)) if (!sectionKeys.has(k) || (['acceptance', 'dod'].includes(k) ? !Array.isArray(v) || v.some(x => !x || typeof x.checked !== 'boolean' || !nonempty(x.text) || /[\r\n]/.test(x.text)) : typeof v !== 'string')) throw new Error(`invalid section: ${k}`);
    if (Object.values(t.sections).some(v => (Array.isArray(v) ? v.map(x => x.text) : [v]).some(s => /<!--\s*[^>]*?:\s*(?:BEGIN|END)\s*-->/i.test(s)))) throw new Error('section text contains a reserved marker');
    for (const k of ['description', 'scope', 'excluded', 'plan']) if (typeof t.sections[k] !== 'string') throw new Error(`missing section: ${k}`);
    for (const k of ['acceptance', 'dod']) if (!Array.isArray(t.sections[k])) throw new Error(`missing section: ${k}`);
    if (!STATUSES.includes(t.legacyStage) || !nonempty(t.history)) throw new Error('legacyStage and history are required');
    if (t.pausedReason !== undefined && !nonempty(t.pausedReason)) throw new Error('invalid pausedReason');
    if (t.claim !== undefined && (!t.claim || typeof t.claim !== 'object' || Array.isArray(t.claim) || Object.keys(t.claim).sort().join(',') !== 'baseline,branch,implementer' || !['implementer', 'branch', 'baseline'].every(k => nonempty(t.claim[k])) || !/^[a-z][a-z0-9-]*:[^\s:]+$/.test(t.claim.implementer) || t.claim.branch !== `hb/task/${m.id}` || !git(call.project, ['check-ref-format', `refs/heads/${t.claim.branch}`], { allowFail: true }).ok || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(t.claim.baseline) || STAGE[t.legacyStage] < STAGE.IMPLEMENTING)) throw new Error('invalid claim');
  }
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error(`cyclic dependency: ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of ids.get(id).meta.dependencies) {
      if (!ids.has(dep)) throw new Error(`dangling dependency: ${dep}`);
      visit(dep);
    }
    visiting.delete(id); visited.add(id);
  }
  for (const id of ids.keys()) visit(id);
  const parentVisiting = new Set(), parentVisited = new Set();
  function visitParent(id) {
    if (parentVisiting.has(id)) throw new Error(`cyclic parent: ${id}`);
    if (parentVisited.has(id)) return;
    parentVisiting.add(id);
    const parent = ids.get(id).meta.parent_task_id;
    if (parent !== undefined) {
      if (!ids.has(parent)) throw new Error(`dangling parent: ${parent}`);
      visitParent(parent);
    }
    parentVisiting.delete(id); parentVisited.add(id);
  }
  for (const id of ids.keys()) visitParent(id);
  const actor = makeActor(opts, call.env), time = Date.now();
  const res = write(opts, actor, (model, files) => {
    if (model.tasks.size) throw new Error('the ledger already has tasks; migrate runs once');
    const changes = [];
    const { owner } = roleDefaults(files);
    data.tasks.forEach((t, i) => {
      // As in the Markdown form: an agent imports no agent owner and does not pass over the owner default.
      ownerWrite(model, actor, t.meta.id, owner, t.meta.owner || owner);
      const meta = { ...t.meta, status: t.legacyStage };
      const sections = { ...t.sections, acceptance: t.sections.acceptance.map(x => ({ ...x, checked: false })), dod: t.sections.dod.map(x => ({ ...x, checked: false })), summary: '' };
      const content = renderTask(meta, sections), version = taskVersion(parseTask(content));
      changes.push([`tasks/${taskFileName(meta.id, meta.title)}`, content]);
      const legacyView = { acceptance: t.sections.acceptance, dod: t.sections.dod, summary: t.sections.summary ?? '' };
      changes.push(newReceipt('migrated', meta.id, { legacyStage: t.legacyStage, history: t.history, legacyView, taskVersion: version, ...(t.claim ? { claim: { ...t.claim, paths: meta.paths } } : {}) }, actor, 'coordinator', new Date(time + i * 2).toISOString()));
      if (t.pausedReason) changes.push(newReceipt('checkpoint', meta.id, { condition: 'PAUSED', reason: t.pausedReason, taskVersion: version }, actor, 'coordinator', new Date(time + i * 2 + 1).toISOString()));
    });
    // The ledger derives each stage from its receipts; a supplied stage the import cannot reproduce would be
    // rewritten in the task file, so refuse the whole manifest rather than lose the state it promises to keep.
    const check = (after) => {
      for (const t of data.tasks) {
        const stage = after.derived(t.meta.id).stage;
        if (stage !== t.legacyStage) throw new Error(`cannot import ${t.meta.id} as ${t.legacyStage}: the ledger derives ${stage} from the supplied evidence`);
      }
    };
    return { message: `Migrate manifest ${opts.manifest}`, check, changes };
  });
  print(opts, { ledger: res.commit, tasks: [...ids.keys()] }, `migrated ${ids.size} task(s)`);
}

const SETTINGS = ['parallel.max', 'parallel.exclusive', 'parallel.additive', 'integration', 'legacyIntegration', 'fastLane', 'taskSize', 'goalFit', 'maxRunChars', 'pumpConfirm', 'keepQuotes', 'admission', 'legacyRetiredHead'];

// Script hashes from the activation histories on origin/<base> and in this checkout.
function knownScripts(integration) {
  const base = call.route.key ? routeRef(integration) : git(call.project, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true }).out || 'origin/main';
  const histories = [];
  const remote = showState((spec) => git(call.project, ['show', spec], { allowFail: true }), base, 'active.json');
  if (remote.ok) histories.push(JSON.parse(remote.out).history ?? []);
  try { histories.push(JSON.parse(fs.readFileSync(statePath(call.project, 'active.json'), 'utf8')).history ?? []); } catch {}
  const entries = histories.flat();
  const scripts = new Set(entries.map((h) => h.scriptHash).filter(Boolean));
  const newest = entries.map((h) => h.release).filter(Boolean).sort(compareReleases).pop() ?? null;
  return { scripts, newest };
}

const releaseVersion = (id) => (id?.match(/(\d+)\.(\d+)\.(\d+)$/) ?? []).slice(1).map(Number);

const compareReleases = (a, b) => { const [x, y] = [releaseVersion(a), releaseVersion(b)]; return (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]) || 0; };

const newerRelease = (release, newest) => !!release && !!newest && releaseVersion(release).length === 3 && compareReleases(release, newest) > 0;

function rewrites() {
  const file = ledgerPath(call.project, 'ledger-rewrites', call.route);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

export function verifyHistory(model, { current = false, foreign = false } = {}) {
  const commit = model.commit;
  const problems = [...model.errors];
  const warnings = [...(model.newer ?? [])];
  if (git(call.project, ['rev-list', '--merges', '--count', commit]).out !== '0') problems.push('ledger has merge commits');
  const changed = git(call.project, ['log', '--format=', '--name-status', '--diff-filter=MDR', commit, '--', 'receipts', 'versions']).out;
  if (changed) problems.push(`receipts or versions were modified or deleted:\n${changed}`);
  const known = knownScripts(model.hb?.integration || 'main');
  if (!known.scripts.size) warnings.push('no release history with script hashes is available; script hashes were not checked');
  const dates = new Map();
  const format = '--format=%H%x00%T%x00%cI%x00%an%x00%ae%x00%cn%x00%ce%x00%P%x00%s%x00%B';
  const fields = git(call.project, ['log', '-z', format, commit]).out.split('\0');
  // Parents can follow their children in the log.
  const commits = [];
  for (let i = 0; i < fields.length - 1; i += 10) commits.push(fields.slice(i, i + 10));
  const trees = new Map(commits.map(([sha, tree]) => [sha, tree]));
  for (const [sha, tree, date, author, email, committer, committerEmail, parents, subject, body] of commits) {
    dates.set(sha, date);
    const script = body.match(/^Hb-Script: (\S+)/m)?.[1];
    const release = body.match(/^Hb-Release: (\S+)/m)?.[1];
    const fence = !script && /^Integration fence [0-9a-f]{16}$/.test(body.split('\n')[0])
      && /^Integration fence [0-9a-f]{16}$/.test(subject)
      && author === 'Hornbook' && email === 'hornbook@localhost'
      && committer === 'Hornbook' && committerEmail === 'hornbook@localhost'
      && /^[0-9a-f]+$/.test(parents) && tree === trees.get(parents);
    if (!script && !fence) problems.push(`${sha.slice(0, 12)}: not written by the task script`);
    else if (script && known.scripts.size && !known.scripts.has(script)) {
      if (newerRelease(release, known.newest)) warnings.push(`${sha.slice(0, 12)}: written by ${release}, newer than this checkout's ${known.newest}`);
      else problems.push(`${sha.slice(0, 12)}: script ${script.slice(0, 12)} is not in any recorded release`);
    }
  }
  // `at` is informational; the ledger order decides. Report receipts far from their commit's time.
  for (const list of model.receipts.values()) for (const r of list) {
    const date = r.commit && dates.get(r.commit);
    if (date && Math.abs(Date.parse(r.at) - Date.parse(date)) > 10 * 60000) warnings.push(`${r.file}: at ${r.at} is more than 10 minutes from its commit time ${date}`);
  }
  if (foreign) return { problems, warnings, notes: [] };
  // A rewrite a redaction receipt on this head records, of a tip at or behind its replaced head, is a note (DH-2192).
  const notes = [];
  const redaction = (old) => redactionOf(call.project, commit, old);
  for (const line of rewrites()) {
    const r = redaction(line.match(/ (\S+) replaced by /)?.[1]);
    if (r) notes.push(`ledger history was rewritten by the redaction ${r.file}: ${line}`);
    else problems.push(`ledger history was rewritten: ${line}`);
  }
  if (current) {
    const seen = checkLastSeen(call.project, commit, call.route);
    const r = !seen.ok && redaction(seen.seen);
    if (r) {
      notes.push(`last seen ${seen.seen.slice(0, 12)} was replaced by the redaction ${r.file}`);
      fs.writeFileSync(ledgerPath(call.project, 'ledger-tip', call.route), `${commit}\n`);
    } else if (!seen.ok) problems.push(`ledger was force-pushed: last seen ${seen.seen.slice(0, 12)} is not an ancestor of ${commit.slice(0, 12)}`);
  }
  return { problems, warnings, notes };
}

export default {
  docs(opts) {
    if (opts._.join(' ') !== 'refresh') throw new Error('usage: docs refresh [--commit <ref>] --as <actor>');
    const actor = makeActor(opts, call.env);
    let result;
    write(opts, actor, (model, files) => {
      result = documents(call.project, opts.commit ?? 'HEAD', files, model.now);
      if (opts.dryRun) out('stdout', `${result.results.join('\n')}\n`);
      return result.changes.length ? { changes: result.changes, message: `Refresh documents from ${result.commit.slice(0, 12)}` } : null;
    });
    out('stdout', `${result.results.join('\n')}\n`);
  },
  init(opts) {
    // Before the fetch, the write and the checkout: a refused init writes nothing anywhere.
    assertCheckoutFree(call.project, call.route);
    if (!opts.dryRun && !fs.existsSync(path.join(call.project, 'backlog', '.git'))) assertNotElsewhere(call.project, call.route);
    const base = fetchLedger(call.project, call.route);
    // A dry run on an existing ledger goes through write(), which reports it unchanged and creates no checkout.
    // So does a --prefix that differs from the ledger's: write() decides on a fresh read whether it still can apply.
    const differs = base && !opts.dryRun && opts.prefix !== undefined && (load({ ...opts, noFetch: true }).config.task_prefix ?? 'TASK') !== opts.prefix;
    if (!base || opts.dryRun || differs) {
      if (opts.adopt && !base) {
        if (call.routeMismatch) return print(opts, { ledger: null, refused: call.manifestError.message }, `no ledger on ${routeName()}; nothing to adopt: ${call.manifestError.message}`);
        return print(opts, { ledger: null }, `no ledger on ${routeName()}; nothing to adopt`);
      }
      const actor = makeActor(opts, call.env);
      let kept = null;
      write(opts, actor, (model, files) => {
        if (model.commit) {
          if (opts.prefix === undefined || (model.config.task_prefix ?? 'TASK') === opts.prefix) return null;
          if (model.tasks.size) { kept = model.config.task_prefix ?? 'TASK'; return null; }
          const line = stringifyYaml({ task_prefix: opts.prefix }).trim();
          const config = files.get('config.yml') ?? '';
          return { message: `Set the task prefix to ${opts.prefix}`, changes: [['config.yml', /^task_prefix:.*$/m.test(config) ? config.replace(/^task_prefix:.*$/m, () => line) : `${line}\n${config}`]] };
        }
        const integration = projectBranch();
        if (call.route.key) assertRemoteBranch(integration);
        return {
          message: 'Create the backlog',
          changes: [
            ['config.yml', `${stringifyYaml({ task_prefix: opts.prefix ?? opts.initialPrefix ?? 'TASK' })}\nstatuses: [${[...STATUSES, CLOSED].join(', ')}]\ndefault_status: IDEA\nremote_operations: false\ncheck_active_branches: false\n`],
            ['hb.json', `${JSON.stringify({ leaseHours: 24, staleDays: 14, maxRunChars: 40000, integration }, null, 2)}\n`],
            ['tasks/.keep', ''],
          ],
        };
      });
      if (kept) out('stderr', `note: the ledger already holds tasks, so its prefix stays ${kept}; --prefix ${opts.prefix} was not applied\n`);
    }
    const checkout = ensureCheckout(call.project, call.route);
    // The branch the ledger records as integration: where tasks land and what task creation checks.
    let integration = null;
    try { integration = defaultBranch(load({ ...opts, noFetch: true })); } catch { /* no readable ledger: nothing to name */ }
    print(opts, { ledger: tip(call.project, call.route), checkout, integration }, (d) => `ledger ${d.ledger?.slice(0, 12)}; checkout ${d.checkout}${d.integration ? `\nintegration branch recorded: ${d.integration}; change it with hb task set integration <branch>` : ''}`);
    // The roles come next: a person names them; hb start shows the table and the commands that record them. A ledger
    // whose roles are set already (an adopted one) needs no question.
    if (!opts.json && !opts.out) {
      let set = false;
      try { const m = loadLocal(opts); let d = {}; try { d = roleDefaults(m.files); } catch { /* none valid */ } set = Object.keys(d).length > 0 || [...m.tasks.values()].some((t) => t.meta.po || t.meta.coordinator); } catch { /* no ledger to read */ }
      out('stdout', set ? 'next: hb start --as <host>:<name> shows who holds which role and your next command\n'
        : `next: ${DEFAULT} The agent that sets the harness up records it for itself: hb task role-default coordinator=<you> po=<you> implementer=pool:agents --as <you>\nnext: hb start --as <host>:<name> shows the roles and the one question for the owner\n`);
    }
  },

  // The roles new tasks get. One command sets several (`po=<a> coordinator=<b> ...`; the older `<role> <value>` form
  // still works). A person changes any role, except that the owner changes hands only by the owner's own command. An
  // agent records two things only, under its own name: the defaults of the first setup (itself as coordinator and
  // product owner, pool:agents as implementer) while no role default exists, and, as that coordinator, the owner a
  // person names, with the person's words, while no owner is recorded. A person's name needs that person's words. An
  // agent becomes the owner on a person's own command or on a person's words (--channel), as often as a person says so.
  // The coordinator default, or the coordinator the latest accepted `*` handover names (DH-1363), records the project's
  // human owner's chat words (--person, --words, --source; DH-1249) to move the po, owner, coordinator or implementer
  // default to an agent (owner: DH-1327).
  'role-default'(opts) {
    const actor = makeActor(opts, call.env);
    // For the refusals before the write; a project with no ledger yet has the default.
    const kept = () => { try { return quotesKept(load(opts)); } catch { return true; } };
    const usage = () => (kept() ? 'usage: role-default <role>=<value> [<role>=<value>...] [--channel "<the person\'s words and where>"] | <role> <value> | <role> --clear --as <actor>; or, recording a person\'s chat words: <po|owner|coordinator|implementer>=<host>:<name> [...] --person human:<name> --words "<their exact words>" --source "<where and when>" --as <coordinator default> (with keepQuotes false, --summary "<your account of the decision>" in place of --words)'
      : `usage: role-default <role>=<value> [<role>=<value>...] [--channel "${CHANNEL_SUMMARY}"] | <role> <value> | <role> --clear --as <actor>; or, recording a person's decision from the chat: <po|owner|coordinator|implementer>=<host>:<name> [...] ${SUMMARY_FORM} --as <coordinator default>`);
    if (Object.keys(opts).some((key) => !['_', 'stage', 'claim', 'image', 'as', 'clear', 'json', 'channel', 'person', 'words', 'summary', 'source'].includes(key)) || opts.stage.length || opts.claim.length || opts.image.length) throw new Error(usage());
    const pairs = opts.clear ? (opts._.length === 1 ? [[opts._[0], null]] : null)
      : opts._.every((a) => a.includes('=')) ? opts._.map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)])
        : opts._.length === 2 ? [[opts._[0], opts._[1]]] : null;
    if (!pairs?.length || pairs.some(([role, value]) => !ROLE_DEFAULTS.includes(role) || (value !== null && (!value.trim() || /[\r\n\s]/.test(value)))) || new Set(pairs.map(([r]) => r)).size !== pairs.length) throw new Error(usage());
    const channel = String(opts.channel ?? '').trim();
    const human = actor.kind === 'human' && /^human:\S+$/.test(actor.id);
    const said = chatWords(opts, { summary: true, kept });
    if (said && (opts.clear || pairs.some(([role, value]) => (role === 'owner' && !agentOwner(value)) || !/^[a-z][a-z0-9-]*:\S+$/.test(value) || /^human:/.test(value)))) {
      throw refuse('a person\'s chat words move only the po, owner, coordinator or implementer default to an agent (<host>:<name>; the owner not a pool); --clear and a person\'s name take that person\'s own command; nothing was written');
    }
    for (const [role, value] of pairs) {
      if (role === 'owner' && value !== null && !/^human:\S+$/.test(value)) {
        if (!agentOwner(value)) throw new Error(`the owner is one person or one agent, not ${value}`);
        if (!human && !channel && !said) throw new Error(`the owner is a person by default: role-default owner=human:<name>, not ${value}; ${agentOwnerHow(kept())}`);
      }
      // A person's name goes into a role only on that person's words; the commit message keeps them. A person recording
      // themself writes under their own name, so needs no quote.
      if (value !== null && /^human:/.test(value) && value !== actor.id && !channel) throw new Error(`role-default ${role}=${value} names a person: add --channel "${kept() ? '<their words and where they said them>' : CHANNEL_SUMMARY}"`);
    }
    const res = write(opts, actor, (model, files) => {
      const defaults = roleDefaults(files);
      for (const [role, value] of pairs) {
        if (role !== 'owner' || !defaults.owner || defaults.owner === actor.id) continue;
        // An agent becomes the owner on a person's words (--channel, or chat words checked by limits (a) and (b) below);
        // a person takes the role over from an agent owner.
        if ((agentOwner(value) && (channel || said)) || (human && !/^human:/.test(defaults.owner))) continue;
        throw refuse(`the owner role changes hands only by the owner's own command: ${defaults.owner} runs hb task role-default owner=human:<name> --channel "${quotesKept(model) ? '<their words>' : CHANNEL_SUMMARY}" --as ${defaults.owner}; ${agentOwnerHow(quotesKept(model), defaults.owner)}`);
      }
      // A role default is a setting: the owner (an agent, or a ledger-wide owner delegate) changes po, coordinator and
      // implementer with --channel; the owner role itself keeps the rules below.
      // A person's chat words are the authority, checked before anything is written: (a) the recording agent is the
      // coordinator default or the coordinator the latest accepted `*` handover names (DH-1363); (b) the person is the project's human owner (as hb task resume reads it).
      if (said) {
        const handedOver = starHandoverCoordinator(model);
        if (actor.kind !== 'agent' || (defaults.coordinator !== actor.id && handedOver !== actor.id)) throw refuse(`limit (a): ${actor.id} may not record ${said.person}'s words for a role default; only the coordinator default (${defaults.coordinator || 'none'}) or the coordinator the latest \`*\` handover names (${handedOver || 'none'}) may; nothing was written`);
        const owner = projectOwner(model);
        if (said.person !== owner) throw refuse(`limit (b): ${said.person} may not move a role default; only the project's human owner (${owner || 'none named'}) may; nothing was written`);
        const form = quotesProblem(model, said.summary === undefined ? 'words' : 'summary', (f) => `--${f}`);
        if (form) throw refuse(form);
      }
      const admitted = said || human || pairs.some(([role]) => role === 'owner') ? null : settingVia(model, defaults, actor, 'role-default');
      const decision = said && (said.summary === undefined ? `${said.person} said ${JSON.stringify(said.words)}` : `${actor.id}'s summary of ${said.person}'s decision: ${JSON.stringify(said.summary)}`);
      const note = said ? ` (${decision} (${said.source}); recorded by ${actor.id}${channel ? `; channel: ${channel}` : ''})`
        : admitted ? settingNote(opts, actor, 'role-default', admitted) : '';
      if (!said && !human && !admitted) {
        if (opts.clear) throw settingRefusal(defaults, actor, 'role-default');
        const tasks = [...model.tasks.values()];
        // The first setup: no role default and no task that names a product owner, an owner or a coordinator.
        const unroled = !Object.keys(defaults).length && !tasks.some((t) => t.meta.po || t.meta.owner || t.meta.coordinator);
        const firstSetup = unroled && pairs.every(([role, value]) => (role === 'implementer' ? value === 'pool:agents' : ['coordinator', 'po'].includes(role) && value === actor.id));
        // The coordinator names the owner once for good: after an owner was ever recorded, even if cleared since, only a person does.
        const ownerEver = !!defaults.owner || tasks.some((t) => t.meta.owner)
          || git(call.project, ['log', '--format=%s', model.commit, '--', 'config.yml'], { allowFail: true }).out.split('\n').some((s) => /^Role default\b.*\bowner\b/.test(s));
        const namesOwner = pairs.length === 1 && pairs[0][0] === 'owner' && !ownerEver && defaults.coordinator === actor.id;
        // An agent as owner on a person's words (the loop above refused it without them): not limited to once.
        const toAgent = pairs.length === 1 && pairs[0][0] === 'owner' && agentOwner(pairs[0][1]);
        if (pairs.some(([role]) => role === 'owner') && ownerEver && !toAgent) {
          throw refuse(`${actor.id} may not set the owner: an owner was recorded on this ledger before, so only a person names or changes it, as themselves: hb task role-default owner=human:<name> --channel "${quotesKept(model) ? '<their words>' : CHANNEL_SUMMARY}" --as human:<name>; ${agentOwnerHow(quotesKept(model), defaults.owner)}`);
        }
        if (!firstSetup && !namesOwner && !toAgent) {
          throw refuse(`${actor.id} may not set these role defaults: ${unroled ? 'the first setup records only' : `roles are recorded here already (hb task who lists them), so they are changed by a person, the owner (${defaults.owner || 'none named'}) or a ledger-wide owner delegate:`} ${unroled ? `coordinator=${actor.id} po=${actor.id} implementer=pool:agents` : 'hb task role-default <role>=<value> --channel "<why>" --as <one of them>'}; as the coordinator default, an agent records the owner a person names only once, while none was ever recorded, and records the project's human owner's ${quotesKept(model) ? 'chat words' : 'decision from the chat'} to move any of po, owner, coordinator and implementer to an agent: hb task role-default <role>=<host>:<name>... ${quotesKept(model) ? '--person human:<name> --words "<their exact words>" --source "<where and when>"' : SUMMARY_FORM} --as <the coordinator default>${quotesKept(model) ? ' (with keepQuotes false, --summary "<your account of the decision>" in place of --words)' : ''}`);
        }
      }
      for (const [role, value] of pairs) if (value === null) delete defaults[role]; else defaults[role] = value;
      let config = (files.get('config.yml') ?? '').replace(/^role_defaults:\s*\n(?:[ \t]+[^\n]*\n?)*/m, '');
      if (Object.keys(defaults).length) config = config.replace(/\n?$/, '\n') + 'role_defaults:\n' + stringifyYaml(defaults).split('\n').map((line) => `  ${line}`).join('\n') + '\n';
      return { message: `Role default ${pairs.map(([r, v]) => (v === null ? `${r} cleared` : `${r}=${v}`)).join(' ')}${note || (channel ? ` (${channel})` : '')}`, changes: [['config.yml', config]] };
    });
    print(opts, { ledger: res.commit }, `updated role default ${pairs.map(([r]) => r).join(', ')}`);
    if (!opts.json && !opts.out) out('stdout', 'next: tasks created from now on get these roles; tasks created before keep theirs (and an approval given stays); hb start --as <host>:<name> shows who holds what\n');
    if (pairs.some(([role]) => role !== 'owner') && res.after) {
      const split = defaultsSplit(res.after, res.after.defaults ?? {});
      if (split) out('stderr', `${defaultsWarning(split)}\n`);
    }
  },

  // Backlog-wide settings in the ledger's hb.json. A person, the owner (an agent owner default or a ledger-wide owner
  // delegate) changes every one; the shared-file lists also admit the coordinator and PO defaults (settingVia).
  set(opts) {
    const [key, raw] = opts._;
    if (!SETTINGS.includes(key)) throw new Error(`set changes ${SETTINGS.join(' or ')}, not ${key ?? 'nothing'}`);
    if (raw === undefined) throw new Error('usage: set <key> <value> [--channel "<why>"] --as <actor> (who may change which key: hb task help set)');
    const actor = makeActor(opts, call.env);
    let value;
    if (['integration', 'legacyIntegration', 'legacyRetiredHead', 'taskSize', 'goalFit', 'admission'].includes(key) && !raw.startsWith('"')) value = raw;
    else try { value = JSON.parse(raw); } catch { throw new Error(`${key} needs a JSON value, not ${raw}`); }
    if (['integration', 'legacyIntegration'].includes(key) && (typeof value !== 'string' || !value || value.startsWith('-') || !git(call.project, ['check-ref-format', '--branch', value], { allowFail: true }).ok || !git(call.project, ['check-ref-format', `refs/heads/${value}`], { allowFail: true }).ok)) throw new Error(`${key} needs a valid nonempty Git branch name`);
    if (key === 'legacyRetiredHead' && (typeof value !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))) throw new Error('legacyRetiredHead needs a full lowercase hex commit id (40 or 64 digits)');
    if (key === 'taskSize' && !Object.hasOwn(TASK_SIZES, value)) throw new Error('taskSize must be small or large');
    if (key === 'goalFit' && !['warn', 'required'].includes(value)) throw new Error('goalFit must be warn or required');
    if (key === 'admission' && !['declared', 'auto'].includes(value)) throw new Error('admission must be declared or auto');
    if (key === 'maxRunChars' && (!Number.isInteger(value) || value <= 0)) throw new Error('maxRunChars needs a positive integer');
    const sub = key.split('.')[1];
    const res = write(opts, actor, (model) => {
      // Admission first, in the ledger write, so the role defaults and delegations are read from the commit written on.
      const defaults = model.defaults ?? {};
      const admitted = settingVia(model, defaults, actor, key);
      if (!admitted) throw settingRefusal(defaults, actor, key);
      const note = settingNote(opts, actor, key, admitted);
      if (model.hbError) throw new Error(model.hbError);
      if (key === 'maxRunChars') {
        if (model.hb.maxRunChars === value) return null;
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, maxRunChars: value }, null, 2)}\n`]] };
      }
      if (key === 'legacyRetiredHead') {
        if (model.hb.legacyRetiredHead === value) return null;
        if (model.hb.legacyRetiredHead != null) throw refuse(`legacyRetiredHead is already recorded as ${model.hb.legacyRetiredHead}; it cannot change`);
        // A branch setting names one branch: a name, or a hand-written one-entry list. Compare the refs they name, so
        // the same branch never reads as two; a present setting that names none or several refuses before any write.
        const branchName = (setting) => {
          if (setting == null || setting === '') return undefined;
          const name = Array.isArray(setting) && setting.length === 1 ? setting[0] : setting;
          return typeof name === 'string' && name ? name : null;
        };
        const integration = branchName(model.hb.integration), legacy = branchName(model.hb.legacyIntegration);
        const malformed = integration === null ? 'integration' : legacy === null ? 'legacyIntegration' : null;
        if (malformed) throw refuse(`${malformed} must name one branch; make the ledger setting name one branch and retry`);
        if (!integration || !legacy) throw refuse('set distinct integration and legacyIntegration branches before recording legacyRetiredHead');
        if (`refs/heads/${integration}` === `refs/heads/${legacy}`) throw refuse(`integration and legacyIntegration name the same branch ${integration}; set distinct branches before recording legacyRetiredHead`);
        const remote = remoteGit(['ls-remote', '--heads'], [`refs/heads/${integration}`, `refs/heads/${legacy}`]);
        if (!remote.ok) throw refuse(`integration comparison unavailable: cannot read ${routeName()}; restore access to ${routeName()} (${call.route.detail(remote.err) || 'Git returned no heads'})`);
        const heads = listedHeads(remote.out);
        for (const branch of [integration, legacy]) {
          const head = heads.get(`refs/heads/${branch}`);
          if (!head) throw refuse(`${routeName()} has no ${branch}; restore the branch before retirement`);
          if (head !== value) throw refuse(`${routeName()} ${branch} is at ${head}, not ${value}; make both heads equal to the recorded head before retirement`);
        }
        const taskErrors = [...model.taskErrors, ...model.errors.filter((error) => error.startsWith('duplicate id '))];
        for (const t of model.tasks.values()) for (const field of ['baseline', 'integration']) {
          if (Object.hasOwn(t.meta, field) && typeof t.meta[field] !== 'string') taskErrors.push(`${t.id}: ${field} must be a string`);
        }
        if (taskErrors.length) throw refuse(`cannot check unfinished tasks: ${taskErrors.join('; ')}; repair the ledger first`);
        const unfinished = byOrdinal(model).filter((t) => {
          const target = t.meta.integration || 'main', baseline = t.meta.baseline || target;
          return !ended(model.derived(t.id).stage) && (target === legacy || baseline === legacy);
        }).map((t) => t.id);
        if (unfinished.length) throw refuse(`unfinished tasks target ${legacy}: ${unfinished.join(', ')}; finish, retarget or close them first`);
        const min = opts.minRelease;
        if (typeof min !== 'string' || releaseVersion(min).length !== 3) throw refuse('supply --min-release with an x.y.z tail, at or above the first release carrying retirement reads');
        const running = activeRelease();
        if (!running || releaseVersion(running).length !== 3 || compareReleases(running, min) < 0) throw refuse(`active release ${running ?? '(unreadable)'} is unreadable or older than ${min}; activate a compatible release first`);
        // A shallow ledger history hides commits before its boundary, so the writer scan cannot see an older writer.
        const shallow = git(call.project, ['rev-parse', '--is-shallow-repository'], { allowFail: true });
        if (!shallow.ok) throw refuse(`cannot read whether the ledger history is shallow; ${shallow.err || 'Git returned no answer'}; retry when it is readable`);
        if (shallow.out === 'true') throw refuse(`the ledger history is shallow, so an older incompatible writer can be hidden; deepen it with git fetch --unshallow ${routeName()} and retry`);
        const log = git(call.project, ['-c', 'trailer.separators=:', 'log', '--reverse', '--format=%(trailers:unfold)%x00', model.commit], { allowFail: true });
        if (!log.ok) throw refuse('cannot read ledger writer history; restore access to the ledger and retry');
        let anchored = false;
        const older = [];
        for (const trailers of log.out.split('\0')) {
          const release = [...trailers.matchAll(/^Hb-Release:[ \t]*(.*)$/gmi)].at(-1)?.[1]?.trim();
          if (release === undefined) continue;
          if (!anchored) {
            if (releaseVersion(release).length === 3 && compareReleases(release, min) >= 0) anchored = true;
          } else if (releaseVersion(release).length !== 3 || compareReleases(release, min) < 0) {
            const actor = [...trailers.matchAll(/^Hb-Actor:[ \t]*(.*)$/gmi)].at(-1)?.[1]?.trim();
            older.push(`${actor || '(unknown actor)'}: ${release || '(unreadable)'}`);
          }
        }
        if (!anchored) throw refuse(`no ledger commit carries a compatible release at least ${min}; make a ledger write on that release first`);
        if (older.length) throw refuse(`incompatible later writers: ${older.join(', ')}; stop older writers, activate a newer compatible release, make a ledger write on it and pass that release as --min-release`);
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, [key]: value }, null, 2)}\n`]] };
      }
      if (key === 'legacyIntegration') {
        const retired = model.hb.legacyIntegration;
        if (retired && retired !== value) throw refuse(`${retired} is already retired; cannot change legacyIntegration and allow its own task to be claimed again`);
        const held = [...model.tasks.keys()].find((id) => `hb/task/${id}` === value && model.derived(id).claim);
        if (held) throw refuse(`${held} has an active claim on its own branch ${value}; release that claim before setting legacyIntegration`);
      }
      if (key === 'integration' && model.hb.legacyIntegration) {
        const legacy = model.hb.legacyIntegration;
        if (value === legacy) throw refuse(`${value} is retired; integration must differ from legacyIntegration`);
        // Read inside every CAS attempt, before the same-value shortcut: a rival may have moved either branch.
        const remote = remoteGit(['ls-remote', '--heads'], [`refs/heads/${value}`, `refs/heads/${legacy}`]);
        if (!remote.ok) throw refuse(`integration comparison unavailable: cannot read ${routeName()}; ${call.route.detail(remote.err) || 'Git returned no heads'}`);
        const heads = listedHeads(remote.out);
        for (const branch of [value, legacy]) if (!heads.has(`refs/heads/${branch}`)) throw refuse(`${routeName()} has no ${branch}; integration was not changed`);
        const targetHead = heads.get(`refs/heads/${value}`), legacyHead = heads.get(`refs/heads/${legacy}`);
        if (targetHead !== legacyHead) throw refuse(`integration heads differ: ${value} ${targetHead.slice(0, 12)}; ${legacy} ${legacyHead.slice(0, 12)}; make ${routeName()}'s heads equal before changing integration`);
      }
      if (['integration', 'legacyIntegration', 'taskSize', 'goalFit', 'admission'].includes(key)) {
        if (call.route.key && ['integration', 'legacyIntegration'].includes(key)) assertRemoteBranch(value);
        if (model.hb[key] === value) return null;
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, [key]: value }, null, 2)}\n`]] };
      }
      if (key === 'fastLane') {
        const settings = fastLaneSettings({ fastLane: value });
        if (!settings.enabled && settings.reason !== 'fast lane is disabled') throw new Error(settings.reason);
        if (JSON.stringify(model.hb.fastLane) === JSON.stringify(value)) return null;
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, fastLane: value }, null, 2)}\n`]] };
      }
      if (key === 'pumpConfirm' || key === 'keepQuotes') {
        // On unless stored false: hb pump run by a task's PO or PO delegate confirms an adjudication that rejects every
        // finding and records READY; who switched it is the commit's Hb-Actor.
        // keepQuotes, on unless stored false too: whether a handover stores the owner's words or a summary (DH-2618). A choice equal to the default is still stored.
        if (typeof value !== 'boolean') throw new Error(`${key} needs true or false`);
        if (model.hb[key] === value) return null;
        return { message: `Set ${key} to ${value}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, [key]: value }, null, 2)}\n`]] };
      }
      const current = model.hb.parallel && typeof model.hb.parallel === 'object' && !Array.isArray(model.hb.parallel) ? model.hb.parallel : {};
      const next = { ...model.hb, parallel: { ...current, [sub]: value } };
      parallelSettings(next);
      if (JSON.stringify(current[sub]) === JSON.stringify(value)) return null;
      return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify(next, null, 2)}\n`]] };
    });
    // The exclusive list replaces the defaults, so the confirmation says so and names each default the new list drops.
    const dropped = key === 'parallel.exclusive' ? PARALLEL_DEFAULTS.exclusive.filter((f) => !value.includes(f)) : [];
    const exclusiveText = key !== 'parallel.exclusive' ? '' : `\nparallel.exclusive replaces the default list; the resulting list is ${JSON.stringify(value)}${dropped.length ? `; it drops the default${dropped.length > 1 ? 's' : ''} ${dropped.join(', ')}` : '; it keeps every default'}`;
    print(opts, { key, value, ledger: res.commit ?? null, unchanged: !!res.unchanged, ...(key === 'parallel.exclusive' && { replacesDefaults: true, dropped }) }, (res.unchanged ? `${key} unchanged` : `set ${key} to ${JSON.stringify(value)}`) + exclusiveText);
  },
  // A groom hold (DH-1627): the pump, hb deliver and the brief's refine plan leave a held REFINING task alone until --clear.
  // hb task redact (DH-2191): each string of --strings replaced by <private-n> in every commit of the ledger, with every
  // fingerprint that cited the old text carried. A preview without --yes; --yes rewrites the head this clone last fetched
  // (the one the preview showed), pushes it with a lease on that head and moves this clone's refs and backlog/ to it.
  // Output names counts, never a string.
  redact(opts) {
    const usage = 'usage: redact --strings <file> [--yes] --as <the default coordinator or PO> [--json]';
    if (typeof opts.strings !== 'string' || opts._.length) throw new Error(usage);
    const actor = makeActor(opts, call.env);
    let text;
    try { text = fs.readFileSync(opts.strings, 'utf8'); } catch (e) { throw new Error(`redact: cannot read the strings file (${e.code ?? e.message}); nothing was changed`); }
    const strings = readStrings(text);
    if (opts.yes) guardWorkflowWrite(call);
    guardWrite();
    const old = opts.yes ? tip(call.project, call.route) : fetchLedger(call.project, call.route);
    if (!old) throw new Error(`no ledger: ${BRANCH} does not exist on ${routeName()}; nothing was changed`);
    const before = load({ ...opts, [LEDGER_COMMIT]: old });
    const defaults = before.defaults ?? {};
    if (!actor.id || ![defaults.coordinator, defaults.po].filter(Boolean).includes(actor.id)) {
      throw refuse(`${actor.id} may not redact the ledger: only the project's default coordinator (${defaults.coordinator || 'none'}) or PO (${defaults.po || 'none'}) may; nothing was changed`);
    }
    const claimed = [...before.tasks.keys()].filter((id) => before.derived(id).claim);
    if (claimed.length) throw refuse(`${claimed.join(', ')} ${claimed.length === 1 ? 'is' : 'are'} claimed; a rewrite would move the ledger under the claim. Release or finish the claims first; nothing was changed`);
    // Every run must have its recorded end: a paused run, or a finished one not yet checked, would write to the old head.
    const common = commonDir(call.project);
    const journal = statePath(common && path.basename(common) === '.git' ? path.dirname(common) : call.project, 'runs.jsonl');
    let lines = [];
    try { lines = fs.readFileSync(journal, 'utf8').split('\n').filter((l) => l.trim()); } catch (e) {
      if (e.code !== 'ENOENT') throw refuse(`cannot read the run journal ${stateRel(call.project, 'runs.jsonl')} (${e.code ?? e.message}); nothing was changed`);
    }
    const rows = lines.map((l) => { try { return JSON.parse(l); } catch { return undefined; } });
    if (rows.includes(undefined)) throw refuse(`the run journal ${stateRel(call.project, 'runs.jsonl')} has a line that is not JSON; nothing was changed`);
    const { runs, intents } = runRows(rows);
    const open = [...runs].filter(([, st]) => st.started && !st.ended).map(([run]) => run);
    if (open.length || intents.size) {
      throw refuse(`${open.length ? `run ${open.join(', run ')} ${open.length === 1 ? 'has' : 'have'} no recorded end` : 'a launch is not yet named'}: finish, stop or check every run with hb run --check <run> first; nothing was changed`);
    }
    const dir = path.join(call.project, 'backlog');
    const checkout = fs.existsSync(path.join(dir, '.git'));
    // Counted, not named: a task file's name can hold a listed string.
    const dirty = checkout ? dirtyFiles(dir) : [];
    if (dirty.length) throw refuse(`backlog/ has ${dirty.length} unsaved ${dirty.length === 1 ? 'edit' : 'edits'}; save or discard ${dirty.length === 1 ? 'it' : 'them'} first; nothing was changed`);
    let rewritten;
    try { rewritten = rewriteHistory(call.project, old, strings); } catch (e) { throw e instanceof RedactRefusal ? refuse(e.message) : e; }
    const after = load({ ...opts, [LEDGER_COMMIT]: rewritten.head });
    const problems = redactionProblems(before, after, valueMapper(strings, rewritten.map));
    if (problems.length) throw refuse(`the rewritten head reads differently from the old one (${problems.slice(0, 5).join('; ')}${problems.length > 5 ? '; ...' : ''}); no ref was moved`);
    const counts = rewritten.counts;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const summary = `${plural(counts.replacements, 'replacement')} of ${plural(counts.strings, 'string')} in ${plural(counts.files, 'file')} and ${plural(counts.commits, 'commit')}`;
    if (!opts.yes) {
      return print(opts, { preview: true, head: old, ...counts }, `would make ${summary} of ${BRANCH} at ${old.slice(0, 12)}; nothing was changed. Run again with --yes to rewrite and push it; every other clone must then be cloned again.`);
    }
    const receipt = newReceipt('redaction', '*', { ...counts, replacedHead: old, rewrittenHead: rewritten.head }, actor, defaults.coordinator === actor.id ? 'coordinator' : 'po');
    const h = harness();
    const message = `Redact ${plural(counts.strings, 'string')} from the ledger history\n\nHb-Actor: ${actor.id}\nHb-Release: ${h.release}\nHb-Script: ${h.scriptHash}\n`;
    const { commit } = buildCommit(call.project, rewritten.head, new Map([receipt]), message);
    const res = pushWorkflowRefs(call.project, git, ['--porcelain', `--force-with-lease=refs/heads/${BRANCH}:${old}`], [`${commit}:refs/heads/${BRANCH}`], { route: call.route, env: call.env });
    if (!res.ok) {
      const why = `${res.err}\n${res.out}`.split('\n').map((l) => l.trim()).find((l) => /rejected|stale|error|fatal/i.test(l)) ?? `exit ${res.status}`;
      throw refuse(`the push was refused: ${BRANCH} on ${routeName()} moved since ${old.slice(0, 12)}, or does not take a rewrite (${why}); no ref or checkout here was moved. Run the preview again.`);
    }
    // This clone follows: the tracking ref, the last-seen tip (so verify reports no rewrite), the local branch and backlog/.
    git(call.project, ['update-ref', call.route.ref(BRANCH), commit]);
    const seenFile = ledgerPath(call.project, 'ledger-tip', call.route);
    fs.mkdirSync(path.dirname(seenFile), { recursive: true });
    fs.writeFileSync(seenFile, `${commit}\n`);
    if (checkout) git(dir, ['reset', '-q', '--keep', commit]);
    else if (git(call.project, ['rev-parse', '-q', '--verify', `refs/heads/${call.route.branch ?? BRANCH}`], { allowFail: true }).ok) git(call.project, ['update-ref', `refs/heads/${call.route.branch ?? BRANCH}`, commit]);
    clearRefs();
    print(opts, { head: commit, replacedHead: old, rewrittenHead: rewritten.head, receipt: receipt[0], ...counts },
      `redacted: ${summary}; ${BRANCH} moved from ${old.slice(0, 12)} to ${commit.slice(0, 12)} (${receipt[0]}). Old copies may remain in other clones and on the remote host: replace any leaked secret, and clone every other clone again before it saves a card.`);
  },

  verify(opts) {
    const model = load(opts);
    const commit = model.commit;
    const { problems, warnings, notes } = verifyHistory(model, { current: !opts.ref });
    for (const id of [...model.tasks.keys()].sort()) {
      const t = model.tasks.get(id), d = model.derived(id);
      if (t.meta.status !== d.stage) warnings.push(`${id}: status says ${t.meta.status}, receipts derive ${d.stage}`);
    }
    // The recorded callers are reported beside the verdict; a mismatch is evidence, never a problem, and moves no exit status.
    print(opts, { ledger: commit, ok: problems.length === 0, problems, warnings, notes, identities: callerGroups(model) },
      (x) => [x.ok ? `ledger ${commit.slice(0, 12)} verified` : 'ledger problems:', ...x.problems.map((p) => `  ${p}`), ...x.warnings.map((w) => `  warn ${w}`), ...x.notes.map((n) => `  note ${n}`)].join('\n'));
    if (problems.length) call.status = 1;
  },

  // One-time import of a Markdown backlog with "## <ID>: <Title>" headings. History is kept verbatim.
  migrate(opts) {
    if (opts.manifest) return migrateManifest(opts);
    const file = opts._[0];
    const actor = makeActor(opts, call.env);
    const text = fs.readFileSync(path.resolve(call.cwd, file), 'utf8').replace(/\r\n/g, '\n');
    const parts = [...text.matchAll(/^## ([A-Z]+-\d+): (.+)\n([\s\S]*?)(?=^## [A-Z]+-\d+: |(?![\s\S]))/gm)];
    const stages = Object.fromEntries(opts.stage.map((s) => s.split('=')));
    const claims = Object.fromEntries(opts.claim.map((s) => { const [id, rest] = s.split('='); const [implementer, branch, baseline] = rest.split(','); return [id, { implementer, branch, baseline }]; }));
    const res = write(opts, actor, (model, files) => {
      if (model.tasks.size) throw new Error('the ledger already has tasks; migrate runs once');
      // The imported tasks' owner (--owner, else --po): an agent names no agent as owner and does not pass over the
      // owner default; migrate takes no person's words for it.
      const { owner } = roleDefaults(files);
      ownerWrite(model, actor, '<the imported tasks>', owner, (opts.owner ?? opts.po) || owner);
      const changes = [];
      parts.forEach(([, id, title, body], i) => {
        const legacyStage = stages[id];
        if (!STATUSES.includes(legacyStage)) throw new Error(`--stage ${id}=<status> is required`);
        const outcome = body.match(/\*\*Outcome:\*\* (.+)/)?.[1] ?? title;
        const meta = { id, title, status: legacyStage, created_date: opts.date ?? new Date().toISOString().slice(0, 10), labels: ['migrated'], dependencies: [], ordinal: i + 1,
          po: opts.po ?? '', owner: opts.owner ?? opts.po ?? '', coordinator: opts.coordinator ?? '', implementer: claims[id]?.implementer ?? '', baseline: '', integration: opts.integration ?? 'main', environment: '', paths: [], permissions: '' };
        const content = renderTask(meta, { description: outcome, acceptance: [], dod: [], notes: `Migrated verbatim from ${file}. Legacy history, unverified by receipts:\n\n${body.trim()}` });
        changes.push([`tasks/${taskFileName(id, title)}`, content]);
        const version = taskVersion(parseTask(content));
        changes.push(newReceipt('migrated', id, { legacyStage, history: `${file}#${id}`, taskVersion: version, ...(claims[id] ? { claim: claims[id] } : {}) }, actor, 'coordinator'));
      });
      return { message: `Migrate ${file}`, changes };
    });
    print(opts, { ledger: res.commit, tasks: parts.map((p) => p[1]) }, `migrated ${parts.length} task(s)`);
  },
};
