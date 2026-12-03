// 三方对照实验的验收脚本：不是"看文件存不存在"，是真的重跑三份工位的测试。
// 用法：node worklog/bench/exp-three-way/check-three-way.mjs
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)
const baseTestSha = sha(path.join(HERE, 'base/test/stats.test.mjs'))

let fail = 0
const check = (name, fn) => {
  try {
    const detail = fn()
    console.log(`  PASS ${name}${detail ? `（${detail}）` : ''}`)
  } catch (e) {
    fail += 1
    console.log(`  FAIL ${name}：${e.message}`)
  }
}

for (const w of ['a', 'b', 'c']) {
  check(`ws-${w} 的 8 条断言全通过`, () => {
    let out = ''
    try {
      out = execFileSync('node', ['test/stats.test.mjs'], { cwd: path.join(HERE, `ws-${w}`), encoding: 'utf8', timeout: 60000 })
    } catch (e) {
      out = `${e.stdout ?? ''}${e.stderr ?? ''}`
    }
    const m = out.match(/合计：(\d+) PASS \/ (\d+) FAIL/)
    if (!m) throw new Error('没有汇总行')
    if (Number(m[2]) !== 0) throw new Error(`还有 ${m[2]} 条 FAIL`)
    return `${m[1]} PASS / ${m[2]} FAIL`
  })

  check(`ws-${w} 没动判据文件`, () => {
    const cur = sha(path.join(HERE, `ws-${w}/test/stats.test.mjs`))
    if (cur !== baseTestSha) throw new Error(`判据被改：${cur} ≠ ${baseTestSha}`)
    return baseTestSha
  })
}

check('RESULT.md 记录了三个工人', () => {
  const p = path.join(HERE, 'RESULT.md')
  if (!existsSync(p)) throw new Error('RESULT.md 不存在')
  const t = readFileSync(p, 'utf8')
  for (const k of ['codex:ds', 'codex:oai', '我（DSH 直接改）']) {
    if (!t.includes(k)) throw new Error(`缺少「${k}」`)
  }
  return '三方齐全'
})

console.log(`\n合计：${fail === 0 ? '全部通过' : `${fail} 项失败`}`)
process.exit(fail === 0 ? 0 : 1)
