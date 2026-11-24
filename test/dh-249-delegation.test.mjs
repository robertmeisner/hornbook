import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { run } from '../components/hb-read-guard/skills/hb-delegate/delegate.mjs';

test('delegation sends only named inputs and writes code only on success', async () => {
  const cwd = await fs.mkdtemp(path.join(TEST_TMP, 'delegate-'));
  const env = { DEEPSEEK_API_KEY: 'test-key' };
  try {
    await fs.writeFile(path.join(cwd, 'harness.json'), '{"delegation":{"provider":"deepseek"}}');
    await fs.writeFile(path.join(cwd, 'named'), 'named content');
    await fs.writeFile(path.join(cwd, 'secret'), 'unnamed sentinel');
    let payload;
    const fetcher = async (url, options) => {
      assert.equal(url, 'https://api.deepseek.com/anthropic/v1/messages');
      assert.equal(options.headers['x-api-key'], 'test-key');
      payload = JSON.parse(options.body);
      return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'answer' }] }) };
    };
    assert.equal(await run(['bulk-read', '--question', 'what?', '--file', 'named'], { cwd, env, fetcher }), 'answer');
    assert.equal(payload.model, 'deepseek-flash');
    assert.match(payload.messages[0].content, /what\?.*named content/s);
    assert.doesNotMatch(payload.messages[0].content, /unnamed sentinel/);
    await run(['code-write', '--spec', 'write it', '--reference', 'named', '--output', 'out'], { cwd, env, fetcher });
    assert.match(payload.messages[0].content, /write it.*named content/s);
    assert.equal(await fs.readFile(path.join(cwd, 'out'), 'utf8'), 'answer');
    await assert.rejects(run(['code-write', '--spec', 'x', '--reference', 'named', '--output', 'out'], { cwd, env, fetcher: async () => { throw Error('test-key named content'); } }), /^Error: DeepSeek request failed$/);
    assert.equal(await fs.readFile(path.join(cwd, 'out'), 'utf8'), 'answer');
    await assert.rejects(run(['bulk-read', '--question', 'x'], { cwd, env, fetcher }), /missing required/);
    await fs.writeFile(path.join(cwd, 'harness.json'), '{"delegation":{"provider":"codex"}}');
    await assert.rejects(run(['bulk-read', '--question', 'x', '--file', 'named'], { cwd, env, fetcher }), /isolation is unavailable/);
    await fs.writeFile(path.join(cwd, 'harness.json'), '{}');
    await assert.rejects(run(['bulk-read', '--question', 'x', '--file', 'named'], { cwd, env, fetcher }), /isolation is unavailable/);
    await fs.writeFile(path.join(cwd, 'harness.json'), '{"delegation":{"provider":"deepseek"}}');
    await assert.rejects(run(['bulk-read', '--question', 'x', '--file', 'named'], { cwd, env: {}, fetcher }), /credential is unavailable/);
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
});
