import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const positive = rate => Number.isFinite(rate) && rate > 0;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const guide = 'docs/guide/models.md, What guards a Pi step';

// Only the local overrides are readable. Never print a path, parse error or value from the file.
export function piCatalog(steps, env) {
  const picks = new Set(steps.filter(s => s?.provider === 'pi' && typeof s.model === 'string').map(s => s.model));
  const confirmed = [], warnings = [];
  if (!picks.size) return { confirmed, warnings };
  const dir = env.PI_CODING_AGENT_DIR;
  const location = dir ? '$PI_CODING_AGENT_DIR/models.json' : '~/.pi/agent/models.json';
  let providers = {};
  try {
    const file = path.join(dir || path.join(env.HOME || os.homedir(), '.pi', 'agent'), 'models.json');
    if (!fs.lstatSync(file).isFile()) throw new Error();
    providers = JSON.parse(fs.readFileSync(file, 'utf8')).providers;
    if (!object(providers)) throw new Error();
    for (const provider of Object.values(providers)) {
      if (!object(provider)) throw new Error();
      const { models = [] } = provider;
      if (!Array.isArray(models) || models.some(m => typeof m?.id !== 'string')) throw new Error();
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      warnings.push(`Pi catalog: ${location} is unreadable or invalid; cannot confirm ${[...picks].join(', ')}. Check the file; see ${guide}.`);
      return { confirmed, warnings };
    }
  }
  for (const model of picks) {
    const slash = model.indexOf('/');
    const id = model.slice(slash + 1);
    const entry = slash > 0 && providers[model.slice(0, slash)]?.models?.find(m => m.id === id);
    const label = `Pi catalog ${model}`;
    if (!entry) warnings.push(`${label}: cannot confirm this model; hb cannot read Pi's bundled list. Check the model and prices in ${location}; see ${guide}.`);
    else if (!positive(entry.cost?.input) || !positive(entry.cost?.output)) warnings.push(`${label}: spend counts as $0 toward run and day limits. Set positive input and output prices in ${location}; see ${guide}.`);
    else confirmed.push(`${label}: input and output prices confirmed in ${location}; see ${guide}.`);
  }
  return { confirmed, warnings };
}
