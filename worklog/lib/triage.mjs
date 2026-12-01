/**
 * 三档分流器 —— 简单任务禁止走合同（规格 M-B）。
 * 纯规则、确定性、可单测；不调模型，快且免费。
 *
 * direct：一句话、单一动作、无歧义 → 主控直接干
 * lite  ：目标清楚但要点几步，或需要读文件/查资料 → 主控列小计划就干
 * full  ：编程/多约束/模糊指代/规模大/高风险 → 先出任务合同再执行
 */

/** 编程与工程类关键词：命中即至少 full。 */
const ENGINEERING = /(写|做|实现|开发|搭|建)(一个|个|段|套)?[^，。；]{0,14}(代码|脚本|程序|网页|网站|工具|应用|系统|小程序|服务|接口|插件|爬虫|测试|函数|模块|组件|页面)|小工具|重构|排查|部署|单元测试|接口文档|数据库|前端|后端|\bapi\b|\bsdk\b|\bcli\b|docker|nginx|sql/i

/**
 * 领域识别（阶段 7）：决定"该派哪个工程师"。顺序有讲究——先匹配更具体的领域，
 * 免得"数据分析看板"被网页关键词抢走、"爬虫脚本"被数据处理抢走。
 */
const DOMAIN_RULES = [
  { domain: 'web', re: /网页|网站|页面|前端|html|css|react|vue|小程序|界面|表单|浏览器|\bh5\b|落地页|按钮|导航栏/i },
  { domain: 'app', re: /安卓|android|\bios\b|桌面应用|桌面软件|electron|客户端应用|安装包|\bapk\b/i },
  { domain: 'ops', re: /部署|服务器|docker|nginx|定时任务|cron|备份|监控|进程|端口|日志轮转|开机自启/i },
  { domain: 'data', re: /报表|数据分析|统计|表格|excel|\bcsv\b|可视化|图表|看板|仪表盘|汇总|对账/i },
  { domain: 'doc', re: /文档|报告|\bppt\b|幻灯片|word|\bpdf\b|排版|论文|简历|封面|方案书/i },
  { domain: 'code', re: /代码|脚本|程序|函数|模块|组件|单元测试|重构|算法|接口|插件|工具|应用|系统|服务|\bapi\b|\bsdk\b|\bcli\b|爬虫|数据库|\bsql\b/i },
]

/** 判定领域，返回 { domain, keyword }。 */
export function detectDomain(text) {
  const raw = String(text ?? '')
  for (const rule of DOMAIN_RULES) {
    const m = rule.re.exec(raw)
    if (m) return { domain: rule.domain, keyword: m[0] }
  }
  return { domain: 'general', keyword: '' }
}

/** 多约束信号：需求里塞了很多条。 */
const CONSTRAINT_MARKERS = /要(能|求|支持)|需要|必须|同时|另外|并且|还得|最好|不低于|不超过|兼容/g

/** 模糊指代：说明用户没说清参照物。 */
const VAGUE = /那个|那些|上次|之前那个|老样子|差不多|那个东西|跟原来一样|随便|你看着办/

/** 简单动作：单一、可一句话完成。 */
const SIMPLE = /^(算|计算|换算|翻译|解释|是什么|什么是|列(一下|出)?|写一(条|句|段|个名字)|取个名|改成|改个|排序|转换成|总结一(下|句)|查一(下|查))/

/**
 * 判定分流档位。
 * @param {string} text 用户原话
 * @returns {{mode: 'direct'|'lite'|'full', score: number, signals: string[], reason: string}}
 */
export function triage(text) {
  const raw = String(text ?? '').trim()
  const domainInfo = detectDomain(raw)
  const signals = []
  if (domainInfo.domain !== 'general') signals.push(`领域=${domainInfo.domain}（命中「${domainInfo.keyword}」）`)
  let score = 0

  if (raw.length === 0) return { mode: 'lite', score: 0, signals: ['空输入'], reason: '空输入按 lite 处理，先问清需求' }

  const engineering = ENGINEERING.exec(raw)
  if (engineering) {
    score += 3
    signals.push(`工程类关键词「${engineering[0]}」`)
  }
  const vague = VAGUE.exec(raw)
  if (vague) {
    score += 2
    signals.push(`模糊指代「${vague[0]}」`)
  }
  const markers = raw.match(CONSTRAINT_MARKERS) ?? []
  if (markers.length >= 2) {
    score += 2
    signals.push(`多约束标记 ${markers.length} 处`)
  } else if (markers.length === 1) {
    score += 1
    signals.push('单条约束标记')
  }
  if (raw.length > 120) {
    score += 1
    signals.push(`篇幅 ${raw.length} 字`)
  }

  if (engineering || vague || score >= 2) {
    return {
      mode: 'full',
      domain: domainInfo.domain,
      score,
      signals,
      reason: `命中${signals.join('、')} → 需要结构化任务合同`,
    }
  }

  if (SIMPLE.test(raw) && raw.length <= 60) {
    return { mode: 'direct', domain: domainInfo.domain, score, signals, reason: '单一简单动作、无歧义 → 主控直接处理，不生成合同' }
  }

  if (raw.length <= 60 && score === 0) {
    return { mode: 'direct', domain: domainInfo.domain, score, signals, reason: '短句、无工程/模糊信号 → 主控直接处理' }
  }

  return { mode: 'lite', domain: domainInfo.domain, score, signals, reason: '目标清楚但需少量步骤 → 轻量计划后直接执行' }
}

export const TRIAGE_MODES = ['direct', 'lite', 'full']
export const DOMAINS = ['web', 'app', 'ops', 'data', 'doc', 'code', 'general']
