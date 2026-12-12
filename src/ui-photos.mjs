// DH-1858: the photos hb ui carries: six scenes, each a free Unsplash photo graded to the hb ui palette in a dark and a
// light version (src/ui-assets/, credited in credits.json, Help and THIRD-PARTY-NOTICES.md).
// The files are read once when the module loads; the page asks for them by name at /hb-ui/photo/<file>, so no request
// path is ever read from disk and nothing is fetched from the internet (DH-1017). They are read under builderRoot, as a
// Bun-compiled hb's import.meta.url points into the binary; a missing file only leaves its photo out.
import fs from 'node:fs';
import path from 'node:path';
import { builderRoot } from './identity.mjs';
import { readJson } from './util.mjs';

// The scene behind each view's title, by the view families credits.json names (all: the All projects pages); a page
// whose view is not listed shows none.
export const SCENES = {
  overview: 'figure', pipeline: 'figure',
  tasks: 'trails', decisions: 'trails',
  workflows: 'tunnel',
  docs: 'dancer', manual: 'dancer', help: 'dancer',
  metrics: 'prism', improvements: 'prism',
  setup: 'horizon', all: 'horizon',
};

const ASSETS = path.join(builderRoot, 'src', 'ui-assets');
export const CREDITS = readJson(path.join(ASSETS, 'credits.json'), { files: [] });
export const PHOTOS = new Map(CREDITS.files.flatMap(({ file }) => {
  try { return [[file, fs.readFileSync(path.join(ASSETS, path.basename(file)))]]; } catch { return []; }
}));
export const PHOTO_PATH = '/hb-ui/photo/';

// DH-1999: in Light these scenes show their dark photo turned to daylight by a filter (the classes the shell styles);
// figure and horizon keep their light grade.
const TURNED = { trails: 'turned', tunnel: 'turned tinted', dancer: 'turned', prism: 'turned' };

// The photo layer of a view: both grades, the theme style shows one; lazy, so the hidden one is never loaded.
export function viewPhoto(view) {
  const scene = SCENES[view];
  const lightFile = TURNED[scene] ? 'dark' : 'light';
  if (!scene || !PHOTOS.has(`${scene}-dark.webp`) || !PHOTOS.has(`${scene}-${lightFile}.webp`)) return '';
  const img = (mode, file, extra = '') => `<img class="photo-${mode}${extra}" src="${PHOTO_PATH}${scene}-${file}.webp" alt="" width="1600" height="560" decoding="async" loading="lazy">`;
  return `<div class="view-photo" aria-hidden="true">${img('dark', 'dark')}${img('light', lightFile, TURNED[scene] ? ` ${TURNED[scene]}` : '')}</div>`;
}
