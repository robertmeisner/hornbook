// DH-1858: hb carries six colour-graded photos of its own, serves them itself and credits every photographer in Help and
// in THIRD-PARTY-NOTICES.md. One page is started for the route and read over loopback, as test/ui-not-found.test.mjs
// does; Help and the notices are rendered in-process.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';
import { photoNotices } from '../src/licences.mjs';
import { HELP_VIEW } from '../src/ui-help.mjs';
import { CREDITS } from '../src/ui-photos.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ASSETS = path.join(ROOT, 'src', 'ui-assets');
const count = (text, part) => text.split(part).length - 1;
// The six scenes, each a dark and a light file, and the photographs they were graded from: a scene's two grades may
// come from one photograph or from two.
const scenes = [...Map.groupBy(CREDITS.files, (f) => f.file.slice(0, f.file.lastIndexOf('-'))).values()];
const sources = [...Map.groupBy(CREDITS.files, (f) => f.photo).values()].map(([f]) => f);

test('hb carries six credited photos, each in a dark and a light WebP of at most 40 KB', () => {
  assert.equal(scenes.length, 6, 'six photos');
  assert.equal(CREDITS.licence, 'Unsplash License');
  assert.equal(CREDITS.licenceUrl, 'https://unsplash.com/license');
  for (const files of scenes) {
    assert.deepEqual(files.map((f) => f.file.slice(f.file.lastIndexOf('-'))).sort(), ['-dark.webp', '-light.webp'], `${files[0].file}: a dark and a light grade`);
    assert.ok(files[0].family && files.every((f) => f.family === files[0].family), `${files[0].file}: one view family for both grades`);
    for (const f of files) {
      const bytes = fs.readFileSync(path.join(ASSETS, f.file));
      assert.ok(bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP', `${f.file} is a WebP`);
      assert.ok(bytes.length <= 40 * 1024, `${f.file} weighs at most 40 KB: ${bytes.length}`);
      assert.ok(f.photographer, `${f.file} names its photographer`);
      assert.match(f.photo, /^https:\/\/unsplash\.com\//, `${f.file} links its Unsplash page`);
      assert.match(f.profile, /^https:\/\/unsplash\.com\//, `${f.file} links its photographer`);
    }
  }
  assert.equal(new Set(scenes.map(([f]) => f.family)).size, 6, 'each photo serves its own view family');
  // A photo can be graded again the same way.
  for (const mode of ['dark', 'light']) assert.match(CREDITS.recipe?.[mode]?.command ?? '', /^ffmpeg /, `the ${mode} grading recipe`);
});

test('hb ui serves each named photo as a WebP and answers any other name as missing', async (t) => {
  const out = output();
  const dir = install(snapshot('ui-photos-shop', () => setup(1)), { name: 'shop' });
  startUi(t, [dir], optionsFor(boxFor('photos'), out, { signals: new EventEmitter() }));
  const url = await pageUrl(out);
  for (const { file } of CREDITS.files) {
    const res = await fetch(new URL(`/hb-ui/photo/${file}`, url));
    assert.equal(res.status, 200, `${file} is served`);
    assert.equal(res.headers.get('content-type'), 'image/webp');
    assert.match(res.headers.get('cache-control') ?? '', /max-age=\d+/);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(fs.readFileSync(path.join(ASSETS, file))), `${file} is the bundled file`);
  }
  const head = await fetch(new URL(`/hb-ui/photo/${CREDITS.files[0].file}`, url), { method: 'HEAD' });
  assert.equal(head.status, 200, 'HEAD answers the photo');
  assert.equal(head.headers.get('content-type'), 'image/webp');
  // The folder, an unknown name, a file beside the photos and paths that climb out with encoded dots or slashes.
  for (const name of ['', 'nope.webp', 'credits.json', '..%2Fui.mjs', '%2E%2E%2Fui-photos.mjs', '..%2F..%2Fpackage.json', 'trails-dark.webp%2F']) {
    const res = await fetch(new URL(`/hb-ui/photo/${name}`, url));
    assert.equal(res.status, 404, `${name || 'the folder'} is not served`);
    await res.arrayBuffer();
  }
});

test('Help folds a Photos part that credits every photographer, links each photo once and the licence once', () => {
  const help = HELP_VIEW.route({ project: { key: 'shop' }, parts: ['p', 'shop', 'help'], named: [], views: [] });
  const fold = /<details class="more photo-credits"><summary>Photos<\/summary>([\s\S]*?)<\/details>/.exec(help)?.[1] ?? '';
  assert.ok(fold, 'Help has a closed Photos fold');
  for (const f of sources) {
    assert.ok(fold.includes(`by <a href="${f.profile}">${f.photographer}</a>`), `${f.photo}: ${f.photographer} is named and linked`);
    assert.equal(count(fold, `<a href="${f.photo}">`), 1, `${f.photo}: its page is linked once`);
  }
  assert.equal(count(help, `<a href="${CREDITS.licenceUrl}">${CREDITS.licence}</a>`), 1, 'the licence is linked once');
});

test('THIRD-PARTY-NOTICES.md credits every photo in its "Photos bundled with hb ui" section, as src/licences.mjs renders it', () => {
  const notices = fs.readFileSync(path.join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  const at = notices.indexOf('\n## Photos bundled with hb ui\n');
  assert.ok(at >= 0, 'the notices hold the photos section');
  const section = notices.slice(at + 1).split(/\n(?=## )/)[0];
  assert.equal(section.trimEnd(), photoNotices(ROOT).join('\n').trimEnd(), 'the section is what src/licences.mjs renders');
  assert.ok(section.includes(`${CREDITS.licence} (${CREDITS.licenceUrl})`), 'the section names the licence');
  for (const f of sources) assert.ok(section.includes(`photo by ${f.photographer} (${f.profile}), source ${f.photo}`), `${f.photo} is credited`);
});
