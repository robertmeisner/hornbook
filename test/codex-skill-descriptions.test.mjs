// Codex lists a project's skills by name only unless its feature omit_skill_descriptions is off, so an agent cannot see when
// to load one. hb's block in the project's .codex/config.toml switches it off.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { liveSkips, skipAdvice, syncLocal, uninstall } from '../src/project.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const LINE = /^features\.omit_skill_descriptions = false # .*\[features\] table\? Run hb sync while this line says false.*\n/gm;
const SKIP = '.codex/config.toml already has a features table; omit_skill_descriptions = false not added';
const release = { agents: ['codex'], tools: {} };
let n = 0;

// A project with an active release and this text in its Codex settings.
function project(own) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  execFileSync('git', ['init', '-q', dir], { windowsHide: true });
  writeJson(statePath(dir, 'active.json'), { release: 'hornbook-1', history: [] });
  writeJson(statePath(dir, 'releases/hornbook-1/release.json'), release);
  writeFile(statePath(dir, 'releases/hornbook-1/policy.md'), 'policy');
  const file = path.join(dir, '.codex/config.toml');
  writeFile(file, own);
  return { dir, file, text: () => fs.readFileSync(file, 'utf8') };
}

test('the block shows skill descriptions once, however often it is written, and uninstall takes the line out', () => {
  // None of these defines the features table a second time.
  const own = '# [features] of mine come later\nfeatures.hooks = true\n\n[features.multi_agent_v2]\nenabled = true\n\n[profiles.a.features]\nhooks = true\n';
  const p = project(own);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(syncLocal(p.dir).skipped, []);
    assert.equal(p.text().match(LINE)?.length, 1);
    assert.ok(p.text().endsWith(`# <<< hornbook\n${own}`), 'the line stands in the block, above the first table');
  }
  // An hb that does not know the line moves it below the block it writes.
  const [line] = p.text().match(LINE);
  writeFile(p.file, p.text().replace(line, '').replace(own, line + own));
  uninstall(p.dir);
  assert.equal(p.text(), own);
});

test('a features table of the person\'s own is left alone, because Codex does not start on a file that defines it twice', () => {
  for (const table of ['[features]\nhooks = true\n', '\t[ "features" ] # mine\nhooks = true\n', 'features = { hooks = true }\n']) for (const choice of ['false', 'true']) {
    const own = `model = "x"\n# omit_skill_descriptions = false\n${table}`;
    const p = project(own);
    assert.deepEqual(syncLocal(p.dir).skipped, [SKIP], table);
    assert.deepEqual(liveSkips(p.dir, release), [SKIP], 'hb doctor repeats it');
    assert.match(p.text(), /^developer_instructions = "policy"$/m);
    assert.doesNotMatch(p.text(), LINE);
    assert.ok(p.text().endsWith(`# <<< hornbook\n${own}`));
    assert.match(skipAdvice(SKIP), /omit_skill_descriptions = false/);

    // The person's own choice settles it, before and after the next sync.
    const decided = own.replace('hooks = true', `omit_skill_descriptions = ${choice}`);
    writeFile(p.file, decided);
    assert.deepEqual(liveSkips(p.dir, release), []);
    assert.deepEqual(syncLocal(p.dir).skipped, []);
    assert.ok(p.text().endsWith(`"policy"\n# <<< hornbook\n${decided}`));
  }
});

test('uninstall gives back a file with Windows line endings, and a line of the person\'s own for the same setting', () => {
  for (const own of ['model = "x"\r\n', 'features.omit_skill_descriptions = false\r\nmodel = "x"\r\n']) {
    const p = project(own);
    assert.deepEqual(syncLocal(p.dir).skipped, []);
    writeFile(p.file, p.text().replace(/\r?\n/g, '\r\n')); // an editor saves the whole file with them
    uninstall(p.dir);
    assert.equal(p.text(), own);
  }
});

test('the line goes when the person sets developer_instructions of their own, so that the printed advice works', () => {
  const p = project('');
  syncLocal(p.dir);
  writeFile(p.file, `${p.text().replace(/^developer_instructions.*\n/m, '')}developer_instructions = "mine"\n`);
  assert.deepEqual(syncLocal(p.dir).skipped, ['.codex/config.toml already sets developer_instructions; policy not added']);
  assert.doesNotMatch(p.text(), /omit_skill_descriptions/);
});

