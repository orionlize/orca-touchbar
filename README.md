# Orca Touch Bar (`orca-touchbar`)

把 Apple Silicon MacBook Pro（Asahi Linux）的 `2008×60` Touch Bar 变成 **AI Coding Agent 跨会话状态监控与交互控制条**。

项目由三层组成：
1. **[`daemon/`](daemon/README.md) (`tb-slotsd` / `tb-slots`)**：从零用 Rust 编写的 Touch Bar 守护进程，替代 `tiny-dfr` 驱动屏幕、背光、Fn 切层与系统媒体键，并通过 Unix Socket（`/run/tb-slots/slots.sock`）开放动态布局、SVG 帧渲染与触摸/拖拽事件协议。
2. **[`sdk/node/`](sdk/node/README.md) (`tb-slots` Node.js SDK)**：零依赖的 Node.js / TypeScript 客户端库，支持动态布局接管、固定插槽、自动重连与高帧率动画推送。
3. **[`apps/orca-pixel-bar/`](apps/orca-pixel-bar/README.md) (Orca Pixel Touch Bar 插件)**：面向 [Orca](https://github.com/stably-orca) 的 `trusted-worker` 插件，采用 **Obsidian OLED × 像素风小宠物（Clawd）** 设计，实时汇总跨工作树 AI Agent 状态，并支持在 Touch Bar 上直接点击回应 `ask` 提问。

---

## 实机渲染预览

| 视图 | 2008×60 Touch Bar 渲染效果 |
|---|---|
| **L1 项目总览** | ![Projects List](apps/orca-pixel-bar/preview/01-projects-list.png) |
| **L2 项目会话列表** | ![Project Sessions](apps/orca-pixel-bar/preview/02-project-sessions.png) |
| **L3 实时执行进度** | ![Detail Progress](apps/orca-pixel-bar/preview/03-detail-progress.png) |
| **L3 等待回应（`ask` 交互选择）** | ![Detail Waiting Ask](apps/orca-pixel-bar/preview/05-detail-waiting.png) |
| **系统键栏 + 像素宠物 Dock** | ![System Dock](apps/orca-pixel-bar/preview/07-system-dock.png) |

---

## 核心功能

### 1. 像素小宠物（Clawd）与状态感知
- 纯 SVG 像素矩阵（`18×18` 3× 缩放至 `54×54px`，零外部素材），随当前焦点 Agent 状态实时切换动画与工具浮标：
  - **执行中 (`working`)**：踩步眨眼 + 工具浮标（命令闪电、编辑铅笔、检索放大镜、网页信号波、子任务双星等）。
  - **等待回应 / 确认 (`waiting`)**：举手跳跃 + 红色 `!` 提示 + 自动唤醒息屏 Touch Bar。
  - **已完成 (`done`) / 异常 (`error`) / 空闲 (`idle`)**：笑眼对勾、晕眼汗滴、漂浮 `zZ`。

### 2. 三级导航与横向惯性滑动
- **L1 项目列表（`projects`）**：按仓库/项目聚合跨 worktree 会话，展示待确认 / 运行中 / 异常 / 已完成计数徽章与最高优先级会话摘要。
- **L2 会话列表（`project_sessions`）**：展开单个项目下的所有活跃及已完成会话，按 **等待回应 > 当前活跃 worktree 运行中 > 其他运行中 > 异常 > 已完成** 排序。
- **L3 详情遥测带（`detail`）**：展示当前执行的命令/工具、活跃子任务微胶囊与历史步骤时间轴，支持手指横向拖拽与惯性滚动。
- **一键跳转 Orca**：详情页右侧提供 `Focus Orca` 按钮，点击直接切回 Orca 桌面窗口并定位对应 worktree / 终端（支持 Niri / Hyprland / Sway / X11 / macOS）。

### 3. `ask` 等待回应：自动切入 + Touch Bar 直接点选
- **自动切入**：任意会话进入 `waiting` / `ask` 状态时，Touch Bar 自动唤醒、从最小化系统键栏切回并直接进入该会话详情页（若用户手动点返回或切走，本次等待周期内不再重复抢占）。
- **Touch Bar 选项卡片**：自动解析 `ask_question` / `AskUserQuestion` 参数以及终端 TUI 交互菜单（`❯ 1. ...` 光标菜单、编号菜单、`[Y/n]` 确认），以翡翠绿（推荐/确认）、蓝灰（常规）、绯红（拒绝/取消）渲染可点按钮，支持横向滚动。
- **选择回应**：
  - **终端型 Agent**（Claude Code / Codex / Antigravity CLI 等）：通过 `orca terminal send` 直接发送原始 PTY 按键序列完成选择，并在按钮上即时展示 `已回应: <选项>` 反馈。
  - **Orca 原生结构化聊天会话**：点击选项自动聚焦跳转至对应 Orca 窗口供确认。

### 4. 系统键融合与无感生命周期
- **混合 / 全宽切换**：默认混合布局保留右侧原生音量键，可一键切换 `2008×60` 全宽接管，也可折叠为完整系统媒体键条并在左侧保留 1 格像素宠物 Dock。
- **随 Orca 自动启停**：作为 Orca `trusted-worker` 插件运行，打开 Orca 自动连接 `tb-slotsd`，无活跃会话或关闭 Orca 时自动归还系统 Touch Bar。

---

## 架构概览

```text
┌───────────────────────────┐      orca worktree ps / terminal read & send
│   Orca Desktop / CLI      │◄────────────────────────────────────────────┐
│  (local.pixel-touchbar)   │                                             │
└─────────────┬─────────────┘                                             │
              │ trusted-worker (apps/orca-pixel-bar)                      │
              │ Unix Socket JSON-Lines + SVG + Touch/Tap events           │
              ▼                                                           │
┌───────────────────────────┐      DRM / Backlight / libinput / uinput    │
│    tb-slotsd (systemd)    │─────────────────────────────────────────────┘
│  /run/tb-slots/slots.sock │──► MacBook Pro 2008×60 Touch Bar 硬件
└───────────────────────────┘
```

---

## 快速安装

> 当前已在 Asahi Linux（Apple Silicon MacBook Pro 13" M1）验证；依赖 Rust stable 及 cairo / pango / librsvg / libinput / libudev 开发包，Node.js >= 20。

```sh
# 1. 构建并安装常驻 tb-slotsd systemd 服务（自动替代并 mask tiny-dfr.service）
./scripts/install.sh

# 2. 按脚本输出的授权指纹安装 Orca 插件
orca plugin install ./apps/orca-pixel-bar --approve <fingerprint>
```

> 首次安装会将当前用户加入 `tb-slots` 组，需**重新登录一次桌面会话**后插件 worker 才有权连接 `/run/tb-slots/slots.sock`。

### 卸载

```sh
./scripts/uninstall.sh
```

---

## 开发、演示与测试

### 1. 运行交互式 Demo（真机 Touch Bar）

```sh
# 若已安装实机插件，需先临时禁用以释放 layer 0
orca plugin disable local.pixel-touchbar

# 启动交互演示（默认直接进入带 3 个可点选项的 waiting ask 会话）
cd apps/orca-pixel-bar
npm run demo

# 测试完成后重新启用实机插件
orca plugin enable local.pixel-touchbar --approve <fingerprint>
```

### 2. 运行全部测试

```sh
# Daemon 单元与动态布局集成测试
cd daemon && cargo test

# Node SDK 集成测试（自动拉起 headless tb-slotsd）
cd ../sdk/node && npm test

# Orca Pixel Bar 单元、插件 worker 与 headless 渲染测试
cd ../../apps/orca-pixel-bar && npm test
```

### 3. 无硬件渲染预览图

```sh
cd apps/orca-pixel-bar
node scripts/render-preview.mjs
```

---

## 目录结构

```text
.
├── daemon/                  # Rust Touch Bar 守护进程 (tb-slotsd) 与 CLI (tb-slots)
│   ├── docs/protocol.md     # Unix Socket 协议规范
│   └── README.md
├── sdk/node/                # 零依赖 Node.js / TypeScript SDK 与示例
│   └── README.md
├── apps/orca-pixel-bar/     # Orca Pixel Touch Bar 插件（trusted-worker）
│   ├── src/                 # 监控、ask 解析与回应、SVG 渲染、焦点跳转、惯性滚动
│   ├── preview/             # 2008×60 实机效果预览 PNG
│   └── README.md
├── scripts/                 # 一键安装 / 卸载脚本
└── docs/                    # 需求与设计文档
```
