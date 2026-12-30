// Draws a page for a first look, at the width of a phone and of a desktop: the first window as a visitor meets it, then the rest
// cut into pieces that overlap, without the bars that stay in place and with every box that scrolls as high as what it holds.
// So the page scrolls in one way only, and nothing is only ever behind something. What is still in no picture is named.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openBrowser, withPage } from './browser.mjs';
import { KEY, inPage } from './first-look-in-page.mjs';

const WIDTHS = [[390, 'on a phone'], [1440, 'on a desktop']];
const MAX_PICTURES = 6;
// Two pieces share this much, so no line of text is cut in both.
const OVERLAP = 64;
// A model gets a picture whose longer side has at most about this many pixels; it would make a larger one smaller itself.
export const LONGEST = 1560;
// How long one place may take to stand still, and one on a page that already did not.
export const STILL_MS = 3000;
const RESTLESS_MS = 600;

const TYPES = { '.html': 'text/html', '.htm': 'text/html', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain',
  '.xml': 'application/xml', '.webmanifest': 'application/manifest+json' };

// Why there is nothing to show. Its message becomes the reason of a missing look.
export class Missing extends Error {}

export const inside = (folder, file) => { const to = path.relative(folder, file); return !to || (!to.startsWith('..') && !path.isAbsolute(to)); };
export const real = (file) => { try { return fs.realpathSync.native(file); } catch { return null; } };
// The real path of a file of the copy, or null: not there, a link that leads out of the copy, a file of git, or no file.
export const own = (copy, file) => {
  const found = real(file);
  return found && inside(copy, found) && !inside(path.join(copy, '.git'), found) && fs.statSync(found).isFile() ? found : null;
};

