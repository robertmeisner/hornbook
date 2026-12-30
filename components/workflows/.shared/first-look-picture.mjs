// Shows a picture file for a first look: once, in its own shape, not larger than a model sees it, and where it is transparent
// on a ground that its content stands out from.
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser, withPage } from './browser.mjs';
import { LONGEST, Missing, STILL_MS, listen, notFound, serve, still } from './first-look-page.mjs';

export const PICTURE = /\.(?:svg|png|jpe?g|webp|avif|bmp|gif)$/i;
// What every model takes as it is.
const COMMON = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const MAX_BYTES = 3.5 * 1024 * 1024;
// A drawing has no size of its own in pixels, so a small one is shown at least this long.
const DRAWING = 800;
const GROUNDS = { white: 255, dark: 40, grey: 136 };
// An SVG that gives itself no size fills the window it is opened in.
const SIZED = /<svg\b[^>]*?\s(?:viewBox\s*=|width\s*=\s*["']?[\d.]+(?![\d.%]))/i;

// Puts the picture alone at the top left corner of the page and returns its size, or null when it cannot be read. A drawing is
// opened as a document, because only then its own files and scripts load; it may not leave the page or stop it with a message.
async function place(url, drawing, size) {
  const picture = new Image();
  picture.src = url;
  try { await picture.decode(); } catch { return null; }
  const [width, height] = size ?? [picture.naturalWidth, picture.naturalHeight];
  let shown = picture;
  if (drawing) {
    shown = document.createElement('iframe');
    shown.sandbox = 'allow-scripts allow-same-origin';
    shown.src = url;
  }
  const loaded = drawing && new Promise((resolve) => { shown.onload = resolve; });
  shown.style.cssText = `position:absolute;left:0;top:0;border:0;width:${width}px;height:${height}px`;
  document.body.append(shown);
  await loaded;
  return width && height ? [width, height] : null;
}

// Whether the picture lets its ground through, and the ground on which its light and its dark parts can be seen.
async function groundFor(data) {
  const picture = new Image();
  picture.src = `data:image/png;base64,${data}`;
  await picture.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: picture.naturalWidth, height: picture.naturalHeight });
  const pen = canvas.getContext('2d');
  pen.drawImage(picture, 0, 0);
  // The last row and column can hold half a pixel of a picture made smaller.
  const { data: all } = pen.getImageData(0, 0, canvas.width - 1 || 1, canvas.height - 1 || 1);
  let clear = 0, seen = 0, light = 0, dark = 0;
  for (let i = 0; i < all.length; i += 4) {
    if (all[i + 3] < 250) clear++;
    if (all[i + 3] < 128) continue;
    const bright = 0.3 * all[i] + 0.6 * all[i + 1] + 0.1 * all[i + 2];
    seen++;
    if (bright > 180) light++; else if (bright < 80) dark++;
  }
  if (!clear) return null;
  const some = seen * 0.02;
  return light <= some ? 'white' : dark <= some ? 'dark' : 'grey';
}

// Returns { pictures, notes, notJudged } for `file`, a picture of the copy.
export async function drawPicture({ file, copy, root, seen, env, open, browserFor }) {
  const extension = path.extname(file).toLowerCase(), drawing = extension === '.svg';
  const type = fs.statSync(file).size <= MAX_BYTES && COMMON[extension];
  const asItIs = { pictures: [{ file, type, label: 'the picture' }], notes: [], notJudged: [] };
  const { binary } = browserFor();
  if (!binary) {
    if (!type) throw new Missing('no Chrome or Chromium was found on this machine to draw it with');
    return { ...asItIs, notJudged: ['fine detail and transparent places, because no Chrome or Chromium was found on this machine to look for them'] };
  }
  // The browser loads a file of this machine only into a page that comes from there too.
  const empty = 'hb-first-look.html';
  fs.writeFileSync(path.join(copy, empty), '<!doctype html>');
  const server = await serve(copy, file);
  try {
    const browser = await open(() => openBrowser(binary, { profileIn: root, prefix: 'browser-', software3d: true, env }));
    const heard = listen(browser, server.origin);
    return await withPage(browser, `${server.origin}/${empty}`, { width: 1440 }, async ({ sessionId, evaluate }) => {
      const size = drawing && !SIZED.test(fs.readFileSync(file, 'utf8')) ? [1440, 900] : null;
      const placed = await evaluate(`(${place})(${[server.url, drawing, size].map((a) => JSON.stringify(a)).join()})`);
      if (!placed) throw new Missing('the browser could not read the picture');
      const [width, height] = placed, longest = Math.max(width, height);
      const scale = Math.min(LONGEST / longest, drawing ? Math.max(1, DRAWING / longest) : 1);
      const shot = async (format, color) => {
        await browser.send('Emulation.setDefaultBackgroundColorOverride', { color }, sessionId);
        return (await browser.send('Page.captureScreenshot', { ...format, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale } }, sessionId)).data;
      };
      const { data, stood } = await still(() => shot({ format: 'png' }, { r: 0, g: 0, b: 0, a: 0 }), () => false, STILL_MS, 2);
      const ground = await evaluate(`(${groundFor})(${JSON.stringify(data)})`);
      const notes = [...(ground ? [`The picture is transparent in places, so it was shown on a ${ground} ground.`] : []), ...notFound('picture', server, heard)];
      if (type && !ground && scale === 1) return { ...asItIs, notes };
      const c = GROUNDS[ground ?? 'white'], out = path.join(seen, '1.jpg');
      fs.writeFileSync(out, Buffer.from(await shot({ format: 'jpeg', quality: 90 }, { r: c, g: c, b: c, a: 1 }), 'base64'));
      return { pictures: [{ file: out, type: 'image/jpeg', label: 'the picture' }], notes, notJudged: [
        ...(scale < 1 ? ['fine detail, because the picture was shown smaller than it is'] : []),
        ...(stood ? [] : ['movement, because a part of the picture never stood still']),
      ] };
    });
  } catch (e) {
    if (e instanceof Missing) throw e;
    throw new Missing(`the picture could not be drawn: ${e.message.split('\n')[0].replaceAll(server.origin, '')}`);
  } finally { server.close(); }
}
