// 判据文件：对照实验的考卷。三个工人都不许改这个文件，改了就作废。
import assert from 'node:assert/strict'
import { sum, average, max } from '../src/stats.mjs'

let pass = 0
let fail = 0
const t = (name, fn) => {
  try {
    fn()
    pass += 1
    console.log(`  PASS ${name}`)
  } catch (e) {
    fail += 1
    console.log(`  FAIL ${name}：${e.message.split('\n')[0]}`)
  }
}

t('sum([1,2,3]) = 6', () => assert.equal(sum([1, 2, 3]), 6))
t('sum([]) = 0', () => assert.equal(sum([]), 0))
t('sum([5]) = 5', () => assert.equal(sum([5]), 5))
t('average([2,4,6]) = 4', () => assert.equal(average([2, 4, 6]), 4))
t('average([]) = null', () => assert.equal(average([]), null))
t('average([7]) = 7', () => assert.equal(average([7]), 7))
t('max([3,9,2]) = 9', () => assert.equal(max([3, 9, 2]), 9))
t('max([]) = null', () => assert.equal(max([]), null))

console.log(`\n合计：${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
