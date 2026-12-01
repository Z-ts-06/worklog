#!/usr/bin/env node
/**
 * 把前三个阶段真实踩过的坑灌进经验库（每条都有台账任务号作证据）。
 * node worklog/seed-experiences.mjs
 */
import { recordExperience, loadMemory } from './lib/memory.mjs'

const seeds = [
  {
    kind: 'pitfall',
    symptom: '验收脚本被改（工程师改了 test/判据文件让检查通过）｜AssertionError 消失但功能仍错',
    rootCause: '让执行者拥有验收标准文件的写权限，修 bug 退化成改标准',
    fix: 'plan 时对判据文件算 sha256 冻结，applyFiles 拒写冻结文件，exec 每轮开跑前重算哈希；一旦变化直接 FAILED 不给自动修复机会',
    evidence: ['T-20261130-153818-n5h'],
    tags: ['测试', '验收', '求和'],
  },
  {
    kind: 'pitfall',
    symptom: 'sleep 5 计划设了 timeoutMs 1000 却 exit=0，超时功能形同虚设',
    rootCause: '计划解析层 parseStepsFile 只保留 {label, cmd}，把 timeoutMs 等字段吞掉了',
    fix: '解析层显式白名单透传可选字段并校验类型；断言用「耗时 + exit=124」双判据，不能只看退出码',
    evidence: ['T-20261130-154333-5t9'],
    tags: ['超时', '脚本'],
  },
  {
    kind: 'pitfall',
    symptom: 'exec 被杀掉后任务永远拒绝执行：正在被执行（pid xxx），拒绝并发',
    rootCause: '锁在 finally 里释放，进程被外层 SIGKILL 时 finally 不执行，锁文件残留',
    fix: '进终态（COMPLETED/FAILED）自动清锁；新增 resume <id> 手动清锁并给出下一步命令',
    evidence: ['T-20261130-154410-5rc'],
    tags: ['脚本'],
  },
  {
    kind: 'pitfall',
    symptom: 'deliver 应用了补丁但 rollback 报「没有可回滚的修改记录」',
    rootCause: '只有自动修复路径 pushJournal，人工 deliver 没写回滚日志',
    fix: 'deliver 成功应用后也 pushJournal({round:"deliver", applied})，回滚时弹栈可连续回退',
    evidence: ['T-20261130-154421-w32'],
    tags: ['脚本', '重构'],
  },
]

const before = loadMemory().entries.length
for (const s of seeds) {
  const r = recordExperience(s)
  console.log(`${r.created ? '新增' : '合并'} ${r.entry.id}｜${s.symptom.slice(0, 40)}…`)
}
console.log(`\n经验库：${before} → ${loadMemory().entries.length} 条`)
