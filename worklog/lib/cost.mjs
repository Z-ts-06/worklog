/**
 * 成本账本（阶段 5）—— 每次调模型都记一笔，能按任务/按天/按角色算 token。
 *
 * 为什么单独一个文件：token 是唯一"花了就没了"的资源。前四阶段只看"通没通过"，
 * 不看"为了通过烧了多少"。没账本，优化就是拍脑袋。
 *
 * 价格说明（重要）：这里不写猜的价格。方舟各模型单价会变，代码里只放 token 真数；
 * 要用钱表示就自己设环境变量（单位：元 / 百万 token）：
 *   COST_PRICE_IN=0.8  COST_PRICE_OUT=2.0
 * 没设就只报 token，不编金额。
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const worklogDir = () => process.env.WORKLOG_DIR ?? path.dirname(HERE)
const costsFile = () => path.join(worklogDir(), 'costs.jsonl')

/** 记一笔模型调用。usage 用 Ark 返回的原样字段。 */
export function recordCall({ taskId = null, role, model, usage, think = false, elapsedMs = 0, ok = true }) {
  const u = usage ?? {}
  const line = {
    at: new Date().toISOString(),
    taskId,
    role, // analyst | engineer | reviewer
    model,
    think,
    promptTokens: u.prompt_tokens ?? u.input_tokens ?? 0,
    completionTokens: u.completion_tokens ?? u.output_tokens ?? 0,
    totalTokens: u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0),
    reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? u.reasoning_tokens ?? 0,
    elapsedMs,
    ok,
  }
  appendFileSync(costsFile(), `${JSON.stringify(line)}\n`)
  return line
}

export function readCalls() {
  if (!existsSync(costsFile())) return []
  return readFileSync(costsFile(), 'utf8')
    .split('\n')
    .filter((x) => x.trim())
    .map((x) => {
      try {
        return JSON.parse(x)
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

/** 汇总：总量、按角色、按任务、按天。 */
export function summarize() {
  const calls = readCalls()
  const sum = (xs, k) => xs.reduce((a, b) => a + (b[k] ?? 0), 0)
  const group = (keyFn) => {
    const m = new Map()
    for (const c of calls) {
      const k = keyFn(c)
      const cur = m.get(k) ?? { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: 0, elapsedMs: 0 }
      cur.calls += 1
      cur.promptTokens += c.promptTokens
      cur.completionTokens += c.completionTokens
      cur.totalTokens += c.totalTokens
      cur.reasoningTokens += c.reasoningTokens
      cur.elapsedMs += c.elapsedMs
      m.set(k, cur)
    }
    return [...m.entries()].map(([k, v]) => ({ key: k, ...v })).sort((a, b) => b.totalTokens - a.totalTokens)
  }
  const priceIn = Number(process.env.COST_PRICE_IN)
  const priceOut = Number(process.env.COST_PRICE_OUT)
  const priced = Number.isFinite(priceIn) && Number.isFinite(priceOut)
  const money = (xs) => (priced ? Number((((sum(xs, 'promptTokens') * priceIn) + (sum(xs, 'completionTokens') * priceOut)) / 1_000_000).toFixed(4)) : null)
  return {
    calls: calls.length,
    totalTokens: sum(calls, 'totalTokens'),
    promptTokens: sum(calls, 'promptTokens'),
    completionTokens: sum(calls, 'completionTokens'),
    reasoningTokens: sum(calls, 'reasoningTokens'),
    elapsedMs: sum(calls, 'elapsedMs'),
    byRole: group((c) => c.role ?? 'unknown'),
    byTask: group((c) => c.taskId ?? '（无任务）'),
    byDay: group((c) => String(c.at).slice(0, 10)),
    byModel: group((c) => c.model ?? '未知模型'),
    priced,
    estimatedCostYuan: money(calls),
    priceTable: { in: priced ? priceIn : null, out: priced ? priceOut : null, unit: '元/百万 token' },
  }
}

/** 单个任务的成本（含调用次数），给报告用。 */
export function costOfTask(taskId) {
  const calls = readCalls().filter((c) => c.taskId === taskId)
  const total = calls.reduce((a, b) => a + (b.totalTokens ?? 0), 0)
  return { taskId, calls: calls.length, totalTokens: total, byRole: calls.map((c) => ({ role: c.role, tokens: c.totalTokens, think: c.think })) }
}
