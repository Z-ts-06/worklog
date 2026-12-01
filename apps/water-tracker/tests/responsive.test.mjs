/**
 * AC5 响应式 + 结构验收 —— 静态断言（不渲染，但能抓住真正会翻车的那几类问题）。
 *
 * 为什么是静态而不是真渲染：判断「有没有横向滚动条」需要真实布局引擎；
 * 这里改断「会导致横向溢出的那些写法」（固定宽度、缺 viewport、字号 < 16 触发 iOS 放大…），
 * 视觉确认交给 390x844 的真实截图（见 README 的验收记录）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8')
const css = readFileSync(path.join(ROOT, 'style.css'), 'utf8')
const js = readFileSync(path.join(ROOT, 'app.js'), 'utf8')

const results = []
const test = (name, fn) => {
  try {
    fn()
    results.push({ name, ok: true })
    console.log(`  ✓ ${name}`)
  } catch (e) {
    results.push({ name, ok: false, err: e.message })
    console.log(`  ✗ ${name}\n      ${e.message}`)
  }
}

console.log('喝水工具 · 响应式与结构验收（AC5）')

test('AC5-1 有 viewport meta（否则手机上按 980px 布局，等比缩小，字全变糊）', () => {
  assert.match(html, /<meta\s+name="viewport"\s+content="[^"]*width=device-width/i)
})

test('AC5-2 容器是流式宽度：有 max-width，不写死 width', () => {
  assert.match(css, /\.card\s*\{[^}]*max-width:\s*(4\d\d|5\d\d)px/s, '.card 应有 max-width')
  // 整份 CSS 里不允许出现「width: 4xx-9xx px」这类固定宽度（会撑出横向滚动）
  const fixed = [...css.matchAll(/(?<!max-)(?<!min-)\bwidth:\s*(\d{3,4})px/g)].map((m) => Number(m[1])).filter((n) => n > 390)
  assert.deepEqual(fixed, [], `出现了超过 390px 的固定宽度：${fixed.join(', ')}`)
})

test('AC5-3 输入框字号 ≥ 16px（iOS 小于 16px 会自动放大页面，体验立刻崩）', () => {
  const m = css.match(/\.input-row\s+input\s*\{[^}]*font-size:\s*(\d+)px/s)
  assert.ok(m, '找不到 .input-row input')
  assert.ok(Number(m[1]) >= 16, `实际 ${m[1]}px`)
})

test('AC5-4 触控目标 ≥ 44px（按钮与列表行）', () => {
  assert.match(css, /--tap:\s*44px/, '应定义 --tap: 44px')
  assert.match(css, /\.chip\s*\{[^}]*min-height:\s*var\(--tap\)/s, '.chip 应 min-height: var(--tap)')
  assert.match(css, /\.add\s*\{[^}]*min-height:\s*var\(--tap\)/s, '.add 应 min-height: var(--tap)')
  assert.match(css, /\.record\s*\{[^}]*min-height:\s*var\(--tap\)/s, '.record 应 min-height: var(--tap)')
})

test('AC5-5 窄屏有专门断点，且适配刘海屏安全区', () => {
  assert.match(css, /@media\s*\(max-width:\s*3\d\dpx\)/, '应有窄屏断点（≤375px）')
  assert.match(css, /env\(safe-area-inset-bottom\)/, '应处理 safe-area-inset-bottom')
})

test('跟随系统深色模式', () => {
  assert.match(css, /@media\s*\(prefers-color-scheme:\s*dark\)/, '缺深色模式媒体查询')
  assert.match(css, /color-scheme:\s*light dark/, '应声明 color-scheme')
})

test('HTML 引用的 id 全都在：app.js 要查的每个 id 都必须存在（防低级失联）', () => {
  const wanted = new Set([...js.matchAll(/getElementById\(\s*['"]([\w-]+)['"]/g)].map((m) => m[1]))
  const qsa = [...js.matchAll(/querySelectorAll\(\s*['"]\[data-ml\]['"]/g)]
  const missing = [...wanted].filter((id) => !new RegExp(`id="${id}"`).test(html))
  assert.deepEqual(missing, [], `index.html 缺少这些 id：${missing.join(', ')}`)
  if (qsa.length > 0) assert.match(html, /data-ml="\d+"/, 'app.js 用了 [data-ml]，HTML 里却没有对应按钮')
})

test('纯离线：不引任何外部资源（无 CDN/字体/图标请求）', () => {
  const external = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(external, [], `引入了外部资源：${external.join(', ')}`)
  assert.doesNotMatch(css, /@import|url\(\s*['"]?https?:/, 'CSS 里不应有外链')
})

test('页面用 type="module" 加载 app.js（与 app.js 的 export 语法匹配）', () => {
  assert.match(html, /<script\s+type="module"\s+src="app\.js">\s*<\/script>/)
})

const failed = results.filter((r) => !r.ok)
console.log(`\n结果：通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)
if (failed.length) {
  console.error('\n失败明细：')
  for (const f of failed) console.error(` - ${f.name}: ${f.err}`)
  process.exit(1)
}
console.log('响应式与结构验收全部通过 ✅')
