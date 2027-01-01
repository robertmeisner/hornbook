#!/usr/bin/env node
// Turns a video (or an animated GIF) into a few still JPEG frames an agent can Read, and prints their paths.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const WIDTH = 1000;
const usage = 'usage: frames.mjs <video> [--every <seconds>] [--max <n>]';
const fail = (message, code = 1) => {
  process.stderr.write(`frames.mjs: ${message}\n`);
  process.exit(code);
};

let values, positionals;
try {
  ({ values, positionals } = parseArgs({ allowPositionals: true, options: { every: { type: 'string' }, max: { type: 'string' } } }));
} catch (err) {
  fail(`${err.message}\n${usage}`, 2);
}
const [video] = positionals;
if (!video || positionals.length > 1) fail(usage, 2);
const max = values.max === undefined ? 12 : Number(values.max);
const every = values.every === undefined ? undefined : Number(values.every);
if (!Number.isInteger(max) || max < 1) fail(`--max must be a whole number of at least 1\n${usage}`, 2);
if (every !== undefined && !(every > 0)) fail(`--every must be a number of seconds above 0\n${usage}`, 2);
try {
  if (!statSync(video).isFile()) fail(`${video} is not a file`);
} catch {
  fail(`${video} does not exist`);
}

const ffmpeg = (args) => spawnSync('ffmpeg', ['-hide_banner', '-nostdin', ...args], { encoding: 'utf8', windowsHide: true });
const probe = ffmpeg(['-i', video]);
if (probe.error) fail('ffmpeg is not on PATH; install ffmpeg to turn a video into frames.');
const [, hh, mm, ss] = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(probe.stderr) ?? [];
const duration = hh === undefined ? 0 : Number(hh) * 3600 + Number(mm) * 60 + Number(ss);
// Spread at most `max` frames over the whole video; without a length (a still image) take frames as they come.
const interval = every ?? (duration > 0 ? duration / max : undefined);

const hash = createHash('sha256');
for await (const chunk of createReadStream(video)) hash.update(chunk);
const dir = path.join(os.tmpdir(), 'hb-frames', hash.digest('hex').slice(0, 32));
mkdirSync(dir, { recursive: true });
const ours = (name) => /^frame-\d+\.jpg$/.test(name);
for (const name of readdirSync(dir).filter(ours)) rmSync(path.join(dir, name));

const scale = `scale='min(${WIDTH},iw)':'min(${WIDTH},ih)':force_original_aspect_ratio=decrease`;
const filter = interval ? `fps=1/${interval},${scale}` : scale;
const run = ffmpeg(['-loglevel', 'error', '-y', '-i', video, '-an', '-vf', filter, '-frames:v', String(max), '-q:v', '6', path.join(dir, 'frame-%02d.jpg')]);
if (run.status !== 0) fail(`ffmpeg could not read ${video}: ${run.stderr.trim().split('\n').pop()}`);
const frames = readdirSync(dir).filter(ours).sort().map((name) => path.join(dir, name));
if (!frames.length) fail(`ffmpeg wrote no frames for ${video}`);
process.stdout.write(`${frames.join('\n')}\n`);
