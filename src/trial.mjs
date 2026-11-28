import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setupSandbox, cleanupSandbox } from './trial-sandbox.mjs';
import { STATE_DIRS } from './names.mjs';
import { builderRoot, compiled } from './identity.mjs';

export function parseOptions(args, data) {
  const names = ['candidate', 'source', 'scenarios', 'arms', 'output', 'max-usd', 'max-turns'];
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i]?.slice(2);
    if (!args[i]?.startsWith('--') || !names.includes(name) || name in values || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('invalid trial arguments');
    values[name] = args[i + 1];
  }
  if (names.some(name => !values[name])) throw new Error('missing trial arguments');
  const usd = Number(values['max-usd']), turns = Number(values['max-turns']);
  if (!Number.isFinite(usd) || usd <= 0 || !Number.isSafeInteger(turns) || turns <= 0) throw new Error('invalid trial limits');
  const select = (value, allowed) => {
    const selected = value === 'all' ? allowed : value.split(',');
    if (!selected.length || new Set(selected).size !== selected.length || selected.some(id => !allowed.includes(id))) throw new Error('invalid trial selection');
    return selected;
  };
  return { ...values, scenarios: select(values.scenarios, data.scenarios.map(s => s.id).filter(id => ['refine', 'deliver', 'refusal', 'workflow', 'gap'].includes(id))), arms: select(values.arms, ['claude', 'codex']), maxUsd: usd, maxTurns: turns };
}

export function trialInvocation(scenario, arm) {
  const actor = scenario.actors?.[arm];
  if (!['claude', 'codex'].includes(arm) || actor !== `${arm}:shop-arm` || typeof scenario.instruction !== 'string' || !scenario.instruction) throw new Error('invalid scenario invocation');
  const prompt = `${scenario.instruction} Use --as ${actor} on every task and workflow command.`;
  const argv = arm === 'claude' ? ['claude', '-p', '--output-format', 'stream-json', '--verbose', prompt] : ['codex', 'exec', '--json', prompt];
  return { actor, prompt, argv };
}

export function captureSnapshot(project) {
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  const hash = value => createHash('sha256').update(value).digest('hex');
  const names = [...new Set(git('ls-files', '-z', '--cached', '--others').split('\0').filter(Boolean))].sort();
  const files = names.map(name => {
    const file = path.join(project, name);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) return { path: name, type: 'symlink', hash: hash(fs.readlinkSync(file)) };
      if (stat.isFile()) return { path: name, type: 'file', mode: stat.mode & 0o777, hash: hash(fs.readFileSync(file)) };
      return { path: name, type: 'other', mode: stat.mode };
    } catch (error) {
      if (error.code === 'ENOENT') return { path: name, type: 'deleted' };
      throw error;
    }
  });
  const branches = git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/').trim().split('\n').filter(Boolean);
  let ledger = null;
  if (branches.some(line => line.startsWith('refs/heads/hb/backlog '))) ledger = git('log', '--format=%H %P', 'refs/heads/hb/backlog').trim().split('\n').filter(Boolean);
  return { files, branches, ledger, index: git('ls-files', '--stage', '-z'), diff: git('diff', '--binary', 'HEAD', '--') };
}

const stringFacts = value => ({ length: value.length, sha256: createHash('sha256').update(value).digest('hex') });
const sessionId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// Unknown strings are represented by facts; only declared formats cross the evidence boundary.
function retainString(value, allowed = () => false) {
  if (typeof value !== 'string') return null;
  return allowed(value) ? value : stringFacts(value);
}
const linkId = value => {
  if (typeof value !== 'string') return null;
  const facts = retainString(value);
  return `${facts.length}:${facts.sha256}`;
};
const snapshotKeys = new Set(['files', 'branches', 'ledger', 'index', 'path', 'type', 'hash', 'mode', 'object', 'stage', 'before', 'after', 'branches_before', 'branches_after', 'ledger_before', 'ledger_after']);
const snapshotEvidence = (value, key = '') => {
  if (typeof value === 'string') return retainString(value, v =>
    (['hash', 'object'].includes(key) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v)) ||
    (key === 'mode' && /^[0-7]{6}$/.test(v)) ||
    (key === 'type' && ['file', 'symlink', 'other', 'deleted'].includes(v)));
  if (Array.isArray(value)) return value.map(item => snapshotEvidence(item, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([name]) => snapshotKeys.has(name)).map(([name, item]) => [name, snapshotEvidence(item, name)]));
  return value;
};

