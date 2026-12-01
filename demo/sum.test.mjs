import { sum } from './sum.mjs'
const cases = [
  [[1, 2, 3], 6],
  [[-5, 5], 0],
  [[], 0],
  [[7], 7],
]
let bad = 0
for (const [input, want] of cases) {
  const got = sum(input)
  if (got !== want) {
    console.log(`FAIL ${JSON.stringify(input)} got=${got} want=${want}`)
    bad += 1
  }
}
console.log(bad === 0 ? 'PASS 全部用例通过' : `FAILED ${bad} 条`)
process.exit(bad === 0 ? 0 : 1)
