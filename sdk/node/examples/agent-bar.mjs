#!/usr/bin/env node
/**
 * Demo: Custom AI Agent Status Touch Bar built on tb-slotsd + TouchBarClient SDK.
 *
 * Showcases:
 *   - Dynamic layout (`setLayout`) mixing system keys (Esc, Volume) with custom SVG canvas
 *   - Live switching between Hybrid layout and Full-Bar (2008x60) layout
 *   - Custom SVG rendering: colored capsules, animated spinner, pulsing alert, elapsed timer
 *   - Interactive hit regions (`regions` + `tap` events)
 *   - Visibility-aware animation pause (`slot` event) and screen wake (`wake()`)
 *   - Clean restoration of the base Touch Bar layout on Ctrl-C (`clearLayout`)
 *
 * Usage:
 *   node sdk/node/examples/agent-bar.mjs
 *   TB_SLOTS_SOCKET=/tmp/tb/slots.sock node sdk/node/examples/agent-bar.mjs
 */
import { TouchBarClient, escapeXml } from "../index.mjs";

const FPS = 10;
const SLOT_NAME = "agents_demo";

const STATE_STYLE = {
  running: { bg: "#3b2c0a", border: "#f5a623", dot: "#f5a623", fg: "#fff3d6", tag: "RUN" },
  waiting: { bg: "#4a1216", border: "#ff4d4f", dot: "#ff4d4f", fg: "#ffe6e6", tag: "ASK" },
  done:    { bg: "#103824", border: "#3ddc84", dot: "#3ddc84", fg: "#dcffea", tag: "OK"  },
  idle:    { bg: "#1f2024", border: "#4a4d57", dot: "#7c808c", fg: "#b6bac4", tag: "IDLE"},
};

const agents = [
  { id: "claude", name: "Claude", state: "running", startedAt: Date.now() - 42_000 },
  { id: "gemini", name: "Gemini", state: "waiting", startedAt: Date.now() - 18_000 },
  { id: "codex",  name: "Codex",  state: "done",    startedAt: Date.now() - 95_000 },
  { id: "review", name: "Review", state: "idle",    startedAt: Date.now() },
];

const client = new TouchBarClient({ client: "agent-bar-demo" });

let fullBar = false;
let slotSize = { width: 1500, height: 60 };
let visible = true;
let tick = 0;
let timer = null;

