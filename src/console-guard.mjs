// The guard of the Archon console (DH-3110). Archon answers whatever reaches its port, also what another website open in
// the same browser sends, so hb loads this into the console it starts: a foreign request gets 403 before Archon sees it.

// Runs inside Archon's program, not in hb: it reaches Archon as text, so it uses nothing from outside its own body but
// `host`, the HOST hb gave the console, which is written into that text.
function guard(host) {
  // hb puts the guard last, and `archon serve` hands it to the server it starts, so it stays until a server listens.
  const own = (process.env.BUN_OPTIONS ?? '').split(' ').pop();
  const local = ['127.0.0.1', 'localhost', '::1'];
  const serve = Bun.serve;
  Bun.serve = (options) => {
    if (!options.fetch) return serve(options); // a server of node:http, such as the one a sign-in waits on
    // Archon drops each name in the project's .env from its environment and then listens on every address, not on hb's.
    const hostname = process.env.HOST || local.includes(options.hostname) ? options.hostname : host;
    let page = {};
    try {
      const set = process.env.WEB_UI_ORIGIN;
      const url = new URL(set.includes('://') ? set : `http://${set}`);
      if (/^https?:$/.test(url.protocol)) page = url;
    } catch { /* no address of its own */ }
    const foreign = ({ method, headers }) => {
      const asked = headers.get('host') ?? '', origin = headers.get('origin'), site = headers.get('sec-fetch-site');
      if (origin && ![page.origin, `http://${asked}`, `https://${asked}`].includes(origin)) return true;
      const opened = method === 'GET' && headers.get('sec-fetch-mode') === 'navigate' && headers.get('sec-fetch-dest') === 'document';
      if ((site === 'cross-site' || site === 'same-site') && !opened) return true;
      // A website can point a name of its own at this computer; its requests then look like the console's own. At other
      // numbers that mean this computer, such as 0.0.0.0, the browser does not say which page sends a request.
      const name = asked.replace(/:\d+$/, '').toLowerCase();
      return local.includes(hostname) && !['', '127.0.0.1', '[::1]', 'localhost', page.hostname].includes(name);
    };
    const server = serve({
      ...options,
      hostname,
      fetch(request, ...rest) {
        if (!foreign(request)) return options.fetch.call(this, request, ...rest);
        return new Response('This console answers only its own page. To open it at another address, set WEB_UI_ORIGIN to that address, such as https://console.example.org, and start it again.', { status: 403 });
      },
    });
    // The agents the console starts must not load the guard.
    const left = (process.env.BUN_OPTIONS ?? '').replace(own, '').trim();
    if (left) process.env.BUN_OPTIONS = left; else delete process.env.BUN_OPTIONS;
    return server;
  };
}

// BUN_OPTIONS with the guard after what the person set, for a console that listens on `host`. The guard is an address that
// holds its text, because Bun splits the variable at spaces and so cannot load a file whose path has one.
export const withConsoleGuard = (options, host) => [options, `--preload=data:text/javascript;base64,${Buffer.from(`(${guard})(${JSON.stringify(host || '127.0.0.1')})`).toString('base64')}`].filter(Boolean).join(' ');
