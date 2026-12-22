/**
 * 一键安装的内核（阶段 9 / v1.4.0）。
 *
 * 为什么要有它：文档里 written 的最高优先缺口是「买家得手动 4 步」。
 * 但安装本身又是一个"会写文件"的动作——所以这里刻意拆成两层：
 *   - 这个文件只做**纯计算**：给定"世界长什么样"（文件在不在、Node 几版、能不能写），
 *     算出「该报什么」和「该做什么」。不碰真实文件系统，selftest 能直接测。
 *   - `worklog/install.mjs` 才是真正落盘的那一层：照着 plan 执行，幂等，可 --check 只看不做。
 *
 * 纪律（和 executor.applyFiles 一致）：只在项目根内动作，不删东西，不覆盖已有文件，
 * 重复跑第二次应该"什么也不用做"。
 */

export const NODE_MIN_MAJOR = 22

/** 核心文件清单：缺任何一个都不算装好。[相对路径, 干什么用的] */
export const REQUIRED_FILES = [
  ['worklog/run.mjs', '唯一入口（子命令见 help）'],
  ['worklog/lib/ledger.mjs', '台账：任务状态机与证据'],
  ['worklog/lib/executor.mjs', '执行器：跑计划、冻结判据'],
  ['worklog/lib/triage.mjs', '分流：direct / lite / full'],
  ['worklog/selftest.mjs', '自测'],
  ['worklog/bench.mjs', '基准尺'],
]

/** 运行时要的目录：不存在就建，存在就跳过。 */
export const REQUIRED_DIRS = [
  ['worklog/tasks', '任务台账（含真实需求，默认不入库）'],
  ['worklog/bench/.run', '基准尺的隔离运行目录'],
]

/** 追加到 .gitignore 的规则，按"块"组织：一块里的规则全在，就整块跳过（不留孤儿注释）。 */
export const GITIGNORE_GROUPS = [
  {
    comment: '# worklog：台账含真实需求与失败记录，默认不入公开仓库',
    rules: ['worklog/tasks/*.md', 'worklog/tasks/*.json', 'worklog/tasks/*.lock', 'worklog/tasks/*/'],
  },
  {
    comment: '# worklog：基准尺的隔离运行目录，每跑一次都变',
    rules: ['worklog/bench/.run/', 'worklog/bench/last-*.json'],
  },
  {
    comment: '# worklog：每个任务的 Git worktree 隔离目录（分支与提交仍由 Git 管理）',
    rules: ['.worktrees/'],
  },
]

/** 展平后的全部行（文档与测试用）。 */
export const GITIGNORE_LINES = GITIGNORE_GROUPS.flatMap((g) => [g.comment, ...g.rules])

/** 从 "v22.1.0" / "22.1.0" 里取主版本号。拿不到就返回 0（当作不满足）。 */
export function majorOf(version) {
  const n = Number(String(version ?? '').trim().replace(/^v/i, '').split('.')[0])
  return Number.isInteger(n) && n > 0 ? n : 0
}

/** Node 版本判定。 */
export function checkNode(version) {
  const major = majorOf(version)
  return major >= NODE_MIN_MAJOR
    ? { level: 'ok', item: 'Node 运行时', detail: `v${String(version).replace(/^v/i, '')}` }
    : {
        level: 'fail',
        item: 'Node 运行时',
        detail: `v${version}，需要 ≥ ${NODE_MIN_MAJOR}（内核用了 ?? / matchAll / Symbol.dispose）`,
        how: 'brew install node　或　nvm install 22 && nvm use 22',
      }
}

/** 文件检查：has(rel) 由调用方提供，测试里可以伪造。 */
export function checkFiles(has) {
  const missing = REQUIRED_FILES.filter(([rel]) => !has(rel))
  if (missing.length === 0) {
    return { level: 'ok', item: '核心文件', detail: `${REQUIRED_FILES.length} 项齐全` }
  }
  return {
    level: 'fail',
    item: '核心文件',
    detail: `缺 ${missing.length} 项：${missing.map(([rel]) => rel).join('、')}`,
    how: '看起来装的是一个不完整的拷贝：把 worklog/ 整个目录重新拷一份',
  }
}

/** 可写性检查。 */
export function checkWritable(ok) {
  return ok
    ? { level: 'ok', item: '目录可写', detail: '台账、证据、面板都能落盘' }
    : { level: 'fail', item: '目录可写', detail: '写不进去：台账与证据都无法落盘', how: '换一个目录，或修一下权限' }
}