function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m${String(r).padStart(2, "0")}s` : `${r}s`;
}

function buildSvg(width, height) {
  const gap = 10;
  const marginY = 5;
  const pillH = Math.max(1, height - marginY * 2);
  const radius = 12;

  // Reserve a compact layout-toggle button on the right edge.
  const toggleW = Math.min(130, Math.max(96, Math.round(width * 0.09)));
  const agentsAvail = Math.max(100, width - toggleW - gap);
  const pillW = Math.floor((agentsAvail - gap * (agents.length - 1)) / agents.length);

  const now = Date.now();
  const pulse = 0.55 + 0.45 * Math.sin((tick / FPS) * Math.PI * 3);
  const angle = (tick * 36) % 360;

  const parts = [];
  const regions = [];

  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    const st = STATE_STYLE[a.state];
    const x = i * (pillW + gap);
    const cy = height / 2;
    const strokeOpacity = a.state === "waiting" ? pulse.toFixed(2) : "0.9";
    const fillOpacity = a.state === "waiting" ? (0.75 + 0.25 * pulse).toFixed(2) : "1";

    parts.push(
      `<rect x="${x}" y="${marginY}" width="${pillW}" height="${pillH}" rx="${radius}" ` +
        `fill="${st.bg}" fill-opacity="${fillOpacity}" ` +
        `stroke="${st.border}" stroke-opacity="${strokeOpacity}" stroke-width="2"/>`
    );

    // Status indicator on the left of each capsule.
    const ix = x + 22;
    if (a.state === "running") {
      parts.push(
        `<circle cx="${ix}" cy="${cy}" r="8" fill="none" stroke="${st.dot}" stroke-opacity="0.25" stroke-width="3"/>`,
        `<path d="M ${ix} ${cy - 8} A 8 8 0 0 1 ${ix + 8} ${cy}" fill="none" stroke="${st.dot}" stroke-width="3" stroke-linecap="round" transform="rotate(${angle} ${ix} ${cy})"/>`
      );
    } else if (a.state === "done") {
      parts.push(
        `<circle cx="${ix}" cy="${cy}" r="8" fill="${st.dot}" fill-opacity="0.2"/>`,
        `<path d="M ${ix - 4} ${cy} L ${ix - 1} ${cy + 3.5} L ${ix + 5} ${cy - 3.5}" fill="none" stroke="${st.dot}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    } else {
      const rDot = a.state === "waiting" ? (6 + 2 * pulse).toFixed(1) : "6";
      parts.push(`<circle cx="${ix}" cy="${cy}" r="${rDot}" fill="${st.dot}"/>`);
    }

    // Agent name + right-aligned status/timer text.
    const label = escapeXml(a.name);
    const sub =
      a.state === "running"
        ? formatElapsed(now - a.startedAt)
        : a.state === "waiting"
          ? "Approve?"
          : st.tag;

    parts.push(
      `<text x="${x + 40}" y="${cy + 7}" font-family="Sans" font-weight="bold" font-size="20" fill="${st.fg}">${label}</text>`,
      `<text x="${x + pillW - 14}" y="${cy + 6}" text-anchor="end" font-family="Sans" font-weight="bold" font-size="16" fill="${st.border}">${escapeXml(sub)}</text>`
    );

    regions.push({ id: `agent:${a.id}`, x, y: marginY, w: pillW, h: pillH });
  }

  // Right-side layout mode toggle button.
  const tx = width - toggleW;
  const toggleLabel = fullBar ? "Compact" : "Full";
  parts.push(
    `<rect x="${tx}" y="${marginY}" width="${toggleW}" height="${pillH}" rx="${radius}" fill="#262933" stroke="#5c6378" stroke-width="1.5"/>`,
    `<text x="${tx + toggleW / 2}" y="${height / 2 + 7}" text-anchor="middle" font-family="Sans" font-weight="bold" font-size="18" fill="#dfe4f0">${toggleLabel}</text>`
  );
  regions.push({ id: "toggle_layout", x: tx, y: marginY, w: toggleW, h: pillH });

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`,
    regions,
  };
}

function renderFrame(wait = false) {
  if (!client.connected || !visible) return;
  const { svg, regions } = buildSvg(slotSize.width, slotSize.height);
  client.render(SLOT_NAME, { svg, regions, wait }).catch(() => {});
}

function startLoop() {
  if (timer) return;
  timer = setInterval(() => {
    tick += 1;
    renderFrame(false);
  }, Math.round(1000 / FPS));
}

function stopLoop() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}

async function applyLayout() {
  const buttons = fullBar
    ? [{ slot: SLOT_NAME, width: 1, press_feedback: true, wake: true }]
    : [
        { text: "esc", key: "Esc", width: 1 },
        { slot: SLOT_NAME, width: 10, press_feedback: true, wake: true },
        { icon: "volume_down", key: "VolumeDown", width: 1 },
        { icon: "volume_up", key: "VolumeUp", width: 1 },
      ];

  const reply = await client.setLayout(buttons, { layer: 0 });
  const slot = reply.slots.find((s) => s.name === SLOT_NAME);
  if (slot) {
    slotSize = { width: slot.width, height: slot.height };
    visible = slot.visible;
    console.log(
      `Layout applied (${fullBar ? "full-bar" : "hybrid"}): ${slot.width}x${slot.height}, visible=${slot.visible}`
    );
    renderFrame(true);
  }
}

client.on("ready", async (info) => {
  console.log(`Connected to ${info.server} (${info.width}x${info.height})`);
  try {
    await applyLayout();
    if (visible) startLoop();
  } catch (err) {
    console.error("Failed to apply layout:", err.message);
  }
});

client.on("slot", (ev) => {
  if (ev.slot !== SLOT_NAME) return;
  slotSize = { width: ev.width, height: ev.height };
  visible = ev.visible;
  if (visible) {
    renderFrame(false);
    startLoop();
  } else {
    stopLoop();
  }
});

client.on("tap", async (ev) => {
  if (ev.slot !== SLOT_NAME || !ev.region) return;

  if (ev.region === "toggle_layout") {
    fullBar = !fullBar;
    await applyLayout();
    return;
  }

  if (ev.region.startsWith("agent:")) {
    const id = ev.region.slice("agent:".length);
    const agent = agents.find((a) => a.id === id);
    if (!agent) return;

    // Cycle state interactively: waiting -> running -> done -> waiting -> ...
    if (agent.state === "waiting") {
      agent.state = "running";
      agent.startedAt = Date.now();
      console.log(`[tap] Approved ${agent.name} -> running`);
    } else if (agent.state === "running") {
      agent.state = "done";
      console.log(`[tap] Marked ${agent.name} -> done`);
    } else {
      agent.state = "waiting";
      agent.startedAt = Date.now();
      console.log(`[tap] ${agent.name} -> waiting (waking Touch Bar)`);
      client.wake().catch(() => {});
    }
    renderFrame(false);
  }
});

client.on("disconnect", () => {
  stopLoop();
  console.log("Disconnected from tb-slotsd, waiting to reconnect...");
});

client.on("error", (err) => {
  console.error("tb-slots error:", err.message);
});

async function shutdown() {
  stopLoop();
  try {
    if (client.connected) await client.clearLayout();
  } catch {}
  client.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

client.connect().catch((err) => {
  console.error(`Initial connect failed (${err.message}), will retry...`);
});
