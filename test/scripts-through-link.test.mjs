// A script a person, an agent or a workflow starts gives its real answer when its path goes through a link (DH-2726, DH-2913).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'scripts-through-link-'));
const link = path.join(dir, 'linked');
fs.symlinkSync(root, link, 'junction');
test.after(() => { fs.unlinkSync(link); removeFolder(dir); });

const start = (args, env) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
  // The monitor starts its line with the time.
  return { status, stdout: stdout.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, ''), stderr };
};
// src/licences.mjs takes no argument and writes the notices into the checkout: this names the file it would write instead.
const noWrite = `data:text/javascript,${encodeURIComponent("import fs from 'node:fs'; fs.writeFileSync = (file) => console.log(`would write ${file}`);")}`;
// Each start ends at once and needs no network; `says` is part of its answer. Nearly all of them refuse a missing or a wrong argument.
const scripts = [
  { script: 'scripts/scan-private-material.mjs' },
  { script: 'scripts/verify-release.mjs' },
  { script: 'components/hb-read-guard/skills/hb-delegate/delegate.mjs' },
  { script: 'components/workflows/.shared/first-look.mjs', says: /usage: first-look/ },
  { script: 'components/workflows/.shared/judge-evidence.mjs', says: /usage: judge-evidence/ },
  { script: 'components/workflows/.shared/maintain-evidence.mjs', says: /usage: maintain-evidence/ },
  { script: 'components/workflows/.shared/maintain-report.mjs', says: /usage: maintain-report/ },
  { script: 'components/workflows/.shared/retro-evidence.mjs', says: /usage: retro-evidence/ },
  { script: 'src/trial.mjs', says: /missing trial arguments/ },
  { script: 'src/licences.mjs', node: ['--import', noWrite], status: 0, says: /would write .*THIRD-PARTY-NOTICES\.md\nwrote THIRD-PARTY-NOTICES\.md/ },
  { script: 'src/pump-monitor.mjs', says: /cannot identify the project Git common directory/ },
  { script: 'scripts/export-public-candidate.mjs', says: /usage: node scripts\/export-public-candidate/ },
  { script: 'scripts/export-public-history.mjs', says: /usage: export-public-history/ },
  { script: 'scripts/scan-public-range.mjs', says: /usage: scan-public-range/ },
  { script: 'scripts/try-public-copy.mjs', says: /usage: try-public-copy/ },
  // Without a temporary folder it stops before it asks the registry; off Linux x64 it stops before that.
  { script: 'scripts/fetch-bun.mjs', env: { TMPDIR: path.join(dir, 'missing') }, says: /fetch-bun: (ENOENT|Bun is fetched on Linux x64)/ },
  { script: 'scripts/profile-suite-setup.mjs', args: ['--wrong'], says: /unknown or incomplete argument --wrong/ },
  { script: 'benchmarks/heavy/oracle.mjs', says: /Usage: node benchmarks\/heavy\/oracle/ },
  { script: 'benchmarks/heavy/plan.mjs', says: /Usage: node benchmarks\/heavy\/plan/ },
  { script: 'benchmarks/heavy/run.mjs', says: /Usage: node benchmarks\/heavy\/run/ },
  { script: 'test/run-suite.mjs', args: ['--wrong'], says: /--wrong is an option/ },
  { script: 'test/bun-files.mjs', env: { HB_TEST_BUN: '' }, says: /test:bun: / },
  { script: 'test/test-seconds.mjs', says: /usage: node test\/test-seconds/ },
  { script: 'test/hb-bin-stand-in.mjs', env: { HB_TEST_BIN: '' }, says: /HB_TEST_BIN must name the compiled hb/ },
];

for (const { script, node = [], args = [], env, status, says = /./ } of scripts) {
  test(`${script} started through a link answers as it does when started directly`, () => {
    const direct = start([...node, path.join(root, script), ...args], env);
    if (status === undefined) assert.notEqual(direct.status, 0);
    else assert.equal(direct.status, status, direct.stderr);
    assert.match(direct.stdout + direct.stderr, says);
    assert.deepEqual(start([...node, path.join(link, script), ...args], env), direct);
  });
}

test('judge-evidence.mjs check started through a link refuses an answer that leaves out a criterion', () => {
  const out = fs.mkdtempSync(path.join(dir, 'judge-'));
  fs.writeFileSync(path.join(out, 'evidence.json'), JSON.stringify({ criteria: [{ n: 1, text: 'one' }, { n: 2, text: 'two' }] }));
  fs.writeFileSync(path.join(out, 'answer.json'), JSON.stringify({ answers: [{ criterion: 1, verdict: 'met', evidence: 'seen' }] }));
  assert.deepEqual(start([path.join(link, 'components/workflows/.shared/judge-evidence.mjs'), 'check', out]),
    { status: 1, stdout: '', stderr: 'judge-evidence: criterion #2 has no answer\n' });
});

test('importing the scripts starts nothing, even when the started path does not exist', () => {
  const load = scripts.map(({ script }) => `await import(${JSON.stringify(pathToFileURL(path.join(root, script)).href)});`).join('\n');
  assert.deepEqual(start(['--input-type=module', '-e', load, 'missing.mjs'], { HB_TEST_BIN: '' }), { status: 0, stdout: '', stderr: '' });
});
