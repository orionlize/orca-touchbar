# tb-slots 协议（版本 1）

tb-slotsd 把 Touch Bar 的展示和触摸能力通过本地 Unix socket 暴露给外部程序。外部程序既可以认领 `/etc/tb-slots/config.toml` 里预置的 **slot**，也可以在运行时通过 `set_layout` 动态声明整条 Touch Bar（或某一层）的按钮与 slot 布局，用 SVG 绘制内容并接收触摸事件。硬件驱动、Fn 切层、自动变暗与息屏由守护进程统一处理。

## 连接

- socket：`/run/tb-slots/slots.sock`。root 和 `socket.group`（默认 `tb-slots`）组的成员可以连接。
- 双向都是**每行一个 JSON 对象**（UTF-8，`\n` 结尾，也接受 `\r\n`；空行忽略）。
- 一行最长 1 MiB + 64 KiB，超过就断开连接。
- 同时最多 32 个连接；多出来的会收到 `too_many_clients` 错误，随后被断开。
- 客户端如果不读回复，积压超过 1 MiB 就会被断开。
- 连接后第一条必须是 `hello`，否则其他请求都返回 `hello_required`。
- 守护进程重启后所有状态都会丢失。客户端应当在断线后重连（建议退避 1–5 秒），然后重新 `hello`、`claim`、`render`。

## 请求与回复

请求的格式是 `{"op": "<名字>", "id": <可选>, ...参数}`。

- `id` 可以是数字，或不超过 64 个字符的字符串。回复会原样带回它。
- 带 `id` 的请求成功时回复 `{"ok": true, "id": ..., ...结果}`。
- 不带 `id` 的请求成功时**不回复**，适合高频 `render`。
- 出错**总是**回复 `{"ok": false, "error": "<代码>", "message": "<说明>"}`，请求带了 `id` 时也会带上。
- 回复不保证按请求顺序到达：`render` 要等渲染完才回复。请用 `id` 配对。

### `hello`

```json
{"op": "hello", "version": 1, "client": "orca-agents", "id": 1}
→ {"ok": true, "id": 1, "version": 1, "server": "tb-slotsd 0.1.0",
   "width": 2008, "height": 60, "capabilities": ["slots", "dynamic_layout"]}
```

`client` 是可选的名字，会出现在日志和 `list` 里。`width`、`height` 是整条 Touch Bar 的横屏画布像素尺寸。`capabilities` 标明守护进程支持的能力（如是否开启了 `dynamic_layout`）。版本不对时返回 `unsupported_version`。

### `list`

```json
{"op": "list", "id": 2}
→ {"ok": true, "id": 2,
   "width": 2008, "height": 60, "active_layer": 0, "layers": 2,
   "dynamic_layers": [],
   "slots": [
     {"name": "agents", "width": 1176, "height": 60, "layer": 0,
      "visible": true, "claimed": false, "mine": false, "owner": null}
   ]}
```

- `layer`：0 是默认层，1 是按住 Fn 时的层。
- `visible`：所在层正在显示，并且 Touch Bar 没有熄灭。
- `dynamic_layers`：当前通过 `set_layout` 接管的层列表（含 `layer`、`mine`、`owner`）。

### `claim`

```json
{"op": "claim", "slot": "agents", "persist": false, "id": 3}
→ {"ok": true, "id": 3, "slot": "agents", "width": 1176, "height": 60}
```

- 一个 slot 同一时间只有一个主人。别人已经认领时返回 `slot_taken`。对自己的 slot 再 `claim` 是允许的，可以用来修改 `persist`。
- `persist: false`（默认）：主人断开或 `release` 后，画面立即回到 slot 的占位内容（`fallback_text` 或 `fallback_icon`）。
- `persist: true`：主人走了画面仍然保留，直到 `ttl_ms` 到期、新主人画了新内容或 `clear`，或者守护进程重启。`tb-slots push` 用的就是这种方式。
- 认领成功后紧接着会收到一个 `slot` 事件。

### `release`

```json
{"op": "release", "slot": "agents", "id": 4}  →  {"ok": true, "id": 4}
```

### `render`

```json
{"op": "render", "slot": "agents", "id": 5,
 "svg": "<svg xmlns='http://www.w3.org/2000/svg' width='1176' height='60'>…</svg>",
 "regions": [{"id": "claude", "x": 0, "y": 0, "w": 380, "h": 60}],
 "ttl_ms": 10000}
```

渲染在单独的线程里进行，完成后回复。可能的结果：

| 回复 | 含义 |
|---|---|
| `{"ok": true, "rendered": true, "render_ms": 3}` | 已显示 |
| `{"ok": true, "rendered": false, "superseded": true}` | 还没开始渲染，就被同一 slot 更新的一帧取代了 |
| `{"ok": true, "rendered": false, "render_ms": 3}` | 渲染完时已经过时（slot 被 `clear`、`release`，或重载配置后尺寸变了），没有显示 |
| `{"ok": false, "error": "render_failed", "message": "…"}` | SVG 无法解析 |

**SVG 怎么画：**

