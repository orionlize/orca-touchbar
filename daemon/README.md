# tb-slots

一个从零写的 Touch Bar 守护进程，用于 Asahi Linux 上的 Apple Silicon MacBook Pro。它代替 tiny-dfr 驱动 Touch Bar，提供 Esc、F1–F12、媒体键、Fn 切层和自动变暗。另外，它在 Touch Bar 上划出若干 **slot**，交给其他程序通过 Unix socket 用 SVG 绘制并接收触摸。第一个使用者是 Orca 的 AI agent 状态插件。

它是独立实现，没有使用 tiny-dfr 的代码，可以和 tiny-dfr 包共存：安装时会把 tiny-dfr 服务 mask 掉，卸载时会恢复。

- `tb-slotsd`：守护进程，以 root 启动，打开屏幕、背光、uinput 和 socket 后降权为 `nobody:input,video`。
- `tb-slots`：命令行客户端，用于查看、推送、设置动态布局和监听 slot。
- 协议：[docs/protocol.md](docs/protocol.md)
- 外部自定义开发 SDK（Node.js / TypeScript）：[../sdk/node/README.md](../sdk/node/README.md)

## 构建

依赖：Rust（stable），以及 cairo、pango、librsvg、libinput、libudev 的开发包。Arch 上这些头文件随库一起安装。

```sh
cargo build --release
cargo test
```

## 在真机上试运行（不安装）

```sh
scripts/dev-run.sh            # 先构建，再用 sudo 运行
scripts/dev-run.sh --debug    # 用 debug 构建
scripts/dev-run.sh my.toml    # 用别的配置
```

这个脚本会：

- 暂停正在运行的 tiny-dfr（或已安装的 tb-slotsd），在前台运行这份代码里的 tb-slotsd。
- 默认使用 `scripts/dev-config.toml`，中间带一个 6 格宽的 `agents` slot。
- 把 socket（`/run/tb-slots/slots.sock`）交给你自己的用户组，所以不用加入 `tb-slots` 组也能直接运行 `tb-slots` 命令。

按 Ctrl-C 退出后，之前暂停的服务会自动恢复。

在另一个终端里试：

```sh
tb=target/release/tb-slots
$tb list
$tb push agents --text "你好 Touch Bar" --bg '#1e6f3a'
$tb listen agents                     # 点一下 slot，看事件
$tb push agents --svg some.svg --ttl 10
```

## 安装

```sh
scripts/install.sh      # 先构建，再用 sudo 安装
scripts/uninstall.sh    # 卸载并恢复 tiny-dfr；加 --purge 同时删除配置和用户组
```

安装内容：

| 文件 | 作用 |
|---|---|
| `/usr/local/bin/tb-slotsd`、`/usr/local/bin/tb-slots` | 程序 |
| `/etc/tb-slots/config.toml` | 配置。已存在就保留，新的默认配置放到 `config.toml.default` |
| `/etc/systemd/system/tb-slotsd.service` | 服务，已 enable |
| `/etc/udev/rules.d/72-tb-slots.rules` | 把 Touch Bar 的触摸设备和屏幕放进单独的 `seat-touchbar`，免得桌面去用它们；屏幕出现时启动服务 |
| `/usr/local/share/doc/tb-slots/` | 文档 |

安装脚本还会：

- 建立 `tb-slots` 组，并把你加进去。需要重新登录后，你会话里的程序才能连接 socket。
- 停止并 mask `tiny-dfr.service`。

日志用 `journalctl -u tb-slotsd -f` 查看。

## 配置

见 [dist/config.toml](dist/config.toml) 里的注释。要点：

- 两层按钮：第一层默认显示，第二层在按住 Fn 时显示。每个按钮是 `text`、`icon`、`slot` 之一，也可以是空白占位；`width` 是它占几格；`key` 是点按时发送的键，可以是组合键。
- 加一个 slot：`{ slot = "agents", width = 6 }`。可选的 `[slots.agents]` 表用来调整占位文字或图标、是否允许唤醒、按下反馈等。
- 保存配置文件后会自动重载。配置有错时保留旧配置，并在日志里说明原因。

## 不接硬件测试

```sh
target/debug/tb-slotsd --headless /tmp/tb --config scripts/dev-config.toml --socket /tmp/tb/slots.sock
```

headless 模式下：

- 画面写到 `/tmp/tb/frame.png`。
- 按键只打印到日志，不真正发送。
- 可以用 `debug_touch` 请求模拟触摸（见协议文档）。

## 已知限制

- 图标从 `/etc/tb-slots/icons`、`/usr/share/tb-slots/icons` 和 `/usr/share/tiny-dfr` 找（`<名字>.svg` 或 `.png`）。如果卸载了 tiny-dfr 包又没有放自己的图标，按钮会以图标名作为文字显示。
- SVG 里的 emoji 是单色的。彩色图标请用图形画，或者把 emoji 渲染成 PNG，用 `data:` URI 内嵌。
- Fn 键是从 seat0 上的键盘读取的。如果使用 input-remapper 之类的工具独占了内置键盘，它们需要把 `KEY_FN` 原样转发出来，Fn 切层才会生效。
- 目前只在 MacBookPro17,1（M1 13"）上开发和测试过。
