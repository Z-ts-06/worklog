#!/usr/bin/env node
/**
 * run-dom-test.mjs —— 用真实 Chrome 跑 DOM 验收（AC1/AC2/AC3/AC4/AC6）
 *
 * 为什么不能直接开 file://：Chrome 默认禁止 file:// 加载 ES module（跨源限制），
 * 页面会停在 WATER-PENDING。所以这里起一个只读静态服务（临时端口）再让 Chrome 访问。
 *
 * 退出码 0 = 页面输出 WATER-ALL-PASS；否则 1 并打印失败原因。
 * 用法：node tests/run-dom-test.mjs [--keep]
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..') // apps/water-tracker
const CHROME =
  process.env.CHROME_BIN ??
  (existsSync(path.join(process.env.HOME ?? '', '.dsh/bin/chrome-shot'))
    ? path.join(process.env.HOME, '.dsh/bin/chrome-shot')
    : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

const server = createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '')
  const file = path.join(APP_DIR, rel)
  if (!file.startsWith(APP_DIR)) {
    res.writeHead(403).end('forbidden')
    return
  }
  try {
    const body = readFileSync(file)
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
    res.end(body)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('404')
  }
})

await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const url = `http://127.0.0.1:${port}/tests/test-dom.html`

function run(cmd, args, timeoutMs = 60_000) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out, err })
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: -1, out, err: String(e) })
    })
  })
}

const chromeArgs = (target) => [
  '--headless',
  '--no-sandbox',
  '--disable-breakpad',
  '--disable-crash-reporter',
  `--user-data-dir=${path.join(process.env.TMPDIR ?? '/tmp', 'water-domtest-profile')}`,
  '--no-first-run',
  '--hide-scrollbars',
  '--virtual-time-budget=6000',
  '--dump-dom',
  target,
]

const { code, out, err } = await run(CHROME, chromeArgs(url))

// 只看页面真实渲染出来的那个元素，别被源码里的字符串骗了
const m = out.match(/<div id="probe-result">([^<]*)<\/div>/)
const verdict = m ? m[1].trim() : ''

// 第二关：真布局检查（390×844 视口下不许横向溢出）——用同源 iframe 量 scrollWidth
const layout = await run(CHROME, chromeArgs(`http://127.0.0.1:${port}/tests/overflow.html`))
const lm = layout.out.match(/<div id="probe-result">([^<]*)<\/div>/)
const layoutVerdict = lm ? lm[1].trim() : ''

server.close()

if (verdict.startsWith('WATER-ALL-PASS') && layoutVerdict.startsWith('LAYOUT-ALL-PASS')) {
  console.log(`DOM 验收通过：${verdict}`)
  console.log(`布局验收通过：${layoutVerdict}（390×844 视口）`)
  console.log('（用真实 Chrome dump-dom + 同源 iframe 量 scrollWidth）')
  process.exit(0)
}

console.error('DOM / 布局验收失败')
console.error(`  交互判定：${verdict || '（没找到 #probe-result，可能模块没执行）'}`)
console.error(`  布局判定：${layoutVerdict || '（没找到布局结论）'}`)
if (code !== 0) console.error(`  Chrome 退出码 ${code}`)
const hint = err.split('\n').filter((l) => /error|Error|fail/i.test(l)).slice(0, 3).join('\n')
if (hint) console.error(`  Chrome 报错：\n${hint}`)
process.exit(1)
