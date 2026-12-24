import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runGitEnv } from '../src/integrate.mjs';
import { mkRepo } from './check-reuse-fixture.mjs';

const chat = Object.freeze({ CLAUDE_PROJECT_DIR: 'caller-checkout', CLAUDE_SESSION_ID: 'session-42' });

test('build checks inherit the session ID but not the chat project', () => {
  const r = mkRepo();
  Object.assign(r.env, chat);
  delete r.env.NODE_OPTIONS;
  r.setConfig({ test: `node -e "console.log(JSON.stringify([process.env.CLAUDE_PROJECT_DIR, process.env.CLAUDE_SESSION_ID]))"` });
  const result = r.gate('verify');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(r.out, 'check-test.log'), 'utf8').trim(), '[null,"session-42"]');
});

test('lane checks and fresh and resumed workflows inherit the session ID but not the chat project', () => {
  const env = runGitEnv(process.cwd(), 'no-release', { ...chat });
  assert.equal(env.CLAUDE_SESSION_ID, chat.CLAUDE_SESSION_ID);
  assert.equal(env.CLAUDE_PROJECT_DIR, undefined);
});
