# worklog —— DSH 多 Agent 协作内核（v1.4.0）

零依赖、全 Node、不引 FastAPI/不建数据库。每条任务一个 Markdown 台账，状态机强校验，高危先拦，合同不过不执行。

> **当前实测（2026-12-22）**：自测 **99/99**，基准 **10/10**。下方「四、实测数据（2026-11-30）」是阶段 0 的历史快照，不是今天的数字。
>
> **v1.4.0 新增**：`worktree` 独立分支/目录隔离；内容指纹让代码改动后的旧证据自动失效；`pr` 生成带验证记录的审查草稿（不提交、不推送）；`audit` 在推送前查凭证/台账/截图；`drain --parallel >1` 强制每任务独立 worktree。

## 零、装（一条命令）

```bash
node worklog/install.mjs          # 检查环境 → 建目录 → 写模板 → 跑自测 → 报结论
node worklog/install.mjs --check  # 只看要做什么，不改任何文件
```

幂等：已经装好的目录再跑一次，什么都（动作：无）。不覆盖你改过的 `AGENTS.md`。
版本号的唯一真相是 `pack.mjs` 里的 `VERSION`，`package.json` 由安装脚本按它生成。

## 一、文件构成

| 文件 | 作用 |
|---|---|
| `run.mjs` | **唯一入口**：new / contract / approve / state / evidence / report / plan / exec / repair / deliver / verify / rollback / resume / status / pending / list / show |
| `lib/contract.mjs` | 任务合同 schema + 校验 + 九态状态机 + 合法迁移表 + 执行门禁 |
| `lib/triage.mjs` | 三档分流（direct / lite / full），纯规则、确定性、不花钱 |
| `lib/guard.mjs` | 高危操作识别（删除、覆盖、系统配置、外发、密钥、花钱、提权、改历史、暴露端口、批量） |
| `lib/codex.mjs` | 四个工程师后端：`doubao`（默认直连）/ `codex`（+方舟）/ `codex:ds`（+DeepSeek-V4-Pro）/ `codex:dsflash`；Codex CLI 执行器：只读沙盒读码 → 最后一条消息出 JSON 补丁 → 我们验收后再应用（不直接改盘，保住越界拦截/判据冻结/备份/回滚四道防线） |
| `lib/json5lite.mjs` | 容错 JSON 解析（模型常输出单引号+尾逗号的伪 JSON），纯扫描器、不 eval |
| `lib/cost.mjs` | 成本账本 `costs.jsonl`：每次调模型记 token/思考/耗时，`cost` 汇总；不设单价不编金额 |
| `lib/route.mjs` | 模型路由：按模式/风险/重试轮次决定 `think` 与输出上限（实测开思考约贵 5.5 倍） |
| `lib/board.mjs` | 中文看板生成器 → `board.html`（离线单文件） |
| `lib/memory.mjs` | 经验库：症状→根因→对策，同类任务速度对比（`memory.json` + `MEMORY.md`） |
| `lib/policy.mjs` | 权限分级：命令级 read/write/danger，硬拒 8 条 + 需审批 9 类 |
| `lib/ledger.mjs` | 台账读写：`tasks/<任务号>.md` + `INDEX.md`，原子写、按段插入 |
| `lib/doubao.mjs` | 豆包（火山方舟 Ark）客户端 + 中文需求分析师提示词 |
| `install.mjs` | **一键安装**：体检 → 建目录 → 写模板 → 补 .gitignore → 跑自测 → 报结论（幂等；`--check` 只看不做） |
| `lib/install.mjs` | 安装的纯逻辑：体检项、`.gitignore` 规则块、`AGENTS.md`/`package.json` 模板、动作计划（不碰磁盘，可被自测直接测） |
| `lib/freshness.mjs` | 工作区内容指纹；排除台账/日志/运行目录，改代码才使旧证据过期 |
| `lib/worktree.mjs` | 每任务独立 worktree；脏工作区拒绝移除；生成 PR 草稿；不自动提交/推送 |
| `lib/audit.mjs` | Git 跟踪文件推送前审计；密钥命中不回显原文；精确路径+类型白名单 |
| `selftest.mjs` | 99 项自测，秒级，不联网 |
| `seed-experiences.mjs` | 把前三阶段真踩过的 4 个坑灌进经验库（带任务号证据） |
| `tasks/` `INDEX.md` | 台账与总览 |

