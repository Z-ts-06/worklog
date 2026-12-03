/**
 * Codex 执行器（阶段 6 接入）—— 把 OpenAI Codex CLI 当作"真工程师"。
 *
 * 为什么不让它直接改文件：
 *   我们的防线是「补丁过 applyFiles」——越界拒绝、判据文件冻结、原文件备份、失败可回滚。
 *   让 codex 直接写盘会绕过这四道，出事没法回滚。
 * 所以固定的接口是：codex 在只读沙盒里读代码 → 用最后一条消息输出 JSON 补丁 → 我们验收后自己应用。
 *
 * 认证：复用 ~/.dsh/.credentials.yaml 的 ARK_API_KEY（方舟 OpenAI 兼容端点），不落明文。
 */
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { extractLoose } from './json5lite.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

export const CODEX_BIN = process.env.CODEX_BIN ?? 'codex'
export const CODEX_MODEL = process.env.CODEX_MODEL ?? 'doubao-seed-2-1-pro-260915'
/**
 * ChatGPT 会员登录后能用的模型 id。
 * 2026-12-04 实测（codex-cli 0.172.0 + ChatGPT 登录）：gpt-5-codex / gpt-5.1-codex /
 * gpt-5.2 / gpt-5.2-codex 全部报 `model is not supported when using Codex with a ChatGPT account`，
 * 只有 gpt-6.2-sol 能返回结果。会员套餐支持的 id 会变，改这个环境变量即可，不用动代码。
 */
export const CODEX_OAI_MODEL = process.env.CODEX_OAI_MODEL ?? 'gpt-6.2-sol'

/** codex 装没装（一次判定，不抛错）。 */
/** ChatGPT 会员登录后 oai profile 的路径（会员额度，不走 API key） */
export const OAI_CONFIG_PATH = path.join(process.env.HOME ?? '', '.codex', 'oai.config.toml')

/**
 * 会员登录状态。Codex 用 ChatGPT 账号登录后，消耗的是订阅里自带的 Codex 额度，
 * 不按 API 计费——这是"免费"那条之外另一条不花现金的路（但要 Plus 及以上）。
 */
export function codexLoginStatus(bin = CODEX_BIN) {
  const r = spawnSync(bin, ['login', 'status'], { encoding: 'utf8', timeout: 20000 })
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
  return { loggedIn: /logged in/i.test(text) && !/not logged in/i.test(text), text }
}

/** 会员后端是否就绪：装了 codex + 已登录 + 有 oai profile。 */
export function codexOaiReady(bin = CODEX_BIN) {
  if (!codexAvailable(bin).ok) return { ready: false, reason: 'codex 未安装' }
  const st = codexLoginStatus(bin)
  if (!st.loggedIn) return { ready: false, reason: '未登录 ChatGPT（codex login 后才有会员额度）' }
  if (!existsSync(OAI_CONFIG_PATH)) return { ready: false, reason: `缺少 ${OAI_CONFIG_PATH}` }
  return { ready: true, reason: 'ChatGPT 会员已登录' }
}

/** 建 oai profile（登录后调用；已存在就不覆盖）。 */
export function ensureOaiProfile(model = process.env.CODEX_OAI_MODEL ?? CODEX_OAI_MODEL) {
  if (existsSync(OAI_CONFIG_PATH)) return { created: false, path: OAI_CONFIG_PATH }
  writeFileSync(
    OAI_CONFIG_PATH,
    `# ChatGPT 会员登录后使用（codex login 一次即可）；消耗订阅内 Codex 额度，不按 API 计费\n` +
      `model = ${JSON.stringify(model)}\n` +
      `model_provider = "openai"\n` +
      `approval_policy = "never"\n` +
      `sandbox_mode = "read-only"\n`,
  )
  return { created: true, path: OAI_CONFIG_PATH }
}

export function codexAvailable(bin = CODEX_BIN) {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8' })
  return { ok: r.status === 0, version: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() }
}

