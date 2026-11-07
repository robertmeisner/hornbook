// DH-169: a deliberately hung test for test/test-timeout.test.mjs. Its name does not end in .test.mjs, so npm test never runs it.
// Without a positive --test-timeout the hung test is skipped, so a bare node --test (which loads every .mjs under test/) ends.
import test from 'node:test';

const limited = process.execArgv.some((a) => /^--test-timeout=[1-9]/.test(a));
test('never settles', { skip: limited ? false : 'needs --test-timeout=<ms>' }, () => new Promise(() => {}));
test('passes after the timed-out test', () => {});
