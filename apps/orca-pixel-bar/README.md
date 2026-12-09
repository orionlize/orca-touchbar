# Orca Pixel Bar (`orca-pixel-bar`)

基于 `tb-slots` Node.js SDK (`sdk/node/index.mjs`) 与 `tb-slotsd` 守护进程开发的 **Obsidian OLED 原生融合 × 像素风 Orca 跨 Session AI Agent 状态条**，直接渲染到 MacBook Pro `2008×60` Touch Bar 上。

## 特性

- **Claude 风格像素小宠物（Clawd，零外部资源，纯 SVG 像素矩阵 `crispEdges`）**：
  - 左侧无边框像素宠物（`18×18` 像素矩阵 3× 放大至 `54×54px`），按状态与工具切换动画与浮标：
    - **执行中 (`working`)**：交替踩步 + 眨眼 + 工具专属浮标（`execute` 闪电、`edit` 铅笔、`read/search` 放大镜、`web` 信号波、`agent` 双星、`think` 星芒）。
    - **等待确认 (`waiting`)**：双手举高招手跳跃 + 红色 `!` 提示 + 自动调用 `client.wake()` 唤醒息屏 Touch Bar。
    - **已完成 (`done`)** / **异常 (`error`)** / **空闲 (`idle`)**：对应笑眼对勾、晕眼汗滴、闭眼漂浮 `zZ`。
- **三级项目 / 会话 / 详情导航（Obsidian OLED）**：
  - 通过 `orca worktree ps --limit 50 --json` 监控所有跨工作树会话（涵盖 `waiting`、`working`、`error` 与 `done`，全部空闲时自动归还系统 Touch Bar）。
  - **L1 项目总览 → L2 项目会话列表 → L3 会话详情**：按 **等待回应 > 当前活跃 worktree 运行中 > 其他运行中 > 异常 > 已完成** 排序。
  - 暗灰无噪卡片（`#1A1B20`）+ 左侧 `3px` 状态色条；`waiting` 会话置顶并以深绯红底（`#2D1116`）+ `4px` 警示条 + 脉冲边框强提醒。
- **`ask` 等待回应：自动切入 + Touch Bar 点选**：
  - 遇到 `waiting` / `ask` 状态时自动唤醒 Touch Bar 并切入对应会话详情页（用户手动返回/切走后本次等待周期内不重复抢占）。
  - 自动解析 `ask_question` / `AskUserQuestion` 参数及终端 TUI 交互菜单（`❯ 1. ...` 光标菜单、编号菜单、`[Y/n]`），在 Touch Bar 上渲染可点选的选项按钮（翡翠绿推荐/确认、蓝灰常规、绯红拒绝/取消）。
  - 终端型 Agent 通过 `orca terminal send` 直接发送原始 PTY 按键完成选择；Orca 原生结构化聊天会话点击后自动聚焦跳转至对应 Orca 窗口。
- **全宽详情遥测带 & 一键聚焦 Orca**：
  - 点击任意会话进入详情态，展示「实时工具命令 + 活跃子任务微胶囊 + 历史完成步骤时间轴」，支持手指横向惯性滑动。
  - 右侧提供 `Focus Orca` 图标键，一键切回 Orca 桌面窗口并定位对应 worktree / 终端。
- **与原生系统键统一的右侧控制区 & 折叠 Dock**：
  - 右侧无描边图标键（`系统` 网格图标 + `Full/Half` 展开收起图标）与原生音量键视觉一致。
  - 切至系统功能条时，左侧保留 1 格像素宠物 Dock 与高对比计数徽章（`!1` / `N`），轻触即回到 Agent 状态条。

## 目录结构

```text
apps/orca-pixel-bar/
├── orca-plugin.json       # Orca trusted-worker 插件清单（随 Orca 自动启停）
├── src/
│   ├── worker.mjs         # Orca 插件入口（activate/deactivate、状态栏与命令）
│   ├── index.mjs          # Touch Bar 主入口、布局切换与触摸事件分发
│   ├── tb-slots-client.mjs# 内置 tb-slots Unix socket 客户端（使插件目录自包含）
│   ├── orca-monitor.mjs   # 跨 Session 轮询、项目聚合、状态归一化与自动切入 ask
│   ├── orca-ask.mjs       # ask/TUI 选项解析与终端 PTY 按键回应分发
│   ├── orca-focus.mjs     # Orca 窗口聚焦与 worktree/终端定位
│   ├── renderer.mjs       # Touch Bar 主渲染器、ask 选项按钮与折叠 Dock 渲染器
│   ├── icons.mjs          # 内联 SVG 线性图标（零外部依赖）
│   ├── pixel-sprite.mjs   # 18×18 Clawd 像素角色与 10×10 工具图标
│   └── scroller.mjs       # 触摸拖拽与惯性滚动器
├── scripts/
│   └── render-preview.mjs # 通过 tb-slotsd --headless 生成真实 2008×60 预览图
├── preview/               # 各状态真实渲染预览 PNG
└── test/
    └── app.test.mjs       # 单元、插件 worker 与 headless 守护进程集成测试
```

