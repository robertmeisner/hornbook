// DH-2932: the picture hb took of a landing's silent check, as the page shows it. The address names only the landing; the
// file is the one its record names, shown only when it is a plain file in a run's folder of this project's own check logs
// (src/integrate.mjs writes it there beside the check's log). Any other place stays text on the landing and is not read.
import fs from 'node:fs';
import path from 'node:path';
import { isInsideDir } from './evidence.mjs';
import { quietCheckOf } from './lane.mjs';
import { statePath } from './names.mjs';
import { escapeHtml as esc } from './ui-components.mjs';
import { listArtifacts, textFile } from './ui-run-detail.mjs';
import { bareFileName } from './util.mjs';

// The silent check of a landing record, open or closed, or null.
export const landingQuiet = ({ open, lane }) => (open ? lane.quiet : quietCheckOf(lane)) ?? null;

// Where the page may read the picture: { dir, name, listed }, or null.
export function landingPicture(project, record) {
  const picture = landingQuiet(record)?.quiet?.picture;
  if (typeof picture !== 'string' || !picture.endsWith('.quiet.txt')) return null;
  try {
    const root = statePath(project.dir, 'integration', 'host-checks');
    const parts = path.relative(root, path.resolve(project.dir, picture)).split(path.sep);
    if (parts.length !== 2 || !parts.every(bareFileName)) return null;
    const dir = fs.realpathSync.native(path.join(root, parts[0])), listed = listArtifacts(dir).files.get(parts[1]);
    return isInsideDir(dir, fs.realpathSync.native(root)) && listed && !listed.problem ? { dir, name: parts[1], listed } : null;
  } catch { return null; }
}

// The page of the picture at <landing>/picture, or null (404). `back` is the landing's own address.
export function landingPictureView(project, record, back, { q, now }) {
  const found = landingPicture(project, record);
  const body = found && textFile(found.dir, [found.name], found.listed, { q, now });
  return body && `<p class="crumb"><a href="/p/${encodeURIComponent(project.key)}/workflows">Workflows</a> / <a href="${back}">Landing ${esc(record.landing)}</a> / Picture</p>
<h1>Picture of the silent check ${esc(landingQuiet(record).name)}</h1>${body}`;
}
