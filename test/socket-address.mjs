// A local socket address for a test that fits the system's limit, and a listen that fails at once (DH-1944). A socket
// path under a long test root passes sun_path (108 bytes on Linux, 104 on macOS), never opens, and a test that waits for
// 'listening' then hangs to the runner's limit.
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { testRoot } from './test-root.mjs';

// macOS and the BSDs hold 104 bytes in sun_path, the closing NUL included.
export const SOCKET_PATH_MAX = 103;

// A named pipe on Windows, a name in the abstract namespace on Linux (no file, as src/detach.mjs does), else a path
// directly under the test root, so the length of dir does not count (DH-3180); one dir and name give one address.
export function socketAddress(dir, name, platform = process.platform, root = testRoot(process.env, os.homedir())) {
  const tag = `hb-test-${name}-${createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, 16)}`;
  if (platform === 'win32') return `\\\\.\\pipe\\${tag}`;
  if (platform === 'linux') return `\0${tag}`;
  const file = path.join(root, tag);
  const bytes = Buffer.byteLength(file);
  if (bytes > SOCKET_PATH_MAX) throw new Error(`socket path ${file} is ${bytes} bytes, over the system's limit of ${SOCKET_PATH_MAX}; set HB_TEST_TMP to a shorter folder`);
  return file;
}

// How an address reads in a message or in `ss` output: an abstract name shows with a leading @.
export const shownAddress = (address) => address.replace(/^\0/, '@');

// Listens on address and resolves with the server, or rejects at once with the address and the system's code.
export function listenOn(server, address) {
  return new Promise((resolve, reject) => {
    const failed = (error) => reject(new Error(`cannot listen on ${shownAddress(address)}: ${error.code ?? error.message}`, { cause: error }));
    server.once('error', failed);
    server.listen(address, () => { server.off('error', failed); resolve(server); });
  });
}
