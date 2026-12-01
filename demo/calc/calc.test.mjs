import { divide } from './calc.mjs'
const cases = [[[6, 3], 2], [[10, 2], 5], [[9, 3], 3]]
let bad = 0
for (const [input, want] of cases) {
  const got = divide(...input)
  if (got !== want) { console.log(`FAIL divide(${input.join(', ')}) 期望 ${want} 实际 ${got}`); bad += 1 }
}
console.log(bad === 0 ? 'PASS' : `FAILED ${bad}`)
process.exit(bad === 0 ? 0 : 1)
