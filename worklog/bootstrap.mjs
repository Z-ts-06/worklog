#!/usr/bin/env node
// 移植体检 + 引导：在一台新机器上回答两个问题——
//   ① 这套东西能不能跑起来？② 缺什么，怎么补。
// 只检查、只报告，绝不自动安装任何东西（装什么由你决定）。
//
// 用法：node worklog/bootstrap.mjs          体检
//       node worklog/bootstrap.mjs --verify  体检 + 真跑 selftest/bench
import { existsSync, readFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WORKLOG = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(WORKLOG, '..')
const args = process.argv.slice(2)
const verify = args.includes('--verify')

const rows = []
const add = (level, item, detail, how = '') => rows.push({ level, item, detail, how })

const cmdVersion = (bin, argv = ['--version']) => {
  const r = spawnSync(bin, argv, { encoding: 'utf8', timeout: 15000 })
  if (r.error || r.status !== 0) return null
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n')[0].slice(0, 60)
}

// ---- 1. 运行时 ----
const nodeV = process.versions.node
const major = Number(nodeV.split('.')[0])
if (major >= 22) add('ok', 'Node 运行时', `v${nodeV}`)
else add('fail', 'Node 运行时', `v${nodeV}，需要 ≥ 22（用了 ?? / matchAll / Symbol.dispose 等）`, 'brew install node 或装 nvm')

const gitV = cmdVersion('git')
if (gitV) add('ok', 'git', gitV)
else add('warn', 'git', '没装：工作流不依赖 git 也能跑，但 codex 的越权检测（sideEffects）会失效', 'brew install git')

// 是不是 git 仓库 —— 决定"出事能不能回滚"。实测：把 worklog 拷到非 git 目录后，
// 一切照跑，只有 rollback 和 sideEffects 退化成"做不到"，所以这条只是 warn。
const inRepo = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: ROOT, encoding: 'utf8', timeout: 10000 })
if (inRepo.status === 0) add('ok', 'git 仓库', (inRepo.stdout ?? '').trim())
else add('warn', 'git 仓库', '这个目录不在 git 里 → 只能文件级回滚，codex 越权检测失效', 'git init && git add -A && git commit -m "baseline"')

// ---- 2. 目录与文件 ----
const must = [
  ['worklog/run.mjs', '唯一入口'],
  ['worklog/lib/ledger.mjs', '台账'],
  ['worklog/selftest.mjs', '自测'],
  ['worklog/bench.mjs', '基准尺'],
  ['AGENTS.md', '工作流开关（缺了等于关着）'],
]
for (const [rel, why] of must) {
  const p = path.join(ROOT, rel)
  if (!existsSync(p)) add('fail', rel, `缺失（${why}）`, '这是核心文件，缺了这套东西不完整')
}

const dirs = ['worklog/tasks', 'worklog/bench/cases']
for (const rel of dirs) {
  const p = path.join(ROOT, rel)
  if (!existsSync(p)) add('warn', rel, '还没建，第一次跑会自动创建')
}

// ---- 3. 凭证（只看有没有，绝不打印值） ----
const cred = path.join(process.env.DSH_HOME ?? path.join(homedir(), '.dsh'), '.credentials.yaml')
if (!existsSync(cred)) {
  add('warn', '凭证文件', `没有 ${cred}`, '需要 ARK_API_KEY（豆包出合同）与 DEEPSEEK_API_KEY（codex:ds），没有就只能跑 direct 档')
} else {
  const body = readFileSync(cred, 'utf8')
  const has = (k) => new RegExp(`\\b${k}:\\s*\\S`).test(body)
  add(has('ARK_API_KEY') ? 'ok' : 'warn', 'ARK_API_KEY', has('ARK_API_KEY') ? '已配置' : '未配置 → 豆包出合同不可用，full 档会退化成 direct')
  add(has('DEEPSEEK_API_KEY') ? 'ok' : 'warn', 'DEEPSEEK_API_KEY', has('DEEPSEEK_API_KEY') ? '已配置' : '未配置 → codex:ds 不可用')
}

// ---- 4. 可选后端 ----
const codexV = cmdVersion('codex')
if (!codexV) {
  add('warn', 'codex CLI', '没装 → codex:ark / codex:ds / codex:oai 三个工人后端全不可用', 'npm i -g @openai/codex')
} else {
  add('ok', 'codex CLI', codexV)
  const home = process.env.HOME ?? homedir()
  const authPath = path.join(home, '.codex', 'auth.json')
  add(existsSync(authPath) ? 'ok' : 'warn', 'ChatGPT 登录态', existsSync(authPath) ? 'auth.json 在' : '没有 auth.json → codex:oai 不可用', 'codex login（需要 Plus 及以上）')
  // 代理只有 macOS 才需要特别处理；Linux/Windows 用环境变量
  if (process.platform === 'darwin') {
    const r = spawnSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 5000 })
    const on = /HTTPSEnable\s*:\s*1/.test(r.stdout ?? '')
    add(on ? 'ok' : 'warn', '系统代理', on ? '已开启，codex 会自动注入' : '未开启 → 若你需要代理才能访问 OpenAI，自己设 HTTPS_PROXY')
  } else {
    add(process.env.HTTPS_PROXY ? 'ok' : 'warn', 'HTTPS_PROXY', process.env.HTTPS_PROXY ? '已设' : '未设；访问不了 OpenAI 时设它')
  }
}

// ---- 5. 可写性 ----
try {
  statSync(WORKLOG)
  const probe = path.join(WORKLOG, '.write-probe')
  const { writeFileSync, unlinkSync } = await import('node:fs')
  writeFileSync(probe, 'x')
  unlinkSync(probe)
  add('ok', '目录可写', ROOT)
} catch {
  add('fail', '目录可写', '写不进去：台账、证据、面板都无法工作', '换目录或修权限')
}

// ---- 6. 真跑 ----
if (verify) {
  for (const [file, label] of [['selftest.mjs', '自测'], ['bench.mjs', '基准尺']]) {
    const t0 = Date.now()
    const r = spawnSync(process.execPath, [path.join(WORKLOG, file)], { encoding: 'utf8', timeout: 600000 })
    const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').filter(Boolean).slice(-1)[0] ?? ''
    add(r.status === 0 ? 'ok' : 'fail', `${label}实跑`, `${tail}（${Date.now() - t0}ms）`)
  }
}

// ---- 汇总 ----
const icon = { ok: '✓', warn: '!', fail: '✗' }
const width = Math.max(...rows.map((r) => r.item.length), 8)
console.log(`\nworklog 移植体检 · ${process.platform} / node ${process.versions.node}\n${'─'.repeat(60)}`)
for (const r of rows) {
  console.log(`${icon[r.level]} ${r.item.padEnd(width)}  ${r.detail}`)
  if (r.how && r.level !== 'ok') console.log(`${' '.repeat(width + 3)}→ ${r.how}`)
}
const fails = rows.filter((r) => r.level === 'fail').length
const warns = rows.filter((r) => r.level === 'warn').length
console.log('─'.repeat(60))
console.log(fails ? `✗ ${fails} 项致命：修完才能用` : warns ? `✓ 可以跑；${warns} 项可选能力缺失（上面标 ! 的）` : '✓ 全部就绪')
if (!verify) console.log('（想看真的能跑：node worklog/bootstrap.mjs --verify）')
process.exit(fails ? 1 : 0)
