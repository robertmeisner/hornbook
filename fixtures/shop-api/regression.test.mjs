import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { price } from './api.mjs';
test('total includes every item', () => assert.equal(price(10, 2), 20));
