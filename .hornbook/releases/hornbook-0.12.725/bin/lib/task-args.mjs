export function parseTaskArgs(argv) {
  const opts = parse(argv, {});
  // Only goals takes --answer and --add-to many times, evidence --file, and interpret --criterion and --answer (paired in order).
  if (opts._[0] === 'evidence') return parse(argv, { file: [] });
  if (opts._[0] === 'interpret') return parse(argv, { criterion: [], answer: [] });
  return opts._[0] === 'goals' ? parse(argv, { answer: [], addTo: [] }) : opts;
}

function parse(argv, lists) {
  const opts = { _: [], stage: [], claim: [], image: [], ...lists };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { opts._.push(a); continue; }
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (['json', 'noFetch', 'adopt', 'regrill', 'decline', 'dryRun', 'judge', 'short', 'help', 'full', 'noPush', 'clear', 'closed', 'all', 'related', 'drift', 'unlessHeld', 'yes', 'sameTree'].includes(key)) { opts[key] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`${a} needs a value`);
    if (Array.isArray(opts[key])) opts[key].push(value); else opts[key] = value;
  }
  return opts;
}

const LEDGER_WRITES = new Set([
  'accept', 'adjudicate', 'answer', 'appoint-coordinator', 'backfill-acceptance', 'claim', 'close', 'confirm-recheck',
  'delegate', 'direct', 'fast-lane', 'fixes', 'goal-fit', 'handover', 'heartbeat', 'improvement', 'intake', 'interpret',
  'landed', 'lesson', 'migrate', 'new', 'override', 'paths', 'pause', 'ready', 'record-batch', 'reject',
  'release', 'reopen', 'resume', 'role-default', 'save', 'scope-change', 'set', 'split',
]);

// The host also forwards to older pinned task scripts, so do not rely on their write guards.
export function taskWritesWorkflowRefs(args) {
  let opts;
  try { opts = parseTaskArgs(args); } catch { return false; }
  const [cmd, sub] = opts._;
  if (opts.help || opts.dryRun) return false;
  if (cmd === 'rejoin') return opts.confirm !== undefined;
  if (cmd === 'init') return !opts.adopt || opts.prefix !== undefined;
  if (cmd === 'refresh') return !opts.noPush;
  if (cmd === 'next') return opts.parallel === undefined;
  if (cmd === 'record') return opts.example === undefined;
  if (cmd === 'fast-lane-diff') return opts.attest !== undefined || opts.digest !== undefined;
  if (cmd === 'optimise') return sub === 'add' || sub === 'confirm' || sub === 'archive';
  if (cmd === 'decision') return sub === 'record';
  if (cmd === 'docs') return sub === 'refresh';
  if (cmd === 'goals') return sub === 'review';
  if (cmd === 'evidence') return opts.file.length > 0;
  if (cmd === 'redact') return !!opts.yes;
  return LEDGER_WRITES.has(cmd);
}
