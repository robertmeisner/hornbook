// Reads many Git objects, such as every receipt of the backlog, in parts: run (util.mjs) keeps at most 256 MiB of one
// answer, and a long history is larger than that (DH-3078).
import { run } from './util.mjs';

const PART = 64 << 20;
const ANSWER = 1 << 28; // what run keeps of an answer unless its caller sets another limit
const HEADER = 100; // more than an answer adds to an object besides the name asked for: its type, size and line ends

// Why a failed Git call failed, never empty: the limit, start error or signal that ended it, else its last error line,
// else its exit status. `limit` is the bytes its answer was allowed to hold.
export function gitFailure({ error, signal, status, stderr }, limit = ANSWER) {
  if (error?.code === 'ENOBUFS') return `git was ended because its answer is larger than the limit of ${limit} bytes`;
  if (error) return `git did not complete (${error.message})`;
  if (signal) return `git was ended by signal ${signal}`;
  return String(stderr).trim().split('\n').pop() || `git printed no error and ended with exit status ${status}`;
}

const ask = (dir, mode, names, opts) => {
  const r = run('git', ['cat-file', mode], { cwd: dir, allowFail: true, input: names.map((name) => `${name}\n`).join(''), ...opts });
  // Git can exit 0 just before the limit ends it: the answer is cut off all the same, and only `error` tells.
  if (!r.ok || r.error) throw new Error(`git cat-file failed: ${gitFailure(r, opts.maxBuffer)}`);
  return r.stdout;
};

// { id, type, size } of each named object, in order; an object git cannot find keeps its name as id and has size 0. One
// call for all names: its answer is a line of about 60 bytes for each, 3 MB for 50,000 receipts.
export function sizedObjects(dir, names, { env } = {}) {
  if (!names.length) return [];
  const lines = ask(dir, '--batch-check', names, { env }).split('\n');
  if (lines.length !== names.length + 1) throw new Error(`git cat-file answered ${lines.length - 1} of ${names.length} objects`);
  return names.map((name, i) => {
    const m = /^([0-9a-f]+) (\w+) (\d+)$/.exec(lines[i]);
    return m ? { id: m[1], type: m[2], size: Number(m[3]) } : { id: name, size: 0 };
  });
}

// [object, bytes] for each of `objects` ({ id, size }), in order; bytes is null for one that is missing or no file. Each
// git call reads about partBytes, or one larger object. An answer that was cut off throws and never counts as missing.
export function* readObjects(dir, objects, { env, partBytes = PART } = {}) {
  const cost = ({ id, size }) => id.length + size + HEADER;
  for (let i = 0; i < objects.length;) {
    const part = [];
    let bytes = 0;
    do { bytes += cost(objects[i]); part.push(objects[i++]); } while (i < objects.length && bytes + cost(objects[i]) <= partBytes);
    const out = ask(dir, '--batch', part.map((o) => o.id), { env, encoding: null, maxBuffer: bytes + (1 << 20) });
    let pos = 0;
    for (const object of part) {
      const start = out.indexOf(10, pos) + 1;
      const line = out.toString('utf8', pos, Math.max(start - 1, pos));
      if (start && line === `${object.id} missing`) { pos = start; yield [object, null]; continue; }
      const [id, type, size] = line.split(' ');
      const end = start + Number(size);
      if (id !== object.id || out[end] !== 10) throw new Error(`git cat-file gave no complete answer for object ${object.id}`);
      pos = end + 1;
      yield [object, type === 'blob' ? out.subarray(start, end) : null];
    }
  }
}
