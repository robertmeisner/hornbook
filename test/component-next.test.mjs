// DH-2954: hb component says what to do next after each change, for each kind of component, and names only commands and
// guide pages that hb has.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { HELP } from '../src/help-text.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..'), dir = path.join(TEST_TMP, 'component-next'), file = path.join(dir, 'hornbook.json');
// The settings alone: no release, no source folder and no network are needed to change them.
writeJson(file, { name: 'shop', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' }, components: {} });
function component(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'component', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(status, 0, stdout + stderr);
  assert.doesNotMatch(stdout, /hb build/);
  for (const [, name] of stdout.matchAll(/\bhb (?!ui\b)([a-z]+)/g)) assert.ok(Object.hasOwn(HELP, name), `hb has no command ${name}: ${stdout}`);
  const [first, ...next] = stdout.trim().split('\n'), page = /hb guide ([\w-]+)$/.exec(next.at(-1))?.[1];
  assert.ok(next.every((line) => line.startsWith('next: ')), stdout);
  assert.ok(fs.existsSync(path.join(root, 'docs/guide', `${page}.md`)), `a page of the guide: ${stdout}`);
  assert.ok(next.some((line) => line.endsWith('hb upgrade')), stdout);
  return { first, page, check: next.find((line) => line.includes('hb doctor --all')), see: next.find((line) => / see /.test(line)), world: next.find((line) => line.includes('hb world check')), next };
}

// Where a person sees each kind and the page that tells more; a kind hb does not know takes the general lines.
const KINDS = { plugin: ['Setup', 'customising'], skills: ['Setup', 'customising'], workflows: ['Setup', 'operational-workflows'], policy: ['Setup', 'customising'], tool: ['Setup', 'customising'],
  backlog: ['Tasks', 'tasks'], 'backlog-rules': ['Setup', 'customising'], worlds: ['Live', 'ui-fun-worlds'], novel: ['Setup', 'customising'] };

test('adding a component of each kind names the way into use, the check, the place in hb ui and the guide page', () => {
  const known = /const KINDS = new Set\(\[(.*?)\]\)/.exec(fs.readFileSync(path.join(root, 'src/manifest.mjs'), 'utf8'))[1].match(/[\w-]+/g);
  assert.deepEqual(Object.keys(KINDS).filter((kind) => kind !== 'novel').sort(), known.sort(), 'every kind hb knows has its case');
  for (const [kind, [place, page]] of Object.entries(KINDS)) {
    const said = component('add', `my-${kind}`, kind, '--local', './own');
    assert.match(said.first, new RegExp(`^hornbook\\.json updated: my-${kind} is added\\.`));
    assert.match(said.check, /lists it/, kind);
    assert.match(said.see, new RegExp(`: ${place} in hb ui`), kind);
    assert.equal(said.page, page, kind);
    assert.equal(said.world, undefined, `${kind}: a folder of the project's own needs no look first`);
  }
});

test('switching off, switching on, setting and removing each say what to look for', () => {
  component('add', 'pack', 'skills', '--local', './own');
  assert.match(component('disable', 'pack').check, /shows it as disabled/);
  assert.match(component('set', 'pack', 'enabled', 'false').first, /switched off/, 'the same change in other words');
  for (const said of [component('enable', 'pack'), component('set', 'pack', 'license', '"MIT"')]) assert.match(said.check, /which lists it/);
  const gone = component('remove', 'pack');
  assert.match(gone.first, /pack is removed/);
  assert.match(gone.check, /no longer lists it/);
  assert.equal(readJson(file).components.pack, null);
});

test('after a removal or a switch-off the place in hb ui stands alone, without what a new session or run would do', () => {
  for (const [kind, place, more] of [['skills', 'Setup', /; a new agent session loads them$/], ['workflows', 'Setup', /; its runs stand under Workflows$/], ['backlog', 'Tasks', /in hb ui$/]]) {
    assert.match(component('add', 'part', kind, '--local', './own').see, more, `${kind}: added`);
    for (const action of ['disable', 'remove']) {
      const { see } = component(action, 'part');
      assert.match(see, new RegExp(`: see that it is gone or off: ${place} in hb ui`), `${kind}: ${action}`);
      assert.doesNotMatch(see, /session|runs|loads/, `${kind}: ${action}`);
    }
  }
});

test('a world from git is looked at and checked as a copy before the upgrade, and not when it goes', () => {
  const added = component('add', 'pond', 'worlds', '--git', 'your-name/pond');
  assert.match(added.world, /before the upgrade, clone .*hb world look .*hb world check/);
  assert.ok(added.next.indexOf(added.world) < added.next.findIndex((line) => line.endsWith('hb upgrade')));
  assert.equal(component('disable', 'pond').world, undefined);
  assert.ok(component('enable', 'pond').world);
  const gone = component('remove', 'pond');
  assert.deepEqual([gone.world, gone.page], [undefined, 'ui-fun-worlds'], 'the kind is read before the component goes');
});
