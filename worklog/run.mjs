#!/usr/bin/env node
/**
 * DSH 多 Agent 协作 —— 单入口编排器（阶段 1 最小闭环）
 *
 * 一条命令一个动作，每步都落台账，状态机强校验，高危先拦。
 *
 *   new "<中文需求>"               分流 → 风险扫描 → 建任务（自动进 ANALYZING / RUNNING / WAITING_APPROVAL）
 *   contract <id> [--no-think]     调豆包出任务合同 → 校验 → 落台账（ANALYZING → PLANNING）
 *   approve <id> [说明]            记录人工放行（WAITING_APPROVAL → PLANNING）
 *   state <id> <STATE> [说明]      显式状态迁移（非法迁移会被拒）
 *   evidence <id> <标签> -- <命令>  跑一条验收检查，记录命令/退出码/输出片段
 *   report <id> --text "..."|--file f|stdin   写入最终中文报告
 *   plan <id> --file plan.json     登记执行计划（步骤数组 [{label,cmd}]）
 *   exec <id> [--auto-repair] [--max 3]  执行计划；失败自动开工单，可自动修复重试（阶段 2）
 *   repair <id>                    只生成修复工单，交给外部工程师（主控派子代理）
 *   deliver <id> --json patch.json 应用工程师产出（补丁）并回到可重跑状态
 *   verify <id>                    全部证据 PASS → REVIEWING
 *   rollback <id>                  回滚最近一轮工程师修改
 *   resume <id>                    异常恢复：清锁 + 给出下一步
 *   status <id>                    人话状态：在哪一步/卡什么/下一步
 *   pending                        列出所有待人工确认的任务
 *   list | show <id>
 *
 * 约定：所有子命令输出一行 JSON，便于上层（Agent）解析。
 */
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { triage } from './lib/triage.mjs'
import { guard, describeGuard } from './lib/guard.mjs'
import { contractGate, validateContract } from './lib/contract.mjs'
import { acquireLock, runnableQueue, appendRecord, approvalOf, approve, createTask, currentState, evidenceSummary, grantApproval, kindStats, lastEvidenceStatus, lastJournal, listTasks, pushJournal, readPlan, readState, readTask, recordAcceptance, recordContract, recordEvidence, recordPlan, recordReport, recordTicket, releaseLock, setState, setMeta, updateIndex, writeState } from './lib/ledger.mjs'
import { chatAny, extractJson, isQuotaError, ANALYST_SYSTEM } from './lib/doubao.mjs'
import { applyFiles, rollback, runPlan, snapshotPlanFiles, verifySnapshot } from './lib/executor.mjs'
import { scanPlan } from './lib/policy.mjs'
import { costOfTask, recordCall, summarize } from './lib/cost.mjs'
import { chooseEngineer, chooseRoute } from './lib/route.mjs'
import { arkQuotaCooldownLeft, clearArkQuota, clearCooldown, cooldownLeft, markArkQuota, markCooldown, substituteBackend } from './lib/quota.mjs'
import { renderBoard } from './lib/board.mjs'
import { codexAvailable, codexOaiReady, proposeFixViaCodex } from './lib/codex.mjs'
import { loadMemory, markUsed, matchExperiences, recordExperience, recordRun, speedStats } from './lib/memory.mjs'
import { setWorkflow, switchReport } from './lib/switch.mjs'
import { buildTicket, collectContextFiles } from './lib/ticket.mjs'
import { proposeFix, validatePatch } from './lib/engineer.mjs'
import { existsSync, writeFileSync, readFileSync as readFile, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFreshness, fingerprintWorkspace } from './lib/freshness.mjs'
import { auditRepository } from './lib/audit.mjs'
import { buildPrDraft, createTaskWorktree, removeTaskWorktree, repoRoot, taskWorkspace, worktreeStatus } from './lib/worktree.mjs'

// worklog 根目录。以前工单路径写死成 join('worklog','tasks',…)，
// 依赖"调用方的 cwd 就是项目根"——在隔离目录（bench 的 .gold/<case>）里跑 exec 会
// ENOENT: worklog/tasks/<id>.ticket-1.md，而那个报错被 bench 当成"首轮 FAIL 证据"，
// 于是 b2 长期假阳性：它从来没真正走过生成工单这条路。现在跟随 WORKLOG_DIR。
const WORKLOG_ROOT = process.env.WORKLOG_DIR ?? dirname(fileURLToPath(import.meta.url))

const argv = process.argv.slice(2)

// 工程师后端：'doubao'（默认，HTTP 直连）或 'codex'（本机 Codex CLI，只读沙盒出补丁）
const ENGINEER_FLAG_IDX = argv.indexOf('--engineer')
// 'auto' = 按领域 + 失败轮次自动挑（见 route.mjs 的 chooseEngineer）；也可显式指定 doubao / codex / codex:ds / codex:dsflash
const ENGINEER_BACKEND = (ENGINEER_FLAG_IDX >= 0 ? argv[ENGINEER_FLAG_IDX + 1] : process.env.ENGINEER) ?? 'auto'
// codex 失败时是否回退豆包（默认回退，除非显式 --no-fallback）
const CODEX_FALLBACK = !argv.includes('--no-fallback')
const cmd = argv[0]

function out(obj, code = 0) {
  console.log(JSON.stringify(obj, null, 2))
  process.exit(code)
}

function fail(message, code = 1) {
  out({ ok: false, error: message }, code)
}

/** 真实验收完成后，把“通过/失败”与该工作区的内容指纹一起写入机器侧车。 */
function stampAcceptance(id, cwd, source, ok) {
  const fp = fingerprintWorkspace(cwd)
  return recordAcceptance(id, { hash: fp.hash, files: fp.files, source, ok })
}

