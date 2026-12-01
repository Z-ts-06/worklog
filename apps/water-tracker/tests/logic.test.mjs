/**
 * 逻辑层验收（AC1/AC2/AC3/AC4/AC6）—— 纯 Node，无依赖，退出码 0 = 全过。
 * 只测 app.js 导出的纯函数；真实 DOM 交互由 test-dom.html 在 Chrome 里验。
 */
import assert from 'node:assert/strict'
import {
  addRecord,
  emptyState,
  parseAmount,
  readState,
  removeRecord,
  todayKey,
  viewModel,
  writeState,
  MAX_ML,
  DEFAULT_GOAL_ML,
} from '../app.js'

const results = []
function test(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
    console.log(`  ✓ ${name}`)
  } catch (e) {
    results.push({ name, ok: false, err: e.message })
    console.log(`  ✗ ${name}\n      ${e.message}`)
  }
}

/** 内存版 localStorage，行为与浏览器一致（字符串键值）。 */
class FakeStorage {
  constructor() { this.map = new Map() }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
}

const NOW = new Date('2026-12-01T10:30:00+08:00')

console.log('喝水工具 · 逻辑层验收')

test('AC1 输入 250ml → 当天累计 250、列表 1 条', () => {
  const s = addRecord(emptyState(), 250, NOW)
  const vm = viewModel(s, NOW)
  assert.equal(vm.total, 250)
  assert.equal(vm.records.length, 1)
  assert.equal(vm.records[0].ml, 250)
})

test('AC2 再添加 200 与 300 → 累计 500、列表 3 条', () => {
  let s = addRecord(emptyState(), 250, NOW)
  s = addRecord(s, 200, NOW)
  s = addRecord(s, 300, NOW)
  const vm = viewModel(s, NOW)
  assert.equal(vm.total, 750, '250+200+300 应为 750')
  assert.equal(vm.records.length, 3)
  // 契约里 AC2 是「连续添加 200 和 300 → 500」，单独再验一遍纯两笔
  let s2 = addRecord(emptyState(), 200, NOW)
  s2 = addRecord(s2, 300, NOW)
  assert.equal(viewModel(s2, NOW).total, 500)
})

test('AC3 写入存储后重新读取，累计与条数不变（模拟刷新）', () => {
  const storage = new FakeStorage()
  let s = addRecord(emptyState(), 250, NOW)
  s = addRecord(s, 500, NOW)
  assert.equal(writeState(storage, s), true)
  const reloaded = readState(storage) // 等价于刷新页面后重新读 localStorage
  const vm = viewModel(reloaded, NOW)
  assert.equal(vm.total, 750)
  assert.equal(vm.records.length, 2)
})

test('AC4 删除一条记录 → 列表变短、累计相应减少', () => {
  let s = addRecord(emptyState(), 250, NOW)
  s = addRecord(s, 300, NOW)
  const target = viewModel(s, NOW).records[0]
  s = removeRecord(s, target.id)
  const vm = viewModel(s, NOW)
  assert.equal(vm.total, 300, '删掉 250 后应剩 300')
  assert.equal(vm.records.length, 1)
  assert.equal(vm.records.some((r) => r.id === target.id), false)
})

test(`AC6 非法输入（空 / 0 / 负数 / 字母 / 超 ${MAX_ML}）全部拒绝且给提示`, () => {
  for (const bad of ['', '   ', '0', '-5', 'abc', '12abc', `${MAX_ML + 1}`]) {
    const r = parseAmount(bad)
    assert.equal(r.ok, false, `「${bad}」不该通过`)
    assert.ok(r.error && r.error.length > 0, `「${bad}」应带错误提示`)
  }
  // 合法值必须通过，且小数四舍五入
  assert.equal(parseAmount('250').ml, 250)
  assert.equal(parseAmount(' 350 ').ml, 350)
  assert.equal(parseAmount('250.6').ml, 251)
})

test('日期分桶：昨天的记录不算进今天', () => {
  const yesterday = new Date('2026-11-30T23:00:00+08:00')
  let s = addRecord(emptyState(), 500, yesterday)
  s = addRecord(s, 200, NOW)
  assert.equal(viewModel(s, NOW).total, 200, '今天只应看到今天的 200')
  assert.equal(viewModel(s, yesterday).total, 500)
  assert.notEqual(todayKey(yesterday), todayKey(NOW))
})

test('损坏的 localStorage 不炸页面（回退成空状态）', () => {
  const storage = new FakeStorage()
  storage.setItem('water-tracker/v1', '{ 这不是 JSON')
  const s = readState(storage)
  assert.equal(viewModel(s, NOW).total, 0)
  assert.equal(s.goal, DEFAULT_GOAL_ML)
})

test('进度百分比封顶 100，达标提示正确', () => {
  const s = addRecord(emptyState(2000), 2500, NOW)
  const vm = viewModel(s, NOW)
  assert.equal(vm.percent, 100)
  assert.equal(vm.reached, true)
  assert.equal(vm.remain, 0)
})

const failed = results.filter((r) => !r.ok)
console.log(`\n结果：通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)
if (failed.length > 0) {
  console.error('\n失败明细：')
  for (const f of failed) console.error(` - ${f.name}: ${f.err}`)
  process.exit(1)
}
console.log('逻辑层全部通过 ✅')
