// DH-1029: SECURITY.md names the private disclosure channel, the supported versions and the response expectations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const file = path.resolve(import.meta.dirname, '..', 'SECURITY.md');
const text = () => fs.readFileSync(file, 'utf8');

test('SECURITY.md is at the repository root with the five sections', () => {
  assert.ok(fs.existsSync(file), 'SECURITY.md is at the repository root');
  const body = text();
  assert.match(body, /^# Security Policy$/m);
  assert.deepEqual(body.match(/^## .+$/gm), [
    '## What counts as a security vulnerability',
    '## Reporting a vulnerability',
    '## Supported versions',
    '## Dependencies',
    '## Response expectations',
  ]);
});

test('SECURITY.md names GitHub private vulnerability reporting and states the supported-version policy', () => {
  const body = text();
  assert.match(body, /private vulnerability reporting/i);
  assert.match(body, /latest release/i);
  assert.match(body, /older releases/i);
});

test('SECURITY.md acknowledges a report and promises a fix or mitigation in the next release', () => {
  const body = text();
  assert.match(body, /acknowledge a report within a few days/i);
  assert.match(body, /fix or a mitigation in the next release/i);
});

test('SECURITY.md contains no email-shaped text', () => {
  assert.doesNotMatch(text(), /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, 'reports use GitHub private vulnerability reporting, not an email address');
});
