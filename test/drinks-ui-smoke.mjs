// drinks-ui-smoke.mjs —— 真浏览器冒烟：起本地静态服务 → headless Chrome → CDP 操作页面 → 断言
// 目的：补上"界面从来没被真点过"的空白。零依赖（Node 26 自带 WebSocket + http）。
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const SITE = join(ROOT, 'src', 'drinks')
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const SHOT = join(ROOT, 'worklog', 'bench', 'ui-smoke.png')

let pass = 0
let fail = 0
const results = []
const check = (name, cond, detail = '') => {
  if (cond) { pass += 1; results.push(`  ✓ ${name}`) } else { fail += 1; results.push(`  ✗ ${name}${detail ? ` → ${detail}` : ''}`) }
}

// ── 1. 静态服务（file:// 下 localStorage 行为不稳，用 http 更接近真实用法）
const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }
const server = createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]) === '/' ? '/index.html' : decodeURIComponent(req.url.split('?')[0])
  try {
    const body = readFileSync(join(SITE, rel))
    res.writeHead(200, { 'content-type': MIME[extname(rel)] || 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404).end('not found')
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

// ── 2. Chrome（铁律：不覆盖 HOME，只隔离 user-data-dir；补 mock keychain）
const PORT = 9411
const profile = `/tmp/drinks-smoke-${Date.now()}`
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--use-mock-keychain',
  '--password-store=basic',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--hide-scrollbars',
  '--window-size=430,900',
  'about:blank',
], { stdio: 'ignore', detached: false })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitJson(url, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const r = await fetch(url)
      if (r.ok) return await r.json()
    } catch { /* 还没起来 */ }
    await sleep(200)
  }
  throw new Error(`Chrome 没起来：${url}`)
}

// ── 3. 极简 CDP 客户端
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); this.events = [] }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl)
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = (e) => rej(new Error('ws error: ' + e.message)) })
    const c = new Cdp(ws)
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && c.waiting.has(msg.id)) {
        const { resolve, reject } = c.waiting.get(msg.id)
        c.waiting.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      } else if (msg.method) c.events.push(msg)
    }
    return c
  }
  send(method, params = {}) {
    const id = (this.id += 1)
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error(`CDP 超时：${method}`)) } }, 20000)
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text))
    return r.result.value
  }
  close() { try { this.ws.close() } catch { /* ignore */ } }
}

