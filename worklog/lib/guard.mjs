/**
 * 权限闸门（M-G）——业务级高危识别，不依赖审批栈。
 * 命中 high 规则 → 必须先拿到用户明确确认，才允许把任务推进到 RUNNING。
 *
 * 用法：
 *   node worklog/lib/guard.mjs "把 ~/Documents 整个删掉"
 */

/** 每条规则的 level 含义：high=必须人工确认；medium=记录在案，允许继续但要留痕。 */
export const RISK_RULES = [
  {
    id: 'destructive-delete',
    level: 'high',
    why: '删除/清空文件或目录属于不可逆操作',
    pattern: /(rm\s+-rf|rm\s+-r|rm\s+|删除|删掉|删了|删掉|清空|抹掉|格式化|truncate|drop\s+table|DROP\s+DATABASE)/,
  },
  {
    id: 'overwrite-move',
    level: 'high',
    why: '覆盖或移动已有文件可能造成不可恢复的数据丢失',
    pattern: /(覆盖(掉)?|overwrite|mv\s+|move\s+.*\s+to|重命名并覆盖)/i,
  },
  {
    id: 'system-config',
    level: 'high',
    why: '修改系统级配置影响范围超出本项目',
    pattern: /(\/etc\/|sudo\s|launchctl|defaults\s+write|systemctl|注册表|regedit|环境变量全局|\.zshrc|\.bashrc|hosts\s*文件)/,
  },
  {
    id: 'external-send',
    level: 'high',
    why: '对外发送消息/提交内容会离开本机且无法撤回',
    pattern: /(发(送|给|到|邮件|消息|微信|飞书|短信)|转发|群发|群里|推送|webhook|提交到|upload\s+to|post\s+to|公开发布)/,
  },
  {
    id: 'secret-access',
    level: 'high',
    why: '涉及账号、密钥、token 等敏感数据',
    pattern: /(api[_\s-]?key|apikey|密码|口令|token|私钥|ssh\s*key|\.credentials|secret|密钥)/i
  },
  {
    id: 'money',
    level: 'high',
    why: '产生实际费用',
    pattern: /(付费|充值|购买|下单|支付|订阅|续费|扣费|billing|买)/,
  },
  {
    id: 'permission-change',
    level: 'high',
    why: '修改权限或提权影响系统安全边界',
    pattern: /(chmod\s+777|chown\s|sudoers|提权|赋予.*权限|修改.*权限|root\s*权限)/,
  },
  {
    id: 'git-history',
    level: 'high',
    why: '改写版本历史难以回滚',
    pattern: /(force\s*push|push\s+--force|reset\s+--hard|filter-branch|rebase\s+-i)/,
  },
  {
    id: 'network-expose',
    level: 'medium',
    why: '开放端口/对外暴露服务需留痕',
    pattern: /(开放端口|内网穿透|端口映射|frp|ngrok|公网访问|部署上线)/,
  },
  {
    id: 'long-running',
    level: 'medium',
    why: '长时间/大批量执行需留意资源与费用',
    pattern: /(批量|全量|所有文件|整个目录|遍历全部|跑一整晚)/,
  },
]

/**
 * 扫描文本里的高危操作。
 * @param {string} text
 * @returns {{level: 'none'|'medium'|'high', requiresApproval: boolean, hits: {id: string, level: string, why: string, matched: string}[]}}
 */
export function guard(text) {
  const raw = String(text ?? '')
  const hits = []
  for (const rule of RISK_RULES) {
    const m = rule.pattern.exec(raw)
    if (m) hits.push({ id: rule.id, level: rule.level, why: rule.why, matched: m[0] })
  }
  const level = hits.some((h) => h.level === 'high') ? 'high' : hits.length > 0 ? 'medium' : 'none'
  return { level, requiresApproval: level === 'high', hits }
}

/** 把 guard 结果压成一句中文，写进台账/报告。 */
export function describeGuard(result) {
  if (result.level === 'none') return '未命中高危操作'
  const list = result.hits.map((h) => `${h.id}(${h.level}：${h.matched})`).join('、')
  return `${result.level === 'high' ? '需人工确认' : '需留痕'}：${list}`
}
