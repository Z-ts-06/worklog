/**
 * 权限分级与命令级闸门（阶段 3）
 *
 * 阶段 1/2 的闸门只看"用户原话"里的风险词，管不住"计划里悄悄塞进来的命令"。
 * 这一层把闸门下沉到命令：每条准备执行的命令先分级，再决定 放行 / 要人批 / 硬拒。
 *
 * 三级：
 *   read   只读（查看、搜索、跑测试）→ 放行
 *   write  工作区内写（建文件、跑构建、git 本地提交）→ 放行，但留痕
 *   danger 系统级 / 外发 / 花钱 / 删改关键 → 必须人工确认；其中少数直接硬拒
 */

/** 硬拒：无论在什么状态下都不执行（不是"要审批"，是"不干"）。 */
export const HARD_DENY = [
  { id: 'sudo', re: /\bsudo\b/, why: '提权命令' },
  { id: 'rm-rf-root', re: /\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rf][a-zA-Z]*\s+(\/|~|\$HOME)(\s|$)/, why: '删根目录/家目录' },
  { id: 'mkfs', re: /\bmkfs(\.|\s)/, why: '格式化磁盘' },
  { id: 'dd-device', re: /\bdd\s+if=.*\bof=\/dev\//, why: '直接写块设备' },
  { id: 'pipe-to-shell', re: /(curl|wget)[^|]*\|\s*(sudo\s+)?(ba)?sh/, why: '把网络内容直接交给 shell 执行' },
  { id: 'fork-bomb', re: /:\(\)\s*\{.*\};\s*:/, why: 'fork 炸弹' },
  { id: 'shutdown', re: /\b(shutdown|reboot|halt|poweroff)\b/, why: '关机/重启' },
  { id: 'firewall-off', re: /\b(networksetup\s+-setwebproxystate|pfctl\s+-d|spctl\s+--master-disable)\b/, why: '改系统安全/网络开关' },
]

/** 需要人工确认的高危模式。 */
export const NEEDS_APPROVAL = [
  { id: 'delete', re: /\b(rm|rmdir|unlink|trash)\b/, why: '删除文件' },
  { id: 'move-overwrite', re: /\b(mv|cp)\b[^|;]*\s(\/|~\/)/, why: '移动/覆盖工作区外文件' },
  { id: 'system-config', re: /\b(launchctl|defaults\s+write|systemsetup|chflags|chown|chmod\s+[0-7]*7{2,})\b/, why: '改系统/权限配置' },
  { id: 'external-send', re: /\b(curl\s+[^|]*-X\s*(POST|PUT|DELETE)|curl[^|]*--data|wget[^|]*--post-data|scp\s|rsync\s+[^|]*@|osascript[^|]*Messages|mail\s+-s)\b/i, why: '对外发送数据' },
  { id: 'secret-access', re: /(\.credentials\.yaml|\.env\b|id_rsa|\.ssh\/|security\s+find-generic-password|keychain)/, why: '触碰密钥/凭据' },
  { id: 'money', re: /\b(npm\s+publish|vercel\s+deploy|aws\s+.*create|gcloud\s+.*create|stripe\s)/, why: '可能产生费用' },
  { id: 'git-history', re: /\bgit\s+(push\s+.*--force|reset\s+--hard|filter-branch|rebase\s+-i)\b/, why: '改写版本历史' },
  { id: 'publish-expose', re: /\b(npm\s+publish|ngrok|localtunnel|serve\s+-l\s+tcp|python3?\s+-m\s+http\.server\s+.*0\.0\.0\.0)/, why: '对外暴露服务' },
  { id: 'long-running', re: /\b(nohup|pm2\s+start|systemctl\s+start|launchctl\s+load)\b/, why: '常驻进程' },
]

/** 只读/安全前缀（用于降低误报：明确无害的命令直接放行）。 */
const READ_SAFE = /^\s*(ls|cat|head|tail|wc|grep|rg|find|file|stat|du|df|pwd|echo|node\s+-e|node\s+--version|which|type|date|env\s*\|\s*sort)\b/
const WRITE_SAFE = /^\s*(node|npm\s+(run|test|ci|install)|pnpm|yarn|python3?|pytest|make|cargo|go|git\s+(status|diff|log|add|commit|show|branch|stash)|mkdir|touch|cp\s+[^/]*[^/]\s+\.\/)\b/

/**
 * 给一条命令分级。
 * @returns {{level:'read'|'write'|'danger', verdict:'allow'|'approve'|'deny', hits:Array<{id,why}>, reasons:string[]}}
 */
export function classifyCommand(cmd) {
  const text = String(cmd ?? '')
  const denied = HARD_DENY.filter((r) => r.re.test(text))
  if (denied.length > 0) {
    return { level: 'danger', verdict: 'deny', hits: denied.map(({ id, why }) => ({ id, why })), reasons: denied.map((d) => d.why) }
  }
  const needs = NEEDS_APPROVAL.filter((r) => r.re.test(text))
  if (needs.length > 0) {
    return { level: 'danger', verdict: 'approve', hits: needs.map(({ id, why }) => ({ id, why })), reasons: needs.map((d) => d.why) }
  }
  if (READ_SAFE.test(text)) return { level: 'read', verdict: 'allow', hits: [], reasons: ['只读命令'] }
  if (WRITE_SAFE.test(text)) return { level: 'write', verdict: 'allow', hits: [], reasons: ['工作区内写入/构建'] }
  return { level: 'write', verdict: 'allow', hits: [], reasons: ['未命中高危模式，按工作区写入放行'] }
}

/** 扫整份计划：任何一步 deny → 整份拒绝；有 approve → 需要授权。 */
export function scanPlan(steps) {
  const results = (steps ?? []).map((s) => ({ label: s.label, cmd: s.cmd, ...classifyCommand(s.cmd) }))
  const denied = results.filter((r) => r.verdict === 'deny')
  const needsApproval = results.filter((r) => r.verdict === 'approve')
  return {
    ok: denied.length === 0 && needsApproval.length === 0,
    denied,
    needsApproval,
    results,
    level: denied.length > 0 ? 'danger' : needsApproval.length > 0 ? 'danger' : results.some((r) => r.level === 'write') ? 'write' : 'read',
    reasons: [...denied.map((d) => `硬拒：${d.cmd}（${d.reasons.join('、')}）`), ...needsApproval.map((d) => `需确认：${d.cmd}（${d.reasons.join('、')}）`)],
  }
}