/** package.json 体检：缺失不致命（install 会补），有问题只是 warn。 */
export function checkPackage(pkg, { packVersion } = {}) {
  if (!pkg) {
    return { level: 'warn', item: 'package.json', detail: '没有（安装会补一个最小版，让「零依赖」可被机器验证）' }
  }
  const r = checkPackageJson(pkg, { packVersion })
  return r.ok
    ? { level: 'ok', item: 'package.json', detail: `v${pkg.version} · 0 依赖 · engines.node ${pkg.engines?.node ?? '未写'}` }
    : { level: 'warn', item: 'package.json', detail: r.problems.join('；') }
}

/** git 仓库检查——只影响"能不能回滚"，不致命。 */
export function checkGit(inRepo) {
  return inRepo
    ? { level: 'ok', item: 'git 仓库', detail: '在仓库里：rollback 与越权检测可用' }
    : {
        level: 'warn',
        item: 'git 仓库',
        detail: '不在 git 里：只能文件级回滚，codex 越权检测（sideEffects）失效',
        how: 'git init && git add -A && git commit -m "baseline"',
      }
}

/**
 * 汇总体检。
 * @param {{nodeVersion:string, has:(rel:string)=>boolean, writable:boolean, inGit:boolean, pkg?:object|null, packVersion?:string}} w 世界现状
 * @returns {{ok:boolean, checks:Array<{level:string,item:string,detail:string,how?:string}>, fatal:number, warn:number}}
 */
export function assess(w) {
  const checks = [checkNode(w.nodeVersion), checkFiles(w.has), checkWritable(w.writable), checkGit(w.inGit)]
  // 只有调用方明确给了 pkg 才体检 package.json（selftest 里可以只测前三项）
  if (w.pkg !== undefined) checks.push(checkPackage(w.pkg, { packVersion: w.packVersion }))
  const fatal = checks.filter((c) => c.level === 'fail').length
  const warn = checks.filter((c) => c.level === 'warn').length
  return { ok: fatal === 0, checks, fatal, warn }
}

/** AGENTS.md 模板：只在项目根没有 AGENTS.md 时才写。 */
export function agentsTemplate() {
  return `# AGENTS.md · worklog 工作流约定

> 这个文件是工作流的开关：Agent 每次请求前会加载项目根的 AGENTS.md。
> 关掉：\`node worklog/run.mjs off\`　打开：\`node worklog/run.mjs on\`　看状态：\`node worklog/run.mjs mode\`

## 铁律

1. **非 direct 档任务必须走 \`worklog/run.mjs\`**，不许"直接干完就算交付"。
2. **direct 档**（简单问答/算术/单步操作）不许调用任何外部模型。
3. **没有证据不许说完成**：进 \`COMPLETED\` 前必须有 evidence，且最后一条 PASS。
4. **不许改判据**：plan 时冻结的测试文件/验收脚本被改过 → 直接 FAILED。
5. **不许跳状态**：\`RUNNING → COMPLETED\` 非法，必须先 \`REVIEWING\`。
6. **高危动作先停**：删除/覆盖/密钥/外发/花钱/提权/批量 → \`WAITING_APPROVAL\`，等人批。
7. **不许伪造测试结果、不许虚报完成率**。跑没跑、过没过，照台账写。

## 一条需求的标准走法

\`\`\`bash
node worklog/run.mjs new "<需求>"                 # 分流 + 风险扫描
node worklog/run.mjs contract <id>                # 出任务合同（full 档才需要）
node worklog/run.mjs plan <id> --file plan.json   # 登记计划 + 冻结判据
node worklog/run.mjs exec <id> --auto-repair      # 执行 + 失败自动修（≤3 轮）
node worklog/run.mjs verify <id>                  # 证据全 PASS → REVIEWING
node worklog/run.mjs report <id> --text "…"       # 中文交付报告
\`\`\`

## 改完内核必须跑

\`\`\`bash
node worklog/selftest.mjs   # 单元自测，不许低于当前项数
node worklog/bench.mjs      # 基准尺，9/9 才允许提交
\`\`\`

## 往公开仓库推之前

\`git status\` 不够——已被跟踪的文件 gitignore 管不了。先跑：

\`\`\`bash
git ls-files | grep -iE '\\.bak-|auth\\.json|credential|token|\\.env|secret'
git ls-files | grep -E '\\.(png|jpg|gif)$'
git ls-files | grep 'worklog/tasks/T-'
\`\`\`
`
}

