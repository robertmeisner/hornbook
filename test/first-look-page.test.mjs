// DH-3098: what a visitor can see of a page is in the pictures a first look gets of it, or it is named as left out. Each page here
// holds strips of one colour, 100 pixels high, at the places a way to draw pages loses, and the test asks which strips are whole.
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, test } from 'node:test';
import { lookAt, noBrowser } from './first-look-kit.mjs';

const RGB = { red: '255,0,0', green: '0,255,0', blue: '0,0,255', magenta: '255,0,255', yellow: '255,255,0', cyan: '0,255,255' };
const strip = (color, at, style = '') => `<div style="position:absolute;left:0;width:100%;top:${at};height:100px;background:rgb(${RGB[color]});${style}"></div>`;
const page = (body, style = '') => `<!doctype html><meta name="viewport" content="width=device-width"><style>body { margin: 0; position: relative } ${style}</style>${body}`;
const both = ['phone', 'desktop'];
// A look mostly waits until a page stands still, so two run beside each other.
const cases = [];
const drawn = (name, run) => cases.push([name, run]);

drawn('a page wider than the phone is shown in its whole width, and a box that scrolls sideways is named', async () => {
  // A phone shows such a page at three quarters of its size, so its window holds more of the page than the phone is high.
  const { whole, answer } = await lookAt({ 'a.html': page(`<table style="width:520px;height:2600px"><tr><td>Prices</table>
    ${strip('green', '820px')}${strip('red', '1080px')}${strip('yellow', '2000px', 'left:430px;width:80px')}${strip('blue', '2500px')}
    <pre style="position:absolute;top:300px;margin:0;width:300px;overflow-x:auto"><span style="display:block;width:5000px">npm run tickets</span></pre>
    <div style="position:fixed;bottom:0;width:100%;height:90px;background:black"></div>`) }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where, 70), ['blue', 'green', 'red', 'yellow'], where);
  assert.match(answer, /^Left out: on a phone, the right part of a box that scrolls sideways, which begins with "npm run tickets"\.$/m);
  // With this tag the phone shows the page in its full size, and the lower part of its window, with the bar, is out of sight.
  const full = await lookAt({ 'a.html': page(`<table style="width:520px;height:1500px"><tr><td>Prices</table>${strip('green', '860px')}${strip('red', '1055px', 'height:60px')}
    <div style="position:fixed;bottom:0;width:100%;height:60px;background:black;color:white">Take our cookies</div>`).replace('device-width', 'device-width, initial-scale=1') }, 'a.html');
  for (const where of both) assert.deepEqual(full.whole(where, 55), ['green', 'red'], where);
  assert.match(full.answer, /^Left out: on a phone, .*"Take our cookies"/m);
});

drawn('a page whose body scrolls is shown to its end, and what the first picture cuts is whole in the next', async () => {
  const { whole, labels } = await lookAt({ 'a.html': page(`<div style="height:260vh"></div>
    ${strip('red', 'calc(100vh - 20px)', 'height:40px')}${strip('green', '150vh')}${strip('blue', 'calc(260vh - 100px)')}`, 'html, body { height: 100%; overflow-x: hidden }') }, 'a.html');
  for (const where of both) {
    assert.deepEqual([whole(where), whole(where, 38)], [['blue', 'green'], ['blue', 'green', 'red']], where);
    assert.match(labels.findLast((label) => label.includes(where)), /\(the lower end\)$/);
  }
});

drawn('panes that scroll beside each other are shown to the end of each', async () => {
  // The whole is a little higher than the window, so the document scrolls too.
  const { whole, answer } = await lookAt({ 'a.html': page(`<div style="display:flex;height:calc(100vh + 8px)">
    <nav style="overflow-y:auto;width:40%;position:relative"><div style="height:200vh">Halls</div>${strip('green', 'calc(200vh - 100px)')}</nav>
    <main style="overflow-y:auto;width:60%;position:relative"><div style="height:300vh">Tickets</div>${strip('red', '120vh')}${strip('blue', 'calc(300vh - 100px)')}</main></div>
    <div style="position:fixed;top:20vh;left:20%;width:60%;height:100px;overflow:auto;background:black;color:white">House rules<div style="height:900px"></div></div>`) }, 'a.html');
  for (const where of both) {
    assert.deepEqual(whole(where), ['blue', 'green', 'red'], where);
    assert.match(answer, new RegExp(`^Left out: on a ${where}, the rest of a box that scrolls by itself, which begins with "House rules"`, 'm'));
  }
});