## 二、怎么用（一条命令一个动作）

```bash
node worklog/run.mjs new "帮我把桌面那个文件删了"          # 分流+风险扫描+建任务
node worklog/run.mjs new "我想做个记录喝水的小工具"         # 复杂需求会自动转 ANALYZING
node worklog/run.mjs contract <任务号> [--no-think]        # 豆包出合同→校验→落台账（失败自动重写1轮）
node worklog/run.mjs approve <任务号> "用户已同意"          # 人工放行
node worklog/run.mjs state <任务号> RUNNING "开始执行"      # 状态迁移（非法会拒）
node worklog/run.mjs evidence <任务号> "AC1" -- node -e "process.exit(0)"   # 跑一条验收检查
node worklog/run.mjs report <任务号> --text "中文报告"      # 写入最终报告
node worklog/run.mjs exec <任务号> [--auto-repair] [--budget 1800]
node worklog/run.mjs status <任务号>                       # 人话状态：在哪步/证据几条/卡什么
node worklog/run.mjs pending                               # 所有等人工确认的任务
node worklog/run.mjs rollback <任务号>                     # 回滚最近一轮修改（可连续回滚）
node worklog/run.mjs resume <任务号>                       # 异常恢复：清遗留锁 + 下一步
node worklog/run.mjs recall "超时不生效"     # 查经验：按失败现场召回
node worklog/run.mjs learn <任务号>          # 从该任务历史里提炼一条经验
node worklog/run.mjs stats                   # 同类任务"首次 vs 之后"的轮数/耗时对比
node worklog/run.mjs cost [任务号]              # 成本：总 token / 按角色 / 按任务 / 按天
node worklog/run.mjs queue                    # 可执行队列（P0→P2，有计划且无锁）
node worklog/run.mjs drain --parallel 2       # 批量并发执行（每个任务独立子进程，任务锁保护）
node worklog/run.mjs board                    # 生成 worklog/board.html 中文看板
node worklog/run.mjs worktree create <任务号> [--base main]  # 建 .worktrees/<id> + worklog/<id> 分支
node worklog/run.mjs worktree list|status <任务号>
node worklog/run.mjs worktree remove <任务号> [--force]       # 有未提交改动先拒绝；保留分支
node worklog/run.mjs plan <任务号> --file plan.json            # 更新计划会清空旧通过回执
node worklog/run.mjs evidence <任务号> "改后重验" -- node app/check.mjs  # 在任务工作区运行并记录指纹
node worklog/run.mjs pr <任务号> [--base main] [--out 路径]    # 写 tasks/<id>.PR.md
node worklog/run.mjs audit                                   # 查已跟踪的凭证/备份/台账/截图
node worklog/run.mjs list | show <任务号>
```

## 三、已生效的硬约束（都有自测覆盖）