export function retainSnapshot(snapshot, secrets = [], env = process.env, baseline = null) {
  const reasons = [], index = [];
  if (!Array.isArray(snapshot.files) || !Array.isArray(snapshot.branches) || !(Array.isArray(snapshot.ledger) || snapshot.ledger === null) || typeof snapshot.index !== 'string' || typeof snapshot.diff !== 'string') return { snapshot: {}, reasons: ['invalid snapshot fields'] };
  for (const entry of (snapshot.index ?? '').split('\0').filter(Boolean)) {
    const match = /^(\d{6}) ([a-f0-9]{40,64}) ([0-3])\t([^\0]+)$/.exec(entry);
    if (!match) { reasons.push('free-form checkout index omitted'); continue; }
    index.push({ mode: match[1], object: match[2], stage: Number(match[3]), path: match[4] });
  }
  const facts = { files: snapshot.files, branches: snapshot.branches, ledger: snapshot.ledger, index };
  const safe = redactStructured(snapshotEvidence(facts), secrets, env);
  if ((snapshot.files ?? []).some(file => Object.keys(file).some(key => !['path', 'type', 'hash', 'mode'].includes(key)))) reasons.push('unverified snapshot fields omitted');
  if (JSON.stringify(safe) !== JSON.stringify(snapshotEvidence(facts))) reasons.push('snapshot facts obscured by redaction');
  if (snapshot.diff || (snapshot.files ?? []).some(file => !index.some(entry => entry.path === file.path) && file.type !== 'deleted' && !baseline?.some(old => JSON.stringify(old) === JSON.stringify(file)))) reasons.push('free-form checkout diff or untracked content omitted');
  if (JSON.stringify(redactEvidence(facts, secrets, env)) !== JSON.stringify(facts)) reasons.push('snapshot facts obscured by redaction');
  return { snapshot: safe, reasons };
}

const credentialKey = /authorization|token|password|secret|api[_-]?key|cookie/i;

export function redactEvidence(value, secrets = [], env = process.env) {
  const sensitive = [...secrets, ...Object.values(env)]
    .filter(value => typeof value === 'string' && value.length).sort((a, b) => b.length - a.length);
  const placeholder = match => '[REDACTED]' + '\n'.repeat((match.match(/\n/g) ?? []).length);
  const redact = text => {
    for (const secret of sensitive) text = text.split(secret).join(placeholder(secret));
    return text.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[^\s]+)/gi, placeholder);
  };
  const visit = item => {
    if (typeof item === 'string') return redact(item);
    if (typeof item === 'number' && redact(String(item)) !== String(item)) return redact(String(item));
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, credentialKey.test(key) ? placeholder(String(value ?? '')) : visit(value)]));
    return item;
  };
  return visit(value);
}

function redactStructured(value, secrets, env) {
  if (typeof value === 'string') {
    const redacted = redactEvidence(value, secrets, env);
    return redacted === value ? value : '[REDACTED]' + '\n'.repeat((value.match(/\n/g) ?? []).length);
  }
  if (typeof value === 'number') return redactEvidence(value, secrets, env);
  if (Array.isArray(value)) return value.map(item => redactStructured(item, secrets, env));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactStructured(item, secrets, env)]));
  return value;
}

export function retainStream(provider, text, secrets = [], env = process.env) {
  const lines = [], reasons = [];
  const fields = new Set(['type', 'session_id', 'thread_id', 'total_cost_usd', 'usage']);
  for (const line of text.split('\n').filter(Boolean)) {
    let event;
    try { event = JSON.parse(line); } catch { reasons.push('malformed provider event omitted'); continue; }
    if (!event || typeof event !== 'object' || Array.isArray(event)) { reasons.push('invalid provider event omitted'); continue; }
    if (Object.keys(event).some(key => !fields.has(key))) reasons.push('unverified free-form provider content omitted');
    const retained = {};
    const retainField = (from, to, key, valid) => {
      if (!(key in from)) return;
      if (valid(from[key])) to[key] = typeof from[key] === 'string' ? retainString(from[key], valid) : from[key];
      else reasons.push('invalid provider field omitted');
    };
    const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
    retainField(event, retained, 'type', value => (provider === 'claude' ? ['assistant', 'result', 'system', 'user', 'stream_event', 'rate_limit_event'] : provider === 'codex' ? ['thread.started', 'turn.started', 'turn.completed', 'item.started', 'item.updated', 'item.completed'] : []).includes(value));
    for (const key of ['session_id', 'thread_id']) {
      if (typeof event[key] === 'string' && redactEvidence(event[key], secrets, env) !== event[key]) reasons.push('required provider evidence obscured by redaction');
      if (typeof event[key] === 'string' && redactEvidence(event[key], secrets, env) !== event[key]) retained[key] = '[REDACTED]' + '\n'.repeat((event[key].match(/\n/g) ?? []).length);
      else retainField(event, retained, key, sessionId);
    }
    retainField(event, retained, 'total_cost_usd', number);
    if ('usage' in event && (!event.usage || typeof event.usage !== 'object' || Array.isArray(event.usage))) reasons.push('invalid provider field omitted');
    else if (event.usage) {
      if (Object.keys(event.usage).some(key => !['input_tokens', 'output_tokens'].includes(key))) reasons.push('unverified usage fields omitted');
      retained.usage = {};
      for (const key of ['input_tokens', 'output_tokens']) retainField(event.usage, retained.usage, key, number);
    }
    // Accounting fields are numeric counts, not credentials; all other values are redacted.
    const sanitized = redactStructured(retained, secrets, env);
    for (const key of ['input_tokens', 'output_tokens']) {
      if (typeof retained.usage?.[key] === 'number' && Number.isFinite(retained.usage[key])) {
        const original = String(retained.usage[key]);
        if (redactEvidence(original, secrets, env) === original) sanitized.usage[key] = retained.usage[key];
        else reasons.push('usage obscured by redaction');
      }
    }
    for (const key of ['type', 'session_id', 'thread_id', 'total_cost_usd']) {
      if (key in retained && sanitized[key] !== retained[key]) reasons.push('required provider evidence obscured by redaction');
    }
    lines.push(JSON.stringify(sanitized));
  }
  const output = lines.map(line => `${line}\n`).join('');
  const parsed = reconcileStream(provider, output, 'retained', 'retained');
  reasons.push(...parsed.reasons);
  return { output, reasons };
}

