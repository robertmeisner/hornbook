import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const root = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const answers = JSON.parse(fs.readFileSync(new URL('./fixtures/hb-help-light.json', import.meta.url)));
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version;
const git = (...args) => execFileSync('git', args, { windowsHide: true, cwd: root, encoding: 'utf8' }).trim();
const revision = git('status', '--porcelain', '--', 'bin', 'src', 'components/backlog/lib', 'package.json') ? 'unknown' : git('rev-parse', 'HEAD');

// Only the entry process gets --import. A forwarded task script has its own module graph.
const hook = path.join(TEST_TMP, 'trace.mjs');
const log = path.join(TEST_TMP, 'modules');
fs.writeFileSync(hook, `
  import fs from 'node:fs';
  export async function load(url, context, next) {
    const result = await next(url, context);
    if (url.startsWith('file:')) fs.appendFileSync(${JSON.stringify(log)}, url + '\\n');
    return result;
  }
`);
const preload = 'data:text/javascript,' + encodeURIComponent(`import { register } from 'node:module'; register('${pathToFileURL(hook).href}')`);

test('help and version keep their answers without loading dashboard or benchmarks', () => {
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', TEST_TMP], { windowsHide: true, cwd: root }));
  execFileSync('tar', ['-xzf', filename], { windowsHide: true, cwd: TEST_TMP });
  const packed = fs.realpathSync(path.join(TEST_TMP, 'package'));
  const failures = [];
  for (const cwd of [root, packed]) {
    const commands = ['--help', '--version'];
    if (cwd === root) commands.push('', 'help', 'help run', 'run --help', 'help task new', 'help nosuch');
    for (const command of commands) {
      fs.writeFileSync(log, '');
      const args = command ? command.split(' ') : [];
      const { stdout, stderr, status, error } = spawnSync(process.execPath, ['--import', preload, 'bin/hb.mjs', ...args], { windowsHide: true, cwd, encoding: 'utf8' });
      assert.ifError(error);
      const expected = answers[command === 'run --help' ? 'help run' : command === 'help' || !command ? '--help' : command];
      const expand = s => s.replaceAll('{root}', cwd).replaceAll('{version}', version).replaceAll('{revision}', cwd === root ? revision : 'unknown');
      assert.deepEqual({ status, stdout, stderr }, { status: expected.status, stdout: expand(expected.stdout), stderr: expand(expected.stderr) }, command);
      const modules = new Set(fs.readFileSync(log, 'utf8').trim().split('\n').map(url => path.relative(cwd, fileURLToPath(url))).filter(p => !p.startsWith('..')));
      assert.ok(modules.has('bin/hb.mjs'));
      const count = prefix => [...modules].filter(p => p.startsWith(prefix)).length;
      const ui = count('src/ui'), bench = count('src/bench');
      const summary = `${cwd === root ? 'checkout' : 'packed'} hb ${command}: ${modules.size} modules, ${ui} UI, ${bench} benchmark`;
      console.log(summary);
      if (ui || bench || (command.startsWith('--') && modules.size > 25)) failures.push(summary);
    }
  }
  assert.deepEqual(failures, []);
});
