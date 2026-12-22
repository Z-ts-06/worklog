/**
 * 任务台账（M-E）—— 一条任务一个 Markdown 文件，append-friendly，不建数据库。
 * 目录：worklog/tasks/<task_id>.md ；总览：worklog/INDEX.md
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TASK_STATES, validateTransition } from './contract.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const WORKLOG = process.env.WORKLOG_DIR ?? dirname(HERE)
export const TASKS = join(WORKLOG, 'tasks')
export const INDEX = join(WORKLOG, 'INDEX.md')

function ensureDirs() {
  if (!existsSync(TASKS)) mkdirSync(TASKS, { recursive: true })
}

function pad(n) {
  return String(n).padStart(2, '0')
}

/** 生成任务号：T-YYYYMMDD-HHMMSS-<随机3位> */
export function newTaskId(date = new Date()) {
  const d = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
  const t = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const rnd = Math.random().toString(36).slice(2, 5)
  return `T-${d}-${t}-${rnd}`
}

function pathOf(id) {
  return join(TASKS, `${id}.md`)
}

const META_KEYS = ['需求', '模式', '风险', '创建', '当前', '确认', '分流依据', '类型', '归因']

/** 任务类型：real=真实需求，probe=故意探针（压力/故障注入测试，失败是预期）。 */
export const KINDS = ['real', 'probe']

/** 失败归因七选一。每一条都对应"该谁负责"，不是"哪里看起来不对"。 */
export const CAUSES = ['analyst', 'planner', 'executor', 'verifier', 'tool', 'env', 'quota']

/** 解析台账文件为 {meta, sections:{记录:[],合同:'',证据:[],报告:''}} */
export function parseTask(text) {
  const meta = {}
  const sections = { 记录: [], 合同: [], 证据: [], 报告: [] }
  let section = null
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      section = line.slice(3).trim()
      if (!(section in sections)) sections[section] = []
      continue
    }
    if (section === null) {
      const m = /^([^\s:][^:]*):\s?(.*)$/.exec(line)
      if (m) meta[m[1].trim()] = m[2]
      continue
    }
    sections[section].push(line)
  }
  for (const key of Object.keys(sections)) {
    if (Array.isArray(sections[key])) {
      while (sections[key].length > 0 && sections[key][sections[key].length - 1].trim() === '') sections[key].pop()
    }
  }
  return { meta, sections }
}

function serialize(id, meta, sections) {
  const order = ['需求', '模式', '领域', '类型', '风险', '优先级', '创建', '当前', '确认', '归因', '尝试', '计划', '工作区', '分支', '分流依据']
  const out = [`# ${id}`, '']
  for (const key of order) if (meta[key] !== undefined) out.push(`${key}: ${meta[key]}`)
  for (const [name, body] of Object.entries(sections)) {
    out.push('', `## ${name}`)
    if (Array.isArray(body)) out.push(...body)
    else if (body) out.push(body)
  }
  return `${out.join('\n')}\n`
}

export function readTask(id) {
  const file = pathOf(id)
  if (!existsSync(file)) throw new Error(`找不到任务 ${id}（${file}）`)
  const text = readFileSync(file, 'utf8')
  return { ...parseTask(text), file }
}

export function writeTask(id, doc) {
  ensureDirs()
  const file = pathOf(id)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, serialize(id, doc.meta, doc.sections))
  renameSync(tmp, file)
  return file
}

/** 本地时间（不是 UTC），台账里的人要能直接看懂。 */
function now() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 读最后一条证据的结论：PASS / FAIL / 无证据 → undefined。 */
export function lastEvidenceStatus(id) {
  const doc = readTask(id)
  for (let i = doc.sections.证据.length - 1; i >= 0; i -= 1) {
    const m = /^\- \[.+?\] .*\| exit=-?\d+ \| (PASS|FAIL)$/.exec(doc.sections.证据[i].trim())
    if (m) return m[1]
  }
  return undefined
}