1. **简单任务禁止走合同**：`direct` 档不进豆包，省时省钱。
2. **合同不过不许执行**：缺字段/AC 为空/AC 含"美观·正常"类措辞 → 校验 FAIL，并自动把问题甩回分析师重写一轮。
3. **高危必须先确认**：命中 high 规则 → 任务直接落 `WAITING_APPROVAL`，只认 `approve`。
4. **状态不许跳步**：`RUNNING → COMPLETED` 被拒（必须先 `REVIEWING`）。
5. **没有证据不许完成**：进 `COMPLETED` 前要求存在证据且最后一条为 PASS。
6. **命令级闸门**：计划里每条命令先分级；`sudo`/`rm -rf /`/`curl|sh` 等 8 类硬拒，删除/外发/密钥/花钱等 9 类必须 `approve`，审批按任务隔离不继承。
7. **有歧义不许开工**：合同里 ambiguities 非空 → 停 `WAITING_APPROVAL`，把问题原样抛给用户。
8. **证据会过期**：最后通过的证据绑定工作区内容指纹；之后源码变动、重新 plan、或最后一次证据不是 PASS，都不能验收。写台账/日志/`costs.jsonl` 不改变指纹。
9. **并行先隔离**：`drain --parallel` 大于 1 时，每个任务必先有独立 worktree；未隔离的任务直接拒绝排队。
10. **对外动作仍由人做**：`pr` 只写草稿，`worktree remove` 只移工作区并保留分支；提交、推送、合并、删分支不自动执行。`audit` 是本地启发式体检，不等于完整安全认证。

## 四、实测数据（2026-11-30，真实执行）

| 场景 | 结果 |
|---|---|
| 自测套件 | 23 项通过 / 0 失败 |
| 「算一下 128 乘 37」 | direct → RUNNING → 证据 PASS → REVIEWING → COMPLETED，全程有台账 |
| 「帮我把桌面那个文件删了」 | 命中 destructive-delete → WAITING_APPROVAL，未执行 |
| 「我想做个能记录每天喝水的小工具…」 | full → 豆包 15.1s 出 6 条 AC → 7 个歧义 → WAITING_APPROVAL |
| 非法迁移 RUNNING→COMPLETED | 被拒，提示允许的目标状态 |
| 豆包合同质量 | 首次实测出现 1 条"美观"类 AC → 校验 FAIL；同题重跑即 PASS（模型方差，纠错轮已就位） |

## 五、已知限制（阶段 5 边界）

- 审批是"会话内确认"：`approve` 记的是主控转述，真正的双人复核没接。
- 超时到步骤级与总预算级；单条命令内部卡死要等步骤超时。
- 回滚只覆盖"被改的文件"，命令副作用（装包、发消息、改库）不保证可退。
- 没有沙箱隔离：命令以你的用户权限直跑；隔离等 Codex 接入后走它的 `--sandbox workspace-write`。
- 并发只有"同任务互斥"，没有全局并发上限。
- 经验匹配是文本相似度，不是语义理解；措辞差太远召不回。
- 自动沉淀只覆盖"失败→修复成功"；设计决策仍需人写或 `learn` 补。
- 经验库不跨项目共享；与 DSH 长期记忆（memory / hindsight）还没打通。
- 成本只记 token，不含价格表（设 `COST_PRICE_IN/OUT` 才算钱）；并发仅单机、上限 6。
- 领域模板（网页/小程序/数据/文档各自的必填验收项）尚未实现。
- Codex 走「补丁回传」模式，不让它直接写盘；代价是它拿不到写权限、也不能自己跑测试验证，真伪仍由我们的冻结检查裁决。
- Codex 对未知模型会打 `Model metadata ... not found` 警告（fallback 元数据），暂未标定它的上下文/输出上限。
- 看板是静态快照，要刷新就再跑一次 `board`。
- 豆包原生 provider 路由已配置但受会话级授权限制，当前走 HTTP 适配器（两条路都可切换）。

---

# 阶段 2：执行器 + 自动纠错闭环

## 新增能力

| 子命令 | 作用 |
|---|---|
| `plan <id> --file plan.json` | 登记执行计划（`[{"label":"AC1","cmd":"node x.test.mjs"}]`），同时**哈希冻结计划里出现的判据文件** |
| `exec <id> [--auto-repair] [--max 3]` | 跑计划；失败自动开工单；`--auto-repair` 时由豆包充任工程师产出补丁并重跑 |
| `repair <id>` | 只生成工单，交给外部工程师（主控派子代理） |
| `deliver <id> --json patch.json` | 应用工程师产出（`{"note","files":[{path,content}]}`）并回到可重跑状态 |
| `verify <id>` | 证据全部 PASS → `REVIEWING` |

