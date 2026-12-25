// What kept a replay attempt from running at all (DH-2929): a usage limit, empty credits, a missing sign-in or workflow
// plugins that are not ready. Such an attempt measures the machine or the account, not a solve, so it gets no card.
// Only hb's own records and Claude Code's final error are read, never a session's own text; anything else is null, and
// the attempt stays unsolved.
import { creditsWording } from '../components/backlog/lib/provider-credits.mjs';
import { classifyFailure } from './route-hold.mjs';
import { WORKFLOW_PLUGINS_NOT_READY } from './workflow-plugins.mjs';

const PLUGINS = 'the workflow plugins are not ready';
const LIMIT = 'the provider account reached its usage limit';
const CREDITS = 'the provider account has no credits left';
const SIGN_IN = 'the provider sign-in is missing, expired or refused';

// A run refused before any model call because Claude did not load the workflow plugins (DH-1178).
export const pluginsRefused = (text) => String(text ?? '').includes(WORKFLOW_PLUGINS_NOT_READY);

// The words Claude Code 2.1.354 ends a session with; a later version may add some, and an unknown one stays unsolved.
const NOT_SIGNED_IN = /not logged in|please run \/login|failed to authenticate|invalid api key/i;
const HIT_LIMIT = /You've hit your (?:[\w']+ ){0,4}limit/;
const NO_CREDITS = /Credit balance too low|out of usage credits/;

// The cause in a Claude Code session's stream, with what the session cost, or null. The last result event decides.
export function sessionCause(stream) {
  const last = stream.split('\n').flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  }).findLast((e) => e?.type === 'result');
  if (last?.is_error !== true || typeof last.result !== 'string') return null;
  const text = last.result;
  const kind = classifyFailure(text)?.kind;
  const cause = NOT_SIGNED_IN.test(text) ? SIGN_IN
    : creditsWording(text) || NO_CREDITS.test(text) || kind === 'credits' ? CREDITS
      : HIT_LIMIT.test(text) || kind === 'limited' ? LIMIT : null;
  return cause && { cause, usd: last.total_cost_usd ?? null };
}

// A step's error that the provider gave, not a check whose output quotes one.
const fromProvider = (error) => typeof error === 'string' && !error.startsWith('Bash node ') && error.includes('provider reported ');

// Archon names a refused login with a class of its own, `provider reported auth:`, whatever the provider said.
const loginRefused = (error) => fromProvider(error) && (error.includes('provider reported auth:') || NOT_SIGNED_IN.test(error));

// The cause of a run that did not pass, from its hb run --wait answer and its run record, or null. quotaStops is a
// history, so a limit counts only when the run ended on it.
export function runCause(answer, record) {
  if (answer.stopped) return null;
  const errors = record?.nodeErrors ?? {};
  const credits = (answer.problems ?? []).some((p) => String(p).startsWith('provider account has no credits at '));
  if (credits && !String(errors[record?.providerCredits?.step]).startsWith('Bash node ')) return CREDITS;
  if (answer.verdict === 'paused') return record?.quotaPaused ? LIMIT : null;
  if (Object.values(errors).some(loginRefused)) return SIGN_IN;
  return answer.quotaStops?.at(-1)?.state === 'failed' ? LIMIT : null;
}

// The cause of an hb command that refused to start, from what it printed, or null.
export const refusalCause = (stderr) => (pluginsRefused(stderr) ? PLUGINS : null);
