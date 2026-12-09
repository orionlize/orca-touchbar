#!/usr/bin/env node
/**
 * Renders real Touch Bar preview PNGs for Active Sessions List, Detail Progress View,
 * Scrolled Detail View, Waiting Approval, and Idle state via tb-slotsd --headless.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { TouchBarClient } from "../../../sdk/node/index.mjs";
import { renderMinimizedDock, renderTouchBar } from "../src/renderer.mjs";
import { buildDemoSessions, buildDemoViewModel } from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(APP_DIR, "../..");
const OUT_DIR = path.join(APP_DIR, "preview");

const bin = [
  path.join(REPO_ROOT, "daemon/target/release/tb-slotsd"),
  path.join(REPO_ROOT, "daemon/target/debug/tb-slotsd"),
].find((p) => fs.existsSync(p));

if (!bin) {
  console.error("tb-slotsd not found; run `cd daemon && cargo build --release` first.");
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-pixel-preview-"));
const sockPath = path.join(tmpDir, "slots.sock");
const baseCfg = fs.readFileSync(path.join(REPO_ROOT, "daemon/scripts/dev-config.toml"), "utf8");
const cfgPath = path.join(tmpDir, "headless-config.toml");
fs.writeFileSync(cfgPath, baseCfg.replace("[socket]\n", '[socket]\ngroup = ""\n'), "utf8");

const daemon = spawn(bin, ["--headless", tmpDir, "--config", cfgPath, "--socket", sockPath], {
  stdio: "ignore",
});

try {
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(sockPath)) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const client = new TouchBarClient({ socketPath: sockPath, client: "preview-gen", reconnect: false });
  await client.connect();

  const layout = await client.setLayout([
    { slot: "orca_pixel_bar", width: 15, press_feedback: true, wake: true },
    { icon: "volume_down", key: "VolumeDown", width: 1 },
    { icon: "volume_up", key: "VolumeUp", width: 1 },
  ]);
  const slot = layout.slots[0];

  const sessions = buildDemoSessions();
  const cases = [
    { name: "01-projects-list", vm: buildDemoViewModel(sessions, null, null), scrollX: 0 },
    { name: "02-project-sessions", vm: buildDemoViewModel(sessions, null, "orca-touchbar"), scrollX: 0 },
    { name: "03-detail-progress", vm: buildDemoViewModel(sessions, sessions[0].id), scrollX: 0 },
    { name: "04-detail-scrolled", vm: buildDemoViewModel(sessions, sessions[0].id), scrollX: 420 },
    { name: "05-detail-waiting", vm: buildDemoViewModel(sessions, sessions[1].id), scrollX: 0 },
    { name: "06-idle-empty", vm: buildDemoViewModel([], null, null), scrollX: 0 },
  ];

  for (const c of cases) {
    const { svg, regions } = renderTouchBar({
      width: slot.width,
      height: slot.height,
      viewModel: c.vm,
      tick: 0,
      fps: 8,
      fullBar: false,
      demoMode: false,
      scrollX: c.scrollX,
    });
    const res = await client.render("orca_pixel_bar", { svg, regions, wait: true });
    await new Promise((r) => setTimeout(r, 80));
    const dest = path.join(OUT_DIR, `${c.name}.png`);
    fs.copyFileSync(path.join(tmpDir, "frame.png"), dest);
    console.log(`Rendered ${c.name}.png (${res.render_ms}ms)`);
  }

  // Also render the switched System Touch Bar with minimized Claude Pixel Pet dock on the left
  const sysLayout = await client.setLayout([
    { slot: "orca_pixel_bar", width: 1, press_feedback: true, wake: true },
    { icon: "brightness_low", key: "BrightnessDown", width: 1 },
    { icon: "brightness_high", key: "BrightnessUp", width: 1 },
    { icon: "mic_off", key: "MicMute", width: 1 },
    { icon: "search", key: "Search", width: 1 },
    { icon: "backlight_low", key: "IllumDown", width: 1 },
    { icon: "backlight_high", key: "IllumUp", width: 1 },
    { icon: "fast_rewind", key: "PreviousSong", width: 1 },
    { icon: "play_pause", key: "PlayPause", width: 1 },
    { icon: "fast_forward", key: "NextSong", width: 1 },
    { icon: "volume_off", key: "Mute", width: 1 },
    { icon: "volume_down", key: "VolumeDown", width: 1 },
    { icon: "volume_up", key: "VolumeUp", width: 1 },
  ]);
  const dockSlot = sysLayout.slots[0];
  const dock = renderMinimizedDock({
    width: dockSlot.width,
    height: dockSlot.height,
    viewModel: buildDemoViewModel(sessions, null),
    tick: 0,
    fps: 8,
  });
  const dockRes = await client.render("orca_pixel_bar", {
    svg: dock.svg,
    regions: dock.regions,
    wait: true,
  });
  await new Promise((r) => setTimeout(r, 80));
  fs.copyFileSync(path.join(tmpDir, "frame.png"), path.join(OUT_DIR, "07-system-dock.png"));
  console.log(`Rendered 07-system-dock.png (${dockRes.render_ms}ms)`);

  await client.clearLayout();
  client.close();
} finally {
  daemon.kill("SIGTERM");
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