/**
 * package.json 模板。版本号由调用方从 pack.mjs 读出来传入——
 * 这样"版本号只有一个真相"这件事不是靠人记，是靠脚本传。
 */
export function packageJsonTemplate(version = '0.0.0') {
  const pkg = {
    name: 'worklog',
    version,
    private: true,
    description: '把一句自然语言需求变成一条有证据、可审计、能回滚的交付链（零依赖 Node 内核）',
    keywords: ['workflow', 'audit', 'evidence', 'verification', 'agent', 'cli'],
    license: 'SEE LICENSE IN LICENSE',
    engines: { node: `>=${NODE_MIN_MAJOR}` },
    bin: { worklog: 'worklog/run.mjs' },
    scripts: {
      setup: 'node worklog/install.mjs',
      test: 'node worklog/selftest.mjs',
      bench: 'node worklog/bench.mjs',
      doctor: 'node worklog/bootstrap.mjs',
      board: 'node worklog/run.mjs board',
      pack: 'node worklog/pack.mjs',
    },
    dependencies: {},
  }
  return `${JSON.stringify(pkg, null, 2)}\n`
}

/**
 * 算出这次安装要做什么。纯函数：同样的输入永远得到同样的动作列表。
 *
 * @param {{has:(rel:string)=>boolean, readText?:(rel:string)=>string, packVersion?:string}} w
 * @returns {Array<{kind:'mkdir'|'write'|'append', path:string, why:string, content?:string, lines?:string[]}>}
 */
export function planInstall(w) {
  const actions = []
  const has = w.has ?? (() => false)
  const readText = w.readText ?? (() => '')

  for (const [rel, why] of REQUIRED_DIRS) {
    if (!has(rel)) actions.push({ kind: 'mkdir', path: rel, why })
  }

  // 只在缺的时候写，绝不覆盖用户已经改过的规则文件
  if (!has('AGENTS.md')) {
    actions.push({ kind: 'write', path: 'AGENTS.md', why: '工作流开关（缺了等于关着）', content: agentsTemplate() })
  }

  // 让「cat package.json 看依赖 = 0」这句话成立；版本从 pack.mjs 传进来，避免分叉
  if (!has('package.json')) {
    actions.push({ kind: 'write', path: 'package.json', why: '零依赖可被机器校验 + 版本单一来源', content: packageJsonTemplate(w.packVersion) })
  }

  const existing = has('.gitignore') ? readText('.gitignore') : ''
  const existingLines = new Set(existing.split('\n').map((x) => x.trim()))
  const lines = []
  for (const g of GITIGNORE_GROUPS) {
    const missingRules = g.rules.filter((r) => !existingLines.has(r))
    if (missingRules.length === 0) continue // 整块都在：连注释也不加，免得留下孤儿注释
    if (!existingLines.has(g.comment)) lines.push(g.comment)
    lines.push(...missingRules)
  }
  if (lines.length > 0) {
    actions.push({ kind: 'append', path: '.gitignore', why: `防止台账与产物入库（补 ${lines.length} 行）`, lines })
  }

  return actions
}

/** package.json 的体检：让"零依赖"和"版本单一来源"两句话可被机器验证。 */
export function checkPackageJson(pkg, { packVersion } = {}) {
  const problems = []
  if (!pkg) return { ok: false, problems: ['没有 package.json：项目简介里那句「cat package.json 看依赖」跑不通'] }
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
  const depNames = Object.keys(deps)
  if (depNames.length > 0) problems.push(`声明了依赖：${depNames.join('、')}（承诺是 0 依赖）`)
  if (!pkg.engines?.node) problems.push('没写 engines.node（安装脚本按 ≥22 判）')
  if (!pkg.version) problems.push('没写 version（发行包版本号会分叉）')
  if (packVersion && pkg.version && pkg.version !== packVersion) {
    problems.push(`version ${pkg.version} 与 pack.mjs 的 VERSION ${packVersion} 不一致`)
  }
  if (!pkg.scripts?.test) problems.push('没写 scripts.test（npm test 是零成本的入口）')
  return { ok: problems.length === 0, problems }
}
