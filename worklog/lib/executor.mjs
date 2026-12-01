/**
 * 执行器（阶段 2）—— 把"计划"变成"实际执行"，并且给出可复算的失败指纹。
 *
 * 设计原则：
 * 1. 只跑显式声明的命令，不做隐式动作（不许悄悄改文件）。
 * 2. 每条命令都留 stdout/stderr 尾部 + 退出码 + 耗时，作为证据。
 * 3. 失败要能比对：signature 归一化掉数字/路径/时间，用来判"同类失败"。
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'

/** 跑一条命令。不抛异常，失败用 exitCode 表达。 */
export function runOne(step, { cwd = process.cwd(), timeoutMs = 300_000 } = {}) {
  const started = Date.now()
  const budgetMs = Number(step.timeoutMs ?? timeoutMs)
  const r = spawnSync('/bin/bash', ['-lc', step.cmd], {
    cwd,
    encoding: 'utf8',
    timeout: budgetMs,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  })
  const stdout = r.stdout ?? ''
  const stderr = r.stderr ?? ''
  const timedOut = r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM'
  const exitCode = timedOut ? 124 : typeof r.status === 'number' ? r.status : 1
  return {
    label: step.label,
    cmd: step.cmd,
    exitCode,
    ok: exitCode === 0,
    timedOut,
    elapsedMs: Date.now() - started,
    stdout,
    stderr,
    tail: `${stdout}\n${stderr}`.trim().split('\n').slice(-30).join('\n'),
  }
}

/**
 * 失败指纹：抹掉易变部分（数字、时间、绝对路径、临时目录、十六进制地址），
 * 使两次同类失败得到同一个串。用于"同类失败连续 2 次 → 换策略"。
 */
