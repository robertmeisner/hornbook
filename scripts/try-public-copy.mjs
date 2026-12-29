#!/usr/bin/env node
// Tries a public copy the way a user would, before anybody pushes it (DH-2919).
// Usage:
//   node scripts/try-public-copy.mjs <copy> <published commit>
// It sets up an invented project with the version on main of the copy, by the commands of the README's Quickstart up to
// a first task, and prints in one line how many words hb said on that way. Then it switches the 3D worlds on, updates and
// checks that the active release has them, sets up a second project with the published version, updates it to the new one
// and goes back.
// Both projects, both versions of hb, the home folder, the Archon home and hb's own store lie in one new folder under the
// system's temporary folder. It starts no AI run and pushes only to the local remotes of the two projects. hb downloads
// its tools as for any new user, so it needs the network, and `hb upgrade` needs Claude Code installed.
// Each step prints its name and result. A step that failed only because the network was gone or a download broke off is
// tried again up to three times. The first failure exits 1 and names the step and the folder, which stays; after a
// success the folder is deleted and it exits 0.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { connectionLost } from '../components/backlog/lib/ref-lock.mjs';
import { isMain } from '../src/util.mjs';

const USAGE = 'usage: try-public-copy.mjs <copy> <published commit>';
const AS = ['--as', 'codex:builder'];
const TRIES = 3;
const networkGone = (text) => connectionLost(text)
  || /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EPIPE)\b|fetch failed|socket hang up|other side closed|connect timeout|operation was aborted|early EOF|unexpected disconnect/i.test(text);

class Failure extends Error {}

