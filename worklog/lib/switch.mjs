// 工作流总开关。
//
// 为什么要文件级、而不是一个配置项：DSH 每次请求前只加载项目根的 `AGENTS.md`。
// 想"真的关掉"，唯一可靠的办法就是这个文件在不在那儿——配置里写 enabled:false 只是
// 给自己的心理安慰，模型照样读得到规则。所以 off = 把 AGENTS.md 改名成 AGENTS.md.off，
// on = 改回来。两边都只做改名，绝不删内容（那是你写的东西）。
import { existsSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import path from 'node:path'

export const SWITCH_STATE = '.worklog-switch.json'

export function projectRoot(worklogRoot) {
  return path.resolve(worklogRoot, '..')
}

export function workflowStatus(worklogRoot) {
  const root = projectRoot(worklogRoot)
  const onPath = path.join(root, 'AGENTS.md')
  const offPath = path.join(root, 'AGENTS.md.off')
  const statePath = path.join(root, SWITCH_STATE)
  let state = null
  if (existsSync(statePath)) {
    try {
      state = JSON.parse(readFileSync(statePath, 'utf8'))
    } catch {
      state = null
    }
  }
  return {
    enabled: existsSync(onPath),
    // 两边都不存在 = 文件丢了，比"关了"严重，要单独说
    missing: !existsSync(onPath) && !existsSync(offPath),
    onPath,
    offPath,
    lastChange: state,
  }
}

export function setWorkflow(worklogRoot, enabled, note = '') {
  const root = projectRoot(worklogRoot)
  const onPath = path.join(root, 'AGENTS.md')
  const offPath = path.join(root, 'AGENTS.md.off')
  const statePath = path.join(root, SWITCH_STATE)

  if (enabled) {
    if (existsSync(onPath)) return { changed: false, enabled: true, reason: '本来就在开' }
    if (!existsSync(offPath)) return { changed: false, enabled: false, reason: 'AGENTS.md 和 AGENTS.md.off 都不在，没有可恢复的规则文件' }
    renameSync(offPath, onPath)
  } else {
    if (existsSync(offPath) && !existsSync(onPath)) return { changed: false, enabled: false, reason: '本来就在关' }
    if (!existsSync(onPath)) return { changed: false, enabled: true, reason: '找不到 AGENTS.md' }
    renameSync(onPath, offPath)
  }

  const record = { enabled, at: new Date().toISOString(), note }
  writeFileSync(statePath, `${JSON.stringify(record, null, 2)}\n`)
  return { changed: true, enabled, ...record }
}

/** 只读体检：开关状态 + 台账还在不在，用来回答"现在到底算不算在跑"。 */
export function switchReport(worklogRoot) {
  const st = workflowStatus(worklogRoot)
  const root = projectRoot(worklogRoot)
  const tasksDir = path.join(worklogRoot, 'tasks')
  const n = existsSync(tasksDir) ? readFileSync(path.join(root, 'worklog', 'INDEX.md'), 'utf8').split('\n').filter((l) => l.startsWith('| T-')).length : 0
  return {
    ...st,
    ledgerTasks: n,
    // 关掉的是"我是否被规则约束"，不是"台账和面板能不能用"
    stillWorks: ['台账仍在 worklog/tasks/', '面板 node worklog/run.mjs board 仍可用', '已有的任务不会被删'],
  }
}

export function clearSwitchState(worklogRoot) {
  const p = path.join(projectRoot(worklogRoot), SWITCH_STATE)
  if (existsSync(p)) unlinkSync(p)
  return { ok: true }
}
