import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';

describe('task format', () => {
  test('version ignores CRLF, BOM and trailing whitespace but sees normative edits', () => {
    const t = renderTask({ id: 'DH-1', title: 'x', status: 'IDEA', po: 'human:a', paths: ['src'] }, { description: 'Do it.', acceptance: [{ checked: false, text: 'works' }], dod: [] });
    const v = taskVersion(parseTask(t));
    assert.equal(taskVersion(parseTask(`﻿${t.replace(/\n/g, '\r\n').replace('Do it.', 'Do it.   ')}`)), v);
    assert.equal(taskVersion(parseTask(t.replace('status: IDEA', 'status: READY'))), v, 'status is not normative');
    assert.notEqual(taskVersion(parseTask(t.replace('Do it.', 'Do more.'))), v);
    assert.notEqual(taskVersion(parseTask(t.replace('human:a', 'human:b'))), v);
  });
});
