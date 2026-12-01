# 每天喝水（water-tracker）

一个记录每日饮水的小工具：手机浏览器打开就能用，点一下就记一笔，数据只存在本机浏览器里，
不联网、不登录、没有后端。零依赖（纯 HTML/CSS/JS），双击 `index.html` 就能跑。

![390 宽手机效果](../../worklog/shots/water-app-390.png)

## 怎么用

**电脑上**：双击 `index.html`，或拖进浏览器。

**手机上**（同一个 WiFi，最简单的方式）：

```bash
cd apps/water-tracker
python3 -m http.server 8000
```

然后在手机浏览器打开 `http://<你电脑的局域网 IP>:8000`。
查 IP：`ipconfig getifaddr en0`（Mac）。用完 `Ctrl-C` 关掉。

> 为什么不直接发 `index.html` 给手机：微信/QQ 打开本地 html 经常被拦；
> 用上面这条命令起个临时服务，比配一堆东西快。部署到公网不在本项目范围内（见下方设计决定）。

## 数据在哪

`localStorage` 的 `water-tracker/v1` 键，一个 JSON：

```json
{ "goal": 2000, "days": { "2026-12-01": [{ "id": "…", "ml": 250, "at": "08:12" }] } }
```

按日期分桶存（UI 只显示今天），所以以后要加历史/周月统计不需要迁移数据。
清除：浏览器设置里清掉本站数据，或控制台 `localStorage.removeItem('water-tracker/v1')`。

## 验收对照（AC1–AC6 都是自动测的）

| 契约条目 | 怎么验的 | 在哪 |
|---|---|---|
| AC1 点/输 250ml → 累计 250、列表 1 条 | 纯函数 + 真实 DOM 各一遍 | `tests/logic.test.mjs`、`tests/test-dom.html` |
| AC2 连加 200、300 → 累计 500 | 同上 | 同上 |
| AC3 刷新后数据还在 | 写入后重新 `readState` 读回比对；DOM 侧读 localStorage 校验 | 同上 |
| AC4 删除一条 → 累计相应减少 | 同上，点真实删除按钮 | 同上 |
| AC5 iPhone 390×844 无横向滚动 | 同源 iframe 里量 `scrollWidth`（真布局），另有静态断言兜底 | `tests/overflow.html`、`tests/responsive.test.mjs` |
| AC6 0/负数/非数字被拒且提示 | 边界值逐个跑，断言不产生记录 | 同上 |

跑全部验收（三条命令，退出码 0 即通过）：

```bash
node tests/logic.test.mjs        # 逻辑层 8 项
node tests/run-dom-test.mjs      # 真实 Chrome：交互 12 项断言 + 390 宽布局
node tests/responsive.test.mjs   # 响应式与结构 9 项
```

`run-dom-test.mjs` 会自己起一个临时静态服务再关掉——因为 Chrome 默认禁止 `file://` 加载 ES module。

## 设计决定（原需求的 7 个歧义，已由执行方拍板）

| 问题 | 决定 | 理由 |
|---|---|---|
| 是否部署公网生成手机 URL | **不部署**，只用本地/局域网 | 不引入服务器与费用；需要时手机连同一 WiFi 即可 |
| 技术形态 | **纯静态 HTML/JS + localStorage** | 零依赖、零构建、能离线；PWA/小程序对当前需求是过度设计 |
| 每日目标 | **默认 2000ml，带进度条与百分比** | 成本几乎为零，但让"够没够"一眼可见 |
| 喝水提醒/通知 | **不做** | 要权限、要常驻，超出"记录"范围 |
| 历史日期/周月统计/图表 | **UI 只显示今天**，但存储按日期分桶 | 不扩大界面，同时不堵死以后的扩展 |
| 跨设备同步 | **不做** | 需要账号与后端，与"不登录"的约束冲突 |
| 视觉风格 | 简约卡片 + 跟随系统深色 | 手机上不刺眼，无需主题开关 |

## 目录

| 文件 | 作用 |
|---|---|
| `index.html` | 页面结构（唯一入口） |
| `style.css` | 手机优先样式、深色模式、44px 触控目标 |
| `app.js` | 逻辑层纯函数 + DOM 接线（浏览器里 import 即自启动） |
| `tests/logic.test.mjs` | 逻辑层验收（Node，无依赖） |
| `tests/test-dom.html` + `tests/run-dom-test.mjs` | 真实 Chrome 的交互验收 |
| `tests/overflow.html` | 390×844 真布局溢出检查 |
| `tests/responsive.test.mjs` | 响应式与结构静态断言 |
| `tests/seed.html`、`tests/preview-390.html` | 只给截图/预览用的数据种子与移动视口外壳 |

## 已知限制

- 数据跟设备绑定：换手机、清缓存就没了（这是"不登录"的代价）。
- 没有历史视图，只能看今天（数据已经存着，随时可以加）。
- 单次上限 5000ml，超过会被拒（防手滑多打一个 0）。
- `tests/` 里的东西不参与产品运行，删掉不影响使用。
