// DH-2878: the files a build changed, read from Git for the commits its run record names. The read runs beside the page's
// server, writes nothing (no lock, no fetch of a missing object, no prompt) and ends after at most two seconds.
import { spawn } from 'node:child_process';

const LIMIT_MS = 2000;
const COMMIT = /^[0-9a-f]{7,64}$/i;
const NO_COMMITS = 'Git does not hold the commits of this run';

// The commits a run's own changes lie between: what it delivered, else its start to the head its newest review read.
export function changedRange(record, review) {
  const delivery = record?.answer?.recorded?.delivery;
  const [from, to] = delivery?.from && delivery?.to ? [delivery.from, delivery.to] : [record?.baseline, review?.head];
  return COMMIT.test(from) && COMMIT.test(to) ? { from, to } : null;
}

function environment() {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[name];
  return env;
}

// `{ files }`, the paths changed between the two commits of `range` in the checkout `dir`, or `{ why }`, in words, when they
// cannot be read. `command` and `limitMs` are for tests: the program with its first arguments, and the time it gets.
export function changedFiles(dir, range, { command: [program, ...first] = ['git'], limitMs = LIMIT_MS } = {}) {
  if (!range) return Promise.resolve({ why: 'the run recorded no commits' });
  return new Promise((resolve) => {
    const args = [...first, '-C', dir, 'diff-tree', '-r', '-M', '--name-only', '-z', range.from, range.to];
    const child = spawn(program, args, { windowsHide: true, env: environment(), stdio: ['ignore', 'pipe', 'ignore'] });
    // The page goes on at the limit, whether or not the program ends when it is killed.
    const timer = setTimeout(() => { resolve({ why: 'Git did not answer in time' }); child.kill('SIGKILL'); }, limitMs);
    const done = (answer) => { clearTimeout(timer); resolve(answer); };
    let said = '';
    child.stdout.setEncoding('utf8').on('data', (text) => { said += text; });
    child.on('error', () => done({ why: 'Git could not be read' }));
    child.on('close', (code) => done(code === 0 ? { files: said.split('\0').filter(Boolean) } : { why: NO_COMMITS }));
  });
}
