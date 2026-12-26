import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const guard = path.resolve(import.meta.dirname, '../components/hb-read-guard/hooks/guard.mjs');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-read-guard-'));
after(() => removeFolder(tmp));

const hook = (input, env = {}) => spawnSync(process.execPath, [guard], {
  input: JSON.stringify({ tool_input: input }),
  encoding: 'utf8',
  windowsHide: true,
  env: { ...process.env, READ_GUARD_MIN_LINES: '', ...env },
});
const file = (name, lines) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, 'x\n'.repeat(lines - 1) + 'x');
  return p;
};

test('read-guard passes unbounded reads of images, PDFs and notebooks', () => {
  for (const ext of ['png', 'jpg', 'gif', 'webp', 'pdf', 'ipynb', 'JPEG']) {
    const res = hook({ file_path: file(`media.${ext}`, 2500) });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '', ext);
  }
});

test('read-guard limits unbounded text reads at 2000 lines', () => {
  assert.equal(hook({ file_path: file('under.txt', 1999) }).stdout, '');
  const denied = JSON.parse(hook({ file_path: file('over.txt', 2001) }).stdout).hookSpecificOutput;
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /has 2001 lines \(limit 2000\)/);
  assert.match(hook({ file_path: file('shot.png.txt', 2001) }).stdout, /"deny"/);
});

test('READ_GUARD_MIN_LINES overrides the text limit', () => {
  const env = { READ_GUARD_MIN_LINES: '10' };
  assert.equal(hook({ file_path: file('ten.txt', 10) }, env).stdout, '');
  assert.match(hook({ file_path: file('eleven.txt', 11) }, env).stdout, /"deny".*limit 10\)/);
});

// DH-1350: images are judged by bytes and pixels, videos are answered with the frames command.
const root = path.resolve(import.meta.dirname, '..');
const frames = path.join(root, 'components/hb-read-guard/skills/hb-frames/frames.mjs');
const hasFfmpeg = !spawnSync('ffmpeg', ['-version'], { windowsHide: true }).error;
const noFfmpeg = hasFfmpeg ? false : 'ffmpeg is not on PATH';
// The guard and frames.mjs write their copies under os.tmpdir(); point it into this file's folder.
const mediaEnv = { TMPDIR: tmp, TMP: tmp, TEMP: tmp };
const answer = (res) => (res.stdout ? JSON.parse(res.stdout).hookSpecificOutput : null);
const lavfi = (name, source, ...args) => {
  const p = path.join(tmp, name);
  const res = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', source, ...args, p], { windowsHide: true, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  return p;
};
const size = (p) => {
  const [, w, h] = /Video:.*?, (\d+)x(\d+)/.exec(spawnSync('ffmpeg', ['-hide_banner', '-i', p], { encoding: 'utf8', windowsHide: true }).stderr);
  return [Number(w), Number(h)];
};
const assertCopy = (res, source) => {
  const out = answer(res);
  assert.equal(out?.permissionDecision, 'allow', `${source}: ${res.stdout}`);
  const copy = out.updatedInput.file_path;
  assert.notEqual(copy, source);
  assert.match(copy, /\.jpg$/);
  assert.ok(fs.existsSync(copy), copy);
  const [w, h] = size(copy);
  assert.ok(w <= 1568 && h <= 1568, `${copy} is ${w}x${h}`);
};

test('images are not judged by lines', () => {
  const newlines = Buffer.alloc(5000, '\n');
  const signatures = {
    'a.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    'b.webp': Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0x14, 0, 0]), Buffer.from('WEBP')]),
  };
  for (const [name, signature] of Object.entries(signatures)) {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, Buffer.concat([signature, newlines]));
    const res = hook({ file_path: p }, mediaEnv);
    assert.equal(res.status, 0);
    assert.doesNotMatch(res.stdout, /"deny"/, name);
  }
});

test('an image over 2000 px is downscaled', { skip: noFfmpeg }, () => {
  for (const [name, dims] of [['wide.png', '2400x1500'], ['tall.png', '1200x2600']]) {
    const p = lavfi(name, `color=c=blue:s=${dims}`, '-frames:v', '1');
    assert.ok(fs.statSync(p).size < 3.5e6);
    assertCopy(hook({ file_path: p }, mediaEnv), p);
  }
  const small = lavfi('small.png', 'color=c=blue:s=800x600', '-frames:v', '1');
  assert.equal(hook({ file_path: small }, mediaEnv).stdout, '');
});

test('an image over 3.5 MB', { skip: noFfmpeg }, () => {
  const p = lavfi('noise.png', 'nullsrc=s=1600x1000,geq=r=random(1)*255:g=random(2)*255:b=random(3)*255', '-frames:v', '1', '-compression_level', '0');
  assert.ok(fs.statSync(p).size > 3.5 * 1024 * 1024, `${fs.statSync(p).size} bytes`);
  assertCopy(hook({ file_path: p }, mediaEnv), p);
  const denied = answer(hook({ file_path: p }, { ...mediaEnv, PATH: '' }));
  assert.equal(denied?.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /ffmpeg/);
  assert.match(denied.permissionDecisionReason, /limit \d+|read limit/i);
});

test('frames from a video', { skip: noFfmpeg }, () => {
  const video = lavfi('clip.mp4', 'color=c=green:size=1280x720:rate=2', '-t', '10', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast');
  const res = spawnSync(process.execPath, [frames, video], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...mediaEnv } });
  assert.equal(res.status, 0, res.stderr);
  const paths = res.stdout.trim().split('\n');
  assert.ok(paths.length >= 2 && paths.length <= 12, `${paths.length} frames`);
  for (const p of paths) {
    assert.match(p, /\.jpg$/);
    assert.ok(fs.existsSync(p), p);
    assert.ok(size(p)[0] <= 1000, p);
  }
  const denied = answer(hook({ file_path: video }, mediaEnv));
  assert.equal(denied?.permissionDecision, 'deny');
  assert.ok(denied.permissionDecisionReason.includes('node .claude/skills/hb-read-guard/skills/hb-frames/frames.mjs'), denied.permissionDecisionReason);
  assert.match(denied.permissionDecisionReason, /read limit/i);
});
