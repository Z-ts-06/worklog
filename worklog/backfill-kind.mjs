/**
 * 一次性回填：给存量台账补 `类型`（real/probe）与 `归因`（七选一）。
 *
 * 判据来源 = 每条任务自己的「记录」末条结论，不是按需求文本猜。
 * 记录里出现"作废/演示/不计入质量统计/误建"→ probe；真失败按末条原因归因。
 *
 * 幂等：已有 `类型` 的条目跳过。用法：node worklog/backfill-kind.mjs [--dry]
 */
import { listTasks, readTask, writeTask } from './lib/ledger.mjs'

const DRY = process.argv.includes('--dry')

// id → [类型, 归因|null, 依据]
const TABLE = {
  // 真实需求，已完成
  'T-20261130-153204-5hy': ['real', null, '喝水工具真交付'],
  'T-20261130-153204-cj4': ['real', null, 'direct 算术'],
  'T-20261130-153204-lzh': ['real', null, '删文件等审批（真需求）'],
  'T-20261130-153916-hia': ['real', null, '求和工具真交付'],
  'T-20261130-154005-b3i': ['real', null, '求和工具真交付'],
  'T-20261130-154324-qsy': ['real', null, '清缓存真需求'],
  'T-20261130-154946-muw': ['real', null, '求平均值真交付'],
  'T-20261130-155018-rs4': ['real', null, '求平均值真交付'],
  'T-20261130-155628-p47': ['real', null, 'direct 算术'],
  'T-20261130-155628-wdh': ['real', null, 'direct 算术'],
  'T-20261130-155644-kj4': ['real', null, 'direct 算术'],
  'T-20261130-155651-m4n': ['real', null, '记账工具等审批'],
  'T-20261130-155723-1f6': ['real', null, '喝水工具等审批'],
  'T-20261130-155723-63j': ['real', null, '步数工具等审批'],
  'T-20261130-160948-xmw': ['real', null, 'codex 工程师版真交付'],
  'T-20261130-161215-zl9': ['real', null, '后端路由真交付'],
  'T-20261130-161219-plc': ['real', null, '后端路由真交付'],
  'T-20261130-161241-rhy': ['real', null, '后端路由真交付'],
  'T-20261130-161306-jj8': ['real', null, '后端路由真交付'],
  'T-20261130-161725-hss': ['real', null, 'auto 首轮真交付'],
  'T-20261130-162127-1hw': ['real', null, '额度受限改派真交付'],
  'T-20261130-162655-ixg': ['real', null, 'codex:ds 端到端真交付'],
  'T-20261130-162736-ljv': ['real', null, '冷却期跳过方舟真交付'],
  'T-20261130-162824-vp1': ['real', null, '全链路复核真交付'],
  'T-20261201-202115-31c': ['real', null, 'lite 全链路真交付'],
  'T-20261201-202221-alu': ['real', null, 'lite 冒烟'],
  'T-20261201-204144-hqx': ['real', null, 'codex:ds 真工人验证'],
  'T-20261201-204841-ycm': ['real', null, '奶茶工具真交付'],
  'T-20261201-205510-6jz': ['real', null, '立基准尺（真需求）'],
  'T-20261201-205757-e3g': ['real', null, '补冒烟测试真交付'],

  // 探针：记录里明写作废/演示/不计入统计/误建
  'T-20261130-153702-ujn': ['probe', null, '分流修正前误建的空任务，作废'],
  'T-20261130-154327-60w': ['probe', null, '硬拒命令演示，作废'],
  'T-20261130-154333-5t9': ['probe', null, 'timeoutMs 超时演示'],
  'T-20261130-154410-5rc': ['probe', null, '并发锁测试'],
  'T-20261130-154421-w32': ['probe', null, '回滚演示，作废'],
  'T-20261130-160708-pss': ['probe', null, '自动化实测中途终止，不计入质量统计'],
  'T-20261130-160712-cpy': ['probe', null, '自动化实测中途终止，不计入质量统计'],
  'T-20261130-160752-xif': ['probe', null, '自动化实测中途终止，不计入质量统计'],
  'T-20261130-161654-9zi': ['probe', null, '自动化实测中途终止，不计入质量统计'],
  'T-20261130-161658-3q6': ['probe', null, '自动化实测中途终止，不计入质量统计'],
  'T-20261130-161925-8hu': ['probe', null, '自动化实测中途终止，不计入质量统计'],

  // 真实失败：按末条原因归因
  'T-20261130-153711-zdg': ['real', 'executor', '同类失败连续 3 次，修复策略无效'],
  'T-20261130-153818-n5h': ['real', 'executor', '工程师篡改验收脚本 → 假通过被拦截'],
  'T-20261130-161736-mrd': ['real', 'quota', 'Ark 429 SetLimitExceeded'],
  'T-20261130-162608-19q': ['real', 'executor', '同类失败连续 3 次，策略无效'],
  'T-20261130-202922-oh1': ['real', 'quota', '方舟 lite ModelNotOpen'],
  'T-20261201-203254-k7v': ['real', 'executor', '同类失败连续 3 次，策略无效'],
}

const rows = listTasks()
let done = 0
let skip = 0
const unknown = []
for (const t of rows) {
  const hit = TABLE[t.id]
  if (!hit) {
    unknown.push(`${t.id} :: ${(t.需求 || '').slice(0, 30)} :: ${t.当前}`)
    skip += 1
    continue
  }
  const [kind, cause, why] = hit
  const doc = readTask(t.id)
  if (doc.meta.类型) {
    skip += 1
    continue
  }
  doc.meta.类型 = kind
  if (cause) doc.meta.归因 = cause
  doc.sections.记录.push(`- [回填] 类型=${kind}${cause ? ` 归因=${cause}` : ''}｜依据：${why}`)
  if (!DRY) writeTask(t.id, doc)
  done += 1
}

console.log(`${DRY ? '[dry-run] ' : ''}回填 ${done} 条，跳过 ${skip} 条`)
if (unknown.length) {
  console.log(`\n未在映射表里的 ${unknown.length} 条（需人工判定）：`)
  for (const u of unknown) console.log('  ' + u)
}
