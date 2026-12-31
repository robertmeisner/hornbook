// The guard of the Archon console (DH-3110). Archon answers whatever reaches its port, also what another website open in
// the same browser sends, so hb loads this into the console it starts: a foreign request gets 403 before Archon sees it.

// The mark a refusal carries, by which hb knows a console with this very guard from one an earlier release started
// (src/ui-console.mjs). Raise it with every change of what the guard refuses or answers: hb then replaces older consoles.
// It is a whole number that only rises, so an older hb knows a higher mark as at least its own protection (DH-3126).
const MARK = '2', MARKED = 'x-hb-console-guard';

// Runs inside Archon's program, not in hb: it reaches Archon as text, so it uses nothing from outside its own body but
// what is written into that text: the HOST and the WEB_UI_ORIGIN hb gave the console, and the mark of a refusal.
function guard(host, origin, marked) {
  // hb puts the guard last, and `archon serve` hands it to the server it starts, so it stays until a server listens.
  const own = (process.env.BUN_OPTIONS ?? '').split(' ').pop();
  // A name as a browser writes it, so that 127.1, LOCALHOST and ::1 read as the addresses they are.
  const plain = (name) => { try { return new URL(`http://${/:.*:/.test(name) && name[0] !== '[' ? `[${name}]` : name}`).hostname; } catch { return name; } };
  const local = (name) => /^(localhost|\[::1\]|127(\.\d+){3})$/.test(plain(name));
  const serve = Bun.serve;
  Bun.serve = (options) => {
    if (!options.fetch) return serve(options); // a server of node:http, such as the one a sign-in waits on
    // Archon drops each name in the project's .env from its environment and then listens on every address, not on hb's.
    const hostname = process.env.HOST || local(options.hostname) ? options.hostname : host;
    let page = {};
    try {
      const set = process.env.WEB_UI_ORIGIN || origin;
      const url = new URL(set.includes('://') ? set : `http://${set}`);
      if (/^https?:$/.test(url.protocol)) page = url;
    } catch { /* no address of its own */ }
    const foreign = ({ method, headers }) => {
      const asked = headers.get('host') ?? '', from = headers.get('origin'), site = headers.get('sec-fetch-site');
      // Behind a proxy the console's own page names an address the console does not know; the browser says it is its own.
      if (site !== 'same-origin' && from && ![page.origin, `http://${asked}`, `https://${asked}`].includes(from)) return true;
      const opened = method === 'GET' && headers.get('sec-fetch-mode') === 'navigate' && headers.get('sec-fetch-dest') === 'document';
      if ((site === 'cross-site' || site === 'same-site') && !opened) return true;
      // A website can point a name of its own at this computer; its requests then look like the console's own. At other
      // numbers that mean this computer, such as 0.0.0.0, the browser does not say which page sends a request.
      const name = plain(asked.replace(/:\d+$/, ''));
      return local(hostname) && !['', '127.0.0.1', '[::1]', 'localhost', plain(hostname), page.hostname].includes(name);
    };
    const server = serve({
      ...options,
      hostname,
      fetch(request, ...rest) {
        if (!foreign(request)) return options.fetch.call(this, request, ...rest);
        return new Response('This console answers only its own page. To open it at another address, set WEB_UI_ORIGIN to that address with its scheme, such as https://console.example.org or http://desk.example.org:8080. Then end this console, which hb ui may have left running, and open it again from hb ui; it may get another port.', { status: 403, headers: marked });
      },
    });
    // The agents the console starts must not load the guard.
    const left = (process.env.BUN_OPTIONS ?? '').replace(own, '').trim();
    if (left) process.env.BUN_OPTIONS = left; else delete process.env.BUN_OPTIONS;
    return server;
  };
}

// BUN_OPTIONS with the guard after what the person set, for a console that listens on `host` and is opened at `origin`. The
// guard is an address that holds its text, because Bun splits the variable at spaces and so cannot load a file whose path
// has one.
export const withConsoleGuard = (options, host, origin) => [options, `--preload=data:text/javascript;base64,${Buffer.from(`(${guard})(...${JSON.stringify([host || '127.0.0.1', origin, { [MARKED]: MARK }])})`).toString('base64')}`].filter(Boolean).join(' ');

// What the console on `port` of `address` says about its guard: 'current' for this mark or a higher one, 'old' for any
// other answer, and null when it gives none. It is asked as another website would ask, which a guard refuses.
export async function readConsoleGuard(port, address = '127.0.0.1') {
  try {
    const res = await fetch(`http://${address}:${port}/api/health`, { headers: { origin: 'https://website.invalid' }, redirect: 'manual', signal: AbortSignal.timeout(2000) });
    await res.body?.cancel();
    const mark = res.headers.get(MARKED);
    return /^\d+$/.test(mark) && Number(mark) >= Number(MARK) ? 'current' : 'old';
  } catch { return null; }
}
