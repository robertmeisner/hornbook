import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

export const inspect = text => assert.doesNotMatch(text, /planted-credential/);

export function fixture() {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const mock = path.join(home, 'manager.mjs');
  fs.writeFileSync(mock, `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    const original = cp.spawnSync;
    cp.spawnSync = function spawnSync(cmd, args, options) {
      if (cmd !== 'systemctl') return original.call(this, cmd, args, options);
      if (args[1] === 'show') {
        assert.deepEqual(args, ['--user','show','--property=Version','--value']);
        if (process.env.REPLACE === 'unit') fs.writeFileSync(process.env.UNIT, 'unrelated');
        if (process.env.REPLACE === 'link') {
          fs.unlinkSync(process.env.LINK);
          fs.symlinkSync('unrelated', process.env.LINK);
        }
        return { status: process.env.FAIL ? 1 : 0, stdout: '255' };
      }
      assert.deepEqual(args, ['--user','daemon-reload']);
      if (process.env.FAIL_RELOAD) return { status: 1 };
      const dir = process.env.HOME + '/.config/systemd/user/default.target.wants';
      fs.appendFileSync(process.env.HOME + '/history', fs.readdirSync(dir).length ? 'enable\\n' : 'disable\\n');
      return { status: 0 };
    };
    syncBuiltinESMExports();
  `);
  const env = { HOME: home, PATH: process.env.PATH, NODE_TEST_CONTEXT: 'child-v8', HB_PROC_START: '1',
    NODE_OPTIONS: '--import=' + pathToFileURL(mock).href, WSL_DISTRO_NAME: 'Ubuntu', ANTHROPIC_API_KEY: 'planted-credential' };
  const git = (...args) => execFileSync('git', ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { windowsHide: true, cwd: project, env });
  git('init', '-q');
  return { home, project, env, git, history: () => fs.readFileSync(path.join(home, 'history'), 'utf8') };
}
