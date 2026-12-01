#!/usr/bin/env node
/**
 * 豆包（火山方舟 Ark）客户端 + 中文需求分析师
 *
 * 用法：
 *   node worklog/lib/doubao.mjs "帮我做个记录每天喝水的工具"
 *   node worklog/lib/doubao.mjs --raw "任意提问"          # 不走合同模式，直接问答
 *   node worklog/lib/doubao.mjs --no-think "..."         # 关闭思考（更快）
 *
 * 密钥解析顺序（不硬编码）：
 *   1. 环境变量 ARK_API_KEY
 *   2. $DSH_HOME/.credentials.yaml 的 refs.ARK_API_KEY
 *   3. ~/.dsh/.credentials.yaml 的 refs.ARK_API_KEY
 *
 * 退出码：0 成功且合同校验通过；1 合同校验失败；2 调用/密钥错误
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CONTRACT_REQUIRED, validateContract } from './contract.mjs'

export { CONTRACT_REQUIRED, validateContract }

const BASE_URL = process.env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3'
const MODEL = process.env.DOUBAO_MODEL ?? 'doubao-seed-2-1-pro-260915'
/** 主力 → 备用：pro 是 50 万免费额度，打顶后自动退到 lite（另一个 500 万免费资源包，独立计量） */
export const MODEL_CHAIN = [MODEL, process.env.DOUBAO_FALLBACK_MODEL ?? 'doubao-seed-2-1-lite-260915'].filter((m, i, a) => a.indexOf(m) === i)

/** 读 refs.<name>，保持零依赖。 */
function keyFromCredentials(name) {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  for (const file of [join(home, '.credentials.yaml')]) {
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const lines = text.split('\n')
    const start = lines.findIndex((l) => l.trim() === 'refs:')
    if (start < 0) continue
    for (let i = start + 1; i < lines.length; i += 1) {
      const line = lines[i]
      if (/^\S/.test(line)) break // 离开 refs 段
      const m = /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.+?)\s*$/.exec(line)
      if (m && m[1] === name) return m[2]
    }
  }
  return undefined
}

function resolveKey() {
  const fromEnv = process.env.ARK_API_KEY?.trim()
  if (fromEnv) return { key: fromEnv, source: 'env:ARK_API_KEY' }
  const stored = keyFromCredentials('ARK_API_KEY')
  if (stored) return { key: stored, source: '~/.dsh/.credentials.yaml refs.ARK_API_KEY' }
  return { key: undefined, source: 'none' }
}

export const ANALYST_SYSTEM = `你是「豆包」，一个中文需求分析师。你的唯一职责是把用户的口语化需求整理成一份结构化的"任务合同"，交给主控（DSH）执行。
你不写代码、不做执行、不承诺权限。

输出要求：
- 只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块。
- 字段：
  task_id: 形如 TASK-YYYYMMDD-NNN 的字符串（日期用今天）
  objective: 一句话目标，必须可判定（能被检查是否达成）
  background: 为什么要做（从用户原话推断，不要编造事实）
  requirements: 字符串数组，逐条可核查
  constraints: 字符串数组，写清技术/范围/不许做什么；用户没提的不要编造
  expected_output: 对象数组，每项 {path, kind, desc}，kind ∈ file|dir|text|url
  acceptance_criteria: 对象数组，每项 {id, check, expect}；id 形如 AC1；
      check 必须是可执行的检查（具体命令、或明确的文件/输出判定），禁止写"界面美观""功能正常"这类无法判定的描述
  risk_level: low|medium|high（删除文件、外发消息、改系统配置、花钱为 high）
  ambiguities: 字符串数组；凡是影响执行但用户没说清的点都列在这里。没有就空数组
- ambiguities 里的问题要具体、可直接回答，不要问"你还有什么要求"。

你是需求分析师，不是决策者：不要替用户决定重要取舍，把取舍列进 ambiguities。`

/**
 * 限额/限流类错误要单独识别：这不是"修不好"，是"今天额度到顶了"。
 * 实测踩过：一脚踩上 429 SetLimitExceeded，任务被误判 FAILED。
 */
const QUOTA_CODES = new Set(['SetLimitExceeded', 'RateLimitExceeded', 'QuotaExceeded', 'TooManyRequests'])

