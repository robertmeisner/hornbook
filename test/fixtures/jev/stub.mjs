#!/usr/bin/env node
// Stub Jev launcher for tests: validates a request the way the installed launcher does, never calls a service.
// HB_JEV_STUB_ANSWER picks the answer: clean (default), needs-review, exit1, no-json, timeout, or a JSON file.
// HB_JEV_STUB_KEEP, when set, is a file the accepted request is copied to; <file>.argv.json records the arguments.
import fs from 'node:fs';
import path from 'node:path';

// `node --test` runs every .mjs under test/; with no arguments this file is not a launcher call.
if (process.argv.length <= 2) process.exit(0);

const refuse = () => {
  process.stdout.write(`${JSON.stringify({ error: 'Request failed validation or transport' })}\n`);
  process.exit(1);
};
const answer = (body, code = 0) => {
  process.stdout.write(`${JSON.stringify(body)}\n`);
  process.exit(code);
};
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v, out = []) => {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (isObject(v)) for (const x of Object.values(v)) strings(x, out);
  return out;
};

const args = process.argv.slice(2);
const route = args[0];
if (!['decide', 'decide-images'].includes(route) || args.length < 2) refuse();
const requestFile = args[1];
if (!path.isAbsolute(requestFile) || !fs.existsSync(requestFile)) refuse();
const rest = args.slice(2);
if (rest.length && !(rest.length === 1 && rest[0] === '--live')) refuse();

let request;
try { request = JSON.parse(fs.readFileSync(requestFile, 'utf8')); } catch { refuse(); }
if (!isObject(request)) refuse();
if (typeof request.model !== 'string' || !request.model.trim() || request.model !== 'jev-latest') refuse();
if (!(typeof request.state === 'string' || isObject(request.state))) refuse();
if (!isObject(request.questions) || !Object.keys(request.questions).length) refuse();

const questionStrings = [];
for (const question of Object.values(request.questions)) {
  if (!isObject(question)) refuse();
  if (!['choice', 'noul', 'score'].includes(question.type)) refuse();
  if (typeof question.instructions !== 'string' || !question.instructions.trim()) refuse();
  questionStrings.push(question.instructions);
  if (question.type === 'choice') {
    if (!isObject(question.criteria)) refuse();
    const labels = Object.keys(question.criteria);
    if (labels.length < 2 || labels.length > 255) refuse();
    if (Object.values(question.criteria).some((text) => typeof text !== 'string' || !text.trim())) refuse();
  } else if (question.type === 'noul') {
    if (question.criteria !== undefined && typeof question.criteria !== 'boolean') refuse();
  } else {
    if (!isObject(question.criteria) || Object.keys(question.criteria).length < 2 || Object.keys(question.criteria).length > 10) refuse();
  }
}

function imageSize(bytes) {
  if (bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      const size = bytes.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xc2) return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
      at += 2 + size;
    }
  }
  return null;
}

if (route === 'decide' && request.assets !== undefined) refuse();
if (route === 'decide-images' && request.assets === undefined) refuse();
if (request.assets !== undefined) {
  if (route !== 'decide-images') refuse();
  if (!isObject(request.assets) || !Object.keys(request.assets).length) refuse();
  const named = [...strings(request.state), ...questionStrings];
  for (const [id, asset] of Object.entries(request.assets)) {
    if (Buffer.byteLength(id) > 1024 || !named.some((text) => text.includes(id))) refuse();
    if (!isObject(asset)) refuse();
    if (asset.type !== undefined && asset.type !== 'image') refuse();
    if (!['png', 'jpg', 'jpeg'].includes(asset.format)) refuse();
    if (typeof asset.data_base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(asset.data_base64) || asset.data_base64.length % 4) refuse();
    const bytes = Buffer.from(asset.data_base64, 'base64');
    if (bytes.toString('base64') !== asset.data_base64) refuse();
    if (bytes.length > 16 * 1024 * 1024) refuse();
    const size = imageSize(bytes);
    if (!size) refuse();
    if (size.width < 280 || size.width > 1568 || size.height < 280 || size.height > 1568) refuse();
  }
  if (fs.statSync(requestFile).size > 32 * 1024 * 1024) refuse();
}

if (process.env.HB_JEV_STUB_KEEP) {
  fs.copyFileSync(requestFile, process.env.HB_JEV_STUB_KEEP);
  fs.writeFileSync(`${process.env.HB_JEV_STUB_KEEP}.argv.json`, `${JSON.stringify({ route, request: path.resolve(requestFile), args })}\n`);
}

const mode = process.env.HB_JEV_STUB_ANSWER ?? 'clean';
if (mode === 'exit1') refuse();
if (mode === 'interrupt') {
  // Stands in for the calling process ending during the call: the task script that asked and this process are killed.
  process.kill(process.ppid, 'SIGKILL');
  process.kill(process.pid, 'SIGKILL');
}
if (mode === 'no-json') {
  process.stdout.write('not an answer\n');
  process.exit(0);
}
if (mode === 'timeout') {
  // Stay alive until the caller's timeout kills this process.
  setInterval(() => {}, 1000);
} else {
  if (mode !== 'clean' && mode !== 'needs-review' && fs.existsSync(mode)) answer(JSON.parse(fs.readFileSync(mode, 'utf8')), Number(process.env.HB_JEV_STUB_EXIT ?? 0));
  const decisions = {};
  for (const [id, question] of Object.entries(request.questions)) {
    const value = question.type === 'choice' ? Object.keys(question.criteria)[0] : question.type === 'noul' ? true : 1;
    const status = mode === 'needs-review' ? 'needs_review' : 'selected';
    decisions[id] = { status, value, probability: 0.9, margin: 0.5 };
  }
  answer({ mode: 'live', transport: 'stub', model: process.env.HB_JEV_STUB_MODEL ?? 'jev-stub-1.0.0', jev_called: true, decisions }, mode === 'needs-review' ? 2 : 0);
}
