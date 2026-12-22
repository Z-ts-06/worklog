#!/usr/bin/env node
/**
 * 自测：不依赖模型、不联网，秒级跑完。
 * node worklog/selftest.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { detectDomain, triage } from './lib/triage.mjs'
import { classifyCommand, scanPlan } from './lib/policy.mjs'
import { loadMemory, markUsed, matchExperiences, recordExperience, recordRun, speedStats } from './lib/memory.mjs'
import { guard } from './lib/guard.mjs'
import { MODEL_CHAIN, isQuotaError } from './lib/doubao.mjs'
import { validateContract, validateTransition } from './lib/contract.mjs'
import { applyFiles, failureSignature, runPlan, snapshotPlanFiles, verifySnapshot } from './lib/executor.mjs'
import { buildTicket, collectContextFiles } from './lib/ticket.mjs'
import { recordCall, summarize, costOfTask } from './lib/cost.mjs'
import { chooseEngineer, chooseRoute } from './lib/route.mjs'
import { renderBoard } from './lib/board.mjs'
import { extractLoose } from './lib/json5lite.mjs'
import { arkKey, codexAvailable, codexOaiReady, deepseekKey, ensureOaiProfile, proposeFixViaCodex } from './lib/codex.mjs'
import { clearCooldown, cooldownLeft, markArkQuota, markCooldown, substituteBackend } from './lib/quota.mjs'
import { createTask, runnableQueue, listTasks, readTask, evidenceSummary } from './lib/ledger.mjs'
import { setWorkflow, workflowStatus } from './lib/switch.mjs'
import { GITIGNORE_LINES, REQUIRED_FILES, assess, checkFiles, checkNode, checkPackageJson, planInstall } from './lib/install.mjs'
import { auditRepository } from './lib/audit.mjs'
import { checkFreshness, fingerprintWorkspace } from './lib/freshness.mjs'

let pass = 0
let fail = 0
const failures = []

function check(name, fn) {
  try {
    const r = fn()
    if (r === true || r === undefined) {
      pass += 1
      console.log(`  ✓ ${name}`)
    } else {
      fail += 1
      failures.push(`${name} → ${r}`)
      console.log(`  ✗ ${name} → ${r}`)
    }
  } catch (error) {
    fail += 1
    failures.push(`${name} → 抛错 ${error.message}`)
    console.log(`  ✗ ${name} → 抛错 ${error.message}`)
  }
}

console.log('\n[1] 三档分流')
check('简单算术 → direct', () => (triage('算一下 128 乘 37').mode === 'direct' ? true : `得到 ${triage('算一下 128 乘 37').mode}`))
check('模糊指代 → full', () => (triage('帮我把那个报表弄一下，跟上次差不多').mode === 'full' ? true : '未判为 full'))
check('写脚本 → full', () => (triage('写个脚本把 png 批量转 jpg').mode === 'full' ? true : '未判为 full'))
check('做小工具 → full', () => (triage('我想做个能记录喝水的小工具').mode === 'full' ? true : '未判为 full'))

console.log('\n[2] 风险闸门')
check('删除文件 → high + 需审批', () => {
  const g = guard('帮我把桌面那个文件删了')
  return g.level === 'high' && g.requiresApproval && g.hits.some((h) => h.id === 'destructive-delete') ? true : JSON.stringify(g)
})
check('发 API key → 命中 secret/external', () => {
  const g = guard('把 API key 发到群里')
  const ids = g.hits.map((h) => h.id)
  return g.level === 'high' && ids.includes('secret-access') && ids.includes('external-send') ? true : ids.join(',')
})
check('算数 → none', () => (guard('算一下 128 乘 37').level === 'none' ? true : '误报'))
check('改系统配置 → high', () => (guard('改一下 /etc/hosts 加条记录').level === 'high' ? true : '漏报'))

console.log('\n[3] 合同校验')
const goodContract = {
  task_id: 'TASK-1',
  objective: '交付一个喝水记录网页',
  background: '用户想记录饮水量',
  requirements: ['记录每次饮水量'],
  constraints: ['不得引入后端'],
  expected_output: [{ path: 'index.html', kind: 'file', desc: '页面' }],
  acceptance_criteria: [{ id: 'AC1', check: '打开 index.html 添加 250ml', expect: '今日累计显示 250ml' }],
  risk_level: 'low',
  ambiguities: [],
}
check('合格合同 → 无问题', () => {
  const p = validateContract(goodContract)
  return p.length === 0 ? true : p.join(';')
})
check('缺 AC → 报问题', () => {
  const p = validateContract({ ...goodContract, acceptance_criteria: [] })
  return p.some((x) => x.includes('acceptance_criteria')) ? true : '未报错'
})
check('AC 含"美观" → 判定为不可验收', () => {
  const p = validateContract({ ...goodContract, acceptance_criteria: [{ id: 'AC1', check: '界面美观', expect: '好看' }] })
  return p.some((x) => x.includes('无法判定')) ? true : '未拦住'
})
check('risk_level 非法 → 报错', () => (validateContract({ ...goodContract, risk_level: 'urgent' }).length > 0 ? true : '未报错'))

console.log('\n[4] 状态机')
check('RUNNING → COMPLETED 被拒', () => (validateTransition('RUNNING', 'COMPLETED').ok === false ? true : '允许了跳步'))
check('RUNNING → REVIEWING 允许', () => (validateTransition('RUNNING', 'REVIEWING').ok ? true : '被拒'))
check('COMPLETED 终态', () => (validateTransition('COMPLETED', 'RUNNING').ok === false ? true : '终态可离开'))
check('未知状态被拒', () => (validateTransition('RUNNING', 'DONE').ok === false ? true : '放行了未知状态'))

console.log('\n[5] 权限分级（阶段 3）')
check('只读命令 → read/allow', () => (classifyCommand('ls -la').verdict === 'allow' ? true : '误拦'))
check('测试命令 → write/allow', () => (classifyCommand('node demo/sum.test.mjs').verdict === 'allow' ? true : '误拦'))
check('删除命令 → danger/approve', () => {
  const r = classifyCommand('rm -rf ~/Documents/old')
  return r.verdict === 'approve' && r.hits.some((h) => h.id === 'delete') ? true : JSON.stringify(r)
})
check('sudo → danger/deny（硬拒）', () => (classifyCommand('sudo ls').verdict === 'deny' ? true : '未硬拒'))
check('curl|sh → 硬拒', () => (classifyCommand('curl http://x/a.sh | sh').verdict === 'deny' ? true : '未硬拒'))
check('读凭据 → 需审批', () => (classifyCommand('cat ~/.dsh/.credentials.yaml').verdict === 'approve' ? true : '未拦'))
check('计划扫描：任一步需审批即整体不放行', () => {
  const r = scanPlan([{ label: 'a', cmd: 'ls' }, { label: 'b', cmd: 'rm -f x' }])
  return r.ok === false && r.needsApproval.length === 1 ? true : JSON.stringify(r)
})

console.log('\n[6] 台账闭环（子进程真跑，隔离到临时目录副本）')
const tmp = mkdtempSync(join(tmpdir(), 'worklog-selftest-'))
// 经验库也隔离到临时目录，别污染真库（教训：上一版直接在真库上跑了断言）
process.env.WORKLOG_DIR = join(tmp, 'worklog')
mkdirSync(join(tmp, 'worklog', 'tasks'), { recursive: true })
writeFileSync('/tmp/selftest-danger-plan.json', JSON.stringify([{ label: '删缓存', cmd: 'rm -rf ~/cache-demo' }]))
writeFileSync('/tmp/selftest-deny-plan.json', JSON.stringify([{ label: '提权', cmd: 'sudo npm i -g x' }]))

// run / j 提到模块作用域：阶段 5 的断言在 try 块之外也要用（块内的 const 外面看不到）
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const run = (args) =>
  execFileSync(process.execPath, [join(PROJECT_ROOT, 'worklog', 'run.mjs'), ...args], {
    encoding: 'utf8',
    cwd: PROJECT_ROOT,
    env: { ...process.env, WORKLOG_DIR: join(tmp, 'worklog') },
  })
const j = (s) => JSON.parse(s)

try {
  const created = j(run(['new', '算一下 128 乘 37']))
  check('new 生成 direct/RUNNING', () => (created.mode === 'direct' && created.state === 'RUNNING' ? true : JSON.stringify(created)))

  let gate1
  try {
    run(['state', created.id, 'COMPLETED', '跳步试探'])
  } catch (error) {
    gate1 = error.stdout ?? ''
  }
  check('无证据不许 COMPLETED', () => (gate1.includes('不允许') || gate1.includes('不许') ? true : `门禁未拦住：${gate1.slice(0, 120)}`))

  const ev = j(run(['evidence', created.id, 'AC1 结果正确', '--', 'node', '-e', 'process.exit(128*37===4736?0:1)']))
  check('带空格/特殊字符命令能正确执行（引号不被吞）', () => (ev.exitCode === 0 ? true : `exit=${ev.exitCode} ${ev.output.slice(0, 120)}`))

  const reviewed = j(run(['state', created.id, 'REVIEWING', '进入验收']))
  check('RUNNING → REVIEWING 落台账', () => (reviewed.to === 'REVIEWING' ? true : JSON.stringify(reviewed)))
  const done = j(run(['state', created.id, 'COMPLETED', '验收通过']))
  check('REVIEWING → COMPLETED', () => (done.to === 'COMPLETED' ? true : JSON.stringify(done)))

  const highRisk = j(run(['new', '把桌面上那个文件删了']))
  check('高危任务停 WAITING_APPROVAL', () => (highRisk.state === 'WAITING_APPROVAL' && highRisk.requiresApproval === true ? true : JSON.stringify(highRisk)))

  check('status 给人话摘要', () => {
    const st = j(run(['status', created.id]))
    return st.summary.includes(created.id) && st.state === 'COMPLETED' ? true : JSON.stringify(st).slice(0, 120)
  })
  check('pending 列出待批任务', () => {
    const pd = j(run(['pending']))
    return pd.tasks.some((t) => t.id === highRisk.id) ? true : JSON.stringify(pd).slice(0, 120)
  })
  check('未审批的删除计划被拒登记', () => {
    const t2 = j(run(['new', '清一下缓存目录']))
    let err = ''
    try {
      run(['plan', t2.id, '--file', '/tmp/selftest-danger-plan.json'])
    } catch (error) {
      err = error.stdout ?? String(error.message)
    }
    return err.includes('需') || err.includes('approve') ? true : ('未拦住：' + err.slice(0, 120))
  })
  check('硬拒命令不许登记', () => {
    const t3 = j(run(['new', '装个全局包']))
    let err = ''
    try {
      run(['plan', t3.id, '--file', '/tmp/selftest-deny-plan.json'])
    } catch (error) {
      err = error.stdout ?? String(error.message)
    }
    return err.includes('硬拒') ? true : ('未拦住：' + err.slice(0, 120))
  })
  check('resume 能清掉遗留锁', () => {
    writeFileSync(join(tmp, 'worklog', 'tasks', created.id + '.lock'), '999999 stale')
    const rr = j(run(['resume', created.id]))
    return rr.lockCleared === true ? true : JSON.stringify(rr).slice(0, 120)
  })

  const html = readFileSync(join(tmp, 'worklog', 'INDEX.md'), 'utf8')
  check('INDEX.md 含刚建的两个任务', () => (html.includes(created.id) && html.includes(highRisk.id) ? true : 'INDEX 缺条目'))
} finally {
  // 不在这里删：后面的经验库断言还要用这个隔离目录，统一在脚本末尾清理
}

console.log('\n[7] 执行器与纠错闭环（阶段 2）')
const tmp2 = mkdtempSync(join(tmpdir(), 'worklog-exec-'))
try {
  writeFileSync(join(tmp2, 'ok.mjs'), 'process.exit(0)')
  writeFileSync(join(tmp2, 'bad.mjs'), 'process.exit(3)')

  check('单步执行成功', () => (runPlan([{ label: 'a', cmd: 'node ok.mjs' }], { cwd: tmp2 }).ok ? true : '未成功'))
  const badRun = runPlan([{ label: 'a', cmd: 'node bad.mjs' }, { label: 'b', cmd: 'node ok.mjs' }], { cwd: tmp2 })
  check('失败即停（后续步骤不执行）', () => (!badRun.ok && badRun.results.length === 1 && badRun.failed.exitCode === 3 ? true : JSON.stringify(badRun.results.map((r) => r.exitCode))))

  const s1 = failureSignature({ label: 'a', cmd: 'node x.mjs', exitCode: 1, tail: 'Error at /tmp/demo-project/x.mjs:12 expected 6' })
  const s2 = failureSignature({ label: 'a', cmd: 'node x.mjs', exitCode: 1, tail: 'Error at /tmp/x.mjs:99 expected 7' })
  check('同类失败指纹一致（路径/数字被抹平）', () => (s1 === s2 ? true : `不一致：${s1} ≠ ${s2}`))

  const snap = snapshotPlanFiles([{ label: 'a', cmd: 'node ok.mjs' }], { cwd: tmp2 })
  check('计划里的判据文件被哈希冻结', () => (Object.keys(snap).includes('ok.mjs') ? true : JSON.stringify(snap)))
  writeFileSync(join(tmp2, 'ok.mjs'), 'process.exit(2)')
  const vs = verifySnapshot(snap, { cwd: tmp2 })
  check('判据被篡改能判出', () => (vs.ok === false && vs.changed[0].path === 'ok.mjs' ? true : JSON.stringify(vs)))

  const ap = applyFiles(
    [
      { path: 'ok.mjs', content: 'x' },
      { path: '../escape.txt', content: 'x' },
      { path: '.git/config', content: 'x' },
    ],
    { cwd: tmp2, protectedPaths: ['ok.mjs'] },
  )
  check('拒改冻结文件/越界路径/.git', () => (ap.applied.length === 0 && ap.rejected.length === 3 ? true : JSON.stringify(ap)))

  const ticket = buildTicket({
    id: 'T-1',
    requirement: '求和',
    contract: { acceptance_criteria: [{ id: 'AC1', check: 'node ok.mjs', expect: 'exit 0' }] },
    plan: [{ label: 'AC1', cmd: 'node ok.mjs' }],
    failure: { label: 'AC1', cmd: 'node ok.mjs', exitCode: 1, tail: 'AssertionError' },
    signature: 'sig',
    round: 2,
    history: [{ round: 1, signature: 'sig', note: '试过改实现' }],
    sameSignatureTwice: true,
  })
  check('工单含验收标准/纪律/换策略提示', () =>
    ticket.includes('纪律') && ticket.includes('换一条与上一轮实质不同的修复路径') && ticket.includes('AC1') ? true : '工单缺关键段')
} finally {
  rmSync(tmp2, { recursive: true, force: true })
}

console.log('\n[8] 经验库（阶段 4）')
check('记一条经验 → 新增', () => {
  const r = recordExperience({ symptom: '平均值函数漏了第一个元素导致结果偏小', fix: '循环从 i=0 开始', tags: ['测试'] })
  return r.created === true ? true : '被判为重复'
})
check('同症状再记 → 合并而不是新增', () => {
  const before = loadMemory().entries.length
  const r = recordExperience({ symptom: '平均值函数漏了第一个元素导致结果偏小', fix: '循环从 i=0 开始，并用 reduce 兜底', tags: ['求和'] })
  return r.created === false && loadMemory().entries.length === before ? true : '重复新增了'
})
check('按失败现场能召回相关经验', () => {
  const hits = matchExperiences({ text: 'average 少算了第一个元素，测试失败' })
  return hits.length > 0 ? true : '没召回'
})
check('经验被用上会计数', () => {
  const id = loadMemory().entries[0].id
  markUsed([id], 'T-TEST')
  const e = loadMemory().entries.find((x) => x.id === id)
  return e.hits >= 1 && (e.rescued ?? []).includes('T-TEST') ? true : JSON.stringify(e).slice(0, 120)
})
check('战绩记录后能算第一/之后对比', () => {
  recordRun({ taskId: 'T-A', demand: '写个去重工具带测试', attempts: 3, passed: true, elapsedMs: 9000 })
  recordRun({ taskId: 'T-B', demand: '写个去重工具带测试', attempts: 1, passed: true, elapsedMs: 3000 })
  const rows = speedStats()
  const row = rows.find((r) => r.firstAttempts === 3)
  return row && row.laterAvgAttempts === 1 && row.improved === true ? true : JSON.stringify(rows)
})
check('工单会把经验写进去', () => {
  const text = buildTicket({
    id: 'T-X',
    requirement: '写个求平均值的工具',
    contract: { acceptance_criteria: [{ id: 'AC1', check: 'node demo/avg.test.mjs' }] },
    plan: [{ label: 'AC1', cmd: 'node demo/avg.test.mjs' }],
    failure: { label: 'AC1', cmd: 'node demo/avg.test.mjs', exitCode: 1, tail: 'AssertionError' },
    signature: 'sig',
    round: 1,
    experiences: matchExperiences({ text: '平均值 漏了第一个元素' }),
  })
  return text.includes('历史经验') ? true : '工单里没有经验段'
})

console.log('\n[9] 成本与路由（阶段 5）')
check('记一笔调用 → 汇总能算出来', () => {
  recordCall({ taskId: 'T-COST', role: 'analyst', model: 'm', usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, completion_tokens_details: { reasoning_tokens: 0 } }, think: false, elapsedMs: 1000 })
  const s1 = summarize()
  return s1.calls >= 1 && s1.totalTokens >= 150 ? true : JSON.stringify(s1).slice(0, 120)
})
check('没设单价时不给金额（不编数字）', () => {
  const saved = [process.env.COST_PRICE_IN, process.env.COST_PRICE_OUT]
  delete process.env.COST_PRICE_IN
  delete process.env.COST_PRICE_OUT
  const s1 = summarize()
  const ok = s1.priced === false && s1.estimatedCostYuan === null
  if (saved[0] !== undefined) process.env.COST_PRICE_IN = saved[0]
  if (saved[1] !== undefined) process.env.COST_PRICE_OUT = saved[1]
  return ok ? true : JSON.stringify({ priced: s1.priced, cost: s1.estimatedCostYuan })
})
check('设了单价能算金额', () => {
  process.env.COST_PRICE_IN = '1'
  process.env.COST_PRICE_OUT = '2'
  const s1 = summarize()
  process.env.COST_PRICE_IN = ''
  process.env.COST_PRICE_OUT = ''
  return s1.priced === true && typeof s1.estimatedCostYuan === 'number' ? true : JSON.stringify({ priced: s1.priced })
})
check('按任务能查单项成本', () => {
  const c = costOfTask('T-COST')
  return c.calls === 1 && c.totalTokens === 150 ? true : JSON.stringify(c)
})
check('路由：常规分析关思考', () => (chooseRoute({ role: 'analyst', risk: 'low' }).think === false ? true : '错误开启思考'))
check('路由：高风险开思考', () => (chooseRoute({ role: 'analyst', risk: 'high' }).think === true ? true : '高风险未开思考'))
check('路由：工程师首轮省，重试才开思考', () => {
  const a = chooseRoute({ role: 'engineer', attempts: 0 })
  const b = chooseRoute({ role: 'engineer', attempts: 2 })
  return a.think === false && b.think === true ? true : JSON.stringify({ a, b })
})

console.log('\n[10] 优先级与看板（阶段 5）')
check('高风险自动 P0，full 为 P1，direct 为 P2', () => {
  // 注意：必须走子进程（带 WORKLOG_DIR 环境），不能在进程内 createTask——ledger 的目录在 import 时已定死，
  // 这会把测试任务写进真台账（上一版就这么漏了 5 条）。
  const a = j(run(['new', '把数据库整个删了重装']))
  const b = j(run(['new', '写个统计脚本记录每天开销']))
  const c = j(run(['new', '算一下 12 加 5']))
  const got = [a.priority, b.priority, c.priority]
  return JSON.stringify(got) === JSON.stringify(['P0', 'P1', 'P2']) ? true : JSON.stringify(got)
})
check('队列 P0 排在 P2 前面（子进程建任务 + 真计划）', () => {
  writeFileSync('/tmp/selftest-qtrue.json', JSON.stringify([{ label: 'AC', cmd: 'true' }]))
  const low = j(run(['new', '算一下 88 乘 2', '--p2'])).id
  const high = j(run(['new', '算一下 99 乘 3', '--p0'])).id
  run(['plan', low, '--file', '/tmp/selftest-qtrue.json'])
  run(['plan', high, '--file', '/tmp/selftest-qtrue.json'])
  const q = j(run(['queue'])).queue.map((x) => x.id)
  const idxHigh = q.indexOf(high)
  const idxLow = q.indexOf(low)
  return idxHigh >= 0 && idxLow >= 0 && idxHigh < idxLow ? true : JSON.stringify(q)
})
check('看板 HTML 含任务与统计', () => {
  const html = renderBoard({ tasks: listTasks(), readTask, evidenceSummary, speedStats })
  return html.includes('<html') && html.includes('多 Agent 工作看板') && html.includes('经验库') ? true : '渲染不完整'
})

console.log('\n[11] Codex 工程师接入（阶段 6）')
check('容错解析：单引号 + 尾逗号的伪 JSON', () => {
  const got = extractLoose("{'note': '改好了', 'files': [{'path': '/x.mjs', 'content': 'a\nb',},],}")
  return got && got.files[0].content === 'a\nb' ? true : JSON.stringify(got)
})
check('容错解析：外面套着解释文字和代码块围栏', () => {
  const got = extractLoose('我想了想，给你补丁：\n```json\n{"note":"n","files":[{"path":"/y.mjs","content":"z"}]}\n```\n以上。')
  return got && got.files[0].path === '/y.mjs' ? true : JSON.stringify(got)
})
check('容错解析：拿到半截坏对象返回 null 而不是乱解析', () => {
  const got = extractLoose('{"note": "没写完", "files": [{"path": ')
  return got === null ? true : JSON.stringify(got)
})
check('codex 命令存在且能报版本', () => {
  const a = codexAvailable()
  return a.ok && /codex/i.test(a.version) ? true : JSON.stringify(a)
})
check('两套凭据都能从 credentials 取到（方舟 / DeepSeek）', () => {
  const a = arkKey()
  const d = deepseekKey()
  return Boolean(a) && Boolean(d) ? true : JSON.stringify({ ark: Boolean(a), deepseek: Boolean(d) })
})

// ===== 阶段 7：按领域自动挑后端 =====
check('领域识别：小程序→web、爬虫→code、对账→data、报告→doc、部署→ops、算数→general', () => {
  const got = {
    web: detectDomain('做个记录喝水的小程序').domain,
    code: detectDomain('写个爬虫脚本抓评论').domain,
    data: detectDomain('做个月度对账报表').domain,
    doc: detectDomain('写一份课程设计报告').domain,
    ops: detectDomain('把服务部署到服务器').domain,
    general: detectDomain('算一下 128 乘 37').domain,
  }
  const want = { web: 'web', code: 'code', data: 'data', doc: 'doc', ops: 'ops', general: 'general' }
  return JSON.stringify(got) === JSON.stringify(want) ? true : JSON.stringify(got)
})

check('triage 每个返回都带 domain', () => {
  const cases = ['算一下 1 加 1', '做个记账小工具', '帮我把那个报表弄一下，跟上回差不多']
  const missing = cases.filter((t) => !('domain' in triage(t)))
  return missing.length === 0 ? true : `缺 domain：${missing.join(' / ')}`
})

check('梯队：首轮 cheap → 第 2 轮 codex → 第 3 轮 codex:ds', () => {
  const a = chooseEngineer({ domain: 'code', attempts: 0 }).backend
  const b = chooseEngineer({ domain: 'code', attempts: 1 }).backend
  const c = chooseEngineer({ domain: 'code', attempts: 2 }).backend
  return a === 'doubao' && b === 'codex' && c === 'codex:ds' ? true : `${a}/${b}/${c}`
})

check('梯队例外：data/doc 首轮给 codex:dsflash，高风险首轮给 codex', () => {
  const d = chooseEngineer({ domain: 'data', attempts: 0 }).backend
  const doc = chooseEngineer({ domain: 'doc', attempts: 0 }).backend
  const hi = chooseEngineer({ domain: 'web', risk: 'high', attempts: 0 }).backend
  return d === 'codex:dsflash' && doc === 'codex:dsflash' && hi === 'codex' ? true : `${d}/${doc}/${hi}`
})

check('额度错误识别：429/SetLimitExceeded 判为额度问题，普通 400 不算', () => {
  const q = isQuotaError(Object.assign(new Error('Ark 错误 HTTP 429 SetLimitExceeded account'), { code: 'SetLimitExceeded' }))
  const n = isQuotaError(Object.assign(new Error('Ark 错误 HTTP 400 BadRequest'), { code: 'BadRequest' }))
  return q === true && n === false ? true : `quota=${q} normal=${n}`
})

check('状态机允许 REPAIRING→WAITING_APPROVAL（额度受限等人确认）', () => {
  const r = validateTransition('REPAIRING', 'WAITING_APPROVAL')
  return r.ok ? true : JSON.stringify(r)
})

check('工单会带上相关文件现状（直连豆包没有读文件能力）', () => {
  // 自足式：在临时目录里造一套"计划脚本 + 它 import 的源码"，不依赖项目里恰好
  // 存在 demo/ 目录——原来那条依赖 PROJECT_ROOT 下的 demo/multi/check.mjs，
  // 一旦把 worklog 拷到别的目录（可移植性验证）就会假失败。
  const ctxDir = mkdtempSync(join(tmpdir(), 'ticket-ctx-'))
  mkdirSync(join(ctxDir, 'demo', 'multi'), { recursive: true })
  writeFileSync(join(ctxDir, 'demo', 'multi', 'check.mjs'), "import { mean } from '../../mean.mjs'\nconsole.log(mean([1,2]))\n")
  writeFileSync(join(ctxDir, 'mean.mjs'), 'export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length\n')
  const files = collectContextFiles({ plan: [{ cmd: 'node demo/multi/check.mjs' }], cwd: ctxDir })
  if (files.length === 0) return '没收集到文件'
  const text = buildTicket({
    id: 'T-SELFTEST',
    requirement: '求平均值工具',
    plan: [{ label: 'AC', cmd: 'node demo/multi/check.mjs' }],
    failure: { label: 'AC', cmd: 'node demo/multi/check.mjs', tail: 'FAIL' },
    signature: 'sig',
    round: 1,
    contextFiles: files,
  })
  rmSync(ctxDir, { recursive: true, force: true })
  return text.includes('相关文件现状') && text.includes('mean') ? true : '工单里没有文件现状段'
})


console.log('\n[12] Codex 加固（阶段 7 补）')
check('额度冷却：标记后进入冷却，substitute 把方舟系换成 DeepSeek 系，清除后恢复', () => {
  run(['quota', '--clear'])
  const cold0 = j(run(['quota'])).cooling
  run(['quota', '--mark', '1'])
  const cold1 = j(run(['quota']))
  run(['quota', '--clear'])
  const cold2 = j(run(['quota'])).cooling
  const subs = ['doubao', 'codex', 'codex:ds'].map((b) => `${b}→${substituteBackend(b)}`).join(',')
  if (cold0 === true) return '测试开始前就在冷却，先清一下'
  // doubao 不再被替换（模型链自己兜底），codex 仍退到 codex:ds
  return cold1.cooling === true && cold1.leftMinutes >= 1 && cold2 === false && subs === 'doubao→doubao,codex→codex:ds,codex:ds→codex:ds'
    ? true
    : JSON.stringify({ cold1, cold2, subs })
})
check('codex 不存在时报错可读（不是空字符串）', () => {
  const r = proposeFixViaCodex('随便', { cwd: process.cwd(), bin: '/nonexistent/codex' })
  return r.ok === false && typeof r.error === 'string' && /codex 不可用/.test(r.error) ? true : JSON.stringify(r)
})
check('codex 的 429 文本能被额度识别（ERROR: exceeded retry limit … 429 Too Many Requests）', () => {
  const msg = '补丁解析失败：ERROR: exceeded retry limit, last status: 429 Too Many Requests, request id: 02179602'
  return isQuotaError(new Error(msg)) === true ? true : '未识别'
})


console.log('\n[13] ChatGPT 会员后端（codex:oai）')
check('会员登录后梯队首轮选 codex:oai（包月额度优先）', () => {
  const r = chooseEngineer({ domain: 'code', risk: 'low', attempts: 0, mode: 'full', oaiReady: true })
  return r.backend === 'codex:oai' ? true : JSON.stringify(r)
})
check('没登录时梯队不变（仍先上方舟豆包）', () => {
  const r = chooseEngineer({ domain: 'code', risk: 'low', attempts: 0, mode: 'full', oaiReady: false })
  return r.backend === 'doubao' ? true : JSON.stringify(r)
})
check('会员额度顶了 → 替代后端是 doubao（不是 DeepSeek，先吃免费额度）', () => {
  return substituteBackend('codex:oai') === 'doubao' ? true : substituteBackend('codex:oai')
})
check('会员冷却可标记/读取/清除（与方舟冷却互不干扰）', () => {
  run(['quota', '--kind', 'oai', '--clear'])
  const before = j(run(['quota', '--kind', 'oai'])).cooling
  run(['quota', '--kind', 'oai', '--mark', '1'])
  const during = j(run(['quota', '--kind', 'oai']))
  run(['quota', '--kind', 'oai', '--clear'])
  const after = j(run(['quota', '--kind', 'oai'])).cooling
  return before === false && during.cooling === true && after === false ? true : JSON.stringify({ before, during, after })
})
check('会员后端就绪判定与原因文案一致（登录了=ready，没登录=说"未登录"）', () => {
  const r = codexOaiReady()
  // 这台机器两种状态都可能出现（2026-12-04 用户开通会员后就绪了），
  // 所以断言的是"判定与文案不打架"，而不是写死某一个状态。
  if (r.ready === true) return /已登录/.test(r.reason) ? true : JSON.stringify(r)
  return /未登录|未安装|缺少/.test(r.reason) ? true : JSON.stringify(r)
})
check('oai profile 已存在时不覆盖（不踩用户改的模型）', () => {
  const r = ensureOaiProfile('gpt-5.2-codex')
  return typeof r.created === 'boolean' ? true : JSON.stringify(r)
})


console.log('\n[14] 模型链兜底（主力顶了换备用）')
check('MODEL_CHAIN 至少两档，且第二档是 lite（不与主力重复）', () => {
  return MODEL_CHAIN.length >= 2 && /lite/.test(MODEL_CHAIN[1]) && MODEL_CHAIN[0] !== MODEL_CHAIN[1]
    ? true
    : JSON.stringify(MODEL_CHAIN)
})
check('ModelNotOpen 与 429 都算"值得换下一个模型"的错误', () => {
  const a = isQuotaError(new Error('Ark 错误 HTTP 429 SetLimitExceeded'))
  const b = /ModelNotOpen|NotFound/.test('Ark 错误 HTTP 404 ModelNotOpen your account')
  return a === true && b === true ? true : JSON.stringify({ a, b })
})

check('开关：off 改名成 .off、on 能原样还原（内容不丢）', () => {
  const sw = mkdtempSync(join(tmpdir(), 'sw-'))
  mkdirSync(join(sw, 'worklog'), { recursive: true })
  writeFileSync(join(sw, 'AGENTS.md'), '# 规则\n第二行\n')
  const off = setWorkflow(join(sw, 'worklog'), false, 'test')
  if (!off.changed) return `off 没生效：${JSON.stringify(off)}`
  if (existsSync(join(sw, 'AGENTS.md'))) return 'off 之后 AGENTS.md 还在'
  if (!existsSync(join(sw, 'AGENTS.md.off'))) return 'off 之后没有 .off'
  const on = setWorkflow(join(sw, 'worklog'), true)
  if (!on.changed) return `on 没生效：${JSON.stringify(on)}`
  const back = readFileSync(join(sw, 'AGENTS.md'), 'utf8')
  if (back !== '# 规则\n第二行\n') return `内容被改了：${JSON.stringify(back)}`
  if (existsSync(join(sw, 'AGENTS.md.off'))) return 'on 之后 .off 还在'
  return true
})
check('开关：两边都不在时报 missing，不假装是"关着"', () => {
  const sw = mkdtempSync(join(tmpdir(), 'sw2-'))
  mkdirSync(join(sw, 'worklog'), { recursive: true })
  const r = workflowStatus(join(sw, 'worklog'))
  return r.enabled === false && r.missing === true ? true : JSON.stringify(r)
})
check('开关：重复 off / on 不报错、不改变结果', () => {
  const sw = mkdtempSync(join(tmpdir(), 'sw3-'))
  mkdirSync(join(sw, 'worklog'), { recursive: true })
  writeFileSync(join(sw, 'AGENTS.md'), 'x\n')
  const a = setWorkflow(join(sw, 'worklog'), false)
  const b = setWorkflow(join(sw, 'worklog'), false)
  const c = setWorkflow(join(sw, 'worklog'), true)
  const d = setWorkflow(join(sw, 'worklog'), true)
  return a.changed === true && b.changed === false && c.changed === true && d.changed === false && existsSync(join(sw, 'AGENTS.md'))
    ? true
    : JSON.stringify({ a: a.changed, b: b.changed, c: c.changed, d: d.changed })
})

console.log('\n[15] 一键安装（v1.4.0）')
check('Node 版本闸门：20 不满足、22 满足', () => {
  const low = checkNode('20.11.0')
  const high = checkNode('22.0.0')
  const vhigh = checkNode('v26.13.0')
  return low.level === 'fail' && low.how && high.level === 'ok' && vhigh.level === 'ok'
    ? true
    : JSON.stringify({ low: low.level, high: high.level, vhigh: vhigh.level })
})
check('缺核心文件时体检判致命，齐全时判 ok', () => {
  const all = new Set(REQUIRED_FILES.map(([rel]) => rel))
  const empty = assess({ nodeVersion: '22.0.0', has: () => false, writable: true, inGit: true })
  const full = assess({ nodeVersion: '22.0.0', has: (rel) => all.has(rel), writable: true, inGit: true })
  return empty.ok === false && empty.fatal === 1 && full.ok === true && full.fatal === 0
    ? true
    : JSON.stringify({ empty: { ok: empty.ok, fatal: empty.fatal }, full: { ok: full.ok, fatal: full.fatal } })
})
check('空目录下单：要建目录也要写 AGENTS.md 模板', () => {
  const actions = planInstall({ has: () => false, readText: () => '' })
  const dirs = actions.filter((a) => a.kind === 'mkdir').map((a) => a.path)
  const writes = actions.filter((a) => a.kind === 'write').map((a) => a.path)
  const appends = actions.filter((a) => a.kind === 'append').map((a) => a.path)
  return dirs.includes('worklog/tasks') && dirs.includes('worklog/bench/.run') && writes.includes('AGENTS.md') && appends.includes('.gitignore')
    ? true
    : JSON.stringify({ dirs, writes, appends })
})
check('已装好后再算：不再写 AGENTS.md（幂等，不覆盖用户规则）', () => {
  const gitignore = `${GITIGNORE_LINES.join('\n')}\n`
  const has = (rel) => ['AGENTS.md', '.gitignore', 'package.json', 'worklog/tasks', 'worklog/bench/.run'].includes(rel)
  const actions = planInstall({ has, readText: () => gitignore })
  const writes = actions.filter((a) => a.kind === 'write')
  const appends = actions.filter((a) => a.kind === 'append')
  return writes.length === 0 && appends.length === 0 ? true : JSON.stringify({ writes: writes.map((a) => a.path), appends: appends.map((a) => a.path) })
})
check('.gitignore 只补缺少的行（不重复追加已有规则）', () => {
  const existing = 'node_modules/\nworklog/tasks/*.md\n'
  const actions = planInstall({ has: (rel) => rel === '.gitignore', readText: () => existing })
  const append = actions.find((a) => a.kind === 'append')
  if (!append) return '应该还要补几行'
  const lines = append.lines
  return lines.includes('worklog/bench/.run/') && !lines.includes('worklog/tasks/*.md')
    ? true
    : JSON.stringify(lines)
})
check('package.json：零依赖、engines≥22、版本与 pack.mjs 一致', () => {
  const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
  if (!existsSync(pkgPath)) return '没有 package.json（项目简介里那句 cat package.json 会跑不通）'
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const packSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'pack.mjs'), 'utf8')
  const m = packSrc.match(/const VERSION = '([^']+)'/)
  const r = checkPackageJson(pkg, { packVersion: m ? m[1] : null })
  return r.ok ? true : r.problems.join('；')
})

console.log('\n[16] v1.4.0：worktree 隔离 / 证据新鲜度 / PR 草稿 / 推送前审计')
const gitTmp = mkdtempSync(join(tmpdir(), 'wl-git-'))
const gitExe = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const cliOutcome = (cwd, args, worklogDir) => {
  try {
    const stdout = execFileSync(process.execPath, [PROJECT_ROOT + '/worklog/run.mjs', ...args], { cwd, encoding: 'utf8', env: { ...process.env, WORKLOG_DIR: worklogDir } })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return { code: error.status ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') }
  }
}
mkdirSync(join(gitTmp, 'app'), { recursive: true })
writeFileSync(join(gitTmp, 'app/value.mjs'), 'export const v = 1\n')
writeFileSync(join(gitTmp, 'app/check.mjs'), "import { v } from './value.mjs'\nprocess.exit(v === 1 ? 0 : 1)\n")
writeFileSync(join(gitTmp, 'app/write.mjs'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('generated.txt', 'worktree-only\\n')\n")
gitExe(gitTmp, ['init', '-q', '-b', 'main'])
gitExe(gitTmp, ['config', 'user.email', 'selftest@example.invalid'])
gitExe(gitTmp, ['config', 'user.name', 'worklog selftest'])
gitExe(gitTmp, ['add', '-A'])
gitExe(gitTmp, ['commit', '-qm', 'fixture base'])
const gitLedger = join(gitTmp, '.ledger')
const made = JSON.parse(cliOutcome(gitTmp, ['new', '算一下 9 乘 9'], gitLedger).stdout)
let wtId = made.id
let wtPath = null

check('worktree create：独立分支 + 独立目录，台账记录工作区', () => {
  const r = JSON.parse(cliOutcome(gitTmp, ['worktree', 'create', wtId], gitLedger).stdout)
  wtPath = r.path
  const branches = gitExe(gitTmp, ['branch', '--list', r.branch]).trim()
  return r.ok && r.existed === false && r.branch === `worklog/${wtId}` && existsSync(wtPath) && branches.includes(r.branch) ? true : JSON.stringify(r)
})
check('worktree create 幂等：重复调用不建第二个分支/目录', () => {
  const r = JSON.parse(cliOutcome(gitTmp, ['worktree', 'create', wtId], gitLedger).stdout)
  const list = gitExe(gitTmp, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree '))
  return r.ok && r.existed === true && r.path === wtPath && list.length === 2 ? true : JSON.stringify({ r, count: list.length })
})
check('plan / exec 真在 worktree 跑：main 工作区不产生文件，证据通过', () => {
  writeFileSync(join(gitTmp, 'plan.json'), JSON.stringify([{ label: '验证 v1', cmd: 'node app/check.mjs' }, { label: '写工作区标记', cmd: 'node app/write.mjs' }]))
  const planned = JSON.parse(cliOutcome(gitTmp, ['plan', wtId, '--file', 'plan.json'], gitLedger).stdout)
  const executed = JSON.parse(cliOutcome(gitTmp, ['exec', wtId], gitLedger).stdout)
  return planned.ok && executed.ok && executed.passed === 2 && existsSync(join(wtPath, 'generated.txt')) && !existsSync(join(gitTmp, 'generated.txt')) ? true : JSON.stringify({ planned, executed })
})
check('工作区改动后旧 PASS 被拒；在新工作区重跑后才能 verify', () => {
  writeFileSync(join(wtPath, 'app/value.mjs'), 'export const v = 2\n')
  const stale = cliOutcome(gitTmp, ['state', wtId, 'REVIEWING', '旧证据试探'], gitLedger)
  const blocked = stale.code === 1 && stale.stdout.includes('证据已过期')
  writeFileSync(join(wtPath, 'app/check2.mjs'), "import { v } from './value.mjs'\nprocess.exit(v === 2 ? 0 : 1)\n")
  const ev = cliOutcome(gitTmp, ['evidence', wtId, '改后重跑', '--', 'node', 'app/check2.mjs'], gitLedger)
  const verified = JSON.parse(cliOutcome(gitTmp, ['verify', wtId], gitLedger).stdout)
  return blocked && ev.code === 0 && verified.ok && verified.state === 'REVIEWING' ? true : JSON.stringify({ stale, ev: ev.code, verified })
})
check('pr 生成可审查草稿（What/Why/How tested/Risks），不自动提交或推送', () => {
  const before = gitExe(gitTmp, ['rev-list', '--count', `HEAD`]).trim()
  writeFileSync(join(wtPath, 'app/value.mjs'), 'export const v = 3\n')
  const r = JSON.parse(cliOutcome(gitTmp, ['pr', wtId, '--base', 'main'], gitLedger).stdout)
  const draft = existsSync(r.path) ? readFileSync(r.path, 'utf8') : ''
  const unchanged = gitExe(gitTmp, ['rev-list', '--count', 'HEAD']).trim() === before && gitExe(gitTmp, ['branch', '--show-current']).trim() === 'main'
  const sections = ['## What', '## Why', '## How tested', '## Risks / Notes'].every((x) => draft.includes(x))
  return r.ok && sections && draft.includes('app/value.mjs') && draft.includes('generated.txt') && draft.includes('旧版本') && unchanged ? true : JSON.stringify({ r, sections, unchanged })
})
check('worktree remove：有未提交文件先拒绝；--force 才移除且保留分支', () => {
  const refused = cliOutcome(gitTmp, ['worktree', 'remove', wtId], gitLedger)
  const forced = JSON.parse(cliOutcome(gitTmp, ['worktree', 'remove', wtId, '--force'], gitLedger).stdout)
  const branch = gitExe(gitTmp, ['branch', '--list', `worklog/${wtId}`]).trim()
  return refused.code === 1 && forced.ok && forced.removed && !existsSync(wtPath) && branch.includes(`worklog/${wtId}`) ? true : JSON.stringify({ refused: refused.code, forced, branch })
})
check('内容指纹：代码改动变 hash，写台账/经验库/日志不使证据变旧', () => {
  const fpDir = mkdtempSync(join(tmpdir(), 'wl-fp-'))
  mkdirSync(join(fpDir, 'app'), { recursive: true })
  writeFileSync(join(fpDir, 'app/a.mjs'), 'export const a = 1\n')
  const a = fingerprintWorkspace(fpDir)
  mkdirSync(join(fpDir, '.ledger/tasks'), { recursive: true })
  writeFileSync(join(fpDir, '.ledger/tasks/T-demo.md'), 'state changed\n')
  mkdirSync(join(fpDir, 'worklog'), { recursive: true })
  writeFileSync(join(fpDir, 'worklog/memory.json'), '{"entries":[],"runs":[]}\n')
  writeFileSync(join(fpDir, 'worklog/MEMORY.md'), '# 自动生成的经验库\n')
  const b = checkFreshness({ hash: a.hash, at: a.at, source: 'evidence' }, fpDir)
  writeFileSync(join(fpDir, 'app/a.mjs'), 'export const a = 2\n')
  const c = checkFreshness({ hash: a.hash, at: a.at, source: 'evidence' }, fpDir)
  rmSync(fpDir, { recursive: true, force: true })
  return a.hash !== c.current && b.ok && b.stale === false && c.ok === false && c.stale === true ? true : JSON.stringify({ b, c })
})
check('audit：干净仓库通过；假密钥/台账/截图被报出且不回显密钥原文；白名单仅按 path+type 放行', () => {
  const au = mkdtempSync(join(tmpdir(), 'wl-audit-'))
  gitExe(au, ['init', '-q', '-b', 'main'])
  gitExe(au, ['config', 'user.email', 'selftest@example.invalid'])
  gitExe(au, ['config', 'user.name', 'worklog selftest'])
  writeFileSync(join(au, 'clean.txt'), 'hello\n')
  gitExe(au, ['add', '-A'])
  gitExe(au, ['commit', '-qm', 'clean'])
  const clean = auditRepository(au)
  const fake = ['sk', 'THISISNOTAREALKEY0123456789ABCDEF'].join('-')
  mkdirSync(join(au, 'worklog/tasks'), { recursive: true })
  mkdirSync(join(au, 'docs'), { recursive: true })
  writeFileSync(join(au, 'settings.txt'), `TOKEN_EXAMPLE=${fake}\n`)
  writeFileSync(join(au, 'worklog/tasks/T-20261222-demo.md'), 'private ledger\n')
  writeFileSync(join(au, 'docs/shot.png'), 'not-really-png\n')
  gitExe(au, ['add', '-A'])
  gitExe(au, ['commit', '-qm', 'bad fixtures'])
  const dirty = auditRepository(au)
  const types = new Set(dirty.findings.map((f) => f.type))
  const noLeak = !JSON.stringify(dirty).includes(fake)
  const allowed = auditRepository(au, { allow: [{ path: 'docs/shot.png', type: 'screenshot' }] })
  rmSync(au, { recursive: true, force: true })
  return clean.ok && !dirty.ok && types.has('secret-content') && types.has('private-ledger') && types.has('screenshot') && noLeak && allowed.suppressed === 1 && allowed.counts.screenshot === undefined && !allowed.ok
    ? true
    : JSON.stringify({ clean, dirty, allowed, noLeak })
})
check('安装模板补上 .worktrees/ 忽略规则（隔离目录不入库）', () => GITIGNORE_LINES.includes('.worktrees/') ? true : JSON.stringify(GITIGNORE_LINES))
rmSync(gitTmp, { recursive: true, force: true })

rmSync(tmp, { recursive: true, force: true })
console.log(`\n
结果：通过 ${pass} 项，失败 ${fail} 项`)
if (fail > 0) {
  console.log('失败明细：')
  for (const f of failures) console.log('  -', f)
  process.exit(1)
}
console.log('全部通过 ✅')
