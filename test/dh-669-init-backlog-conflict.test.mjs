// DH-669: hb task init refuses a non-empty backlog/ folder that is not the ledger checkout before it
// fetches, writes the ledger or creates the checkout, so a refused init writes nothing anywhere.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { adoptBacklog } from '../src/apply.mjs';
import { clone, git, ledgerTip, makeProject, run, task } from './backlog-helpers.mjs';

const backlogDir = (project) => path.join(project, 'backlog');
const refused = (project) => `task: ${backlogDir(project)} exists and is not the ledger checkout\n`;
const ledgerOnOrigin = (project) => git(project, 'ls-remote', 'origin', 'refs/heads/hb/backlog');
const ownBoard = (project) => {
  fs.mkdirSync(backlogDir(project), { recursive: true });
  fs.writeFileSync(path.join(backlogDir(project), 'BOARD.md'), '# My board\n');
};
const expectConflict = (res, project) => {
  assert.equal(res.status, 1, `stdout: ${res.stdout}`);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr, refused(project));
};

describe('init with a backlog/ folder of its own', () => {
  test('AC #1: a fresh project refuses init and leaves no ledger on origin', () => {
    const { project } = makeProject();
    ownBoard(project);
    expectConflict(run(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' }), project);
    assert.equal(ledgerOnOrigin(project), '');
    // The folder is untouched: still the board, with no checkout in it.
    assert.deepEqual(fs.readdirSync(backlogDir(project)), ['BOARD.md']);
    assert.ok(!fs.existsSync(path.join(backlogDir(project), '.git')));
  });

  test('AC #2: the folder is refused before the fetch, even when origin does not exist', () => {
    const { project } = makeProject();
    ownBoard(project);
    git(project, 'remote', 'set-url', 'origin', path.join(project, 'missing-remote.git'));
    expectConflict(run(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' }), project);
  });

  test('AC #3: an existing ledger on origin keeps its tip', () => {
    const { root, remote, project } = makeProject();
    task(clone(root, remote, 'first'), ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const tip = ledgerTip(remote);
    ownBoard(project);
    expectConflict(run(project, ['init'], { as: 'claude:coord' }), project);
    assert.equal(ledgerTip(remote), tip);
    assert.ok(!fs.existsSync(path.join(backlogDir(project), '.git')));
  });

  test('AC #4: a dry run refuses with the same message and prints nothing on stdout', () => {
    const { project } = makeProject();
    ownBoard(project);
    const real = run(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const dry = run(project, ['init', '--prefix', 'DH', '--dry-run'], { as: 'claude:coord' });
    expectConflict(real, project);
    expectConflict(dry, project);
    assert.equal(dry.stderr, real.stderr);
    assert.equal(ledgerOnOrigin(project), '');
  });

  test('AC #5: an empty backlog/ folder does not block init', () => {
    const { project } = makeProject();
    fs.mkdirSync(backlogDir(project));
    task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    assert.notEqual(ledgerOnOrigin(project), '');
    assert.ok(fs.existsSync(path.join(backlogDir(project), '.git')));
    assert.ok(fs.existsSync(path.join(backlogDir(project), 'config.yml')));
  });

  test('AC #5: moving the folder aside lets init create the ledger and the checkout', () => {
    const { root, project } = makeProject();
    ownBoard(project);
    expectConflict(run(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' }), project);
    fs.renameSync(backlogDir(project), path.join(root, 'backlog-aside'));
    task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    assert.notEqual(ledgerOnOrigin(project), '');
    assert.ok(fs.existsSync(path.join(backlogDir(project), '.git')));
    assert.equal(fs.readFileSync(path.join(root, 'backlog-aside', 'BOARD.md'), 'utf8'), '# My board\n');
  });

  test('the --adopt case refuses the same folder, so sync reports backlog checkout not set up', () => {
    const { project } = makeProject();
    ownBoard(project);
    expectConflict(run(project, ['init', '--adopt'], { as: 'claude:coord' }), project);
    const adopted = adoptBacklog(project);
    assert.equal(adopted.ledger, undefined);
    assert.ok(adopted.warning.startsWith('backlog checkout not set up: '), adopted.warning);
    assert.ok(adopted.warning.includes(refused(project).trim()), adopted.warning);
  });
});
