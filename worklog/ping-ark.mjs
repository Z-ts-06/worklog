#!/usr/bin/env node
/**
 * ping-ark.mjs —— 方舟链路体检（只读，不打钱、不改文件）
 *
 * 为什么单独一个脚本：run.mjs 没有 arks/ping 子命令（我上一版清单写错了），
 * 而"豆包到底通没通"是每次排查的第一个问题，值得一个一行的入口。
 *
 * 用法：node worklog/ping-ark.mjs [model ...]
 *   node worklog/ping-ark.mjs                                  # 默认查主力 + 两个备胎 id
 *   node worklog/ping-ark.mjs doubao-seed-2-1-lite-260915      # 只查指定模型
 * 退出码：全部 200 → 0；有失败 → 1（可直接写进证据链）
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const DEFAULT_MODELS = [
  process.env.DOUBAO_MODEL ?? 'doubao-seed-2-1-pro-260915',
  process.env.DOUBAO_FALLBACK_MODEL ?? 'doubao-seed-2-1-lite-260915',
]

function arkKey() {
  if (process.env.ARK_API_KEY) return process.env.ARK_API_KEY
  const home = process.env.DSH_HOME ?? path.join(homedir(), '.dsh')
  const file = path.join(home, '.credentials.yaml')
  if (!existsSync(file)) return null
  const m = readFileSync(file, 'utf8').match(/ARK_API_KEY:\s*(\S+)/)
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null
}

const base = process.env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3'
const key = arkKey()
if (!key) {
  console.log(JSON.stringify({ ok: false, error: '缺 ARK_API_KEY（~/.dsh/.credentials.yaml 里没有）' }, null, 2))
  process.exit(1)
}

const models = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_MODELS
const results = []

const s = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } }).catch((e) => ({ status: 'ERR', err: e }))
results.push({ probe: 'GET /models', status: s.status, note: s.status === 200 ? 'key 有效' : 'key 无效或网络不通' })

for (const model of models) {
  const t0 = Date.now()
  let status = 'ERR'
  let note = ''
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 4 }),
    })
    status = r.status
    const text = await r.text()
    if (status === 200) note = '可用'
    else {
      const err = (() => {
        try {
          return JSON.parse(text).error
        } catch {
          return null
        }
      })()
      note = err ? `${err.code}：${err.message}` : text.slice(0, 200)
    }
  } catch (e) {
    note = String(e.message ?? e)
  }
  results.push({ probe: model, status, ms: Date.now() - t0, note: note.slice(0, 260) })
}

const ok = results.every((r) => r.status === 200)
console.log(JSON.stringify({ ok, at: new Date().toISOString(), results }, null, 2))
process.exit(ok ? 0 : 1)
