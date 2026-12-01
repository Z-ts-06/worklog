/**
 * 中文看板（阶段 5）—— 把台账/证据/成本/经验渲染成一个静态 HTML。
 * 零依赖、离线、双击就能看。不做交互，只做"一眼看清现在什么情况"。
 */
import { readdirSync } from 'node:fs'
import { summarize } from './cost.mjs'
import { loadMemory } from './memory.mjs'

const STATE_COLOR = {
  PENDING: '#6b7280', ANALYZING: '#2563eb', PLANNING: '#2563eb', RUNNING: '#0891b2',
  REVIEWING: '#7c3aed', REPAIRING: '#d97706', COMPLETED: '#059669', FAILED: '#dc2626',
  WAITING_APPROVAL: '#b45309',
}

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

export function renderBoard({ tasks, readTask, evidenceSummary, speedStats }) {
  const cost = summarize()
  const mem = loadMemory()
  const counts = tasks.reduce((a, t) => ({ ...a, [t.当前]: (a[t.当前] ?? 0) + 1 }), {})
  const stats = speedStats()

  const rows = tasks
    .map((t) => {
      const doc = readTask(t.id)
      const ev = evidenceSummary(t.id)
      // 计划段是 markdown 代码块，按 "cmd" 出现次数数步子（以前直接数行数，一个 1 步计划会显示 8）
      const planText = Array.isArray(doc.sections['计划']) ? doc.sections['计划'].join('\n') : String(doc.sections['计划'] ?? '')
      const plan = (planText.match(/"cmd"/g) ?? []).length
      return `<tr>
        <td><span class="tag" style="background:${STATE_COLOR[t.当前] ?? '#666'}">${esc(t.当前)}</span></td>
        <td class="mono">${esc(t.id)}</td>
        <td>${esc(t.需求)}</td>
        <td>${esc(t.优先级 ?? 'P2')}</td>
        <td>${esc(t.模式)}</td>
        <td>${esc(t.风险)}</td>
        <td class="num">${ev.pass}<span class="muted">/${ev.fail}</span></td>
        <td class="num">${plan}</td>
      </tr>`
    })
    .join('\n')

  const expRows = mem.entries
    .map((e) => `<tr><td class="mono">${esc(e.id)}</td><td>${esc(e.symptom)}</td><td>${esc(e.fix)}</td><td class="num">${e.hits ?? 0}</td></tr>`)
    .join('\n')

  const statRows = stats
    .map((s) => `<tr><td>${esc(s.key)}</td><td class="num">${s.runs}</td><td class="num">${s.firstAttempts} → ${s.laterAvgAttempts}</td><td class="num">${s.firstElapsedMs} → ${s.laterAvgElapsedMs} ms</td><td>${s.improved ? '✅ 变快' : '—'}</td></tr>`)
    .join('\n')

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>多 Agent 工作看板</title>
<style>
  :root { color-scheme: light dark }
  body { font: 15px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; margin: 32px auto; max-width: 1080px; padding: 0 20px; }
  h1 { font-size: 24px; margin: 0 0 4px } h2 { font-size: 18px; margin: 32px 0 8px }
  .sub { color: #6b7280; font-size: 13px; margin-bottom: 24px }
  .cards { display: flex; gap: 12px; flex-wrap: wrap }
  .card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px 16px; min-width: 120px }
  .card b { display: block; font-size: 22px }
  .card span { color: #6b7280; font-size: 12px }
  table { width: 100%; border-collapse: collapse; font-size: 13px }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #eee; vertical-align: top }
  th { color: #6b7280; font-weight: 600; font-size: 12px }
  .tag { color: #fff; padding: 2px 8px; border-radius: 999px; font-size: 11px; white-space: nowrap }
  .mono { font-family: ui-monospace, Menlo, monospace; font-size: 12px; color: #374151 }
  .num { text-align: right; font-variant-numeric: tabular-nums }
  .muted { color: #9ca3af }
  @media (prefers-color-scheme: dark) {
    body { background: #0b0f14; color: #e5e7eb }
    .card, table { border-color: #1f2937 } th, td { border-color: #1f2937 }
    .mono { color: #9ca3af }
  }
</style></head><body>
<h1>多 Agent 工作看板</h1>
<div class="sub">生成时间 ${new Date().toLocaleString('zh-CN')}　｜　任务 ${tasks.length} 条　｜　经验 ${mem.entries.length} 条　｜　模型调用 ${cost.calls} 次、${cost.totalTokens.toLocaleString()} tokens</div>

<div class="cards">
  <div class="card"><b>${counts.COMPLETED ?? 0}</b><span>已完成</span></div>
  <div class="card"><b>${counts.RUNNING ?? 0}</b><span>执行中</span></div>
  <div class="card"><b>${counts.FAILED ?? 0}</b><span>失败</span></div>
  <div class="card"><b>${counts.WAITING_APPROVAL ?? 0}</b><span>等你确认</span></div>
  <div class="card"><b>${cost.totalTokens.toLocaleString()}</b><span>tokens 累计</span></div>
  <div class="card"><b>${cost.priced ? '¥' + cost.estimatedCostYuan : '未定价'}</b><span>${cost.priced ? '估算花费' : '设置 COST_PRICE_IN/OUT 显示金额'}</span></div>
</div>

<h2>任务台账</h2>
<table><thead><tr><th>状态</th><th>任务号</th><th>需求</th><th>优先级</th><th>模式</th><th>风险</th><th class="num">证据 过/败</th><th class="num">计划步数</th></tr></thead>
<tbody>${rows || '<tr><td colspan="8" class="muted">还没有任务</td></tr>'}</tbody></table>

<h2>经验库（${mem.entries.length} 条）</h2>
<table><thead><tr><th>编号</th><th>症状</th><th>对策</th><th class="num">用上</th></tr></thead>
<tbody>${expRows || '<tr><td colspan="4" class="muted">还没有经验</td></tr>'}</tbody></table>

<h2>同类任务速度</h2>
<table><thead><tr><th>任务</th><th class="num">次数</th><th class="num">轮数 首次→之后</th><th class="num">耗时 首次→之后</th><th>结论</th></tr></thead>
<tbody>${statRows || '<tr><td colspan="5" class="muted">还没有同类任务跑过两次以上</td></tr>'}</tbody></table>

<h2>模型调用分布</h2>
<table><thead><tr><th>角色</th><th class="num">调用</th><th class="num">输入 tokens</th><th class="num">输出 tokens</th><th class="num">思考 tokens</th><th class="num">平均耗时</th></tr></thead>
<tbody>${cost.byRole.map((r) => `<tr><td>${esc(r.key)}</td><td class="num">${r.calls}</td><td class="num">${r.promptTokens.toLocaleString()}</td><td class="num">${r.completionTokens.toLocaleString()}</td><td class="num">${r.reasoningTokens.toLocaleString()}</td><td class="num">${Math.round(r.elapsedMs / Math.max(1, r.calls))} ms</td></tr>`).join('') || '<tr><td colspan="6" class="muted">还没有调用记录</td></tr>'}</tbody></table>
</body></html>`
}