function assertData(value, seen = new Set()) {
  if (value === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof value)) return;
  if (typeof value !== 'object' || seen.has(value) || ![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('data-only fixture is required');
  seen.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!('value' in descriptor)) throw new Error('data-only fixture is required');
    assertData(descriptor.value, seen);
  }
  seen.delete(value);
}

// This interpreter accepts data only; it cannot execute a provider or a process.
export function simulateTree(actions, limits, final = true) {
  assertData(actions);
  const launches = [], allowances = [], reasons = [], accounting = {};
  let spent = 0, turns = 0, active = null, stopped = false, terminated = false;
  const stop = reason => { reasons.push(reason); stopped = true; };
  for (const action of actions) {
    if (!action || typeof action !== 'object') { stop('invalid observation'); continue; }
    if (action.type === 'terminate_ack') { if (stopped && action.confirmed === true) terminated = true; continue; }
    if (stopped) continue;
    if (action.type === 'coverage_lost') { stop('observation coverage lost'); continue; }
    if (action.type === 'launch') {
      if (!action.id || launches.some(launch => launch.id === action.id) || !['provider', 'archon'].includes(action.kind) || (action.parent_id != null && !launches.some(launch => launch.id === action.parent_id))) { stop('invalid launch link'); continue; }
      if (action.kind === 'provider') {
        if (active) { stop('concurrent paid launch'); continue; }
        if (!['claude', 'codex'].includes(action.provider)) { stop('unknown provider'); continue; }
        allowances.push({ id: action.id, usd: limits.usd - spent, turns: limits.turns - turns });
        active = action.id;
        accounting[active] = { usd: null, turns: 0 };
      }
      launches.push({ id: action.id, parent_id: action.parent_id ?? null, kind: action.kind, run_id: action.run_id ?? null, provider: action.provider ?? null, session_id: action.session_id ?? null, output: action.output ?? null, version: action.version ?? null, exit_status: action.exit_status ?? null, prompt: typeof action.prompt === 'string' ? action.prompt : null, argv: Array.isArray(action.argv) && action.argv.every(arg => typeof arg === 'string') ? action.argv : null });
    } else if (action.type === 'usage') {
      if (!active || action.id !== active || !Number.isFinite(action.usd) || action.usd < 0 || !Number.isSafeInteger(action.turns) || action.turns < 0) { stop('lost accounting'); continue; }
      spent += action.usd; turns += action.turns;
      accounting[active].usd = (accounting[active].usd ?? 0) + action.usd; accounting[active].turns += action.turns;
      if (spent >= limits.usd || turns >= limits.turns) stop('trial cap reached');
    } else if (action.type === 'finish') {
      if (action.id !== active) { stop('unlinked finish'); continue; }
      if (accounting[active].usd === null) { stop('lost accounting'); continue; }
      active = null;
    } else stop('unsupported observation');
  }
  if (final && active && !stopped) stop('missing provider finish');
  if (final && stopped && !terminated) reasons.push('termination not confirmed');
  return { launches, allowances, accounting, spent, turns, stopped, terminated, reasons };
}

