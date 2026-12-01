// 从 HTML 里抽出 LOGIC 段（同一份代码，不复制、不会漂移），在 Node 里跑断言
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const html = readFileSync(new URL('../src/drinks/index.html', import.meta.url), 'utf8')
const m = html.match(/\/\* LOGIC-START \*\/([\s\S]*?)\/\* LOGIC-END \*\//)
assert.ok(m, 'HTML 里必须存在 LOGIC-START / LOGIC-END 标记段')
const factory = new Function(`${m[1]}; return { estimate, summarize, limitStatus, streak, dailySeries, toCsv, dayKey, SUGAR_BASE, CAF_BASE, SIZE_FACTOR, LIMITS }`)
const L = factory()

let pass = 0, fail = 0
const t = (name, fn) => {
  try { fn(); pass += 1; console.log('  ✓', name) } catch (e) { fail += 1; console.log('  ✗', name, '→', e.message) }
}

console.log('\n[1] 估算公式')
t('奶茶 大杯 五分糖 → 糖 32.5g / 咖啡因 104mg', () => {
  const r = L.estimate({ type: '奶茶', size: '大', sugarPct: 50, price: 22 })
  assert.equal(r.sugarG, 32.5); assert.equal(r.caffeineMg, 104); assert.equal(r.cost, 22)
})
t('咖啡 中杯 全糖 → 咖啡因 100mg（咖啡本身无糖）', () => {
  const r = L.estimate({ type: '咖啡', size: '中', sugarPct: 100, price: 0 })
  assert.equal(r.sugarG, 0); assert.equal(r.caffeineMg, 100)
})
t('小杯 无糖 纯茶 → 糖 0 / 咖啡因 30mg', () => {
  const r = L.estimate({ type: '纯茶', size: '小', sugarPct: 0 })
  assert.equal(r.sugarG, 0); assert.equal(r.caffeineMg, 30)
})
t('糖度越界（150 / -20）被夹到 0~100，不产生负数糖', () => {
  assert.ok(L.estimate({ type: '奶茶', size: '中', sugarPct: 150 }).sugarG === 50)
  assert.ok(L.estimate({ type: '奶茶', size: '中', sugarPct: -20 }).sugarG === 0)
})

console.log('\n[2] 当日汇总')
const now = new Date('2026-12-01T20:00:00+08:00').getTime()
const entries = [
  { id: 'a', at: new Date('2026-12-01T09:30:00+08:00').toISOString(), type: '咖啡', size: '中', sugarPct: 0, price: 15 },
  { id: 'b', at: new Date('2026-12-01T15:10:00+08:00').toISOString(), type: '奶茶', size: '大', sugarPct: 50, price: 22 },
  { id: 'c', at: new Date('2026-11-30T15:10:00+08:00').toISOString(), type: '奶茶', size: '中', sugarPct: 100, price: 18 },
]
t('只统计今天：2 杯 / 糖 32.5g / 咖啡因 204mg / ¥37', () => {
  const s = L.summarize(entries, now)
  assert.equal(s.count, 2); assert.equal(s.sugarG, 32.5); assert.equal(s.caffeineMg, 204); assert.equal(s.cost, 37)
})
t('空记录返回全 0', () => {
  const s = L.summarize([], now)
  assert.deepEqual(s, { count: 0, sugarG: 0, caffeineMg: 0, cost: 0 })
})

console.log('\n[3] 限额判定')
t('糖 32.5g 超 25g 上限 → over=true，进度条 100%（不溢出）', () => {
  const st = L.limitStatus({ sugarG: 32.5, caffeineMg: 204, cost: 0 })
  assert.equal(st.sugar.over, true); assert.equal(st.sugar.pct, 100); assert.equal(st.caffeine.over, false)
})
t('咖啡因 400mg 边界：正好 400 不算超', () => {
  assert.equal(L.limitStatus({ sugarG: 0, caffeineMg: 400, cost: 0 }).caffeine.over, false)
})

console.log('\n[4] 连续天数')
t('今天+昨天+前天都有 → 连续 3 天', () => {
  const es = [
    { at: new Date('2026-12-01T10:00:00+08:00').toISOString() },
    { at: new Date('2026-11-30T10:00:00+08:00').toISOString() },
    { at: new Date('2026-11-29T10:00:00+08:00').toISOString() },
  ]
  assert.equal(L.streak(es, now), 3)
})
t('今天还没喝但昨天前天有 → 连续 2 天（不因今天空白而断）', () => {
  const es = [
    { at: new Date('2026-11-30T10:00:00+08:00').toISOString() },
    { at: new Date('2026-11-29T10:00:00+08:00').toISOString() },
  ]
  assert.equal(L.streak(es, now), 2)
})
t('断档（11-29 与 11-30 有，11-28 没有）→ 只数到 2', () => {
  const es = [
    { at: new Date('2026-11-30T10:00:00+08:00').toISOString() },
    { at: new Date('2026-11-29T10:00:00+08:00').toISOString() },
    { at: new Date('2026-11-27T10:00:00+08:00').toISOString() },
  ]
  assert.equal(L.streak(es, now), 2)
})
t('没有记录 → 0 天', () => assert.equal(L.streak([], now), 0))

console.log('\n[5] 30 天序列')
t('返回 30 个点，最后一个是今天，今天的杯数正确', () => {
  const s = L.dailySeries(entries, now, 30)
  assert.equal(s.length, 30)
  assert.equal(s[29].day, L.dayKey(now))
  assert.equal(s[29].count, 2)
  assert.equal(s[28].count, 1)
})

console.log('\n[6] CSV 导出')
t('表头 8 列，行数 = 记录数 + 1，含 BOM 以外的可解析内容', () => {
  const csv = L.toCsv(entries)
  const lines = csv.split('\n')
  assert.equal(lines.length, entries.length + 1)
  assert.equal(lines[0].split(',').length, 8)
  assert.ok(lines[1].includes('咖啡'))
})
t('备注里的引号/逗号被清洗，不会破坏列结构', () => {
  const csv = L.toCsv([{ at: new Date().toISOString(), type: '奶茶', size: '中', sugarPct: 50, price: 10, note: 'a,b"c' }])
  assert.equal(csv.split('\n')[1].split(',').length, 8)
})

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail === 0 ? 0 : 1)
