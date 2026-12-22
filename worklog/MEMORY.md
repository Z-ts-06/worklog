# 经验库（自动生成，别手改；要改就改 memory.json 或走 run.mjs learn）

条目：8　战绩：33

## EXP-001　pitfall　用上 13 次
- 症状：验收脚本被改（工程师改了 test/判据文件让检查通过）｜AssertionError 消失但功能仍错
- 根因：让执行者拥有验收标准文件的写权限，修 bug 退化成改标准
- 对策：plan 时对判据文件算 sha256 冻结，applyFiles 拒写冻结文件，exec 每轮开跑前重算哈希；一旦变化直接 FAILED 不给自动修复机会
- 标签：测试、验收、求和
- 证据：T-20261130-153818-n5h

## EXP-002　pitfall　用上 0 次
- 症状：sleep 5 计划设了 timeoutMs 1000 却 exit=0，超时功能形同虚设
- 根因：计划解析层 parseStepsFile 只保留 {label, cmd}，把 timeoutMs 等字段吞掉了
- 对策：解析层显式白名单透传可选字段并校验类型；断言用「耗时 + exit=124」双判据，不能只看退出码
- 标签：超时、脚本
- 证据：T-20261130-154333-5t9

## EXP-003　pitfall　用上 0 次
- 症状：exec 被杀掉后任务永远拒绝执行：正在被执行（pid xxx），拒绝并发
- 根因：锁在 finally 里释放，进程被外层 SIGKILL 时 finally 不执行，锁文件残留
- 对策：进终态（COMPLETED/FAILED）自动清锁；新增 resume <id> 手动清锁并给出下一步命令
- 标签：脚本
- 证据：T-20261130-154410-5rc

## EXP-004　pitfall　用上 0 次
- 症状：deliver 应用了补丁但 rollback 报「没有可回滚的修改记录」
- 根因：只有自动修复路径 pushJournal，人工 deliver 没写回滚日志
- 对策：deliver 成功应用后也 pushJournal({round:"deliver", applied})，回滚时弹栈可连续回退
- 标签：脚本、重构
- 证据：T-20261130-154421-w32

## EXP-005　pitfall　用上 11 次
- 症状：写个求平均值的工具，带测试｜ac：平均值测试
node avg.test.mjs
<n>
node:run_main:<n>
 triggeruncaughtexception(
 ^

assertionerror [err_assertion]: average([<n>,<n>]) 应为 <n>

<n> !== <n>

 at file
- 根因：average 误返回总和，改为总和除以元素个数以得到平均值。
- 对策：average 误返回总和，改为总和除以元素个数以得到平均值。
- 标签：测试、工具
- 证据：T-20261130-154946-muw、T-20261130-155018-rs4

## EXP-006　pitfall　用上 14 次
- 症状：写个求平均值的工具，带测试｜ac：avg.test.mjs 全部用例通过
node avg.test.mjs
<n>
fail [<n>,<n>] got=<n> want=<n>
fail [<n>,<n>,<n>] got=<n> want=<n>
fail [<n>] got=infinity want=<n>
failed <n> 条
- 根因：把 helper.mjs 中 mean 的分母从 values.length - 1 修正为 values.length，避免单元素时除以 0 得 Infinity，并得到正确平均值。
- 对策：把 helper.mjs 中 mean 的分母从 values.length - 1 修正为 values.length，避免单元素时除以 0 得 Infinity，并得到正确平均值。
- 标签：测试、工具、求和
- 证据：T-20261130-160948-xmw、T-20261130-161215-zl9、T-20261130-161219-plc、T-20261130-161241-rhy、T-20261130-161306-jj8、T-20261130-161658-3q6、T-20261130-161725-hss、T-20261130-162127-1hw

## EXP-007　pitfall　用上 4 次
- 症状：修 demo/calc 的 divide：应当做除法（codex:ds 端到端）｜calc.test.mjs 全部通过
node calc.test.mjs
<n>
fail divide(<n>, <n>) 期望 <n> 实际 <n>
fail divide(<n>, <n>) 期望 <n> 实际 <n>
fail divide(<n>, <n>) 期望 <n> 实际 <n>
failed <n>
- 根因：将 divide 的实现从乘法修正为除法，使其语义与测试期望一致
- 对策：将 divide 的实现从乘法修正为除法，使其语义与测试期望一致
- 证据：T-20261130-162655-ixg、T-20261201-202115-31c、T-20261201-204144-hqx

## EXP-008　pitfall　用上 3 次
- 症状：冷却期内 auto 应直接跳过方舟（divide 除法）｜calc.test.mjs 全部通过
node calc.test.mjs
<n>
fail divide(<n>, <n>) 期望 <n> 实际 <n>
fail divide(<n>, <n>) 期望 <n> 实际 <n>
fail divide(<n>, <n>) 期望 <n> 实际 <n>
failed <n>
- 根因：将 divide 的实现从乘法改为除法，使测试期望值匹配
- 对策：将 divide 的实现从乘法改为除法，使测试期望值匹配
- 证据：T-20261130-162736-ljv、T-20261130-162824-vp1

## 同类任务速度对比

| 任务 | 次数 | 首次轮数 | 之后平均轮数 | 首次耗时 | 之后平均耗时 | 变快 |
|---|---|---|---|---|---|---|
| 写个求平均值的工具，带测试 | 3 | 1 | 1 | 4466ms | 12921ms | 否 |
| 写个求平均值的工具，带测试（后端=�� | 4 | 1 | 1 | 3680ms | 16780ms | 否 |
| 写个求平均值的工具，带测试（auto） | 2 | 1 | 1 | 21567ms | 4687ms | 否 |
| 写个求平均值的工具，带测试（额度受限自动改派演示） | 2 | 1 | 1 | 69289ms | 75ms | 否 |
| 修 demo/calc 的 divide：应当做除法（codex:ds 端到端） | 2 | 1 | 1 | 7036ms | 74ms | 否 |
| 冷却期内 auto 应直接跳过方舟（divide 除法） | 2 | 1 | 1 | 5661ms | 75ms | 否 |
| 全链路复核：divide 应为除法（冷却期，auto） | 2 | 1 | 1 | 3448ms | 71ms | 否 |
| 修 demo/calc 的 divide 应为除法（用豆包 lite 走通全链路 | 2 | 2 | 2 | 23529ms | 85ms | 否 |
| 修 demo/calc 的 divide 应为除法（codex:ds 真实工人验 | 2 | 1 | 1 | 4208ms | 73ms | 否 |
| 升级 worklog v1.4.0：按任务 git worktree 隔离、证据 | 2 | 0 | 0 | 10664ms | 10628ms | 否 |
