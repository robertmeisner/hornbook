// Featured results come only from the main checkout and a launch in this project's journal.
import { hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkoutOf } from './report.mjs';
import { mediaIcons } from './ui-media-icons.mjs';
import { runHref } from './ui-run-row.mjs';
import { escapeHtml as esc } from './ui-components.mjs';

const MEDIA_LIMIT = 32 << 20;
const formats = new Map(Object.entries({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', wav: 'audio/wav', mp3: 'audio/mpeg', mp4: 'video/mp4' }));
const segment = s => s && s.length <= 255 && !/[<>:"\\|?*\x00-\x1f\x7f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(s);
const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

// Check each component, then compare the open handle with the inspected file before reading.
function inspect(root, relative, limit) {
  let file = root;
  for (const part of relative.split('/')) {
    if (!fs.lstatSync(file).isDirectory()) throw Error();
    file = path.join(file, part);
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > limit || path.relative(root, fs.realpathSync.native(file)) !== path.normalize(relative)) throw Error();
  return { file, stat };
}

function checkHandle({ stat }, actual) {
  if (!actual.isFile() || actual.dev !== stat.dev || actual.ino !== stat.ino || actual.nlink !== 1 || actual.size !== stat.size) throw Error();
}

function manifest(root, file) {
  const entry = inspect(root, file, 128 << 10);
  const fd = fs.openSync(entry.file, flags);
  try {
    checkHandle(entry, fs.fstatSync(fd));
    const data = Buffer.alloc(entry.stat.size);
    if (fs.readSync(fd, data) !== data.length) throw Error();
    return JSON.parse(data.toString());
  } finally { fs.closeSync(fd); }
}

const protectedName = name => /^(references|refere~[0-9]+)$/i.test(name);

function selections(root, task, run, kinds) {
  if (typeof task !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(task) || !segment(task) || protectedName(run) || !/^[a-z0-9][a-z0-9-]{7,63}$/i.test(run)) return [];
  const base = `hb-deliverables/${task}/${run}`;
  let m;
  try { m = manifest(root, base + '/manifest.json'); } catch { return []; }
  if (m?.task !== task || m.run !== run || !Array.isArray(m.items) || m.items.length > 128) return [];
  const results = [];
  for (const item of m.items) {
    if (item?.source !== 'artifact' || item.status !== 'preserved' || (item.preview !== undefined && typeof item.preview !== 'boolean')) continue;
    const { path: name, location, sha256 } = item;
    if (typeof name !== 'string' || name.length > 1024 || location !== base + '/files/' + name ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) continue;
    const parts = name.split('/');
    if (parts.length > 12 || !parts.every(segment) || protectedName(parts[0])) continue;
    const mime = formats.get(path.extname(name).slice(1).toLowerCase());
    if (!mime) continue;
    kinds?.add(mime.split('/')[0]);
    if (item.preview === true) results.push({ run, name, location, sha256, mime, id: hash('sha256', name + '\0' + sha256) });
  }
  return results;
}

function summary(root, task, runs) {
  const kinds = new Set(), items = [];
  for (const id of runs) {
    items.push(...selections(root, task, id, kinds).slice(0, 128 - items.length));
  }
  return { kinds, items };
}

function taskRuns(journal) {
  const groups = new Map();
  for (const { run } of journal.verdicts.slice(0, 100)) {
    const task = journal.launches.get(run)?.task;
    if (!task) continue;
    if (!groups.has(task)) groups.set(task, new Set());
    const runs = groups.get(task);
    if (runs.size < 16) runs.add(run);
  }
  return groups;
}

// One render of one checkout. A launch binds each run id to a single task.
export function overviewMedia(project, journal) {
  const groups = taskRuns(journal), cache = new Map();
  let root;
  function run(id) {
    const task = journal.launches.get(id)?.task;
    if (!project.dir || !task) return;
    if (!cache.has(id)) {
      root ??= checkoutOf(project.dir);
      const kinds = new Set();
      selections(root, task, id, kinds);
      cache.set(id, kinds);
    }
    return cache.get(id);
  }
  function task(id) {
    const kinds = new Set();
    for (const launch of groups.get(id) ?? []) {
      for (const kind of run(launch) ?? []) kinds.add(kind);
    }
    return kinds;
  }
  return { task, run };
}

export function taskMedia(project, journal) {
  const media = new Map();
  if (!project.dir) return media;
  const groups = taskRuns(journal);
  if (groups.size) {
    const root = checkoutOf(project.dir);
    for (const [task, runs] of groups) media.set(task, summary(root, task, runs));
  }
  return media;
}

export function runMedia(project, journal, rows) {
  const media = new Map();
  const runs = new Set(rows.filter(r => !r.landing).map(r => r.run));
  if (!project.dir || !runs.size) return media;
  const root = checkoutOf(project.dir);
  for (const id of runs) media.set(id, summary(root, journal.launches.get(id)?.task, [id]));
  return media;
}

export function runResults(project, run, media) {
  const shortcut = media?.items.length
    ? ` <a class="run-results" href="${runHref(project, run)}#featured-results" title="Preview selected results" aria-label="Results preview for run ${esc(run)}"><span aria-hidden="true">★</span> Results</a>`
    : '';
  return shortcut + mediaIcons(media?.kinds);
}

function signature(b, mime) {
  const tag = (start, size) => b.toString('latin1', start, start + size);
  switch (mime) {
    case 'image/png': return tag(0, 8) === '\x89PNG\r\n\x1a\n' && tag(12, 4) === 'IHDR';
    case 'image/jpeg': return tag(0, 3) === '\xff\xd8\xff' && b.at(-2) === 255 && b.at(-1) === 217;
    case 'audio/wav': return tag(0, 4) === 'RIFF' && tag(8, 4) === 'WAVE' && b.length >= 44;
    case 'audio/mpeg': {
      let i = 0;
      if (tag(0, 3) === 'ID3') {
        if (b.length < 10 || b[3] < 2 || b[3] > 4 || b.subarray(6, 10).some(n => n > 127)) return false;
        i = 10 + b.subarray(6, 10).reduce((n, v) => n * 128 + v, 0);
      }
      return b.length >= i + 4 && b[i] === 255 && (b[i + 1] & 230) === 226 && (b[i + 1] & 24) !== 8 &&
        (b[i + 2] & 240) !== 240 && (b[i + 2] & 12) !== 12;
    }
    case 'video/mp4': return tag(4, 4) === 'ftyp' && b.readUInt32BE() >= 16 && b.readUInt32BE() <= b.length &&
      /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(tag(8, 4));
    default: return false;
  }
}

async function verified(root, item) {
  const entry = inspect(root, item.location, MEDIA_LIMIT);
  const handle = await fs.promises.open(entry.file, flags);
  try {
    checkHandle(entry, await handle.stat());
    const bytes = Buffer.alloc(entry.stat.size);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at);
      if (!bytesRead) throw Error();
      at += bytesRead;
    }
    checkHandle(entry, await handle.stat());
    if (!signature(bytes, item.mime) || hash('sha256', bytes) !== item.sha256) throw Error();
    return bytes;
  } finally { await handle.close(); }
}

function byteRange(range, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match) return null;
  const [, from, to] = match;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Number(to) : size - 1;
  if (!Number.isSafeInteger(Number(to)) || !Number.isSafeInteger(start) || start >= size || end < start) return null;
  return [start, Math.min(end, size - 1)];
}

export async function serveMedia(project, readJournal, parts, req, res, defaults) {
  const headers = { ...defaults, 'cross-origin-resource-policy': 'same-origin', 'cache-control': 'private, no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox", 'accept-ranges': 'bytes' };
  const send = (status, data = Buffer.alloc(0)) => {
    res.writeHead(status, { ...headers, 'content-length': data.length });
    res.end(req.method === 'HEAD' ? undefined : data);
  };
  const [, , , run, id] = parts;
  if (parts.length !== 5 || !project || project.error || !/^[a-f0-9]{64}$/.test(id)) return send(404);
  const root = checkoutOf(project.dir);
  const journal = readJournal(project.dir);
  const item = selections(root, journal.launches.get(run)?.task, run).find(x => x.id === id);
  if (!item) return send(404);
  let bytes;
  try { bytes = await verified(root, item); } catch { return send(404); }
  headers['content-type'] = item.mime;
  if (req.headers.range === undefined) return send(200, bytes);
  const range = byteRange(req.headers.range, bytes.length);
  if (!range) {
    headers['content-range'] = 'bytes */' + bytes.length;
    return send(416);
  }
  const [start, end] = range;
  headers['content-range'] = `bytes ${start}-${end}/${bytes.length}`;
  return send(206, bytes.subarray(start, end + 1));
}

function card(root, project, item, origins) {
  const { run, name, mime, id } = item;
  const url = `/p/${encodeURIComponent(project.key)}/media/${run}/${id}`;
  const label = esc(name);
  const kind = mime.split('/')[0];
  let length = 8;
  while (length < run.length && origins.some(other => other !== run && other.startsWith(run.slice(0, length)))) length++;
  const origin = origins.length ? `<a href="${runHref(project, run)}" title="${run}" aria-label="Run ${run}">Run ${run.slice(0, length)}</a>` : '';
  let preview;
  try {
    inspect(root, item.location, MEDIA_LIMIT);
    preview = kind === 'image' ? `<details><summary aria-label="Preview image of ${label}">Preview image</summary>
      <img hidden alt="${label}"><span role="status"></span></details>
      <a href="${url}" target="_blank" rel="noopener" aria-label="Open full image of ${label} in a new tab">Open full image ↗</a>`
      : `<${kind} controls preload="none" aria-label="${label}" src="${url}"></${kind}>`;
  } catch { preview = '<span class="muted">Unavailable</span>'; }
  return `<article><span class="media-type">${kind} · ${path.extname(name).slice(1).toUpperCase()}</span><strong>${label}</strong>${preview}${origin}</article>`;
}

// Capture non-bubbling toggles even when the task pane was imported after page load.
export const PREVIEW_SCRIPT = `document.addEventListener('toggle', ({ target: fold }) => {
  if (!fold.open || !fold.matches('#featured-results details')) return;
  const image = fold.querySelector('img');
  if (image.src) return;
  image.onload = () => { image.hidden = false; };
  image.onerror = () => { fold.querySelector('[role=status]').textContent = 'Unavailable'; };
  image.src = fold.nextElementSibling.href;
}, true);`;

// Keep players outside data-live regions. A normal refresh only replaces their siblings.
export function featured(project, journal, task, run, media) {
  if (!task || !project.dir) return '';
  const root = checkoutOf(project.dir);
  const items = run ? selections(root, task, run) : (media ?? taskMedia(project, journal)).get(task)?.items;
  if (!items?.length) return '';
  const origins = run ? [] : [...new Set(items.map(item => item.run))];
  return `<style>
#featured-results{min-width:0;overflow-wrap:anywhere}
#featured-results h2{color:var(--accent);font-size:var(--text-lg)}
#featured-results .media-type{background:var(--accent-soft);color:var(--accent);padding:3px 9px;border-radius:var(--radius-pill);font-size:var(--text-xs);font-weight:var(--weight-strong);text-transform:capitalize}
#featured-results summary{cursor:pointer;color:var(--accent);font-weight:var(--weight-strong)}
#featured-results details{width:100%}
#featured-results img{max-width:100%;max-height:18rem;margin-top:8px;border-radius:var(--radius-sm)}
#featured-results .featured-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr));gap:12px;margin-top:12px}
#featured-results article{display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-width:0;padding:12px;border:1px solid var(--glass-line);border-radius:var(--radius);background:var(--glass-2)}
#featured-results article>*{max-width:100%;min-width:0;white-space:normal}
#featured-results audio,#featured-results video{width:100%;max-height:18rem;border-radius:var(--radius)}
#featured-results a{font-size:var(--text-sm)}
</style><section class="panel" id="featured-results" aria-labelledby="featured-title"><h2 id="featured-title"><span aria-hidden="true">★ </span>Featured results <span class="muted">(${items.length})</span></h2>
<div class="featured-grid">${items.map(item => card(root, project, item, origins)).join('')}</div></section>
${run ? `<script>${PREVIEW_SCRIPT}</script>` : ''}`;
}
