import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { TouchBarClient, pillBar } from "../index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DAEMON_BIN = path.resolve(__dirname, "../../../daemon/target/debug/tb-slotsd");

function waitForSocket(sockPath, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fs.existsSync(sockPath)) return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`timed out waiting for ${sockPath}`));
      }
      setTimeout(check, 25);
    };
    check();
  });
}

function startDaemon(dir, cfgPath, sockPath) {
  const proc = spawn(DAEMON_BIN, [
    "--headless",
    dir,
    "--config",
    cfgPath,
    "--socket",
    sockPath,
  ]);
  return proc;
}

test("TouchBarClient dynamic layout, pillBar render, tap event, and auto-reconnect", async (t) => {
  assert.ok(fs.existsSync(DAEMON_BIN), `build daemon first: ${DAEMON_BIN}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-slots-sdk-"));
  const cfgPath = path.join(dir, "config.toml");
  const sockPath = path.join(dir, "slots.sock");

  fs.writeFileSync(
    cfgPath,
    `
[socket]
allow_dynamic_layout = true

[[layer]]
buttons = [
  { text = "esc", key = "Esc" },
  { slot = "agents", width = 6 },
]
`
  );

  let daemon = startDaemon(dir, cfgPath, sockPath);
  t.after(() => {
    daemon.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await waitForSocket(sockPath);

  const client = new TouchBarClient({
    socketPath: sockPath,
    client: "sdk-test",
    reconnect: true,
    reconnectDelayMs: 100,
    maxReconnectDelayMs: 300,
  });
  t.after(() => client.close());

  const info = await client.connect();
  assert.equal(info.width, 2008);
  assert.equal(info.height, 60);
  assert.ok(info.capabilities.includes("dynamic_layout"));

  // Set custom full-bar layout
  const layout = await client.setLayout([{ slot: "custom", width: 1 }]);
  assert.equal(layout.slots.length, 1);
  assert.equal(layout.slots[0].width, 2008);

  // Render pillBar and trigger tap on second pill
  const { svg, regions } = pillBar(2008, 60, [
    { id: "left", label: "Left", bg: "#224466" },
    { id: "right", label: "Right", bg: "#226644" },
  ]);
  const r = await client.render("custom", { svg, regions });
  assert.equal(r.rendered, true);

  const tapPromise = new Promise((resolve) => client.once("tap", resolve));
  const right = regions[1];
  await client.debugTouch("down", right.x + 20, 30);
  await client.debugTouch("up", right.x + 20, 30);
  const tap = await tapPromise;
  assert.equal(tap.slot, "custom");
  assert.equal(tap.region, "right");

  // Clear layout restores base config
  await client.clearLayout();
  const list = await client.list();
  assert.deepEqual(
    list.slots.map((s) => s.name),
    ["agents"]
  );

  // Restart daemon and verify auto-reconnect fires 'ready'
  const readyAgain = new Promise((resolve) => client.once("ready", resolve));
  daemon.kill("SIGKILL");
  await new Promise((resolve) => daemon.once("exit", resolve));
  fs.rmSync(sockPath, { force: true });

  daemon = startDaemon(dir, cfgPath, sockPath);
  await waitForSocket(sockPath);

  const info2 = await readyAgain;
  assert.equal(info2.width, 2008);
});
