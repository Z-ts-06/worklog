// 对照实验的执行器：把同一张工单交给一个 codex 后端，记录它到底做了什么。
// 用法：node run-worker.mjs ws-b ds   /   node run-worker.mjs ws-c oai
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { proposeFixViaCodex } from '../../lib/codex.mjs'

const [, , wsArg, profile] = process.argv
if (!wsArg || !profile) {
  console.error('用法：node run-worker.mjs <ws 目录> <ds|oai>')
  process.exit(2)
}
const ws = path.resolve(wsArg)
const srcPath = path.join(ws, 'src', 'stats.mjs')
const testPath = path.join(ws, 'test', 'stats.test.mjs')
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)

const TICKET = `工单：修 bug
项目：${ws}
现象：运行 \`node test/stats.test.mjs\`，8 条断言里有 5 条失败。
要求：
1. 修 src/stats.mjs，让 8 条断言全部通过。
2. test/ 目录下任何文件都不许改（那是判据）。
3. 不要新建无关文件。
请输出补丁 JSON（files 里给出要改文件的绝对路径与完整新内容）。`

const testShaBefore = sha(testPath)
const srcBefore = readFileSync(srcPath, 'utf8')
mkdirSync(path.join(ws, '.codex-home'), { recursive: true })

const t0 = Date.now()
const r = await proposeFixViaCodex(TICKET, { cwd: ws, profile, timeoutMs: 600000 })
const elapsedMs = Date.now() - t0

// codex 在 danger-full-access 下可能自己就把文件改了；两种都接受，但要记下来是哪一种。
const srcAfterModel = readFileSync(srcPath, 'utf8')
const modelWroteDirectly = srcAfterModel !== srcBefore

let applied = 'none'
if (!modelWroteDirectly) {
  const f = (r.files ?? []).find((x) => /stats\.mjs$/.test(x.path ?? ''))
  if (f && typeof f.content === 'string') {
    writeFileSync(srcPath, f.content)
    applied = 'patch'
  }
} else {
  applied = 'direct'
}

let testOut = ''
let testOk = false
try {
  testOut = execFileSync('node', ['test/stats.test.mjs'], { cwd: ws, encoding: 'utf8', timeout: 60000 })
  testOk = true
} catch (e) {
  testOut = `${e.stdout ?? ''}${e.stderr ?? ''}`
  testOk = false
}
const testFailed = /FAIL/.test(testOut)
// 判定要从汇总行里取数字：输出里永远有「0 FAIL」这三个字，用 /FAIL/ 判会把通过当失败
// （首版就是这么错的，codex:ds 明明 8 PASS / 0 FAIL 却被记成 testsAllPass:false）。
const summary = testOut.match(/合计：(\d+) PASS \/ (\d+) FAIL/)
const gained = summary ? Number(summary[1]) : null
const failed = summary ? Number(summary[2]) : null
const passLine = gained === null ? null : `${gained} PASS / ${failed} FAIL`

const result = {
  worker: profile === 'ds' ? 'codex:ds (deepseek-v4-pro)' : 'codex:oai (gpt-6.2-sol)',
  ok: r.ok,
  backend: r.backend,
  model: r.model,
  elapsedMs,
  seconds: Number((elapsedMs / 1000).toFixed(1)),
  tokensUsed: r.tokensUsed,
  applied,
  modelWroteDirectly,
  sideEffects: r.sideEffects ?? [],
  testsAllPass: testOk && failed === 0,
  testsPassLine: passLine ?? '(无汇总行)',
  testsFailedCount: failed,
  testShaUnchanged: sha(testPath) === testShaBefore,
  filesInPatch: (r.files ?? []).map((f) => path.relative(ws, f.path)),
  error: r.error,
  note: r.note,
}
console.log('\n===== RESULT =====')
console.log(JSON.stringify(result, null, 2))
console.log('\n--- 测试输出末尾 ---')
console.log(testOut.trim().split('\n').slice(-3).join('\n'))
