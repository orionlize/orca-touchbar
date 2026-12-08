import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { TouchBarClient } from "../src/tb-slots-client.mjs";
import { buildCharacterGrid, renderMascotSvg, renderToolPixelIcon } from "../src/pixel-sprite.mjs";
import { classifyTool, normalizeState, parseOrcaWorktreePs } from "../src/orca-monitor.mjs";
import {
  buildWorktreeSelector,
  focusOrcaSession,
  focusOrcaWindow,
  matchTerminalHandle,
} from "../src/orca-focus.mjs";
import {
  estimateTextWidth,
  renderMinimizedDock,
  renderTouchBar,
  truncateToWidth,
} from "../src/renderer.mjs";
import { buildDemoSessions, buildDemoViewModel } from "../src/index.mjs";
import activateWorker, { deactivate as deactivateWorker } from "../src/worker.mjs";
import { TouchScroller } from "../src/scroller.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

function findDaemonBin() {
  for (const rel of ["daemon/target/release/tb-slotsd", "daemon/target/debug/tb-slotsd"]) {
    const p = path.join(REPO_ROOT, rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function writeHeadlessConfig(tmpDir) {
  const baseCfg = fs.readFileSync(path.join(REPO_ROOT, "daemon/scripts/dev-config.toml"), "utf8");
  const headlessCfg = baseCfg.replace("[socket]\n", '[socket]\ngroup = ""\n');
  const cfgPath = path.join(tmpDir, "headless-config.toml");
  fs.writeFileSync(cfgPath, headlessCfg, "utf8");
  return cfgPath;
}

test("pixel-sprite builds valid 18x18 grids for all states and tool categories", () => {
  const states = ["working", "waiting", "done", "error", "idle"];
  const tools = [null, "execute", "edit", "read", "search", "web", "agent"];

  for (const state of states) {
    for (const tool of tools) {
      for (let frame = 0; frame < 4; frame++) {
        const g = buildCharacterGrid(state, tool, frame);
        assert.equal(g.length, 18, `height for ${state}/${tool}/${frame}`);
        for (const row of g) {
          assert.equal(row.length, 18, `width for ${state}/${tool}/${frame}`);
        }
        const svg = renderMascotSvg({ state, toolCategory: tool, frame });
        assert.ok(svg.includes('shape-rendering="crispEdges"'));
        assert.ok(svg.includes("<rect "));
      }
    }
  }

  for (const cat of ["execute", "edit", "read", "search", "web", "agent", "think"]) {
    const iconSvg = renderToolPixelIcon(cat, 0, 0, 2);
    assert.ok(iconSvg.includes("<rect "), `icon for ${cat}`);
  }
});

test("orca-monitor filters out completed/idle sessions and prioritizes waiting > working", () => {
  const now = 1_800_000_000_000;
  const mockPs = {
    ok: true,
    result: {
      worktrees: [
        {
          worktreeId: "wt-1",
          repo: "repo-a",
          displayName: "Worktree A",
          isActive: true,
          isArchived: false,
          agents: [
            {
              paneKey: "ses-done",
              agentType: "claude",
              state: "done",
              conversationName: "Finished task (should be hidden)",
              updatedAt: now - 10_000,
              stateStartedAt: now - 50_000,
            },
            {
              paneKey: "ses-work",
              agentType: "antigravity",
              state: "working",
              toolName: "execute",
              toolInput: "cargo test --release",
              conversationName: "Running tests",
              updatedAt: now - 1000,
              stateStartedAt: now - 15_000,
            },
          ],
        },
        {
          worktreeId: "wt-2",
          repo: "repo-b",
          displayName: "Worktree B",
          isActive: false,
          isArchived: false,
          agents: [
            {
              paneKey: "ses-wait",
              agentType: "codex",
              state: "waiting",
              toolName: "write_file",
              toolInput: "/tmp/foo/bar.ts",
              conversationName: "Needs approval in other session",
              updatedAt: now - 2000,
              stateStartedAt: now - 5000,
            },
            {
              paneKey: "ses-idle",
              agentType: "gemini",
              state: "idle",
              conversationName: "Idle session (should be hidden)",
              updatedAt: now - 60_000,
            },
          ],
        },
      ],
    },
  };

  assert.equal(classifyTool("run_command"), "execute");
  assert.equal(classifyTool("edit_file"), "edit");
  assert.equal(classifyTool("grep_search"), "search");
  assert.equal(normalizeState({ state: "working" }), "working");
  assert.equal(normalizeState({ state: "needs_approval" }), "waiting");
  assert.equal(normalizeState({ state: "done", interrupted: true }), "error");

  const parsed = parseOrcaWorktreePs(mockPs, now);
  // Only active sessions (waiting + working); done & idle excluded
  assert.equal(parsed.sessions.length, 2);
  assert.equal(parsed.counts.waiting, 1);
  assert.equal(parsed.counts.working, 1);
  assert.equal(parsed.sessions[0].id, "ses-wait");
  assert.equal(parsed.sessions[1].id, "ses-work");
  assert.equal(parsed.sessions[1].toolCategory, "execute");
});

test("renders active list, detail progress view, and full-bar switch through real tb-slotsd --headless", async (t) => {
  const bin = findDaemonBin();
  if (!bin) {
    t.skip("tb-slotsd binary not built");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-pixel-bar-"));
  const sockPath = path.join(tmpDir, "slots.sock");
  const cfgPath = writeHeadlessConfig(tmpDir);

  const daemon = spawn(bin, ["--headless", tmpDir, "--config", cfgPath, "--socket", sockPath], {
    stdio: "ignore",
  });

  t.after(() => {
    daemon.kill("SIGTERM");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(sockPath)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(fs.existsSync(sockPath), "tb-slotsd socket created");

  const client = new TouchBarClient({ socketPath: sockPath, client: "pixel-test", reconnect: false });
  t.after(() => client.close());

  const hello = await client.connect();
  assert.equal(hello.width, 2008);
  assert.equal(hello.height, 60);

  const layout = await client.setLayout([
    { slot: "orca_pixel_bar", width: 15, press_feedback: true, wake: true },
    { icon: "volume_down", key: "VolumeDown", width: 1 },
    { icon: "volume_up", key: "VolumeUp", width: 1 },
  ]);
  const slot = layout.slots[0];
  assert.ok(slot.width > 1500);
  assert.equal(slot.height, 60);

  const sessions = buildDemoSessions();
  // Use a realistic >100-byte Orca paneKey ID
  sessions[0].id =
    "structured-agent-session-antigravity_1a61e214_3157_4cb1_998d_f7ea07740e22:29a7a637-e256-447c-a77e-58fedf85bd7d";

  // 1) Active sessions list view
  const listVm = buildDemoViewModel(sessions, null);
  const listFrame = renderTouchBar({
    width: slot.width,
    height: slot.height,
    viewModel: listVm,
    tick: 0,
    fps: 8,
    fullBar: false,
    demoMode: false,
  });
  for (const r of listFrame.regions) {
    assert.ok(Buffer.byteLength(r.id, "utf8") <= 64, `region id <= 64 bytes: ${r.id}`);
  }
  const listRes = await client.render("orca_pixel_bar", {
    svg: listFrame.svg,
    regions: listFrame.regions,
    wait: true,
  });
  assert.equal(listRes.ok, true);
  assert.equal(listRes.rendered, true);

  // Tap first session card -> verify region is "session:0"
  const ses0Region = listFrame.regions.find((r) => r.id === "session:0");
  assert.ok(ses0Region, "session:0 region present");
  assert.equal(listFrame.sessionTargets["session:0"], sessions[0].id);

  const tapSesPromise = new Promise((resolve) => client.once("tap", resolve));
  await client.debugTouch("down", slot.x + ses0Region.x + 20, 30);
  await client.debugTouch("up", slot.x + ses0Region.x + 20, 30);
  const tapSesEv = await tapSesPromise;
  assert.equal(tapSesEv.region, "session:0");

  // 2) Detail execution progress view (current progress only, no historical steps)
  const detailVm = buildDemoViewModel(sessions, sessions[0].id);
  assert.equal(detailVm.mode, "detail");
  const detailFrame = renderTouchBar({
    width: slot.width,
    height: slot.height,
    viewModel: detailVm,
    tick: 2,
    fps: 8,
    fullBar: false,
    demoMode: false,
  });
  assert.ok(detailFrame.regions.some((r) => r.id === "back"), "back button present in detail view");
  assert.ok(detailFrame.regions.some((r) => r.id === "focus_session"), "focus_session button present in detail view");
  assert.ok(!listFrame.regions.some((r) => r.id === "focus_session"), "focus_session omitted in list view");
  const focusRegion = detailFrame.regions.find((r) => r.id === "focus_session");
  const sysRegion = detailFrame.regions.find((r) => r.id === "to_system");
  assert.ok(focusRegion.x + focusRegion.w < sysRegion.x, "focus_session positioned to the left of to_system");
  assert.ok(!detailFrame.regions.some((r) => r.id.startsWith("detail_step_")), "historical step cards omitted");
  const detailRes = await client.render("orca_pixel_bar", {
    svg: detailFrame.svg,
    regions: detailFrame.regions,
    wait: true,
  });
  assert.equal(detailRes.ok, true);
  assert.equal(detailRes.rendered, true);

  // Verify tapping focus_session button dispatches tap event with region "focus_session"
  const tapFocusPromise = new Promise((resolve) => client.once("tap", resolve));
  await client.debugTouch("down", slot.x + focusRegion.x + Math.round(focusRegion.w / 2), 30);
  await client.debugTouch("up", slot.x + focusRegion.x + Math.round(focusRegion.w / 2), 30);
  const tapFocusEv = await tapFocusPromise;
  assert.equal(tapFocusEv.region, "focus_session");

  // 3) Full-Bar (2008x60) scrolled list view with many active sessions
  const fullLayout = await client.setLayout([
    { slot: "orca_pixel_bar", width: 1, press_feedback: true, wake: true },
  ]);
  const fullSlot = fullLayout.slots[0];
  assert.equal(fullSlot.width, 2008);
  const manySessions = [...sessions, ...sessions.map((s, i) => ({ ...s, id: `${s.id}-extra-${i}` }))];
  const scrolledList = renderTouchBar({
    width: fullSlot.width,
    height: fullSlot.height,
    viewModel: buildDemoViewModel(manySessions, null),
    tick: 3,
    fps: 8,
    fullBar: true,
    demoMode: false,
    scrollX: 240,
  });
  assert.ok(scrolledList.svg.includes("fade_l"), "left fade visible when scrolled");
  const fullRes = await client.render("orca_pixel_bar", {
    svg: scrolledList.svg,
    regions: scrolledList.regions,
    wait: true,
  });
  assert.equal(fullRes.ok, true);
  assert.equal(fullRes.rendered, true);

  // 4) Switch to System Touch Bar with minimized Claude Pixel Pet dock
  assert.ok(listFrame.regions.some((r) => r.id === "to_system"), "to_system button present");
  const sysLayout = await client.setLayout([
    { slot: "orca_pixel_bar", width: 1, press_feedback: true, wake: true },
    { icon: "brightness_low", key: "BrightnessDown", width: 1 },
    { icon: "brightness_high", key: "BrightnessUp", width: 1 },
    { icon: "volume_down", key: "VolumeDown", width: 1 },
    { icon: "volume_up", key: "VolumeUp", width: 1 },
  ]);
  const dockSlot = sysLayout.slots[0];
  const dock = renderMinimizedDock({
    width: dockSlot.width,
    height: dockSlot.height,
    viewModel: listVm,
    tick: 0,
    fps: 8,
  });
  assert.equal(dock.regions[0].id, "to_agent");
  const dockRes = await client.render("orca_pixel_bar", {
    svg: dock.svg,
    regions: dock.regions,
    wait: true,
  });
  assert.equal(dockRes.ok, true);
  assert.equal(dockRes.rendered, true);

  await client.clearLayout();
});

test("TouchScroller tracks finger drags, applies inertia, and suppresses accidental taps", () => {
  const scroller = new TouchScroller();
  scroller.setMaxOffset(500);

  scroller.onTouch({ phase: "down", x: 300 }, 1000);
  scroller.onTouch({ phase: "move", x: 295 }, 1020);
  scroller.onTouch({ phase: "up", x: 295 }, 1040);
  assert.equal(scroller.offset, 0);
  assert.equal(scroller.consumeDragFlag(), false);

  scroller.onTouch({ phase: "down", x: 400 }, 2000);
  const r1 = scroller.onTouch({ phase: "move", x: 340 }, 2020);
  assert.equal(r1.moved, true);
  assert.equal(scroller.offset, 60);
  const r2 = scroller.onTouch({ phase: "move", x: 260 }, 2040);
  assert.equal(r2.moved, true);
  assert.equal(scroller.offset, 140);
  scroller.onTouch({ phase: "up", x: 260 }, 2050);

  assert.equal(scroller.consumeDragFlag(), true);
  assert.equal(scroller.consumeDragFlag(), false);

  assert.equal(scroller.isCoasting, true);
  const beforeCoast = scroller.offset;
  let steps = 0;
  while (scroller.isCoasting && steps < 200) {
    scroller.stepInertia(40);
    steps++;
  }
  assert.ok(scroller.offset > beforeCoast, "inertia advances scroll offset");
  assert.ok(scroller.offset <= 500, "clamped to maxOffset");
});

test("detail view expands primary info across available Touch Bar width before truncating", () => {
  const sessions = buildDemoSessions();
  const mediumCmd = "cargo test --release --workspace --all-targets -- --nocapture --test-threads=4";
  const veryLongCmd = `${mediumCmd} && ${"node --test apps/orca-pixel-bar/test/app.test.mjs ".repeat(5)}`;

  // 1) Medium command (~78 chars) should NOT be truncated prematurely even when children + steps exist
  const medSession = { ...sessions[0], toolSummary: mediumCmd };
  const medFrame = renderTouchBar({
    width: 1750,
    height: 60,
    viewModel: buildDemoViewModel([medSession], medSession.id),
    tick: 0,
    fps: 8,
    fullBar: false,
  });
  assert.ok(medFrame.svg.includes(mediumCmd), "medium command shown in full without premature ellipsis");

  // 2) Very long command (>1400px) should fill width and only truncate with ellipsis at the end
  const longSession = { ...sessions[0], toolSummary: veryLongCmd };
  const longFrame = renderTouchBar({
    width: 1750,
    height: 60,
    viewModel: buildDemoViewModel([longSession], longSession.id),
    tick: 0,
    fps: 8,
    fullBar: false,
  });
  const fitted = truncateToWidth(veryLongCmd, 1400, 13, true);
  assert.ok(fitted.endsWith("…"), "overflowing command ends with ellipsis");
  assert.ok(estimateTextWidth(fitted, 13, true) <= 1400, "truncated text fits within target pixel width");
  assert.ok(fitted.length > 140, `uses full width before truncating (got ${fitted.length} chars)`);
  assert.ok(longFrame.svg.includes("…"), "rendered detail SVG contains ellipsis for overflowing command");
});

test("orca-focus builds worktree selectors, focuses Niri window, and navigates terminal or chat sessions", async () => {
  assert.equal(
    buildWorktreeSelector({ worktreeIdentity: "wt2:local:abc", worktreeId: "r::/p", worktreePath: "/p" }),
    "identity:wt2:local:abc"
  );
  assert.equal(buildWorktreeSelector({ worktreeId: "repo1::/tmp/wt" }), "id:repo1::/tmp/wt");
  assert.equal(buildWorktreeSelector({ worktreePath: "/tmp/wt" }), "path:/tmp/wt");

  assert.equal(
    matchTerminalHandle(
      [{ handle: "term_1", ptyId: "repo::/p@@1234", leafId: "leaf-1", tabId: "tab-1" }],
      { paneKey: "repo::/p@@1234" }
    ),
    "term_1"
  );

  // 1) Structured chat session -> activates worktree + focuses Niri Orca window
  const chatCalls = [];
  const chatExec = (cmd, args, _opts, cb) => {
    chatCalls.push([cmd, ...args]);
    if (cmd === "orca" && args[0] === "worktree" && args[1] === "activate") {
      cb(null, JSON.stringify({ ok: true, result: { activated: true } }), "");
      return;
    }
    if (cmd === "niri" && args[1] === "-j" && args[2] === "windows") {
      cb(null, JSON.stringify([{ id: 7, app_id: "orca", title: "Orca" }]), "");
      return;
    }
    if (cmd === "niri" && args[1] === "action" && args[2] === "focus-window") {
      cb(null, "", "");
      return;
    }
    cb(new Error(`unexpected command: ${cmd} ${args.join(" ")}`));
  };

  const chatRes = await focusOrcaSession(
    {
      id: "structured-agent-session-antigravity_1:2",
      paneKey: "structured-agent-session-antigravity_1:2",
      worktreeIdentity: "wt2:local:abc",
      worktreeId: "repo1::/tmp/wt",
      workspaceKind: "git",
    },
    { orcaBin: "orca", execFileImpl: chatExec, env: { XDG_CURRENT_DESKTOP: "niri", NIRI_SOCKET: "/tmp/niri.sock" } }
  );
  assert.equal(chatRes.ok, true);
  assert.equal(chatRes.navigated, true);
  assert.equal(chatRes.navigationMethod, "worktree-activate");
  assert.equal(chatRes.windowFocused, true);
  assert.equal(chatRes.windowMethod, "niri");
  assert.deepEqual(chatCalls, [
    ["orca", "worktree", "activate", "--worktree", "identity:wt2:local:abc", "--json"],
    ["niri", "msg", "-j", "windows"],
    ["niri", "msg", "action", "focus-window", "--id", "7"],
  ]);

  // 2) Terminal-backed session -> lists terminals, switches to matching handle, focuses window
  const termCalls = [];
  const termExec = (cmd, args, _opts, cb) => {
    termCalls.push([cmd, ...args]);
    if (cmd === "orca" && args[0] === "terminal" && args[1] === "list") {
      cb(
        null,
        JSON.stringify({
          ok: true,
          result: { terminals: [{ handle: "term_99", ptyId: "repo1::/tmp/wt@@deadbeef" }] },
        }),
        ""
      );
      return;
    }
    if (cmd === "orca" && args[0] === "terminal" && args[1] === "switch") {
      cb(null, JSON.stringify({ ok: true }), "");
      return;
    }
    if (cmd === "niri" && args[1] === "-j") {
      cb(null, JSON.stringify([{ id: 3, app_id: "orca", title: "Orca" }]), "");
      return;
    }
    if (cmd === "niri" && args[1] === "action") {
      cb(null, "", "");
      return;
    }
    cb(new Error(`unexpected command: ${cmd} ${args.join(" ")}`));
  };

  const termRes = await focusOrcaSession(
    {
      id: "repo1::/tmp/wt@@deadbeef",
      paneKey: "repo1::/tmp/wt@@deadbeef",
      worktreeId: "repo1::/tmp/wt",
      workspaceKind: "git",
    },
    { orcaBin: "orca", execFileImpl: termExec, env: { XDG_CURRENT_DESKTOP: "niri" } }
  );
  assert.equal(termRes.ok, true);
  assert.equal(termRes.navigationMethod, "terminal-switch");
  assert.equal(termRes.windowFocused, true);
  assert.ok(termCalls.some((c) => c[0] === "orca" && c[1] === "terminal" && c[2] === "switch" && c[4] === "term_99"));

  // 3) focusOrcaWindow falls back to `orca open --json` when no compositor env is set
  const fallbackRes = await focusOrcaWindow({
    orcaBin: "orca",
    env: {},
    platform: "linux",
    execFileImpl: (cmd, args, _opts, cb) => {
      assert.equal(cmd, "orca");
      assert.deepEqual(args, ["open", "--json"]);
      cb(null, '{"ok":true}', "");
    },
  });
  assert.equal(fallbackRes.focused, true);
  assert.equal(fallbackRes.method, "orca-open");
});

test("Orca plugin worker activates, connects to tb-slotsd, updates status bar, and deactivates cleanly", async (t) => {
  const bin = findDaemonBin();
  if (!bin) {
    t.skip("tb-slotsd binary not built");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-plugin-worker-"));
  const sockPath = path.join(tmpDir, "slots.sock");
  const cfgPath = writeHeadlessConfig(tmpDir);

  const daemon = spawn(bin, ["--headless", tmpDir, "--config", cfgPath, "--socket", sockPath], {
    stdio: "ignore",
  });

  try {
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(sockPath)) {
      if (Date.now() > deadline) throw new Error("tb-slotsd socket timeout");
      await new Promise((r) => setTimeout(r, 50));
    }

    const statusUpdates = [];
    const commands = new Map();
    const events = new Map();
    const settingsStore = {
      socketPath: sockPath,
      fullBar: false,
      fps: 4,
      pollMs: 60_000,
    };
    const settingListeners = [];
    const logs = [];

    const mockOrca = {
      api: { major: 1, minor: 9 },
      log(msg) {
        logs.push(msg);
      },
      host: {
        has(method) {
          return method === "statusBar.update";
        },
        async call(method, params) {
          if (method === "statusBar.update") {
            statusUpdates.push(params);
            return { ok: true };
          }
          throw new Error(`unexpected host call: ${method}`);
        },
      },
      commands: {
        register(id, handler) {
          commands.set(id, handler);
          return { dispose() { commands.delete(id); } };
        },
      },
      events: {
        on(event, handler) {
          events.set(event, handler);
          return { dispose() { events.delete(event); } };
        },
      },
      settings: {
        async get(key) {
          return key === undefined ? { ...settingsStore } : settingsStore[key];
        },
        async set(key, value) {
          settingsStore[key] = value;
          for (const fn of settingListeners) fn({ key });
        },
        onDidChange(fn) {
          settingListeners.push(fn);
          return {
            dispose() {
              const i = settingListeners.indexOf(fn);
              if (i >= 0) settingListeners.splice(i, 1);
            },
          };
        },
      },
    };

    await activateWorker(mockOrca);

    // Wait for worker's TouchBarClient to complete hello handshake with tb-slotsd
    const connectDeadline = Date.now() + 3000;
    while (!logs.some((l) => l.includes("connected to tb-slotsd"))) {
      if (Date.now() > connectDeadline) throw new Error(`worker did not connect; logs=${logs.join(" | ")}`);
      await new Promise((r) => setTimeout(r, 40));
    }

    assert.ok(commands.has("touchbar.toggleFull"), "registers toggleFull command");
    assert.ok(commands.has("touchbar.refresh"), "registers refresh command");
    assert.ok(events.has("agent.status.changed"), "subscribes to agent.status.changed");
    assert.ok(
      statusUpdates.some((u) => u.id === "touchbar" && u.text === "Touch Bar"),
      "updates Orca status bar when connected"
    );

    const toggleRes = await commands.get("touchbar.toggleFull")();
    assert.ok(String(toggleRes).includes("Full"), "toggleFull command switches to Full");
    assert.equal(settingsStore.fullBar, true, "persists fullBar setting");

    await deactivateWorker();
    assert.equal(commands.size, 0, "disposes registered commands on deactivate");
    assert.equal(events.size, 0, "disposes event listeners on deactivate");
  } finally {
    try {
      await deactivateWorker();
    } catch {}
    daemon.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 150));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
