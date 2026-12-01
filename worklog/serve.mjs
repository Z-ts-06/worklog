#!/usr/bin/env node
/**
 * serve.mjs —— 把台账变成一个"能看见"的本地网页（零依赖，只用 node:http）
 *
 * 为什么需要它：run.mjs 全是命令行，用户看不到系统到底在干什么。这个服务把
 * 同一份台账渲染成网页，浏览器里自动刷新 —— 看得见的进度，不是听我说。
 *
 * 它只读：不写台账、不改任务状态、不调任何模型。关掉浏览器/关掉进程就等于关掉。
 *
 * 用法：
 *   node worklog/serve.mjs              # 默认 127.0.0.1:7788，自动开浏览器
 *   node worklog/serve.mjs --port 8080  # 换端口
 *   node worklog/serve.mjs --no-open    # 不自动开浏览器（给后台/截图用）
 *   node worklog/serve.mjs --once       # 只渲染一次 board.html 然后退出
 */
import { createServer } from 'node:http'
import { writeFileSync, readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import path from 'node:path'

import { listTasks, readTask, evidenceSummary, TASKS } from './lib/ledger.mjs'
import { renderBoard } from './lib/board.mjs'
import { speedStats } from './lib/memory.mjs'

const argv = process.argv.slice(2)
const has = (f) => argv.includes(f)
const val = (f, d) => {
  const i = argv.indexOf(f)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d
}

const PORT = Number(val('--port', process.env.WORKLOG_UI_PORT ?? 7788))
const REFRESH_SEC = Number(val('--refresh', 5))
const openBrowser = !has('--no-open') && !has('--once')

const escHtml = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

/** 任务详情页：直接展示台账原文（时间线、合同、证据、报告都在里面）。 */
function taskPage(id) {
  const file = path.join(TASKS, `${id}.md`)
  let body
  try {
    body = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escHtml(id)}</title>
<style>
  :root { color-scheme: light dark }
  body { font: 14px/1.65 -apple-system, "PingFang SC", sans-serif; margin: 24px auto; max-width: 960px; padding: 0 20px }
  pre { white-space: pre-wrap; word-break: break-word; background: rgba(127,127,127,.08); padding: 16px; border-radius: 8px }
  a { color: #2563eb }
</style></head><body>
<p><a href="/">← 回到看板</a></p>
<h2>${escHtml(id)}</h2>
<pre>${escHtml(body)}</pre>
</body></html>`
}

/** 渲染一次看板；每次请求都重新读盘，所以页面永远是当前状态。 */
function render() {
  const tasks = listTasks()
  let html = renderBoard({ tasks, readTask, evidenceSummary, speedStats })
  // 把任务号变成可点的链接（board.mjs 是纯静态渲染，这里只做一次无侵入的替换）
  for (const t of tasks) html = html.replaceAll(`<td class="mono">${t.id}</td>`, `<td class="mono"><a href="/task/${t.id}">${t.id}</a></td>`)
  const banner = `
<div style="position:sticky;top:0;z-index:9;background:#111827;color:#f9fafb;padding:10px 16px;margin:-32px -20px 24px;display:flex;gap:16px;align-items:center;flex-wrap:wrap;font-size:13px">
  <b style="font-size:14px">工作流实时看板</b>
  <span style="opacity:.75">只读 · 每 ${REFRESH_SEC}s 自动刷新 · 关闭本页即停止</span>
  <span style="margin-left:auto;opacity:.75" id="clock">${new Date().toLocaleTimeString('zh-CN')}</span>
</div>`
  // 自动刷新：失败也不弹窗，安静重试（本地服务重启时不会白屏卡死）
  const script = `
<script>
  setTimeout(() => location.reload(), ${REFRESH_SEC * 1000})
  setInterval(() => { const c = document.getElementById('clock'); if (c) c.textContent = new Date().toLocaleTimeString('zh-CN') }, 1000)
</script>`
  return html.replace('<body>', '<body>' + banner).replace('</body>', script + '</body>')
}

/** 给程序/截图用的机器可读状态。 */
function snapshot() {
  const tasks = listTasks()
  return {
    ok: true,
    at: new Date().toISOString(),
    count: tasks.length,
    by_state: tasks.reduce((a, t) => ({ ...a, [t.当前]: (a[t.当前] ?? 0) + 1 }), {}),
    tasks: tasks.map((t) => {
      const ev = evidenceSummary(t.id)
      return { id: t.id, state: t.当前, mode: t.模式, risk: t.风险, need: t.需求, pass: ev.pass, fail: ev.fail }
    }),
  }
}

if (has('--once')) {
  const file = path.join('worklog', 'board.html')
  writeFileSync(file, render())
  console.log(JSON.stringify({ ok: true, file: path.resolve(file), note: '静态看板已生成，双击即可打开' }, null, 2))
  process.exit(0)
}

const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(JSON.stringify(snapshot(), null, 2))
    }
    if (url.pathname.startsWith('/task/')) {
      const id = decodeURIComponent(url.pathname.slice('/task/'.length))
      const page = taskPage(id)
      if (!page) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        return res.end(`没有这个任务：${id}`)
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(page)
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(render())
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('not found（只有 /、/task/<id>、/api/state）')
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(`渲染失败：${e.message}`)
  }
})

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(JSON.stringify({ ok: false, error: `端口 ${PORT} 被占用，换一个：--port 7789` }, null, 2))
    process.exit(1)
  }
  throw e
})

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}`
  console.log(
    JSON.stringify(
      {
        ok: true,
        url,
        api: `${url}/api/state`,
        tasks_dir: TASKS,
        note: '浏览器打开上面的 url 就是可视化看板；Ctrl-C 结束',
      },
      null,
      2,
    ),
  )
  if (openBrowser) {
    execFile('open', [url], () => {}) // 打不开就算了，url 已经打印出来了
  }
})
