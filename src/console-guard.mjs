// The guard of the Archon console (DH-3110). Archon answers whatever reaches its port, also what another website open in
// the same browser sends, so hb loads this into the console it starts: a foreign request gets 403 before Archon sees it.

// Runs inside Archon's program, not in hb: it reaches Archon as text, so it uses nothing from outside its own body.
function guard() {
  // hb puts the guard last, and `archon serve` hands it to the server it starts, so it stays until a server listens.
  const own = (process.env.BUN_OPTIONS ?? '').split(' ').pop();
  const serve = Bun.serve;
  Bun.serve = (options) => {
    if (!options.fetch) return serve(options); // a server of node:http, such as the one a sign-in waits on
    let page = {};
    try { page = new URL(process.env.WEB_UI_ORIGIN); } catch { /* no address of its own */ }
    const foreign = ({ method, headers }) => {
      const host = headers.get('host') ?? '', origin = headers.get('origin'), site = headers.get('sec-fetch-site');
      if (origin && origin !== page.origin && origin.replace(/^https?:\/\//, '') !== host) return true;
      const opened = method === 'GET' && headers.get('sec-fetch-mode') === 'navigate' && headers.get('sec-fetch-dest') === 'document';
      if ((site === 'cross-site' || site === 'same-site') && !opened) return true;
      // A website can point a name of its own at this computer; its requests then look like the console's own.
      const name = host.replace(/:\d+$/, '');
      return options.hostname === '127.0.0.1' && !/^([\d.]*|\[.*\]|localhost)$/i.test(name) && name !== page.hostname;
    };
    const server = serve({
      ...options,
      fetch(request, ...rest) {
        return foreign(request) ? new Response('This console answers only its own page.', { status: 403 }) : options.fetch.call(this, request, ...rest);
      },
    });
    // The agents the console starts must not load the guard.
    const left = (process.env.BUN_OPTIONS ?? '').replace(own, '').trim();
    if (left) process.env.BUN_OPTIONS = left; else delete process.env.BUN_OPTIONS;
    return server;
  };
}

// BUN_OPTIONS with the guard after what the person set. The guard is an address that holds its text, because Bun splits
// the variable at spaces and so cannot load a file whose path has one.
export const withConsoleGuard = (options) => [options, `--preload=data:text/javascript;base64,${Buffer.from(`(${guard})()`).toString('base64')}`].filter(Boolean).join(' ');
