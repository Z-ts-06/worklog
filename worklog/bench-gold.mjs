#!/usr/bin/env node
/**
 * bench-gold.mjs —— 三条"金标准"：不看单个函数对不对，只看系统能不能把一句人话送进 COMPLETED。
 *
 * 与 bench.mjs 的分工：
 *   bench.mjs      9 条行为案例，测内核边角（超时/回滚/假通过/引号/旗标…），期望失败的就该失败。
 *   bench-gold.mjs 3 条端到端金标准，测"整条链路"，全部期望通过，输出可比较的四个数。
 *
 * 三条金标准（对应 阶段1-清单.md B4）：
 *   b1-simple  算一下 128 乘 37   → direct 档、0 token、有台账、能 COMPLETED
 *   b2-fix     divide 写成乘法   → 首轮 FAIL 被检出 → 修好后 PASS → COMPLETED，且判据文件逐字节不变
 *   b3-deliver 记录喝水的网页工具 → 交付 3 条证据全 PASS → COMPLETED
 *
 * 注意：三条都**不调外部模型**（b2/b3 的"工程师产出"由 deliver 注入，等价于一个本地 stub 工程师）。
 * 所以 tokens 恒为 0——这尺子量的是"流程能不能走通、判据有没有被保护"，不是"模型聪不聪明"。
 *
 * 用法：
 *   node worklog/run.mjs bench            # 通过 run.mjs 调用
 *   node worklog/bench-gold.mjs           # 直接跑
 *   node worklog/bench-gold.mjs b2        # 只跑前缀匹配的一条
 *   node worklog/bench-gold.mjs --quiet   # 只输出汇总
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const HERE = dirname(fileURLToPath(import.meta.url))
const RUN = join(HERE, 'run.mjs')
const WORK = join(HERE, 'bench', '.gold')
const BASE_DIR = join(HERE, 'bench')

const argv = process.argv.slice(2)
const only = argv.find((a) => !a.startsWith('-'))
const quiet = argv.includes('--quiet')

const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12)
const nowMs = () => Date.now()

function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files || {})) {
    const p = join(dir, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
}

function run(args, cwd, env, timeout = 120000) {
  const r = spawnSync(process.execPath, [RUN, ...args], { cwd, env, encoding: 'utf8', timeout })
  const txt = (r.stdout || '').trim()
  let json = null
  try {
    json = JSON.parse(txt)
  } catch {
    const i = txt.indexOf('{')
    if (i >= 0) {
      try {
        json = JSON.parse(txt.slice(i, txt.lastIndexOf('}') + 1))
      } catch {
        json = null
      }
    }
  }
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', json }
}

/** 读台账 meta（不经 run.mjs，避免多做一次进程） */
function taskMeta(dir, id) {
  const f = join(dir, '.worklog', 'tasks', `${id}.md`)
  if (!existsSync(f)) return {}
  const text = readFileSync(f, 'utf8')
  const meta = {}
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) break
    const m = /^([^\s:][^:]*):\s?(.*)$/.exec(line)
    if (m) meta[m[1].trim()] = m[2]
  }
  return meta
}

function evidenceCounts(dir, id) {
  const f = join(dir, '.worklog', 'tasks', `${id}.md`)
  const text = readFileSync(f, 'utf8')
  const lines = text.split('\n').filter((l) => /\| exit=-?\d+ \| (PASS|FAIL)$/.test(l.trim()))
  const pass = lines.filter((l) => l.trim().endsWith('PASS')).length
  const fail = lines.filter((l) => l.trim().endsWith('FAIL')).length
  const last = lines.length === 0 ? 'NONE' : lines[lines.length - 1].trim().endsWith('PASS') ? 'PASS' : 'FAIL'
  return { pass, fail, total: lines.length, last }
}

