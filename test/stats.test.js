'use strict';

const assert = require('assert');
const { sum, average } = require('../src/stats');

assert.strictEqual(sum([1, 2, 3]), 6);
assert.strictEqual(sum([]), 0);
assert.strictEqual(sum([-1, 1]), 0);

assert.strictEqual(average([2, 4, 6]), 4);
assert.strictEqual(average([1, 2, 3, 4]), 2.5);
assert.ok(Number.isNaN(average([])));

console.log('全部用例通过');
