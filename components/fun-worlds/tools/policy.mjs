// policy.mjs: what a server says beside the files of Fun mode, so that a world from a stranger can draw and do nothing else. Pure: it reads and sends nothing.
//
// The stage runs in frame.html inside <iframe sandbox="allow-scripts">, a document without an origin. So its scripts are asked for as if by a stranger and
// need an open answer (they are code, never data), and 'self' in its policy may match nothing: the policy names full addresses.
import { createHash } from 'node:crypto';

/** The import map stands in the page itself; the policy names it by its fingerprint, so that no other script in the page can run. */
const fingerprints = (html) => [...html.matchAll(/<script type="importmap">([\s\S]*?)<\/script>/g)]
  .map(([, text]) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`);

function framePolicy(html, folders) {
  return [
    "default-src 'none'", `script-src ${[...folders, ...fingerprints(html)].join(' ')}`, `img-src ${folders.join(' ')} data: blob:`,
    "style-src 'unsafe-inline'",
    "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "base-uri 'none'", "form-action 'none'",
    // A frame within the frame would have a window of its own, with the calls from browser to browser that frame.js took away. It can only be filled with
    // text that becomes a page, and that is what this forbids.
    "require-trusted-types-for 'script'", "trusted-types 'none'", 'sandbox allow-scripts',
  ].join('; ');
}

/**
 * The headers that go with the file at `path`; {} for a file that needs none.
 * path: from the root of the server, as the server has understood it (without `..`, `//` or `%2e`), because every other spelling gets no policy.
 * place.origin: 'http://127.0.0.1:4173'; place.base: the folder of these files, '/components/fun-worlds/'; place.page: the path of the page around the frame;
 * place.worlds: more folders with worlds, if there are any. html: the text of frame.html, needed for that file only.
 */
export function headersOf(path, { origin, base, page, worlds = [] }, html = '') {
  const folders = [`${base}stage/`, `${base}worlds/`, `${base}three/build/`, ...worlds];
  // The policy is not asked about a connection that a browser opens ahead of time, for a link or for an address the frame is led to. The list of connections
  // is: only the server that answered may be reached.
  if (path === `${base}frame.html`) return { 'content-security-policy': framePolicy(html, folders.map((f) => origin + f)),
    'connection-allowlist': '(response-origin)', 'x-dns-prefetch-control': 'off' };
  // whatever a world tries, its frame leads to this one page and to no other of the same server
  if (path === page) return { 'content-security-policy': `frame-src ${origin}${base}frame.html; object-src 'none'; base-uri 'none'` };
  return /\.(js|jpg|png)$/.test(path) && folders.some((f) => path.startsWith(f)) ? { 'access-control-allow-origin': '*' } : {};
}
