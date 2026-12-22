/**
 * Git 隔离交付层（v1.4.0）：
 *   - 一个任务一个分支 + 一个独立 worktree（.worktrees/<id>）
 *   - 台账仍写在原工作区，代码与测试在任务 worktree 里跑
 *   - pr 只生成草稿，不 commit、不 push、不合并、不删分支
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { WORKLOG, appendRecord, clearMeta, currentState, evidenceSummary, readState, readTask, setMeta } from './ledger.mjs'
import { checkFreshness } from './freshness.mjs'

function git(cwd, args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 })
  if (r.error) throw new Error(`git 启动失败：${r.error.message}`)
  if (r.status !== 0 && !allowFail) throw new Error(String(r.stderr || r.stdout || `git ${args[0]} 失败`).trim())
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status }
}

export function repoRoot(cwd = process.cwd()) {
  const r = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true })
  return r.ok ? r.stdout.trim() : null
}

/** 任务的工作区：指定了 worktree 就用它，否则沿用调用方 cwd（旧任务兼容）。 */
export function taskWorkspace(id, { cwd = process.cwd() } = {}) {
  const raw = readTask(id).meta.工作区
  if (!raw || raw === 'default') return cwd
  if (isAbsolute(raw)) return raw
  const root = repoRoot(cwd)
  if (!root) throw new Error(`任务 ${id} 指向 worktree ${raw}，但当前目录不在 git 仓库：${cwd}`)
  return resolve(root, raw)
}

/** 为任务创建独立 worktree。重复调用是幂等的。 */
export function createTaskWorktree(id, { cwd = process.cwd(), base = 'HEAD' } = {}) {
  readTask(id)
  const root = repoRoot(cwd)
  if (!root) throw new Error('worktree create 需要在 git 仓库内运行')
  const existing = readTask(id).meta.工作区
  if (existing && existing !== 'default') {
    const abs = taskWorkspace(id, { cwd: root })
    if (existsSync(abs)) return { ok: true, id, existed: true, branch: readTask(id).meta.分支, path: abs, workspace: existing }
    throw new Error(`任务 ${id} 已登记工作区 ${existing}，但目录不存在；请人工核对后清理元数据`)
  }
  const branch = `worklog/${id}`
  const rel = `.worktrees/${id}`
  const abs = join(root, rel)
  if (git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true }).ok) throw new Error(`分支 ${branch} 已存在；请换任务或先人工处理`)
  mkdirSync(join(root, '.worktrees'), { recursive: true })
  git(root, ['worktree', 'add', '-b', branch, abs, base])
  setMeta(id, '工作区', rel)
  setMeta(id, '分支', branch)
  appendRecord(id, `WORKTREE 创建：branch=${branch} base=${base} path=${rel}`)
  return { ok: true, id, existed: false, branch, base, path: abs, workspace: rel, head: git(abs, ['rev-parse', '--short', 'HEAD']).stdout.trim() }
}

/** 查看任务的 worktree 状态；不改任何东西。 */
export function worktreeStatus(id, { cwd = process.cwd() } = {}) {
  const doc = readTask(id)
  const raw = doc.meta.工作区
  if (!raw || raw === 'default') return { id, isolated: false, path: null, branch: null, dirty: false }
  let abs
  try {
    abs = taskWorkspace(id, { cwd })
  } catch (error) {
    return { id, isolated: true, path: raw, branch: doc.meta.分支 ?? null, ready: false, error: error.message }
  }
  if (!existsSync(abs)) return { id, isolated: true, path: raw, branch: doc.meta.分支 ?? null, ready: false }
  const dirty = git(abs, ['status', '--porcelain'], { allowFail: true }).stdout.trim().length > 0
  const branch = git(abs, ['branch', '--show-current'], { allowFail: true }).stdout.trim()
  return { id, isolated: true, path: raw, abs, branch, ready: true, dirty, head: git(abs, ['rev-parse', '--short', 'HEAD'], { allowFail: true }).stdout.trim() }
}

/** 移除任务 worktree，但保留分支与台账历史；有未提交改动时默认拒绝。 */
export function removeTaskWorktree(id, { cwd = process.cwd(), force = false } = {}) {
  const doc = readTask(id)
  const raw = doc.meta.工作区
  if (!raw || raw === 'default') throw new Error(`任务 ${id} 没有绑定 worktree`)
  const root = repoRoot(cwd)
  if (!root) throw new Error('worktree remove 需要在 git 仓库内运行')
  const abs = resolve(root, raw)
  const allowed = join(root, '.worktrees') + sep
  if (!abs.startsWith(allowed)) throw new Error(`拒绝移除：${raw} 不在 ${join(root, '.worktrees')} 下`)
  if (!existsSync(abs)) {
    clearMeta(id, '工作区')
    clearMeta(id, '分支')
    appendRecord(id, `WORKTREE 清理：目录 ${raw} 已不存在，仅清除元数据`)
    return { ok: true, id, removed: false, branchPreserved: doc.meta.分支 ?? null }
  }
  git(root, ['worktree', 'remove', ...(force ? ['--force'] : []), abs])
  clearMeta(id, '工作区')
  clearMeta(id, '分支')
  appendRecord(id, `WORKTREE 移除：path=${raw} branch=${doc.meta.分支 ?? '未知'}（分支保留，不自动删）`)
  return { ok: true, id, removed: true, branchPreserved: doc.meta.分支 ?? null }
}

