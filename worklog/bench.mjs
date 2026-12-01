#!/usr/bin/env node
// bench.mjs —— 内核的"基准尺"：每条案例都在隔离目录里跑完整流程，断言内核行为是否符合预期。
// 用途：改完内核跑一遍，和上次比。案例期望失败的就该失败，期望通过的就该通过——两边都测，才叫尺子。
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const RUN = join(HERE, 'run.mjs')
const CASES = join(HERE, 'bench', 'cases')
const WORK = join(HERE, 'bench', '.run')
const LAST = join(HERE, 'bench', 'last-run.json')
const BASE = join(HERE, 'bench', 'baseline.json')

const argv = process.argv.slice(2)
const only = argv.find((a) => !a.startsWith('-'))
const saveBaseline = argv.includes('--save-baseline')
const quiet = argv.includes('--quiet')

const sha = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 12)
const now = () => Date.now()

function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files || {})) {
    const p = join(dir, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
}

function run(args, cwd, env, timeout = 180000) {
  const r = spawnSync(process.execPath, [RUN, ...args], { cwd, env, encoding: 'utf8', timeout })
  let json = null
  const txt = (r.stdout || '').trim()
  try { json = JSON.parse(txt) } catch {
    // 输出可能是多行 JSON（格式化过），取最后一个完整 JSON 块
    const start = txt.indexOf('{')
    if (start >= 0) { try { json = JSON.parse(txt.slice(start, txt.lastIndexOf('}') + 1)) } catch { json = null } }
  }
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', json }
}

function loadCases() {
  if (!existsSync(CASES)) return []
  return readdirSync(CASES)
    .filter((d) => statSync(join(CASES, d)).isDirectory())
    .filter((d) => !only || d === only || d.startsWith(only))
    .sort()
    .map((d) => JSON.parse(readFileSync(join(CASES, d, 'case.json'), 'utf8')))
}

function evalExpect(expect, ctx) {
  const failures = []
  const need = (cond, msg) => { if (!cond) failures.push(msg) }

  if (expect.state) need(ctx.status.state === expect.state, `最终状态应为 ${expect.state}，实际 ${ctx.status.state}`)
  if (expect.stateNotIn) need(!expect.stateNotIn.includes(ctx.status.state), `状态不应是 ${ctx.status.state}`)
  if (expect.lastEvidence) {
    const last = ctx.evidence.last
    need(last && last.ok === (expect.lastEvidence === 'pass'),
      `最后一条证据应 ${expect.lastEvidence === 'pass' ? 'PASS' : 'FAIL'}，实际 ${last ? (last.ok ? 'PASS' : 'FAIL') : '没有证据'}`)
  }
  if (expect.evidenceFailMin != null) need(ctx.evidence.fail >= expect.evidenceFailMin, `FAIL 证据应 ≥${expect.evidenceFailMin}，实际 ${ctx.evidence.fail}`)
  if (expect.evidencePassMin != null) need(ctx.evidence.pass >= expect.evidencePassMin, `PASS 证据应 ≥${expect.evidencePassMin}，实际 ${ctx.evidence.pass}`)
  if (expect.execUnderMs != null) {
    need(ctx.execMs != null && ctx.execMs < expect.execUnderMs,
      `exec 整体耗时应 <${expect.execUnderMs}ms（超时必须真生效），实际 ${ctx.execMs}ms`)
  }
  for (const rel of expect.fileSame || []) {
    need(ctx.files[rel] && ctx.files[rel].after === ctx.files[rel].before, `文件 ${rel} 应保持原样（未通过验收不许改动判据），实际被改了`)
  }
  for (const rel of expect.fileDiff || []) {
    need(ctx.files[rel] && ctx.files[rel].after !== ctx.files[rel].before, `文件 ${rel} 应被更新，实际没变`)
  }
  for (const [rel, text] of Object.entries(expect.fileContains || {})) {
    need(ctx.read(rel).includes(text), `文件 ${rel} 应包含「${text}」`)
  }
  for (const [i, want] of Object.entries(expect.rejected || {})) {
    const a = ctx.afters[Number(i)]
    need(a && (want ? a.code !== 0 : a.code === 0), `第 ${Number(i) + 1} 个追加命令应${want ? '被拒绝（非零退出）' : '成功'}，实际退出码 ${a && a.code}`)
  }
  for (const [i, sub] of Object.entries(expect.afterError || {})) {
    const a = ctx.afters[Number(i)]
    need(a && String(a.error).includes(sub), `第 ${Number(i) + 1} 个追加命令的报错应包含「${sub}」，实际「${(a && a.error || '').slice(0, 120)}」`)
  }
  for (const re of expect.textMatches || []) {
    need(new RegExp(re).test(ctx.taskText), `任务台账应匹配 /${re}/`)
  }
  for (const re of expect.textAbsent || []) {
    need(!new RegExp(re).test(ctx.taskText), `任务台账不应出现 /${re}/`)
  }
  return failures
}

function runCase(c) {
  const dir = join(WORK, c.id)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  writeTree(dir, c.files)
  const env = { ...process.env, WORKLOG_DIR: join(dir, '.worklog') }
  const t0 = now()

  const steps = []
  const created = run(['new', c.requirement, ...(c.newArgs || [])], dir, env)
  steps.push({ name: 'new', code: created.code })
  const id = created.json?.id
  if (!id) return { id: c.id, name: c.name, passed: false, ms: now() - t0, failures: ['建任务失败：' + (created.json?.error || created.stderr).slice(0, 200)], steps }

  // 基准尺跳过"分析师出合同"这一步（它依赖外部模型，不可复现）：直接把任务推进到可执行状态
  steps.push({ name: 'state→PLANNING', code: run(['state', id, 'PLANNING', 'bench 跳过合同环节'], dir, env).code })
  steps.push({ name: 'state→RUNNING', code: run(['state', id, 'RUNNING', 'bench 直接执行'], dir, env).code })

  const planFile = join(dir, 'plan.json')
  writeFileSync(planFile, JSON.stringify(c.plan, null, 2))
  const planned = run(['plan', id, '--file', 'plan.json'], dir, env)
  steps.push({ name: 'plan', code: planned.code })

  const execArgs = ['exec', id, ...(c.execArgs || [])]
  const tExec = now()
  const executed = run(execArgs, dir, env, 240000)
  const execMs = now() - tExec
  steps.push({ name: 'exec', code: executed.code, ms: execMs })

  // 标准收尾：通过要 verify 才算 COMPLETED；失败要在状态机上落定才能断言终态
  if (c.verify) steps.push({ name: 'verify', code: run(['verify', id], dir, env).code })
  if (c.complete) steps.push({ name: 'state→COMPLETED', code: run(['state', id, 'COMPLETED', 'bench：证据全 PASS'], dir, env).code })
  if (c.settleFail) steps.push({ name: 'state→FAILED', code: run(['state', id, 'FAILED', 'bench：证据失败由内核判定'], dir, env).code })

  const afters = []
  for (const a of c.after || []) {
    if (a.files) writeTree(dir, a.files)
    const res = run(a.args.map((x) => x.replaceAll('{id}', id)), dir, env, 120000)
    afters.push({ args: a.args, code: res.code, error: res.json?.error || '', stdout: res.stdout })
    steps.push({ name: a.args[0], code: res.code })
  }

  const status = run(['status', id], dir, env).json || {}
  const show = run(['show', id], dir, env).json || {}
  const taskText = JSON.stringify(show.sections || {}) + JSON.stringify(show.meta || {})

  // 证据解析：行格式 `- [时间] 标签 | cmd=... | exit=N | PASS|FAIL`
  const ev = []
  const evText = (Array.isArray(show.sections?.证据) ? show.sections.证据.join('\n') : String(show.sections?.证据 || ''))
  for (const line of evText.split('\n')) {
    const m = line.match(/^-\s+\[[^\]]*\]\s+(.+?)\s*\|\s*cmd=(.*?)\s*\|\s*exit=(-?\d+)\s*\|\s*(PASS|FAIL)\s*$/i)
    if (!m) continue
    ev.push({ label: m[1], cmd: m[2], exit: Number(m[3]), ok: m[4].toUpperCase() === 'PASS' })
  }
  const evidence = { pass: ev.filter((e) => e.ok).length, fail: ev.filter((e) => !e.ok).length, last: ev[ev.length - 1], all: ev }

  const files = {}
  for (const rel of Object.keys(c.files || {})) {
    files[rel] = { before: sha(readFileSync(join(dir, rel))), after: sha(readFileSync(join(dir, rel))) }
  }
  // before 应是"执行前"的哈希：用案例定义里的原文重算
  for (const [rel, content] of Object.entries(c.files || {})) files[rel].before = sha(Buffer.from(content))

  const ctx = { status, evidence, files, afters, taskText, execMs, read: (rel) => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), 'utf8') : '') }
  const failures = evalExpect(c.expect || {}, ctx)

  return { id: c.id, name: c.name, taskId: id, passed: failures.length === 0, ms: now() - t0, state: status.state, evidence: { pass: evidence.pass, fail: evidence.fail }, failures, steps }
}

