// DH-3157: a pooled Claude step that waits for a place. Archon sends the step's settings in a first request
// (`initialize`) on standard input and gives up when no answer comes within 11 minutes, and it ends a step that passes
// nothing on for 30 minutes. So when the input begins with that request, the real program starts while the step still
// waits: everything passes between Archon and it except the prompt, which reaches it only with the place, and Archon
// gets a sign of activity with each waiting line. Any other input waits for the place together with the start of its
// program. Loaded by the wrapper only (agent-pool.mjs).
import { Transform } from 'node:stream';
import { parse } from './agent-pool-continue.mjs';
import { waitForPlace } from './agent-pool.mjs';

const NEWLINE = 10;

// Archon's input on its way to the program. The first line decides: `initialize` calls `start` and passes on, and after
// it only user messages, and lines that cannot be read as anything else, are held back, with the end of input behind
// them. Input that begins otherwise is held back whole. `release` sends what was held, in order, and passes the rest.
function heldPrompt(start) {
  let rest = Buffer.alloc(0), first = true, started = false, open = false, end = null;
  const held = [];
  const take = (line) => {
    const msg = first || started ? parse(line.toString('utf8')) : null;
    if (first) {
      first = false;
      started = msg?.type === 'control_request' && msg.request?.subtype === 'initialize';
      if (started) start();
    }
    if (started && msg && msg.type !== 'user') input.push(line); else held.push(line);
  };
  const input = new Transform({
    transform(chunk, _enc, done) {
      if (open) return done(null, chunk);
      let buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      for (let i; (i = buf.indexOf(NEWLINE)) >= 0; buf = buf.subarray(i + 1)) take(buf.subarray(0, i + 1));
      rest = buf;
      done();
    },
    flush(done) {
      if (!open && rest.length) { take(rest); rest = Buffer.alloc(0); }
      if (open || (started && !held.length)) done(); else end = done;
    },
  });
  input.release = () => {
    open = true;
    for (const part of [...held, rest]) if (part.length) input.push(part);
    end?.();
  };
  return input;
}

// The program's output on its way to Archon, unchanged, with a sign of activity between two whole lines when `sign` asks
// for one. None goes out before the program's first answer or after `release`. Read in Archon 0.21.2 and its Claude
// provider: a `task_progress` counts as plain activity (`heartbeat`) only when a `task_started` marked `ambient`
// announced the same task; any other message switches off the retry with a fresh session when a saved one is gone. A
// provider that ignores this pair only brings the 30-minute limit back.
function signedOutput() {
  const task = { type: 'system', task_id: `hb-agent-pool-${process.pid}`, description: 'waiting for a place in the agent pool' };
  const signs = () => {
    const messages = [...(announced ? [] : [{ ...task, subtype: 'task_started', ambient: true }]), { ...task, subtype: 'task_progress' }];
    announced = true;
    due = false;
    output.push(messages.map((m) => `${JSON.stringify(m)}\n`).join(''));
  };
  let waiting = true, answered = false, announced = false, due = false, unread = Buffer.alloc(0), halfLine = false;
  const output = new Transform({
    transform(chunk, _enc, done) {
      if (!waiting) return done(null, chunk);
      const whole = chunk.lastIndexOf(NEWLINE) + 1;
      if (!answered) {
        unread = Buffer.concat([unread, chunk]);
        const lines = unread.subarray(0, unread.lastIndexOf(NEWLINE) + 1);
        answered = lines.toString('utf8').split('\n').some((l) => parse(l)?.type === 'control_response');
        unread = unread.subarray(lines.length);
      }
      halfLine = whole < chunk.length;
      if (whole) output.push(chunk.subarray(0, whole));
      if (whole && due) signs();
      if (halfLine) output.push(chunk.subarray(whole));
      done();
    },
  });
  output.sign = () => {
    if (!waiting || !answered || output.writableEnded) return;
    if (halfLine) due = true; else signs();
  };
  output.release = () => { waiting = false; };
  return output;
}

// Waits for a place for a Claude step and resolves with { place, program }: `program` is what `launch` returned, the
// started program's end. `place` is null when the step left the queue, because its program ended or it was cancelled.
// `launch` takes the streams the program uses (none: the wrapper's own) and `onEnd`, called as soon as it has ended.
export async function placeForClaude(dir, setting, record, launch, { stdin = process.stdin, ...clock } = {}) {
  let input = null, output = null, program = null;
  const place = await waitForPlace(dir, setting, record, {
    ...clock,
    onWait(leave) {
      output = signedOutput();
      input = heldPrompt(() => { program = launch({ stdin: input, output: [output], onEnd: leave }); });
      stdin.pipe(input);
    },
    onReport: () => output.sign(),
    // The program gets the same signal from the wrapper, and the end of its input without a prompt.
    onSignal() {
      if (!program) return false;
      stdin.unpipe(input);
      input.push(null);
      return true;
    },
  });
  if (place && input) {
    output.release();
    input.release();
  }
  return { place, program: program ?? (place && launch(input ? { stdin: input } : {})) };
}
