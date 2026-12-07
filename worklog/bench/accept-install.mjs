#!/usr/bin/env node
/**
 * 独立验收：在临时干净目录里真跑一遍「一键安装」，验三件事
 *
 *   1) 装得成   —— 退出码 0，且安装脚本自己跑的自测全过
 *   2) 装得对   —— package.json 版本与 pack.mjs 的 VERSION 同源；AGENTS.md 与 .gitignore 到位
 *   3) 可重复   —— 第二次跑：动作 = 无（幂等，不反复贴 .gitignore）
 *
 * 为什么单独写一个而不塞进 bench/cases：bench 框架只会跑 run.mjs 的流程，
 * 装东西这事跟任务台账无关。这个脚本就是一把独立的尺，谁也别改它来"通过"。
 *
 * 不联网、不写项目目录、跑完自己清理临时目录。
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const fail = []
const note = (msg) => fail.push(msg)
const tail = (s, n = 700) => String(s ?? '').slice(-n)

const T = mkdtempSync(join(tmpdir(), 'wl-accept-'))
try {
  // 拷一份"刚拿到包"的样子：有内核，没有规则文件、没有台账、没有产物
  cpSync(join(ROOT, 'worklog'), join(T, 'worklog'), { recursive: true })
  for (const x of ['tasks', 'bench/.run', 'bench/.gold', 'shots', '.installed.json']) {
    rmSync(join(T, 'worklog', x), { recursive: true, force: true })
  }
  if (existsSync(join(ROOT, 'LICENSE'))) cpSync(join(ROOT, 'LICENSE'), join(T, 'LICENSE'))
  for (const x of ['AGENTS.md', 'package.json', '.gitignore']) rmSync(join(T, x), { force: true })

  // ── 1) 第一次：真装 ─────────────────────────────────────────
  const r1 = spawnSync(process.execPath, ['worklog/install.mjs'], { cwd: T, encoding: 'utf8', timeout: 240000 })
  const out1 = `${r1.stdout ?? ''}${r1.stderr ?? ''}`
  if (r1.status !== 0) note(`第一次安装退出码 ${r1.status}\n${tail(out1)}`)
  if (!/通过 \d+ 项，失败 0 项/.test(out1)) note(`安装后自测没有全过\n${tail(out1)}`)

  // ── 2) 装出来的东西对不对 ───────────────────────────────────
  const packV = readFileSync(join(T, 'worklog', 'pack.mjs'), 'utf8').match(/const VERSION = '([^']+)'/)?.[1]
  let pkg = null
  try {
    pkg = JSON.parse(readFileSync(join(T, 'package.json'), 'utf8'))
  } catch {
    note('没生成 package.json')
  }
  if (pkg) {
    if (packV && pkg.version !== packV) note(`package.json 版本 ${pkg.version} ≠ pack.mjs ${packV}（版本单一来源断了）`)
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) note('package.json 出现了依赖，与"零依赖"承诺不符')
    if (pkg.engines?.node !== `>=${22}` && !/^>=2[2-9]/.test(String(pkg.engines?.node))) note(`engines.node 不对：${pkg.engines?.node}`)
  }
  if (!existsSync(join(T, 'AGENTS.md'))) note('没生成 AGENTS.md（缺了等于工作流关着）')
  const gi = existsSync(join(T, '.gitignore')) ? readFileSync(join(T, '.gitignore'), 'utf8') : ''
  if (!gi.includes('worklog/tasks/*.md')) note('.gitignore 没补上台账规则（台账含真实需求）')

  // ── 3) 第二次：幂等 ────────────────────────────────────────
  const r2 = spawnSync(process.execPath, ['worklog/install.mjs', '--no-test'], { cwd: T, encoding: 'utf8', timeout: 120000 })
  const out2 = `${r2.stdout ?? ''}${r2.stderr ?? ''}`
  if (!/动作：无/.test(out2)) note(`第二次安装不幂等\n${tail(out2)}`)
  if (r2.status !== 0) note(`第二次安装退出码 ${r2.status}`)
} finally {
  rmSync(T, { recursive: true, force: true })
}

if (fail.length > 0) {
  console.error('独立安装验收 FAIL：')
  for (const f of fail) console.error(`  - ${f}`)
  process.exit(1)
}
console.log('独立安装验收 PASS：干净目录一条命令装完（自测全过 · 版本同源 · 幂等）')
