import path from 'node:path';

export const operatorCli = version => /^0\.2[01](?:\.|$)/.test(version);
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

// Archon's own words on one line, short enough to stand inside a message that continues after them.
const WORDS_LIMIT = 300;
export function oneLine(text) {
  const line = (typeof text === 'string' ? text : '').replace(/[\s\p{Cc}]+/gu, ' ').trim().replace(/\.$/, '');
  return line.length > WORDS_LIMIT ? line.slice(0, WORDS_LIMIT) + '…' : line;
}
const answerOf = (result) => { try { return JSON.parse(result.stdout); } catch { return null; } };

export const STORAGE_HINT = 'Keep staged-source and the workspace workflow-source/store on the same real volume, even behind junctions';

// Inspect both ends of a start's rename before oneLine can cut off the destination.
export function startReason(text) {
  const rename = typeof text === 'string' && text.replaceAll('\\', '/').match(/\bEXDEV\b.*?\brename\s+(.+?)\s+->\s+(.+)/);
  if (rename && /\/staged-source\/[^/]+$/.test(rename[1]) &&
      /\/workspaces\/[^/]+\/[^/]+\/workflow-source\/store\/[^\s/'"]+/.test(rename[2]))
    return STORAGE_HINT;
  return oneLine(text);
}

// The code a decision reads; refusal() below is the text for people.
export const refusalCode = (result) => (result.status === 2 && answerOf(result)?.refusal?.code) || null;
export function refusal(result, reason = oneLine) {
  if (result.status !== 2) return null;
  const { code, message } = answerOf(result)?.refusal ?? {};
  const words = reason(message);
  return 'Archon refused: ' + (/^[a-zA-Z0-9_-]+$/.test(code ?? '') ? code : 'unknown') + (words && ': ' + words);
}
// Any other failure: the reason in the JSON answer, else the error output, else how the command ended.
export function failure(result, reason = oneLine) {
  const error = answerOf(result)?.error;
  return 'Archon failed: ' + (reason(error?.message ?? error) || reason(result.error?.message) || reason(result.stderr)
    || (result.signal ? 'ended by ' + result.signal : 'exit code ' + result.status));
}

export function registeredProject(call, cwd) {
  const added = call(['project', 'add', '--path', cwd, '--json']);
  if (!added.ok || !added.project?.id) throw new Error('Archon did not register the checkout');
  return added.project.id;
}