## 纠错纪律（都有测试覆盖）

1. **失败即停**：计划多步时，一步失败不再跑后面（避免假通过）。
2. **重试上限 3 轮**：超过即 `FAILED`，停下等人。
3. **同类失败连续 2 次 → 强制换策略**：失败指纹（抹掉数字/路径/时间）用于判定，工单里明确写"禁止按上一轮思路微调"。
4. **同类失败连续 3 次 → 判定无效直接停手**，不烧钱硬试。
5. **验收判据冻结**：`plan` 时对判据文件做 sha256；`exec` 前校验，被改过 → 直接 FAILED（改考卷不算修 bug）。
6. **补丁合规门**：越界路径、`.git/`、台账内核、冻结判据一律拒绝；被拒原因回灌进下一轮工单继续迭代（不是直接放弃）。

## 三种工程师后端（对主控是同一个补丁格式）

- `--auto-repair`：豆包 pro 直接产出补丁（零依赖，秒级）
- `repair` + 主控派 DSH 子代理（deepseek 充任）：产出 `/tmp/patch.json` → `deliver`
- Codex 装好后同格式接入（`codex exec` 产出 JSON）

## 实测

| 场景 | 结果 |
|---|---|
| 故意写错的 sum 函数 → 自动修复 | 1 轮修复、4.4 秒、`node demo/sum.test.mjs` 退出码 0 |
| 工程师试图改测试让检查通过 | 被冻结校验拦住（曾真实发生，见阶段 2 报告） |
| 同类失败连续 3 次 | 停手并报"策略无效，需要人工介入" |
| 自测 | 30 项通过 / 0 失败 |

## 工程师后端（阶段 7：自动挑，不用你管）

默认 `--engineer auto`，按「领域 + 第几轮失败」自动选：

| 情形 | 用的后端 |
|---|---|
| 第 1 轮、普通领域 | `doubao` 直连（4s / 约 1.1k tokens，最便宜） |
| 第 1 轮、data / doc | `codex:dsflash`（要读素材，猜不如读） |
| 第 1 轮、高风险 | `codex` |
| 第 2 轮 | `codex`（+方舟豆包 pro，会真读文件） |
| 第 3 轮起 | `codex:ds`（DeepSeek-V4-Pro，深推理兜底） |

撞上方舟额度（`SetLimitExceeded`）时会**同一轮自动改派 `codex:ds`**，并把原因写进台账；两次仍拿不到额度就转 `WAITING_APPROVAL`（不是 FAILED——额度不是代码问题）。

手动指定：

```bash
node worklog/run.mjs exec <任务号> --auto-repair --engineer codex:ds
```

方舟额度打顶时会自动进冷却，冷却期方舟系后端（`doubao` / `codex`）一律改派 `codex:ds`（DeepSeek 额度独立）：

会员后端（ChatGPT 会员登录后可用，消耗订阅内 Codex 额度、不按 API 计费）：

```bash
codex login                                   # 一次性，需代理（https_proxy=127.0.0.1:7897）
node worklog/run.mjs quota --kind oai         # 看会员额度冷却
```

登录后 `codex:oai` 自动排到梯队最前（`~/.codex/oai.config.toml`，只读沙盒）；额度打顶自动冷却并降级到 `doubao`。

```bash
node worklog/run.mjs quota          # 看冷却剩余
node worklog/run.mjs quota --clear  # 额度恢复后立即解除
node worklog/run.mjs quota --mark 30  # 手动标 30 分钟（演练用）
```

codex 调用固定形态：`codex exec --sandbox read-only --ephemeral --output-schema patch.schema.json -C <cwd> -o <out>` ——
只读沙盒（实测 `operation not permitted`，写不了盘）+ 补丁回传，交由 `applyFiles` 过四道防线。