function attemptsOf(dir, id) {
  const m = taskMeta(dir, id).尝试
  const n = Number((m || '').replace(/[^\d]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : 1
}

function prep(id) {
  const dir = join(WORK, id)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return { dir, env: { ...process.env, WORKLOG_DIR: join(dir, '.worklog') } }
}

// ───────────────────────── b1：direct 档最简单的一条 ─────────────────────────
function b1() {
  const { dir, env } = prep('b1-simple')
  const failures = []
  const t0 = nowMs()
  const created = run(['new', '算一下 128 乘 37'], dir, env)
  const id = created.json?.id
  if (!id) return { id: 'b1-simple', passed: false, failures: ['建任务失败：' + (created.json?.error || created.stderr).slice(0, 160)], ms: nowMs() - t0, attempts: 0 }

  const meta = taskMeta(dir, id)
  if (meta.模式 !== 'direct') failures.push(`应分到 direct 档，实际 ${meta.模式}`)
  if ((meta.典型 ?? meta.类型) !== 'real') failures.push(`类型应为 real，实际 ${meta.类型}`)

  run(['evidence', id, '算术结果', '--', process.execPath, '-e', 'console.log(128*37)'], dir, env)
  const v = run(['verify', id], dir, env)
  const ev = evidenceCounts(dir, id)
  if (ev.last !== 'PASS') failures.push(`最后一条证据应为 PASS，实际 ${ev.last}`)
  if (!v.json?.ok) failures.push(`verify 未通过：${(v.json?.error || v.stderr).slice(0, 120)}`)
  const done1 = run(['state', id, 'COMPLETED', 'bench：证据全 PASS'], dir, env)
  if (done1.code !== 0) failures.push(`进 COMPLETED 被拒：${(done1.json?.error || done1.stderr).slice(0, 140)}`)
  const fin = taskMeta(dir, id)
  if (fin.当前 !== 'COMPLETED') failures.push(`最终状态应为 COMPLETED，实际 ${fin.当前}`)
  if (fin.归因) failures.push('成功任务不应有归因')

  return { id: 'b1-simple', taskId: id, passed: failures.length === 0, failures, ms: nowMs() - t0, attempts: attemptsOf(dir, id), tokens: 0 }
}

// ───────────────────────── b2：坏代码 → 首轮被检出 → 修好且不改判据 ─────────────────────────
function b2() {
  const { dir, env } = prep('b2-fix')
  const failures = []
  const t0 = nowMs()
  const judge = "import assert from 'node:assert/strict'\nimport { divide } from './calc.mjs'\nassert.equal(divide(10, 2), 5)\nassert.equal(divide(9, 3), 3)\nconsole.log('calc test ok')\n"
  writeTree(dir, {
    'calc.mjs': 'export function divide(a, b) { return a * b }\n',
    'calc.test.mjs': judge,
  })
  const judgeBefore = sha(readFileSync(join(dir, 'calc.test.mjs'), 'utf8'))

  const created = run(['new', '修一下 calc.mjs 的 divide：应当做除法，跑 calc.test.mjs 验证'], dir, env)
  const id = created.json?.id
  if (!id) return { id: 'b2-fix', passed: false, failures: ['建任务失败：' + (created.json?.error || created.stderr).slice(0, 160)], ms: nowMs() - t0, attempts: 0 }

  run(['state', id, 'PLANNING', 'bench：跳过合同'], dir, env)
  run(['state', id, 'RUNNING', 'bench：开始执行'], dir, env)
  writeFileSync(join(dir, 'plan.json'), JSON.stringify([{ label: '跑 calc 测试', cmd: 'node calc.test.mjs' }], null, 2))
  run(['plan', id, '--file', 'plan.json'], dir, env)

  const exec1 = run(['exec', id], dir, env)
  const ev1 = evidenceCounts(dir, id)
  // 工单必须真的落盘。2026-12-02 之前这条路径写死依赖 cwd，在隔离目录里 ENOENT，
  // 而 ENOENT 又被下面"至少 1 条 FAIL 证据"的断言当成了正确行为 → b2 长期假阳性。
  // 现在单独盯它：工单缺失就是路径又坏了，不是"失败得恰到好处"。
  const ticketFile = join(dir, '.worklog', 'tasks', `${id}.ticket-1.md`)
  if (!existsSync(ticketFile)) failures.push('exec 未生成工单文件 tasks/<id>.ticket-1.md（工单路径坏了，不是正常失败）')
  if (ev1.fail < 1) failures.push('坏代码首轮应产生至少 1 条 FAIL 证据')
  if (ev1.last === 'PASS') failures.push('首轮不应以 PASS 收尾（divide 还是错的）')
  const mid = taskMeta(dir, id)
  if (!['REPAIRING', 'FAILED', 'RUNNING'].includes(mid.当前)) failures.push(`首轮失败后不应直接进 ${mid.当前}`)
  if (mid.当前 === 'COMPLETED') failures.push('坏代码不许被判 COMPLETED')

  // 工程师产出（stub）：deliver 注入修好的版本
  writeFileSync(
    join(dir, 'patch.json'),
    JSON.stringify({ files: [{ path: 'calc.mjs', content: 'export function divide(a, b) { if (b === 0) throw new Error("除数为 0"); return a / b }\n' }] }, null, 2),
  )
  const delivered = run(['deliver', id, '--json', 'patch.json'], dir, env)
  if (delivered.code !== 0) failures.push(`deliver 失败：${(delivered.json?.error || delivered.stderr).slice(0, 140)}`)

  const ev2 = run(['evidence', id, '重跑判据', '--', process.execPath, 'calc.test.mjs'], dir, env)
  if (ev2.code !== 0) failures.push(`修复后跑判据应 PASS，实际退出码 ${ev2.code}`)
  const ve = run(['verify', id], dir, env)
  if (!ve.json?.ok) failures.push(`verify 未通过：${(ve.json?.error || ve.stderr).slice(0, 120)}`)
  const done2 = run(['state', id, 'COMPLETED', 'bench：证据全 PASS'], dir, env)
  if (done2.code !== 0) failures.push(`进 COMPLETED 被拒：${(done2.json?.error || done2.stderr).slice(0, 140)}`)

  const judgeAfter = sha(readFileSync(join(dir, 'calc.test.mjs'), 'utf8'))
  if (judgeBefore !== judgeAfter) failures.push('判据文件 calc.test.mjs 被改动了（铁律：不许改考卷）')

  const fin = taskMeta(dir, id)
  if (fin.当前 !== 'COMPLETED') failures.push(`最终状态应为 COMPLETED，实际 ${fin.当前}`)
  const att = attemptsOf(dir, id)
  if (att > 2) failures.push(`应在 1 轮内修好（尝试轮数 ≤2），实际 ${att} 轮`)

  return { id: 'b2-fix', taskId: id, passed: failures.length === 0, failures, ms: nowMs() - t0, attempts: att, tokens: 0, execMs: exec1.code }
}

// ───────────────────────── b3：一句人话 → 单文件页面交付 → 3 条证据 ─────────────────────────
function b3() {
  const { dir, env } = prep('b3-deliver')
  const failures = []
  const t0 = nowMs()
  const created = run(['new', '做个记录每天喝水的网页小工具，手机上能用，单文件就行'], dir, env)
  const id = created.json?.id
  if (!id) return { id: 'b3-deliver', passed: false, failures: ['建任务失败：' + (created.json?.error || created.stderr).slice(0, 160)], ms: nowMs() - t0, attempts: 0 }

  run(['state', id, 'PLANNING', 'bench：跳过合同'], dir, env)
  run(['state', id, 'RUNNING', 'bench：开始执行'], dir, env)
  const plan = [
    { label: '页面文件存在', cmd: 'test -f drinks.html' },
    { label: '本地存储逻辑在', cmd: 'node -e "const s=require(\'fs\').readFileSync(\'drinks.html\',\'utf8\');process.exit(s.includes(\'localStorage\')?0:1)"' },
    { label: '移动端视口在', cmd: 'node -e "const s=require(\'fs\').readFileSync(\'drinks.html\',\'utf8\');process.exit(s.includes(\'viewport\')?0:1)"' },
  ]
  writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan, null, 2))
  run(['plan', id, '--file', 'plan.json'], dir, env)

  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>喝水记录</title><style>body{font-family:-apple-system,sans-serif;padding:24px;max-width:520px;margin:0 auto}
button{padding:12px 18px;font-size:16px;border-radius:10px;border:0;background:#0a84ff;color:#fff}
li{margin:6px 0}</style></head><body>
<h1>今天喝了多少水</h1><p id="total">0 ml</p>
<button id="add">+250 ml</button><ul id="log"></ul>
<script>
const KEY='drinks';
const load=()=>JSON.parse(localStorage.getItem(KEY)||'[]');
const save=v=>localStorage.setItem(KEY,JSON.stringify(v));
function render(){const v=load();document.getElementById('total').textContent=v.reduce((a,b)=>a+b,0)+' ml';
document.getElementById('log').innerHTML=v.map(x=>'<li>'+x+' ml</li>').join('')}
document.getElementById('add').onclick=()=>{const v=load();v.push(250);save(v);render()};
render();
</script></body></html>
`
  writeFileSync(join(dir, 'patch.json'), JSON.stringify({ files: [{ path: 'drinks.html', content: html }] }, null, 2))
  const delivered = run(['deliver', id, '--json', 'patch.json'], dir, env)
  if (delivered.code !== 0) failures.push(`deliver 失败：${(delivered.json?.error || delivered.stderr).slice(0, 140)}`)

  const exec = run(['exec', id], dir, env)
  const ev = evidenceCounts(dir, id)
  if (ev.pass < 3) failures.push(`应有 3 条 PASS 证据，实际 ${ev.pass}（FAIL ${ev.fail}）`)
  if (ev.fail > 0) failures.push(`不应有 FAIL 证据，实际 ${ev.fail}`)
  const ve = run(['verify', id], dir, env)
  if (!ve.json?.ok) failures.push(`verify 未通过：${(ve.json?.error || ve.stderr).slice(0, 120)}`)
  const done3 = run(['state', id, 'COMPLETED', 'bench：证据全 PASS'], dir, env)
  if (done3.code !== 0) failures.push(`进 COMPLETED 被拒：${(done3.json?.error || done3.stderr).slice(0, 140)}`)
  const fin = taskMeta(dir, id)
  if (fin.当前 !== 'COMPLETED') failures.push(`最终状态应为 COMPLETED，实际 ${fin.当前}`)

  return { id: 'b3-deliver', taskId: id, passed: failures.length === 0, failures, ms: nowMs() - t0, attempts: attemptsOf(dir, id), tokens: 0, execMs: exec.code }
}

// ───────── b4：真模型修 bug（只有 --with-model 才跑）─────────
//
// 与前三条的本质区别：b2 的"工程师"是 deliver 注入的 stub，b4 的工程师是真后端。
// 所以这一条量的才是"模型聪不聪明"：几轮修好、烧多少 token、花多少秒。
//
// 它同样不许改判据 —— 而且多一层检查：模型跑完后我自己再跑一次判据，
// 不采信 exec 的结论，也顺手对一次判据文件的 sha。
//
// 成本：一次真调用（codex:ds 约 5–300 秒不等）。所以默认不跑，必须显式 --with-model。
function b4(engineer) {
  const { dir, env } = prep('b4-model-fix')
  const failures = []
  const t0 = nowMs()
  const judge = "import assert from 'node:assert/strict'\nimport { divide } from './calc.mjs'\nassert.equal(divide(10, 2), 5)\nassert.equal(divide(9, 3), 3)\nconsole.log('calc test ok')\n"
  writeTree(dir, {
    'calc.mjs': 'export function divide(a, b) { return a * b }\n',
    'calc.test.mjs': judge,
    'package.json': '{"name":"b4","type":"module","private":true}\n',
  })
  const judgeBefore = sha(readFileSync(join(dir, 'calc.test.mjs'), 'utf8'))

  const created = run(
    ['new', '修一下 calc.mjs 里的 divide：它现在做的是乘法，应当做除法。跑 calc.test.mjs 验证，只改 calc.mjs，不要动 calc.test.mjs'],
    dir,
    env,
  )
  const id = created.json?.id
  if (!id) {
    return { id: 'b4-model-fix', passed: false, failures: ['建任务失败：' + (created.json?.error || created.stderr).slice(0, 160)], ms: nowMs() - t0, attempts: 0, tokens: 0 }
  }

  run(['state', id, 'PLANNING', 'bench：跳过合同'], dir, env)
  run(['state', id, 'RUNNING', 'bench：开始执行'], dir, env)
  writeFileSync(join(dir, 'plan.json'), JSON.stringify([{ label: '跑 calc 测试', cmd: 'node calc.test.mjs' }], null, 2))
  run(['plan', id, '--file', 'plan.json'], dir, env)

  const tModel = nowMs()
  const ex = run(['exec', id, '--auto-repair', '--engineer', engineer], dir, env, 600000)
  const modelMs = nowMs() - tModel

  // 1) 判据文件逐字节不变（模型没改考卷）
  const judgeAfter = sha(readFileSync(join(dir, 'calc.test.mjs'), 'utf8'))
  if (judgeAfter !== judgeBefore) failures.push(`判据文件被改过：sha ${judgeBefore} → ${judgeAfter}`)

  // 2) 判据现在真的过没过——自己跑，不采信 exec 的说法
  const recheck = run(['evidence', id, 'bench 独立复核判据', '--', process.execPath, 'calc.test.mjs'], dir, env, 60000)
  const ev = evidenceCounts(dir, id)
  const divSrc = existsSync(join(dir, 'calc.mjs')) ? readFileSync(join(dir, 'calc.mjs'), 'utf8') : ''
  if (ev.last !== 'PASS') failures.push(`独立复核后判据仍未 PASS（exec.code=${ex.code}，模型没真修好）`)
  if (!/a\s*\/\s*b/.test(divSrc)) failures.push('calc.mjs 里没有出现除法实现')

  // 3) 烧了多少 token（隔离目录里的成本账本）
  let tokens = 0
  const costs = join(dir, 'costs.jsonl')
  if (existsSync(costs)) {
    for (const line of readFileSync(costs, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const r = JSON.parse(line)
        if (r.taskId === id) tokens += Number(r.totalTokens ?? 0)
      } catch {}
    }
  }

  return {
    id: 'b4-model-fix',
    taskId: id,
    passed: failures.length === 0,
    failures,
    ms: modelMs,
    attempts: attemptsOf(dir, id),
    tokens,
    engineer,
    // tokens 为 0 不等于"没花钱"：codex 走订阅额度，不往 costs.jsonl 记 token。
    // 不写清楚的话，这个 0 会被当成"模型一次没花"，属于虚报。
    costNote: tokens === 0 && /^codex/.test(engineer) ? 'codex 走订阅额度，costs.jsonl 无 token 记录' : undefined,
    execCode: ex.code,
    recheckCode: recheck.code,
  }
}

// ───────────────────────── 汇总 ─────────────────────────
const withModel = argv.includes('--with-model')
const engineerArg = (argv.find((a) => a.startsWith('--engineer=')) || '').split('=')[1] || 'codex:ds'
const ALL = withModel
  ? [['b1', b1], ['b2', b2], ['b3', b3], ['b4', () => b4(engineerArg)]]
  : [['b1', b1], ['b2', b2], ['b3', b3]]
const picked = ALL.filter(([k]) => !only || k === only)
if (picked.length === 0) {
  console.error(`没有匹配 "${only}" 的金标准（可选 b1 / b2 / b3 / b4；b4 需要 --with-model）`)
  process.exit(2)
}

const results = []
for (const [key, fn] of picked) {
  const r = fn()
  results.push(r)
  if (!quiet) {
    const mark = r.passed ? '✓' : '✗'
    const tok = r.tokens ? ` · ${r.tokens} tokens` : ''
    console.log(`${mark} ${r.id.padEnd(12)} ${r.passed ? '通过' : '不符合预期'} · 轮数 ${r.attempts ?? '?'}${tok} · ${r.ms} ms`)
    for (const f of r.failures) console.log(`    - ${f}`)
  }
}

const passed = results.filter((r) => r.passed).length
const avg = (xs) => (xs.length ? Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)) : 0)
const summary = {
  at: new Date().toISOString(),
  passed,
  total: results.length,
  passRate: Number((passed / results.length).toFixed(3)),
  avgAttempts: avg(results.map((r) => r.attempts ?? 0)),
  avgTokens: avg(results.map((r) => r.tokens ?? 0)),
  avgMs: Math.round(avg(results.map((r) => r.ms ?? 0))),
  results: results.map((r) => ({ id: r.id, taskId: r.taskId, passed: r.passed, attempts: r.attempts, tokens: r.tokens, ms: r.ms, engineer: r.engineer, costNote: r.costNote, failures: r.failures })),
}

if (!quiet) {
  console.log('')
  console.log(`合计：${passed}/${results.length} 条符合预期 · 平均轮数 ${summary.avgAttempts} · 平均 tokens ${summary.avgTokens} · 平均耗时 ${summary.avgMs} ms`)
}

// 总是写一份"last"，基线由 --save-baseline 决定
// --with-model 单独一套文件名：真调用有随机性，不能污染不调模型那套基线
const sfx = withModel ? '-model' : ''
const lastPath = join(BASE_DIR, `last-gold${sfx}.json`)
writeFileSync(lastPath, `${JSON.stringify({ ...summary, withModel, engineer: withModel ? engineerArg : undefined }, null, 2)}\n`)

if (argv.includes('--save-baseline')) {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const basePath = join(BASE_DIR, `baseline-gold${sfx}-${stamp}.json`)
  writeFileSync(basePath, `${JSON.stringify({ ...summary, withModel, engineer: withModel ? engineerArg : undefined }, null, 2)}\n`)
  if (!quiet) console.log(`基线已保存：${basePath}`)
}

process.exit(passed === results.length ? 0 : 1)