- 画布大小以 `claim` 或 `slot` 事件给出的 `width`×`height` 为准，坐标原点在 slot 左上角。宽高或 viewBox 不一致时，会按比例缩放后居中。
- 背景是透明的，下面是黑色。
- **不会加载任何外部资源**（`file:`、`http:` 等引用都会被忽略）。图片请用 `data:` URI 内嵌（PNG、JPEG 可用）。
- 文字使用系统字体（fontconfig），中文可以显示。但 SVG 里的 **emoji 是单色的**。需要彩色图标时，用图形或路径画，或者把 emoji 预先渲染成 PNG，再用 `data:` 内嵌。
- 每个 slot 最多 30 帧/秒。渲染还在排队时又来一帧，旧的那帧会被取代（`superseded`）。所以做动画时可以直接按自己的节奏发，不必等回复。
- `svg` 最大 1 MiB（超过返回 `too_large`）。

**`regions`**（可选）是可点击的区域，坐标单位是 slot 像素，最多 64 个，`id` 长 1–64 字节。

- 触摸事件里会带上手指所在的区域 `id`。区域重叠时，列表中靠前的优先。
- 完全落在 slot 外面的区域会被拒绝（`bad_regions`）；部分超出的可以接受。
- 手指按着某个区域时，守护进程会把这个区域加亮，作为按下反馈。没有区域时加亮整个 slot。可以在配置里用 `press_feedback = false` 关掉。

**`ttl_ms`**（可选，1–86 400 000）：超时后画面回到占位内容，主人收到 `expired` 事件。适合"出错时显示 10 秒"这类场景，客户端崩溃后也不会留下过时的信息。

### `clear`

```json
{"op": "clear", "slot": "agents", "id": 6}  →  {"ok": true, "id": 6}
```

立即回到占位内容，并作废还在排队的 `render`。

### `set_layout`

运行时动态替换指定层（默认 `layer: 0`，即默认层；Fn 层保持不变以免锁死 F1–F12）的布局，无需修改 `/etc/tb-slots/config.toml`。可在配置 `[socket]` 中通过 `allow_dynamic_layout = false` 关闭。

```json
{"op": "set_layout", "layer": 0, "id": 8,
 "buttons": [
   {"text": "esc", "key": "Esc", "width": 1},
   {"slot": "main", "width": 9, "fallback_text": "loading", "wake": true, "press_feedback": true},
   {"icon": "volume_up", "key": "VolumeUp", "width": 1}
 ]}
→ {"ok": true, "id": 8, "layer": 0,
   "slots": [{"name": "main", "x": 168, "y": 0, "width": 1672, "height": 60, "layer": 0, "visible": true}]}
```

- **整条接管**：只传一个 `{"slot": "canvas"}` 即可获得整条 `2008×60` 画布。
- **自动认领**：布局中声明的 `slot` 会自动归当前连接所有，可以直接 `render`，无需再单独 `claim`。
- **混合按键**：可以在自定义布局中混排系统按键（`text` / `icon` + `key`）和空白占位 `{}`。出于安全限制，外部传入的 `icon` 和 `fallback_icon` 只允许简单图标名（字母、数字、`-`、`_`），不允许路径分隔符。
- **自动恢复**：连接断开或调用 `clear_layout` 后，守护进程会立即恢复 `config.toml` 的基础布局。
- **冲突处理**：同一层已有其他客户端持有动态布局时返回 `layout_taken`。

### `clear_layout`

```json
{"op": "clear_layout", "layer": 0, "id": 9}  →  {"ok": true, "id": 9}
```

释放当前连接持有的动态布局并恢复基础配置。`layer` 可省略，省略时清除该连接持有的所有动态层。

### `wake`

```json
{"op": "wake", "id": 7}  →  {"ok": true, "id": 7, "woke": true}
```

让已经变暗或熄灭的 Touch Bar 亮起来，比如 agent 需要用户确认的时候。条件是这个连接持有一个 slot，并且该 slot 的配置允许唤醒（`wake = true`，默认）。每个连接 5 秒内最多生效一次，否则返回 `"woke": false`。没有 slot 时返回 `not_allowed`。

### `debug_touch`（仅测试用）

```json
{"op": "debug_touch", "phase": "down", "x": 300, "y": 30}
```

只在守护进程以 `--headless DIR` 启动时可用，否则返回 `not_allowed`。它模拟手指触摸：`phase` 取 `down`、`move` 或 `up`；`x`、`y` 是整条 Touch Bar 的横屏坐标（2008×60，左上角是 Esc 那一端）。

## 事件

事件没有 `id`，用 `event` 字段区分，只发给相关 slot 的主人。

### `slot`：尺寸或可见性变了

```json
{"event": "slot", "slot": "agents", "width": 1176, "height": 60, "layer": 0, "visible": true}
```

以下情况会发送这个事件：

- 刚认领 slot 后。
- 按住或松开 Fn 切换层后。
- Touch Bar 熄灭或亮起后。
- 配置重载改变了 slot 的位置或尺寸后。尺寸变了时，原来的画面会被丢弃，请按新尺寸重画。

`visible: false` 时可以暂停动画，省电。

### `touch`：手指在 slot 上

