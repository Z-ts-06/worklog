// 静态结构与"不依赖外网"检查（不需要浏览器，纯读文件断言）
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const p = new URL('../src/drinks/index.html', import.meta.url)
const html = readFileSync(p, 'utf8')
let pass = 0, fail = 0
const t = (n, f) => { try { f(); pass++; console.log('  ✓', n) } catch (e) { fail++; console.log('  ✗', n, '→', e.message) } }

console.log('\n[1] 基本骨架')
t('有 viewport meta（手机上不会被缩成桌面版）', () => assert.match(html, /<meta name="viewport" content="width=device-width/))
t('声明 lang="zh-CN" 与 charset=utf-8', () => { assert.match(html, /lang="zh-CN"/); assert.match(html, /charset="utf-8"/) })
t('单文件：没有任何外部 script/link 引用（离线可用）', () => {
  assert.doesNotMatch(html, /<script[^>]+src=/i)
  assert.doesNotMatch(html, /<link[^>]+href=/i)
  assert.doesNotMatch(html, /https?:\/\//, '不允许出现外网地址')
})
t('深色模式自适应（prefers-color-scheme）', () => assert.match(html, /prefers-color-scheme:\s*dark/))

console.log('\n[2] 关键交互元素齐全')
for (const id of ['type', 'size', 'sugar', 'price', 'note', 'f', 'v-count', 'v-cost', 'v-sugar', 'v-caf', 'b-sugar', 'b-caf', 'spark', 'today', 'all', 'csv', 'clear']) {
  t(`元素 #${id} 存在`, () => assert.match(html, new RegExp(`id="${id}"`)))
}
t('糖度五档按钮（无糖/三分/五分/七分/全糖）', () => {
  const pcts = [...html.matchAll(/data-v="(\d+)"/g)].map((m) => m[1])
  assert.deepEqual(pcts, ['0', '30', '50', '70', '100'])
})
t('杯型三档（小/中/大）', () => { for (const s of ['小', '中', '大']) assert.ok(html.includes(`<option value="${s}">`)) })

console.log('\n[3] 数据安全与持久化')
t('使用 localStorage 持久化，key 固定为 drinks.v1', () => assert.match(html, /const KEY = 'drinks\.v1'/))
t('清空需要二次确认（confirm），防误删', () => assert.match(html, /confirm\(/))
t('CSV 导出带 BOM（Excel 打开中文不乱码）', () => assert.match(html, /\\ufeff/))
t('删除走 data-del 事件委托', () => assert.match(html, /data-del/))

console.log('\n[4] 可访问性与手机布局')
t('删除按钮有 aria-label', () => assert.match(html, /aria-label="删除"/))
t('禁止横向滚动风险：body 有 max-width 与盒模型重置', () => {
  assert.match(html, /box-sizing:border-box/)
  assert.match(html, /max-width:560px/)
})

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail === 0 ? 0 : 1)
