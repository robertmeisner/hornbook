// DH-3063: keeps the Codex sessions a workflow step opens out of the list of conversations Codex shows a person. Codex
// leaves a session out of `thread/list` when it is a fork attached to its source (`attachToSource`), and leaves a session
// without a turn out as well. So a `thread/start` becomes three requests: a holder session with the same settings, a
// name for it (Codex saves an unused session only then, and forks saved ones only), and Archon's own request as a fork
// attached to the holder. A `thread/fork` is only attached, a `thread/resume` never changed. The session is otherwise
// saved as ever, in the same Codex home. Where Codex refuses one of these requests or names no session, the original
// request is sent instead and one line says that the session is listed.
import { FORK_KEYS, lineStream, parse, safeId } from './agent-pool-continue.mjs';

const HOLDER = 'hb-holder-'; // Archon numbers its requests, so an id that starts with this is never one of its own.

// The line filters for one app-server: `input` for Archon's requests, `output` for Codex's answers. `say` gets the line
// for the step's error output, which never holds Codex's own error text.
export function hideFromChatList(say) {
  const asked = new Map(); // the added and changed requests that wait for their answer, by id: { method, original, next }
  let listed = null; // the original request sent after all: { id, why }
  let holder = null;
  const send = (line) => { if (!input.writableEnded) input.push(`${line}\n`); };
  // `original` is { id, line, session }; `next` gets the session id of a good answer, and without it that answer is Archon's.
  const ask = (msg, original, next) => { asked.set(msg.id, { method: msg.method, original, next }); return JSON.stringify(msg); };

  function start(msg, original) {
    const { dynamicTools, ...params } = msg.params ?? {}; // a fork takes over the tools of its source
    const extra = Object.keys(params).filter((k) => !FORK_KEYS.includes(k) && params[k] != null);
    if (extra.length) {
      listed = { id: msg.id, why: `the start sets ${extra.join(', ')}, which a fork does not take` };
      return undefined;
    }
    const attach = () => send(ask({ ...msg, method: 'thread/fork', params: { ...params, threadId: holder, attachToSource: true, excludeTurns: true } }, original));
    return ask({ ...msg, id: `${HOLDER}start` }, original, (id) => {
      holder = id;
      send(ask({ id: `${HOLDER}name`, method: 'thread/name/set', params: { threadId: id, name: 'hb workflow step' } }, original, attach));
    });
  }

  const input = lineStream((line) => {
    if (!/"(initialize|thread\/(start|fork))"/.test(line)) return { watching: true };
    const msg = parse(line);
    const original = { id: msg?.id, line, session: msg?.method !== 'initialize' };
    let changed;
    if (msg?.method === 'initialize') {
      const capabilities = { requestAttestation: false, ...msg.params?.capabilities, experimentalApi: true };
      changed = ask({ ...msg, params: { ...msg.params, capabilities } }, original);
    } else if (msg?.params?.ephemeral) { // never saved, so never listed
    } else if (msg?.method === 'thread/start') changed = start(msg, original);
    else if (msg?.method === 'thread/fork') changed = ask({ ...msg, params: { ...msg.params, attachToSource: true } }, original);
    return { watching: true, line: changed };
  });

  const output = lineStream((line) => {
    const pass = { watching: true }, drop = { watching: true, line: null };
    if (!asked.size && !listed && !(holder && line.includes(holder))) return pass;
    const msg = parse(line);
    if (!msg) return pass;
    if (msg.method) return holder && [msg.params?.threadId, msg.params?.thread?.id].includes(holder) ? drop : pass;
    const session = safeId(msg.result?.thread?.id) ? msg.result.thread.id : null;
    if (asked.has(msg.id)) {
      const { method, original, next } = asked.get(msg.id);
      asked.delete(msg.id);
      if (!msg.error && (session || !/^thread\/(start|fork)$/.test(method))) {
        next?.(session);
        return next ? drop : pass;
      }
      if (original.session) listed = { id: original.id, why: msg.error ? `Codex refused ${method}${Number.isInteger(msg.error.code) ? ` with code ${msg.error.code}` : ''}` : `Codex named no session for ${method}` };
      send(original.line);
      return drop;
    }
    if (listed && msg.id === listed.id) {
      if (session) say(`hb: this step's Codex session ${session} will show in the Codex chat list: ${listed.why}. The step runs as usual.`);
      listed = null;
    }
    return pass;
  });
  return { input, output };
}
