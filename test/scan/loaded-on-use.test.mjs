// DH-2789, DH-2813: hb loads large parts of itself only in the command that uses them, so a renamed export stops that
// command and not every hb start. Here every such part is loaded and asked for the names taken from it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('every part a command loads on use exists and has the names taken from it', async () => {
  const missing = [];
  let found = 0;
  const sources = fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.mjs')).map(name => `src/${name}`);
  for (const file of ['bin/hb.mjs', 'bin/hb-main.mjs', 'bin/hb-project.mjs', ...sources]) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    // Both forms in use: `const { a, b: c } = await import('x')` and `(await import('x')).a`.
    for (const [, taken, target, member] of source.matchAll(/(?:\{([^{}]*)\}\s*=\s*)?await import\('([^']+)'\)(?:\)\.(\w+))?/g)) {
      found++;
      const names = member ? [member] : (taken ?? '').split(',').map(name => name.split(':')[0].trim()).filter(Boolean);
      // bin/hb.mjs keeps the whole of hb-main.mjs in one variable, so there it is enough that the file loads.
      if (!names.length && !(file === 'bin/hb.mjs' && target === './hb-main.mjs')) missing.push(`${file}: no name read from the import of ${target}`);
      const part = await import(new URL(target, pathToFileURL(path.join(root, file)))).catch(e => { missing.push(`${file}: ${target}: ${e.message}`); });
      if (part) for (const name of names) if (!(name in part)) missing.push(`${file}: ${target} has no ${name}`);
    }
  }
  assert.ok(found >= 25, `found ${found} imports on use`);
  assert.deepEqual(missing, []);
});