// The folder a page was made to be the root of, and the address it was given there, such as "/club" for a site built for
// https://a.example/club/. Both follow from the files the page names from the root, also by its <base>; without one the page's
// own folder counts, or the copy when the page names something above that folder.
function home(copy, page) {
  const folders = [];
  for (let folder = path.dirname(page); folders.push(folder), folder !== copy;) folder = path.dirname(folder);
  const text = /\.html?$/i.test(page) ? fs.readFileSync(page, 'utf8') : '';
  const [, base = ''] = /<base\s[^>]*?\bhref\s*=\s*["']?(\/(?:[^/"'\s>?#][^"'\s>?#]*)?)/i.exec(text) ?? [];
  const named = [...text.matchAll(/\b(?:src|href)\s*=\s*["']?([^"'\s>?#]+)/gi)].flatMap(([, at]) => {
    if (!base && !at.startsWith('/')) return [];
    try { const { host, pathname } = new URL(at, `http://site${base}`); return host === 'site' ? [decodeURIComponent(pathname)] : []; } catch { return []; }
  });
  const root = folders.find((folder) => named.some((at) => own(copy, path.join(folder, at))));
  if (root) return { folders, root, given: '' };
  for (const at of named.filter((name) => /\.\w+$/.test(name) && !/\.html?$/i.test(name))) {
    const parts = at.split('/').slice(1);
    for (let n = 1; n < parts.length; n++) for (const root of folders) if (own(copy, path.join(root, ...parts.slice(n)))) return { folders, root, given: `/${parts.slice(0, n).join('/')}` };
  }
  return { folders, root: /["'(]\.\.\//.test(text) ? copy : folders[0], given: '' };
}

// Serves the copy to the browser on this machine only. An address the root folder does not hold is also looked up in each
// folder from the page's own up to the copy. `gone` holds the addresses not found.
export async function serve(copy, page) {
  const { folders, root, given } = home(copy, page), gone = new Set();
  const server = http.createServer((request, response) => {
    let found = null;
    try {
      const asked = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const at = given && (asked === given || asked.startsWith(`${given}/`)) ? asked.slice(given.length) : asked;
      for (const folder of [root, ...folders]) found ??= own(copy, path.join(folder, at)) ?? own(copy, path.join(folder, at, 'index.html'));
    } catch { /* an address that cannot be read is not found */ }
    if (!found) {
      // A browser asks for this one by itself.
      if (request.url !== '/favicon.ico') gone.add(request.url);
      return response.writeHead(404).end();
    }
    const type = TYPES[path.extname(found).toLowerCase()] ?? 'application/octet-stream';
    response.writeHead(200, { 'content-type': /^text\/|javascript|json|xml/.test(type) ? `${type}; charset=utf-8` : type });
    fs.createReadStream(found).on('error', () => response.destroy()).pipe(response);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  // A visitor opens the folder of an index.html, and the page may go by that address.
  const address = path.relative(root, page).split(path.sep).map(encodeURIComponent).join('/').replace(/(^|\/)index\.html?$/i, '$1');
  return { origin, url: `${origin}${encodeURI(given)}/${address}`, gone, close: () => { server.close(); server.closeAllConnections(); } };
}

// Hears what the browser's one open tab does: the address it shows now and how often it went to one, the address it is on its
// way to, and the files from other addresses that did not load.
export function listen(browser, origin) {
  const asked = new Map(), failed = new Set();
  const heard = { at: null, moves: 0, next: null, failed };
  let tab;
  const lost = (id) => { const url = asked.get(id); if (/^https?:/.test(url) && !url.startsWith(`${origin}/`)) failed.add(url.replace(/[?#].*/, '')); };
  browser.on(({ method, params, sessionId }) => {
    // A message box of the page would hold every later command, so it is answered at once.
    if (method === 'Page.javascriptDialogOpening') browser.send('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {});
    else if (method === 'Target.attachedToTarget') { tab = params.targetInfo.targetId; browser.send('Network.enable', {}, params.sessionId).catch(() => {}); }
    else if (method === 'Page.frameStartedNavigating' && params.frameId === tab) heard.next = params.url;
    else if (method === 'Page.frameNavigated' && !params.frame.parentId) { heard.at = params.frame.unreachableUrl ?? params.frame.url; heard.moves++; }
    else if (method === 'Network.requestWillBeSent') asked.set(params.requestId, params.request.url);
    else if (method === 'Network.responseReceived' && params.response.status >= 400) lost(params.requestId);
    else if (method === 'Network.loadingFailed' && !params.canceled) lost(params.requestId);
  });
  return heard;
}

// Takes a picture of one place again and again until `alike` in a row are the same and nothing is on its way to an end. On a
// phone the browser draws the same letters in two ways by turns, so a picture may also be the one before the last again.
export async function still(take, moving, ms, alike) {
  const end = performance.now() + ms, before = [await take()];
  for (let same = 1; ;) {
    await delay(200);
    const now = await take();
    same = before.slice(-2).includes(now) && !(await moving()) ? same + 1 : 1;
    if (same >= alike) return { data: now, stood: true };
    if (performance.now() > end) return { data: now, stood: false };
    before.push(now);
  }
}

// The pictures of the page the tab shows at one width. `save` takes each with the words that name it.
async function piecesOf({ browser, tab: { sessionId, evaluate }, width, scale, save }) {
  const ask = (name, ...args) => evaluate(`window[${JSON.stringify(KEY)}].${name}(${args.map((a) => JSON.stringify(a)).join()})`);
  const shot = (more) => browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80, ...more }, sessionId).then(({ data }) => data);
  const leftOut = [];
  let restless = false, small = false;
  const stand = async (take, alike = 2) => {
    const { data, stood } = await still(take, () => ask('moving'), restless ? RESTLESS_MS : STILL_MS, alike);
    restless ||= !stood;
    return data;
  };
  // A page often begins its movements a moment after it has loaded.
  const first = await stand(async () => { await ask('before'); return shot(); }, 3);
  await ask('stay');
  await ask('open');
  await ask('walk');
  const uncover = async () => { let times = 0; while (await ask('uncover')) if (++times === 5) break; return times > 0; };
  await uncover();
  let y = await ask('start');
  let { width: across, height, window, across: inWindow } = await ask('size');
  // The first window showed only the left part of a wider page.
  const wide = across > inWindow + 1;
  if (wide) y = 0;
  const most = Math.max(width * 3, inWindow);
  if (across > most) {
    leftOut.push(`what lies to the right of the first ${Math.round(most)} pixels`);
    across = most;
  }
  const pieces = [], gaps = [];
  if (height > y) y = Math.max(0, y - OVERLAP);
  const factor = Math.min(1, LONGEST / (Math.max(across, window) * scale));
  small = factor * scale < 0.6;
  for (let n = 2; y < height; n++) {
    if (n === MAX_PICTURES && height - y > window) {
      // The last picture still shows the first pixels of that way.
      if (height - window - y > OVERLAP) {
        leftOut.push(`the page from ${Math.round(y + OVERLAP)} to ${Math.round(height - window)} of ${height} pixels below its top`);
        gaps.push([y, height - window]);
      }
      y = height - window;
    }
    const at = await ask('go', y);
    // What moves with the page can make it shorter here than it was at its top.
    ({ height } = await ask('size'));
    if (height <= y) break;
    const end = Math.min(height, y + window);
    // A picture of more than the window changes the page while it is taken: what fades in with the window goes out again, and a
    // background that stays in place is not there. So only a page that is wider than the window is shown that way.
    const take = async () => {
      await ask('before', y, end, across);
      return shot({ captureBeyondViewport: wide || end > at + window + 1, clip: { x: 0, y, width: across, height: end - y, scale: factor } });
    };
    let data;
    // What stays in place may come only while the page stands here.
    for (let again = 0; again < 3; again++) { await uncover(); data = await stand(take); if (!(await uncover())) break; }
    await ask('picture', y, end, across);
    const now = await ask('size'), done = end >= height;
    pieces.push([data, `pixels ${Math.round(y)} to ${Math.round(end)} of ${now.height} from the top${done && now.height <= height + 1 ? ' (the lower end)' : ''}`]);
    ({ height, window } = now);
    if (height <= end + 1) break;
    if (n === MAX_PICTURES) { leftOut.push(`what comes below ${Math.round(end)} pixels, because the page goes on while somebody scrolls it`); gaps.push([end, Infinity]); break; }
    y = end - OVERLAP;
  }
  const names = await ask('unseen', gaps);
  leftOut.push(...names.slice(0, 5), ...(names.length > 5 ? [`${names.length - 5} more parts of the page`] : []));
  save(first, pieces.length || leftOut.length ? 'the first window' : 'the whole page');
  for (const piece of pieces) save(...piece);
  return { leftOut, restless, small };
}

// The note on the files a page or a picture (`what`) asked for in vain, if there are any.
export function notFound(what, { gone }, { failed }) {
  const count = gone.size + failed.size;
  return count ? [`The ${what} asked for ${count} ${count === 1 ? 'file that was' : 'files that were'} not found${failed.size ? ` or did not load, ${failed.size} of them at other addresses` : ''}.`] : [];
}

// Draws `page`, a file of the copy, and returns { pictures, leftOut, notes, notJudged }.
export async function drawPage({ page, copy, root, seen, env, open, browserFor }) {
  const { binary } = browserFor();
  if (!binary) throw new Missing('no Chrome or Chromium was found on this machine to draw it with');
  const server = await serve(copy, page);
  const pictures = [], leftOut = [], notJudged = new Set(), sentTo = new Set();
  const named = (url) => (url.startsWith(server.origin) ? url.slice(server.origin.length) : url);
  let heard;
  try {
    // Without a graphics card the browser draws 3D on the processor, as it would for a visitor.
    const browser = await open(() => openBrowser(binary, { profileIn: root, prefix: 'browser-', software3d: true, env }));
    heard = listen(browser, server.origin);
    for (const [width, where] of WIDTHS) {
      const scale = width <= 480 ? 1.5 : 1;
      // A page that sends its visitors on is left for the one it sends them to.
      for (let url = server.url, times = 0; ; times++) {
        const taken = [];
        heard.moves = 0;
        let begun = 1;
        const sent = () => heard.moves > begun;
        const save = (data, what) => {
          const file = path.join(seen, `${pictures.length + taken.length + 1}.jpg`);
          fs.writeFileSync(file, Buffer.from(data, 'base64'));
          taken.push({ file, type: 'image/jpeg', label: `the page ${where}, ${width} pixels wide: ${what}` });
        };
        try {
          const got = await withPage(browser, url, { width, scale, preload: `(${inPage})(${JSON.stringify(KEY)})` }, (tab) => {
            begun = heard.moves;
            return piecesOf({ browser, tab, width, scale, save });
          });
          if (sent()) throw new Error('the page sent its visitors on');
          if (times || begun > 1) {
            if (server.gone.has(named(heard.at))) throw new Missing(`the page sends its visitors on to ${named(heard.at)}, which is not in the reviewed commit`);
            sentTo.add(named(heard.at));
          }
          pictures.push(...taken);
          leftOut.push(...got.leftOut.map((part) => `${where}, ${part}`));
          if (got.restless) notJudged.add('movement, because a part of the page never stood still');
          if (got.small) notJudged.add('fine detail, because the page was shown smaller than it is');
          break;
        } catch (e) {
          if (e instanceof Missing) throw e;
          if (times && /net::/.test(e.message)) throw new Missing(`the page sends its visitors on to ${named(url)}, which did not load`);
          // The browser ends a command a moment before it says that the page went elsewhere.
          const leaving = /navigated|context/i.test(e.message);
          if (!sent() && !leaving) throw e;
          if (times === 3) throw new Missing('the page sends its visitors on again and again');
          url = leaving ? heard.next : heard.at;
        }
      }
    }
  } catch (e) {
    if (e instanceof Missing) throw e;
    throw new Missing(`the page could not be drawn: ${e.message.split('\n')[0]}`);
  } finally { server.close(); }
  return { pictures, leftOut, notJudged: [...notJudged], notes: [
    ...[...sentTo].map((at) => `The page sent its visitors on to ${at}.`),
    ...notFound('page', server, heard),
  ] };
}
