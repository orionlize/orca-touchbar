#!/usr/bin/env node
/**
 * Example: custom Touch Bar display using dynamic layout (`setLayout`) + interactive pills.
 *
 * Usage:
 *   node examples/custom-bar.mjs
 *   TB_SLOTS_SOCKET=/tmp/tb/slots.sock node examples/custom-bar.mjs
 */
import { TouchBarClient, pillBar } from "../index.mjs";

const client = new TouchBarClient({ client: "custom-bar-demo" });

let mode = "focus";
let count = 0;
let slotSize = { width: 1400, height: 60 };

async function draw() {
  const { svg, regions } = pillBar(slotSize.width, slotSize.height, [
    {
      id: "mode",
      label: mode === "focus" ? "Focus Mode" : "Break Mode",
      bg: mode === "focus" ? "#1e6f3a" : "#7a4b00",
      weight: 2,
    },
    {
      id: "inc",
      label: `Count: ${count} (+1)`,
      bg: "#264f78",
      weight: 2,
    },
    {
      id: "reset",
      label: "Reset",
      bg: "#4a2020",
      weight: 1,
    },
  ]);
  await client.render("main", { svg, regions });
}

client.on("ready", async (info) => {
  console.log(`Connected to ${info.server} (${info.width}x${info.height})`);
  const layout = await client.setLayout([
    { text: "esc", key: "Esc", width: 1 },
    { slot: "main", width: 9 },
    { icon: "volume_down", key: "VolumeDown", width: 1 },
    { icon: "volume_up", key: "VolumeUp", width: 1 },
  ]);
  const main = layout.slots.find((s) => s.name === "main");
  if (main) {
    slotSize = { width: main.width, height: main.height };
    await draw();
  }
});

client.on("tap", async (ev) => {
  if (ev.slot !== "main") return;
  if (ev.region === "mode") mode = mode === "focus" ? "break" : "focus";
  else if (ev.region === "inc") count += 1;
  else if (ev.region === "reset") count = 0;
  console.log(`Tapped ${ev.region} -> mode=${mode}, count=${count}`);
  await draw();
});

client.on("error", (err) => {
  console.error("tb-slots error:", err.message);
});

process.on("SIGINT", async () => {
  try {
    await client.clearLayout();
  } catch {}
  client.close();
  process.exit(0);
});

client.connect().catch((err) => {
  console.error("Initial connect failed (will retry):", err.message);
});
