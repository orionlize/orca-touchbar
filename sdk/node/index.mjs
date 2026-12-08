import { EventEmitter } from "node:events";
import net from "node:net";

export const DEFAULT_SOCKET = "/run/tb-slots/slots.sock";
export const PROTOCOL_VERSION = 1;

export class TouchBarError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "TouchBarError";
    this.code = code;
    this.detail = message;
  }
}

export class TouchBarClient extends EventEmitter {
  /**
   * @param {{
   *   socketPath?: string,
   *   client?: string,
   *   reconnect?: boolean,
   *   reconnectDelayMs?: number,
   *   maxReconnectDelayMs?: number,
   * }} [options]
   */
  constructor(options = {}) {
    super();
    this.socketPath = options.socketPath || process.env.TB_SLOTS_SOCKET || DEFAULT_SOCKET;
    this.clientName = options.client || "tb-slots-js";
    this.reconnect = options.reconnect ?? true;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 5000;

    this._sock = null;
    this._buf = "";
    this._nextId = 1;
    this._pending = new Map();
    this._closed = false;
    this._reconnectTimer = null;
    this._currentDelay = this.reconnectDelayMs;
    this.serverInfo = null;
  }

  get connected() {
    return this._sock !== null && !this._sock.destroyed && this.serverInfo !== null;
  }

  /** Connects and completes the `hello` handshake. */
  connect() {
    this._closed = false;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;

    if (this._sock && !this._sock.destroyed) {
      return Promise.resolve(this.serverInfo);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const sock = net.createConnection(this.socketPath);
      this._sock = sock;
      this._buf = "";

      const failInitial = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      sock.on("connect", () => {
        this._currentDelay = this.reconnectDelayMs;
        this._request({
          op: "hello",
          version: PROTOCOL_VERSION,
          client: this.clientName,
        })
          .then((info) => {
            this.serverInfo = info;
            if (!settled) {
              settled = true;
              resolve(info);
            }
            this.emit("ready", info);
          })
          .catch((err) => {
            failInitial(err);
            sock.destroy();
          });
      });

      sock.on("data", (chunk) => {
        this._buf += chunk.toString("utf8");
        let nl;
        while ((nl = this._buf.indexOf("\n")) >= 0) {
          const line = this._buf.slice(0, nl).trim();
          this._buf = this._buf.slice(nl + 1);
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch (err) {
            this.emit("error", err);
            continue;
          }
          this._onMessage(msg);
        }
      });

      sock.on("error", (err) => {
        failInitial(err);
        if (this.listenerCount("error") > 0) {
          this.emit("error", err);
        }
      });

      sock.on("close", () => {
        const wasReady = this.serverInfo !== null;
        this._sock = null;
        this.serverInfo = null;
        this._rejectAllPending(new TouchBarError("disconnected", "connection closed"));
        failInitial(new TouchBarError("disconnected", "connection closed before hello"));
        if (wasReady) {
          this.emit("disconnect");
        }
        if (!this._closed && this.reconnect) {
          this._scheduleReconnect();
        }
      });
    });
  }

  /** Closes the connection and stops auto-reconnect. */
  close() {
    this._closed = true;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    if (this._sock) {
      this._sock.destroy();
      this._sock = null;
    }
    this.serverInfo = null;
    this._rejectAllPending(new TouchBarError("closed", "client closed"));
  }

  _scheduleReconnect() {
    if (this._reconnectTimer || this._closed) return;
    const delay = this._currentDelay;
    this._currentDelay = Math.min(this._currentDelay * 2, this.maxReconnectDelayMs);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this._closed) {
        this.connect().catch(() => {});
      }
    }, delay);
  }

  _rejectAllPending(err) {
    for (const { reject } of this._pending.values()) {
      reject(err);
    }
    this._pending.clear();
  }

  _onMessage(msg) {
    if (typeof msg.event === "string") {
      this.emit(msg.event, msg);
      this.emit("event", msg);
      return;
    }
    if (msg.id !== undefined && this._pending.has(msg.id)) {
      const { resolve, reject } = this._pending.get(msg.id);
      this._pending.delete(msg.id);
      if (msg.ok === false) {
        reject(new TouchBarError(msg.error || "error", msg.message || ""));
      } else {
        resolve(msg);
      }
      return;
    }
    if (msg.ok === false && this.listenerCount("error") > 0) {
      this.emit("error", new TouchBarError(msg.error || "error", msg.message || ""));
    }
  }

  _write(obj) {
    if (!this._sock || this._sock.destroyed) {
      throw new TouchBarError("not_connected", "not connected to tb-slotsd");
    }
    this._sock.write(JSON.stringify(obj) + "\n");
  }

  _request(msg) {
    return new Promise((resolve, reject) => {
      const id = this._nextId++;
      try {
        this._write({ ...msg, id });
      } catch (err) {
        reject(err);
        return;
      }
      this._pending.set(id, { resolve, reject });
    });
  }

  /** Lists bar dimensions, active dynamic layouts, and all slots. */
  list() {
    return this._request({ op: "list" });
  }

  /** Claims an existing slot by name. */
  claim(slot, options = {}) {
    return this._request({ op: "claim", slot, persist: Boolean(options.persist) });
  }

  /** Releases a claimed slot. */
  release(slot) {
    return this._request({ op: "release", slot });
  }

  /**
   * Dynamically replaces a layer's layout on the Touch Bar.
   * Any `{ slot: "..." }` buttons are automatically owned by this client and
   * automatically restored to the base config when `clearLayout()` is called
   * or this client disconnects.
   */
  setLayout(buttons, options = {}) {
    const req = { op: "set_layout", buttons };
    if (options.layer !== undefined) req.layer = options.layer;
    return this._request(req);
  }

  /** Restores the base config.toml layout for `layer` (or all owned layers). */
  clearLayout(options = {}) {
    const req = { op: "clear_layout" };
    if (options.layer !== undefined) req.layer = options.layer;
    return this._request(req);
  }

  /**
   * Renders SVG into an owned slot.
   * Pass `{ wait: false }` for fire-and-forget animation frames (no reply).
   */
  render(slot, { svg, regions, ttlMs, wait = true }) {
    const req = { op: "render", slot, svg };
    if (regions !== undefined) req.regions = regions;
    if (ttlMs !== undefined) req.ttl_ms = ttlMs;
    if (!wait) {
      this._write(req);
      return Promise.resolve(null);
    }
    return this._request(req);
  }

  /** Clears a slot back to its fallback display. */
  clear(slot) {
    return this._request({ op: "clear", slot });
  }

  /** Requests waking a dimmed or sleeping Touch Bar (rate-limited). */
  wake() {
    return this._request({ op: "wake" });
  }

  /** Simulates a touch in `--headless` mode (for automated testing). */
  debugTouch(phase, x, y) {
    return this._request({ op: "debug_touch", phase, x, y });
  }
}