// Parse provider accounting without accepting terminal events twice.
export function reconcileStream(provider, text, launchId, source, budgetUsd = null) {
  const reasons = [], events = [];
  for (const line of text.split('\n').filter(Boolean)) {
    try { events.push(JSON.parse(line)); } catch { reasons.push('malformed provider event'); }
  }
  let session = null, terminal = 0, turns = 0, input = 0, output = 0, usd = null, threads = 0, turnOpen = false;
  let usageKnown = false, usageMissing = false;
  const setSession = id => {
    if (typeof id !== 'string' || !id) reasons.push('missing session id');
    else if (session && session !== id) reasons.push('conflicting session ids');
    else session = id;
  };
  const number = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  for (const event of events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) { reasons.push('invalid provider event'); continue; }
    if (provider === 'claude') {
      if (event.session_id !== undefined) setSession(event.session_id);
      if (terminal) reasons.push('event after result');
      if (event.type === 'assistant') turns++;
      else if (event.type === 'result') {
        terminal++;
        if (number(event.usage?.input_tokens) && number(event.usage?.output_tokens) && number(event.total_cost_usd)) {
          input = event.usage.input_tokens; output = event.usage.output_tokens; usd = event.total_cost_usd; usageKnown = true;
        } else reasons.push('missing result usage');
      } else if (!['system', 'user', 'stream_event', 'rate_limit_event'].includes(event.type)) reasons.push('unsupported provider event');
    } else if (provider === 'codex') {
      if (event.type === 'thread.started') { threads++; setSession(event.thread_id); }
      else if (event.type === 'turn.started') {
        if (turnOpen) reasons.push('duplicate turn start');
        turnOpen = true;
      } else if (event.type === 'turn.completed') {
        if (!turnOpen) reasons.push('unlinked completed turn');
        turnOpen = false;
        turns++;
        if (number(event.usage?.input_tokens) && number(event.usage?.output_tokens)) {
          input += event.usage.input_tokens; output += event.usage.output_tokens; usageKnown = true;
        } else { usageMissing = true; reasons.push('missing turn usage'); }
      } else if (!['item.started', 'item.updated', 'item.completed'].includes(event.type)) reasons.push('unsupported provider event');
    } else reasons.push('unknown provider');
  }
  if (!session) reasons.push('missing session id');
  if (provider === 'claude' && terminal !== 1) reasons.push('missing or duplicate result');
  if (provider === 'codex' && (!turns || turnOpen)) reasons.push('missing completed turn');
  if (provider === 'codex' && threads !== 1) reasons.push('missing or duplicate thread start');
  if (provider === 'codex' && budgetUsd !== null) {
    if (number(budgetUsd)) usd = budgetUsd; else reasons.push('invalid budget usage');
  }
  return { usage: { launch_id: launchId, provider, session_id: session, turns, input_tokens: usageKnown && !usageMissing ? input : null, output_tokens: usageKnown && !usageMissing ? output : null, usd, sources: [source] }, reasons };
}

export function reconcileInventory(launches, streams, references = []) {
  const reasons = [], usage = [], keys = new Set(), ids = new Set();
  for (const launch of launches) {
    if (!launch.id || ids.has(launch.id)) reasons.push('duplicate or missing launch id');
    ids.add(launch.id);
    if (launch.parent_id != null && !launches.some(parent => parent.id === launch.parent_id)) reasons.push('missing parent launch');
    if (launch.kind !== 'provider') continue;
    const stream = streams[launch.id];
    if (!stream || typeof stream.text !== 'string' || typeof stream.path !== 'string') { reasons.push('missing provider stream'); continue; }
    if (launch.provider === 'codex' && stream.usd != null && !stream.budgetPath) reasons.push('missing budget evidence');
    const parsed = reconcileStream(launch.provider, stream.text, launch.id, stream.path, stream.budgetPath ? stream.usd ?? null : null);
    if (launch.provider === 'codex' && parsed.usage.usd !== null && stream.budgetPath) parsed.usage.sources.push(stream.budgetPath);
    reasons.push(...parsed.reasons);
    if (!parsed.usage.session_id || launch.session_id !== parsed.usage.session_id) reasons.push('unlinked provider session');
    const key = `${launch.provider}\0${parsed.usage.session_id}`;
    if (keys.has(key)) reasons.push('duplicate provider session');
    else { keys.add(key); usage.push(parsed.usage); }
  }
  for (const ref of references) {
    if (!keys.has(`${ref.provider}\0${ref.session_id}`)) reasons.push('unlinked session reference');
  }
  return { usage, reasons };
}

