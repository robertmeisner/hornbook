import path from 'node:path';

export const operatorCli = version => /^0\.20(?:\.|$)/.test(version);
// Bound reads and stops carry the run's installed tool path, even after a release switch.
export const toolVersion = bin => path.basename(path.dirname(bin));

export const runSelector = (version, id) => operatorCli(version) ? ['--run', id] : [id];

export function workflowArgs(version, args, project) {
  const [group, action, value, ...rest] = args;
  if (!operatorCli(version) || group !== 'workflow') return args;
  if (['resume', 'cancel', 'abandon', 'pause', 'end-turn'].includes(action))
    return [group, action, ...runSelector(version, value), '--json'];
  if (action === 'answer') return [group, action, '--ref', value + ':' + rest[1], '--text', rest[3], '--json'];
  if (action !== 'run') return args;
  if (rest[0] === '--dry-run') return [group, 'dry-run', value, ...rest.slice(1)];
  // hb puts the message last, except on adoption. Never parse a message as a flag.
  const message = rest.at(-2) === '--adopt' ? rest.shift() : rest.pop();
  const detach = rest.indexOf('--detach');
  if (detach >= 0) rest[detach] = '--no-follow';
  const source = rest.indexOf('--workflow-source');
  if (source >= 0) rest[source] = '--source';
  return [group, source >= 0 ? 'try' : 'run', '--workflow', value, '--project', project,
    ...rest, ...(message ? ['--message', message] : []), '--no-queue'];
}

export function refusal(result) {
  if (result.status !== 2) return null;
  let code;
  try { code = JSON.parse(result.stdout).refusal.code; } catch { /* malformed refusal */ }
  return 'Archon refused: ' + (/^[a-zA-Z0-9_-]+$/.test(code ?? '') ? code : 'unknown');
}

export function registeredProject(call, cwd) {
  const added = call(['project', 'add', '--path', cwd, '--json']);
  if (!added.ok || !added.project?.id) throw new Error('Archon did not register the checkout');
  return added.project.id;
}