## 安装为 Orca 插件 + 常驻 daemon 服务

架构分工：
- **`tb-slotsd.service`（系统常驻服务）**：由 systemd 开机常驻运行，驱动 MacBook Touch Bar 并开放 `/run/tb-slots/slots.sock`（自动替代并 mask `tiny-dfr.service`）。
- **`local.pixel-touchbar`（Orca `trusted-worker` 插件）**：由 Orca 原生插件系统管理——打开 Orca 时自动启动插件 worker 连接 `tb-slotsd`，关闭 Orca 或禁用插件时自动调用 `deactivate()` 归还系统 Touch Bar，同时在 Orca 状态栏展示当前连接与活跃会话数，并支持通过命令 / 设置切换 Full 与 Hybrid 布局。

### 1. 安装常驻 `tb-slotsd` 服务与 Orca 插件

```sh
# 1) 安装 tb-slotsd 系统常驻服务 + 查看插件授权指纹
./scripts/install.sh

# 2) 按提示带上指纹确认安装 Orca 插件（trusted-worker 需要一次 --approve）
orca plugin install ./apps/orca-pixel-bar --approve <fingerprint>
```

也可以开发期直接热加载调试：

```sh
orca plugin dev load ./apps/orca-pixel-bar --approve <fingerprint>
orca plugin logs local.pixel-touchbar
```

> 首次安装 `tb-slotsd` 会把当前用户加入 `tb-slots` 组，需**重新登录一次桌面会话**后，Orca 插件 worker 才有权限连接 `/run/tb-slots/slots.sock`。

### 2. 卸载

```sh
./scripts/uninstall.sh
```

## 手动开发运行方式

### 1. 确保 `tb-slotsd` 守护进程正在运行

```sh
cd daemon && scripts/dev-run.sh
```

或已安装为 systemd 服务时：

```sh
sudo systemctl status tb-slotsd
```

### 2. 启动 Orca 状态条

```sh
cd apps/orca-pixel-bar

# 实时监控所有活跃 Orca 会话（混合模式：保留右侧原生音量键）
npm start

# 整条 2008×60 Touch Bar 接管模式
node src/index.mjs --full

# 演示模式（展示活跃列表与详情遥测态）
npm run demo
```

### 3. 运行测试与生成无硬件预览图

```sh
cd apps/orca-pixel-bar
npm test
node scripts/render-preview.mjs   # 在 preview/ 下输出各状态的真实 tb-slotsd 渲染 PNG
```

## Touch Bar 触摸交互

| 交互区域 / 手势 | 行为 |
|---|---|
| 左侧像素小宠物 | 立即刷新 Orca 状态（`--demo` 模式下循环切换 L1/L2/L3） |
| L1 项目卡片 | 点击进入该项目下的会话列表（L2） |
| L2 会话卡片 | 点击进入该会话的详情遥测带 / `ask` 选择界面（L3） |
| L3 `ask` 选项按钮 | 直接向终端 Agent 发送选择回应（原生聊天会话则跳转 Orca 窗口） |
| L3 左侧返回图标 | 逐级返回（L3 → L2 → L1） |
| L3 右侧跳转图标 | 聚焦 Orca 桌面窗口并定位当前会话 |
| 中间内容区左右滑动 | 横向拖拽 + 惯性滚动浏览更多项目、会话、选项或历史步骤 |
| 右侧网格图标 | 折叠为系统功能条（左侧保留 1 格像素宠物 Dock） |
| 系统条左侧 Dock | 展开回到完整 Orca Agent 状态条 |
| 右侧展开 / 收起图标 | 动态切换整条 `2008×60`（Full）与混合布局（保留音量键） |
