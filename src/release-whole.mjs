// Whether a release folder still holds everything the release was built with (DH-3189). A reader that finds one of its files
// absent asks this before it takes a built-in default: in an incomplete copy the absence says nothing about the project's setting.
import path from 'node:path';
import { proveRelease } from './project.mjs';
import { exists } from './util.mjs';

// The folders this command found whole. Only that answer is kept: a folder that is not whole may be put back meanwhile.
const whole = new Set();

export function isWhole(dir) {
  if (whole.has(dir)) return true;
  // A release record that is no JSON is not whole either.
  try { if (!proveRelease(dir).release) return false; } catch { return false; }
  whole.add(dir);
  return true;
}

// Asked again by the next reader: hb pump calls it in each pass, and a command before it puts the folder back.
export const forgetWhole = () => whole.clear();

// Stops where the value that `file` of release folder `dir` holds cannot be told; `why` says what is wrong with the file.
export function requireWhole(dir, file, why = 'is missing') {
  if (!isWhole(dir)) throw new Error(`release ${path.basename(dir)} is not whole: ${path.relative(dir, file).replaceAll('\\', '/')} ${why}, so hb cannot tell what the release sets and takes no default; run hb doctor, which puts the active release back or names the step`);
}

// Whether the release has `file`. False only for a whole release, which then does not set what the file holds.
export function releaseHas(dir, file) {
  if (exists(file)) return true;
  requireWhole(dir, file);
  return false;
}
