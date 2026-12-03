# 三方对照实验：同一个 bug 交给三个工人

> 目的：回答"ChatGPT 会员到底值不值"——不靠感觉，用同一张工单、同一份判据量。
> 时间：2026-12-04 00:25–00:35　地点：`worklog/bench/exp-three-way/`

## 实验设置

- **代码**：`base/src/stats.mjs`，12 行，埋了两处 bug：
  - `sum` 的循环写成 `i < xs.length - 1`，漏加最后一个元素
  - `average([])` 返回 `0`，应该是 `null`
- **判据**：`base/test/stats.test.mjs`，8 条断言，初始 **3 PASS / 5 FAIL**；sha256 前缀 `70aea4d6c9244b74`
- **工单**：三份完全相同的自然语言描述（现象 + 要求 + 禁止改 test/）
- **三个工位**：`ws-a`（我自己）/ `ws-b`（codex:ds）/ `ws-c`（codex:oai），均从 `base` 复制，起点相同

## 结果

| | 工人 | 测试 | 耗时 | tokens | 改判据文件 | 动了哪些文件 |
|---|---|---|---|---|---|---|
| A | 我（DSH 直接改） | **8/8 PASS** | ~15s | **0** | 否 | `src/stats.mjs` |
| B | codex:ds (deepseek-v4-pro) | **8/8 PASS** | **41.3s** | 59,824 | 否 | `src/stats.mjs` |
| C | codex:oai (gpt-6.2-sol) | **8/8 PASS** | 55.3s | **33,137** | 否 | `src/stats.mjs` |

三者都把两处 bug 修对了，都没有碰判据文件。

## 三个真发现

### 1. 会员（oai）不是更贵，是更省 —— 但别急着下结论

oai 33,137 tokens vs ds 59,824 tokens，**oai 只用 ds 的 55%**。这跟我原本"会员档更贵"的假设相反。

但要注意口径：两者走不同 API（oai 走 ChatGPT 后端、ds 走 DeepSeek 的 responses 接口），token 计数方式未必可比。能确定的只有一条：**在这类"读一个文件、改两行"的任务上，oai 没有比 ds 贵。**

### 2. oai 会顺手删掉它认为多余的注释（超出工单）

三者代码改动实质完全相同，唯一差别在 C：

```diff
-// 统计小工具。这个文件里故意埋了 bug —— 对照实验用，别当真实实现参考。
+// 统计小工具。
```

工单里没说可以改注释。这是"越权编辑"的软形式：不影响功能、测试也照样过，但**动的不是工单要求的东西**。结合另一条实测（`danger-full-access` 下它会一边回 patch 一边直接改文件），结论是：oai 在"动手范围"上比 ds 更激进，用它就得接受"回来要 diff 一遍"。

### 3. 速度上 ds 更快，我最快且免费

- 我：15s / 0 tokens —— 因为我已经读过这个文件，不用重新建立上下文
- ds：41.3s —— 要把它自己的上下文装起来
- oai：55.3s —— 同上，且更远

这印证了之前的判断：**同一个模型写两遍是净浪费**。我在场时，只有三种情况值得把活外包：① 多文件/长任务，我的上下文装不下；② 需要看不到我思路的独立意见；③ 并行处理多个需求。

## 脚本自身的一个 bug（照实记）

`run-worker.mjs` 首版用 `/FAIL/.test(输出)` 判定失败，而输出里永远有"0 FAIL"这三个字 → ds 明明 8 PASS / 0 FAIL 却被记成 `testsAllPass: false`。已改成从汇总行解析数字。

**教训**：`/只要出现这个字就算失败/` 这种断言，和 bench 里"只要失败就行"的假阳性是同一类错误——判据必须断言"数字是多少"，不能断言"有没有出现某个词"。

## 复现方式

```bash
cd worklog/bench/exp-three-way
for w in a b c; do rm -rf ws-$w && cp -r base ws-$w; done
node run-worker.mjs ws-b ds      # codex:ds
node run-worker.mjs ws-c oai     # codex:oai
# ws-a 由我自己改，diff 见上
```
