import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Claude Code's own Read stops at 2000 lines and reads these types as media, not text.
const MIN_LINES = Number(process.env.READ_GUARD_MIN_LINES) || 2000;
const MEDIA = /\.(png|jpe?g|gif|webp|bmp|pdf|ipynb)$/i;
// Images are judged by bytes and pixels; a larger one is read as a JPEG copy that fits MAX_COPY.
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const VIDEO = /\.(mp4|webm|mov)$/i;
const MAX_BYTES = 3.5 * 1024 * 1024;
const MAX_SIDE = 2000;
const MAX_COPY = 1568;
const FRAMES = 'node .claude/skills/hb-read-guard/skills/hb-frames/frames.mjs';
const workflow = process.env.WORKFLOW_ID !== undefined || process.env.ARCHON_NODE_EXECUTION !== undefined;
const delegation = workflow ? '' : ' For selected files, use node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs bulk-read --question "<question>" --file <path>.';

const answer = (decision, extra) => process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, ...extra },
}));
const ffmpeg = (args) => spawnSync('ffmpeg', ['-hide_banner', '-nostdin', ...args], { encoding: 'utf8', windowsHide: true });
const fit = `scale='min(${MAX_COPY},iw)':'min(${MAX_COPY},ih)':force_original_aspect_ratio=decrease`;

function image(input) {
  const file = input.file_path;
  const bytes = statSync(file).size;
  const probe = ffmpeg(['-i', file]);
  if (probe.error) {
    if (bytes > MAX_BYTES) {
      answer('deny', {
        permissionDecisionReason: `${file} is ${(bytes / 2 ** 20).toFixed(1)} MB (read limit 3.5 MB for images) and ffmpeg is not on PATH to make a smaller copy. Install ffmpeg, or run ffmpeg -i ${file} -vf "${fit}" -q:v 6 <copy>.jpg where it is installed and Read the copy.`,
      });
    }
    return;
  }
  const [, w = 0, h = 0] = /Video:.*?, (\d+)x(\d+)/.exec(probe.stderr) ?? [];
  if (bytes <= MAX_BYTES && Math.max(w, h) <= MAX_SIDE) return;
  const dir = path.join(os.tmpdir(), 'hb-read-guard');
  const copy = path.join(dir, `${createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 32)}.jpg`);
  if (!existsSync(copy)) {
    mkdirSync(dir, { recursive: true });
    // Written beside the copy and renamed, so a parallel Read never sees a half-written file.
    const part = `${copy.slice(0, -4)}.${process.pid}.jpg`;
    if (ffmpeg(['-loglevel', 'error', '-y', '-i', file, '-frames:v', '1', '-vf', fit, '-q:v', '6', part]).status !== 0) return;
    renameSync(part, copy);
  }
  answer('allow', {
    permissionDecisionReason: `${file} is over the image read limit (3.5 MB or ${MAX_SIDE} px), so Read shows a JPEG copy of at most ${MAX_COPY} px: ${copy}`,
    updatedInput: { ...input, file_path: copy },
  });
}

// Fails open: a guard error must never stop the agent from reading.
try {
  const { tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
  if (!input.file_path) {
    // nothing to judge
  } else if (IMAGE.test(input.file_path)) {
    image(input);
  } else if (VIDEO.test(input.file_path)) {
    answer('deny', {
      permissionDecisionReason: `${input.file_path} is a video, which Read cannot show (read limit: text, images and PDFs). Turn it into still frames with ${FRAMES} ${input.file_path} [--every <seconds>] [--max <n>] and Read the JPEG paths it prints.`,
    });
  } else if (input.offset == null && input.limit == null && !MEDIA.test(input.file_path)) {
    const lines = readFileSync(input.file_path, 'utf8').split('\n').length;
    if (lines > MIN_LINES) {
      answer('deny', {
        permissionDecisionReason: `${input.file_path} has ${lines} lines (limit ${MIN_LINES}). Read a range with offset and limit or search with Grep.${delegation}`,
      });
    }
  }
} catch {}