export function isQuotaError(err) {
  const code = err?.code ?? ''
  const msg = String(err?.message ?? '')
  return QUOTA_CODES.has(code) || /429|SetLimitExceeded|RateLimit|quota/i.test(msg)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 调 Ark chat/completions（非流式）。遇到 429/限流按退避重试，别把额度问题当代码问题。 */
export async function chat({ messages, model = MODEL, think = true, maxTokens = 4096, timeoutMs = 180000, retries = 2, backoffMs = 15000 }) {
  let lastErr
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await chatOnce({ messages, model, think, maxTokens, timeoutMs })
    } catch (err) {
      lastErr = err
      if (!isQuotaError(err) || attempt === retries) break
      const wait = backoffMs * (attempt + 1)
      process.stderr.write(`[doubao] 撞限额（${err.code || 'HTTP 429'}），${Math.round(wait / 1000)}s 后重试（${attempt + 1}/${retries}）\n`)
      await sleep(wait)
    }
  }
  throw lastErr
}

/**
 * 按 MODEL_CHAIN 依次尝试：主力撞额度/不可用就换下一个。
 * 返回里带 model 和 fellBack 标记，台账能看出这轮实际用的哪个模型。
 */
export async function chatAny(opts = {}) {
  let lastErr
  for (let i = 0; i < MODEL_CHAIN.length; i += 1) {
    const model = MODEL_CHAIN[i]
    try {
      const r = await chat({ ...opts, model, retries: i === MODEL_CHAIN.length - 1 ? 1 : 0 })
      return { ...r, model, fellBack: i > 0 }
    } catch (error) {
      lastErr = error
      // 额度/模型未开通才值得换下一个；网络/解析错误直接抛，换模型也没用
      if (!isQuotaError(error) && !/ModelNotOpen|NotFound/.test(String(error.message))) throw error
    }
  }
  throw lastErr
}

async function chatOnce({ messages, model = MODEL, think = true, maxTokens = 4096, timeoutMs = 180000 }) {
  const { key, source } = resolveKey()
  if (!key) throw Object.assign(new Error('找不到 ARK_API_KEY（环境变量与 ~/.dsh/.credentials.yaml 都没有）'), { code: 'NO_KEY' })
  const body = {
    model,
    messages,
    max_tokens: maxTokens,
    temperature: 0.3,
    thinking: { type: think ? 'enabled' : 'disabled' },
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const started = Date.now()
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    })
    const text = await res.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      throw Object.assign(new Error(`返回非 JSON（HTTP ${res.status}）：${text.slice(0, 300)}`), { code: 'BAD_RESPONSE' })
    }
    if (!res.ok || json.error) {
      const e = json.error ?? {}
      throw Object.assign(new Error(`Ark 错误 HTTP ${res.status} ${e.code ?? ''} ${e.message ?? text.slice(0, 300)}`), {
        code: e.code ?? 'HTTP_ERROR',
      })
    }
    const choice = json.choices?.[0]
    return {
      content: choice?.message?.content ?? '',
      reasoning: choice?.message?.reasoning_content ?? '',
      finish: choice?.finish_reason,
      usage: json.usage,
      elapsedMs: Date.now() - started,
      keySource: source,
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 从模型输出里取出 JSON 对象（容忍 ```json 包裹与前后杂字）。 */
export function extractJson(content) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(content)
  const candidate = fenced ? fenced[1] : content
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('输出里找不到 JSON 对象')
  const slice = candidate.slice(start, end + 1)
  try {
    return JSON.parse(slice)
  } catch (error) {
    throw new Error(`JSON 解析失败：${error.message}`)
  }
}

/** 校验合同；返回问题列表（空数组 = 通过）。 */
const argv = process.argv.slice(2)
const isMain = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url
if (isMain) {
  const raw = argv.includes('--raw')
  const think = !argv.includes('--no-think')
  const prompt = argv.filter((a) => !a.startsWith('--')).join(' ').trim()
  if (!prompt) {
    console.error('用法：node worklog/lib/doubao.mjs [--raw] [--no-think] "中文需求"')
    process.exit(2)
  }
  const messages = raw
    ? [{ role: 'user', content: prompt }]
    : [
        { role: 'system', content: ANALYST_SYSTEM },
        { role: 'user', content: `用户原话：\n${prompt}\n\n今天是 ${new Date().toISOString().slice(0, 10)}。请输出任务合同 JSON。` },
      ]
  try {
    const r = await chat({ messages, think })
    const out = { ok: true, model: MODEL, elapsedMs: r.elapsedMs, usage: r.usage, keySource: r.keySource }
    if (raw) {
      out.content = r.content
      console.log(JSON.stringify(out, null, 2))
    } else {
      const contract = extractJson(r.content)
      const problems = validateContract(contract)
      out.contract = contract
      out.validation = problems.length === 0 ? 'PASS' : 'FAIL'
      out.problems = problems
      console.log(JSON.stringify(out, null, 2))
      process.exit(problems.length === 0 ? 0 : 1)
    }
  } catch (error) {
    console.error(JSON.stringify({ ok: false, code: error.code ?? 'ERROR', message: error.message }, null, 2))
    process.exit(2)
  }
}
