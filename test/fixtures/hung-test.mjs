// DH-169: a deliberately hung test for test/test-timeout.test.mjs. Its name does not end in .test.mjs, so npm test never runs it.
// Without a positive --test-timeout the hung test is skipped, so a bare node --test (which loads every .mjs under test/) ends.
import test from 'node:test';

const limited = process.execArgv.some((a) => /^--test-timeout=[1-9]/.test(a));
// The timer holds the event loop until the limit aborts the test: with nothing pending, Node 22 fails the test at once
// ("the event loop has already resolved") instead of at its limit, since its timeout timer does not hold the loop.
test('never settles', { skip: limited ? false : 'needs --test-timeout=<ms>' }, (t) => new Promise(() => {
  const hold = setInterval(() => {}, 1000);
  t.signal.addEventListener('abort', () => clearInterval(hold));
}));
test('passes after the timed-out test', () => {});
