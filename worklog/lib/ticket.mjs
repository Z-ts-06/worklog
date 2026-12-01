import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * 修复工单（阶段 2）—— 发给「工程师」角色的自包含任务书。
 *
 * 为什么要有工单：工程师（无论 Codex、子代理还是模型）拿不到我们的会话上下文，
 * 必须把目标、验收标准、失败现场、纪律、输出格式一次性给全，否则它会顺手改验收标准。
 */

const DISCIPLINE = [
  '1. 不许修改验收标准、验收脚本或测试断言来"绕过"失败——只能改被检查的实现。',
  '2. 不许删除测试、不许注释掉断言、不许把失败变成跳过。',
  '3. 只改与失败直接相关的文件，不顺手重构无关代码。',
  '4. 不许写入台账与内核（worklog/tasks/、worklog/lib/、run.mjs、selftest.mjs、INDEX.md）或 .git/。',
  '5. 不许引入新依赖，除非工单里明确授权。',
  '6. 必须保持输出格式：只输出一个 JSON，不要解释性前后缀。',
]

const OUTPUT_FORMAT = `{
  "note": "一句话说明改了什么、为什么",
  "files": [
    { "path": "相对项目根的路径", "content": "该文件修改后的完整内容" }
  ]
}`

/**
 * @param {object} input
 * @param {string} input.id 任务号
 * @param {string} input.requirement 用户原话
 * @param {object} input.contract 任务合同（可能为 null）
 * @param {Array} input.plan 执行计划 [{label, cmd}]
 * @param {object} input.failure 失败步骤结果
 * @param {string} input.signature 失败指纹
 * @param {number} input.round 第几轮修复
 * @param {Array} input.history 之前各轮 {round, signature, note}
 * @param {boolean} input.sameSignatureTwice 同类失败是否已连续出现两次
 * @param {string} input.strategy 本轮的策略提示
 */
/**
 * 收集"相关文件现状"：直连豆包没有读文件能力，只给它失败输出它会没法下手
 * （实测：它干脆返回 files:[] 说"没给文件"）。所以把失败命令里出现的源文件读进来附在工单上。
 * 只读、限量、跳过超大文件与二进制。
 */
export function collectContextFiles({ plan = [], failure, cwd = process.cwd(), maxFiles = 6, maxBytes = 6000 } = {}) {
  const candidates = new Set()
  const texts = [failure?.cmd ?? '', ...plan.map((x) => x.cmd ?? '')].join('\n')
  const pathRe = /[\w./-]+\.(?:mjs|cjs|js|jsx|ts|tsx|py|rb|go|rs|java|html|css|json|ya?ml|sh|sql|md)\b/g
  for (const m of texts.match(pathRe) ?? []) {
    if (m.startsWith('/') || m.includes('node_modules')) continue
    candidates.add(m.replace(/^\.\//, ''))
  }
  // 同目录的兄弟文件也带上（失败脚本 import 的东西常在旁边）
  for (const rel of [...candidates]) {
    const dir = path.dirname(rel)
    if (!dir || dir === '.') continue
    try {
      for (const f of readdirSync(path.resolve(cwd, dir))) {
        if (/\.(mjs|cjs|js|ts|py|json)$/.test(f)) candidates.add(path.join(dir, f))
      }
    } catch {
      /* 目录不存在就算了 */
    }
  }
  const files = []
  for (const rel of candidates) {
    if (files.length >= maxFiles) break
    try {
      const abs = path.resolve(cwd, rel)
      const st = statSync(abs)
      if (!st.isFile() || st.size > 400_000) continue
      let body = readFileSync(abs, 'utf8')
      const truncated = body.length > maxBytes
      if (truncated) body = `${body.slice(0, maxBytes)}\n…（已截断，原文件 ${body.length} 字符）`
      const already = files.find((x) => x.path === abs)
      if (already) continue
      files.push({ path: abs, rel, body })
    } catch {
      /* 读不到就跳过 */
    }
  }
  return files
}

export function buildTicket(input) {
  const {
    id,
    requirement,
    contract,
    plan,
    failure,
    signature,
    round,
    history = [],
    sameSignatureTwice = false,
    strategy = '',
    experiences = [],
    contextFiles = [],
  } = input

  const ac = (contract?.acceptance_criteria ?? []).map((x, i) => {
    const label = x.id ?? `AC${i + 1}`
    return `- ${label}：${x.check ?? ''}${x.expect ? ` → 期望：${x.expect}` : ''}`
  })

  const lines = [
    `# 修复工单 ${id} · 第 ${round} 轮`,
    '',
    '## 一、任务目标',
    requirement || '（台账缺少原始需求）',
    '',
    '## 二、验收标准（不可更改）',
    ...(ac.length > 0 ? ac : plan.map((s) => `- ${s.label}：执行 \`${s.cmd}\` 必须退出码 0`)),
    '',
    '## 三、失败现场',
    `- 失败步骤：${failure?.label ?? '未知'}`,
    `- 命令：\`${failure?.cmd ?? '未知'}\``,
    `- 退出码：${failure?.exitCode ?? '未知'}${failure?.timedOut ? '（超时）' : ''}`,
    `- 耗时：${failure?.elapsedMs ?? '?'} ms`,
    `- 失败指纹：\`${(signature ?? '').slice(0, 240)}\``,
    '',
    '输出尾部（最后 30 行）：',
    '```',
    (failure?.tail ?? '(无输出)').slice(0, 3000),
    '```',
    '',
    ...(contextFiles.length > 0
      ? [
          '## 三·补充：相关文件现状（直接照这个改，路径用绝对路径）',
          ...contextFiles.flatMap((f) => [`### ${f.rel}（${f.path}）`, '```', f.body, '```']),
          '',
        ]
      : []),
    '## 四、历史尝试',
    ...(history.length > 0
      ? history.map((h) => `- 第 ${h.round} 轮：${h.note ?? '无说明'}（指纹 ${String(h.signature ?? '').slice(0, 12)}…）`)
      : ['- 无（这是第一轮）']),
    '',
    ...(experiences.length > 0
      ? [
          '## 四·补充：历史经验（以前同类任务的真实教训，优先照做）',
          ...experiences.map((x) => `- [${x.entry.id} 已用 ${x.entry.hits} 次] 症状：${x.entry.symptom}\n  → 对策：${x.entry.fix}`),
          '',
        ]
      : []),
    '## 五、本轮策略提示',
    sameSignatureTwice
      ? '同类失败已连续出现两次：禁止再按上一轮思路微调。必须先判断根因类别（是逻辑错误、接口用法错误、还是环境/命令本身有问题），换一条与上一轮实质不同的修复路径，并在 note 里写明换了什么策略。'
      : strategy || '先定位最小失败点，做最小必要修改。',
    '',
    '## 六、纪律',
    ...DISCIPLINE,
    '',
    '## 七、输出格式（严格遵守）',
    '```json',
    OUTPUT_FORMAT,
    '```',
    '要求：files 里给的是**修改后的完整文件内容**（不是 diff）；不改的文件不要出现在 files 里。',
  ]
  return lines.join('\n')
}

/** 工单落盘文件名（相对 worklog 根）。 */
export function ticketFileName(id, round) {
  return `tasks/${id}.ticket-${round}.md`
}