/**
 * 从台账 + git 现状渲染 PR 草稿。只读 git；唯一写入是 worklog/tasks/<id>.PR.md。
 * 不创建 commit、不 push、不合并，也不声称已经执行这些动作。
 */
export function buildPrDraft(id, { cwd = process.cwd(), base = 'main', outFile } = {}) {
  const doc = readTask(id)
  const ws = taskWorkspace(id, { cwd })
  const root = repoRoot(ws)
  if (!root) throw new Error('PR 草稿需要任务工作区属于 git 仓库')
  const branch = git(ws, ['branch', '--show-current'], { allowFail: true }).stdout.trim() || '(detached HEAD)'
  const baseOk = git(ws, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { allowFail: true }).ok
  if (!baseOk) throw new Error(`基线 ${base} 不存在；用 --base 指定正确分支或提交`)
  const mergeBase = git(ws, ['merge-base', base, 'HEAD'], { allowFail: true }).stdout.trim()
  const diffRef = mergeBase || base
  const names = git(ws, ['diff', '--name-status', diffRef], { allowFail: true }).stdout.trim()
  const stat = git(ws, ['diff', '--stat', diffRef], { allowFail: true }).stdout.trim()
  const porcelain = git(ws, ['status', '--porcelain=v1', '--untracked-files=all'], { allowFail: true }).stdout.split('\n').filter(Boolean)
  const untracked = porcelain.filter((l) => l.startsWith('??')).map((l) => l.slice(3))
  const commits = git(ws, ['log', '--oneline', `${diffRef}..HEAD`], { allowFail: true }).stdout.trim()
  const ev = evidenceSummary(id)
  const evLines = (doc.sections.证据 ?? []).filter((l) => /\| exit=-?\d+ \| (PASS|FAIL)$/.test(l.trim())).slice(-12)
  const req = String(doc.meta.需求 ?? '').replace(/\r?\n/g, ' ').slice(0, 160)
  const risks = []
  if (porcelain.some((l) => !l.startsWith('??'))) risks.push('工作区有未提交改动；当前 diff 可能包含它们，提交 PR 前需拆分/提交。')
  if (untracked.length) risks.push(`有 ${untracked.length} 个未跟踪文件；先确认是否需要提交，再决定是否加入版控。`)
  if (ev.fail > 0) risks.push(`台账还有 ${ev.fail} 条历史 FAIL 证据；请确认都已修复并通过最新一轮验收。`)
  const fresh = checkFreshness(readState(id).lastGood, ws)
  if (!fresh.ok) risks.push(`工作区与最后一次通过的证据不一致（${fresh.reason}）。下面的 How tested 可能来自旧版本；提交审查前请重新验收。`)
  if (!risks.length) risks.push('合并前由人复核接口兼容、数据迁移与回滚路径；本工具不自动 push/merge。')
  const changed = []
  if (commits) changed.push('已提交：', '```', commits, '```', '')
  changed.push('相对基线的差异（含尚未提交的已跟踪改动）：', '', names ? '```\n' + names + '\n```' : '_无已跟踪差异_', '')
  if (stat) changed.push('```', stat, '```', '')
  if (untracked.length) changed.push('未跟踪文件（尚未进入 git diff）：', ...untracked.map((p) => `- \`${p}\``), '')
  const body = [
    `# ${req || id}`,
    '',
    `任务：\`${id}\`　分支：\`${branch}\`　基线：\`${base}\`　状态：\`${currentState(id)}\``,
    '',
    '## What（改了什么）',
    '',
    ...(changed.length ? changed : ['_暂无改动_']),
    '## Why（为什么改）',
    '',
    req || '见台账需求。',
    '',
    '## How tested（怎么验证）',
    '',
    `- 证据汇总：${ev.pass} PASS / ${ev.fail} FAIL（共 ${ev.total} 条）`,
    ...evLines.map((l) => `- ${l.trim().replace(/^-\s*/, '')}`),
    '',
    '> 详细命令与输出见 worklog 台账；若代码在上次通过后有改动，应重新执行验收。',
    '',
    '## Risks / Notes（风险与注意点）',
    '',
    ...risks.map((r) => `- ${r}`),
    '- 这是 PR 草稿：未自动 commit、push 或合并；对外发布前先跑 `node worklog/run.mjs audit`。',
    '',
  ].join('\n')
  const out = resolve(outFile ?? join(WORKLOG, 'tasks', `${id}.PR.md`))
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, body)
  appendRecord(id, `PR 草稿生成：branch=${branch} base=${base} changed=${names ? names.split('\n').length : 0}+untracked${untracked.length}（未 push）`)
  return { ok: true, id, path: out, branch, base, workspace: ws, changed: names ? names.split('\n') : [], untracked, commits: commits ? commits.split('\n') : [], evidence: ev, dirty: porcelain.length > 0 }
}
