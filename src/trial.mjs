import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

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
  return { ...values, scenarios: select(values.scenarios, data.scenarios.map(s => s.id)), arms: select(values.arms, ['claude', 'codex']), maxUsd: usd, maxTurns: turns };
}

const credentialKey = /authorization|token|password|secret|api[_-]?key|cookie/i;

export function redactEvidence(value, secrets = [], env = process.env) {
  const sensitive = [...secrets, ...Object.entries(env).filter(([key]) => credentialKey.test(key)).map(([, value]) => value)]
    .filter(value => typeof value === 'string' && value.length).sort((a, b) => b.length - a.length);
  const placeholder = match => '[REDACTED]' + '\n'.repeat((match.match(/\n/g) ?? []).length);
  const redact = text => {
    for (const secret of sensitive) text = text.split(secret).join(placeholder(secret));
    return text.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[^\s]+)/gi, placeholder);
  };
  const visit = item => {
    if (typeof item === 'string') return redact(item);
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, credentialKey.test(key) ? placeholder(String(value ?? '')) : visit(value)]));
    return item;
  };
  return visit(value);
}

// Parse provider accounting without accepting terminal events twice.
export function reconcileStream(provider, text, launchId, source, budgetUsd = null) {
  const reasons = [], events = [];
  for (const line of text.split('\n').filter(Boolean)) {
    try { events.push(JSON.parse(line)); } catch { reasons.push('malformed provider event'); }
  }
  let session = null, terminal = 0, turns = 0, input = 0, output = 0, usd = null;
  let usageKnown = false;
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
      if (event.type === 'assistant') turns++;
      else if (event.type === 'result') {
        terminal++;
        if (number(event.usage?.input_tokens) && number(event.usage?.output_tokens) && number(event.total_cost_usd)) {
          input = event.usage.input_tokens; output = event.usage.output_tokens; usd = event.total_cost_usd; usageKnown = true;
        } else reasons.push('missing result usage');
      } else if (!['system', 'user', 'stream_event', 'rate_limit_event'].includes(event.type)) reasons.push('unsupported provider event');
    } else if (provider === 'codex') {
      if (event.type === 'thread.started') setSession(event.thread_id);
      else if (event.type === 'turn.completed') {
        turns++;
        if (number(event.usage?.input_tokens) && number(event.usage?.output_tokens)) {
          input += event.usage.input_tokens; output += event.usage.output_tokens; usageKnown = true;
        } else reasons.push('missing turn usage');
      } else if (!['turn.started', 'item.started', 'item.updated', 'item.completed'].includes(event.type)) reasons.push('unsupported provider event');
    } else reasons.push('unknown provider');
  }
  if (!session) reasons.push('missing session id');
  if (provider === 'claude' && terminal !== 1) reasons.push('missing or duplicate result');
  if (provider === 'codex' && !turns) reasons.push('missing completed turn');
  if (provider === 'codex' && budgetUsd !== null) {
    if (number(budgetUsd)) usd = budgetUsd; else reasons.push('invalid budget usage');
  }
  return { usage: { launch_id: launchId, provider, session_id: session, turns, input_tokens: usageKnown ? input : null, output_tokens: usageKnown ? output : null, usd, sources: [source] }, reasons };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const data = JSON.parse(fs.readFileSync(new URL('../fixtures/shop-api/scenarios.json', import.meta.url), 'utf8'));
    parseOptions(process.argv.slice(2), data);
    throw new Error('live trial launches are unavailable');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
