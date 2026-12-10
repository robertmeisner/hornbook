// DH-1858: the photos hb ui carries: six scenes, each a free Unsplash photo graded to the hb ui palette in a dark and a
// light version (src/ui-assets/, credited in credits.json, Help and THIRD-PARTY-NOTICES.md).
// The files are read once when the module loads; the page asks for them by name at /hb-ui/photo/<file>, so no request
// path is ever read from disk and nothing is fetched from the internet (DH-1017). They are read under builderRoot, as a
// Bun-compiled hb's import.meta.url points into the binary; a missing file only leaves its photo out.
import fs from 'node:fs';
import path from 'node:path';
import { builderRoot } from './identity.mjs';
import { readJson } from './util.mjs';

const ASSETS = path.join(builderRoot, 'src', 'ui-assets');
export const CREDITS = readJson(path.join(ASSETS, 'credits.json'), { files: [] });
export const PHOTOS = new Map(CREDITS.files.flatMap(({ file }) => {
  try { return [[file, fs.readFileSync(path.join(ASSETS, path.basename(file)))]]; } catch { return []; }
}));
export const PHOTO_PATH = '/hb-ui/photo/';
