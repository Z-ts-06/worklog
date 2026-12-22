# 本项目工作约定（AGENTS.md · DSH 每次会话自动加载）

> 这个文件就是"工作流的开关"：DSH 的 `dsh-agent-instructions` 会在每次请求前加载项目根 `AGENTS.md`。
> **开关命令**：`node worklog/run.mjs off`（改名成 AGENTS.md.off，下一轮起不再加载）/ `on`（改回来）/ `mode`（看现在开没开）。
> 手动改名也一样有效，命令只是帮你记着"为什么关的"。关掉不影响台账和面板。

## 这是什么项目

`worklog/` 是一套**命令行任务内核**（零依赖 Node，不常驻、不监听端口、不会自动接管对话）。
它做的事：把一句自然语言需求变成"合同 → 分流 → 高危拦截 → 执行 → 证据 → 验收 → 经验"的可审计流程。

**它不是插件、不是面板、没有 GUI。开关就是"有没有人按约定调用它"。**

## 铁律（违反任何一条，等于这套系统不存在）

1. **非 `direct` 档任务，必须走 `worklog/run.mjs`**，不许在会话里"直接干完就算交付"。
2. **`direct` 档（简单问答/算术/单步操作）不许调用任何外部模型**，省时省钱。
3. **没有证据不许说完成**：进 `COMPLETED` 前必须有 `evidence` 且最后一条 PASS；最后通过的证据须与当前工作区指纹一致（改源码后旧证据失效，必须重跑；只写台账/日志不失效）。
4. **不许改判据**：`plan` 时冻结的测试文件、验收脚本被改过 → 直接 FAILED，不算修好。
5. **不许跳状态**：`RUNNING → COMPLETED` 非法，必须先 `REVIEWING`。
6. **高危动作先停**：删除/覆盖/密钥/外发/花钱/提权/批量 → 落 `WAITING_APPROVAL`，等人批。
7. **不许伪造测试结果、不许虚报完成率**。跑没跑、过没过，照台账写。

## 一条需求的标准走法

```bash
node worklog/run.mjs new "<需求>"              # 分流 + 风险扫描，返回任务号
node worklog/run.mjs contract <id>             # 豆包出合同（自动校验，失败重写 1 轮）
node worklog/run.mjs approve <id> "用户已同意"   # 有歧义/有高危时才需要
node worklog/run.mjs plan <id> --file plan.json # 登记执行计划（同时冻结判据）
node worklog/run.mjs exec <id> --auto-repair   # 执行 + 失败自动开工单修复（上限 3 轮）
node worklog/run.mjs verify <id>               # 证据全 PASS → REVIEWING
node worklog/run.mjs report <id> --text "…"    # 中文交付报告
```

证据命令带 `&&`/`|` 这类运算符时必须加 `--shell`：`node worklog/run.mjs evidence <id> "标签" -- --shell "cmd1 && cmd2"`（不加会被拦下并提示，不会被当成程序名）。

**需要隔离或准备开 PR 时**（v1.4.0）：`worktree create <id> [--base rev]` 创建独立目录 `.worktrees/<id>` + 分支 `worklog/<id>`，之后 `plan/exec/evidence/verify/repair/deliver/rollback` 都自动在该任务工作区执行；`worktree status <id>` 看脏状态；`worktree remove <id> [--force]` 脏工作区先拒绝，移除后保留分支。`pr <id> [--base main]` 只写 `worklog/tasks/<id>.PR.md`（What/Why/How tested/Risks），**不自动提交、推送、合并、删分支**。`drain --parallel >1` 要求每个任务先有独立 worktree。推送前可跑 `node worklog/run.mjs audit`（零依赖检查已跟踪文件中的凭证/备份/台账/截图，不回显密钥；人工确认项可登记在 `worklog/audit-allowlist.json`，只按 path+type 放行）。

查状态与善后：`status <id>` / `pending` / `resume <id>` / `rollback <id>` / `recall "症状"` / `cost` / `stats` / `board`

**改完内核必须跑两条**：`node worklog/selftest.mjs`（99 项）+ `node worklog/bench.mjs`（10 条案例，含 `10-stale-evidence` 证据过期回归；基线见 `worklog/bench/baseline.json`）。bench 退出码 0 = 全部符合预期；它会自动对比上一轮，标出行为翻转与耗时变化。

## 当前外部依赖状态（2026-12-01 实测，变了就更新这里）

| 链路 | 状态（2026-12-01 20:50 实测） | 影响 |
|---|---|---|
| 方舟 `doubao-seed-2-1-pro-260915` | 429（模型激活页「安心体验模式」用量上限，额度剩 12,286/500,000） | 主力不可用，不值得为它充值 |
| 方舟 `doubao-seed-2-1-lite-260915` | ✅ 200 可用，剩 495,876/500,000 | **当前分析师实际可用的模型** |
| DeepSeek 官方 | ✅ 200（新 key 已写入 `~/.dsh/.credentials.yaml`） | `codex:ds` / `codex:dsflash` 可用 |
| Codex CLI | ✅ 0.172.0，`codex exec --profile ds` 已跑通（4.28s 修好一个 bug） | `codex:ds` 是当前最强的工人后端 |
| Codex 官方会员 | ✅ 已登录（2026-12-04 实测，`codex:oai` 出过真补丁） | 可用，但每次调用必须凑齐四件套，见下 |
| 体检命令 | `node worklog/ping-ark.mjs`（退出码 0=全通） | 每次改配置后先跑这个 |
| 环境体检 | `node worklog/env-check.mjs`（`--fix` 加固） | 插件下载慢/装不上时先跑这个；registry 已切 npmmirror（7.7s → 0.36s） |

