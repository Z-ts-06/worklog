#!/usr/bin/env node
// 打发行包：把"能交付给别人的那一部分"挑出来，顺手做一道泄密体检。
//
// 为什么要有它：直接 `zip -r 全部` 会把 .codex-home/auth.json（ChatGPT 登录态）、
// 我的台账（含你的真实需求与失败记录）、实验工位里的临时文件一起塞进去。
// 这个脚本只做两件事：**挑** 和 **查**。查不过就不出包。
//
// 用法：
//   node worklog/pack.mjs                      默认：不带台账，输出到 dist/
//   node worklog/pack.mjs --with-tasks         连台账一起打（演示/迁移用）
//   node worklog/pack.mjs --out /tmp/x.zip
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WORKLOG = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(WORKLOG, '..')
const VERSION = '1.4.0'
const argv = process.argv.slice(2)

const outArg = argv[argv.indexOf('--out') + 1]
const withTasks = argv.includes('--with-tasks')
const outFile = path.resolve(outArg && !outArg.startsWith('--') ? outArg : path.join(ROOT, 'dist', `worklog-${VERSION}${withTasks ? '-with-tasks' : ''}.zip`))

// 要带的（白名单，比黑名单安全：新文件默认不带，不会误传）
const INCLUDE = [
  'README.md',
  'AGENTS.md',
  'docs/board-header.png',
  '移植说明.md',
  '工作流移植方案.md',
  '记忆-关键事实.md',
  'package.json',
  'worklog/README.md',
  'worklog/run.mjs',
  'worklog/selftest.mjs',
  'worklog/bench.mjs',
  'worklog/bench-gold.mjs',
  'worklog/bootstrap.mjs',
  'worklog/install.mjs',
  'worklog/pack.mjs',
  'worklog/serve.mjs',
  'worklog/ping-ark.mjs',
  'worklog/env-check.mjs',
  'worklog/audit-allowlist.json',
  'worklog/backfill-kind.mjs',
  'worklog/seed-experiences.mjs',
  'worklog/lib',
  'worklog/bench/cases',
  'worklog/bench/baseline.json',
  'worklog/tasks/INDEX.md',
]

// 无论如何都不带（即使被 INCLUDE 的目录包含）
const EXCLUDE_RE = [
  /(^|\/)\.codex-home(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)\.git(\/|$)/,
  /(^|\/)shots(\/|$)/,
  /(^|\/)exp-three-way(\/|$)/, // 实验工位里的 ws-a/b/c 是复现材料，不是产品
  /(^|\/)\.worklog-switch\.json$/,
  /(^|\/)\.write-probe$/,
  /credentials/i,
  /(^|\/)auth\.json$/,
  /\.env$/,
  /\.bak(-|$)/,
]

function walk(rel, acc = []) {
  const abs = path.join(ROOT, rel)
  if (!existsSync(abs)) return acc
  if (EXCLUDE_RE.some((re) => re.test(rel))) return acc
  const st = statSync(abs)
  if (st.isFile()) {
    acc.push(rel)
    return acc
  }
  for (const entry of readdirSync(abs)) {
    walk(path.posix.join(rel, entry), acc)
  }
  return acc
}


// macOS 自带的 Info-ZIP 3.0 不支持 -UN=UTF8（实测报 "short option 'N' not supported"），
// 中文文件名到了 Linux/Windows 解压就是乱码。所以发行包里统一用英文名，内容仍是中文。
const RENAME = {
  '移植说明.md': 'PORTING.md',
  '记忆-关键事实.md': 'KEY-FACTS.md',
  '工作流移植方案.md': 'SPEC.md',
}

const files = new Set()
for (const rel of INCLUDE) {
  const abs = path.join(ROOT, rel)
  if (!existsSync(abs)) continue
  if (statSync(abs).isFile()) {
    if (!EXCLUDE_RE.some((re) => re.test(rel))) files.add(rel)
  } else {
    for (const f of walk(rel)) files.add(f)
  }
}
if (withTasks) {
  for (const f of walk('worklog/tasks')) files.add(f)
}

// 泄密体检：任何文本文件里出现疑似真实 key 的值就不出包
const SECRET_PATTERNS = [
  { name: 'ARK key 形态', re: /\bARK_API_KEY\s*[:=]\s*['"]?[A-Za-z0-9-]{20,}/ },
  { name: 'sk- key 形态', re: /\bsk-[A-Za-z0-9]{20,}/ },
  { name: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{30,}/ },
]
const suspects = []
for (const rel of files) {
  if (!/\.(mjs|js|json|md|txt|yml|yaml)$/.test(rel)) continue
  const body = readFileSync(path.join(ROOT, rel), 'utf8')
  for (const p of SECRET_PATTERNS) {
    if (p.re.test(body)) suspects.push(`${rel} ← 命中「${p.name}」`)
  }
}

if (suspects.length > 0) {
  console.error('✗ 不出包：疑似凭证泄漏\n')
  for (const s of suspects) console.error(`  - ${s}`)
  console.error('\n确认是误报（如测试样本）后再放行，不要直接忽略。')
  process.exit(1)
}

// 打包：先按映射拷到临时 stage 目录（顺便把中文名换成英文），再整体压
const stage = path.join(path.dirname(outFile), '.stage')
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
const packed = []
for (const rel of files) {
  const target = RENAME[rel] ?? rel
  const dst = path.join(stage, target)
  mkdirSync(path.dirname(dst), { recursive: true })
  writeFileSync(dst, readFileSync(path.join(ROOT, rel)))
  packed.push(target)
}

mkdirSync(path.dirname(outFile), { recursive: true })
if (existsSync(outFile)) rmSync(outFile)
const zip = spawnSync('zip', ['-q', '-r', outFile, '.'], { cwd: stage, encoding: 'utf8', timeout: 120000 })
rmSync(stage, { recursive: true, force: true })
if (zip.status !== 0) {
  console.error('✗ zip 失败：', `${zip.stdout ?? ''}${zip.stderr ?? ''}`.trim().slice(0, 500))
  process.exit(1)
}

// MANIFEST + 校验和
const manifest = []
let total = 0
for (const rel of [...packed].sort()) {
  const abs = path.join(ROOT, Object.keys(RENAME).find((k) => RENAME[k] === rel) ?? rel)
  const body = readFileSync(abs)
  total += body.length
  manifest.push(`${createHash('sha256').update(body).digest('hex')}  ${rel}`)
}
const zipSha = createHash('sha256').update(readFileSync(outFile)).digest('hex')
const manifestText = [
  `worklog 发行包 v${VERSION}`,
  `生成时间：${new Date().toISOString()}`,
  `含台账：${withTasks ? '是' : '否'}`,
  `文件数：${packed.length}`,
  `解压后总字节：${total}`,
  `zip 本身 sha256：${zipSha}`,
  '',
  ...manifest,
].join('\n')
writeFileSync(`${outFile}.sha256`, `${zipSha}  ${path.basename(outFile)}\n`)
writeFileSync(path.join(path.dirname(outFile), `MANIFEST-${VERSION}.txt`), `${manifestText}\n`)

console.log(`✓ 已打包：${path.relative(ROOT, outFile)}`)
console.log(`  文件数：${packed.length}　解压后：${(total / 1024).toFixed(0)} KB　zip sha256：${zipSha.slice(0, 16)}…`)
console.log(`  清单：${path.relative(ROOT, path.join(path.dirname(outFile), `MANIFEST-${VERSION}.txt`))}`)
console.log('  泄密体检：通过（无 ARK key / sk- key / Bearer token 形态）')
if (!withTasks) console.log('  未含台账（要一起打：--with-tasks）')
