// hb task commands for the project logs: goals, optimise and decision, with their sub-commands (DH-2298).
// Shared state and helpers come from task.mjs, which imports this module: read them only inside functions, never at load.
import fs from 'node:fs';
import path from 'node:path';
import { makeActor } from '../lib/state.mjs';
import { listLine, plan as decisionPlan, readDecisions } from '../lib/decisions.mjs';
import { REVIEW_FILE, cycleOf, fold, nextReviewId, parseQuestions, readReviews, validateReview } from '../lib/goals.mjs';
import { oneLine, scrub } from '../lib/jev.mjs';
import { DEFAULT_HALF_LIFE_DAYS, LOG_FILE, LOG_STATUSES, flagged, isDay, nextId, optionKey, replay, utcDay, validHalfLife, weight } from '../lib/optimisation.mjs';
import { manifestName } from '../lib/names.mjs';
import { call, cleaned, fileIdea, harness, HERE, lessonPlan, load, noLedger, openTasks, otherCase, print, readText, shownText, task, write } from '../task.mjs';

// --- optimisation log: the rules are in lib/optimisation.mjs; each write is one ledger commit that appends one line ---

// The half-life the active release installed beside this script, or the default when it has none.
function halfLife() {
  const file = path.join(HERE, 'optimisation-setting.json');
  if (!fs.existsSync(file)) return { days: DEFAULT_HALF_LIFE_DAYS, source: 'default', release: null };
  const days = JSON.parse(fs.readFileSync(file, 'utf8')).halfLifeDays;
  if (!validHalfLife(days)) throw new Error(`the active release sets optimisation.halfLifeDays to ${JSON.stringify(days)}; it must be a positive number`);
  return { days, source: 'release', release: harness().release };
}

// The log's writes name their actor with --as; HB_ACTOR alone does not count.
function logActor(opts) {
  if (!opts.as) throw new Error('name the actor with --as <host:name>; HB_ACTOR alone does not name the optimisation log writer');
  return makeActor(opts, call.env);
}

// A text flag must be given and not blank; an optional one counts only when it is given.
function words(opts, flag, required = true) {
  if (opts[flag] === undefined && !required) return undefined;
  if (typeof opts[flag] !== 'string' || !opts[flag].trim()) throw new Error(`--${flag} needs text`);
  return opts[flag].trim();
}

function logStatus(opts, required) {
  if (opts.status === undefined && !required) return undefined;
  if (!LOG_STATUSES.includes(opts.status)) throw new Error(`--status must be ${LOG_STATUSES.join(', ')}, not ${opts.status ?? 'nothing'}`);
  return opts.status;
}

// The day an entry is dated: --date, which may not be later than the clock's day, else that day.
function entryDay(opts, today) {
  if (opts.date === undefined) return today;
  if (!isDay(opts.date)) throw new Error(`--date must be a day, YYYY-MM-DD, not ${opts.date}`);
  if (opts.date > today) throw new Error(`--date ${opts.date} is later than ${today}`);
  return opts.date;
}

const entryId = (opts) => {
  const id = opts._[1];
  if (!id) throw new Error(`optimise ${opts._[0]} needs an entry id, such as O1`);
  return id;
};

const activeEntry = (log, id) => {
  const e = log.get(id);
  if (!e || e.archived) throw new Error(`no active entry ${id}`);
  return e;
};

// One ledger commit that appends one event. build(log, today) returns the event, or throws to refuse.
function logWrite(opts, actor, build) {
  return write(opts, actor, (model, files) => {
    if (!model.commit) throw noLedger();
    const ev = build(replay(files.get(LOG_FILE) ?? ''), utcDay(model.now));
    return { message: `Optimisation ${ev.id}: ${ev.event}`, result: ev.id, changes: [[LOG_FILE, `${files.get(LOG_FILE) ?? ''}${JSON.stringify(ev)}\n`]] };
  });
}

