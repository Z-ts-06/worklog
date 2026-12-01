import assert from 'node:assert/strict'
import { average } from './avg.mjs'
assert.equal(average([2,4]), 3)
assert.equal(average([1]), 1)
assert.equal(average([-5,5]), 0)
console.log('avg test ok')
