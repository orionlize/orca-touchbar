# `tb-slots` Node.js / TypeScript SDK

零依赖的 Node.js / TypeScript 客户端库，用于基于 `tb-slotsd` 开发自定义 Touch Bar 展示内容与交互。

## 核心能力

- **两种开发模式**：
  - **动态布局模式（推荐）**：调用 `setLayout(buttons)` 在运行时自定义整条 Touch Bar（或任意混排系统按键与自定义 SVG 画布），程序退出或调用 `clearLayout()` 后自动恢复默认配置，无需修改 `/etc/tb-slots/config.toml`。
  - **固定插槽模式**：调用 `claim(slot)` 认领配置文件里预先划好的 slot，适合与其他插件共享同一层。
- **自动重连**：`tb-slotsd` 重启后按指数退避（1s–5s）自动重连并触发 `ready` 事件。
- **交互与渲染辅助**：内置 `pillBar()` 帮助快速生成带热区（`regions`）的按钮条 SVG；支持 `wait: false` 实现 30fps 无阻塞动画帧推送。

## 快速开始

```js
import { TouchBarClient, pillBar } from "./index.mjs";

const client = new TouchBarClient({ client: "my-touchbar" });

client.on("ready", async () => {
  // 动态接管默认层：左侧保留 Esc，中间放自定义画布，右侧保留音量键
  const layout = await client.setLayout([
    { text: "esc", key: "Esc", width: 1 },
    { slot: "main", width: 9 },
    { icon: "volume_down", key: "VolumeDown", width: 1 },
    { icon: "volume_up", key: "VolumeUp", width: 1 },
  ]);

  const { width, height } = layout.slots[0];
  const { svg, regions } = pillBar(width, height, [
    { id: "build", label: "Build", bg: "#1e6f3a" },
    { id: "test", label: "Run Tests", bg: "#264f78" },
  ]);
  await client.render("main", { svg, regions });
});

client.on("tap", (ev) => {
  console.log("clicked:", ev.slot, ev.region);
});

await client.connect();
```

如果想**完全接管整条 `2008×60` Touch Bar**，只需要在 `setLayout` 里放一个 slot：

```js
await client.setLayout([{ slot: "canvas", width: 1 }]);
```

## 运行示例与测试

```sh
# 1. 构建守护进程
cd ../../daemon && cargo build

# 2. 运行 SDK 集成测试（自动启动 headless tb-slotsd）
cd ../sdk/node && npm test

# 3. 运行交互示例（连接真机或 headless socket）
node examples/agent-bar.mjs     # 完整 AI Agent 状态条示例（支持动画、点击交互与整条/混合布局切换）
node examples/custom-bar.mjs    # 极简 pillBar 按钮条示例
```

协议完整说明见 [daemon/docs/protocol.md](../../daemon/docs/protocol.md)。
