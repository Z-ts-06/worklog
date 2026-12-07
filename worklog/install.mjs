#!/usr/bin/env node
// 一键安装：检查 → 补目录 → 写模板 → 跑自测 → 报结论。
//
//   node worklog/install.mjs              装一遍并跑自测（幂等，重复跑不会重复改）
//   node worklog/install.mjs --check      只看不装：体检 + 打印"将会做什么"，不写任何文件
//   node worklog/install.mjs --verify     装完再跑基准尺（多 8 秒，拿到完整证据）
//   node worklog/install.mjs --no-test    只装不跑自测（调试用）
//
// 设计约束：不删文件、不覆盖已有 AGENTS.md、不碰 .git/、不联网、不需要 API Key。
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NODE_MIN_MAJOR, assess, majorOf, planInstall } from './lib/install.mjs'

const WORKLOG = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(WORKLOG, '..')
const argv = process.argv.slice(2)
const checkOnly = argv.includes('--check')
const verify = argv.includes('--verify')
const skipTest = argv.includes('--no-test')

const abs = (rel) => path.resolve(ROOT, rel)
const has = (rel) => existsSync(abs(rel))
const readText = (rel) => {
  try {
    return readFileSync(abs(rel), 'utf8')
  } catch {
    return ''
  }
}

/** 只允许在项目根内动作——安装脚本自己越界就太讽刺了。 */
function insideRoot(rel) {
  const p = abs(rel)
  return p === ROOT || p.startsWith(ROOT + path.sep)
}

// ---- 1. 体检 ----
const writable = (() => {
  const probe = path.join(WORKLOG, '.install-probe')
  try {
    writeFileSync(probe, 'x')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
})()
const inGit = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: ROOT, encoding: 'utf8', timeout: 10000 }).status === 0

/** 版本号的唯一真相是 pack.mjs；安装脚本只负责把它传下去。 */
const packVersion = (() => {
  try {
    return readFileSync(path.join(WORKLOG, 'pack.mjs'), 'utf8').match(/const VERSION = '([^']+)'/)?.[1] ?? null
  } catch {
    return null
  }
})()
const pkg = (() => {
  try {
    return JSON.parse(readFileSync(abs('package.json'), 'utf8'))
  } catch {
    return null
  }
})()

const report = assess({ nodeVersion: process.versions.node, has, writable, inGit, pkg, packVersion })
const icon = { ok: '✓', warn: '!', fail: '✗' }
const width = Math.max(...report.checks.map((c) => c.item.length), 8)

console.log(`\nworklog 一键安装 · ${process.platform} / node v${process.versions.node}\n${'─'.repeat(62)}`)
for (const c of report.checks) {
  console.log(`${icon[c.level]} ${c.item.padEnd(width)}  ${c.detail}`)
  if (c.how && c.level !== 'ok') console.log(`${' '.repeat(width + 3)}→ ${c.how}`)
}

// ---- 2. 该做什么 ----
const actions = planInstall({ has, readText, packVersion })
console.log('─'.repeat(62))
if (actions.length === 0) {
  console.log('动作：无（已经装好了，重复安装不会改动任何文件）')
} else {
  console.log(`动作：${actions.length} 项${checkOnly ? '（--check：只列不做）' : ''}`)
  for (const a of actions) {
    const verb = a.kind === 'mkdir' ? '建目录' : a.kind === 'write' ? '写文件' : '追加'
    console.log(`  · ${verb} ${a.path}　${a.why}`)
  }
}

// ---- 3. 致命项/只检查模式：到此为止 ----
if (!report.ok) {
  console.log('─'.repeat(62))
  console.log(`✗ ${report.fatal} 项致命，先修完再装（上面标 ✗ 的）`)
  process.exit(1)
}
if (checkOnly) {
  console.log('─'.repeat(62))
  console.log('✓ 环境可以装。去掉 --check 即执行。')
  process.exit(0)
}

// ---- 4. 落地 ----
const done = []
for (const a of actions) {
  if (!insideRoot(a.path)) {
    console.log(`  ✗ 拒绝：${a.path} 越出项目根`)
    process.exit(1)
  }
  if (a.kind === 'mkdir') {
    mkdirSync(abs(a.path), { recursive: true })
    done.push(`建目录 ${a.path}`)
  } else if (a.kind === 'write') {
    // 双保险：外面已经判断过不存在，这里再判一次，避免并发/手滑覆盖
    if (existsSync(abs(a.path))) continue
    writeFileSync(abs(a.path), a.content)
    done.push(`写文件 ${a.path}`)
  } else if (a.kind === 'append') {
    const prefix = has(a.path) && readText(a.path).length > 0 ? '\n' : ''
    appendFileSync(abs(a.path), `${prefix}${a.lines.join('\n')}\n`)
    done.push(`追加 ${a.path}（${a.lines.length} 行）`)
  }
}
if (done.length > 0) {
  console.log('─'.repeat(62))
  for (const d of done) console.log(`✓ ${d}`)
}

// ---- 5. 跑自测（这是"装好了"的唯一证据） ----
let testOk = null
if (!skipTest) {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, [path.join(WORKLOG, 'selftest.mjs')], { encoding: 'utf8', timeout: 300000, cwd: ROOT })
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`
    .trim()
    .split('\n')
    .filter(Boolean)
    .slice(-2)
    .join(' ')
  testOk = r.status === 0
  console.log('─'.repeat(62))
  console.log(`${testOk ? '✓' : '✗'} 自测：${tail}（${Date.now() - t0}ms）`)

  if (verify) {
    const t1 = Date.now()
    const b = spawnSync(process.execPath, [path.join(WORKLOG, 'bench.mjs')], { encoding: 'utf8', timeout: 600000, cwd: ROOT })
    const bTail = `${b.stdout ?? ''}${b.stderr ?? ''}`
      .trim()
      .split('\n')
      .filter((l) => l.startsWith('合计'))
      .slice(-1)[0] ?? ''
    console.log(`${b.status === 0 ? '✓' : '✗'} 基准尺：${bTail || '（没拿到合计行）'}（${Date.now() - t1}ms）`)
    testOk = testOk && b.status === 0
  }
}

// ---- 6. 结论 ----
console.log('─'.repeat(62))
if (report.warn > 0) console.log(`! ${report.warn} 项可选能力缺失（上面标 ! 的），不影响跑通`)
if (testOk === false) {
  console.log('✗ 装是装了，但自测没过——先看上面的失败明细，别急着用')
  process.exit(1)
}
console.log('✓ 就绪。下一步：')
console.log('    node worklog/run.mjs new "算一下 12 乘 12"       # 跑一条 direct 档')
console.log('    node worklog/run.mjs board                        # 中文看板')
console.log('    node worklog/bootstrap.mjs                        # 换机器时先跑这个体检')
if (!verify) console.log('（想要完整证据：node worklog/install.mjs --verify）')

// 安装时间戳：给"这台机器什么时候装好的"留个痕（幂等，重复跑会更新时间）
try {
  writeFileSync(path.join(WORKLOG, '.installed.json'), `${JSON.stringify({ at: new Date().toISOString(), node: process.versions.node, platform: process.platform, major: majorOf(process.versions.node), minMajor: NODE_MIN_MAJOR }, null, 2)}\n`)
} catch {
  // 时间戳是锦上添花，写不进去不影响可用性
}
process.exit(0)
