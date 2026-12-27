// Which browsers the drawn tests use. test/run-suite.mjs loads this file through world-tests.mjs, so it must not import temp-root.mjs,
// which loads the runner (DH-3022).
import fs from 'node:fs';
import path from 'node:path';
import * as shared from '../src/ui-inspect.mjs';

// The browser to draw with: HB_TEST_UI_BROWSER, a known name on PATH, else the newest Playwright headless shell under the
// account's home. Returns { binary } or { binary: null, reason }; a HB_TEST_UI_BROWSER that names no file throws.
export const findBrowser = (env = process.env) => shared.findBrowser({ env, variable: 'HB_TEST_UI_BROWSER', home: env.HB_TEST_REAL_HOME || env.HOME || '' });

// The browser people use, for what the headless shell lacks, such as links that open a page before anyone asks for it (DH-2899): the one findBrowser
// finds if it is no headless shell, else the newest Chromium of the Playwright cache. Returns { binary }, which is null when there is only the shell.
export function findFullBrowser(env = process.env) {
  const { binary } = findBrowser(env);
  if (binary && !/headless.shell/.test(path.basename(binary))) return { binary };
  const cache = path.join(env.HB_TEST_REAL_HOME || env.HOME || '', '.cache', 'ms-playwright'), inside = { win32: ['chrome.exe'],
    darwin: ['Chromium.app/Contents/MacOS/Chromium', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'] }[process.platform] ?? ['chrome'];
  const builds = (fs.existsSync(cache) ? fs.readdirSync(cache) : []).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => b.slice(9) - a.slice(9));
  for (const build of builds) for (const folder of fs.readdirSync(path.join(cache, build))) for (const name of inside) {
    const file = path.join(cache, build, folder, name); if (folder.startsWith('chrome-') && fs.existsSync(file)) return { binary: file };
  }
  return { binary: null };
}
