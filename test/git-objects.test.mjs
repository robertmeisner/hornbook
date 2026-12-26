// DH-3000: an abandoned objects/maintenance.lock stops Git's automatic packing without a word. hb doctor and the
// maintenance report name such a lock and a pile-up of loose objects; hb removes and packs nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { gather } from '../components/workflows/.shared/maintain-evidence.mjs';
import { render } from '../components/workflows/.shared/maintain-report.mjs';
import { doctor } from '../src/doctor.mjs';

const NOW = Date.parse('2031-01-10T12:00:00Z');
const HOUR = 3600000;
const LIMIT = 3;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' });

// A repository in a folder with a space and an apostrophe: `loose` made-up loose objects, and a lock `lockAge` hours old.
let n = 0;
function repo({ loose = 0, lockAge } = {}) {
  const project = path.join(TEST_TMP, `it's repo ${++n}`);
  git(TEST_TMP, 'init', '-q', project);
  const objects = path.join(project, '.git', 'objects');
  addLoose(objects, 0, loose);
  const lock = path.join(objects, 'maintenance.lock');
  if (lockAge !== undefined) {
    fs.writeFileSync(lock, '');
    const at = (NOW - lockAge * HOUR) / 1000;
    fs.utimesSync(lock, at, at);
  }
  return { project, objects, lock };
}
function addLoose(objects, from, to) {
  for (let i = from; i < to; i++) {
    const dir = path.join(objects, (i % 256).toString(16).padStart(2, '0'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, i.toString(16).padStart(38, '0')), '');
  }
}
// The computer started 100 hours before NOW, and no open file can be read, as on Windows and macOS.
const given = { bootMs: NOW - 100 * HOUR, limit: LIMIT, platform: 'win32' };
const PACK = 'maintenance run --task=loose-objects';

test('hb doctor names an abandoned lock and a pile-up, each under a key its numbers do not change', () => {
  const { project, objects, lock } = repo({ loose: LIMIT, lockAge: 30 });
  const read = () => {
    const r = doctor(project, { now: () => new Date(NOW), external: { projects: () => [], spend: () => ({}), load: () => ({ load15: 0, cores: 20 }), running: () => 0, gitObjects: given } });
    return ['maintenance.lock was', PACK].map((words) => {
      const lines = r.warnings.filter((w) => w.includes(words));
      assert.equal(lines.length, 1, `one warning with "${words}": ${r.warnings.join('\n')}`);
      return { text: lines[0], key: r.warningKeys[lines[0]] };
    });
  };
  const before = read();
  addLoose(objects, LIMIT, LIMIT + 1);
  fs.utimesSync(lock, (NOW - 50 * HOUR) / 1000, (NOW - 50 * HOUR) / 1000);
  const after = read();
  for (const i of [0, 1]) {
    assert.notEqual(after[i].text, before[i].text);
    assert.ok(before[i].key);
    assert.equal(after[i].key, before[i].key);
  }
  assert.ok(fs.existsSync(lock));
});

test('the maintenance report shows both signs without any proposal, and no such section without them', () => {
  const report = (project) => {
    const out = fs.mkdtempSync(path.join(TEST_TMP, 'artifacts-'));
    gather(out, { project, now: NOW, tmp: out, free: () => 100e9, uid: 4242, gitObjects: given });
    return render(JSON.parse(fs.readFileSync(path.join(out, 'evidence.json'), 'utf8')), { kept: [], dropped: [] });
  };
  const both = repo({ loose: LIMIT, lockAge: 30 });
  const text = report(both.project);
  const section = text.split('\n## ').find((s) => s.startsWith('Git packing'));
  assert.ok(section, `no section on Git packing in:\n${text}`);
  assert.match(section, /maintenance\.lock was/);
  assert.ok(section.includes(PACK));
  assert.match(section, /not proved by maintain-guard/);
  assert.ok(!report(repo({ loose: LIMIT - 1 }).project).includes('Git packing'));
  // A reading that failed is listed as not read; one from before this section adds nothing.
  fs.writeFileSync(path.join(both.objects, 'ff'), 'not a folder');
  assert.match(report(both.project), /## Evidence not read\n(\n|.)*- gitPacking: /);
  assert.ok(!render({ disk: { freeBytes: 1 } }, { kept: [], dropped: [] }).includes('Git packing'));
});
