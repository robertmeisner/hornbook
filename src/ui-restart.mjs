// DH-1599: the newer-release banner's Restart dashboard button. One POST to `/hb-ui/restart`, guarded by the page's own
// Host, a loopback Origin on the page's port and the per-boot token rendered into the banner, replaces the page process
// with the same hb program on the same bound port, projects and options (process.execve: same pid, same terminal).
// Without an owned restart path the banner and the 409 answer give the exact command. src/ui.mjs stops the page and
// calls execve; this file holds the command, the guard, the execve arguments and the banner's client script.

// The banner script polls `/hb-ui/release` this many times, this often, for a new boot id before it shows the failure.
export const RESTART_POLLS = 30;
export const RESTART_POLL_MS = 2000;

export const arg = (value) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`);

// Display only. The original remote addresses belong only in the executable arguments below.
export const restartCommand = ({ named, remotes = [], port, legacyConsole }) => [
  'hb ui', ...named.map((dir) => `--project ${arg(dir)}`), ...remotes.map(() => '--remote <URL>'),
  ...(port !== 3090 ? [`--port ${port}`] : []), ...(legacyConsole ? ['--legacy-console'] : []),
].join(' ');

// Node exposes execve on Windows but throws when called. Keep injected replacements usable.
export const ownsRestart = (facts) => typeof facts?.execve === 'function'
  && ((facts.platform ?? process.platform) !== 'win32' || facts.execve !== process.execve)
  && typeof facts.execPath === 'string' && typeof facts.entry === 'string' && Array.isArray(facts.execArgv);

// execve's argument list; args[0] is the executable, as the new image reads it as its argv[0].
export const restartArgs = ({ execPath, execArgv, entry }, { named, remotes = [], port, legacyConsole }) => [
  execPath, ...execArgv, entry, 'ui', ...named.flatMap((dir) => ['--project', dir]),
  ...remotes.flatMap(address => ['--remote', address]), '--port', String(port), ...(legacyConsole ? ['--legacy-console'] : []),
];

// Whether a POST may restart: the Host was checked by the caller; the Origin is the page's loopback address and the
// token header carries this boot's token.
export function restartAllowed(headers, { port, token }) {
  const origin = String(headers.origin ?? '').toLowerCase();
  return (origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`) && headers['x-hb-restart-token'] === token;
}

const js = (value) => JSON.stringify(String(value)).replace(/</g, '\\u003c');

// The page's restart script: it listens on the page, so a banner that arrives later (DH-1988) works too. On a click of
// the Restart dashboard button it POSTs once with the token of the banner clicked, shows Restarting…, then polls
// `/hb-ui/release` until a boot id other than `boot` answers (Ready, then a reload of the same address) or RESTART_POLLS
// polls pass (failure, naming the banner's command).
export const restartScript = (boot) => `(function(){var B=${js(boot)},N=${RESTART_POLLS},MS=${RESTART_POLL_MS};
document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('#restart-button'),p=b&&b.closest('#release-banner');if(!p||b.disabled)return;
var s=document.getElementById('restart-status'),T=p.getAttribute('data-restart-token'),C=p.getAttribute('data-restart-command'),n=0;b.disabled=true;s.textContent='Restarting\\u2026';
function fail(){s.textContent='Restart failed; run: '+C;b.disabled=false}
function next(){if(n>=N)fail();else setTimeout(poll,MS)}
function poll(){n+=1;fetch('/hb-ui/release').then(function(r){return r.json()}).then(function(j){if(j&&j.boot&&j.boot!==B){s.textContent='Ready';location.reload()}else next()},next)}
fetch('/hb-ui/restart',{method:'POST',headers:{'x-hb-restart-token':T}}).then(function(r){if(r.status===202)next();else fail()},fail)});})();`;