/** 所有证据里 FAIL 的条数（用于验收判定与报告）。 */
export function evidenceSummary(id) {
  const doc = readTask(id)
  let pass = 0
  let fail = 0
  for (const line of doc.sections.证据) {
    const m = /\| exit=-?\d+ \| (PASS|FAIL)$/.exec(line.trim())
    if (!m) continue
    if (m[1] === 'PASS') pass += 1
    else fail += 1
  }
  return { pass, fail, total: pass + fail }
}

/** 新建任务。 */
export function createTask({ text, mode, risk, triageReason, priority, domain, kind }) {
  const prio = priority ?? (risk === 'high' ? 'P0' : mode === 'full' ? 'P1' : 'P2')
  ensureDirs()
  const id = newTaskId()
  const doc = {
    meta: {
      需求: text.replace(/\s+/g, ' ').slice(0, 500),
      模式: mode,
      风险: risk,
      类型: kind ?? 'real',
      ...(domain && domain !== 'general' ? { 领域: domain } : {}),
      优先级: prio,
      创建: now(),
      当前: 'PENDING',
      分流依据: triageReason ?? '',
    },
    sections: {
      记录: [`- [${now()}] CREATE 模式=${mode} 风险=${risk} 优先级=${prio}`],
      合同: [],
      证据: [],
      报告: [],
    },
  }
  writeTask(id, doc)
  updateIndex()
  return id
}

/** 当前状态 = meta.当前。 */
export function currentState(id) {
  return readTask(id).meta.当前
}

/**
 * 状态迁移（带合法性校验）。
 * @returns {{from: string, to: string}}
 */
export function setState(id, to, note = '') {
  const doc = readTask(id)
  const from = doc.meta.当前
  const check = validateTransition(from, to)
  if (!check.ok) throw new Error(`状态迁移被拒：${check.reason}`)
  doc.meta.当前 = to
  doc.sections.记录.push(`- [${now()}] ${from} → ${to}${note ? `：${note}` : ''}`)
  writeTask(id, doc)
  updateIndex()
  return { from, to }
}

/** 记录合同（JSON 原文，便于人工复核）。 */
export function recordContract(id, contract, extra = {}) {
  const doc = readTask(id)
  doc.sections.合同 = ['```json', JSON.stringify(contract, null, 2), '```']
  if (extra.questions?.length > 0) {
    doc.sections.合同.push('', '待澄清问题：', ...extra.questions.map((q, i) => `${i + 1}. ${q}`))
  }
  if (extra.validation) doc.sections.合同.push('', `合同校验：${extra.validation}${extra.problems?.length ? `（${extra.problems.join('；')}）` : ''}`)
  writeTask(id, doc)
}

/** 记录一条证据（命令 + 退出码 + 输出片段）。 */
export function recordEvidence(id, { label, cmd, exitCode, out, ok }) {
  const doc = readTask(id)
  const lines = [`- [${now()}] ${label} | cmd=${cmd} | exit=${exitCode} | ${ok ? 'PASS' : 'FAIL'}`]
  const snippet = String(out ?? '').split('\n').slice(-25).join('\n').trim()
  if (snippet) lines.push(...snippet.split('\n').map((l) => `  > ${l}`))
  doc.sections.证据.push(...lines)
  writeTask(id, doc)
}

/** 记录最终中文报告。 */
export function recordReport(id, text) {
  const doc = readTask(id)
  doc.sections.报告 = [text.trim()]
  writeTask(id, doc)
}

/** 记录人工确认（审批闸门放行）。 */
export function approve(id, note = '用户口头确认') {
  const doc = readTask(id)
  doc.meta.确认 = `${now()} ${note}`
  doc.sections.记录.push(`- [${now()}] APPROVED：${note}`)
  writeTask(id, doc)
}

