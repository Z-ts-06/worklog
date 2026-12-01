/**
 * 模型路由与预算（阶段 5）—— 不同活配不同"马力"，不要一律用最贵的档。
 *
 * 依据两点：任务模式（direct/lite/full）、风险等级、以及已经失败过几轮。
 * 只做决策与解释，不碰网络。
 */

/** 可选模型（当前账号实际开通的只有 pro；其余作为将来预留，未开通会在 config 里报 ModelNotOpen）。 */
export const MODELS = {
  pro: 'doubao-seed-2-1-pro-260915',
  lite: 'doubao-seed-2-1-lite-260915',
}

/**
 * @param {{mode?:string, risk?:string, role?:'analyst'|'engineer', attempts?:number, ambiguities?:number}} input
 * @returns {{model:string, think:boolean, maxTokens:number, reason:string}}
 */
export function chooseRoute({ mode = 'full', risk = 'low', role = 'analyst', attempts = 0, ambiguities = 0 } = {}) {
  if (role === 'engineer') {
    if (attempts <= 0) {
      return { model: MODELS.pro, think: false, maxTokens: 8192, reason: '工程师首轮：问题已由工单描述清楚，先关思考省钱' }
    }
    if (risk === 'high' || attempts >= 2) {
      return { model: MODELS.pro, think: true, maxTokens: 16384, reason: `工程师第 ${attempts} 轮${risk === 'high' ? '且为高风险' : ''}：开思考，允许更长输出` }
    }
    return { model: MODELS.pro, think: false, maxTokens: 12288, reason: `工程师第 ${attempts} 轮：仍关思考，但放宽输出上限` }
  }

  // analyst：需求分析
  if (mode === 'direct') {
    return { model: MODELS.pro, think: false, maxTokens: 2048, reason: '简单任务：不需要分析师，预留最小额度' }
  }
  if (risk === 'high' || ambiguities >= 4) {
    return { model: MODELS.pro, think: true, maxTokens: 12288, reason: `高风险或歧义多（${ambiguities} 条）：开思考避免漏判` }
  }
  return { model: MODELS.pro, think: false, maxTokens: 8192, reason: '常规需求分析：关思考，实测快约 10 倍' }
}

/**
 * 工程师后端梯队（阶段 7）—— 按领域 + 第几轮自动挑，钱花在刀刃上。
 *
 * 梯队逻辑（可解释、可预测）：
 *   第 1 轮：先上最便宜的直连豆包（4s / 约 1.1k tokens），大部分单文件 bug 这一轮就完了
 *   第 2 轮：升级 codex（+方舟豆包 pro），它会把相关文件真读一遍再改
 *   第 3 轮起：换 codex:ds（DeepSeek-V4-Pro），深推理兜底
 * 例外：
 *   - 文档/数据类首轮就给 codex:dsflash —— 这类活常要读多份素材/表格，瞎猜代价比省下的大
 *   - 高风险任务首轮直接 codex（出事代价高，不省这一步）
 *
 * @returns {{backend:string, reason:string}}
 */
export function chooseEngineer({ domain = 'general', risk = 'low', attempts = 0, mode = 'full', oaiReady = false } = {}) {
  // 会员额度是包月的，不用白不用：登录了就排最前（额度打顶会自动冷却、降级到方舟）
  if (oaiReady && attempts === 0) {
    return { backend: 'codex:oai', reason: 'ChatGPT 会员已登录：首轮用会员额度（不额外计费）' }
  }
  if (attempts >= 2) {
    return { backend: 'codex:ds', reason: `已失败 ${attempts} 轮：换 DeepSeek-V4-Pro 深推理兜底` }
  }
  if (attempts === 1) {
    return { backend: 'codex', reason: '第 2 轮：升级 codex（会真读相关文件再改）' }
  }
  // 第 1 轮
  if (risk === 'high') {
    return { backend: 'codex', reason: '高风险任务：首轮直接上 codex，不省这一步' }
  }
  if (domain === 'data' || domain === 'doc') {
    return { backend: 'codex:dsflash', reason: `${domain === 'data' ? '数据' : '文档'}类任务：要读素材/表格，首轮用 codex+Flash` }
  }
  if (mode === 'direct') {
    return { backend: 'doubao', reason: '简单任务：直连豆包足够' }
  }
  return { backend: 'doubao', reason: `首轮先上最便宜的直连豆包（${domain} 领域），失败再升级` }
}
