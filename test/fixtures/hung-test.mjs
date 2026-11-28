// DH-169: a deliberately hung test for test/test-timeout.test.mjs. Its name does not end in .test.mjs, so npm test never runs it.
// Without a positive --test-timeout the hung test is skipped, so a bare node --test (which loads every .mjs under test/) ends.
import test from 'node:test';

const limited = process.execArgv.some((a) => /^--test-timeout=[1-9]/.test(a));
// The limit is the test's own: Node 20 and 22 apply --test-timeout to the whole file as well, from before the file's process
// starts, so a file limit equal to the test's would end the file before the test's limit fires and the next test could run.
// The timer holds the event loop until the limit aborts the test: with nothing pending, Node 22 fails the test at once
// ("the event loop has already resolved") instead of at its limit, since its timeout timer does not hold the loop.
test('never settles', { skip: limited ? false : 'needs --test-timeout=<ms>', timeout: 500 }, (t) => new Promise(() => {
  const hold = setInterval(() => {}, 1000);
  t.signal.addEventListener('abort', () => clearInterval(hold));
}));
test('passes after the timed-out test', () => {});
