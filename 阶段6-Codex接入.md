# Codex 接入 —— 从"豆包顶班"换成"真工程师"

实施时间：2026-11-30　｜　结论：**已接通，真实跑通两次端到端纠错**

## 一、先回答"要不要下载"

要。阶段 0 审计时查过：`which codex` 空、`npm ls -g` 只有 skillhub 和 ark-cli、`~/.codex` 不存在。所以这一步是**先装、再配、再验、最后才接线**。

## 二、四步真实过程

### ① 装

```bash
npm i -g @openai/codex     # added 2 packages in 16s
codex --version            # codex-cli 0.172.0
```

装完在 `/opt/homebrew/bin/codex`，全局可用。

### ② 配（用已有方舟 Key，不写明文）

`~/.codex/config.toml`：

```toml
model = "doubao-seed-2-1-pro-260915"
model_provider = "ark"
approval_policy = "never"
sandbox_mode = "workspace-write"

[model_providers.ark]
name = "Ark (Doubao / 火山方舟)"
base_url = "https://ark.cn-beijing.volces.com/api/v3"
env_key = "ARK_API_KEY"          # 只引用环境变量名，密钥从 ~/.dsh/.credentials.yaml 取
wire_api = "responses"
stream_idle_timeout_ms = 600000
```

### ③ 验（踩了两个坑）

**坑 1：`wire_api = "chat"` 已被废弃。**
```
Error loading config.toml: `wire_api = "chat"` is no longer supported.
How to fix: set `wire_api = "responses"` in your provider config.
```
0.172.0 只认 Responses 协议。先单独验证方舟支不支持——`POST /api/v3/responses` 返回正常（`object: "response"`、`usage.input_tokens: 52`），于是改 `responses`。

**坑 2：模型输出的"JSON"不是 JSON。**
codex 有时把补丁写成 JS 对象字面量风格：
```
{'note': '修复 average 除以了 length-1 …', 'files': [{'path': '…
```
单引号 + 尾逗号，`JSON.parse` 直接失败 → 我的适配器判成"codex 失败"，悄悄回退豆包。**这是最阴的一类 bug：功能看着正常，实际主力没上场。**

对策：新增 `worklog/lib/json5lite.mjs`，手写扫描器解析单/双引号、尾逗号、无引号键、`\uXXXX` 转义。**刻意不用 eval**——输入来自模型，eval 等于把执行权让出去。解析失败返回 `null`，宁可报错也不猜。

### ④ 接线（`worklog/lib/codex.mjs`）

```bash
codex exec --skip-git-repo-check --sandbox read-only -C <项目目录> -o <patch.json> "<工单 + 输出纪律>"
```

- **只读沙盒**：它能读全部代码、能跑命令，但**写不了盘**。
- **补丁回传**：补丁走它最后一条消息 → 我们的 `applyFiles` 应用，四道防线（越界拒绝、判据冻结、原文件备份 `*.bak-<ts>`、可回滚）一个不落。
- **为什么不让它直接改**：它改盘就绕过备份和回滚，出事没法退。

命令行开关：

```bash
node worklog/run.mjs exec <任务号> --auto-repair --engineer codex [--no-fallback]
# 不写 --engineer 时仍是豆包（默认后端不变），codex 失败默认回退豆包并留痕
```

## 三、实测（两次真实端到端）

**任务 A** `T-20261130-160948-xmw`（`--engineer codex --no-fallback`，豆包不许兜底）：

| 项 | 结果 |
|---|---|
| 原始失败 | `FAIL [2,4] got=6 want=3`、`FAIL [10] got=Infinity`（分母写成了 `length-1`） |
| 修复轮次 | 1 轮 |
| 耗时 | **14.1 s** |
| codex tokens | 3,291 |
| 改动范围 | 只有 `demo/avg.mjs`（`/ (numbers.length - 1)` → `/ numbers.length`） |
| 验收脚本 | sha256 `6e1f821c…` **未变**（判据哈希在跑前跑后一致） |
| 台账留痕 | `工程师=codex(doubao-seed-2-1-pro-260915) 第 1 轮：将平均值的除数从元素个数减 1 改为元素个数…｜改动 /Users/ts/Documents/agent协作/demo/avg.mjs｜14s` |
| 最终状态 | RUNNING → REVIEWING → **COMPLETED** |

**任务 B** `T-20261130-160712-cpy`：同样一次修好，codex 顺手把 `for (let i…)` 改成 `for…of`，测试未动。

**能力边界也看到了**：我让它看已经修好的代码，它返回 `files: []` + "两者均无缺陷且各自测试全部通过，因此无需修改任何文件"——不乱改，这点比上次"改考卷"的豆包工程师靠谱。

## 四、当前自测：62 项全过

新增 4 项：伪 JSON（单引号+尾逗号）能解、代码块围栏能剥、半截坏对象返回 `null` 不瞎猜、`codexAvailable()` 能报版本。

## 五、诚实清单

- **默认后端仍是豆包**：`--engineer codex` 才切。要不要反过来（codex 常态、豆包兜底）取决于你用多少——codex 一次 14 s、3300 tokens，豆包一次约 4–19 s、1100–1600 tokens，豆包更便宜但改代码能力弱。建议：**编程类走 codex，合同/分析类走豆包**，我可以按 `triage` 的领域自动选。
- **codex 拿不到写权限**，所以它不能自己跑测试验证，只有我们重跑冻结检查才算数。这是有意的。
- **`Model metadata ... not found` 警告**还在：codex 不认识 `doubao-seed-2-1-pro-260915`，用 fallback 元数据。可补 `model_context_window` / `model_max_output_tokens` 消掉。
- **登录方式**：现在靠 `ARK_API_KEY` + 方舟 OpenAI 兼容端点。要用官方 ChatGPT 额度就 `codex login`，但那是另一套计费。

