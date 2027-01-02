// DH-3098: what a visitor can see of a page is in the pictures a first look gets of it, or it is named as left out. Each page here
// holds strips of one colour, 100 pixels high, at the places a way to draw pages loses, and the test asks which strips are whole.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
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

drawn('a page that sends its visitors on is followed, 3D is drawn, and files elsewhere that do not load are counted', async (t) => {
  // Keep the port until both views finish so the page server cannot reuse it.
  // Drop each connection to make the browser report a network failure.
  const gone = net.createServer((socket) => socket.destroy());
  gone.listen(0, '127.0.0.1');
  await once(gone, 'listening');
  t.after(() => new Promise((resolve) => gone.close(resolve)));
  const { port } = gone.address();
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

drawn('panes above each other and in grids are each shown to their end, nothing is drawn open, and a chart that follows its box stays as it is', async () => {
  // Three panes that scroll are to be seen at once. Two parts are closed: the last row of the grid, and a group whose list scrolls by itself.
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
    // The page keeps the height of its window, and each pane has the height its content had.
    const named = labels.filter((label) => label.includes(where)).join('\n');
    for (const high of [1.5 * window, 3 * window]) assert.match(named, new RegExp(` of ${high} from its top \\(the lower end\\)`));
    assert.doesNotMatch(named, / from the top/);
  }
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('a grid keeps its rows while its boxes are shown to their end, and what comes late pushes the rows below it down', async () => {
  // Two grids, each with a box that scrolls, stand above each other: one as high as its content, one of a fixed height. The
  // second also holds a photo of 3000 pixels that is cut to its cell, two menus closed by their columns and a wrapper that has no
  // box of its own. The late parts come right after the first picture.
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
    // The late comments and the row below them, and the second grid, which has a height of its own.
    assert.match(labels.findLast((label) => label.includes(where) && / from the top/.test(label)), / of 1700 from the top \(the lower end\)$/);
  }
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('the page behind an open dialog is drawn from its top', async () => {
  // The dialog scrolls by itself on a desktop only.
  const { whole, answer } = await lookAt({ 'a.html': page(`<svg style="position:absolute;top:350px;left:0;width:100%;height:100px"><rect width="100%" height="100" fill="rgb(0,255,0)"/></svg>
    <dialog style="position:fixed;inset:0;margin:0;border:0;width:100%;height:100%;max-width:none;max-height:none;box-sizing:border-box;background:black;color:white">We use cookies<div></div></dialog>
    <script>document.querySelector('dialog').showModal();</script>`, '@media (min-width: 800px) { dialog div { height: 2000px } }') }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['green'], where);
  assert.doesNotMatch(answer, /^Left out/m);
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
  // The words of a step stand in the window only for a short way, and no piece begins there; else they are faint, or the page has
  // put others in their place. The end of the box is far longer than the pictures reach.
  const steps = (way) => page(`<div style="height:300vh">The way to the hall</div><p id="step" style="position:fixed;top:40vh;opacity:0.1;pointer-events:none">Second step: show the code at the door</p><p id="now" style="position:fixed;top:60vh">Start</p>
    <div style="position:absolute;top:20px;width:200px;height:60px;overflow-y:auto"><div style="height:3000px">Doors</div><p>Seats are not numbered</p></div>
    <iframe sandbox srcdoc="Map" style="position:absolute;top:100px;height:60px"></iframe><select size="3" style="position:absolute;top:200px">${Array.from({ length: 9 }, (_, i) => `<option>Row ${i + 1}`).join('')}</select>
    <script>addEventListener('scroll', () => { const at = scrollY / innerHeight; document.getElementById('step').style.opacity = ${way} ? 1 : 0.1; const words = ${way} ? 'Bring the printed ticket' : at < 0.7 ? 'Start' : 'End'; if (now.textContent !== words) now.textContent = words; });</script>`);
  const { labels, answer, text } = await lookAt({ 'a.html': steps('at > 0.7 && at < 0.86') }, 'a.html');
  for (const where of both) for (const words of ['text that begins with "Second step: show the code at the door"', '.*Bring the printed ticket', 'the rest of a box that scrolls by itself, which begins with "Doors', 'what a frame .* may hold beyond its edge', 'the rest of a list of choices, which begins with "Row 1'])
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

drawn('an ordinary page keeps its height, the ground of its words and its panels, because the page and its boxes are only scrolled', async () => {
  // Three things a way to draw pages may lose: the height where ::after changes slowly, a photo under words in the same cell (the
  // strip is cyan only on the green photo), and the content of a panel as high as its cell that changes everything slowly.
  const photo = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="rgb(0,255,0)"/></svg>')}`;
  const { whole, labels, answer } = await lookAt({ 'a.html': page(`<main style="height:1800px">
    <section class="cards">${'<a>Hall</a>'.repeat(4)}<div style="overflow-y:auto;height:100px"><p style="height:120px;margin:0">Seats</p></div></section>
    <section style="display:grid;height:300px;grid-template-columns:1fr 1fr"><img src="${photo}" style="grid-area:1/1;width:100%;height:100%;min-height:0;object-fit:cover">
      <div style="grid-area:1/1;align-self:end;height:100px;background:rgb(0,0,255);mix-blend-mode:screen"></div><div style="overflow-y:auto"><p style="height:500px;margin:0">Dates</p></div></section>
    <section style="display:grid;height:300px;grid-template-columns:1fr 1fr"><div class="panel"><div style="height:500px">Prices</div>${strip('red', '400px')}</div><div style="aspect-ratio:3/2;min-width:0">Plan</div></section>
    <div hidden="until-found"><p style="height:100px;background:rgb(255,255,0)">The closed answer</p></div></main>${strip('magenta', '1700px')}`,
  `.cards { display: grid; grid-template-columns: 1fr 1fr } .cards a::after { content: ''; display: block; height: 2px; transition: all 0.3s } .panel { position: relative; height: 100%; overflow-y: auto; transition: all 0.4s }`) }, 'a.html');
  for (const where of both) {
    assert.deepEqual(whole(where), ['cyan', 'green', 'magenta', 'red'], where);
    assert.match(labels.findLast((label) => label.includes(where) && / from the top/.test(label)), / of 1800 from the top \(the lower end\)$/);
  }
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('a chat, a side bar and a frame that open away from their beginning are shown as they open and from their beginning', async () => {
  // The chat counts its places from its end. Each strip lies at an end of its box, and the frame is asked inside its document.
  const ends = (first, last, high) => `<div style="height:${high};flex:none;position:relative">Talk${strip(first, '0px')}${strip(last, `calc(${high} - 100px)`)}</div>`;
  const { whole, seen, answer } = await lookAt({
    'a.html': page(`<div style="width:35%;overflow-y:auto;display:flex;flex-direction:column-reverse">${ends('red', 'green', '190vh')}</div>
      <nav style="width:35%;overflow-y:auto">${ends('blue', 'magenta', '190vh')}</nav><iframe src="frame.html" style="width:30%;border:0"></iframe>
      <script>document.querySelector('nav').scrollTop = 1e6;</script>`, 'body { height: 100vh; overflow: hidden; display: flex }'),
    'frame.html': page(`<div style="height:1500px">Map</div>${strip('yellow', '0px')}${strip('cyan', '1400px')}<script>onload = () => scrollTo(0, 1e6);</script>`),
  }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'cyan', 'green', 'magenta', 'red', 'yellow'], where);
  assert.deepEqual(Object.keys(seen[0].high).filter((name) => seen[0].high[name] > 140).sort(), ['cyan', 'green', 'magenta'], 'the first picture shows each as it opens');
  assert.doesNotMatch(answer, /^Left out/m);
});

drawn('below the main box the window goes on to its own end, unless the page has locked it', async () => {
  // The long list in the main box gets only the pictures that the way down does not need.
  const list = `<div style="height:100vh;overflow-y:auto;position:relative"><ul style="height:120px;overflow-y:auto;margin:0"><li style="height:4000px">Sizes</li></ul>
    <div style="height:calc(140vh - 120px)">Orders</div>${strip('red', 'calc(140vh - 100px)')}</div>`;
  const foot = `<footer style="height:200px;position:relative">Imprint${strip('green', '100px')}</footer>`;
  const { whole, answer } = await lookAt({ 'a.html': page(list + foot) }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['green', 'red'], where);
  assert.deepEqual(answer.match(/^Left out: .*/gm), both.map((where) => `Left out: on a ${where}, the rest of a box that scrolls by itself, which begins with "Sizes".`));
  const locked = await lookAt({ 'a.html': page(list + foot, 'body { height: 100vh; overflow: hidden }') }, 'a.html');
  for (const where of both) {
    assert.deepEqual(locked.whole(where), ['red'], where);
    assert.match(locked.answer, new RegExp(`^Left out: on a ${where}, what lies below the first window`, 'm'));
  }
});

drawn('a part that stays in place is taken away only when it hides something that scrolls', async () => {
  // A low header stays over the page. The contents beside it hide only what a box cuts off. The ground stays behind its cards.
  const { whole, labels, seen } = await lookAt({ 'a.html': page(`<header style="position:sticky;top:0;z-index:3;height:50px;background:rgb(255,0,0)"></header>
    <nav style="position:fixed;top:200px;left:0;width:20%;height:80px;background:rgb(0,0,255);z-index:3"></nav>
    <div style="margin-left:25%;width:70%;overflow:hidden"><p style="margin:0 0 0 -60%;height:2000px;width:150%">Cut off at its left ${'words of a long text '.repeat(200)}</p></div>
    <div style="position:relative;height:1400px"><div style="position:sticky;top:0;height:100vh;background:rgb(0,255,0)"><b>Then</b></div>
      <div style="position:absolute;top:500px;left:30%;width:40%;height:300px;background:white;z-index:1">A card</div></div>${strip('yellow', '3350px')}`) }, 'a.html');
  for (const where of both) {
    assert.ok(whole(where).includes('yellow'), where);
    const pieces = seen.filter((_, i) => labels[i].includes(where));
    assert.ok(pieces.filter(({ high }) => high.red > 40).length >= pieces.length - 1, `the header stays ${where}`);
    assert.ok(pieces.filter(({ high }) => high.blue > 75).length >= pieces.length - 1, `the contents stay ${where}`);
    assert.ok(pieces.filter(({ high }) => high.green > 400).length >= 2, `the ground stays behind the card ${where}`);
  }
});

drawn('what is left of a box and what only the wheel moves is named, and neither is called the whole page', async () => {
  // Three lists of one kind are far longer than the pictures reach, and share a line. The other page has no box that scrolls.
  const lists = await lookAt({ 'a.html': page(`${'<ul class="sizes" style="height:150px;overflow-y:auto;margin:0"><li style="height:4000px">Sizes</li></ul>'.repeat(3)}`) }, 'a.html');
  for (const where of both) assert.match(lists.answer, new RegExp(`^Left out: on a ${where}, the rest of 3 boxes that scroll by themselves, the first of which begins with "Sizes"\\.$`, 'm'));
  const wheel = await lookAt({ 'a.html': page(`<h1>One hall</h1><script>addEventListener('wheel', () => { document.body.textContent = 'The next hall'; });</script>`) }, 'a.html');
  for (const where of both) assert.match(wheel.answer, new RegExp(`^Left out: on a ${where}, .*mouse wheel`, 'm'));
  assert.doesNotMatch([...lists.labels, ...wheel.labels].join('\n'), /whole page/);
});

drawn('a page is scrolled in steps, and a consent window takes its scroll lock with it', async () => {
  // The chart counts the marks that pass the middle of the window, one after the other, as a visitor's scrolling does.
  const { whole, answer } = await lookAt({ 'a.html': page(`<div style="height:400vh">The shop</div>${[1, 2, 3, 4].map((n) => `<i style="position:absolute;top:${60 + n * 20}vh;height:19vh;width:1px"></i>`).join('')}
    <div id="chart" style="position:absolute;top:190vh;height:100px;width:100%;background:black"></div>${strip('blue', 'calc(400vh - 100px)')}
    <div style="position:fixed;inset:0;background:rgba(0,0,0,0.8);color:white;z-index:9">Do you agree?</div>
    <script>
      let next = 0; const marks = [...document.querySelectorAll('i')];
      const passed = new IntersectionObserver((all) => { for (const { target, isIntersecting } of all) if (isIntersecting && marks.indexOf(target) === next) next++; if (next === 4) chart.style.background = 'rgb(0,255,0)'; }, { rootMargin: '-49% 0px -49% 0px' });
      marks.forEach((mark) => passed.observe(mark));
    </script>`, 'body { overflow: hidden }') }, 'a.html');
  for (const where of both) assert.deepEqual(whole(where), ['blue', 'green'], where);
  assert.doesNotMatch(answer, /^Left out/m);
});

describe('a page in pictures', { concurrency: 2, skip: noBrowser }, () => { for (const [name, run] of cases) test(name, run); });