export function listTasks() {
  ensureDirs()
  return readdirSync(TASKS)
    .filter((f) => f.endsWith('.md') && !/\.ticket-\d+\.md$/.test(f))
    .map((f) => {
      const id = f.slice(0, -3)
      try {
        return { id, ...readTask(id).meta }
      } catch {
        return { id, 当前: '解析失败' }
      }
    })
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
}

/**
 * 按 类型(real/probe) 分轨统计终态结果。
 * 成功率分母只算"已定终态"（COMPLETED + FAILED），不把 WAITING_APPROVAL 与进行中算成失败。
 */
export function kindStats() {
  const rows = listTasks()
  const blank = () => ({ total: 0, completed: 0, failed: 0, blocked: 0, running: 0, successRate: null })
  const buckets = { real: blank(), probe: blank(), 未标注: blank() }
  const causes = { real: {}, probe: {} }
  for (const t of rows) {
    const k = KINDS.includes(t.类型) ? t.类型 : '未标注'
    const b = buckets[k]
    b.total += 1
    if (t.当前 === 'COMPLETED') b.completed += 1
    else if (t.当前 === 'FAILED') {
      b.failed += 1
      const c = CAUSES.includes(t.归因) ? t.归因 : '未归因'
      if (k === 'real' || k === 'probe') causes[k][c] = (causes[k][c] ?? 0) + 1
      else causes.real[`${c}(未标注)`] = (causes.real[`${c}(未标注)`] ?? 0) + 1
    } else if (t.当前 === 'WAITING_APPROVAL') b.blocked += 1
    else b.running += 1
  }
  for (const b of Object.values(buckets)) {
    const denom = b.completed + b.failed
    b.successRate = denom === 0 ? null : Number((b.completed / denom).toFixed(3))
  }
  return { buckets, causes }
}

/** 重建总览表。 */
export function updateIndex() {
  ensureDirs()
  const rows = listTasks()
  const head = ['# 任务总览', '', `更新时间：${now()}　共 ${rows.length} 条`, '', '| 任务号 | 状态 | 类型 | 优先级 | 领域 | 模式 | 风险 | 需求 |', '|---|---|---|---|---|---|---|---|']
  const body = rows.map((r) => `| ${r.id} | ${r.当前 ?? '?'} | ${r.类型 ?? '?'} | ${r.优先级 ?? 'P2'} | ${r.领域 ?? '通用'} | ${r.模式 ?? '?'} | ${r.风险 ?? '?'} | ${String(r.需求 ?? '').slice(0, 40)} |`)
  writeFileSync(INDEX, `${[...head, ...body].join('\n')}\n`)
  return INDEX
}

export { TASK_STATES }

/** 机器状态侧车（重试次数、失败指纹历史），人读台账保持干净。 */
function stateFile(id) {
  return join(TASKS, `${id}.state.json`)
}

export function readState(id) {
  try {
    return JSON.parse(readFileSync(stateFile(id), 'utf8'))
  } catch {
    return { attempts: 0, signatures: [], history: [] }
  }
}

export function writeState(id, state) {
  const file = stateFile(id)
  writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2))
  renameSync(`${file}.tmp`, file)
  return file
}

/** 追加一条记录行。 */
export function appendRecord(id, line) {
  const doc = readTask(id)
  doc.sections.记录.push(`- [${now()}] ${line}`)
  writeTask(id, doc)
}

/** 写 meta 键。 */
export function setMeta(id, key, value) {
  const doc = readTask(id)
  doc.meta[key] = value
  writeTask(id, doc)
}

export function clearMeta(id, key) {
  const doc = readTask(id)
  delete doc.meta[key]
  writeTask(id, doc)
}

/**
 * 记录最近一次“实际验收”（exec 或 evidence）绑定到的工作区指纹。
 * 控制面动作（应用补丁、回滚）不改 lastGood：回滚恰好还原到同一内容时，原证据仍有效。
 */
export function recordAcceptance(id, { hash, files = 0, source = 'evidence', ok = false }) {
  const st = readState(id)
  const receipt = { hash, files, at: now(), source, ok: Boolean(ok) }
  st.acceptance = receipt
  if (ok) st.lastGood = receipt
  else delete st.lastGood
  writeState(id, st)
  return receipt
}

