/**
 * 证据新鲜度：把“测试通过”绑定到当时的代码/工作区内容。
 *
 * 只做内容指纹，不依赖 git（隔离目录、未初始化仓库也能用）。台账自身、依赖目录、
 * 其他任务的 worktree 与运行产物不参与，避免“写一条证据就把自己变旧”。
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const SKIP_DIRS = new Set(['.git', 'node_modules', '.codex-home', '.worktrees', '.worklog', '.ledger'])
const SKIP_FILES = new Set(['.worklog-switch.json'])
const SKIP_PREFIXES = [
  'worklog/tasks/',
  'worklog/costs.jsonl',
  'worklog/memory.json',
  'worklog/MEMORY.md',
  'worklog/shots/',
  'worklog/board.html',
  'worklog/INDEX.md',
  'worklog/bench/.run/',
  'worklog/bench/.gold/',
  'worklog/bench/last-run.json',
  'worklog/bench/last-baseline.json',
]

function skipped(rel) {
  const p = rel.split(sep).join('/')
  if (SKIP_FILES.has(p)) return true
  return SKIP_PREFIXES.some((prefix) => p === prefix.slice(0, -1) || p.startsWith(prefix))
}

/** 计算工作区内容指纹（相对路径 + 文件内容；忽略不影响交付内容的工作流状态）。 */
export function fingerprintWorkspace(cwd = process.cwd()) {
  const root = join(cwd)
  if (!existsSync(root)) throw new Error(`工作区不存在：${root}`)
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(dir, entry.name)
      const rel = relative(root, abs) || entry.name
      if (skipped(rel)) continue
      const st = lstatSync(abs)
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        walk(abs)
      } else if (st.isFile()) {
        files.push([rel.split(sep).join('/'), 'file', createHash('sha256').update(readFileSync(abs)).digest('hex')])
      } else if (st.isSymbolicLink()) {
        files.push([rel.split(sep).join('/'), 'link', createHash('sha256').update(readlinkSync(abs)).digest('hex')])
      }
    }
  }
  walk(root)
  const h = createHash('sha256')
  for (const [rel, kind, digest] of files) h.update(`${kind}\0${rel}\0${digest}\n`)
  return { hash: h.digest('hex'), files: files.length, at: new Date().toISOString() }
}

/** 新旧指纹 + 最后一份“通过且已绑定”的证据是否仍匹配。 */
export function checkFreshness(lastGood, cwd) {
  const now = fingerprintWorkspace(cwd)
  if (!lastGood || !lastGood.hash) {
    return { ok: false, stale: true, reason: '没有绑定工作区指纹的通过证据；先运行 run.mjs exec 或 run.mjs evidence', current: now.hash, files: now.files, at: null }
  }
  if (lastGood.hash !== now.hash) {
    return { ok: false, stale: true, reason: '工作区在最后一次通过证据之后发生改动，旧证据已过期；请重新执行验收', recorded: lastGood.hash, current: now.hash, files: now.files, at: lastGood.at }
  }
  return { ok: true, stale: false, hash: now.hash, files: now.files, at: lastGood.at, source: lastGood.source }
}