**推论**：可用的组合是「lite 出合同 + codex:ds 改代码 + direct 档自处理」。`codex:ds` 的 `CODEX_HOME` 必须指到工作区并把 `~/.codex/*.toml` 一起拷进去，否则会静默回退到已限额的 pro（表现为 `Reconnecting 1/5…5/5`，不是网络问题）。

### `codex:oai`（ChatGPT 会员）四件套 —— 缺一条就静默失败

1. **模型 id 必须是 `gpt-6.2-sol`**。`gpt-5-codex` / `gpt-5.1-codex` / `gpt-5.2` / `gpt-5.2-codex` 全部报 `model is not supported when using Codex with a ChatGPT account`。改 `CODEX_OAI_MODEL` 环境变量即可。
2. **必须注入代理**：`HTTPS_PROXY=http://127.0.0.1:7897`。codex 是 Rust 二进制，不读 macOS 系统代理；不注入就只会在 `Reconnecting 5/5` 后超时，看起来像"会员没生效"。`detectProxy()` 已自动从 `scutil --proxy` 解析。
3. **`CODEX_HOME` 指到工作区 `.codex-home`，并拷 `auth.json`**。登录态在 `~/.codex/auth.json`；只拷 `*.toml` 会报 not logged in。
4. **`--sandbox danger-full-access`**。`read-only` / `disk-full-read-access` 在 DSH 自己的 seatbelt 里起不来嵌套沙箱，codex 连源文件都读不到，只会回"沙箱启动失败"。

**代价与风险**：一次读文件+出补丁约 96s / 2.5–3.4 万 tokens；且在 danger-full-access 下 codex **会一边回 patch 一边顺手改文件**（实测给 README 加了一行）。`proposeFixViaCodex` 现在用 git 前后对比把这类越权改动放进返回值的 `sideEffects` 字段——**非空就必须人工看一眼，别直接接受**。

## 目录地图

| 路径 | 作用 |
|---|---|
| `worklog/run.mjs` | 唯一入口（子命令见 help，含 on/off/mode 总开关及 worktree/pr/audit） |
| `worklog/lib/` | 21 个模块：contract/triage/guard/policy/executor/ticket/codex/route/quota/cost/memory/board/ledger/doubao/json5lite/engineer/switch/freshness/worktree/audit/install |
| `worklog/tasks/` + `INDEX.md` | 任务台账（存量见 INDEX） |
| `worklog/selftest.mjs` | 99 项自测，改任何代码后必须跑，不许低于 99 |
| `worklog/bootstrap.mjs` | 移植体检：换机器/换目录后先跑它（`--verify` 会真跑自测与基准尺）；只报告不安装 |
| `移植说明.md` | 搬到另一台电脑的三步法、实测记录、还没做的四件事 |
| `工作流移植方案.md` | 交付说明书：交付清单/三种部署形态/买家验收 6 条/教学大纲/定价结构/售后分级（打包后在包里叫 `SPEC.md`） |
| `worklog/pack.mjs` | 打发行包：白名单挑文件、中文名转英文、凭证泄密体检（命中即 exit 1） |
| `worklog/bench.mjs` + `worklog/bench/cases/` | 基准尺：10 条内核行为案例，改内核前后对比用 |
| `阶段8-基准尺.md` | 基准尺的设计、案例来源、覆盖盲区 |
| `worklog/costs.jsonl` | 成本账本 |
| `审计报告-02-现状与路线.md` | 现状真相 + 六阶段路线 |
| `阶段1-清单.md` | 当前阶段可执行清单 |
| **`记忆-关键事实.md`** | **长期底稿：为什么这么定、踩过什么坑、可信基线数字。新会话先读这份，不要重新推导。** |
| `agent-presets/` | 三角色 agent preset bundle（analyst / engineer / verifier），`plugin_manager install_bundle` 安装 |

## 往公开仓库推之前（2026-12-04 的教训）

**只看 `git status` 不够。** 未跟踪文件会被 .gitignore 挡住，但**已在基线 commit 里的东西 gitignore 管不了**。

推之前必须做三步全量审计：

```bash
git ls-files | grep -iE '\.bak-|auth\.json|credential|token|\.env|secret'   # 备份与凭证
git ls-files | grep -E '\.(png|jpg|gif)$'                                    # 截图（可能含真实需求文字）
git ls-files | grep 'worklog/tasks/T-'                                        # 台账（含真实需求与失败记录）
```

命中就用 `git rm --cached` 移出跟踪（本地文件保留），再补 .gitignore。
**先推后查等于已经泄出去了**，撤回要走 force push，代价大得多。

## 不许做

- 不许为了"看起来在跑"而跳过 `evidence` 或手写 `COMPLETED`。
- 不许引入数据库 / 消息总线 / FastAPI / 多进程编排（已有替代：台账 + 任务锁 + `workflow`）。
- 不许在没有 bench 与归因的情况下做"自动部署/自我进化"。
- 不许把 API Key 写进代码、日志、台账、Git。
