# 本项目工作约定（AGENTS.md · DSH 每次会话自动加载）

> 这个文件就是"工作流的开关"：DSH 的 `dsh-agent-instructions` 会在每次请求前加载项目根 `AGENTS.md`。
> 想关掉：删掉本文件或改名为 `AGENTS.md.off`。没有别的开关。

## 这是什么项目

`worklog/` 是一套**命令行任务内核**（零依赖 Node，不常驻、不监听端口、不会自动接管对话）。
它做的事：把一句自然语言需求变成"合同 → 分流 → 高危拦截 → 执行 → 证据 → 验收 → 经验"的可审计流程。

**它不是插件、不是面板、没有 GUI。开关就是"有没有人按约定调用它"。**

## 铁律（违反任何一条，等于这套系统不存在）

1. **非 `direct` 档任务，必须走 `worklog/run.mjs`**，不许在会话里"直接干完就算交付"。
2. **`direct` 档（简单问答/算术/单步操作）不许调用任何外部模型**，省时省钱。
3. **没有证据不许说完成**：进 `COMPLETED` 前必须有 `evidence` 且最后一条 PASS。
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

查状态与善后：`status <id>` / `pending` / `resume <id>` / `rollback <id>` / `recall "症状"` / `cost` / `stats` / `board`

**改完内核必须跑两条**：`node worklog/selftest.mjs`（81 项）+ `node worklog/bench.mjs`（9 条案例，基线见 `worklog/bench/baseline.json`）。bench 退出码 0 = 全部符合预期；它会自动对比上一轮，标出行为翻转与耗时变化。

## 当前外部依赖状态（2026-12-01 实测，变了就更新这里）

| 链路 | 状态（2026-12-01 20:50 实测） | 影响 |
|---|---|---|
| 方舟 `doubao-seed-2-1-pro-260915` | 429（模型激活页「安心体验模式」用量上限，额度剩 12,286/500,000） | 主力不可用，不值得为它充值 |
| 方舟 `doubao-seed-2-1-lite-260915` | ✅ 200 可用，剩 495,876/500,000 | **当前分析师实际可用的模型** |
| DeepSeek 官方 | ✅ 200（新 key 已写入 `~/.dsh/.credentials.yaml`） | `codex:ds` / `codex:dsflash` 可用 |
| Codex CLI | ✅ 0.172.0，`codex exec --profile ds` 已跑通（4.28s 修好一个 bug） | `codex:ds` 是当前最强的工人后端 |
| Codex 官方会员 | ⛔ 未登录（等 Plus） | `codex:oai` 暂不可用 |
| 体检命令 | `node worklog/ping-ark.mjs`（退出码 0=全通） | 每次改配置后先跑这个 |
| 环境体检 | `node worklog/env-check.mjs`（`--fix` 加固） | 插件下载慢/装不上时先跑这个；registry 已切 npmmirror（7.7s → 0.36s） |

**推论**：可用的组合是「lite 出合同 + codex:ds 改代码 + direct 档自处理」。`codex:ds` 的 `CODEX_HOME` 必须指到工作区并把 `~/.codex/*.toml` 一起拷进去，否则会静默回退到已限额的 pro（表现为 `Reconnecting 1/5…5/5`，不是网络问题）。

## 目录地图

| 路径 | 作用 |
|---|---|
| `worklog/run.mjs` | 唯一入口（25 个子命令） |
| `worklog/lib/` | 16 个模块：contract/triage/guard/policy/executor/ticket/codex/route/quota/cost/memory/board/ledger/doubao/json5lite/engineer |
| `worklog/tasks/` + `INDEX.md` | 任务台账（存量见 INDEX） |
| `worklog/selftest.mjs` | 81 项自测，改任何代码后必须跑，不许低于 81 |
| `worklog/bench.mjs` + `worklog/bench/cases/` | 基准尺：9 条内核行为案例，改内核前后对比用 |
| `阶段8-基准尺.md` | 基准尺的设计、案例来源、覆盖盲区 |
| `worklog/costs.jsonl` | 成本账本 |
| `审计报告-02-现状与路线.md` | 现状真相 + 六阶段路线 |
| `阶段1-清单.md` | 当前阶段可执行清单 |

## 不许做

- 不许为了"看起来在跑"而跳过 `evidence` 或手写 `COMPLETED`。
- 不许引入数据库 / 消息总线 / FastAPI / 多进程编排（已有替代：台账 + 任务锁 + `workflow`）。
- 不许在没有 bench 与归因的情况下做"自动部署/自我进化"。
- 不许把 API Key 写进代码、日志、台账、Git。
