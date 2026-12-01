/**
 * 额度冷却（阶段 7 补）—— 方舟打到顶时别每次重试都干等。
 *
 * 事由：codex 走方舟 429 时会先自己重试一轮（实测约 1 分钟）才失败；如果每个任务都去撞一次，
 * 一晚上就白等几十分钟。所以撞到额度就记一个冷却标记，冷却期内直接把「方舟系」后端换成 DeepSeek 系。
 * 标记是文件（不是全局变量）——每个 run.mjs 都是独立进程，进程内记忆没用。
 */
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { WORKLOG } from './ledger.mjs'
const MARKER = path.join(WORKLOG, '.ark-quota-until')
const DEFAULT_COOLDOWN_MS = Number(process.env.QUOTA_COOLDOWN_MIN ?? 120) * 60 * 1000

/** 方舟是否还在冷却期；返回剩余毫秒（0 表示没冷却）。 */
export function arkQuotaCooldownLeft(now = Date.now()) {
  if (!existsSync(MARKER)) return 0
  const raw = Number(readFileSync(MARKER, 'utf8').trim())
  if (!Number.isFinite(raw) || raw <= now) {
    try {
      rmSync(MARKER, { force: true })
    } catch {
      /* 删不掉就留着，下次再删 */
    }
    return 0
  }
  return raw - now
}

/** 记一次方舟额度到顶。 */
export function markArkQuota(cooldownMs = DEFAULT_COOLDOWN_MS, now = Date.now()) {
  const until = now + cooldownMs
  writeFileSync(MARKER, String(until))
  return until
}

/** 清掉冷却（额度恢复了手动清）。 */
export function clearArkQuota() {
  rmSync(MARKER, { force: true })
}

/** 任意后端的冷却（目前用到两个：ark=方舟，oai=ChatGPT 会员额度） */
const MARKERS = {
  ark: path.join(WORKLOG, '.ark-quota-until'),
  oai: path.join(WORKLOG, '.oai-quota-until'),
}

export function cooldownLeft(kind = 'ark', now = Date.now()) {
  const f = MARKERS[kind]
  if (!f || !existsSync(f)) return 0
  const raw = Number(readFileSync(f, 'utf8').trim())
  if (!Number.isFinite(raw) || raw <= now) {
    try {
      rmSync(f, { force: true })
    } catch {
      /* 留着下次删 */
    }
    return 0
  }
  return raw - now
}

export function markCooldown(kind = 'ark', cooldownMs = DEFAULT_COOLDOWN_MS, now = Date.now()) {
  const f = MARKERS[kind]
  if (!f) return 0
  const until = now + cooldownMs
  writeFileSync(f, String(until))
  return until
}

export function clearCooldown(kind = 'ark') {
  const f = MARKERS[kind]
  if (f) rmSync(f, { force: true })
}

/** 方舟系后端 → 额度独立的替代后端；本来就是 DeepSeek 的原样返回。 */
export function substituteBackend(backend) {
  if (backend === 'codex:oai') return 'doubao' // 会员额度用完 → 回到方舟免费额度
  // 注意：doubao 不替换。doubao.mjs 的 MODEL_CHAIN 已经内部做了 pro→lite 兜底，
  // 把 doubao 换成 codex:ds 是错的（实测 2026-12-01：DeepSeek key 401 时反而把唯一可用的链路丢掉）
  if (backend === 'codex') return 'codex:ds'
  if (backend === 'codex:dsflash') return 'codex:ds' // dsflash 也走 DeepSeek，理论上不用换；保留这个口子便于集中决策
  return backend
}
