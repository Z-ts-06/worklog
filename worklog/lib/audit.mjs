/**
 * 推送前审计：只看 git 已跟踪文件（尚未 git add 的私有文件不会泄出去）。
 * 输出只报路径/行号/规则名，绝不回显命中的密钥原文。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const NAME_RULES = [
  { type: 'credential-name', re: /(^|\/)(auth\.json|\.env(\..+)?|credentials[^/]*|[^/]*secret[^/]*|[^/]*token[^/]*|\.npmrc|\.netrc)$/i },
  { type: 'backup-file', re: /\.bak(-|$)/i },
  { type: 'private-ledger', re: /^worklog\/tasks\/T-/ },
  { type: 'screenshot', re: /\.(png|jpe?g|gif|webp|bmp)$/i },
]

const CONTENT_RULES = [
  { name: 'ARK_API_KEY 赋值', re: /\bARK_API_KEY\s*[:=]\s*['"]?[A-Za-z0-9-]{20,}/ },
  { name: 'DEEPSEEK_API_KEY 赋值', re: /\bDEEPSEEK_API_KEY\s*[:=]\s*['"]?[A-Za-z0-9_-]{20,}/ },
  { name: 'sk- 密钥形态', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: 'Bearer 令牌', re: /\bBearer\s+[A-Za-z0-9._-]{24,}/ },
  { name: 'GitHub 令牌', re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,})/ },
  { name: '私钥头', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
]

export function auditRepository(cwd = process.cwd(), { allow = [] } = {}) {
  let raw
  try {
    raw = execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  } catch (error) {
    return { ok: false, error: `审计需要 git 仓库：${String(error.stderr || error.message).trim().split('\n')[0]}`, findings: [] }
  }
  const tracked = raw.split('\0').filter(Boolean)
  const findings = []
  for (const rel of tracked) {
    for (const rule of NAME_RULES) if (rule.re.test(rel)) findings.push({ type: rule.type, path: rel, detail: '文件名命中规则（请确认是否应公开）' })
    const abs = join(cwd, rel)
    if (!existsSync(abs)) continue
    const st = statSync(abs)
    if (!st.isFile() || st.size > 2 * 1024 * 1024) continue
    const buf = readFileSync(abs)
    if (buf.includes(0)) continue
    const body = buf.toString('utf8')
    const lines = body.split(/\r?\n/)
    for (const rule of CONTENT_RULES) {
      for (let i = 0; i < lines.length; i += 1) {
        if (rule.re.test(lines[i])) findings.push({ type: 'secret-content', rule: rule.name, path: rel, line: i + 1, detail: '疑似凭证原文（值已隐藏）' })
      }
    }
  }
  // 白名单必须精确到 path+type：经人工确认的公开展示图可放行，其它截图/台账/凭证仍逐条报警。
  const allowed = new Set(allow.map((x) => `${x.path}\0${x.type}`))
  const suppressed = findings.filter((f) => allowed.has(`${f.path}\0${f.type}`))
  const unresolved = findings.filter((f) => !allowed.has(`${f.path}\0${f.type}`))
  const counts = {}
  for (const f of unresolved) counts[f.type] = (counts[f.type] ?? 0) + 1
  return { ok: unresolved.length === 0, trackedFiles: tracked.length, findings: unresolved, counts, suppressed: suppressed.length }
}