/** 拼回 shell 命令时为每个参数补引号，否则 `-- ... "带空格参数"` 会被打散。 */
function shellQuote(token) {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(token)) return token
  return `'${token.replace(/'/g, `'\\''`)}'`
}

function need(id) {
  if (!id) fail('缺少任务号')
  try {
    return readTask(id)
  } catch (error) {
    fail(error.message)
  }
}

function runNew(rest) {
  // 优先级旗标不能混进需求正文，否则会被记进台账、被当成需求的一部分
  const prioFlags = rest.filter((x) => /^--p[012]$/i.test(x))
  const priority = prioFlags.length > 0 ? prioFlags[0].slice(2).toUpperCase() : undefined
  const text = rest.filter((x) => !/^--p[012]$/i.test(x)).join(' ').trim()
  if (!text) fail('用法：run.mjs new "<中文需求>" [--p0|--p1|--p2]')
  const t = triage(text)
  const g = guard(text)
  const mode = t.mode
  const risk = g.level === 'high' ? 'high' : g.level === 'medium' ? 'medium' : 'low'
  const id = createTask({ text, mode, risk, triageReason: t.reason, priority, domain: t.domain })
  recordEvidence(id, {
    label: '分诊与风险扫描',
    cmd: 'triage+guard',
    exitCode: 0,
    ok: risk !== 'high',
    out: `${t.mode}｜${t.reason}\n${describeGuard(g)}`,
  })

  let state = 'PENDING'
  let nextAction
  if (g.requiresApproval) {
    state = setState(id, 'WAITING_APPROVAL', `命中高危：${g.hits.map((h) => h.id).join(',')}`).to
    nextAction = 'ask_user_confirm'
  } else if (mode === 'full') {
    state = setState(id, 'ANALYZING', '复杂需求，先出任务合同').to
    nextAction = `run.mjs contract ${id}`
  } else {
    state = setState(id, 'RUNNING', `${mode} 档直接执行`).to
    nextAction = 'lead_execute'
  }

  return out({
    ok: true,
    id,
    mode,
    domain: t.domain,
    risk,
    priority: readTask(id).meta.优先级,
    state,
    triage: t,
    guard: g,
    requiresApproval: g.requiresApproval,
    nextAction,
  })
}

async function runContract(rest) {
  const id = rest[0]
  const doc = need(id)
  const route = chooseRoute({ mode: doc.meta.模式 ?? 'full', risk: doc.meta.风险 ?? 'low', role: 'analyst' })
  const think = rest.includes('--no-think') ? false : rest.includes('--think') ? true : route.think
  const requirement = doc.meta.需求
  if (!requirement) fail('台账里没有原始需求')
  try {
    // 纠错循环（M-D 简化版）：合同校验不过 → 把问题甩回分析师重写，最多 2 轮
    const attempts = []
    let r
    let contract
    let problems = []
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const messages = [
        { role: 'system', content: ANALYST_SYSTEM },
        { role: 'user', content: `用户原话：\n${requirement}\n\n今天是 ${new Date().toISOString().slice(0, 10)}。请输出任务合同 JSON。` },
      ]
      if (attempt > 1) {
        messages.push({ role: 'assistant', content: JSON.stringify(contract) })
        messages.push({
          role: 'user',
          content: `上一版合同被校验器拒绝，问题：\n- ${problems.join('\n- ')}\n\n请修正这些点，重写完整 JSON。验收标准必须是可直接执行的检查（命令、文件内容、具体界面断言），不得出现"美观/正常"这类无法判定的措辞。`,
        })
      }
      // 主力（pro）额度打顶时自动退到 lite，不让合同生成这一步因为额度瘫掉
      r = await chatAny({ messages, think, maxTokens: route.maxTokens })
      if (r.fellBack) appendRecord(id, `分析师改用备用模型 ${r.model}（主力不可用）`)
      recordCall({ taskId: id, role: 'analyst', model: r.model ?? route.model, usage: r.usage, think, elapsedMs: r.elapsedMs, ok: true })
      contract = extractJson(r.content)
      problems = validateContract(contract)
      attempts.push({ attempt, validation: problems.length === 0 ? 'PASS' : 'FAIL', problems, elapsedMs: r.elapsedMs })
      if (problems.length === 0) break
    }
    const gate = contractGate(contract)
    // 台账里的 task_id 以本地任务号为准（豆包的是它自己编的）
    recordContract(id, contract, { validation: problems.length === 0 ? 'PASS' : 'FAIL', problems, questions: gate.questions })

    let state = currentState(id)
    if (state === 'ANALYZING') state = setState(id, 'PLANNING', '合同已生成').to
    if (!gate.canRun && state !== 'WAITING_APPROVAL') {
      state = setState(id, 'WAITING_APPROVAL', gate.blockers.join('；')).to
    }

    return out({
      ok: problems.length === 0,
      id,
      state,
      elapsedMs: r.elapsedMs,
      usage: r.usage,
      route: { model: route.model, think, maxTokens: route.maxTokens, reason: route.reason },
      cost: costOfTask(id),
      validation: problems.length === 0 ? 'PASS' : 'FAIL',
      problems,
      attempts,
      canRun: gate.canRun,
      blockers: gate.blockers,
      questions: gate.questions,
      contract,
      nextAction: gate.canRun ? `run.mjs state ${id} RUNNING` : 'ask_user_confirm',
    }, problems.length === 0 ? 0 : 1)
  } catch (error) {
    return out({ ok: false, id, error: error.message, code: error.code ?? 'ERROR' }, 2)
  }
}

function runApprove(rest) {
  const id = rest[0]
  need(id)
  const note = rest.slice(1).join(' ') || '用户口头确认'
  const granted = grantApproval(id, note)
  const cur = currentState(id)
  const next = cur === 'WAITING_APPROVAL' ? setState(id, 'PLANNING', `人工放行：${note}`).to : cur
  out({ ok: true, id, state: next, approved: granted, nextAction: `run.mjs exec ${id}` })
}

function runState(rest) {
  const id = rest[0]
  const to = rest[1]
  need(id)
  if (!to) fail('用法：run.mjs state <id> <STATE> [说明]')
  if (to === 'REVIEWING' || to === 'COMPLETED') {
    const fresh = checkFreshness(readState(id).lastGood, taskWorkspace(id))
    if (!fresh.ok) fail(`不许进 ${to}：${fresh.reason}`)
  }
  // 完成门禁：没有证据、或最后一条证据是 FAIL，一律不许进 COMPLETED
  if (to === 'COMPLETED') {
    const last = lastEvidenceStatus(id)
    if (last === undefined) fail(`不许进 COMPLETED：${id} 还没有任何验收证据`)
    if (last === 'FAIL') fail(`不许进 COMPLETED：最后一条验收证据是 FAIL，先修复再验`)
  }
  if (to === 'REVIEWING') {
    const summary = evidenceSummary(id)
    if (summary.total === 0) fail(`不许进 REVIEWING：${id} 没有任何验收证据（先跑 run.mjs evidence）`)
  }
  try {
    const r = setState(id, to, rest.slice(2).join(' '))
    // 进终态就清锁：避免上次异常退出留下的锁把任务永久锁死
    if (to === 'COMPLETED' || to === 'FAILED') releaseLock(id)
    out({ ok: true, id, ...r })
  } catch (error) {
    out({ ok: false, id, error: error.message }, 1)
  }
}

function runEvidence(rest) {
  const id = rest[0]
  need(id)
  const sep = rest.indexOf('--')
  if (sep < 0) fail('用法：run.mjs evidence <id> <标签> -- <命令>')
  const label = rest.slice(1, sep).join(' ').trim() || '检查'
  let argv = rest.slice(sep + 1)
  // --shell：允许直接写 shell 运算符（&&、|、>）；不加则逐参数转义，避免运算符被当程序名
  const rawShell = argv[0] === '--shell'
  if (rawShell) argv = argv.slice(1)
  const command = rawShell ? argv.join(' ') : argv.map(shellQuote).join(' ')
  if (!command) fail('缺少要执行的命令')
  if (!rawShell && /(&&|\|\||[;|><`])/.test(argv.join(' '))) {
    fail(`证据命令里出现了 shell 运算符（&& / | / ; / >），逐参数转义会把它当成程序名。请二选一：① 加 --shell 原样执行；② 拆成多条 evidence`)
  }
  let exitCode = 0
  let output = ''
  const workDir = taskWorkspace(id)
  try {
    output = execSync(command, { cwd: workDir, shell: '/bin/bash', encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    exitCode = typeof error.status === 'number' ? error.status : 1
    output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`
  }
  if (exitCode === 127) output += '\n[提示] exit 127 = 命令或路径不存在（不是测试失败，是没找到要跑的程序）'
  recordEvidence(id, { label, cmd: command, exitCode, out: output, ok: exitCode === 0 })
  stampAcceptance(id, workDir, 'evidence', exitCode === 0)
  out({ ok: exitCode === 0, id, label, cmd: command, exitCode, output: output.slice(-1200) })
}

function runReport(rest) {
  const id = rest[0]
  need(id)
  const textFlag = rest.indexOf('--text')
  const fileFlag = rest.indexOf('--file')
  let text = ''
  if (textFlag >= 0) text = rest.slice(textFlag + 1).join(' ')
  else if (fileFlag >= 0) text = readFileSync(rest[fileFlag + 1], 'utf8')
  else if (!process.stdin.isTTY) text = readFileSync(0, 'utf8')
  if (!text.trim()) fail('报告内容为空：用 --text / --file / stdin 传入')
  recordReport(id, text)
  out({ ok: true, id, bytes: text.length })
}

function parseStepsFile(rest) {
  const fileFlag = rest.indexOf('--file')
  if (fileFlag < 0) fail('用法：run.mjs plan <id> --file plan.json（内容为 [{"label":"AC1","cmd":"node x.test.mjs"}]）')
  const raw = readFile(rest[fileFlag + 1], 'utf8')
  let steps
  try {
    steps = JSON.parse(raw)
  } catch (error) {
    fail(`计划文件不是合法 JSON：${error.message}`)
  }
  if (!Array.isArray(steps) || steps.length === 0) fail('计划必须是非空数组')
  for (const [i, s] of steps.entries()) {
    if (!s || typeof s.cmd !== 'string' || s.cmd.trim() === '') fail(`计划第 ${i + 1} 步缺少 cmd`)
  }
  return steps.map((s, i) => {
    const step = { label: s.label ?? `第${i + 1}步`, cmd: s.cmd }
    if (s.timeoutMs !== undefined) {
      const t = Number(s.timeoutMs)
      if (!Number.isFinite(t) || t <= 0) fail(`计划第 ${i + 1} 步的 timeoutMs 必须是正数`)
      step.timeoutMs = t
    }
    return step
  })
}

function runPlanCmd(rest) {
  const id = rest[0]
  need(id)
  const steps = parseStepsFile(rest)
  // 命令级闸门（阶段 3）：计划里的每条命令都要过一遍策略分级
  const scan = scanPlan(steps)
  if (scan.denied.length > 0) {
    recordEvidence(id, {
      label: '计划命令分级',
      cmd: 'policy.scanPlan',
      exitCode: 1,
      ok: false,
      out: `硬拒 ${scan.denied.length} 条：\n${scan.reasons.join('\n')}`,
    })
    return out({ ok: false, id, error: '计划里含硬拒命令，已拒绝登记', denied: scan.denied, reasons: scan.reasons }, 1)
  }
  if (scan.needsApproval.length > 0 && !approvalOf(id)) {
    recordPlan(id, steps)
    setMeta(id, '计划', `${steps.length} 步（待授权 ${scan.needsApproval.length} 条）`)
    const state = currentState(id) === 'WAITING_APPROVAL' ? 'WAITING_APPROVAL' : setState(id, 'WAITING_APPROVAL', `命令需人工确认：${scan.needsApproval.map((x) => x.cmd).join('; ')}`).to
    return out({
      ok: false,
      id,
      state,
      needsApproval: scan.needsApproval,
      reasons: scan.reasons,
      nextAction: `run.mjs approve ${id} "说明" 然后 run.mjs exec ${id}`,
    }, 1)
  }
  recordPlan(id, steps)
  const snapshot = snapshotPlanFiles(steps, { cwd: taskWorkspace(id) })
  const st0 = readState(id)
  st0.frozen = snapshot
  // 判据换了或重新冻结：即使文件碰巧没变，也要求按新计划重新出一次通过证据。
  delete st0.lastGood
  delete st0.acceptance
  writeState(id, st0)
  setMeta(id, '计划', `${steps.length} 步${Object.keys(snapshot).length ? `（冻结 ${Object.keys(snapshot).length} 个判据文件）` : ''}`)
  let state = currentState(id)
  if (state === 'PENDING' || state === 'PLANNING') state = setState(id, 'RUNNING', '计划已登记').to
  out({ ok: true, id, steps, state, frozen: snapshot, policy: { level: scan.level, reasons: scan.reasons }, nextAction: `run.mjs exec ${id}` })
}

/** 记录一次执行的全部步骤结果到台账。 */
function recordResults(id, results, { cwd = process.cwd(), ok = false } = {}) {
  for (const r of results) {
    recordEvidence(id, { label: r.label, cmd: r.cmd, exitCode: r.exitCode, out: r.tail, ok: r.ok })
  }
  if (results.length > 0) stampAcceptance(id, cwd, 'exec', ok)
}

/** 生成一轮工单并落盘。返回 {ticketPath, ticketText, round}。 */
function makeTicket(id, doc, failure, signature, round, sameSignatureTwice, strategy, cwd = process.cwd()) {
  const plan = readPlan(id) ?? []
  const contract = (() => {
    const body = (doc.sections.合同 ?? []).join('\n')
    const m = /```json\n([\s\S]*?)```/.exec(body)
    if (!m) return null
    try {
      return JSON.parse(m[1])
    } catch {
      return null
    }
  })()
  const st = readState(id)
  const experiences = matchExperiences({ text: `${doc.meta.需求}\n${plan.map((x) => x.cmd).join('\n')}`, signature, limit: 3 })
  const text = buildTicket({
    id,
    requirement: doc.meta.需求,
    contract,
    plan,
    failure,
    signature,
    round,
    history: st.history,
    sameSignatureTwice,
    strategy,
    experiences,
    contextFiles: collectContextFiles({ plan, failure, cwd }),
  })
  const ticketPath = join(WORKLOG_ROOT, 'tasks', `${id}.ticket-${round}.md`)
  mkdirSync(dirname(ticketPath), { recursive: true })
  writeFileSync(ticketPath, text)
  recordTicket(id, text, round)
  if (experiences.length > 0) {
    const st2 = readState(id)
    st2.advice = experiences.map((x) => x.entry.id)
    writeState(id, st2)
  }
  return { ticketPath, ticketText: text, round, experiences: experiences.map((x) => x.entry.id) }
}

async function runExec(rest) {
  const id = rest[0]
  const doc = need(id)
  const auto = rest.includes('--auto-repair')
  const maxFlag = rest.indexOf('--max')
  const maxRounds = maxFlag >= 0 ? Number(rest[maxFlag + 1]) : 3
  const plan = readPlan(id)
  if (!plan) fail(`任务 ${id} 还没有执行计划，先跑 run.mjs plan ${id} --file plan.json`)
  const workDir = taskWorkspace(id)

  // 命令级闸门复核（防 plan 之后计划被改过）
  const scan = scanPlan(plan)
  if (scan.denied.length > 0) return out({ ok: false, id, error: '计划含硬拒命令，拒绝执行', denied: scan.denied }, 1)
  if (scan.needsApproval.length > 0 && !approvalOf(id)) {
    if (currentState(id) === 'RUNNING') setState(id, 'WAITING_APPROVAL', '计划中有需确认的命令')
    return out({ ok: false, id, state: currentState(id), error: '计划中有需人工确认的命令，先 approve', needsApproval: scan.needsApproval }, 1)
  }

  const budgetFlag = rest.indexOf('--budget')
  const budgetMs = (budgetFlag >= 0 ? Number(rest[budgetFlag + 1]) : 1800) * 1000
  acquireLock(id)
  const startedAt = Date.now()
  const usedExp = []
  try {
  let guardCount = 0
  for (;;) {
    guardCount += 1
    if (guardCount > 12) return out({ ok: false, id, error: '循环次数超限，已停止（疑似修复无效）' }, 1)

    let state = currentState(id)
    if (state === 'PLANNING' || state === 'PENDING') state = setState(id, 'RUNNING', '开始执行').to
    if (state !== 'RUNNING') {
      return out({ ok: false, id, state, error: `当前状态 ${state} 不允许执行（需 RUNNING）` }, 1)
    }

    // 验收脚本冻结校验：判据文件被改过 → 直接判死，不给自动修复机会（那是作弊不是修 bug）
    const chk = verifySnapshot(readState(id).frozen, { cwd: workDir })
    if (!chk.ok) {
      recordEvidence(id, {
        label: '验收判据完整性',
        cmd: 'verifySnapshot',
        exitCode: 1,
        ok: false,
        out: `被判据文件被修改：${chk.changed.map((c) => c.path).join(', ')}`,
      })
      setState(id, 'FAILED', '验收判据文件被篡改，停止自动修复')
      return out({ ok: false, id, state: currentState(id), error: '验收判据被篡改（计划里的脚本文件被改过），已停手，需要你确认', changed: chk.changed }, 1)
    }
    const r = runPlan(plan, { cwd: workDir, budgetMs })
    recordResults(id, r.results, { cwd: workDir, ok: r.ok })
    if (r.ok) {
      const s = readState(id)
      markUsed(usedExp, id)
      recordRun({ taskId: id, demand: doc.meta.需求, attempts: s.attempts, passed: true, elapsedMs: Date.now() - startedAt, usedExperiences: usedExp })
      // 修好了就把这次教训沉淀下来（下一单同类任务直接看得到）
      if (s.attempts > 0) {
        const firstSig = s.signatures[0] ?? ''
        const lastNote = (s.history ?? []).slice(-1)[0]?.note ?? ''
        const lastPatch = (s.journal ?? []).slice(-1)[0]
        recordExperience({
          kind: 'pitfall',
          symptom: `${doc.meta.需求.slice(0, 60)}｜${String(firstSig).slice(0, 160)}`,
          rootCause: lastNote.slice(0, 200),
          fix: lastNote || `改了 ${(lastPatch?.applied ?? []).map((a) => a.path).join(',') || '实现文件'}`,
          evidence: [id],
          tags: tokenizeTags(doc.meta.需求),
        })
      }
      return out({
        ok: true,
        id,
        state: currentState(id),
        passed: r.results.length,
        attempts: s.attempts,
        usedExperiences: usedExp,
        nextAction: `run.mjs verify ${id}`,
      })
    }

    // —— 失败：走纠错闭环 ——
    const st = readState(id)
    st.attempts += 1
    const prev = st.signatures[st.signatures.length - 1]
    st.signatures.push(r.signature)
    let streak = 1
    for (let i = st.signatures.length - 1; i > 0; i -= 1) {
      if (st.signatures[i] === st.signatures[i - 1]) streak += 1
      else break
    }
    const sameTwice = streak >= 2
    writeState(id, st)
    setMeta(id, '尝试', `${st.attempts} 轮`)

    if (st.attempts > maxRounds) {
      const j = lastJournal(id)
      let rolledBack = null
      if (j?.applied?.length) {
        rolledBack = rollback(j.applied, { cwd: workDir })
        appendRecord(id, `自动回滚第 ${j.round} 轮修改：${rolledBack.done.map((d) => `${d.path}(${d.action})`).join(', ') || '无'}`)
      }
      setState(id, 'FAILED', `修复 ${maxRounds} 轮仍未通过${rolledBack ? '，已回滚最后一轮修改' : ''}`)
      recordRun({ taskId: id, demand: doc.meta.需求, attempts: st.attempts, passed: false, elapsedMs: Date.now() - startedAt, usedExperiences: usedExp })
      return out({
        ok: false,
        id,
        state: currentState(id),
        attempts: st.attempts,
        error: `已修复 ${maxRounds} 轮仍未通过，停下等你决定`,
        failure: { label: r.failed.label, exitCode: r.failed.exitCode, tail: r.failed.tail.slice(0, 800) },
        rolledBack,
      }, 1)
    }
    if (streak >= 3) {
      setState(id, 'FAILED', '同类失败连续 3 次，判定为策略无效')
      return out({
        ok: false,
        id,
        state: currentState(id),
        attempts: st.attempts,
        error: '同类失败连续 3 次（指纹相同），自动修复已判定无效，需要人工介入或换方案',
        signature: r.signature.slice(0, 200),
      }, 1)
    }

    if (currentState(id) === 'RUNNING') setState(id, 'REPAIRING', `第 ${st.attempts} 轮修复：${r.failed.label}`)
    const t = makeTicket(id, readTask(id), r.failed, r.signature, st.attempts, sameTwice, '', workDir)
    for (const eid of t.experiences ?? []) if (!usedExp.includes(eid)) usedExp.push(eid)

    if (!auto) {
      return out({
        ok: false,
        id,
        state: currentState(id),
        attempts: st.attempts,
        sameSignatureTwice: sameTwice,
        ticket: t.ticketPath,
        failure: { label: r.failed.label, cmd: r.failed.cmd, exitCode: r.failed.exitCode, tail: r.failed.tail.slice(-900) },
        nextAction: `把 ${t.ticketPath} 交给工程师，产出补丁后用 run.mjs deliver ${id} --json <patch.json>`,
      }, 1)
    }

    // 自动修复：后端由 auto / --engineer 决定
    let patch
    const engRoute = chooseRoute({ mode: doc.meta.模式 ?? 'full', risk: doc.meta.风险 ?? 'low', role: 'engineer', attempts: st.attempts })
    // 自动挑后端：领域 + 风险 + 第几轮（auto 时才计算，显式指定就照办）
    // 注意：st.attempts 在这里已经 +1 了，梯队要按"此前失败过几轮"算，所以要减 1
    const oai = codexOaiReady()
    const picked = ENGINEER_BACKEND === 'auto' ? chooseEngineer({ domain: doc.meta.领域 ?? 'general', risk: doc.meta.风险 ?? 'low', attempts: Math.max(0, st.attempts - 1), mode: doc.meta.模式 ?? 'full', oaiReady: oai.ready }) : { backend: ENGINEER_BACKEND, reason: '显式指定' }
    let engineerBackend = picked.backend
    // 冷却期内别去撞第二次：方舟（codex 走方舟时 429 要自己重试约 1 分钟）/ 会员额度（会报 usage limit）
    for (const [kind, label] of [['oai', '会员额度'], ['ark', '方舟额度']]) {
      const left = cooldownLeft(kind)
      if (left <= 0) continue
      const sub = substituteBackend(engineerBackend)
      if (sub !== engineerBackend) {
        appendRecord(id, `${label}冷却中（还剩 ${Math.ceil(left / 60000)} 分钟）：${engineerBackend} → ${sub}`)
        engineerBackend = sub
      }
    }
    appendRecord(id, `工程师后端=${engineerBackend}（${picked.reason}）`)

    // 单次调用某个后端。codex 系走只读沙盒+补丁回传；doubao 系走 HTTP + 工单
    const callBackend = async (backend) => {
      if (backend.startsWith('codex')) {
        const profile = backend.includes(':') ? backend.split(':')[1] : undefined
        const c = proposeFixViaCodex(t.ticketText, { cwd: workDir, profile })
        if (c.ok) {
          const p = { note: c.note, files: c.files, elapsedMs: c.elapsedMs, usage: c.tokensUsed ? { total_tokens: c.tokensUsed } : null }
          recordCall({ taskId: id, role: 'engineer-codex', model: c.model, usage: p.usage, think: false, elapsedMs: c.elapsedMs, ok: true })
          appendRecord(id, `工程师=codex(${c.model}) 第 ${st.attempts} 轮：${c.note || '（无说明）'}｜改动 ${p.files.map((f) => f.path).join(', ')}｜${Math.round(c.elapsedMs / 1000)}s`)
          return p
        }
        throw Object.assign(new Error(c.error || c.stderr || `codex 未产出补丁（exit=${c.exitCode}）`), { code: 'CODEX_FAILED' })
      }
      const p = await proposeFix(t.ticketText, { think: engRoute.think, maxTokens: engRoute.maxTokens })
      recordCall({ taskId: id, role: 'engineer', model: engRoute.model, usage: p.usage, think: engRoute.think, elapsedMs: p.elapsedMs ?? 0, ok: true })
      return p
    }

    try {
      try {
        patch = await callBackend(engineerBackend)
      } catch (err) {
        // 方舟额度打到顶时，别把任务钉死：同一轮内自动换到另一条额度独立的链路（DeepSeek）
        if (isQuotaError(err) && !engineerBackend.startsWith('codex:ds')) {
          const kind = engineerBackend === 'codex:oai' ? 'oai' : 'ark'
          if (kind === 'oai') markCooldown('oai')
          else markArkQuota()
          const sub = substituteBackend(engineerBackend)
          appendRecord(id, `后端 ${engineerBackend} 撞额度（${err.code ?? 'SetLimitExceeded'}）：记 ${Math.round(Number(process.env.QUOTA_COOLDOWN_MIN ?? 120))} 分钟冷却，本轮自动改派 ${sub}`)
          engineerBackend = sub
          patch = await callBackend(sub)
        } else {
          throw err
        }
      }
    } catch (error) {
      // 额度/限流不是"修不好"：标成等人确认，别让一次 429 把任务钉死成失败
      if (isQuotaError(error)) {
        setState(id, 'WAITING_APPROVAL', `模型额度受限（不是代码问题）：${error.message.slice(0, 100)}`)
        appendRecord(id, '等额度恢复后重跑：run.mjs approve 后 exec，或换 --engineer codex:ds')
        return out({ ok: false, id, state: currentState(id), error: `额度受限：${error.message}`, quota: true, ticket: t.ticketPath }, 3)
      }
      setState(id, 'FAILED', `工程师调用失败：${error.message.slice(0, 80)}`)
      return out({ ok: false, id, state: currentState(id), error: error.message, ticket: t.ticketPath }, 2)
    }
    st.lastRoute = { model: engRoute.model, think: engRoute.think, maxTokens: engRoute.maxTokens, reason: engRoute.reason }
    const problems = validatePatch(patch)
    if (problems.length > 0) {
      // 不合规不算终点：把问题写进历史，下一轮工单会带上，继续耗用重试额度
      st.history.push({ round: st.attempts, signature: r.signature, note: `产出不合规被拒：${problems.join('；')}` })
      writeState(id, st)
      appendRecord(id, `第 ${st.attempts} 轮工程师产出不合规：${problems.join('；')}`)
      if (currentState(id) === 'REPAIRING') setState(id, 'RUNNING', '产出不合规，重新修复')
      continue
    }
    const applied = applyFiles(patch.files, { cwd: workDir, protectedPaths: Object.keys(readState(id).frozen ?? {}) })
    recordEvidence(id, {
      label: `第 ${st.attempts} 轮修复应用`,
      cmd: 'applyFiles',
      exitCode: applied.rejected.length === 0 ? 0 : 1,
      ok: applied.rejected.length === 0,
      out: `note: ${patch.note}\n应用 ${applied.applied.length} 个文件：${applied.applied.map((a) => a.path).join(', ') || '无'}\n拒绝 ${applied.rejected.length} 个：${applied.rejected.map((x) => `${x.path}(${x.reason})`).join(', ') || '无'}`,
    })
    pushJournal(id, { round: st.attempts, applied: applied.applied })
    st.history.push({ round: st.attempts, signature: r.signature, note: patch.note })
    writeState(id, st)
    if (applied.applied.length === 0) {
      // 全部被拒同样不是终点：把拒绝原因回灌给下一轮
      const reason = applied.rejected.map((x) => `${x.path}（${x.reason}）`).join('；') || '补丁为空'
      st.history.push({ round: st.attempts, signature: r.signature, note: `补丁全部被拒：${reason}` })
      writeState(id, st)
      appendRecord(id, `第 ${st.attempts} 轮补丁全部被拒：${reason}`)
      if (currentState(id) === 'REPAIRING') setState(id, 'RUNNING', '补丁被拒，重新修复')
      continue
    }
    if (currentState(id) === 'REPAIRING') setState(id, 'RUNNING', `第 ${st.attempts} 轮修复已应用，重跑验收`)
  }
  } finally {
    releaseLock(id)
  }
}

/** quota：看/清方舟额度冷却（额度恢复了手动清，不用等满 2 小时） */
function runQuota(rest) {
  const kindIdx = rest.indexOf('--kind')
  const kind = kindIdx >= 0 ? String(rest[kindIdx + 1] ?? 'ark') : 'ark'
  const markIdx = rest.indexOf('--mark')
  if (markIdx >= 0) {
    const minutes = Number(rest[markIdx + 1] ?? 120)
    const until = kind === 'oai' ? markCooldown('oai', minutes * 60 * 1000) : markArkQuota(minutes * 60 * 1000)
    return out({ ok: true, marked: true, minutes, until })
  }
  if (rest.includes('--clear')) {
    if (kind === 'oai') clearCooldown('oai')
    else clearArkQuota()
    return out({ ok: true, cleared: true, nextAction: '方舟系后端已恢复可用' })
  }
  const left = kind === 'oai' ? cooldownLeft('oai') : arkQuotaCooldownLeft()
  return out({
    ok: true,
    cooling: left > 0,
    leftMinutes: Math.ceil(left / 60000),
    hint: left > 0 ? '冷却期内方舟系后端会自动改派 codex:ds；额度恢复后用 quota --clear 立即解除' : '未在冷却，方舟系后端可用',
  })
}

function runRepair(rest) {
  const id = rest[0]
  const doc = need(id)
  const st = readState(id)
  const plan = readPlan(id)
  if (!plan) fail(`任务 ${id} 还没有执行计划`)
  const last = lastEvidenceStatus(id)
  if (last !== 'FAIL') fail(`任务 ${id} 当前没有 FAIL 证据，不需要修复`)
  const sigLine = (doc.sections.证据 ?? []).filter((l) => l.includes('| FAIL')).pop()
  const round = st.attempts + 1
  st.attempts = round
  writeState(id, st)
  setMeta(id, '尝试', `${round} 轮`)
  const t = makeTicket(id, doc, { label: '见证据最后一条 FAIL', cmd: sigLine ?? '', exitCode: 1, tail: (doc.sections.证据 ?? []).slice(-12).join('\n') }, `manual-${round}`, round, false, '', taskWorkspace(id))
  if (currentState(id) === 'RUNNING') setState(id, 'REPAIRING', `第 ${round} 轮手工修复`)
  out({ ok: true, id, state: currentState(id), round, ticket: t.ticketPath, nextAction: `把工单交给工程师，产出补丁后 run.mjs deliver ${id} --json <patch.json>` })
}

function runDeliver(rest) {
  const id = rest[0]
  need(id)
  const flag = rest.indexOf('--json')
  if (flag < 0) fail('用法：run.mjs deliver <id> --json <patch.json>')
  let patch
  try {
    patch = JSON.parse(readFile(rest[flag + 1], 'utf8'))
  } catch (error) {
    fail(`补丁文件解析失败：${error.message}`)
  }
  const problems = validatePatch(patch)
  if (problems.length > 0) fail(`补丁不合规：${problems.join('；')}`)
  const applied = applyFiles(patch.files, { cwd: taskWorkspace(id), protectedPaths: Object.keys(readState(id).frozen ?? {}) })
  recordEvidence(id, {
    label: '工程师产出应用',
    cmd: 'applyFiles',
    exitCode: applied.rejected.length === 0 ? 0 : 1,
    ok: applied.rejected.length === 0,
    out: `note: ${patch.note ?? ''}\n应用：${applied.applied.map((a) => a.path).join(', ') || '无'}\n拒绝：${applied.rejected.map((x) => `${x.path}(${x.reason})`).join(', ') || '无'}`,
  })
  if (applied.applied.length === 0) return out({ ok: false, id, error: '没有可应用的修改', applied }, 1)
  // 记进回滚日志（阶段 3）：人工 deliver 的修改也必须可回滚
  pushJournal(id, { round: 'deliver', applied: applied.applied })
  if (currentState(id) === 'REPAIRING') setState(id, 'RUNNING', '补丁已应用，重跑验收')
  out({ ok: true, id, state: currentState(id), applied, nextAction: `run.mjs exec ${id}` })
}

function runVerify(rest) {
  const id = rest[0]
  need(id)
  const last = lastEvidenceStatus(id)
  if (last === undefined) fail(`任务 ${id} 没有任何验收证据`)
  if (last === 'FAIL') fail(`最后一条证据是 FAIL，不能进验收`)
  const fresh = checkFreshness(readState(id).lastGood, taskWorkspace(id))
  if (!fresh.ok) fail(`证据已过期，不能进验收：${fresh.reason}`)
  const s = evidenceSummary(id)
  const state = currentState(id) === 'REPAIRING' ? setState(id, 'RUNNING', '回到执行').to : currentState(id)
  const to = state === 'REVIEWING' ? 'REVIEWING' : setState(id, 'REVIEWING', `证据 ${s.pass} PASS / ${s.fail} FAIL`).to
  out({ ok: true, id, state: to, evidence: s, freshness: fresh, nextAction: `run.mjs state ${id} COMPLETED` })
}


/** 回滚最近一轮工程师修改。 */
function runRollback(rest) {
  const id = rest[0]
  need(id)
  const j = lastJournal(id)
  if (!j) return out({ ok: false, id, error: '该任务没有可回滚的修改记录' }, 1)
  const r = rollback(j.applied, { cwd: taskWorkspace(id) })
  if (r.done.every((d) => d.action === 'skipped')) {
    return out({ ok: false, id, round: j.round, error: '这一轮没有留下可还原的备份（可能已被回滚或原本就是新建）' }, 1)
  }
  // 回滚成功就把这一轮从日志里弹出，再次回滚会退到更早一轮
  if (r.failed.length === 0) {
    const st = readState(id)
    if (Array.isArray(st.journal) && st.journal.length > 0) st.journal.pop()
    writeState(id, st)
  }
  appendRecord(id, `人工回滚第 ${j.round} 轮修改：${r.done.map((d) => `${d.path}(${d.action})`).join(', ') || '无'}`)
  recordEvidence(id, {
    label: `回滚第 ${j.round} 轮修改`,
    cmd: 'rollback',
    exitCode: r.failed.length === 0 ? 0 : 1,
    ok: r.failed.length === 0,
    out: `还原/删除：${r.done.map((d) => `${d.path}(${d.action})`).join(', ') || '无'}\n失败：${r.failed.map((f) => f.path).join(', ') || '无'}`,
  })
  out({ ok: r.failed.length === 0, id, round: j.round, result: r, nextAction: `run.mjs exec ${id}` })
}

/** 异常恢复：清锁并给出下一步。 */
function runResume(rest) {
  const id = rest[0]
  need(id)
  releaseLock(id)
  const state = currentState(id)
  const hint =
    state === 'RUNNING' || state === 'REPAIRING'
      ? `run.mjs exec ${id}`
      : state === 'FAILED'
        ? `run.mjs state ${id} RUNNING "人工决定重试" 然后 run.mjs exec ${id}`
        : state === 'WAITING_APPROVAL'
          ? `run.mjs approve ${id} "说明" 然后 run.mjs exec ${id}`
          : `任务已 ${state}，无需恢复`
  out({ ok: true, id, state, lockCleared: true, nextAction: hint })
}

/** 人话状态：一行说清"在哪一步、卡什么、下一步做什么"。 */
function runStatus(rest) {
  const id = rest[0]
  const doc = need(id)
  const st = readState(id)
  const plan = readPlan(id) ?? []
  const ev = evidenceSummary(id)
  const lockExists = join('worklog', 'tasks', `${id}.lock`)
  const summary = `任务 ${id}｜状态 ${doc.meta.当前}｜模式 ${doc.meta.模式}｜风险 ${doc.meta.风险}｜计划 ${plan.length} 步｜证据 ${ev.pass} PASS / ${ev.fail} FAIL｜修复尝试 ${st.attempts ?? 0} 轮${approvalOf(id) ? '｜已授权' : '｜未授权'}`
  out({
    ok: true,
    id,
    summary,
    state: doc.meta.当前,
    mode: doc.meta.模式,
    risk: doc.meta.风险,
    planSteps: plan.length,
    evidence: ev,
    attempts: st.attempts ?? 0,
    approved: approvalOf(id),
    lastFailure: st.signatures?.length ? String(st.signatures[st.signatures.length - 1]).slice(0, 200) : null,
    journalRounds: (st.journal ?? []).length,
    lockFile: lockExists,
    lastRecords: (doc.sections.记录 ?? []).slice(-3),
  })
}

/** 待批清单：把所有卡在人工确认的任务列出来，附原因。 */
function runPending() {
  const tasks = listTasks().filter((t) => t.当前 === 'WAITING_APPROVAL')
  out({
    ok: true,
    count: tasks.length,
    tasks: tasks.map((t) => {
      const doc = readTask(t.id)
      const last = (doc.sections.记录 ?? []).slice(-1)[0] ?? ''
      return { id: t.id, risk: t.风险, 需求: t.需求, 待批原因: String(last).replace(/^- \[[^\]]+\] /, '') }
    }),
  })
}


/** 从需求里抽几个粗标签，用于经验归类。 */
function tokenizeTags(text) {
  const dict = ['求和', '测试', '脚本', '网页', '工具', '接口', '爬虫', '重构', '部署', '超时', '导入', '导出', '解析', '清理', '删除', '记账', '喝水', '图表', '表单', '小程序']
  return dict.filter((w) => String(text).includes(w))
}

/** 查经验：按关键词/症状找。 */
function runRecall(rest) {
  const q = rest.join(' ')
  if (!q) fail('用法：run.mjs recall <关键词或失败现场>')
  const hits = matchExperiences({ text: q, limit: 8, minScore: 0.1 })
  out({
    ok: true,
    query: q,
    count: hits.length,
    matches: hits.map((h) => ({
      id: h.entry.id,
      score: Number(h.score.toFixed(2)),
      symptom: h.entry.symptom,
      fix: h.entry.fix,
      hits: h.entry.hits,
      evidence: h.entry.evidence,
    })),
  })
}

/** 从某个任务的历史里提炼一条经验（人可读、可编辑）。 */
function runLearn(rest) {
  const id = rest[0]
  need(id)
  const st = readState(id)
  const doc = readTask(id)
  if (!st.signatures?.length) return out({ ok: false, id, error: '这个任务没有失败记录，没什么可学的' }, 1)
  const firstSig = st.signatures[0]
  const lastNote = (st.history ?? []).slice(-1)[0]?.note ?? ''
  const lastPatch = (st.journal ?? []).slice(-1)[0]
  const r = recordExperience({
    kind: 'pitfall',
    symptom: `${doc.meta.需求.slice(0, 60)}｜${String(firstSig).slice(0, 160)}`,
    rootCause: lastNote.slice(0, 200),
    fix: lastNote || `改了 ${(lastPatch?.applied ?? []).map((a) => a.path).join(',') || '实现文件'}`,
    evidence: [id],
    tags: tokenizeTags(doc.meta.需求),
  })
  out({ ok: true, id, created: r.created, entry: r.entry })
}

/** 同类任务"第二次更快"的实测对比。 */
function runStats() {
  const rows = speedStats()
  const mem = loadMemory()
  const { buckets, causes } = kindStats()
  const real = buckets.real
  out({
    ok: true,
    entries: mem.entries.length,
    runs: mem.runs.length,
    usedEntries: mem.entries.filter((e) => (e.hits ?? 0) > 0).length,
    byKind: buckets,
    causes,
    realSuccessRate: real.successRate,
    headline:
      real.successRate === null
        ? '真实需求还没有跑完一条，无法算成功率'
        : `真实需求成功率 ${(real.successRate * 100).toFixed(1)}%（${real.completed}/${real.completed + real.failed}），探针 ${buckets.probe.total} 条不计入`,
    comparisons: rows,
    verdict: rows.length === 0 ? '还没有同类任务跑过两次以上，无法比较' : rows.some((r) => r.improved) ? '有同类任务第二次确实更快（轮数下降）' : '还没有出现加速，继续积累',
  })
}


/** 成本账：总 token、按角色/任务/天/模型。 */
function runCost(rest) {
  const taskId = rest[0]
  if (taskId) return out({ ok: true, task: taskId, cost: costOfTask(taskId) })
  const sum = summarize()
  out({
    ok: true,
    calls: sum.calls,
    totalTokens: sum.totalTokens,
    promptTokens: sum.promptTokens,
    completionTokens: sum.completionTokens,
    reasoningTokens: sum.reasoningTokens,
    byRole: sum.byRole,
    byTask: sum.byTask,
    byModel: sum.byModel,
    byDay: sum.byDay,
    priced: sum.priced,
    estimatedCostYuan: sum.estimatedCostYuan,
    priceHint: '要显示金额就设 COST_PRICE_IN / COST_PRICE_OUT（元/百万 token）；没设只报 token，不编价格',
  })
}

/** 生成中文看板 HTML。 */
function runBoard(rest) {
  const file = join('worklog', 'board.html')
  writeFileSync(file, renderBoard({ tasks: listTasks(), readTask, evidenceSummary, speedStats }))
  out({ ok: true, file, bytes: readFileSync(file).length, openWith: `open ${file}` })
}

/** 可执行队列（按优先级）。 */
function runQueue() {
  const q = runnableQueue()
  out({ ok: true, count: q.length, queue: q, note: '顺序 = 优先级(P0→P2) → 创建时间；有锁的会被排除（先 resume 清锁）' })
}

/**
 * 批量执行：按队列顺序并发跑，最多 --parallel 个（默认 2），每个任务一个子进程。
 * 任务级锁 + 全局并发上限一起保护：不会两个进程跑同一个任务。
 */
async function runDrain(rest) {
  const pFlag = rest.indexOf('--parallel')
  const parallel = Math.max(1, Math.min(6, pFlag >= 0 ? Number(rest[pFlag + 1]) : 2))
  const mFlag = rest.indexOf('--max')
  const maxRounds = mFlag >= 0 ? Number(rest[mFlag + 1]) : 3
  const queue = runnableQueue()
  if (queue.length === 0) return out({ ok: true, drained: 0, note: '没有可执行任务（要有计划、状态 RUNNING/PLANNING/REPAIRING、且没有锁）' })
  if (parallel > 1) {
    const missing = queue.filter((task) => !readTask(task.id).meta.工作区 || readTask(task.id).meta.工作区 === 'default').map((task) => task.id)
    if (missing.length > 0) return out({ ok: false, error: '并行 drain 要求每个任务先创建独立 git worktree，避免共用目录互相覆盖', missing, nextAction: '对每个任务运行 run.mjs worktree create <id>；或显式 --parallel 1 串行执行' }, 1)
  }

  const results = []
  let cursor = 0
  const { spawn } = await import('node:child_process')
  const runOneTask = (task) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ['worklog/run.mjs', 'exec', task.id, '--auto-repair', '--max', String(maxRounds)], { cwd: process.cwd() })
      let buf = ''
      child.stdout.on('data', (d) => {
        buf += d
      })
      child.stderr.on('data', (d) => {
        buf += d
      })
      child.on('close', (code) => {
        let parsed = null
        try {
          parsed = JSON.parse(buf.slice(buf.indexOf('{')))
        } catch {
          parsed = null
        }
        resolve({ id: task.id, 优先级: task.优先级, exitCode: code, ok: Boolean(parsed?.ok), state: parsed?.state ?? null, attempts: parsed?.attempts ?? null, usedExperiences: parsed?.usedExperiences ?? [] })
      })
    })

  const worker = async () => {
    for (;;) {
      const idx = cursor
      cursor += 1
      if (idx >= queue.length) return
      results.push(await runOneTask(queue[idx]))
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker))
  out({
    ok: results.every((r) => r.ok),
    parallel,
    drained: results.length,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).map((r) => r.id),
    results,
  })
}

/** git worktree 隔离：create / list / status / remove。 */
function runWorktree(rest) {
  const action = rest[0]
  if (action === 'list') {
    const rows = listTasks().map((t) => ({ id: t.id, state: t.当前, workspace: t.工作区 ?? null, branch: t.分支 ?? null }))
    return out({ ok: true, repo: repoRoot(process.cwd()), worktrees: rows })
  }
  if (action === 'create' || action === 'remove' || action === 'status') {
    const id = rest[1]
    if (!id) fail(`用法：run.mjs worktree ${action} <id>`)
    need(id)
    try {
      if (action === 'create') {
        const b = rest.indexOf('--base')
        const result = createTaskWorktree(id, { cwd: process.cwd(), base: b >= 0 ? rest[b + 1] : 'HEAD' })
        return out({ ...result, nextAction: `后续 plan/exec/evidence/verify 自动在任务工作区执行；查看：run.mjs worktree status ${id}` })
      }
      if (action === 'remove') return out(removeTaskWorktree(id, { cwd: process.cwd(), force: rest.includes('--force') }))
      return out({ ok: true, ...worktreeStatus(id, { cwd: process.cwd() }) })
    } catch (error) {
      fail(error.message)
    }
  }
  fail('用法：run.mjs worktree create <id> [--base <rev>] | list | status <id> | remove <id> [--force]')
}

/** 从台账 + git 生成 PR 草稿（只写本地草稿，不 commit/push/合并）。 */
function runPr(rest) {
  const id = rest[0]
  if (!id) fail('用法：run.mjs pr <id> [--base main] [--out path]')
  need(id)
  const get = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined }
  try {
    const base = get('--base') ?? 'main'
    const outFile = get('--out')
    out(buildPrDraft(id, { cwd: process.cwd(), base, outFile }))
  } catch (error) {
    fail(`PR 草稿生成失败：${error.message}`)
  }
}

/** 公开推送前只读审计：扫描 git 已跟踪文件，命中即非零退出。 */
function runAudit() {
  let allow = []
  const allowFile = join(WORKLOG_ROOT, 'audit-allowlist.json')
  try {
    if (existsSync(allowFile)) allow = JSON.parse(readFileSync(allowFile, 'utf8')).allow ?? []
  } catch (error) {
    return out({ ok: false, error: `审计白名单解析失败：${error.message}` }, 1)
  }
  const result = auditRepository(process.cwd(), { allow })
  out(result, result.ok ? 0 : 1)
}

async function main() {
  switch (cmd) {
    case 'new':
      return runNew(argv.slice(1))
    case 'contract':
      return runContract(argv.slice(1))
    case 'approve':
      return runApprove(argv.slice(1))
    case 'state':
      return runState(argv.slice(1))
    case 'evidence':
      return runEvidence(argv.slice(1))
    case 'report':
      return runReport(argv.slice(1))
    case 'plan':
      return runPlanCmd(argv.slice(1))
    case 'exec':
      return runExec(argv.slice(1))
    case 'repair':
      return runRepair(argv.slice(1))
    case 'deliver':
      return runDeliver(argv.slice(1))
    case 'verify':
      return runVerify(argv.slice(1))
    case 'rollback':
      return runRollback(argv.slice(1))
    case 'resume':
      return runResume(argv.slice(1))
    case 'quota':
      return runQuota(argv.slice(1))
    case 'status':
      return runStatus(argv.slice(1))
    case 'recall':
      return runRecall(argv.slice(1))
    case 'learn':
      return runLearn(argv.slice(1))
    case 'stats':
      return runStats()
    case 'bench': {
      const { spawnSync } = await import('node:child_process')
      const { dirname: dn } = await import('node:path')
      const { fileURLToPath: fu } = await import('node:url')
      const here = dn(fu(import.meta.url))
      const r = spawnSync(process.execPath, [here + '/bench-gold.mjs', ...argv.slice(1)], { stdio: 'inherit' })
      process.exit(r.status ?? 1)
    }
    case 'cost':
      return runCost(argv.slice(1))
    case 'board':
      return runBoard(argv.slice(1))
    case 'queue':
      return runQueue()
    case 'drain':
      return runDrain(argv.slice(1))
    case 'worktree':
      return runWorktree(argv.slice(1))
    case 'pr':
      return runPr(argv.slice(1))
    case 'audit':
      return runAudit()
    case 'pending':
      return runPending()
    case 'list':
      updateIndex()
      return out({ ok: true, tasks: listTasks() })
    case 'show': {
      const doc = need(argv[1])
      return out({ ok: true, id: argv[1], meta: doc.meta, sections: doc.sections })
    }
    case 'on':
    case 'off': {
      const enabled = argv[0] === 'on'
      const note = argv.slice(1).join(' ').trim()
      const r = setWorkflow(WORKLOG_ROOT, enabled, note)
      return out({
        ok: true,
        ...r,
        hint: r.changed
          ? enabled
            ? '已开：下一次请求起 AGENTS.md 会被重新加载，铁律生效'
            : '已关：AGENTS.md 改名为 AGENTS.md.off，下一次请求起不再被加载；内容没删，随时 on 回来'
          : '没有变化',
        state: switchReport(WORKLOG_ROOT),
      })
    }
    case 'mode': {
      const r = switchReport(WORKLOG_ROOT)
      return out({
        ok: true,
        enabled: r.enabled,
        missing: r.missing,
        lastChange: r.lastChange,
        ledgerTasks: r.ledgerTasks,
        files: { on: r.onPath, off: r.offPath },
        stillWorks: r.stillWorks,
        hint: r.missing
          ? 'AGENTS.md 与 AGENTS.md.off 都不存在——规则文件丢了，不是"关掉"'
          : r.enabled
            ? '工作流开着：我会按 AGENTS.md 的铁律走台账'
            : '工作流关着：我只会按 DSH 原生能力干活，不记账、不冻结判据',
      })
    }
    default:
      return out({
        ok: false,
        error: '未知子命令',
        usage: ['new "<需求>"', 'contract <id>', 'approve <id>', 'state <id> <STATE>', 'evidence <id> <标签> -- <命令>', 'report <id> --text/--file/stdin', 'plan <id> --file plan.json', 'exec <id> [--auto-repair] [--max 3]', 'repair <id>', 'deliver <id> --json patch.json', 'verify <id>', 'rollback <id>', 'resume <id>', 'status <id>', 'pending', 'recall <关键词>', 'learn <id>', 'stats', 'bench [b1|b2|b3] [--save-baseline]', 'cost [id]', 'board', 'queue', 'drain [--parallel 2]', 'worktree create|list|status|remove', 'pr <id> [--base main]', 'audit', 'list', 'show <id>'],
      }, 2)
  }
}

main().catch((error) => out({ ok: false, error: error.message }, 1))