```json
{"event": "touch", "slot": "agents", "phase": "down", "x": 100.0, "y": 30.0, "region": "claude", "inside": true}
```

- `phase` 取 `down`、`move`、`up` 或 `cancel`。
- `x`、`y` 是 slot 内的坐标，精确到 0.1。
- `region` 是手指下的区域 `id`；不在任何区域上时为 `null`。
- 手指从 slot 上按下后，可能滑出 slot，此时 `inside` 为 `false`，`region` 为 `null`。
- `move` 最多约 30 次/秒，但跨过 slot 边缘时一定会发。
- 触摸被打断时 `phase` 是 `cancel`，例如中途按下 Fn 切层。

Touch Bar 熄灭时，第一下触摸只负责点亮它，不会发给任何 slot。

### `tap`：一次点击

```json
{"event": "tap", "slot": "agents", "x": 100.0, "y": 30.0, "region": "claude"}
```

按下和抬起都在 slot 内、并且落在同一个区域时才算一次点击。拖到别的区域或拖出 slot 都不算。大多数客户端只需要处理 `tap`。

### `expired`、`revoked`

```json
{"event": "expired", "slot": "agents"}
{"event": "revoked", "slot": "agents"}
```

- `expired`：`ttl_ms` 到期，画面已经回到占位内容，slot 仍归你。
- `revoked`：重载后的配置里已经没有这个 slot，你也不再是它的主人。

## 错误代码

| 代码 | 原因 |
|---|---|
| `bad_json` | 这一行不是合法 JSON |
| `bad_request` | 不是对象、`op` 未知、缺少参数或参数类型不对、`id` 不合规、`ttl_ms` 超出范围 |
| `hello_required` | 还没发 `hello` |
| `unsupported_version` | `hello` 里的版本号不受支持 |
| `too_many_clients` | 连接数已满，随后会被断开 |
| `no_such_slot` | 配置里没有这个 slot |
| `slot_taken` | slot 属于别的连接 |
| `layout_taken` | 目标层已有别的连接持有动态布局 |
| `not_owner` | 还没认领这个 slot 或不持有该动态层 |
| `too_large` | `svg` 超过 1 MiB |
| `bad_regions` | 区域太多、`id` 不合规、宽高不是正数，或完全落在 slot 外 |
| `render_failed` | SVG 无法解析 |
| `not_allowed` | 不允许 `wake`，或者不是 headless 模式却发了 `debug_touch` |

## 示例

用 `socat` 手动试：

```console
$ socat - UNIX-CONNECT:/run/tb-slots/slots.sock
{"op":"hello","version":1,"client":"demo","id":1}
{"ok":true,"id":1,"version":1,"server":"tb-slotsd 0.1.0"}
{"op":"claim","slot":"agents","id":2}
{"ok":true,"id":2,"slot":"agents","width":1176,"height":60}
{"event":"slot","slot":"agents","width":1176,"height":60,"layer":0,"visible":true}
{"op":"render","slot":"agents","id":3,"svg":"<svg xmlns='http://www.w3.org/2000/svg' width='1176' height='60'><rect x='0' y='4' width='300' height='52' rx='10' fill='#1e6f3a'/></svg>","regions":[{"id":"a","x":0,"y":0,"w":300,"h":60}]}
{"ok":true,"id":3,"rendered":true,"render_ms":1}
{"event":"touch","slot":"agents","phase":"down","x":120.5,"y":31.0,"region":"a","inside":true}
{"event":"touch","slot":"agents","phase":"up","x":121.0,"y":30.5,"region":"a","inside":true}
{"event":"tap","slot":"agents","x":121.0,"y":30.5,"region":"a"}
```

命令行工具 `tb-slots` 封装了常见用法（`tb-slots --help`）：

```sh
tb-slots list
tb-slots push agents --text "构建中…" --bg '#7a5a00' --ttl 30
tb-slots listen agents        # 打印触摸事件
```

最小的 Node.js 客户端（会自动重连）：

```js
const net = require("node:net");

function connect(onEvent) {
  const sock = net.createConnection("/run/tb-slots/slots.sock");
  let buf = "";
  const send = (msg) => sock.write(JSON.stringify(msg) + "\n");
  sock.on("connect", () => {
    send({ op: "hello", version: 1, client: "demo" });
    send({ op: "claim", slot: "agents", id: "claim" });
  });
  sock.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.event) onEvent(msg, send);
      else if (msg.ok === false) console.error("tb-slots:", msg.error, msg.message);
    }
  });
  sock.on("error", () => {});
  sock.on("close", () => setTimeout(() => connect(onEvent), 2000));
}

connect((ev, send) => {
  if (ev.event === "slot" && ev.visible) {
    send({
      op: "render", slot: "agents",
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${ev.width}" height="${ev.height}">
              <text x="20" y="40" font-family="Sans" font-weight="bold" font-size="24" fill="#3ddc84">hello</text>
            </svg>`,
      regions: [{ id: "hello", x: 0, y: 0, w: ev.width, h: ev.height }],
    });
  }
  if (ev.event === "tap") console.log("tapped", ev.region);
});
```
