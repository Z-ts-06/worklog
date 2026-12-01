import { average } from './avg.mjs'

const cases = [
  [[2, 4], 3],
  [[1, 2, 3], 2],
  [[10], 10],
  [[0, 0], 0],
]

let bad = 0
for (const [input, want] of cases) {
  const got = average(input)
  if (got !== want) {
    console.log(`FAIL ${JSON.stringify(input)} got=${got} want=${want}`)
    bad += 1
  }
}
console.log(bad === 0 ? 'PASS 全部用例通过' : `FAILED ${bad} 条`)
process.exit(bad === 0 ? 0 : 1)
