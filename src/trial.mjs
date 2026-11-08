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
