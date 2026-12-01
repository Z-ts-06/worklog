/**
 * 经验库（阶段 4）—— 让"第二次更快"变成可度量的事，而不是感觉。
 *
 * 存三样东西：
 *   1. 经验条目（点子）：症状 → 根因 → 对策。给工单用。
 *   2. 任务战绩（数字）：同类任务第 1 次用了几轮修复、后面几次用了几轮。给"变快了吗"用。
 *   3. 复用计数：一条经验被用了几次、救过哪些任务。没被用过的经验会被判为噪音。
 *
 * 落盘：worklog/memory.json（机器）+ worklog/MEMORY.md（人看）。零依赖。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 惰性解析：selftest 会在运行中把 WORKLOG_DIR 指到临时目录，不能 import 时就定死
const worklogDir = () => process.env.WORKLOG_DIR ?? path.dirname(HERE)
const jsonFile = () => path.join(worklogDir(), 'memory.json')
const mdFile = () => path.join(worklogDir(), 'MEMORY.md')

const EMPTY = { version: 1, entries: [], runs: [] }

export function loadMemory() {
  if (!existsSync(jsonFile())) return structuredClone(EMPTY)
  try {
    const raw = JSON.parse(readFileSync(jsonFile(), 'utf8'))
    return { version: 1, entries: raw.entries ?? [], runs: raw.runs ?? [] }
  } catch {
    return structuredClone(EMPTY)
  }
}

export function saveMemory(mem) {
  writeFileSync(jsonFile(), `${JSON.stringify(mem, null, 2)}\n`)
  writeFileSync(mdFile(), renderMarkdown(mem))
}

/** 把一句话切成可比较的词（中文按字二元、英文按词）。 */
export function tokenize(text) {
  const s = String(text ?? '').toLowerCase()
  const words = s.match(/[a-z0-9_.-]{2,}/g) ?? []
  const cjk = (s.match(/[\u4e00-\u9fa5]/g) ?? []).join('')
  const bigrams = []
  for (let i = 0; i + 1 < cjk.length; i += 1) bigrams.push(cjk.slice(i, i + 2))
  return [...new Set([...words, ...bigrams])]
}

function similarity(a, b) {
  const A = new Set(tokenize(a))
  const B = new Set(tokenize(b))
  if (A.size === 0 || B.size === 0) return 0
  let hit = 0
  for (const x of A) if (B.has(x)) hit += 1
  return hit / Math.min(A.size, B.size)
}

/**
 * 记一条经验。同症状（相似度 ≥ 0.6）视为同一条，更新对策而不是新增。
 * @returns {{entry:object, created:boolean}}
 */
export function recordExperience({ kind = 'pitfall', symptom, rootCause = '', fix, evidence = [], tags = [] }) {
  if (!symptom || !fix) throw new Error('经验条目至少要有 symptom 和 fix')
  const mem = loadMemory()
  const dup = mem.entries.find((e) => similarity(e.symptom, symptom) >= 0.6)
  if (dup) {
    dup.fix = fix
    dup.rootCause = rootCause || dup.rootCause
    dup.evidence = [...new Set([...(dup.evidence ?? []), ...evidence])].slice(-8)
    dup.tags = [...new Set([...(dup.tags ?? []), ...tags])]
    dup.updatedAt = new Date().toISOString()
    saveMemory(mem)
    return { entry: dup, created: false }
  }
  const entry = {
    id: `EXP-${String(mem.entries.length + 1).padStart(3, '0')}`,
    kind,
    symptom,
    rootCause,
    fix,
    evidence,
    tags,
    hits: 0,
    rescued: [],
    createdAt: new Date().toISOString(),
    lastUsed: null,
  }
  mem.entries.push(entry)
  saveMemory(mem)
  return { entry, created: true }
}

/** 按当前任务的文本/失败现场找相关经验，按相似度降序。 */
export function matchExperiences({ text = '', signature = '', limit = 3, minScore = 0.18 } = {}) {
  const mem = loadMemory()
  const query = `${text}\n${signature}`
  const scored = mem.entries
    .map((e) => ({ entry: e, score: Math.max(similarity(e.symptom, query), similarity((e.tags ?? []).join(' '), query)) }))
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score)
  return scored.slice(0, limit)
}

/** 记一次"经验被真的用上了"。 */
export function markUsed(ids, taskId) {
  if (!ids?.length) return
  const mem = loadMemory()
  for (const e of mem.entries) {
    if (!ids.includes(e.id)) continue
    e.hits = (e.hits ?? 0) + 1
    e.lastUsed = new Date().toISOString()
    if (taskId && !(e.rescued ?? []).includes(taskId)) e.rescued = [...(e.rescued ?? []), taskId].slice(-10)
  }
  saveMemory(mem)
}

/** 记一次任务战绩（用来算"第二次更快"）。 */
export function recordRun({ taskId, demand, attempts, passed, elapsedMs, usedExperiences = [] }) {
  const mem = loadMemory()
  mem.runs.push({
    taskId,
    demand,
    attempts,
    passed,
    elapsedMs,
    usedExperiences,
    at: new Date().toISOString(),
  })
  saveMemory(mem)
}

/** 按需求指纹归类，比较"第 1 次"与"后续"的修复轮数。 */
export function speedStats() {
  const mem = loadMemory()
  const groups = new Map()
  for (const r of mem.runs) {
    const key = tokenize(r.demand).filter((t) => t.length > 1).slice(0, 12).sort().join('+')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const rows = []
  for (const [key, runs] of groups) {
    if (runs.length < 2) continue
    const first = runs[0]
    const later = runs.slice(1)
    const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
    rows.push({
      key: runs[0].demand.slice(0, 40),
      runs: runs.length,
      firstAttempts: first.attempts,
      laterAvgAttempts: Number(avg(later.map((r) => r.attempts)).toFixed(2)),
      firstElapsedMs: first.elapsedMs,
      laterAvgElapsedMs: Math.round(avg(later.map((r) => r.elapsedMs))),
      improved: avg(later.map((r) => r.attempts)) < first.attempts,
    })
  }
  return rows
}

function renderMarkdown(mem) {
  const lines = ['# 经验库（自动生成，别手改；要改就改 memory.json 或走 run.mjs learn）', '']
  lines.push(`条目：${mem.entries.length}　战绩：${mem.runs.length}`, '')
  if (mem.entries.length === 0) lines.push('_还没有经验。跑一次失败再修复，就会自动长出来。_', '')
  for (const e of mem.entries) {
    lines.push(`## ${e.id}　${e.kind}　用上 ${e.hits ?? 0} 次`)
    lines.push(`- 症状：${e.symptom}`)
    if (e.rootCause) lines.push(`- 根因：${e.rootCause}`)
    lines.push(`- 对策：${e.fix}`)
    if (e.tags?.length) lines.push(`- 标签：${e.tags.join('、')}`)
    if (e.evidence?.length) lines.push(`- 证据：${e.evidence.join('、')}`)
    lines.push('')
  }
  const stats = speedStats()
  if (stats.length > 0) {
    lines.push('## 同类任务速度对比', '')
    lines.push('| 任务 | 次数 | 首次轮数 | 之后平均轮数 | 首次耗时 | 之后平均耗时 | 变快 |')
    lines.push('|---|---|---|---|---|---|---|')
    for (const s of stats) {
      lines.push(`| ${s.key} | ${s.runs} | ${s.firstAttempts} | ${s.laterAvgAttempts} | ${s.firstElapsedMs}ms | ${s.laterAvgElapsedMs}ms | ${s.improved ? '是' : '否'} |`)
    }
    lines.push('')
  }
  return lines.join('\n')
}