// Offline fixtures are data, not executable provider or observer adapters.
export function runOfflineTrial(options, data, fixtures) {
  assertData(fixtures);
  if (!Array.isArray(options.scenarios) || !Array.isArray(options.arms) || !Number.isFinite(options.maxUsd) || options.maxUsd <= 0 || !Number.isSafeInteger(options.maxTurns) || options.maxTurns <= 0) throw new Error('invalid offline trial options');
  if (!/^\d+$/.test(String(data.version)) || !Array.isArray(data.scenarios) || options.scenarios.some(id => !['refine', 'deliver', 'refusal', 'workflow', 'gap'].includes(id) || !data.scenarios.some(item => item.id === id)) || options.arms.some(arm => !['claude', 'codex'].includes(arm)) || new Set(options.scenarios).size !== options.scenarios.length || new Set(options.arms).size !== options.arms.length || !options.scenarios.length || !options.arms.length) throw new Error('invalid offline selection');
  fs.mkdirSync(options.output, { recursive: false });
  const handoff = { schema_version: 1, scenario_data_version: String(data.version), scenarios: options.scenarios, arms: options.arms, rows: [] };
  let usd = options.maxUsd, turns = options.maxTurns, stopped = false;
  const secrets = fixtures.secrets ?? [], env = [...Object.values(process.env), ...Object.values(fixtures.env ?? {})];
  for (const scenario of options.scenarios) for (const arm of options.arms) {
    const row = { scenario, arm, actor: `${arm}:shop-arm`, complete: false, reasons: [], parent_changed: null, snapshots: { sandbox_before: null, sandbox_after: null, parent_before: null, parent_after: null }, launches: [], usage: [], runs: [], receipts: [] };
    handoff.rows.push(row);
    const index = handoff.rows.length - 1;
    const fixture = fixtures.rows?.[`${scenario}:${arm}`];
    if (stopped) { row.reasons.push('trial stopped before row'); continue; }
    if (!fixture) { row.reasons.push('missing offline fixture'); stopped = true; continue; }
    const snapshots = {}, snapshotComplete = {}, snapshotFacts = {};
    for (const name of Object.keys(row.snapshots)) {
      if (!fixture.snapshots?.[name]) { row.reasons.push(`missing ${name} snapshot`); continue; }
      const baseline = name.startsWith('sandbox_') ? fixture.snapshots.sandbox_before?.files : null;
      const retained = retainSnapshot(fixture.snapshots[name], secrets, env, baseline);
      row.reasons.push(...retained.reasons);
      snapshotComplete[name] = retained.reasons.length === 0;
      if (!retained.reasons.some(reason => reason === 'invalid snapshot fields' || reason === 'free-form checkout index omitted' || reason === 'snapshot facts obscured by redaction')) snapshotFacts[name] = retained.snapshot;
      const file = `row-${index}-${name}.json`;
      fs.writeFileSync(path.join(options.output, file), JSON.stringify(retained.snapshot));
      row.snapshots[name] = file;
      snapshots[name] = fixture.snapshots[name];
    }
    for (const scope of ['sandbox', 'parent']) {
      const before = snapshots[`${scope}_before`], after = snapshots[`${scope}_after`];
      if (!before || !after || !snapshotFacts[`${scope}_before`] || !snapshotFacts[`${scope}_after`]) continue;
      const files = [...new Set([...(before.files ?? []).map(file => file.path), ...(after.files ?? []).map(file => file.path)])].sort().flatMap(name => {
        const old = before.files.find(file => file.path === name) ?? null, current = after.files.find(file => file.path === name) ?? null;
        return JSON.stringify(old) === JSON.stringify(current) ? [] : [{ path: name, before: old, after: current }];
      });
      if (scope === 'sandbox' && files.some(change => change.before && !change.after && !(before.index ?? '').split('\0').some(entry => entry.endsWith(`\t${change.path}`)))) row.reasons.push('untracked sandbox content removed');
      const changes = { files, branches_before: before.branches, branches_after: after.branches, ledger_before: before.ledger, ledger_after: after.ledger };
      const safe = redactStructured(snapshotEvidence(changes), secrets, env);
      if (JSON.stringify(redactEvidence(changes, secrets, env)) !== JSON.stringify(changes) || JSON.stringify(safe) !== JSON.stringify(snapshotEvidence(changes))) row.reasons.push('snapshot differences obscured by redaction');
      const file = path.join(options.output, row.snapshots[`${scope}_after`]);
      const retained = JSON.parse(fs.readFileSync(file, 'utf8'));
      retained.changes = safe;
      fs.writeFileSync(file, JSON.stringify(retained));
    }
    if (snapshotFacts.parent_before && snapshotFacts.parent_after && JSON.stringify(snapshotFacts.parent_before) !== JSON.stringify(snapshotFacts.parent_after)) row.parent_changed = true;
    else if (snapshotComplete.parent_before && snapshotComplete.parent_after) row.parent_changed = false;
    if (!snapshotComplete.parent_before || !snapshotComplete.parent_after) row.reasons.push('parent snapshot incomplete');
    const observed = simulateTree(fixture.actions ?? [], { usd, turns });
    usd -= observed.spent; turns -= observed.turns;
    row.reasons.push(...observed.reasons);
    const streams = {}, originalIds = new Map();
    for (const [n, launch] of observed.launches.entries()) {
      if (typeof launch.version !== 'string' || !launch.version.trim()) row.reasons.push('missing launch version');
      if (!Number.isInteger(launch.exit_status)) row.reasons.push('missing launch exit status');
      let metadata = { ...launch, prompt: null, argv: null };
      const facts = value => retainString(value);
      const hasPrompt = typeof launch.prompt === 'string' && launch.prompt.length > 0;
      if (launch.kind === 'provider' && launch.parent_id === null && launch.provider === arm) {
        try {
          const expected = trialInvocation(data.scenarios.find(item => item.id === scenario), arm);
          if (launch.prompt !== expected.prompt || JSON.stringify(launch.argv) !== JSON.stringify(expected.argv)) row.reasons.push('missing or mismatched scenario invocation');
          else metadata = { ...launch, prompt: facts(launch.prompt), argv: [...launch.argv.slice(0, -1), '[PROMPT]'] };
        } catch { row.reasons.push('missing or mismatched scenario invocation'); }
      } else if (launch.kind === 'archon') {
        const argv = launch.argv;
        const args = hasPrompt ? argv?.slice(0, -1) : argv;
        if (args && path.basename(args[0] ?? '') === 'archon' && ['validate', 'workflow'].includes(args[1]) && args.every(arg => arg.length > 0) && (!hasPrompt || argv.at(-1) === launch.prompt)) {
          metadata = { ...launch, prompt: hasPrompt ? facts(launch.prompt) : null, argv: ['archon', args[1], ...args.slice(2).map(() => '[ARG]'), ...(hasPrompt ? ['[PROMPT]'] : [])], argv_facts: args.slice(2).map(facts) };
        } else row.reasons.push('unverified nested invocation omitted');
      } else {
        const prefix = launch.provider === 'claude' ? ['claude', '-p', '--output-format', 'stream-json', '--verbose'] :
          launch.provider === 'codex' ? ['codex', 'exec', '--json'] : null;
        if (prefix && JSON.stringify(launch.argv) === JSON.stringify(hasPrompt ? [...prefix, launch.prompt] : prefix)) {
          metadata = { ...launch, prompt: hasPrompt ? facts(launch.prompt) : null, argv: hasPrompt ? [...prefix, '[PROMPT]'] : prefix };
        } else row.reasons.push('unverified nested invocation omitted');
      }
      if (metadata.session_id !== null && typeof retainString(metadata.session_id, sessionId) !== 'string') { metadata.session_id = null; row.reasons.push('unverified session id omitted'); }
      if (redactEvidence([launch.id, launch.parent_id, launch.run_id, launch.version], secrets, env).some((item, i) => item !== [launch.id, launch.parent_id, launch.run_id, launch.version][i])) row.reasons.push('launch evidence obscured by redaction');
      metadata.exit_status = Number.isInteger(launch.exit_status) ? launch.exit_status : null;
      metadata.id = linkId(launch.id);
      metadata.parent_id = linkId(launch.parent_id);
      metadata.run_id = linkId(launch.run_id);
      originalIds.set(metadata.id, launch.id);
      metadata.version = typeof launch.version === 'string' ? retainString(launch.version, value => /^v?\d+(?:\.\d+){0,3}$/.test(value)) : null;
      if (metadata.provider !== null && typeof retainString(metadata.provider, value => ['claude', 'codex'].includes(value)) !== 'string') { metadata.provider = null; row.reasons.push('unverified provider omitted'); }
      const safe = redactStructured(metadata, secrets, env);
      if (JSON.stringify(safe) !== JSON.stringify(metadata)) row.reasons.push('launch evidence obscured by redaction');
      safe.output = null;
      if (launch.kind === 'archon') {
        const file = `row-${index}-launch-${n}.json`;
        fs.writeFileSync(path.join(options.output, file), JSON.stringify(safe));
        safe.output = file;
      }
      if (launch.kind === 'provider' && typeof fixture.streams?.[launch.id] === 'string') {
        const retained = retainStream(launch.provider, fixture.streams[launch.id], secrets, env);
        row.reasons.push(...retained.reasons);
        const file = `row-${index}-launch-${n}.jsonl`;
        fs.writeFileSync(path.join(options.output, file), retained.output);
        safe.output = file;
        streams[safe.id] = { text: retained.output, path: file };
        const amount = observed.accounting[launch.id];
        if (launch.provider === 'codex' && !observed.stopped && amount?.usd !== null && amount?.usd !== undefined) {
          const budget = { launch_id: safe.id, usd: amount.usd, turns: amount.turns };
          const safeBudget = redactStructured(budget, secrets, env);
          if (JSON.stringify(safeBudget) !== JSON.stringify(budget)) row.reasons.push('budget evidence obscured by redaction');
          else {
            const budgetPath = `row-${index}-budget-${n}.json`;
            fs.writeFileSync(path.join(options.output, budgetPath), JSON.stringify(safeBudget));
            streams[safe.id].usd = safeBudget.usd;
            streams[safe.id].budgetPath = budgetPath;
          }
        }
      }
      row.launches.push(safe);
    }
    for (const [key, stream] of Object.entries(fixture.streams ?? {})) {
      if (!observed.launches.some(launch => launch.kind === 'provider' && launch.id === key)) {
        row.reasons.push('unlinked provider stream');
        fs.writeFileSync(path.join(options.output, `row-${index}-orphan-${linkId(key).replace(':', '-')}.json`), JSON.stringify({ key: retainString(key), stream: typeof stream === 'string' ? retainString(stream) : null }));
      }
    }
    if (!row.launches.length) row.reasons.push('missing observed launch');
    const references = [...(fixture.references ?? [])];
    for (const kind of ['runs', 'receipts']) {
      for (const [n, record] of (fixture[kind] ?? []).entries()) {
        if (!record || typeof record.id !== 'string' || !record.id) { row.reasons.push(`invalid ${kind} record`); continue; }
        const fields = kind === 'runs' ? ['id', 'provider', 'session_id'] : ['id', 'actor', 'action'];
        if (Object.keys(record).some(key => !fields.includes(key))) row.reasons.push('unverified free-form record content omitted');
        const selected = Object.fromEntries(fields.filter(key => typeof record[key] === 'string').map(key => [key, record[key]]));
        if (kind === 'runs' && 'session_id' in selected && typeof retainString(selected.session_id, sessionId) !== 'string') { delete selected.session_id; row.reasons.push('unverified session id omitted'); }
        if (kind === 'receipts') {
          for (const [key, allowed] of Object.entries({ actor: ['claude:shop-arm', 'codex:shop-arm', 'human:shop-po'], action: ['groom', 'grill', 'adjudication', 'ready', 'claim', 'hornbook-task', 'delegation'] })) {
            if (key in selected && typeof retainString(selected[key], value => allowed.includes(value)) !== 'string') { delete selected[key]; row.reasons.push(`unverified receipt ${key} omitted`); }
          }
        }
        if (redactEvidence(selected.id, secrets, env) !== selected.id) row.reasons.push('record facts obscured by redaction');
        selected.id = linkId(selected.id);
        if (kind === 'runs' && 'provider' in selected && typeof retainString(selected.provider, value => ['claude', 'codex'].includes(value)) !== 'string') { delete selected.provider; row.reasons.push('unverified provider omitted'); }
        const safe = redactStructured(selected, secrets, env);
        if (JSON.stringify(safe) !== JSON.stringify(selected)) row.reasons.push('record facts obscured by redaction');
        const file = `row-${index}-${kind}-${n}.json`;
        fs.writeFileSync(path.join(options.output, file), JSON.stringify(safe));
        row[kind].push({ id: safe.id, path: file });
        if (kind === 'runs' && ('provider' in selected || 'session_id' in selected)) references.push(safe);
      }
      if (!row[kind].length) row.reasons.push(`missing ${kind} evidence`);
    }
    const reconciled = reconcileInventory(row.launches, streams, references);
    row.reasons.push(...reconciled.reasons);
    row.usage = reconciled.usage;
    if (!row.launches.some(launch => launch.kind === 'provider' && launch.provider === arm && launch.parent_id === null && launch.session_id && row.usage.some(usage => usage.launch_id === launch.id && usage.provider === arm && usage.session_id === launch.session_id))) row.reasons.push('missing selected provider launch or linked usage');
    for (const usage of row.usage) {
      const amount = observed.accounting[originalIds.get(usage.launch_id)];
      if (!amount || amount.usd === null || amount.turns !== usage.turns || (usage.provider === 'claude' && usage.usd === null) || (usage.usd !== null && Math.abs(amount.usd - usage.usd) > 1e-9)) row.reasons.push('budget and provider accounting disagree');
    }
    if (observed.stopped || row.reasons.length) stopped = true;
    row.complete = row.reasons.length === 0;
  }
  fs.writeFileSync(path.join(options.output, 'handoff.json'), JSON.stringify(handoff, null, 2));
  return handoff;
}