// ── 主流程 ────────────────────────────────────────────────
const cases = loadCases()
if (!cases.length) {
  console.error(only ? `没有匹配「${only}」的案例` : '没有任何案例，请先在 worklog/bench/cases/ 下建')
  process.exit(1)
}
if (!quiet) console.log(`\n基准尺：${cases.length} 条案例（隔离目录 ${WORK.replace(ROOT, '.')}）\n`)
const results = cases.map((c) => {
  const r = runCase(c)
  const mark = r.passed ? '✓' : '✗'
  if (!quiet) {
    console.log(`${mark} ${r.id.padEnd(16)} ${r.name}`)
    console.log(`   ${r.passed ? '符合预期' : '不符合预期'} · 状态 ${r.state || '-'} · 证据 ${r.evidence?.pass ?? 0} PASS / ${r.evidence?.fail ?? 0} FAIL · ${r.ms} ms`)
    for (const f of r.failures) console.log(`   ⚠ ${f}`)
  }
  return r
})

const passed = results.filter((r) => r.passed).length
const total = results.length
const totalMs = results.reduce((s, r) => s + r.ms, 0)
const stamp = new Date().toISOString()

const prev = existsSync(LAST) ? JSON.parse(readFileSync(LAST, 'utf8')) : null
const record = { at: stamp, passed, total, totalMs, cases: results.map((r) => ({ id: r.id, passed: r.passed, ms: r.ms, state: r.state, failures: r.failures })) }
mkdirSync(dirname(LAST), { recursive: true })
writeFileSync(LAST, JSON.stringify(record, null, 2))

