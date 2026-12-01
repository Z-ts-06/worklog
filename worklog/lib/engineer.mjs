/**
 * 工程师角色（阶段 2）
 *
 * 两种后端，主控可切换：
 *   A) doubao-fix  —— 本文件：调豆包 pro 直接产出补丁（零依赖，账号已开通，端到端自动）
 *   B) subagent    —— 由主控派 DSH 子代理（deepseek-v4-pro 充任），产出走同一份补丁格式
 * 两者对主控是同一个接口：{ note, files:[{path, content}] }
 */
import { chatAny, extractJson } from './doubao.mjs'

export const ENGINEER_SYSTEM = `你是「工程师」，负责按修复工单改代码。你只做最小必要修改。

铁律：
- 只改与失败直接相关的文件；不改验收标准、不改测试断言、不删测试。
- 不写入 worklog/ 或 .git/。不引入新依赖（工单未授权时）。
- 输出只允许一个 JSON 对象，字段：{"note": "改了什么、为什么", "files": [{"path": "相对路径", "content": "改后的完整内容"}]}。
- content 必须是完整文件内容，不是 diff，不要省略号，不要"其余不变"这类占位。
- 若判断是验收标准本身写错了，不要擅自改，把判断写进 note，files 留空数组。`

export const ENGINEER_SYSTEM_CHEAP = `你是「工程师」。按工单做最小必要修改。
只输出一个 JSON：{"note": "...", "files": [{"path": "...", "content": "完整文件内容"}]}。
不许改测试、不许删断言、不许改验收标准、不许写 worklog/。`

/**
 * 让豆包充当工程师，产出补丁。
 * @returns {Promise<{note: string, files: Array<{path: string, content: string}>, elapsedMs: number, usage: any, raw?: string}>}
 */
export async function proposeFix(ticketText, { think = false, maxTokens = 8192, timeoutMs = 240000 } = {}) {
  const messages = [
    { role: 'system', content: think ? ENGINEER_SYSTEM : ENGINEER_SYSTEM_CHEAP },
    { role: 'user', content: ticketText },
  ]
  const r = await chatAny({ messages, think, maxTokens, timeoutMs })
  let parsed
  try {
    parsed = extractJson(r.content)
  } catch (error) {
    throw Object.assign(new Error(`工程师产出无法解析：${error.message}｜原文尾部：${r.content.slice(-300)}`), { code: 'BAD_PATCH' })
  }
  const files = Array.isArray(parsed.files) ? parsed.files : []
  return { note: parsed.note ?? '', files, elapsedMs: r.elapsedMs, usage: r.usage, raw: r.content, model: r.model, fellBack: r.fellBack }
}

/** 校验补丁形状，返回问题列表（空 = 可用）。 */
export function validatePatch(patch) {
  const problems = []
  if (!patch || typeof patch !== 'object') return ['补丁不是对象']
  if (!Array.isArray(patch.files)) problems.push('files 不是数组')
  else {
    for (const [i, f] of patch.files.entries()) {
      if (!f || typeof f.path !== 'string' || f.path.trim() === '') problems.push(`files[${i}].path 非法`)
      if (!f || typeof f.content !== 'string') problems.push(`files[${i}].content 不是字符串`)
    }
    if (patch.files.length === 0) problems.push('files 为空（工程师没有给出任何修改）')
  }
  return problems
}
