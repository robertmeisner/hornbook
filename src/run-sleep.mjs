// DH-3102: the hours in which the computer slept while a run went. The hb process that watches the run compares the time of
// day with a clock that stands still during sleep, as the pump monitor does (src/pump-monitor.mjs), and writes each sleep to
// the run journal when it wakes. The run record copies the list from the journal; readers take it off the run's times.
export const SLEEP_MS = 2 * 60000;

// Watches one attempt of a run, from this call to end(). Rows wait here until the run has its id, and until the journal takes
// them: a journal that cannot be written never ends a run, and a row that never arrives leaves the run's sleep not known.
// Only on Linux, WSL included, is Node's second clock known to stand still; elsewhere nothing is written, so not known too.
export function sleepWatch({ append, attempt = 0, now = Date.now, clock = () => performance.now(), platform = process.platform, say = () => {} }) {
  if (platform !== 'linux') return { begun: () => ({}), named() {}, look() {}, end() {} };
  const iso = (ms) => new Date(ms).toISOString();
  const rows = [];
  let last = { now: now(), clock: clock() };
  let run = null, written = 0, ended = false, refused = null;
  const flush = () => {
    if (!run) return;
    try {
      while (written < rows.length) { append({ run, ...rows[written] }); written++; }
      refused = null;
    } catch (e) { refused = e; }
  };
  const add = (sleepWatch, sleeps = []) => rows.push({ ...(attempt && { attempt }), sleepWatch, sleeps, at: iso(last.now) });
  add('started');
  const look = () => {
    if (ended) return;
    const next = { now: now(), clock: clock() };
    const slept = Math.round((next.now - last.now) - (next.clock - last.clock));
    last = next;
    if (slept >= SLEEP_MS) add('slept', [{ start: iso(next.now - slept), end: iso(next.now) }]);
    flush();
  };
  return {
    look,
    // The fields the run's launch line carries, so that a launch stays one line. A run guessed from Archon's list can turn
    // out to be another one, whose own launch line then gets the whole history.
    begun(id) {
      run = id;
      written = rows.length;
      return { sleepWatch: 'started', sleeps: rows.flatMap((row) => row.sleeps) };
    },
    // A continued run has its id already, and its supervisor writes no launch line.
    named(id) {
      run = id;
      flush();
    },
    // Called when Archon has exited and reports the attempt ended or paused; a sleep since the last look still counts. A run
    // whose end is not seen, or that goes on without this process, gets no end mark, and its sleep stays not known.
    end() {
      if (ended) return;
      look();
      add('ended');
      ended = true;
      flush();
      if (refused) say(`hb: the sleep of the computer during run ${run} is not recorded: ${String(refused.message ?? refused).split('\n')[0]}`);
    },
  };
}

// What the journal rows of one run say: the recorded sleeps, and whether an attempt was watched to its end. Each try has a
// number of its own, so its end mark is enough; a refused continuation never ran and needs none. An answered decision wait
// goes on in an Archon process that hb does not watch, so its attempt was not.
export function sleepHistory(rows) {
  const number = (row) => Number(row.attempt) || 0;
  const ran = new Set(), ended = new Set(), unwatched = new Set(), sleeps = [];
  let current = 0;
  // An adopting run begins with the attempt that adopted; every other run with its launch, attempt 0.
  if (!rows.some((row) => row.recovery === 'adopt' && row.sourceRun)) ran.add(0);
  for (const row of rows) {
    if (row.sleepWatch === 'ended') ended.add(number(row));
    if (row.sleepWatch && Array.isArray(row.sleeps)) sleeps.push(...row.sleeps);
    if (row.recovery && !row.continuedBy && (row.launch || row.state === 'started')) ran.add(current = number(row));
    else if (row.decisionWait) unwatched.add(current);
  }
  const watched = (attempt) => { const n = number({ attempt }); return ended.has(n) && !unwatched.has(n); };
  return { sleeps, watched, known: [...ran].every((n) => watched(n)) };
}

// The list a run record carries: [] is measured and none, null is not known.
export function sleepsOf(rows, run) {
  const { sleeps, known } = sleepHistory(rows.filter((row) => row?.run === run));
  return known ? sleeps : null;
}
