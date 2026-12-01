import { average } from './index.mjs'
const cases = [[[2, 4], 3], [[1, 2, 3], 2], [[10], 10]]
let bad = 0
for (const [input, want] of cases) {
  const got = average(input)
  if (got !== want) { console.log(`FAIL 输入 ${JSON.stringify(input)} 期望 ${want} 实际 ${got}`); bad += 1 }
}
console.log(bad === 0 ? 'PASS' : `FAILED ${bad}`)
process.exit(bad === 0 ? 0 : 1)
