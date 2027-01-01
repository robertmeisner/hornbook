// Takes the pictures of hb ui that the README and the website show, all in one call: node scripts/product-pictures.mjs [folder]
// The app is the real one; the project "postcard", its tasks and its runs are made up here, so no picture holds a name, a folder or
// the load of the computer that took it. It needs a headless browser, the one of the drawn tests (test/find-browser.mjs).
// Look at every picture afterwards: docs/site/README.md.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.join(import.meta.dirname, '..');
const HOUR = 3600000;
const LIMIT = 250000; // the site's limit for one file, which docs/site/check.py checks

// What a page does before its picture: open the folded entry, bring a stage of the board to the right edge, or put a step at the top.
const OPEN = "document.querySelectorAll('.decision-row details').forEach((d) => { d.open = true; })";
const stageLast = (stage) => `document.querySelector('.stage-col[data-stage=${stage}]').scrollIntoView({ inline: 'end', block: 'nearest' })`;
const stepFirst = (id) => `scrollBy(0, document.querySelector('.pf-card[data-node=${id}]').getBoundingClientRect().top - 60)`;
const stageTab = (stage) => `document.querySelector('.stage-tabs [data-stage=${stage}]').click()`;

// Each picture: the view of hb ui it shows, its address there, and for the wide window (1280 px) and the phone (390 px) its height
// and what the page does first. test/site.test.mjs compares the views with the app's own list, so a view that goes away is noticed.
export const PICTURES = [
  { name: 'live', view: 'live', address: '', wide: { height: 880 }, phone: { height: 820 } },
  { name: 'board', view: 'tasks', address: '?layout=board', wide: { height: 720, first: stageLast('IMPLEMENTING') }, phone: { height: 844, first: stageTab('IMPLEMENTING') } },
  { name: 'steps', view: 'workflows', address: '/def/hornbook-task', wide: { height: 911, first: stepFirst('verify') }, phone: { height: 904, first: stepFirst('verify') } },
  { name: 'decision', view: 'decisions', address: '', wide: { height: 640, first: OPEN }, phone: { height: 900, first: OPEN } },
];

const TASKS = [
  ['POST-1', 'Show the whole card in the gallery and on the phone', 'ACCEPTANCE'],
  ['POST-2', 'Let people download their card as a square picture', 'IMPLEMENTING', { claimant: 'claude:builder' }],
  ['POST-3', 'Send a card to several people at once', 'IMPLEMENTING', { claimant: 'claude:builder' }],
  ['POST-4', 'Pick a stamp for every card', 'REFINING'],
  ['POST-5', 'Keep a draft when the page is closed', 'READY'],
  ['POST-6', 'Leave more room under the page title', 'IDEA'],
  ['POST-7', 'Turn a photo before it goes on the card', 'READY'],
  ['POST-8', 'Remember the last address', 'VERIFY'],
  ['POST-9', 'Greet people by the time of day', 'DONE'],
];

const DECISION = {
  id: 'decision-1', fields: { title: 'Keep the whole card visible', date: '2026-12-22' },
  sections: {
    decision: 'Keep the whole card visible in every view and every file. The rule stands in hornbook.json under policy.append, so new agent sessions and the workflow steps receive it with the next release.',
    consequences: 'Some pages will show free space beside a card. A new page or file format has to fit the complete card. A session that is already open keeps its old text until it is started again.',
    context: 'Three agents each built one page from a short request. The editor shows the whole card. A gallery tile shows 68 percent of it and the phone page 32 percent. Each agent did what its request asked. Nobody had written down that a card must never be cut.',
  },
};

// The workflow that builds a task, as a release for a project on Claude holds it.
async function taskWorkflow() {
  const { expandRounds } = await import('../src/build.mjs');
  const values = { provider: 'claude', model: 'opus', effort: 'high' };
  const source = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8');
  return expandRounds(source, 'hornbook-task').replace(/\{\{(provider|model|effort)\}\}/g, (_, key) => values[key]);
}

