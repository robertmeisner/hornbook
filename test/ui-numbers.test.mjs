// DH-1836: the one form of each kind of number on every hb ui view (src/ui-numbers.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import { duration, money, percent, tokenText, tokens } from '../src/ui-numbers.mjs';

test('money reads in dollars and cents, and a cost above zero is never shown as free', () => {
  for (const [usd, want] of [[0.5, '$0.50'], [0.12, '$0.12'], [0.4321, '$0.43'], [0.25, '$0.25'], [1.27, '$1.27'], [0.929, '$0.93'], [643.704627, '$643.70'], [0, '$0.00'], [0.005, '$0.01']]) {
    assert.equal(money(usd), want, `${usd}`);
  }
  assert.equal(money(0.004), 'under $0.01', 'a tiny cost is not $0.00');
  assert.equal(money(null), null, 'no figure is no text');
});

test('a token count reads short, with its exact count on hover', () => {
  for (const [n, want] of [[0, '0'], [540, '540'], [999, '999'], [1000, '1.0k'], [1500, '1.5k'], [6_500_000, '6.5M'], [1_174_792_072, '1.2B'], [999_950, '1.0M'], [999_949, '999.9k']]) {
    assert.equal(tokenText(n), want, `${n}`);
  }
  assert.equal(tokens(1500), '<span title="1,500 tokens">1.5k</span>');
  assert.equal(tokens(1_174_792_072), '<span title="1,174,792,072 tokens">1.2B</span>');
});

test('a duration reads in the shared form, and a time above zero is never shown as zero', () => {
  for (const [ms, want] of [[0, '0 s'], [300, 'under 1 s'], [499, 'under 1 s'], [500, '1 s'], [2000, '2 s'], [45_000, '45 s'], [120_000, '2 min 00 s'], [450_000, '7 min 30 s'], [575_000, '9 min 35 s'], [3_900_000, '1 h 05 min'], [9_000_000, '2 h 30 min']]) {
    assert.equal(duration(ms), want, `${ms} ms`);
  }
  for (const bad of [-1, NaN, Infinity]) assert.equal(duration(bad), null, `${bad} has no duration`);
});

test('duration stays self-contained, as the page clocks run its own source in the browser', () => {
  const copy = new Function(`return ${duration}`)();
  assert.equal(copy(575_000), '9 min 35 s');
  assert.equal(copy(300), 'under 1 s');
});

test('a percentage is a whole number with no space before the sign', () => {
  for (const [points, want] of [[64.2, '64%'], [93.07, '93%'], [25, '25%'], [-25, '-25%'], [0, '0%'], [-0.3, '0%']]) assert.equal(percent(points), want, `${points}`);
});
