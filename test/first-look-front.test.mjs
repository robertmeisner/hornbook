// DH-3123: what lies in front of a page, such as an order form in a dialog, is shown to its end before it is taken away, and the
// page comes first. Each page holds strips of one colour, 100 pixels high, and the test asks which are whole in one picture.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { lookAt, noBrowser } from './first-look-kit.mjs';

const RGB = { green: '0,255,0', blue: '0,0,255' };
const strip = (color, at, id = '') => `<div id="${id}" style="position:absolute;left:0;width:100%;top:${at};height:100px;background:rgb(${RGB[color]})"></div>`;
const page = (body, style = '') => `<!doctype html><meta name="viewport" content="width=device-width"><style>body { margin: 0; position: relative } ${style}</style>${body}`;
const native = (inside) => `<dialog style="width:80%;height:80vh;overflow-y:auto;padding:0;border:0">${inside}</dialog><script>document.querySelector('dialog').showModal()</script>`;
const overlay = (inside) => `<div style="position:fixed;inset:0;background:rgba(0,0,0,0.6)"><div style="margin:5vh auto;width:80%;height:80vh;overflow-y:auto;background:white">${inside}</div></div>`;
const both = ['phone', 'desktop'];

const form = `<div style="height:1960px;position:relative">Your order${strip('green', '1000px')}${strip('blue', '1840px')}</div>`;
const fronts = {
  'a native dialog': `<p>Shop</p>${native(form)}`,
  'an overlay': `<p>Shop</p>${overlay(form)}`,
  'a sheet at the lower edge': `<p>Shop</p><p style="margin-top:60vh">Below</p><div style="position:fixed;left:0;right:0;bottom:0;height:70vh;overflow-y:auto;background:white">${form}</div>`,
};
// Far longer than the pictures reach.
const cookies = 'We use cookies<div style="height:700vh"></div>';
const long = {
  'a native dialog over an application whose large box needs the pictures': page(`<div style="height:100vh;overflow-y:auto;position:relative"><div style="height:400vh;position:relative">Orders${strip('green', '200vh')}${strip('blue', 'calc(400vh - 100px)')}</div></div>${native(cookies)}`),
  'an overlay over a page it locked': page(`<div style="height:380vh">The shop</div>${strip('green', '200vh')}${strip('blue', 'calc(380vh - 100px)')}${overlay(cookies)}`, 'body { overflow: hidden }'),
};

describe('what lies in front of a page', { concurrency: 2, skip: noBrowser }, () => {
  for (const [name, body] of Object.entries(fronts)) test(`${name} that scrolls is shown to its end`, async () => {
    const { whole, answer } = await lookAt({ 'a.html': page(body) }, 'a.html');
    for (const where of both) assert.deepEqual(whole(where), ['blue', 'green'], where);
    assert.doesNotMatch(answer, /^Left out/m);
  });

  for (const [name, html] of Object.entries(long)) test(`the page comes first: ${name}`, async () => {
    const { whole, answer } = await lookAt({ 'a.html': html }, 'a.html');
    for (const where of both) {
      assert.deepEqual(whole(where), ['blue', 'green'], where);
      assert.match(answer, new RegExp(`^Left out: on a ${where}, .*We use cookies`, 'm'));
    }
  });

  test('a section that stays over the whole window for a while keeps its place above a header that was shown', async () => {
    // The strip is there only while the section stays, so a picture of the section after it was let go does not show it.
    const { whole } = await lookAt({ 'a.html': page(`<header style="position:sticky;top:0;height:60px">The club</header><div style="height:120vh">Start</div>
      <div id="room" style="height:200vh"><section id="pin" style="height:100vh;width:100%;background:white;position:relative;z-index:2">${strip('green', 'calc(100vh - 120px)', 'mark')}</section></div><div style="height:50vh">End</div>
      <script>
        const place = () => { const r = room.getBoundingClientRect(), on = r.top <= 0 && r.bottom >= innerHeight; pin.style.position = on ? 'fixed' : 'relative'; pin.style.top = 0; mark.style.visibility = on ? '' : 'hidden'; };
        place(); addEventListener('scroll', place);
      </script>`) }, 'a.html');
    for (const where of both) assert.deepEqual(whole(where), ['green'], where);
  });

  test('a cover over words that stay in place is taken away when nobody has seen them', async () => {
    const { whole } = await lookAt({ 'a.html': page(`<div style="position:fixed;top:0;width:100%;height:500px"><p>Closed today</p>${strip('green', '300px')}</div>
      <div style="position:fixed;inset:0;background:black;color:white">Welcome</div>`) }, 'a.html');
    for (const where of both) assert.deepEqual(whole(where), ['green'], where);
  });
});