export async function main(argv, { wait = 30_000 } = {}) {
  if (argv.length !== 2 || argv.some((a) => a.startsWith('-'))) { console.error(USAGE); return 1; }
  const copy = path.resolve(argv[0]);
  // What the caller set for hb, Git and the agent tools would lead the trial to their own projects and accounts.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(HB_|GIT_|CLAUDE|ANTHROPIC_|CODEX|ARCHON_|XDG_|PI_)/i.test(name)));
  const run = (cwd, command, args) => {
    const r = spawnSync(command, args, { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
    return { ok: r.status === 0, out: r.stdout ?? '', text: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
  };
  const published = run('.', 'git', ['-C', copy, 'rev-parse', '--verify', '--quiet', `${argv[1]}^{commit}`]).out.trim();
  if (!published || !run('.', 'git', ['-C', copy, 'merge-base', '--is-ancestor', published, 'refs/heads/main']).ok) {
    console.error('main of the copy does not hold the published commit, or the copy cannot be read; nothing was started');
    return 1;
  }

  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-try-')));
  console.log(`folder: ${folder}`);
  const at = (...names) => path.join(folder, ...names);
  const home = at('home');
  Object.assign(env, {
    HOME: home, USERPROFILE: home, HB_HOME: at('hb-home'), ARCHON_HOME: at('archon-home'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Trial', GIT_AUTHOR_EMAIL: 'trial@example.invalid', GIT_COMMITTER_NAME: 'Trial', GIT_COMMITTER_EMAIL: 'trial@example.invalid',
  });
  fs.mkdirSync(home);

  const step = async (name, action) => {
    for (let again = 1; ; again++) {
      const { ok, text } = action();
      if (ok) { console.log(`${name}: ok`); return text ?? ''; }
      const lost = networkGone(text);
      if (lost && again <= TRIES) {
        console.log(`${name}: no network or a broken download, trying again, ${again} of ${TRIES}`);
        await pause(wait);
        continue;
      }
      console.log(`${name}: failed`);
      throw new Failure(`${text.trimEnd()}\n${name} failed${lost ? `: the network was gone or a download broke off, also after ${TRIES} more tries` : ''}`);
    }
  };
  const each = (cwd, ...commands) => {
    for (const args of commands) { const r = run(cwd, 'git', args); if (!r.ok) return r; }
    return { ok: true };
  };
  const json = (...names) => JSON.parse(fs.readFileSync(path.join(...names), 'utf8'));
  const active = (project) => json(project, '.hornbook', 'active.json').release;
  const hb = (label, project, version, ...args) =>
    step(`${label}: hb ${args.filter((a) => !AS.includes(a)).join(' ')}`, () => run(project, process.execPath, [at(version, 'bin', 'hb.mjs'), ...args]));
  // The words of the six commands from `hb init` to a first task, each counted from the try that worked. It is a signal
  // for whoever reads the output, not a limit.
  const words = {};
  const counted = async (name, said) => { words[name] = (await said).split(/\s+/).filter(Boolean).length; };
  // hb ends apply and upgrade with the files to save; a user commits and pushes them before the next step.
  const save = (label, project) => step(`${label}: save the setup`, () => {
    const added = each(project, ['add', '-A'], ['add', '-f', '--', `.hornbook/releases/${active(project)}`]);
    if (!added.ok || run(project, 'git', ['diff', '--cached', '--quiet']).ok) return added;
    return each(project, ['commit', '-q', '-m', 'Save the setup'], ['push', '-q', 'origin', 'main']);
  });
  const setUp = async (label, name, version, count = (_, said) => said) => {
    const project = at(name);
    await step(`${label}: a project with one commit`, () => {
      fs.mkdirSync(project);
      fs.writeFileSync(path.join(project, 'package.json'), `${JSON.stringify({ name, private: true, scripts: { test: 'node --test' } }, null, 2)}\n`);
      return each(project, ['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'Start']);
    });
    await count('init', hb(label, project, version, 'init', '--local-remote', ...AS));
    await count('apply', hb(label, project, version, 'apply', ...AS));
    await count('start', hb(label, project, version, 'start', ...AS));
    await count('doctor', hb(label, project, version, 'doctor'));
    await save(label, project);
    return project;
  };

  try {
    await step('copy: clone the new and the published version', () => each(folder,
      ['clone', '-q', '--branch', 'main', copy, 'hb-new'],
      ['clone', '-q', '--no-checkout', copy, 'hb-published'],
      ['-C', 'hb-published', 'checkout', '-q', '--detach', published]));

    const first = await setUp('new project', 'first-project', 'hb-new', counted);
    let task;
    await counted('task new', hb('new project', first, 'hb-new', 'task', 'new', 'Say hello', ...AS)
      .then((text) => { task = text.match(/\bcreated (\S+)/)?.[1]; return text; }));
    await step('new project: the first task has an id', () => ({ ok: Boolean(task), text: 'hb task new did not say which task it created' }));
    await counted('task goal-fit', hb('new project', first, 'hb-new', 'task', 'goal-fit', task, 'yes', 'It is the first thing the project is for', ...AS));
    console.log(`words hb printed up to a first task: ${Object.values(words).reduce((a, b) => a + b, 0)} (${Object.entries(words).map(([name, n]) => `${name} ${n}`).join(', ')}); start ran without an agent session, so it printed the role rules in place of the list of files to read`);
    await hb('new project', first, 'hb-new', 'component', 'enable', 'fun-worlds', ...AS);
    await hb('new project', first, 'hb-new', 'upgrade', ...AS);
    await step('new project: 3D worlds are on', () => ({
      ok: json(first, '.hornbook', 'releases', active(first), 'release.json').components['fun-worlds']?.enabled === true,
      text: 'the active release does not have the 3D worlds on',
    }));

    const second = await setUp('update', 'second-project', 'hb-published');
    const before = active(second);
    await hb('update', second, 'hb-new', 'upgrade', ...AS);
    await step('update: the new version is active', () => ({ ok: active(second) !== before, text: 'hb upgrade left the release of the published version active' }));
    await save('update', second);
    await hb('update', second, 'hb-new', 'rollback', ...AS);
    await step('update: the version before is active again', () => ({ ok: active(second) === before, text: 'hb rollback did not make the release before the update active' }));
  } catch (e) {
    console.error(`${e instanceof Failure ? e.message : e.stack}\nlook into ${folder}; delete it when you are done`);
    return 1;
  }
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log('the copy works: both projects were set up and updated, and the trial folder is deleted');
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