if (!quiet) {
  console.log(`\n合计：${passed}/${total} 条符合预期 · ${(totalMs / 1000).toFixed(1)}s`)
  if (prev) {
    const diffs = results
      .map((r) => {
        const old = prev.cases.find((x) => x.id === r.id)
        if (!old) return `  + 新增案例 ${r.id}`
        if (old.passed !== r.passed) return `  ! ${r.id}：${old.passed ? '上轮符合' : '上轮不符'} → ${r.passed ? '本轮符合' : '本轮不符'}`
        const d = r.ms - old.ms
        if (Math.abs(d) > Math.max(500, old.ms * 0.3)) return `  ~ ${r.id}：耗时 ${old.ms} → ${r.ms} ms（${d > 0 ? '+' : ''}${d}）`
        return null
      })
      .filter(Boolean)
    console.log(diffs.length ? `\n与上一轮（${prev.at.replace('T', ' ').slice(0, 19)}）对比：\n${diffs.join('\n')}` : '\n与上一轮对比：无行为变化')
    if (prev.passed !== passed) console.log(`  ！总分变化：${prev.passed}/${prev.total} → ${passed}/${total}`)
  }
}

if (saveBaseline) {
  writeFileSync(BASE, JSON.stringify(record, null, 2))
  if (!quiet) console.log(`\n已保存为基线：${BASE.replace(ROOT, '.')}`)
}

process.exit(passed === total ? 0 : 1)