async function postcard() {
  const { clock, project, row, serve } = await import('../test/ui-fun-fixture.mjs');
  // The page counts running times by the browser's clock, so the made-up times stand before now.
  const time = clock(Date.now() - 5 * HOUR);
  const tasks = TASKS.map((task) => row(...task));
  const p = project('postcard', time, {
    tasks, needsYou: [{ id: 'POST-1', outcome: 'Acceptance', waitsOn: 'you', person: true }],
    history: [
      ...['POST-9', 'POST-1', 'POST-8'].flatMap((task, i) => [{ task, type: 'claim', at: time.iso(180 - 90 * i) }, { task, type: 'verify', at: time.iso(120 - 90 * i) }]),
      // Six more tasks on each of the two days before, two hours each, for a forecast that fits a project at work.
      ...[1, 2].flatMap((day) => Array.from({ length: 6 }, (_, i) => ({ task: `EARLIER-${day}-${i}`, ago: 60 * (24 * day + i) })))
        .flatMap(({ task, ago }) => [{ task, type: 'claim', at: time.iso(ago + 120) }, { task, type: 'verify', at: time.iso(ago) }]),
    ],
  });
  // The day so far: three builds, one task landed and accepted, another one landed.
  p.ran(1, 'POST-9', { from: 180, ago: 125 });
  p.landed('lane-1', ['POST-9'], { ago: 60 });
  p.receipt('POST-9', 'owner-decision');
  p.ran(2, 'POST-1', { from: 90, ago: 30 });
  time.forward(3 * 3600);
  p.landed('lane-2', ['POST-1'], { ago: 40 });
  time.forward(2 * 3600);
  p.ran(3, 'POST-8', { from: 130, ago: 65 });
  // Now: two builds and one refinement.
  p.work(4, 'POST-2', { minutes: 24, steps: ['implement', 'verify', 'review-r1'] });
  p.work(5, 'POST-3', { minutes: 9 });
  p.work(6, 'POST-4', { minutes: 4, workflow: 'hornbook-groom', steps: ['draft'] });
  const AI = { binding: { provider: 'claude', model: { requested: 'opus' }, effort: 'high' } };
  ['review-r1', 'implement', 'draft'].forEach((nodeId, i) => { p.runs[i].nodes = [{ nodeId, state: 'running', execution: AI }]; });
  const workflow = path.join(p.dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.writeFileSync(workflow, await taskWorkflow());
  const ends = [];
  const page = await serve({ after: (fn) => ends.push(fn) }, time, [p], {
    pump: async () => 'Pump: running, up to 2 builds and 1 groom',
    fetchNewest: async () => ({}), // the made-up receipt stands only here; a fetch would drop it
    taskRead: async (_, [what, which]) => ({ list: { tasks }, history: { history: p.history }, decision: which === 'list' ? { decisions: [{ id: DECISION.id }] } : DECISION })[what],
  });
  return { page, end: async () => { for (const fn of ends.reverse()) await fn(); } };
}

async function take(browser, url, { width, height, first }) {
  const { withPage } = await import('../src/ui-inspect.mjs');
  const features = [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }];
  return withPage(browser, url, { width, features, preload: "localStorage.setItem('hb-theme','dark');localStorage.setItem('hb-menu','folded')" }, async ({ sessionId, evaluate }) => {
    const phone = width <= 480;
    await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 3 : 2, mobile: phone }, sessionId);
    await evaluate('new Promise((r) => setTimeout(r, 1500))');
    if (first) await evaluate(`${first}; new Promise((r) => setTimeout(r, 500))`);
    for (const quality of [90, 80, 70, 60, 50]) {
      const { data } = await browser.send('Page.captureScreenshot', { format: 'webp', quality }, sessionId);
      const picture = Buffer.from(data, 'base64');
      if (picture.length <= LIMIT) return picture;
    }
    throw new Error(`${url} at ${width} px: over ${LIMIT} bytes`);
  });
}

export async function main(out) {
  const { findBrowser } = await import('../test/find-browser.mjs');
  const { openBrowser } = await import('../test/ui-drawn-browser.mjs');
  const { binary, reason } = findBrowser();
  if (!binary) throw new Error(reason);
  const { page, end } = await postcard();
  const browser = await openBrowser(binary);
  try {
    for (const { name, view, address, wide, phone } of PICTURES) {
      const url = new URL(`/p/postcard/${view}${address}`, page.url).toString();
      for (const [file, size] of [[`${name}-dark.webp`, { width: 1280, ...wide }], [`${name}-small-dark.webp`, { width: 390, ...phone }]]) {
        const picture = await take(browser, url, size);
        fs.writeFileSync(path.join(out, file), picture);
        console.log(`${file}: ${size.width} x ${size.height}, ${Math.round(picture.length / 1000)} kB`);
      }
    }
  } finally { await browser.close(); await end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  await main(path.resolve(process.argv[2] ?? path.join(ROOT, 'site/img')));
}
