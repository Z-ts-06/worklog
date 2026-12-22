# worklog

**把一句自然语言需求，变成一条有证据、可审计、能回滚的交付链。** · v1.4.0

![selftest](https://img.shields.io/badge/selftest-99%20passed-brightgreen)
![bench](https://img.shields.io/badge/bench-10%2F10-blue)
![loc](https://img.shields.io/badge/LOC-6%2C916-informational)
![install](https://img.shields.io/badge/install-1%20command-blueviolet)
![deps](https://img.shields.io/badge/dependencies-0-success)

> 零依赖 Node 内核，6,916 行手写代码（含内核、测试与基准），不常驻、不监听端口、不引入数据库。
> 它做的事只有一件：**让"做完了"这句话可被验证。**

---

## 30 秒看懂

```mermaid
flowchart LR
    A["自然语言需求"] --> B{"分流 Triage"}
    B -->|"direct 档"| C["主控直接答<br>0 次模型调用"]
    B -->|"full 档"| D["生成任务合同 JSON"]
    D --> E{"风险评估"}
    E -->|"高危"| F["WAITING_APPROVAL<br>等人批"]
    E -->|"低危"| G["登记计划<br>冻结判据 sha256"]
    G --> H["执行"]
    H --> I{"失败？"}
    I -->|"是"| J["开工单归因<br>工人修复 上限 3 轮"]
    J --> H
    I -->|"否"| K["收集证据"]
    K --> L{"证据全 PASS？"}
    L -->|"否"| M["判 FAILED<br>不许说完成"]
    L -->|"是"| N["REVIEWING → COMPLETED"]
    N --> O["写经验库<br>recall 可检索"]
```

**六个不可跳过的状态**：`PENDING → ANALYZING → PLANNING → RUNNING → REVIEWING → COMPLETED`
`RUNNING → COMPLETED` 是非法跳转，代码里直接抛错。

![看板](docs/board-header.png)

> 中文实时看板：任务状态、证据过/败、计划步数、token 累计一屏可见。只读台账，5 秒轮询。

---

## 我用三个真实事故解释它为什么存在

### 故事一：我的测试骗了我一个月

基准案例 `b2-fix` 的断言是「至少产生 1 条 FAIL 证据」。

它一直通过。直到我把代码搬到隔离目录跑，才发现在那里 `exec` 必然 `ENOENT` 崩溃——而**崩了也满足"至少 1 条 FAIL"**。

于是这个案例长期**假阳性**：它从来不是在测"失败能否被发现"，而是在测"程序会不会崩"。

修法两条：
```js
// 1. 让路径不依赖调用方 cwd
const WORKLOG_ROOT = process.env.WORKLOG_DIR ?? dirname(fileURLToPath(import.meta.url))

// 2. 断言"失败的方式对不对"，而不只是"失败了"
assert(existsSync(ticketPath), '必须真的生成工单文件')
```

**教训**：任何只断言「失败」的测试，都必须同时断言「失败的方式对不对」。这条后来写进了项目的铁律。

### 故事二：模型说"我不改文件"，然后改了

`codex` 在某次调试中一边返回补丁，一边**顺手给 README 加了一行**（不破坏功能，但越权）。

光靠 prompt 写"禁止修改文件"防不住。所以加了一道机械检查：

```js
// 调用前后对比 git 工作区，把越权改动挖出来
const sideEffects = gitDirty(cwd).filter(f => !DIRTY_IGNORE.test(f))
if (sideEffects.length) log('⚠ 模型越权修改：', sideEffects)
```

现在返回结构里永远带 `sideEffects` 字段。**非空就必须人工看一眼**，不靠信任，靠比对。

同样的问题在对照实验里复现了：`codex:oai` 修好 bug 后，顺手把源码注释删了。

### 故事三：中文文件名让发行包在 Windows 上全变乱码

打包脚本跑得好好的，包也生成了。直到有人提醒：macOS 自带的 Info-ZIP 3.0 **不支持 `-UN=UTF8`**：

```
zip error: Invalid command arguments (short option 'N' not supported)
```

不加 UTF-8 标记，`移植说明.md` 到了 Windows 解压就变 `移�?说�??.md`。

解法不是加参数（没有可用参数），是**改结构**：先把文件按映射表拷进 stage 目录（顺便把中文名换成 `PORTING.md`），再整目录压缩。

```js
const RENAME = { '移植说明.md': 'PORTING.md', '记忆-关键事实.md': 'KEY-FACTS.md' }
```

**教训**：跨平台问题不会在你自己的机器上出现。它只会在客户那里出现。

---

## 它实际能干什么

```bash
node worklog/run.mjs new "帮我做个记录每天喝水的小工具"   # 建任务、分流、扫风险
node worklog/run.mjs contract T-2026…                     # 生成结构化合同（含歧义清单）
node worklog/run.mjs plan T-2026… --file plan.json         # 登记计划 + 冻结判据
node worklog/run.mjs exec T-2026… --auto-repair            # 执行 + 失败自动修（≤3 轮）
node worklog/run.mjs verify T-2026…                        # 证据全 PASS 才进 REVIEWING
node worklog/run.mjs report T-2026… --text "…"             # 中文交付报告
```

从「能跑」走到「敢交付」的护栏：

```bash
node worklog/run.mjs worktree create T-2026…              # 独立分支 + 独立目录，隔离执行
node worklog/run.mjs worktree status T-2026…              # 看工作区与未提交改动
node worklog/run.mjs worktree remove T-2026… [--force]    # 脏工作区先拒绝；保留分支
node worklog/run.mjs pr T-2026… --base main               # 生成可审查 PR 草稿，不自动提交/推送
node worklog/run.mjs audit                                # 推送前查凭证/台账/截图；不回显密钥
```

每条通过证据会绑定工作区内容指纹。之后源码再变，旧 PASS 自动失效；只写台账、经验库或日志不会让证据变旧。`worktree` 隔离工作目录，分支隔离提交历史，命中“新改动”不等于“新证据”。

维护与观测：

```bash
node worklog/install.mjs     # 一键安装（体检 → 建目录 → 写模板 → 自测）
node worklog/selftest.mjs    # 99 项自测
node worklog/bench.mjs       # 10 条基准尺，约 7 秒出结果
node worklog/bootstrap.mjs   # 移植体检（换机器先跑这个）
node worklog/run.mjs board   # 中文实时看板
```

---

## 四个设计取舍（为什么"不做什么"更难）

### 不引入数据库

台账就是 Markdown 文件 + 一个 JSON 索引。

理由：`grep` 能查、`git diff` 能看、出问题能手改。引入 SQLite 会让"审计"从 `cat` 变成"写查询"，把简单问题复杂化。

代价：并发靠文件锁，超过 10 个并发进程会退化。**这个上限我接受，也写在文档里。**

### 不自动部署自己的改进

系统会从失败里提炼经验（`learn`），但**不会自动修改自己的执行规则**。

理由：没有基准尺和归因之前，"自我进化"等于"自我退化且无法察觉"。现在 `bench` 9 条案例就是闸门——改内核必须让它们仍全过。

### 不让模型决定验收标准

判据在执行前就被冻结成 sha256。执行后如果判据文件变了，直接判 `FAILED`，不管测试结果多漂亮。

理由：改考卷比答错更常见，也更难发现。

### 不让过期的证据放行

进入验收前，把最后一次通过证据的工作区指纹与当前源码比对。改代码后没重跑、或重跑后仍失败，都不放行；验收计划一改，旧回执立即清空。理由：昨天的 PASS 只能证明昨天的代码。

---

## 可验证的数据

| 指标 | 数字 | 命令 |
|---|---|---|
| 内核自测 | 99 项全过 | `node worklog/selftest.mjs` |
| 基准尺 | 10/10，6.7s | `node worklog/bench.mjs` |
| 真实任务台账 | 38 条真实任务，成功率 82.4%（探针 11 条不计） | `node worklog/run.mjs stats` |
| 代码量 | 6,916 行（含测试/基准），0 依赖 | `find worklog -name '*.mjs' \| xargs wc -l` |

三方模型对照实验（同一 bug，8 条判据）：

| 执行者 | 正确率 | 耗时 | Token | 越权行为 |
|---|---|---|---|---|
| 主控直做 | 8/8 | ~15s | 0 | 无 |
| DeepSeek | 8/8 | 41.3s | 59,824 | 无 |
| ChatGPT 会员 | 8/8 | 55.3s | 33,137 | 顺手删了源码注释 |

结论写在文档里：**差异不在正确率，在代价和越权风险。**

---

## 快速开始

```bash
# 1. 装（一条命令：体检 → 建目录 → 写模板 → 跑自测；幂等，不覆盖你改过的 AGENTS.md）
node worklog/install.mjs          # --check 只看要做什么，--verify 再跑基准尺

# 2. 自己复核一遍（不需要 API Key、不联网）
node worklog/selftest.mjs         # 期望：通过 99 项
node worklog/bench.mjs            # 期望：10/10

# 3. 跑一条最简单的
node worklog/run.mjs new "算一下 12 乘 12"
```

最小可用组合：**Node ≥ 22 + 一个模型 API Key**。不需要 codex 也能用（只是复杂任务干不了）。

---

## 目录

```
worklog/
├── run.mjs              唯一入口（含 worktree / pr / audit）
├── install.mjs          一键安装（幂等，装完自动自测）
├── lib/                 21 个模块
│   ├── triage.mjs       分流：direct / lite / full
│   ├── contract.mjs     合同生成与校验
│   ├── policy.mjs       三档权限（自动 / 确认 / 授权）
│   ├── executor.mjs     执行 + 证据收集
│   ├── ticket.mjs       失败工单
│   ├── codex.mjs        三个工人后端（豆包 / DeepSeek / ChatGPT）
│   ├── ledger.mjs       台账与归因
│   ├── switch.mjs       总开关
│   ├── freshness.mjs    工作区内容指纹 + 证据新鲜度门禁
│   ├── worktree.mjs     独立工作目录、清理保护、PR 草稿
│   ├── audit.mjs        推送前审计（凭证/台账/截图）
│   └── install.mjs      安装的纯逻辑（体检项/模板/动作计划，不碰磁盘）
├── selftest.mjs         99 项
├── bench.mjs            10 条基准（含证据过期回归）
└── tasks/               任务台账（**不入库**：含真实需求与失败记录）
```

---

## 已知局限

诚实列出来，因为它们决定了这套东西的适用边界：

- **没有多用户**：两人同时用会覆盖台账
- **一键安装只在 macOS 实测**：Linux 理论可跑，Windows 没跑过
- **Windows 未实测**：代理检测有分支但没跑过
- **不是常驻服务**：没有后台进程，不监听端口
- **模型能力不保证**：它管的是流程，不是模型有多聪明

---

## 许可证

源码可见，**供学习与非商业使用**。商业使用（含转售、二次分发、付费课程）需单独授权，见 [LICENSE](LICENSE)。

---

## 背景

个人项目，用于研究「AI 写完代码之后，我怎么确认它真的做完了」这个问题。
所有失败案例都保留在台账里——包括我自己写错的测试。