export function escapeXml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Helper to lay out interactive pill buttons evenly across a slot and return
 * both the SVG string and matching hit `regions` for `client.render()`.
 *
 * @param {number} width
 * @param {number} height
 * @param {Array<{
 *   id: string,
 *   label: string,
 *   bg?: string,
 *   fg?: string,
 *   border?: string,
 *   weight?: number,
 * }>} items
 * @param {{ gap?: number, radius?: number, marginY?: number, fontSize?: number }} [style]
 */
export function pillBar(width, height, items, style = {}) {
  const gap = style.gap ?? 10;
  const radius = style.radius ?? 10;
  const marginY = style.marginY ?? 6;
  const fontSize = style.fontSize ?? Math.round(height * 0.4);
  const pillH = Math.max(1, height - marginY * 2);
  const totalWeight = items.reduce((acc, it) => acc + (it.weight ?? 1), 0);

  if (items.length === 0 || totalWeight <= 0) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`,
      regions: [],
    };
  }

  const avail = Math.max(0, width - gap * (items.length - 1));
  const regions = [];
  const parts = [];
  let cursor = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const w =
      i === items.length - 1
        ? Math.max(1, width - cursor)
        : Math.max(1, Math.round((avail * (it.weight ?? 1)) / totalWeight));
    const x = cursor;
    cursor += w + gap;

    const bg = escapeXml(it.bg || "#2c2c2e");
    const fg = escapeXml(it.fg || "#ffffff");
    const stroke = it.border ? ` stroke="${escapeXml(it.border)}" stroke-width="2"` : "";
    const cx = x + w / 2;
    const cy = Math.round(height / 2 + fontSize * 0.35);

    parts.push(
      `<rect x="${x}" y="${marginY}" width="${w}" height="${pillH}" rx="${radius}" fill="${bg}"${stroke}/>`,
      `<text x="${cx}" y="${cy}" text-anchor="middle" font-family="Sans" font-weight="bold" font-size="${fontSize}" fill="${fg}">${escapeXml(it.label)}</text>`
    );
    regions.push({ id: it.id, x, y: marginY, w, h: pillH });
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`,
    regions,
  };
}