let cdp = null
try {
  await waitJson(`http://127.0.0.1:${PORT}/json/version`)
  const targets = await waitJson(`http://127.0.0.1:${PORT}/json/list`)
  const page = targets.find((t) => t.type === 'page')
  cdp = await Cdp.connect(page.webSocketDebuggerUrl)
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')

  // 收集页面 console 报错（页面崩溃/JS 异常必须被看见）
  const errors = []
  cdp.ws.onmessage = ((orig) => (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text)
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value).join(' '))
    return orig(ev)
  })(cdp.ws.onmessage)

  await cdp.send('Page.navigate', { url: `${base}/index.html` })
  await sleep(600)

  const title = await cdp.eval('document.title')
  check('页面真的被打开（标题=奶茶 · 咖啡记录）', title === '奶茶 · 咖啡记录', title)

  // ── 初始态
  check('初始今日杯数=0', (await cdp.eval(`document.getElementById('v-count').textContent`)) === '0')
  check('初始 localStorage 为空', (await cdp.eval(`localStorage.getItem('drinks.v1')`)) === null)

  // ── 记一杯：奶茶 / 大杯 / 五分糖 / 22 元
  await cdp.eval(`
    document.getElementById('type').value = '奶茶';
    document.getElementById('size').value = '大';
    document.getElementById('price').value = '22';
    document.getElementById('f').dispatchEvent(new Event('submit', { cancelable: true }));
    true;
  `)
  await sleep(120)
  const n1 = await cdp.eval(`JSON.parse(localStorage.getItem('drinks.v1')).length`)
  check('点「记一杯」后本地真的多了一条记录', n1 === 1, `实际 ${n1} 条`)
  check('今日杯数显示 1', (await cdp.eval(`document.getElementById('v-count').textContent`)) === '1')
  check('花费显示 ¥22', (await cdp.eval(`document.getElementById('v-cost').textContent`)) === '22')
  check('糖按 50g×1.3×50% 显示 32.5g', (await cdp.eval(`document.getElementById('v-sugar').textContent`)) === '32.5')
  check('咖啡因按 80×1.3 显示 104mg', (await cdp.eval(`document.getElementById('v-caf').textContent`)) === '104')
  check('糖超标时进度条进入警示态（class=over）', (await cdp.eval(`document.getElementById('b-sugar').classList.contains('over')`)) === true)
  check('今日清单里出现这一条（不再显示"还没有记录"）', (await cdp.eval(`document.getElementById('today').textContent.includes('奶茶')`)) === true)

  // ── 切糖度到全糖再记一杯，验证交互真的改变了估算
  await cdp.eval(`
    document.querySelector('#sugar button[data-v="100"]').click();
    document.getElementById('type').value = '咖啡';
    document.getElementById('size').value = '中';
    document.getElementById('price').value = '15';
    document.getElementById('f').dispatchEvent(new Event('submit', { cancelable: true }));
    true;
  `)
  await sleep(120)
  check('两杯后杯数=2', (await cdp.eval(`document.getElementById('v-count').textContent`)) === '2')
  check('咖啡因累加到 204mg（104+100）', (await cdp.eval(`document.getElementById('v-caf').textContent`)) === '204')
  check('花费累加到 ¥37', (await cdp.eval(`document.getElementById('v-cost').textContent`)) === '37')
  check('选全糖按钮呈现选中态（class=on）', (await cdp.eval(`document.querySelector('#sugar button[data-v="100"]').classList.contains('on')`)) === true)

  // ── 刷新后数据不丢（localStorage 持久化）
  await cdp.send('Page.reload')
  await sleep(700)
  check('刷新后仍是 2 杯（数据落盘了）', (await cdp.eval(`document.getElementById('v-count').textContent`)) === '2')

  // ── 删除一条
  await cdp.eval(`document.querySelector('#today [data-del]').click(); true;`)
  await sleep(120)
  check('点删除后剩 1 杯', (await cdp.eval(`document.getElementById('v-count').textContent`)) === '1')
  check('localStorage 同步缩到 1 条', (await cdp.eval(`JSON.parse(localStorage.getItem('drinks.v1')).length`)) === 1)

  // ── 最近 7 天：7 块，今天那块带 today 标记，有记录的那天带 has 标记
  check('最近 7 天渲染 7 块', (await cdp.eval(`document.getElementById('spark').children.length`)) === 7)
  check('今天那一块标了「今天」', (await cdp.eval(`document.querySelector('#spark .day.today span').textContent`)) === '今天')
  check('有记录的那天标了 has（视觉上高亮）', (await cdp.eval(`document.querySelectorAll('#spark .day.has').length`)) === 1)

  // ── 页面无 JS 报错
  check('整个过程页面没有 JS 异常', errors.length === 0, errors.slice(0, 2).join(' | '))

  // ── 手机视口不横向滚动（375 / 390 两档都测）
  for (const [w, h] of [[375, 667], [390, 844]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true })
    await sleep(200)
    const m = await cdp.eval(`({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth})`)
    check(`${w}px 视口下没有横向滚动（scrollWidth ${m.sw} ≤ clientWidth ${m.cw}）`, m.sw <= m.cw + 1, `溢出 ${m.sw - m.cw}px`)
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride')

  // ── 截图留证
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
  mkdirSync(dirname(SHOT), { recursive: true })
  writeFileSync(SHOT, Buffer.from(shot.data, 'base64'))
  check('截图已保存（worklog/bench/ui-smoke.png）', true)
} catch (e) {
  fail += 1
  results.push(`  ✗ 运行异常 → ${e.message}`)
} finally {
  cdp?.close()
  chrome.kill('SIGKILL')
  server.close()
}

console.log('\n[真浏览器冒烟] 奶茶·咖啡记录')
for (const line of results) console.log(line)
console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail === 0 ? 0 : 1)