const optimisation = {
  add(opts) {
    const option = words(opts, 'option'), effect = words(opts, 'effect'), evidence = words(opts, 'evidence');
    const status = logStatus(opts, true), rule = words(opts, 'rule', false);
    const actor = logActor(opts);
    const res = logWrite(opts, actor, (log, today) => {
      const id = nextId(log.keys());
      // --expect-next is the coordinator's guard for a sequence of adds: it refuses when the log moved since its check.
      if (opts.expectNext !== undefined && opts.expectNext !== id) throw new Error(`--expect-next ${opts.expectNext} is not the next id, ${id}; the log changed`);
      const same = [...log.values()].find((e) => !e.archived && optionKey(e.option) === optionKey(option));
      if (same) throw new Error(`${same.id} already has this option, which hb compared as "${shownText(option)}"; use optimise confirm ${same.id} --evidence <text> instead`);
      return { event: 'add', id, date: entryDay(opts, today), actor: actor.id, option, effect, status, evidence, ...(rule && { rule }) };
    });
    print(opts, { id: res.result, ledger: res.commit }, `added ${res.result}`);
  },

  confirm(opts) {
    const id = entryId(opts);
    const evidence = words(opts, 'evidence'), status = logStatus(opts, false), effect = words(opts, 'effect', false), rule = words(opts, 'rule', false);
    const actor = logActor(opts);
    const res = logWrite(opts, actor, (log, today) => {
      activeEntry(log, id);
      return { event: 'confirm', id, date: entryDay(opts, today), actor: actor.id, evidence, ...(status && { status }), ...(effect && { effect }), ...(rule && { rule }) };
    });
    print(opts, { id: res.result, ledger: res.commit }, `confirmed ${res.result}`);
  },

  archive(opts) {
    const id = entryId(opts), reason = words(opts, 'reason');
    const actor = logActor(opts);
    const res = logWrite(opts, actor, (log, today) => {
      activeEntry(log, id);
      return { event: 'archive', id, date: today, actor: actor.id, reason };
    });
    print(opts, { id: res.result, ledger: res.commit }, `archived ${res.result}`);
  },

  list(opts) {
    const { days, source, release } = halfLife();
    const model = load(opts);
    const rows = [...replay(model.files.get(LOG_FILE) ?? '').values()].filter((e) => !e.archived).map((e) => {
      const w = weight(e, model.now, days);
      return { id: e.id, option: e.option, effect: e.effect, status: e.status, rule: e.rule, firstSeen: e.firstSeen, lastConfirmed: e.lastConfirmed, weight: w, flagged: flagged(w), evidence: e.evidence };
    }).sort((a, b) => b.weight - a.weight || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    const row = (r) => {
      const latest = r.evidence.at(-1);
      return `${r.id.padEnd(5)} ${r.weight.toFixed(3)} ${r.status.padEnd(7)} first ${r.firstSeen} last ${r.lastConfirmed}  ${r.option}${r.flagged ? '  re-test or archive' : ''}\n      effect: ${r.effect}\n      latest: ${latest.text} (${latest.date}, ${latest.actor})`;
    };
    const head = `half-life ${days} days, from ${source === 'release' ? `the active release ${release}` : 'the default (the active release sets none)'}`;
    print(opts, { ledger: model.commit, halfLifeDays: days, halfLifeSource: source, release, now: model.now, entries: rows },
      () => [head, ...(rows.length ? rows.map(row) : ['no active entries'])].join('\n'));
  },
};

// --- goal questions: the rules are in lib/goals.mjs; a review is one ledger commit that appends one line, then one write per weak answer ---

const projectFile = (rel) => { try { return fs.readFileSync(path.join(call.project, rel), 'utf8'); } catch { return null; } };

const goalQuestions = () => parseQuestions(projectFile('docs/goals.md'));

// The cycle hb build --bump moves: major.minor of the project manifest's version, or null when it has none.
function currentCycle() {
  try { return cycleOf(JSON.parse(projectFile(manifestName(call.project)) ?? '{}').version); } catch { return null; }
}

// A weak answer's lesson on an open task; a missing or ended task is not filed and writes nothing.
function goalLesson(opts, actor, id, date, text) {
  let reason = null;
  write(opts, actor, (model) => {
    const t = model.tasks.get(id);
    reason = !t ? `no such task${otherCase(model, id)}` : openTasks(model).some((o) => o.id === id) ? null : 'task not open';
    return reason ? null : lessonPlan(t, date, text);
  });
  return reason ? { filed: false, reason, task: id } : { filed: true, lesson: true, task: id };
}

const goalCommands = {
  show(opts) {
    const model = load(opts);
    const data = { ledger: model.commit, cycle: currentCycle(), ...fold(goalQuestions(), readReviews(model.files.get(REVIEW_FILE))) };
    const last = data.lastReview;
    print(opts, data, () => [
      `cycle ${data.cycle ?? 'unknown'}; last review ${last ? `${last.id} ${last.time} by ${last.actor} in cycle ${last.cycle ?? 'unknown'}` : 'none'}`,
      ...(data.questions.length ? data.questions.map((q) => `${q.id} ${q.answer ? `${q.answer} ${q.date}` : 'unanswered'}  ${q.question}\n      check: ${q.check}${q.evidence ? `\n      evidence: ${q.evidence}` : ''}`)
        : ['docs/goals.md has no goal questions']),
    ].join('\n'));
  },

  // Records first, in one commit that is never undone; then each partly or no answer gets a lesson (--add-to) or an idea.
  review(opts) {
    const questions = goalQuestions();
    const { answers, addTo } = validateReview(questions, opts.answer, opts.addTo);
    // Cleaned again once split off: a path directly behind the answer's colon is not seen as one in the whole option.
    for (const a of answers) {
      const clean = scrub(a.evidence), given = [opts.answer].flat().find((text) => text.split('=')[0].trim() === a.id);
      cleaned('--answer', given, given.replace(a.evidence, () => clean), clean !== a.evidence);
      a.evidence = clean.replace(/\s+/g, ' ').trim();
    }
    const actor = makeActor(opts, call.env);
    const cycle = currentCycle();
    const res = write(opts, actor, (model, files) => {
      if (!model.commit) throw noLedger();
      if (!Number.isFinite(Date.parse(model.now))) throw new Error(`not a date or time: ${model.now}`);
      const text = files.get(REVIEW_FILE) ?? '';
      const ev = { id: nextReviewId(readReviews(text)), time: new Date(model.now).toISOString(), actor: actor.id, cycle, answers };
      return { message: `Goal review ${ev.id}`, result: ev, changes: [[REVIEW_FILE, `${text}${JSON.stringify(ev)}\n`]] };
    });
    const ev = res.result;
    const byId = new Map(questions.map((q) => [q.id, q]));
    const results = ev.answers.flatMap((a) => {
      const q = byId.get(a.id), target = addTo.get(a.id), head = { question: a.id, answer: a.answer };
      if (a.answer === 'yes') return target ? [{ ...head, filed: false, reason: 'answered yes', task: target }] : [];
      if (target) return [{ ...head, ...goalLesson(opts, actor, target, ev.time.slice(0, 10), `Goal review ${ev.id}: ${a.id} ${a.answer}, ${q.question} Evidence: ${a.evidence}`) }];
      const description = [`Goal review ${ev.id} by ${ev.actor} answered ${a.id} ${a.answer}: ${q.question}`, '', `Evidence: ${a.evidence}`, '', `Check: ${q.check}`, '', `Cause: goal-review:${a.id}`].join('\n');
      return [{ ...head, ...fileIdea(opts, actor, { title: `Goal review ${a.id}: ${q.question}`, description, cause: `goal-review:${a.id}` }) }];
    });
    if (results.some((r) => !r.filed)) call.status = 1;
    print(opts, { id: ev.id, ledger: res.commit, cycle, results }, () => [`recorded ${ev.id}${cycle ? ` in cycle ${cycle}` : ''}`,
      ...results.map((r) => `${r.question} ${r.answer}: ${r.filed ? `${r.lesson ? 'lesson on' : 'filed'} ${r.task}` : `not filed (${r.reason}, ${r.task})`}`)].join('\n'));
  },
};

const decisionCommands = {
  record(opts) {
    const actor = makeActor(opts, call.env);
    const input = { title: opts.title, status: opts.status, task: opts.task, supersedes: opts.supersedes, partlySupersedes: opts.partlySupersedes, replaces: opts.replaces,
      context: readText(opts.context, 'context'), decision: readText(opts.decision, 'decision'), ...(opts.consequences !== undefined && { consequences: readText(opts.consequences, 'consequences') }) };
    if (input.title !== undefined) cleaned('--title', input.title, oneLine(input.title));
    if (input.replaces !== undefined) cleaned('--replaces', input.replaces, oneLine(input.replaces));
    const res = write(opts, actor, (model, files) => {
      if (input.task !== undefined) task(model, input.task);
      const p = decisionPlan(readDecisions(files), input, new Date(opts.now ?? Date.now()).toISOString());
      return { message: p.message, result: p, changes: p.changes, decisionStatus: p.decisionStatus };
    });
    const { id, decisionStatus } = res.result;
    print(opts, { id, file: res.result.changes[0][0], ledger: res.commit, decisionStatus }, `recorded ${id}`);
  },

  list(opts) {
    const model = load(opts);
    const list = readDecisions(model.files);
    print(opts, { ledger: model.commit, decisions: list.map((d) => ({ id: d.id, title: d.fields.title ?? '', status: d.fields.status ?? '', task: d.fields.task || null })) },
      () => (list.length ? list.map(listLine).join('\n') : 'no decisions'));
  },

  show(opts) {
    const id = opts._[1];
    if (!id) throw new Error('usage: decision show <id> [--json]');
    const model = load(opts);
    const d = readDecisions(model.files).find((x) => x.id === id);
    if (!d) throw new Error(`no decision ${id}`);
    print(opts, { ledger: model.commit, id: d.id, file: d.path, fields: d.fields, sections: d.sections }, d.raw.replace(/\n$/, ''));
  },
};

export default {

  goals(opts) {
    const sub = opts._[0];
    if (!Object.hasOwn(goalCommands, sub)) throw new Error('usage: goals show [--json] | review --answer <id>=<yes|partly|no>:<evidence> ... [--add-to <id>=<task>] ... --as <actor>');
    goalCommands[sub](opts);
  },

  optimise(opts) {
    const sub = opts._[0];
    if (!Object.hasOwn(optimisation, sub)) throw new Error('usage: optimise add | confirm <id> | archive <id> | list');
    optimisation[sub](opts);
  },

  decision(opts) {
    const sub = opts._[0];
    if (!Object.hasOwn(decisionCommands, sub)) throw new Error('usage: decision record | list | show <id>');
    decisionCommands[sub](opts);
  },
};