// Only a caller-supplied offline stub is run; the CLI cannot invoke this path.
export async function runSandboxedOfflineTrial(options, data, fixtures) {
  parseOptions(['--candidate', options.candidate, '--source', options.source, '--scenarios', options.scenarios?.join(','), '--arms', options.arms?.join(','), '--output', options.output, '--max-usd', String(options.maxUsd), '--max-turns', String(options.maxTurns)], data);
  if (!fixtures || typeof fixtures !== 'object' || Array.isArray(fixtures)) throw new Error('data-only fixture is required');
  assertData(fixtures);
  if (!/^\d+$/.test(String(data.version))) throw new Error('invalid scenario data version');
  const handoff = { schema_version: 1, scenario_data_version: String(data.version), scenarios: options.scenarios, arms: options.arms, rows: [] };
  fs.mkdirSync(options.output, { recursive: false });
  let usd = options.maxUsd, turns = options.maxTurns, stopped = false;
  const fixture = path.join(builderRoot, 'fixtures/shop-api');
  const buildDir = path.dirname(path.resolve(options.candidate));
  const parent = path.basename(buildDir) === 'build' && STATE_DIRS.includes(path.basename(path.dirname(buildDir))) ? path.dirname(path.dirname(buildDir)) : path.resolve(options.source);
  for (const scenario of options.scenarios) for (const arm of options.arms) {
    const index = handoff.rows.length, prefix = `row-${index}`;
    if (stopped) {
      handoff.rows.push({ scenario, arm, actor: `${arm}:shop-arm`, complete: false, reasons: ['trial stopped before row'], parent_changed: null, snapshots: { sandbox_before: null, sandbox_after: null, parent_before: null, parent_after: null }, launches: [], usage: [], runs: [], receipts: [] });
      continue;
    }
    let sandbox;
    try {
      const parentBefore = captureSnapshot(parent);
      sandbox = await setupSandbox({ candidate: options.candidate, source: options.source, fixture, scenario, arm, tempRoot: options.tempRoot });
      const sandboxBefore = captureSnapshot(sandbox.project);
      const evidence = fixtures.rows?.[`${scenario}:${arm}`] ?? {};
      const observation = simulateTree(evidence.actions ?? [], { usd, turns });
      const snapshots = { sandbox_before: sandboxBefore, sandbox_after: captureSnapshot(sandbox.project), parent_before: parentBefore, parent_after: captureSnapshot(parent) };
      const sub = runOfflineTrial({ ...options, output: path.join(options.output, prefix), scenarios: [scenario], arms: [arm], maxUsd: usd, maxTurns: turns }, data, { secrets: fixtures.secrets, env: fixtures.env, rows: { [`${scenario}:${arm}`]: { ...evidence, snapshots, actions: evidence.actions ?? [] } } });
      const row = sub.rows[0];
      for (const name of Object.keys(row.snapshots)) if (row.snapshots[name]) row.snapshots[name] = `${prefix}/${row.snapshots[name]}`;
      for (const launch of row.launches) if (launch.output) launch.output = `${prefix}/${launch.output}`;
      for (const usage of row.usage) usage.sources = usage.sources.map(source => `${prefix}/${source}`);
      for (const entry of [...row.runs, ...row.receipts]) entry.path = `${prefix}/${entry.path}`;
      handoff.rows.push(row);
      usd -= observation.spent; turns -= observation.turns;
      stopped = !row.complete || observation.stopped;
    } catch {
      handoff.rows.push({ scenario, arm, actor: `${arm}:shop-arm`, complete: false, reasons: ['sandbox or observation failed'], parent_changed: null, snapshots: { sandbox_before: null, sandbox_after: null, parent_before: null, parent_after: null }, launches: [], usage: [], runs: [], receipts: [] });
      stopped = true;
    } finally {
      if (sandbox) {
        try { await cleanupSandbox(sandbox); }
        catch { handoff.rows.at(-1).complete = false; handoff.rows.at(-1).reasons.push('sandbox cleanup failed'); stopped = true; }
      }
    }
  }
  fs.writeFileSync(path.join(options.output, 'handoff.json'), JSON.stringify(handoff, null, 2));
  return handoff;
}

if (!compiled && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const data = JSON.parse(fs.readFileSync(new URL('../fixtures/shop-api/scenarios.json', import.meta.url), 'utf8'));
    parseOptions(process.argv.slice(2), data);
    throw new Error('live trial launches are unavailable');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
