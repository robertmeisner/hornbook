// Shows a picture file for a first look: in its own shape, not larger than a model sees it, and one that is transparent twice,
// on a white and on a dark ground. No choice between them is right for every word of a chart.
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser, withPage } from './browser.mjs';
import { COMMAND_MS, LONGEST, Missing, STILL_MS, listen, notFound, serve, still } from './first-look-page.mjs';

export const PICTURE = /\.(?:svg|png|jpe?g|webp|avif|bmp|gif)$/i;
// What every model takes as it is.
const COMMON = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const MAX_BYTES = 3.5 * 1024 * 1024;
// A drawing has no size of its own in pixels, so a small one is shown at least this long.
const DRAWING = 800;
const GROUNDS = { white: 255, dark: 40 };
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

// Whether the picture lets its ground through.
async function transparent(data) {
  const picture = new Image();
  picture.src = `data:image/png;base64,${data}`;
  await picture.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: picture.naturalWidth, height: picture.naturalHeight });
  const pen = canvas.getContext('2d');
  pen.drawImage(picture, 0, 0);
  // The last row and column can hold half a pixel of a picture made smaller.
  const { data: all } = pen.getImageData(0, 0, canvas.width - 1 || 1, canvas.height - 1 || 1);
  for (let i = 3; i < all.length; i += 4) if (all[i] < 250) return true;
  return false;
}

// Whether a WebP or PNG file says that it moves. Pictures taken at regular times can miss that.
function animated(file, type) {
  const bytes = fs.readFileSync(file);
  if (type === 'image/webp') return bytes.toString('latin1', 12, 16) === 'VP8X' && (bytes[20] & 2) > 0;
  return type === 'image/png' && bytes.subarray(0, bytes.indexOf('IDAT')).includes('acTL');
}

// Returns { pictures, notes, notJudged } for `file`, a picture of the copy.
export async function drawPicture({ file, copy, root, seen, env, open, browserFor }) {
  const extension = path.extname(file).toLowerCase(), drawing = extension === '.svg';
  const type = fs.statSync(file).size <= MAX_BYTES && COMMON[extension];
  const movement = 'movement, because a part of the picture never stood still', moves = animated(file, COMMON[extension]);
  const asItIs = { pictures: [{ file, type, label: 'the picture' }], notes: [], notJudged: moves ? [movement] : [] };
  const { binary } = browserFor();
  if (!binary) {
    if (!type) throw new Missing('no Chrome or Chromium was found on this machine to draw it with');
    return { ...asItIs, notJudged: [...asItIs.notJudged, 'fine detail and transparent places, because no Chrome or Chromium was found on this machine to look for them'] };
  }
  // The browser loads a file of this machine only into a page that comes from there too.
  const empty = 'hb-first-look.html';
  fs.writeFileSync(path.join(copy, empty), '<!doctype html>');
  const server = await serve(copy, file);
  try {
    const browser = await open(() => openBrowser(binary, { profileIn: root, prefix: 'browser-', commandMs: COMMAND_MS, software3d: true, env }));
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
      const clear = await evaluate(`(${transparent})(${JSON.stringify(data)})`);
      const notes = [...(clear ? ['The picture is transparent in places, so it was shown twice, on a white and on a dark ground.'] : []), ...notFound('picture', server, heard)];
      const notJudged = [
        ...(scale < 1 ? ['fine detail, because the picture was shown smaller than it is'] : []),
        ...(stood && !moves ? [] : [movement]),
      ];
      if (type && !clear && scale === 1) return { ...asItIs, notes, notJudged };
      const pictures = [];
      for (const [ground, c] of Object.entries(clear ? GROUNDS : { white: GROUNDS.white })) {
        const out = path.join(seen, `${ground}.jpg`);
        fs.writeFileSync(out, Buffer.from(await shot({ format: 'jpeg', quality: 90 }, { r: c, g: c, b: c, a: 1 }), 'base64'));
        pictures.push({ file: out, type: 'image/jpeg', label: clear ? `the ${pictures.length ? 'same ' : ''}picture, on a ${ground} ground` : 'the picture' });
      }
      return { pictures, notes, notJudged };
    });
  } catch (e) {
    if (e instanceof Missing) throw e;
    throw new Missing(`the picture could not be drawn: ${e.message.split('\n')[0].replaceAll(server.origin, '')}`);
  } finally { server.close(); }
}