drawn('what lies behind a bar of any kind is in a picture, and a bar that comes later is named', async () => {
  const { whole, answer } = await lookAt({ 'a.html': page(`<div style="height:320vh"></div>
    ${strip('magenta', '30vh')}${strip('red', 'calc(100vh - 110px)')}${strip('yellow', '150vh')}${strip('green', '210vh')}${strip('blue', 'calc(320vh - 100px)')}
    <x-banner></x-banner>
    <div style="position:fixed;inset:0;pointer-events:none;z-index:5"><div style="position:absolute;bottom:0;width:100%;height:150px;background:black"></div></div>
    <div style="position:sticky;top:0;height:0;z-index:5"><div style="height:120px;background:black"></div></div>
    <div id="moved" style="position:absolute;top:0;width:100%;height:55vh;background:black"></div>
    <div id="late" style="position:fixed;top:45vh;width:100%;height:20vh;background:black;color:white" hidden>Call the box office</div>
    <script>
      customElements.define('x-banner', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'closed' }).innerHTML = '<div style="position:fixed;z-index:9;top:0;width:100%;height:60vh;background:black"></div>'; } });
      addEventListener('scroll', () => { document.getElementById('moved').style.top = scrollY + 'px'; document.getElementById('late').hidden = scrollY < 50; });
    </script>`) }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'green', 'magenta', 'red', 'yellow'], where);
  for (const where of both) assert.match(answer, new RegExp(`^Left out: on a ${where}, .*"Call the box office"`, 'm'));
});

drawn('a page is shown once it stands still, and one that grows while it is looked at has no lower end', async () => {
  // Both strips fade in by a script, the lower one when it comes into view. The page gets longer whenever its end is near.
  const { whole, labels, answer } = await lookAt({ 'a.html': page(`<div id="feed" style="height:200vh"></div>${strip('blue', '100px', 'opacity:0')}${strip('green', '120vh', 'opacity:0')}
    <script>
      const [feed, blue, green] = document.body.children;
      const fade = (e) => { let n = 0; const timer = setInterval(() => { n += 0.1; e.style.opacity = n; if (n >= 1) clearInterval(timer); }, 100); };
      fade(blue); new IntersectionObserver(([e], me) => { if (e.isIntersecting) { me.disconnect(); fade(green); } }).observe(green);
      addEventListener('scroll', () => { if (scrollY + innerHeight * 1.5 > document.body.scrollHeight) feed.style.height = feed.offsetHeight + innerHeight + 'px'; });
    </script>`) }, 'a.html');
  for (const where of both) {
    assert.deepEqual(whole(where), ['blue', 'green'], where);
    assert.match(answer, new RegExp(`^Left out: on a ${where}, .*goes on`, 'm'));
  }
  assert.deepEqual(labels.filter((label) => /lower end/.test(label)), []);
});

drawn('a page that sends its visitors on is followed, 3D is drawn, and files elsewhere that do not load are counted', async () => {
  // Nobody listens at this address any more.
  const gone = http.createServer();
  await new Promise((resolve) => gone.listen(0, '127.0.0.1', resolve));
  const { port } = gone.address();
  await new Promise((resolve) => gone.close(resolve));
  const { whole, answer } = await lookAt({
    'index.html': '<!doctype html><meta http-equiv="refresh" content="0; url=start/"><p>One moment',
    'start/index.html': page(`${strip('green', '50px')}<canvas width="300" height="100" style="position:absolute;top:200px"></canvas><img src="/gone.png">
      <link rel="stylesheet" href="http://127.0.0.1:${port}/a.css"><script src="http://127.0.0.1:${port}/b.js"></script>
      <script>const gl = document.querySelector('canvas').getContext('webgl', { preserveDrawingBuffer: true }); gl.clearColor(1, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);</script>`),
  }, 'index.html');
  for (const where of both) assert.deepEqual(whole(where), ['green', 'magenta'], where);
  assert.match(answer, /^The page asked for 3 files that were not found or did not load, 2 of them at other addresses\.$/m);
  assert.match(answer, /^The page sent its visitors on to \/start\/\.$/m);
});

drawn('a built site gets the address it was built for, and a wide drawing is shown whole', async () => {
  const app = (home) => `document.body.innerHTML = location.pathname === '${home}' ? \`${strip('green', '50px')}\` : \`${strip('red', '50px')}\`;`;
  for (const [home, src] of [['/', '/assets/app.js'], ['/club/', '/club/assets/app.js']]) {
    const { whole } = await lookAt({ 'web/dist/index.html': page(`<script defer src="${src}"></script>`), 'web/dist/assets/app.js': app(home) }, 'web/dist/index.html');
    for (const where of both) assert.deepEqual(whole(where), ['green'], `${where}, built for ${home}`);
  }
  const { whole } = await lookAt({ 'map.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="600"><rect width="300" height="300" fill="rgb(255,0,0)"/><rect x="2700" width="300" height="300" fill="rgb(0,0,255)"/></svg>` }, 'map.svg');
  for (const where of both) assert.deepEqual(whole(where, 90), ['blue', 'red'], where);
});

describe('a page in pictures', { concurrency: 2, skip: noBrowser }, () => { for (const [name, run] of cases) test(name, run); });
