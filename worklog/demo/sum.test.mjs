import assert from 'node:assert'
import { sum, average } from './sum.mjs'

assert.equal(sum([1, 2, 3]), 6, 'sum([1,2,3]) 应为 6')
assert.equal(sum([]), 0, 'sum([]) 应为 0')
assert.equal(sum([-5, 5]), 0, 'sum([-5,5]) 应为 0')
assert.equal(average([2, 4]), 3, 'average([2,4]) 应为 3')

console.log('全部断言通过')
