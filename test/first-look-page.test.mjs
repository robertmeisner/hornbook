// DH-3098: what a visitor can see of a page is in the pictures a first look gets of it, or it is named as left out. Each page here
// holds strips of one colour, 100 pixels high, at the places a way to draw pages loses, and the test asks which strips are whole.
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, test } from 'node:test';
import { KEY } from '../components/workflows/.shared/first-look-in-page.mjs';
import { lookAt, noBrowser } from './first-look-kit.mjs';

const RGB = { red: '255,0,0', green: '0,255,0', blue: '0,0,255', magenta: '255,0,255', yellow: '255,255,0', cyan: '0,255,255' };
const strip = (color, at, style = '') => `<div style="position:absolute;left:0;width:100%;top:${at};height:100px;background:rgb(${RGB[color]});${style}"></div>`;
const page = (body, style = '') => `<!doctype html><meta name="viewport" content="width=device-width"><style>body { margin: 0; position: relative } ${style}</style>${body}`;
const both = ['phone', 'desktop'];
// A look mostly waits until a page stands still, so two run beside each other.
const cases = [];
const drawn = (name, run) => cases.push([name, run]);

// A part without height that cuts off what it holds is closed, but not what is placed on its own in it: two cases have such a box.
drawn('a page wider than the phone is shown in its whole width, and a box that scrolls sideways is named', async () => {
  // A phone shows such a page at three quarters of its size, so its window holds more of the page than the phone is high.
  const { whole, answer } = await lookAt({ 'a.html': page(`<table style="width:520px;height:2600px"><tr><td>Prices</table>
    ${strip('green', '820px')}${strip('red', '1080px')}${strip('yellow', '2000px', 'left:430px;width:80px')}${strip('blue', '2500px')}
    <pre style="position:absolute;top:300px;margin:0;width:300px;overflow-x:auto"><span style="display:block;width:5000px">npm run tickets</span></pre>
    <div style="position:fixed;bottom:0;width:100%;height:90px;background:black"></div>`) }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where, 70), ['blue', 'green', 'red', 'yellow'], where);
  assert.match(answer, /^Left out: on a phone, the rest of a box that scrolls sideways, which begins with "npm run tickets"\.$/m);
  // With this tag the phone shows the page in its full size, and the lower part of its window, with the bar, is out of sight.
  const full = await lookAt({ 'a.html': page(`<table style="width:520px;height:1500px"><tr><td>Prices</table>${strip('green', '860px')}${strip('red', '1055px', 'height:60px')}
    <div style="overflow:hidden"><div style="position:absolute;left:400px;top:100px;width:110px;height:150px;overflow-y:auto"><div style="height:500px">Halls</div>${strip('blue', '380px')}</div></div>
    <div style="position:fixed;bottom:0;width:100%;height:60px;background:black;color:white">Take our cookies</div>`).replace('device-width', 'device-width, initial-scale=1') }, 'a.html');
  for (const where of both) assert.deepEqual(full.whole(where, 55), ['blue', 'green', 'red'], where);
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
  // The whole is a little higher than the window, so the document scrolls too. The page counts how often it is asked for the
  // places of a text with 300 lines, because a long one took all the time a look has.
  const { whole, answer } = await lookAt({ 'a.html': page(`<div style="display:flex;height:calc(100vh + 8px)">
    <nav style="overflow-y:auto;width:40%;position:relative"><div style="height:200vh;white-space:pre;font-size:4px">${'Halls\n'.repeat(300)}</div>${strip('green', 'calc(200vh - 100px)')}</nav>
    <main style="overflow-y:auto;width:60%;position:relative"><div style="height:300vh">Tickets</div>${strip('red', '120vh')}${strip('blue', 'calc(300vh - 100px)')}</main></div>
    <div style="overflow:hidden"><div style="position:fixed;top:20vh;left:20%;width:60%;height:100px;overflow:auto;background:black;color:white">House rules<div style="height:900px"></div></div></div>
    <script>
      const look = window[${JSON.stringify(KEY)}], { start, unseen } = look, { getClientRects } = Range.prototype;
      let asked = 0, most = 0;
      Range.prototype.getClientRects = function () { asked++; return getClientRects.call(this); };
      look.start = () => { asked = 0; const y = start(); most = asked; return y; };
      look.unseen = async (gaps) => { asked = 0; const names = await unseen(gaps); return [...names, \`asked \${Math.max(most, asked)} times\`]; };
    </script>`) }, 'a.html');
  for (const where of both) {
    assert.deepEqual(whole(where), ['blue', 'green', 'red'], where);
    assert.match(answer, new RegExp(`^Left out: on a ${where}, the rest of a box that scrolls by itself, which begins with "House rules"`, 'm'));
    const times = Number(new RegExp(`^Left out: on a ${where}, asked (\\d+) times`, 'm').exec(answer)[1]);
    assert.ok(times < 30, `asked ${times} times for the places of few texts`);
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

drawn('a built site gets the address it was built for, also on a page below its start page', async () => {
  const app = (home) => `document.body.innerHTML = location.pathname === '${home}' ? \`${strip('green', '50px')}\` : \`${strip('red', '50px')}\`;`;
  for (const [home, file, head] of [['/', 'index.html', '<script defer src="/assets/app.js"></script>'], ['/club/', 'index.html', '<script defer src="/club/assets/app.js"></script>'],
    ['/shop/prices/', 'prices/index.html', '<base href="/shop/"><script defer src="assets/app.js"></script>']]) {
    const { whole } = await lookAt({ [`web/dist/${file}`]: page(head), 'web/dist/assets/app.js': app(home) }, `web/dist/${file}`);
    for (const where of both) assert.deepEqual(whole(where), ['green'], `${where}, built for ${home}: ${head}`);
  }
});

drawn('what is only there while a visitor is at it is in a picture', async () => {
  // One strip fades by a script and one by how far the page is, each in and out again. The ground of a band stays in place.
  // The page is a few pixels longer than six pictures that overlap.
  const { whole, answer } = await lookAt({ 'a.html': page(`<div style="height:calc(600vh - 290px)"></div>${strip('red', '140vh', 'opacity:0')}${strip('blue', '230vh', 'animation:pass linear both;animation-timeline:view()')}
    <div style="position:absolute;top:300vh;width:100%;height:100vh;background:linear-gradient(rgb(0,255,0),rgb(0,255,0)) fixed"></div>
    <script>new IntersectionObserver(([e]) => { e.target.style.opacity = e.isIntersecting ? 1 : 0; }).observe(document.body.children[1]);</script>`,
  '@keyframes pass { from { opacity: 0 } 15% { opacity: 1 } 85% { opacity: 1 } to { opacity: 0 } }') }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'green', 'red'], where);
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('the frame of an application is opened: a part that takes the space the others leave, also beside a side bar', async () => {
  const { whole, answer } = await lookAt({ 'a.html': page(`<header style="height:60px">Box office</header><div style="flex:1;min-height:0;display:flex">
    <nav style="width:30%">Halls</nav><div style="flex:1;min-width:0;display:flex;flex-direction:column"><div style="flex:1 1 0%;overflow-y:auto;position:relative"><div style="height:260vh">Orders
      <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Orders of tonight for screen readers</span>
      <p style="width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">One line that is much longer than the place it has got here</p>
      <p style="width:120px;height:2.4em;line-height:1.2;overflow:hidden">A text of which two lines are to be seen and all the others are not, because it is clamped</p>
      <p style="height:0;overflow:hidden;margin:0">The answer is closed</p></div>
    ${strip('red', '110vh')}${strip('green', 'calc(260vh - 100px)')}</div><form style="height:100px;background:rgb(0,0,255)"></form></div></div>`,
  'body { height: 100vh; overflow: hidden; display: flex; flex-direction: column }') }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'green', 'red'], where);
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('of panes above each other and in grids nothing is squeezed, covered or drawn open, and a chart that follows its box stays as it is', async () => {
  // The first pane has no height left once the second is opened, and still nothing may lie over the row below it.
  // Two parts are closed: the last row of the grid, and a group whose list scrolls by itself.
  const pane = (color) => `<div style="flex:1;min-height:0;overflow-y:auto;position:relative;background:white"><div style="height:150vh">Prices</div>${strip(color, 'calc(150vh - 100px)')}</div>`;
  const { whole, labels, answer } = await lookAt({ 'a.html': page(`<div style="width:50%;display:flex;flex-direction:column">
    <div style="flex:1;min-height:0;display:grid;grid-template-rows:minmax(0,1fr) 150px">${pane('red')}<button>Order</button></div>${pane('green')}</div>
    <div style="width:50%;display:grid;grid-template:minmax(0,1fr) 100px 0px / 1fr 1fr"><div style="overflow-y:auto;position:relative"><div style="height:300vh">Halls</div>${strip('blue', 'calc(300vh - 100px)')}</div>
    <div id="card"><svg id="chart" width="50"></svg></div>
    <div style="grid-column:1/3;background:rgb(255,0,255)"><div style="display:grid;grid-template-rows:0fr"><div style="min-height:0;overflow:hidden"><div style="height:150px;overflow-y:auto"><p style="height:400px">Filters</p></div></div></div></div>
    <div style="grid-column:1/3;overflow:hidden"><p style="height:300px;margin:0;background:rgb(255,255,0)">Closed panel</p></div></div>
    <script>new ResizeObserver(() => chart.setAttribute('height', card.clientHeight)).observe(card);</script>`, 'body { height: 100vh; overflow: hidden; display: flex }') }, 'a.html');
  for (const [where, window] of [['phone', 844], ['desktop', 900]]) {
    assert.deepEqual(whole(where), ['blue', 'green', 'magenta', 'red'], where);
    // Two panes of one and a half windows and the row of 150 pixels between them; the other column is 50 pixels shorter.
    assert.match(labels.findLast((label) => label.includes(where)), new RegExp(` of ${3 * window + 150} from the top \\(the lower end\\)$`));
  }
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('in a grid only what is opened grows, and what comes late pushes the rows below it down', async () => {
  // Two grids, each with a box that scrolls, stand above each other: one as high as its content, one of a fixed height. The
  // second also holds a photo of 3000 pixels beside a text its row would grow with, two menus closed by their columns and a
  // wrapper that has no box of its own. The late parts come right after the boxes were opened.
  const block = (color) => `<div style="height:100px;background:rgb(${RGB[color]})"></div>`;
  const photo = (color, high) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="150" height="${high}"><rect width="150" height="${high}" fill="rgb(${RGB[color]})"/></svg>`)}`;
  const { whole, labels, answer } = await lookAt({ 'a.html': page(`<div style="display:grid;grid-template-columns:1fr 1fr"><div style="height:200px;overflow-y:auto"><div style="height:400px">Halls</div></div>
    <div id="comments">Loading</div><img id="late" style="display:block"></div>
    <div style="display:grid;height:600px;grid-template:1fr auto 100px / 1fr 0px 0px 1fr 1fr">
    <div style="display:contents;overflow:hidden"><div style="overflow-y:auto"><div style="height:800px">Prices</div>${block('blue')}</div></div>
    <div style="overflow:hidden">Help on this page<div style="width:250px;height:100%;overflow-y:auto">${'<p>Help</p>'.repeat(40)}</div></div><nav style="overflow-y:auto">${'Folders of this account '.repeat(40)}</nav>
    <img src="${photo('magenta', 3000)}" style="width:100%;height:100%;min-height:0;object-fit:cover"><div>Open daily</div>
    <div id="offline" style="grid-column:1/6"></div><div style="grid-column:1/6">${block('yellow')}</div></div>
    <script>
      const look = window[${JSON.stringify(KEY)}], { walk } = look;
      look.walk = () => { comments.innerHTML = \`<div style="height:900px">Comments</div>${block('red')}\`; offline.innerHTML = \`${block('cyan')}\`; late.src = '${photo('green', 100)}'; return walk(); };
    </script>`) }, 'a.html');
  for (const where of both) {
    assert.deepEqual(whole(where), ['blue', 'cyan', 'green', 'magenta', 'red', 'yellow'], where);
    // The late comments and the row below them; the opened box, the late line and the last row.
    assert.match(labels.findLast((label) => label.includes(where)), / of 2200 from the top \(the lower end\)$/);
  }
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('the page behind an open dialog is drawn from its top', async () => {
  // The dialog scrolls by itself on a desktop only.
  const { whole, answer } = await lookAt({ 'a.html': page(`<svg style="position:absolute;top:350px;left:0;width:100%;height:100px"><rect width="100%" height="100" fill="rgb(0,255,0)"/></svg>
    <dialog style="position:fixed;inset:0;margin:0;border:0;width:100%;height:100%;max-width:none;max-height:none;box-sizing:border-box;background:black;color:white">We use cookies<div></div></dialog>
    <script>document.querySelector('dialog').showModal();</script>`, '@media (min-width: 800px) { dialog div { height: 2000px } }') }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['green'], where);
  assert.deepEqual(answer.match(/^Left out: .*/gm), ['Left out: on a desktop, the rest of a box that scrolls by itself, which begins with "We use cookies".']);
});

drawn('a box that grows upwards when it is opened loses nothing', async () => {
  const list = (first, middle, last) => `<div style="height:220vh">Prices</div>${strip(first, '20px')}${strip(middle, '100vh')}${strip(last, 'calc(220vh - 100px)')}`;
  // A sheet at the lower edge, and beside it a card in the middle whose button lies under its list.
  const { whole } = await lookAt({ 'a.html': page(`<div style="position:absolute;bottom:0;left:0;width:40%;height:60vh;overflow-y:auto">${list('red', 'magenta', 'green')}</div>
    <div style="margin-left:50%;width:40%"><div style="max-height:50vh;overflow-y:auto;position:relative">${list('yellow', 'cyan', 'blue')}</div><button style="display:block;height:100px;width:100%;border:0;background:black"></button></div>`,
  'body { height: 100vh; overflow: hidden; display: grid; align-items: center }') }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'cyan', 'green', 'magenta', 'red', 'yellow'], where);
});

drawn('what comes into the first window after its picture was taken is in the next', async () => {
  // The look says "stay" to the page once it has that picture. Then one text comes at once, the other within the two seconds a
  // page gets for it, both also on a slow machine.
  const { whole, labels } = await lookAt({ 'a.html': page(`<p id="now">Loading…</p><p id="soon" style="position:absolute;top:400px;width:100%"></p><script>
    const look = window[${JSON.stringify(KEY)}], { stay } = look;
    look.stay = () => {
      stay();
      now.innerHTML = \`${strip('green', '80px')}Tonight in the great hall\`;
      setTimeout(() => { soon.innerHTML = \`${strip('blue', '40px')}Doors open at seven\`; }, Math.max(0, 1800 - performance.now()));
    };</script>`) }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'green'], where);
  assert.doesNotMatch(labels.join('\n'), /whole page/);
});

drawn('a part that sticks and covers nothing stays beside what goes with it', async () => {
  const { whole } = await lookAt({ 'a.html': page(`<div style="display:flex;height:400vh"><div style="width:40%">Three steps</div><div id="screen" style="position:sticky;top:20vh;width:60%;height:100px"></div></div>
    <script>const paint = () => { document.getElementById('screen').style.background = ['rgb(255,0,0)', 'rgb(0,255,0)', 'rgb(0,0,255)'][Math.min(2, Math.floor(scrollY / innerHeight + 0.5))]; }; paint(); addEventListener('scroll', paint);</script>`) }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'green', 'red'], where);
});

drawn('what no picture shows is named to the review and to the agent, and what only a click would show is not', async () => {
  // The words of a step stand in the window only for a short way, and no piece begins there; else they are faint. A line of the
  // box is gone once the box is high.
  const steps = (way) => page(`<div style="height:300vh">The way to the hall</div><p id="step" style="position:fixed;top:40vh;opacity:0.1;pointer-events:none">Second step: show the code at the door</p>
    <div id="box" style="position:absolute;top:20px;width:200px;height:60px;overflow-y:auto"><div style="height:120px">Doors</div><p id="line">Seats are not numbered</p></div>
    <iframe sandbox srcdoc="Map" style="position:absolute;top:100px;height:60px"></iframe><select size="3" style="position:absolute;top:200px">${Array.from({ length: 9 }, (_, i) => `<option>Row ${i + 1}`).join('')}</select>
    <script>new ResizeObserver(() => { if (box.clientHeight > 100) line.remove(); }).observe(box); addEventListener('scroll', () => { const at = scrollY / innerHeight; document.getElementById('step').style.opacity = ${way} ? 1 : 0.1; });</script>`);
  const { labels, answer, text } = await lookAt({ 'a.html': steps('at > 0.7 && at < 0.86') }, 'a.html');
  for (const where of both) for (const words of ['text that begins with "Second step: show the code at the door"', 'text that begins with "Seats are not numbered"', 'what a frame .* may hold beyond its edge', 'the rest of a list of choices, which begins with "Row 1'])
    assert.match(answer, new RegExp(`^Left out: on a ${where}, ${words}`, 'm'));
  assert.match(text, /^Not in the pictures.*on a phone, .*"Second step: show the code at the door".*on a desktop/m);
  assert.doesNotMatch(labels.join('\n'), /whole page/);
  const quiet = await lookAt({ 'a.html': page(`<h1>Tickets</h1><nav style="position:absolute;top:0;left:-300px;width:250px">Closed drawer</nav><ul style="opacity:0;position:absolute;top:0">Closed menu</ul>
    <details><summary>Prices</summary>Children pay half</details><div style="overflow:hidden;width:300px"><div style="display:flex;width:900px"><p style="width:300px">First slide<p style="width:300px">Second slide</div></div>
    <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Skip to the content</span>
    ${['left:-300px', 'right:-300px'].map((place) => `<div style="position:fixed;top:0;${place};width:250px;height:100vh;overflow-y:auto;background:rgb(255,0,0)"><div style="height:130vh">Closed basket</div></div>`).join('')}
    <p style="opacity:0.15">Founded in 1931</p><canvas width="300" height="100" style="background:#eee"></canvas><p style="position:absolute;bottom:20px;pointer-events:none">The hall from above</p>
    <select><option>Row 1<option>Row 2</select><iframe srcdoc="Map" height="60"></iframe>`) }, 'a.html');
  assert.deepEqual(quiet.labels.map((label) => label.replace(/.*wide: /, '')), ['the whole page', 'the whole page']);
  assert.doesNotMatch(quiet.answer, /^Left out/m);
  for (const where of both) assert.deepEqual(quiet.whole(where), [], where);
});

describe('a page in pictures', { concurrency: 2, skip: noBrowser }, () => { for (const [name, run] of cases) test(name, run); });
