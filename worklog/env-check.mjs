#!/usr/bin/env node
// env-check — 工作流侧的环境体检入口
// 把 ~/.dsh/bin/env-doctor 的结论接进本项目的台账式工作流：
//   node worklog/env-check.mjs            体检（退出码 0=通过，1=有阻塞项）
//   node worklog/env-check.mjs --fix      先加固（registry 镜像 + pnpm 网络参数）再体检
//   node worklog/env-check.mjs --quiet    只输出结论行
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const DOCTOR = path.join(os.homedir(), '.dsh', 'bin', 'env-doctor')
const args = process.argv.slice(2)
const quiet = args.includes('--quiet')
const passthrough = args.filter((a) => a === '--fix' || a === '--json')

if (!fs.existsSync(DOCTOR)) {
  console.error(`[env-check] 找不到体检脚本：${DOCTOR}`)
  console.error('[env-check] 重建方式：~/Documents/agent协作/环境修复-20261201.md 的「插件下载与环境加固」一节')
  process.exit(2)
}

const run = (extra) =>
  spawnSync('bash', [DOCTOR, ...extra], {
    encoding: 'utf8',
    stdio: quiet ? 'pipe' : 'inherit',
    env: { ...process.env, LC_ALL: process.env.LC_ALL || 'en_US.UTF-8' },
  })

const first = run(passthrough)
let code = first.status ?? 1
if (code !== 0 && passthrough.includes('--fix') === false) {
  if (!quiet) console.log('\n[env-check] 存在阻塞项，尝试加固后复检…')
  const fix = run([...passthrough, '--fix'])
  code = fix.status ?? 1
}

const verdict = code === 0 ? 'PASS 环境可用（插件下载链路通畅）' : 'FAIL 环境有阻塞项'
if (quiet) process.stdout.write(`${verdict}\n`)
else console.log(`\n[env-check] ${verdict}`)
process.exit(code)