---

# 六、那 DeepSeek 呢（2026-11-30 补测）

问得对——DeepSeek 有两种完全不同的用法，我两条都实测了。

## 6.1 两条路，别混

| 路 | 说明 | 现在能不能用 |
|---|---|---|
| **DSH 原生 provider** | DSH 自己就有 `deepseek-official`（`deepseek-flash` / `deepseek-v4-pro`），子代理可直接指定 | ✅ 一直可用，零配置 |
| **Codex 后端** | 把 codex 指到 DeepSeek 官方 API，让它当"真工程师" | ✅ 今天配通了 |
| 方舟上的 deepseek | `deepseek-v4-pro-ga-260813` | ❌ `ModelNotOpen`——账号 2116118776 没开通，要去方舟控制台开通 |

顺带纠正一个认识：**DeepSeek 官方 API 是支持 `/responses` 的**（实测 HTTP 200），所以 codex 0.172 的 Responses-only 限制不挡它。但注意 `wire_api = "chat"` 是死的，只能 responses。

## 6.2 配置（新版 codex 要求 profile 拆文件）

老写法 `[profiles.ds]` 写在 `config.toml` 里会被拒绝：
```
--profile `ds` cannot be used while config.toml contains legacy `profile = "ds"` or `[profiles.ds]` config
```
改成独立文件：`~/.codex/ds.config.toml`（v4-pro）、`~/.codex/dsflash.config.toml`（flash），调用时 `codex exec --profile ds`。

`~/.codex/config.toml` 里只需保留两个 provider 定义：

```toml
[model_providers.ark]
base_url = "https://ark.cn-beijing.volces.com/api/v3"
env_key  = "ARK_API_KEY"
wire_api = "responses"

[model_providers.deepseek]
base_url = "https://api.deepseek.com"
env_key  = "DEEPSEEK_API_KEY"
wire_api = "responses"
```

`DEEPSEEK_API_KEY` 本机 `/Users/ts/.dsh/.credentials.yaml` 里就有（DSH 自己用的那份），所以**不用你再给 key**。

## 6.3 四个后端同题对比（同一 bug、同一冻结测试）

场景：`average()` 分母写成 `length - 1`，4 条断言里 3 条红。每个后端各自新建任务、恢复 bug 后跑，`--no-fallback` 禁止兜底。

| 工程师后端 | 结果 | 耗时 | tokens | 备注 |
|---|---|---|---|---|
| `doubao`（直连 HTTP，默认） | PASS | **4 s** | 1,142 | 最省钱，改代码靠"猜+试" |
| `codex`（codex+方舟豆包 pro） | PASS | 21 s | 3,961 | 会自己 grep、会读测试 |
| `codex:ds`（codex+DeepSeek-V4-Pro） | PASS | 20 s | 11,381 | 推理更啰嗦，改得稳 |
| `codex:dsflash`（codex+DeepSeek-V4.1-Flash） | PASS | **9 s** | 19,112 | 快但来回次数多，总 token 反而最高 |

**四者全部 PASS，且 `demo/avg.test.mjs` 的 sha256 全程保持 `6e1f821c…` 没被动过**——防线对每个后端都生效。

⚠️ **tokens 横比不公平**：codex 每轮会把工具输出、文件内容整段塞回上下文，DeepSeek 的分词也和豆包不同。所以这张表看"能不能干、干多久"，不能当价格表用。要算钱得各自套各自单价（`COST_PRICE_IN/OUT`）。

## 6.4 我的选型建议（按活分工，不搞一刀切）

| 任务类型 | 用谁 | 理由 |
|---|---|---|
| 合同 / 需求分析 / 歧义澄清 | `doubao` 直连 | 15 s 出结构化合同，最便宜，本来就不需要读代码 |
| 普通 bug 修复、单文件改动 | `doubao` 直连（默认） | 4 s / 1142 tokens，够用 |
| 需要读多文件、要重构、要查依赖 | `codex`（方舟豆包 pro） | 会自己找文件，21 s 划算 |
| 难题 / 前两轮修不掉 | `codex:ds`（V4-Pro） | 推理更深，愿意开思考 |
| 便宜但要快 | `codex:dsflash` | 9 s 出结果，但 token 别指望省 |

命令行就是换一个参数：

```bash
node worklog/run.mjs exec <任务号> --auto-repair --engineer codex:ds --no-fallback
node worklog/run.mjs exec <任务号> --auto-repair --engineer codex:dsflash
```

## 6.5 还剩的坑

- **`Model metadata not found` 警告**：codex 不认识豆包模型名，用 fallback 元数据。DeepSeek 侧我在 `ds.config.toml` 里写了 `model_context_window = 1048576`、`model_max_output_tokens = 65536` 消掉了；豆包这边同理可补。
- **codex 内部也能读图**（`deepseek-flash/v4-pro` 都声明 image 输入），但现在走补丁回传，用不上。
- **DeepSeek 侧 `effort` 支持 low/high/max**，我没接进 `route.mjs`；目前只按"开不开思考"分档。