/**
 * 找出一个能给 codex 用的 HTTP 代理。
 * 为什么必须管：macOS 的系统代理（Clash Verge: 127.0.0.1:7897）只有 App 层的客户端会读，
 * codex 是 Rust 二进制，只认 HTTPS_PROXY/HTTP_PROXY 环境变量。2026-12-04 实测：
 * 不注入代理时 codex 打 OpenAI 只会在那儿 `Reconnecting... 5/5` 然后
 * `Falling back from WebSockets to HTTPS transport. request timed out`，
 * 看起来像"会员没生效"，其实是根本没连出去。
 */
export function detectProxy() {
  const fromEnv = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy
  if (fromEnv) return fromEnv
  if (process.platform !== 'darwin') return null
  try {
    const r = spawnSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 4000 })
    const t = r.stdout ?? ''
    const enabled = /HTTPSEnable\s*:\s*1/.test(t) || /HTTPEnable\s*:\s*1/.test(t)
    if (!enabled) return null
    const port = (t.match(/HTTPSPort\s*:\s*(\d+)/) ?? t.match(/HTTPPort\s*:\s*(\d+)/) ?? [])[1]
    const host = (t.match(/HTTPSProxy\s*:\s*(\S+)/) ?? t.match(/HTTPProxy\s*:\s*(\S+)/) ?? [])[1]
    if (!port) return null
    return `http://${host && host !== '(null)' ? host : '127.0.0.1'}:${port}`
  } catch {
    return null
  }
}

/** 从 credentials 文件取 ARK_API_KEY（与 doubao.mjs 同源，不硬编码）。 */
export function arkKey() {
  if (process.env.ARK_API_KEY) return process.env.ARK_API_KEY
  const home = process.env.DSH_HOME ?? path.join(homedir(), '.dsh')
  const file = path.join(home, '.credentials.yaml')
  if (!existsSync(file)) return null
  const m = readFileSync(file, 'utf8').match(/ARK_API_KEY:\s*(\S+)/)
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null
}

/** 从 credentials 文件取 DEEPSEEK_API_KEY。 */
export function deepseekKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY
  const home = process.env.DSH_HOME ?? path.join(homedir(), '.dsh')
  const file = path.join(home, '.credentials.yaml')
  if (!existsSync(file)) return null
  const m = readFileSync(file, 'utf8').match(/DEEPSEEK_API_KEY:\s*(\S+)/)
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null
}

const JSON_RULE = `只输出一个 JSON 对象，不要 markdown 代码块、不要解释、不要前后缀。格式：
{"note":"一句话说明你改了什么、为什么","files":[{"path":"文件的绝对路径","content":"该文件的完整新内容"}]}
纪律（违反任何一条都算失败）：
1. 只改实现代码，绝不修改测试、验收脚本、判据文件——那等于改考卷。
2. 不要删除或跳过任何断言。
3. path 必须是已存在的文件的绝对路径，不要新建无关文件。
4. content 是完整文件内容，不是 diff。
5. 你没有写权限：任何落盘都由外部程序按你输出的 files 执行。禁止自己调用工具修改文件。`

/**
 * codex 的越权探测：跑之前跑之后各看一眼 `git status --porcelain`，
 * 差集就是它自己动手改了、但没写进 patch 的文件。
 * 为什么必要：2026-12-04 实测 danger-full-access 下（不这样它连源文件都读不到），
 * codex 会一边回 patch、一边顺手把文件改了——那次它给 README 加了一行"oai smoke test"。
 * 边界靠外层沙箱兜不住"工作区内乱写"，只能靠这个对比把越权暴露出来。
 */
const DIRTY_IGNORE = /^(?:\.codex-home\/|worklog\/tasks\/|worklog\/costs\.jsonl|worklog\/shots\/)/

function gitDirty(cwd) {
  const r = spawnSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8', timeout: 10000 })
  if (r.status !== 0) return null
  return (r.stdout ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !DIRTY_IGNORE.test(s.replace(/^[A-Z?!]{1,2}\s+/, '')))
}

/**
 * 补丁的 JSON Schema —— 用 codex 的 `--output-schema` 强制形状。
 * 为什么：只靠 prompt 说"输出 JSON"，模型会给你 markdown 围栏、单引号、尾逗号，
 * 我们得靠 json5lite 容错解析兜着。给 schema 之后它是硬约束，解析几乎不会再失败。
 */
const PATCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['note', 'files'],
  properties: {
    note: { type: 'string', description: '一句话：改了什么、为什么' },
    files: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'content'],
        properties: {
          path: { type: 'string', description: '文件的绝对路径（必须已存在）' },
          content: { type: 'string', description: '该文件的完整新内容，不是 diff' },
        },
      },
    },
  },
}

/**
 * 让 codex 分析失败现场并给出补丁。
 * @param {string} ticketText 工单（含目标/验收标准/失败输出/历史尝试）
 * @param {{cwd?:string, timeoutMs?:number, model?:string, extraContext?:string}} opts
 */
export function proposeFixViaCodex(ticketText, { cwd = process.cwd(), timeoutMs = 600000, model, profile, extraContext = '', bin = CODEX_BIN } = {}) {
  // profile 为空 → 方舟豆包；'ds'/'dsflash' → DeepSeek 官方；'oai' → ChatGPT 会员（走 auth.json，不需要 API key）
  const isOai = profile === 'oai'
  const useDs = profile === 'ds' || profile === 'dsflash'
  const key = isOai ? null : useDs ? deepseekKey() : arkKey()
  if (!isOai && !key) return { ok: false, error: useDs ? '缺 DEEPSEEK_API_KEY（读 ~/.dsh/.credentials.yaml 失败）' : '缺 ARK_API_KEY（读 ~/.dsh/.credentials.yaml 失败）' }
  const modelUsed = model ?? (isOai ? CODEX_OAI_MODEL : profile === 'dsflash' ? 'deepseek-flash' : useDs ? 'deepseek-v4-pro' : CODEX_MODEL)
  const avail = codexAvailable(bin)
  if (!avail.ok) return { ok: false, error: `codex 不可用：${avail.err || '未安装'}` }

  const workDir = mkdtempSync(path.join(tmpdir(), 'codex-patch-'))
  const outFile = path.join(workDir, 'last.json')
  const schemaFile = path.join(workDir, 'patch.schema.json')
  writeFileSync(schemaFile, JSON.stringify(PATCH_SCHEMA))
  const prompt = `${ticketText}\n\n${extraContext ? `补充上下文：\n${extraContext}\n\n` : ''}${JSON_RULE}`
  const started = Date.now()
  const dirtyBefore = gitDirty(cwd)
  const args = ['exec']
  if (profile) args.push('--profile', profile)
  // 会员后端的模型 id 必须显式给：oai profile 文件里写的 gpt-5.2-codex 不被 ChatGPT 账号支持，
  // 靠 toml 会每次都失败（2026-12-04 实测）。
  if (isOai) args.push('-m', modelUsed)
  args.push(
    '--skip-git-repo-check',
    // 2026-12-04 实测：read-only / disk-full-read-access 在 DSH 自己的 seatbelt 沙箱里
    // 起不来嵌套沙箱，codex 只会回「沙箱启动失败，无法读取文件」——它连源文件都看不到，
    // 自然给不出 patch。danger-full-access 不启它自己的沙箱，边界由外层 DSH
    // workspace-write 兜着；再加 git 前后对比，防止它绕过 patch 直接改文件。
    '--sandbox', 'danger-full-access',
    // 每次调用都独立执行，不在 ~/.codex 里堆会话（之前 21 个 rollout 就是这么攒的）
    '--ephemeral',
    '--output-schema', schemaFile,
    '-C', cwd,
    '-o', outFile,
    prompt,
  )
  // CODEX_HOME 指到工作区内的独立目录：default ~/.codex 在受限沙箱里写 sqlite 会报
  // "failed to initialize in-process app-server client: Operation not permitted"（2026-12-01 实测）
  const codexHome = path.join(cwd, '.codex-home')
  try {
    mkdirSync(codexHome, { recursive: true })
    // CODEX_HOME 换了，profile/config 也要跟过去：否则 --profile ds 会报 "profile not found"
    const userCodex = path.join(process.env.HOME ?? '', '.codex')
    if (existsSync(userCodex)) {
      for (const f of readdirSync(userCodex)) {
        // profile 配置要跟过去，否则 --profile ds 报 "profile not found"；
        // auth.json 也要跟过去，否则 codex:oai 在 CODEX_HOME 里找不到登录态，报 not logged in。
        if (!f.endsWith('.toml') && f !== 'auth.json') continue
        const dst = path.join(codexHome, f)
        if (!existsSync(dst)) writeFileSync(dst, readFileSync(path.join(userCodex, f)))
      }
    }
  } catch {
    /* 只读场景下让 codex 自己报错 */
  }
  const proxy = detectProxy()
  const env = {
    ...process.env,
    CODEX_HOME: process.env.CODEX_HOME ?? codexHome,
    ...(isOai ? {} : useDs ? { DEEPSEEK_API_KEY: key } : { ARK_API_KEY: key }),
    // codex 不读 macOS 系统代理，必须显式给；否则只会 Reconnecting 然后超时
    ...(proxy && !process.env.HTTPS_PROXY ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, ALL_PROXY: proxy } : {}),
  }
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env })
  const dirtyAfter = gitDirty(cwd)
  const sideEffects = dirtyBefore && dirtyAfter ? dirtyAfter.filter((f) => !dirtyBefore.includes(f)) : []
  const elapsedMs = Date.now() - started
  const stdout = r.stdout ?? ''
  const stderr = r.stderr ?? ''
  const raw = existsSync(outFile) ? readFileSync(outFile, 'utf8') : stdout
  const tokensMatch = `${stdout}\n${stderr}`.match(/tokens used\s+([\d,]+)/i)

  // 模型经常输出「单引号 + 尾逗号」的伪 JSON，先用严格 JSON，失败再用容错扫描器
  let parsed = null
  try {
    const t = raw.trim()
    const start = t.indexOf('{')
    const end = t.lastIndexOf('}')
    if (start >= 0 && end > start) parsed = JSON.parse(t.slice(start, end + 1))
  } catch {
    parsed = null
  }
  if (!parsed) parsed = extractLoose(raw)
  if (parsed && !Array.isArray(parsed.files) && Array.isArray(parsed.changes)) parsed.files = parsed.changes

  const noChange = Boolean(parsed && Array.isArray(parsed.files) && parsed.files.length === 0)

  /**
   * 失败原因必须能看见。实测 codex 在额度打顶时只往 stderr 打
   * `ERROR: exceeded retry limit, last status: 429 Too Many Requests`，
   * 原实现不提取这条，上层就只剩「codex 失败（）」——排查全靠猜。
   */
  const errorLines = `${stderr}\n${stdout}`
    .split('\n')
    .filter((l) => /^\s*ERROR:/.test(l))
    .map((l) => l.trim())
  let error
  if (!parsed) error = '补丁解析失败（输出里找不到合法 JSON）'
  else if (noChange) error = 'codex 认为无需改文件（files 为空）'
  else if (r.error) error = `codex 调用异常：${r.error.message}`
  else if (r.status !== 0) error = `codex 退出码 ${r.status}`
  // 只在已判定失败时才附加 stderr 的 ERROR 行。成功但 codex 打过 Reconnecting 警告时，
  // error 字段必须保持空，否则上层会把「已拿到补丁」误判成失败（2026-12-01 实测）。
  if (error && errorLines.length > 0) error = `${error}：${errorLines.join(' | ').slice(0, 400)}`
  else if (error && stderr.trim()) error = `${error}：${stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`

  return {
    error,
    ok: Boolean(parsed && Array.isArray(parsed.files) && parsed.files.length > 0),
    reason: noChange ? 'codex 认为无需改文件' : parsed ? undefined : '补丁解析失败',
    note: parsed?.note ?? '',
    files: parsed?.files ?? [],
    elapsedMs,
    exitCode: r.status,
    tokensUsed: tokensMatch ? Number(tokensMatch[1].replace(/,/g, '')) : null,
    model: modelUsed,
    backend: isOai || useDs ? `codex:${profile}` : 'codex:ark',
    // 非空 = codex 自己动了文件（patch 之外的改动）。上层应当把这些改动当"未受审的"，别直接接受
    sideEffects,
    raw: parsed ? undefined : raw.slice(0, 2000),
    stderr: stderr ? stderr.slice(-1500) : undefined,
    warnings: `${stderr}\n${stdout}`
      .split('\n')
      .filter((l) => /^warning:/i.test(l.trim()))
      .map((l) => l.trim().slice(0, 200)),
  }
}
