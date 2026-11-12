#!/usr/bin/env node
// Stand-in Jev launcher for the adjudication tests. It checks each request with the stub, which validates it the way the
// installed launcher does and never calls a service. Each question is answered from the finding its instructions name: a
// disposition by the question's position (accepted, rejected, deferred in turn) and, per candidate, true only for the
// finding's own receipt. HB_JEV_TEST_PLAN (JSON) can fail call N (`fail`), name another model for call N (`model`, a map by call),
// leave the first decision of call N unselected (`review`), or make the next request file unwritable (`blockNext`).
// HB_JEV_TEST_LOG collects one line per call started.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// `node --test` runs every .mjs under test/; with no arguments this file is not a launcher call.
if (process.argv.length <= 2) process.exit(0);

const STUB = path.join(import.meta.dirname, 'stub.mjs');
const DISPOSITIONS = ['accepted', 'rejected', 'deferred'];
const plan = JSON.parse(process.env.HB_JEV_TEST_PLAN ?? '{}');
const log = process.env.HB_JEV_TEST_LOG;
const [route, requestFile] = process.argv.slice(2);
const previous = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
const call = previous + 1;
fs.appendFileSync(log, `${JSON.stringify({ call, route, request: path.basename(requestFile) })}\n`);
if (plan.blockNext === call) fs.mkdirSync(path.join(path.dirname(requestFile), `request-${call + 1}.json`));

const env = { ...process.env };
try {
  const request = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
  const ids = Object.keys(request.questions);
  const decisions = {};
  for (const id of ids) {
    const question = request.questions[id];
    const [, receipt, finding] = /finding (\S+)#(\S+?)[.,]/.exec(question.instructions);
    const own = request.state.findings.find((f) => f.receipt === receipt && f.finding === finding);
    const ownRef = own.cites.find((ref) => ref.endsWith(`/${own.receipt}`) || ref.endsWith(`:${own.receipt}`));
    const value = id.startsWith('d') ? DISPOSITIONS[Number(id.slice(1)) % 3] : question.instructions.includes(`(${ownRef})`);
    const unselected = plan.review === call && id === ids[0];
    decisions[id] = { status: unselected ? 'needs_review' : 'selected', value, probability: 0.9, margin: 0.5 };
  }
  const answerFile = path.join(path.dirname(log), `answer-${call}.json`);
  fs.writeFileSync(answerFile, JSON.stringify({ mode: 'live', transport: 'stub', model: plan.model?.[call] ?? 'jev-stub-1.0.0', jev_called: true, decisions }));
  env.HB_JEV_STUB_ANSWER = plan.fail === call ? 'exit1' : answerFile;
  env.HB_JEV_STUB_EXIT = plan.review === call ? '2' : '0';
} catch {
  // A request this stand-in cannot read goes to the stub unchanged, which refuses it.
}

const res = spawnSync(process.execPath, [STUB, ...process.argv.slice(2)], { encoding: 'utf8', env, windowsHide: true });
process.stdout.write(res.stdout);
process.exitCode = res.status ?? 1;
