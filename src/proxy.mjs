// hb's own downloads use the proxy the environment names for https addresses, as Git does (DH-2702).
import { createRequire } from 'node:module';

// Loaded only when a proxy is named, because nearly every command loads this file (DH-2833). The whole module: an older
// Node.js lacks setGlobalProxyFromEnv, and a named import of it would stop hb at once.
const http = () => createRequire(import.meta.url)('node:http');

// Windows reads either spelling as the one variable; elsewhere the lower-case name wins, as in Git and Node.js.
const proxyVariable = () => (process.platform === 'win32' ? ['HTTPS_PROXY'] : ['https_proxy', 'HTTPS_PROXY']).find((name) => process.env[name]);

let asked = false;

// Tells Node.js about the proxy once, before the first request. An address it refuses leaves the requests direct.
function useProxy() {
  const name = proxyVariable();
  if (asked || !name || !http().setGlobalProxyFromEnv) return;
  asked = true;
  const { env } = process;
  // Git accepts an address without a scheme, Node.js does not.
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(env[name]) ? env[name] : `http://${env[name]}`;
  // Only https goes through the proxy, so requests to hb ui on this machine stay direct. Node.js reads HTTP_PROXY from
  // process.env even when it is not passed, so it is out of sight during this synchronous call.
  const hidden = ['http_proxy', 'HTTP_PROXY'].filter((key) => key in env).map((key) => [key, env[key]]);
  try {
    for (const [key] of hidden) delete env[key];
    http().setGlobalProxyFromEnv({ https_proxy: address, no_proxy: env.no_proxy || env.NO_PROXY });
  } catch { /* the request's own failure names the variable */ } finally {
    for (const [key, value] of hidden) env[key] = value;
  }
}

export function proxyFetch(url, init) {
  useProxy();
  return globalThis.fetch(url, init);
}

// Why a request failed, for its message: the deepest cause (a proxy's refusal stands there), then the proxy variable.
// The variable's value may hold a password, so it is never printed.
export function requestFailure(err) {
  let deepest = err;
  while (deepest.cause) deepest = deepest.cause;
  const cause = deepest.message || deepest.code || String(deepest);
  const name = proxyVariable();
  if (!name) return cause;
  // A Bun-compiled hb follows the proxy by itself.
  const old = !http().setGlobalProxyFromEnv && !process.versions.bun;
  return `${cause} (${name} is set; ${old
    ? `Node.js ${process.versions.node} uses that proxy only with NODE_USE_ENV_PROXY=1 in the environment, from Node.js 22.21 on`
    : 'check that this proxy is right and lets hb through'})`;
}