/** 记录执行计划。 */
export function recordPlan(id, plan) {
  const doc = readTask(id)
  doc.sections.计划 = ['```json', JSON.stringify(plan, null, 2), '```']
  writeTask(id, doc)
}

/** 读回执行计划。 */
export function readPlan(id) {
  const doc = readTask(id)
  const body = (doc.sections.计划 ?? []).join('\n').trim()
  const m = /```json\n([\s\S]*?)```/.exec(body)
  if (!m) return null
  try {
    return JSON.parse(m[1])
  } catch {
    return null
  }
}

/** 追加一轮修复工单。 */
export function recordTicket(id, text, round) {
  const doc = readTask(id)
  if (!doc.sections.工单) doc.sections.工单 = []
  doc.sections.工单.push(`### 第 ${round} 轮工单（${now()}）`, '', text.trim(), '')
  writeTask(id, doc)
}

/** —— 并发锁：同一任务同时只允许一个 exec（防止两轮修复互相踩）—— */
function lockFile(id) {
  return join(TASKS, `${id}.lock`)
}

export function acquireLock(id) {
  const file = lockFile(id)
  if (existsSync(file)) {
    const raw = readFileSync(file, 'utf8').trim()
    const pid = Number(raw.split(/\s+/)[0])
    let alive = false
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0)
        alive = true
      } catch {
        alive = false
      }
    }
    if (alive) throw new Error(`任务 ${id} 正在被执行（pid ${pid}），拒绝并发；如果是上次异常退出留下的锁，用 run.mjs resume ${id} 清掉`)
    unlinkSync(file)
  }
  writeFileSync(file, `${process.pid} ${now()}`)
  return file
}

export function releaseLock(id) {
  const file = lockFile(id)
  try {
    unlinkSync(file)
  } catch {
    /* 没锁就算了 */
  }
}

/** 审批范围：记在机器状态里，exec 时校验。 */
export function grantApproval(id, note) {
  const st = readState(id)
  st.approved = { at: now(), note }
  writeState(id, st)
  approve(id, note)
  return st.approved
}

export function approvalOf(id) {
  return readState(id).approved ?? null
}

/** 记一轮修改日志（用于回滚）。 */
export function pushJournal(id, entry) {
  const st = readState(id)
  if (!Array.isArray(st.journal)) st.journal = []
  st.journal.push({ at: now(), ...entry })
  writeState(id, st)
  return st.journal.length
}

export function lastJournal(id) {
  const st = readState(id)
  const j = st.journal ?? []
  return j.length > 0 ? j[j.length - 1] : null
}

/** 可执行队列：状态 RUNNING 且有计划、没锁，按 优先级 → 创建时间 排序。 */
export function runnableQueue() {
  const prioRank = { P0: 0, P1: 1, P2: 2 }
  return listTasks()
    .filter((t) => t.当前 === 'RUNNING' || t.当前 === 'PLANNING' || t.当前 === 'REPAIRING')
    .map((t) => {
      const st = readState(t.id)
      let plan = null
      try {
        plan = readPlan(t.id)
      } catch {
        plan = null
      }
      const hasPlan = Array.isArray(plan) && plan.length > 0
      const locks = existsSync(join(TASKS, `${t.id}.lock`))
      return {
        id: t.id,
        需求: String(t.需求 ?? '').slice(0, 40),
        当前: t.当前,
        优先级: t.优先级 ?? 'P2',
        计划步数: hasPlan ? plan.length : 0,
        可执行: hasPlan && !locks,
        有锁: locks,
        尝试: st.attempts ?? 0,
      }
    })
    .filter((x) => x.可执行)
    .sort((a, b) => (prioRank[a.优先级] ?? 9) - (prioRank[b.优先级] ?? 9) || String(a.id).localeCompare(String(b.id)))
}
