// The one throwaway remote of the tests of a project opened by its address (DH-3071), and hb ui over it; not a test file.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { advance, git, importCommits, link, makeReady, refine, setup, sharedSnapshot, task } from './backlog-helpers.mjs';
import { said } from './ui-fun-fixture.mjs';
import { boxFor, optionsFor, output, pageUrl, startUi, until } from './ui-page-helpers.mjs';

const COORD = { as: 'claude:coord' };

// A commit of `files` on the default branch, pushed.
export function onMain(project, files) {
  git(project, 'checkout', '-q', 'main');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    fs.writeFileSync(path.join(project, name), text);
  }
  git(project, 'add', ...Object.keys(files));
  git(project, 'commit', '-qm', 'documents');
  git(project, 'push', '-q', 'origin', 'main');
}

// Task DH-1 is accepted, DH-2 is its parent and DH-3 waits for it; the default branch holds two documents and code.
export const shared = () => sharedSnapshot('opened by address', () => {
  const p = setup(0), { project } = p;
  git(p.remote, 'config', 'uploadpack.allowFilter', 'true'); // as a hosted remote
  for (const [id, title, more] of [['DH-1', 'Price list', {}], ['DH-2', 'The shop', {}], ['DH-3', 'Order form', { dependencies: "['DH-1']" }]]) {
    task(project, ['new', title], COORD);
    refine(project, id, 'claude:coord', more);
  }
  link(project, 'DH-1', 'DH-2');
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(project, 'DH-1', 'DONE', { runs: false });
  onMain(project, { 'README.md': '# The shop\n\nSells tea.\n', 'docs/prices.md': '# Prices\n\nTea costs three.\n' });
  return p;
}, [import.meta.filename]);

export const addressOf = (remote) => pathToFileURL(remote).href;

// Records the end of a run in the backlog, as hb run does on whichever computer, and publishes it.
export function recordRun(project, id, { at, ...run }) {
  const REF = 'refs/remotes/origin/hb/backlog', receipt = { harness: { release: 'test', scriptHash: 'test' }, claimant: 'codex:w1', head: 'a'.repeat(40), ...run, at, task: id, type: 'run', actor: { kind: 'agent', id: 'codex:w1', host: 'test', model: 'm', session: 's' }, role: 'implementer' };
  git(project, 'fetch', '-q', 'origin');
  importCommits(project, REF, [{ files: { [`receipts/${id}/${at.replace(/[-:.]/g, '')}-run-${run.run.slice(0, 8)}.json`]: `${JSON.stringify(receipt, null, 2)}\n` } }]);
  git(project, 'push', '-q', 'origin', `${REF}:refs/heads/hb/backlog`);
}

// hb ui over these folders and addresses. `now` is a clock the test moves; `tick()` is the page's own minute. `body(path)`
// answers what the main part of a page says, once the project of that page was read.
export async function openPages(t, { projects = [], remotes = [], ...extra } = {}) {
  let ms = Date.now(), beat;
  const out = output(), signals = new EventEmitter(), wait = globalThis.setInterval;
  t.mock.method(globalThis, 'setInterval', (fn, every, ...rest) => {
    if (every !== 61000) return wait(fn, every, ...rest);
    beat = fn;
    return { unref() {} };
  });
  const run = startUi(t, projects, optionsFor(boxFor('remote'), out, { signals, extra: { remotes, now: () => new Date(ms), refreshMs: 61000, fetchNewest: undefined, ...extra } }));
  const url = await pageUrl(out);
  const get = async (at) => { const res = await fetch(new URL(at, url), { redirect: 'manual', headers: { connection: 'close' } }); return { status: res.status, location: res.headers.get('location'), html: await res.text() }; };
  const main = async (at) => /<main [^>]*>([\s\S]*?)<\/main>/.exec((await get(at)).html)[1];
  const keys = [...(await get('/hb-ui/none')).html.matchAll(/<option value="\/p\/(remote-[^/"]+)/g)].map((m) => m[1]);
  // Asks for a page again until `there` says that its whole HTML is the one waited for, and answers it.
  const sees = async (at, there, what = at) => {
    for (const end = performance.now() + 60000; performance.now() < end;) {
      const { html } = await get(at);
      if (there(html)) return html;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const read = async (at) => { await sees(at, (html) => !html.includes('start-loading')); return main(at); };
  return { url, out, get, main, sees, run, signals, keys, body: async (at) => said(await read(at)), forward: (seconds) => { ms += seconds * 1000; }, tick: () => beat(), started: () => until(() => out.said.some((l) => l.startsWith('hb: ui start reads done')), 'the start reads') };
}
