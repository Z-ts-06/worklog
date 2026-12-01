/**
 * 任务合同（契约层）——三处共用：豆包输出校验、主控接单校验、验收器读 AC。
 * 纯函数、零依赖、可单测。
 */

/** 合同必须字段（对齐规格 + 执行必需项）。 */
export const CONTRACT_REQUIRED = [
  'task_id',
  'objective',
  'background',
  'requirements',
  'constraints',
  'expected_output',
  'acceptance_criteria',
  'risk_level',
  'ambiguities',
]

export const RISK_LEVELS = ['low', 'medium', 'high']

/** 任务状态机（规格第九节）。 */
export const TASK_STATES = [
  'PENDING',
  'ANALYZING',
  'PLANNING',
  'RUNNING',
  'REVIEWING',
  'REPAIRING',
  'COMPLETED',
  'FAILED',
  'WAITING_APPROVAL',
]

/** 合法迁移表：未列出的一律拒绝，避免状态乱跳。 */
export const ALLOWED_TRANSITIONS = {
  PENDING: ['ANALYZING', 'PLANNING', 'RUNNING', 'WAITING_APPROVAL', 'FAILED'],
  ANALYZING: ['PLANNING', 'WAITING_APPROVAL', 'FAILED'],
  PLANNING: ['RUNNING', 'WAITING_APPROVAL', 'FAILED'],
  RUNNING: ['REVIEWING', 'REPAIRING', 'WAITING_APPROVAL', 'FAILED'],
  REVIEWING: ['COMPLETED', 'REPAIRING', 'FAILED'],
  REPAIRING: ['RUNNING', 'REVIEWING', 'WAITING_APPROVAL', 'FAILED'],
  WAITING_APPROVAL: ['PLANNING', 'RUNNING', 'COMPLETED', 'FAILED'],
  COMPLETED: [],
  FAILED: ['PLANNING', 'RUNNING'],
}

/** 验收标准里不许出现的"不可判定"措辞。 */
const VAGUE_WORDS = /美观|好看|正常|良好|友好|合理|差不多|差不多就行|体验好/

/**
 * 校验状态迁移是否合法。
 * @param {string} from 当前状态
 * @param {string} to 目标状态
 * @returns {{ok: boolean, reason?: string}}
 */
export function validateTransition(from, to) {
  if (!TASK_STATES.includes(to)) return { ok: false, reason: `未知状态 ${to}` }
  if (from === to) return { ok: false, reason: `状态未变化（${from}）` }
  const allowed = ALLOWED_TRANSITIONS[from]
  if (allowed === undefined) return { ok: false, reason: `未知当前状态 ${from}` }
  if (!allowed.includes(to)) return { ok: false, reason: `${from} → ${to} 不允许（允许：${allowed.join('/') || '无'}）` }
  return { ok: true }
}

/**
 * 校验任务合同；返回问题列表，空数组=通过。
 * @param {unknown} c
 * @returns {string[]}
 */
export function validateContract(c) {
  const problems = []
  if (c === null || typeof c !== 'object' || Array.isArray(c)) return ['合同必须是对象']
  for (const field of CONTRACT_REQUIRED) if (!(field in c)) problems.push(`缺字段 ${field}`)
  if (typeof c.objective === 'string' && c.objective.length < 4) problems.push('objective 太短，无法判定')
  if ('risk_level' in c && !RISK_LEVELS.includes(c.risk_level)) problems.push(`risk_level 非法：${c.risk_level}`)
  const reqs = Array.isArray(c.requirements) ? c.requirements : []
  if (reqs.length === 0) problems.push('requirements 为空：没有可执行的需求')
  for (const [i, req] of reqs.entries()) {
    if (typeof req !== 'string' || req.trim() === '') problems.push(`requirements[${i}] 非有效字符串`)
  }
  const acs = Array.isArray(c.acceptance_criteria) ? c.acceptance_criteria : []
  if (acs.length === 0) problems.push('acceptance_criteria 为空：没有可执行检查就无法验收')
  for (const [i, ac] of acs.entries()) {
    if (!ac || typeof ac !== 'object') {
      problems.push(`acceptance_criteria[${i}] 不是对象`)
      continue
    }
    if (!ac.id) problems.push(`acceptance_criteria[${i}] 缺 id`)
    if (typeof ac.check !== 'string' || ac.check.trim().length < 3) problems.push(`acceptance_criteria[${i}] 的 check 不可执行`)
    if (typeof ac.expect !== 'string' || ac.expect.trim() === '') problems.push(`acceptance_criteria[${i}] 缺 expect`)
  }
  const vague = acs.filter((ac) => VAGUE_WORDS.test(`${ac?.check ?? ''}${ac?.expect ?? ''}`))
  if (vague.length > 0) problems.push(`有 ${vague.length} 条验收标准无法判定（含"美观/正常"类措辞）`)
  if (!Array.isArray(c.ambiguities)) problems.push('ambiguities 必须是数组')
  return problems
}

/** 合同是否可以进入执行：risk=high 或 ambiguities 非空 → 必须先问用户。 */
export function contractGate(contract) {
  const blockers = []
  if (contract?.risk_level === 'high') blockers.push('风险等级 high：执行前必须人工确认')
  const amb = Array.isArray(contract?.ambiguities) ? contract.ambiguities : []
  if (amb.length > 0) blockers.push(`有 ${amb.length} 个未澄清问题：${amb.slice(0, 3).join('；')}${amb.length > 3 ? '…' : ''}`)
  return { canRun: blockers.length === 0, blockers, questions: amb }
}