export function failureSignature(result) {
  const raw = `${result?.label ?? ''}\n${result?.cmd ?? ''}\n${result?.exitCode ?? ''}\n${result?.tail ?? ''}`
  return raw
    .toLowerCase()
    .replace(/[^\s:'\"]*\/([\w.-]+)/g, '$1') // 任意路径 → 只留文件基名
    .replace(/\b0x[0-9a-f]+\b/g, '0xX')
    .replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}[^\s]*/g, '<ts>')
    .replace(/\b\d+(\.\d+)?\s*(ms|s|sec)\b/g, '<dur>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, 800)
}

/** 顺序执行整份计划；遇失败即停（后续步骤依赖前面的结果，不应盲目继续）。 */
export function runPlan(steps, options = {}) {
  const list = Array.isArray(steps) ? steps : []
  if (list.length === 0) throw new Error('计划为空：没有任何可执行步骤')
  const deadline = options.budgetMs ? Date.now() + options.budgetMs : null
  const results = []
  for (const step of list) {
    if (deadline && Date.now() > deadline) {
      const r = {
        label: step.label,
        cmd: step.cmd,
        exitCode: 124,
        ok: false,
        timedOut: true,
        elapsedMs: 0,
        stdout: '',
        stderr: '总预算超时，未执行',
        tail: '总预算超时，未执行',
      }
      results.push(r)
      return { ok: false, results, failedAt: results.length - 1, failed: r, signature: failureSignature(r) }
    }
    const timeoutMs = deadline ? Math.min(options.timeoutMs ?? 300_000, Math.max(1000, deadline - Date.now())) : options.timeoutMs
    const r = runOne(step, { ...options, timeoutMs })
    results.push(r)
    if (!r.ok) {
      return { ok: false, results, failedAt: results.length - 1, failed: r, signature: failureSignature(r) }
    }
  }
  return { ok: true, results, failedAt: -1, failed: null, signature: null }
}

/**
 * 应用工程师产出（补丁式文件覆盖）。
 * 纪律：不许碰台账目录、不许跑出项目根、不许覆盖时不留备份。
 */
/** 文件 sha256（不存在返回 null）。 */
export function sha256Of(absPath) {
  try {
    return createHash('sha256').update(readFileSync(absPath)).digest('hex')
  } catch {
    return null
  }
}

const FILE_TOKEN = /(?:^|[\s'\"=])((?:[\w.@-]+\/)*[\w.@-]+\.(?:mjs|js|cjs|mts|ts|py|sh|bash|json|md|html|css))/g

/** 从计划命令里认出被当作判据的文件，做哈希快照（验收脚本冻结）。 */
export function snapshotPlanFiles(steps, { cwd = process.cwd() } = {}) {
  const files = {}
  for (const step of steps ?? []) {
    const cmd = String(step.cmd ?? '')
    for (const m of cmd.matchAll(FILE_TOKEN)) {
      const rel = m[1].replace(/^\.\//, '')
      const abs = path.resolve(cwd, rel)
      if (!abs.startsWith(path.resolve(cwd) + path.sep)) continue
      if (!existsSync(abs)) continue
      files[rel] = sha256Of(abs)
    }
  }
  return files
}

/** 校验快照；返回 {ok, changed[]}。 */
export function verifySnapshot(snapshot, { cwd = process.cwd() } = {}) {
  const changed = []
  for (const [rel, hash] of Object.entries(snapshot ?? {})) {
    const now = sha256Of(path.resolve(cwd, rel))
    if (now !== hash) changed.push({ path: rel, expected: hash, actual: now })
  }
  return { ok: changed.length === 0, changed }
}

export function applyFiles(files, { cwd = process.cwd(), stamp = Date.now(), protectedPaths = [] } = {}) {
  const applied = []
  const rejected = []
  for (const file of files ?? []) {
    const rel = String(file.path ?? '').trim()
    if (!rel) {
      rejected.push({ path: rel, reason: '空路径' })
      continue
    }
    const abs = path.resolve(cwd, rel)
    if (!abs.startsWith(path.resolve(cwd) + path.sep)) {
      rejected.push({ path: rel, reason: '越出项目根目录' })
      continue
    }
    const PROTECTED = ['worklog/run.mjs', 'worklog/selftest.mjs', 'worklog/INDEX.md', 'worklog/README.md']
    if (protectedPaths.includes(rel)) {
      rejected.push({ path: rel, reason: '这是验收判据文件（冻结），改它就等于改考卷' })
      continue
    }
    if (
      PROTECTED.includes(rel) ||
      rel.startsWith('worklog/tasks/') ||
      rel.startsWith('worklog/lib/') ||
      rel.startsWith('.git/') ||
      rel.includes('/.git/')
    ) {
      rejected.push({ path: rel, reason: '台账/内核代码受保护，工程师不得改' })
      continue
    }
    if (typeof file.content !== 'string') {
      rejected.push({ path: rel, reason: 'content 不是字符串' })
      continue
    }
    mkdirSync(path.dirname(abs), { recursive: true })
    const existed = existsSync(abs)
    let backup = null
    if (existed) {
      backup = `${abs}.bak-${stamp}`
      copyFileSync(abs, backup)
    }
    writeFileSync(abs, file.content)
    applied.push({
      path: rel,
      bytes: file.content.length,
      backup: backup ? path.relative(cwd, backup) : null,
      created: !existed,
    })
  }
  return { applied, rejected }
}

/**
 * 回滚一轮修改：有备份的还原备份，新建的删掉。
 * @param {Array<{path:string, backup:string|null, created?:boolean}>} entries applyFiles 的 applied
 */
export function rollback(entries, { cwd = process.cwd() } = {}) {
  const done = []
  const failed = []
  for (const e of entries ?? []) {
    const abs = path.resolve(cwd, e.path)
    try {
      if (e.backup) {
        copyFileSync(path.resolve(cwd, e.backup), abs)
        done.push({ path: e.path, action: 'restored' })
      } else if (e.created) {
        rmSync(abs, { force: true })
        done.push({ path: e.path, action: 'removed' })
      } else {
        done.push({ path: e.path, action: 'skipped' })
      }
    } catch (error) {
      failed.push({ path: e.path, error: error.message })
    }
  }
  return { done, failed }
}
