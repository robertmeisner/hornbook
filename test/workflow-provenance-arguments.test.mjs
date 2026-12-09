// Every shipped workflow passes the launch message to `gate.mjs provenance`, so a profiled launch's
// `Provider profile:` line reaches provenance.json and hb's run check does not block the run (DH-1634).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const dir = path.join(import.meta.dirname, '..', 'components', 'workflows');

test('every shipped provenance call passes "$ARGUMENTS" as its message argument', () => {
  const calls = fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .flatMap((d) => fs.readdirSync(path.join(dir, d.name)).filter((f) => f.endsWith('.yaml')).map((f) => path.join(d.name, f)))
    .flatMap((file) => fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/)
      .filter((line) => /gate\.mjs provenance\b/.test(line))
      .map((line) => [file, line.trim().split(/\s+/).at(-1)]));
  assert.ok(calls.some(([file]) => file.includes('hornbook-retro')) && calls.some(([file]) => file.includes('hornbook-selftest')), 'retro and selftest call provenance');
  assert.deepEqual(calls.filter(([, last]) => last !== '"$ARGUMENTS"'), []);
});