test('a person who turns the line to true keeps the names only', () => {
  const p = project('');
  syncLocal(p.dir);
  writeFile(p.file, p.text().replace('descriptions = false', 'descriptions = true'));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(syncLocal(p.dir).skipped, []);
    assert.match(p.text(), /^developer_instructions = "policy"\n# <<< hornbook\nfeatures\.omit_skill_descriptions = true .*\n$/m);
    assert.doesNotMatch(p.text(), LINE);
  }
});

test('hb doctor says why Codex does not start when a features table is added later, and hb sync keeps only that table', () => {
  for (const [table, skipped] of [
    ['[features]\nhooks = true\n', [SKIP]],
    ['features = { omit_skill_descriptions = true }\n', []],
  ]) {
    const p = project('');
    syncLocal(p.dir);
    assert.deepEqual(liveSkips(p.dir, release), []);
    writeFile(p.file, p.text() + table);
    const [warning, ...more] = liveSkips(p.dir, release);
    assert.match(warning ?? '', /^\.codex\/config\.toml .*Codex does not start.*hb sync/, table);
    assert.deepEqual(more, []);

    assert.deepEqual(syncLocal(p.dir).skipped, skipped);
    assert.ok(p.text().endsWith(`"policy"\n# <<< hornbook\n${table}`), 'hb\'s line is gone, the table is as it was');
    assert.deepEqual(liveSkips(p.dir, release), skipped);
  }
});

test('a features entry inside another table, such as a profile, neither stops hb\'s line nor settles the choice for the project', () => {
  const profile = '[profiles.a]\nfeatures = { omit_skill_descriptions = true }\n';
  const p = project(profile);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(syncLocal(p.dir).skipped, []);
    assert.equal(p.text().match(LINE)?.length, 1);
    assert.deepEqual(liveSkips(p.dir, release), []);
  }
  assert.deepEqual(syncLocal(project(`[features]\nhooks = true\n\n${profile}`).dir).skipped, [SKIP]);
});

test('a byte order mark stays the one first character, so Codex starts, and a file an earlier hb broke is right after the next sync', () => {
  const MARK = '\uFEFF';
  const sample = project('');
  syncLocal(sample.dir);
  const [line] = sample.text().match(LINE);
  for (const [rest, skipped, lines] of [
    ['model = "x"\n', [], 1],
    ['[features]\nhooks = true\n', [SKIP], 0],
    ['[profiles.a]\nfeatures = { omit_skill_descriptions = true }\n', [], 1],
  ]) {
    const syncs = (p) => {
      assert.deepEqual(syncLocal(p.dir).skipped, skipped, rest);
      assert.ok(p.text().startsWith(`${MARK}# >>> hornbook`), `the mark is first: ${JSON.stringify(p.text().slice(0, 40))}`);
      assert.equal(p.text().lastIndexOf(MARK), 0, 'one mark');
      assert.equal(p.text().match(/^\uFEFF?# >>> hornbook/gm).length, 1, 'one block');
      assert.equal(p.text().match(LINE)?.length ?? 0, lines, rest);
      assert.ok(p.text().endsWith(`# <<< hornbook\n${rest}`));
      assert.deepEqual(liveSkips(p.dir, release), skipped);
    };
    const uninstalls = (p) => { uninstall(p.dir); assert.equal(p.text(), MARK + rest); };
    const p = project(MARK + rest);
    syncs(p);
    syncs(p);
    uninstalls(p);

    // An earlier hb wrote its block, always with its features line, above the mark.
    const broken = project(MARK + rest);
    syncLocal(broken.dir);
    writeFile(broken.file, `# >>> hornbook (managed, regenerated on activation)\ndeveloper_instructions = "policy"\n${line}# <<< hornbook\n${MARK}${rest}`);
    syncs(broken);
    uninstalls(broken);
  }

  const mine = `${MARK}developer_instructions = "mine"\n`;
  const p = project(mine);
  assert.deepEqual(syncLocal(p.dir).skipped, ['.codex/config.toml already sets developer_instructions; policy not added']);
  assert.equal(p.text(), mine);
});
