#!/usr/bin/env node
/**
 * Orca Pixel-Art Cross-Session Agent Touch Bar App
 *
 * Built on the `tb-slots` Node.js SDK (`sdk/node/index.mjs`) and rendered
 * through the `tb-slotsd` daemon.
 *
 * Usage:
 *   node src/index.mjs                      # Live active-session Orca monitor
 *   node src/index.mjs --full               # Full 2008x60 Touch Bar takeover
 *   node src/index.mjs --demo               # Interactive demo (active list + detail progress)
 *   node src/index.mjs --socket /tmp/tb/slots.sock
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TouchBarClient } from "./tb-slots-client.mjs";
import { OrcaMonitor } from "./orca-monitor.mjs";
import { focusOrcaSession } from "./orca-focus.mjs";
import { renderMinimizedDock, renderTouchBar } from "./renderer.mjs";
import { TouchScroller } from "./scroller.mjs";

const SLOT_NAME = "orca_pixel_bar";

export function resolveOrcaBin(configured) {
  if (configured && configured !== "orca") return configured;
  if (process.env.ORCA_BIN) return process.env.ORCA_BIN;
  const candidates = [
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "orca", "linux-orca-cli-shim", "orca"),
    "/opt/stably-orca/resources/bin/orca-ide",
  ];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {}
  }
  return "orca";
}

function parseArgs(argv) {
  const opts = {
    socketPath: process.env.TB_SLOTS_SOCKET || undefined,
    fullBar: false,
    demo: false,
    fps: 8,
    pollMs: 1200,
    orcaBin: resolveOrcaBin(process.env.ORCA_BIN || "orca"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--full") opts.fullBar = true;
    else if (a === "--demo") opts.demo = true;
    else if (a === "--socket" && argv[i + 1]) opts.socketPath = argv[++i];
    else if (a === "--fps" && argv[i + 1]) opts.fps = Math.max(1, Math.min(30, Number(argv[++i]) || 8));
    else if (a === "--poll-ms" && argv[i + 1]) opts.pollMs = Math.max(300, Number(argv[++i]) || 1200);
    else if (a === "--orca-bin" && argv[i + 1]) opts.orcaBin = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log(`Usage: orca-pixel-bar [options]

Options:
  --socket <path>   Path to tb-slotsd Unix socket (default: /run/tb-slots/slots.sock)
  --full            Take over the entire 2008x60 Touch Bar (default: with Volume keys)
  --demo            Run interactive demo with active sessions & detail progress views
  --fps <n>         Animation frames per second (1-30, default: 8)
  --poll-ms <ms>    Orca cross-session poll interval in ms (default: 1200)
  --orca-bin <bin>  Path to orca CLI binary (default: auto-detected orca)
`);
      process.exit(0);
    }
  }
  return opts;
}

export function buildDemoSessions(now = Date.now()) {
  return [
    {
      id: "demo-exec",
      repo: "orca-touchbar",
      worktreeName: "orca-touchbar",
      isActiveWorktree: true,
      agentType: "antigravity",
      agentTag: "AGY",
      state: "working",
      statusText: "执行命令",
      toolName: "execute",
      toolCategory: "execute",
      toolSummary: "cargo test --release && npm test",
      title: "像素风 Touch Bar 动态状态条开发",
      prompt: "支持滚动与点击会话查看具体执行进度",
      lastMessage: "正在运行 daemon 与 SDK 集成测试验证渲染帧与触摸事件",
      startedAt: now - 48_000,
      updatedAt: now,
      unread: false,
      children: [
        {
          id: "child-1",
          agentTag: "AGY",
          state: "working",
          statusText: "检索代码",
          toolName: "search",
          toolCategory: "search",
          toolSummary: "MARGIN_Y in daemon/src/",
          title: "检查系统按钮高度",
          startedAt: now - 12_000,
        },
      ],
      childCount: 1,
      steps: [
        { label: "execute", detail: "cargo test --release && npm test", category: "execute", state: "working", at: now - 4000, active: true },
        { label: "edit_file", detail: "src/renderer.mjs", category: "edit", state: "working", at: now - 18_000, active: false },
        { label: "edit_file", detail: "src/orca-monitor.mjs", category: "edit", state: "working", at: now - 32_000, active: false },
        { label: "read_file", detail: "daemon/src/layout.rs", category: "read", state: "working", at: now - 45_000, active: false },
      ],
    },
    {
      id: "demo-waiting",
      repo: "orca-touchbar",
      worktreeName: "orca-touchbar",
      isActiveWorktree: true,
      agentType: "claude",
      agentTag: "CLAUDE",
      state: "waiting",
      statusText: "等待确认",
      toolName: "run_command",
      toolCategory: "execute",
      toolSummary: "sudo scripts/install.sh",
      title: "安装 tb-slotsd 系统服务",
      prompt: "帮我把 tb-slotsd 安装为 systemd 服务",
      lastMessage: "已构建 release 二进制，等待确认执行安装脚本",
      startedAt: now - 15_000,
      updatedAt: now - 1000,
      unread: true,
      children: [],
      childCount: 0,
      steps: [
        { label: "run_command", detail: "等待批准 sudo scripts/install.sh", category: "execute", state: "waiting", at: now - 1000, active: true },
        { label: "execute", detail: "cargo build --release", category: "execute", state: "working", at: now - 14_000, active: false },
      ],
    },
    {
      id: "demo-edit",
      repo: "di-flow",
      worktreeName: "di-flow/redfish",
      isActiveWorktree: false,
      agentType: "claude",
      agentTag: "CLAUDE",
      state: "working",
      statusText: "编辑文件",
      toolName: "edit_file",
      toolCategory: "edit",
      toolSummary: "src/pipeline/render.ts",
      title: "蓝图资产异步构建优化",
      prompt: "优化蓝图节点并发渲染管线",
      lastMessage: "正在拆分异步渲染队列并补充并发限流",
      startedAt: now - 35_000,
      updatedAt: now - 2000,
      unread: false,
      children: [],
      childCount: 0,
      steps: [
        { label: "edit_file", detail: "src/pipeline/render.ts", category: "edit", state: "working", at: now - 2000, active: true },
        { label: "search", detail: "RenderQueue in src/", category: "search", state: "working", at: now - 24_000, active: false },
      ],
    },
    {
      id: "demo-search",
      repo: "short-play",
      worktreeName: "toonflow",
      isActiveWorktree: false,
      agentType: "codex",
      agentTag: "CODEX",
      state: "working",
      statusText: "检索代码",
      toolName: "search",
      toolCategory: "search",
      toolSummary: "workflow graph scheduler",
      title: "剧流 studio 二次开发调研",
      prompt: "对比剧流 studio 与 toonflow 调度引擎",
      lastMessage: "正在扫描调度器核心源码与插件扩展点",
      startedAt: now - 62_000,
      updatedAt: now - 3000,
      unread: false,
      children: [],
      childCount: 0,
      steps: [
        { label: "search", detail: "workflow graph scheduler", category: "search", state: "working", at: now - 3000, active: true },
        { label: "read_file", detail: "packages/core/engine.ts", category: "read", state: "working", at: now - 40_000, active: false },
      ],
    },
  ];
}

export function buildDemoViewModel(sessions, selectedId = null) {
  const selected = selectedId ? sessions.find((s) => s.id === selectedId) || null : null;
  const counts = { waiting: 0, working: 0, error: 0, total: sessions.length };
  for (const s of sessions) {
    if (counts[s.state] !== undefined) counts[s.state]++;
  }
  return {
    mode: selected ? "detail" : "list",
    sessions,
    selected,
    focused: selected || sessions[0] || null,
    counts,
    orcaReachable: true,
    error: null,
  };
}

export async function startApp(opts = {}) {
  const log = typeof opts.logger === "function" ? opts.logger : (msg) => console.log(msg);
  const logError = typeof opts.logger === "function" ? opts.logger : (msg) => console.error(msg);
  const onStateChange = typeof opts.onStateChange === "function" ? opts.onStateChange : null;

  const fps = Math.max(1, Math.min(30, Number(opts.fps) || 8));
  const pollMs = Math.max(300, Number(opts.pollMs) || 1200);

  const client = new TouchBarClient({
    client: "orca-pixel-bar",
    socketPath: opts.socketPath,
  });

  const orcaBin = resolveOrcaBin(opts.orcaBin);
  const monitor = opts.demo ? null : new OrcaMonitor({ orcaBin, pollMs });

  const demoSessions = opts.demo ? buildDemoSessions() : [];
  let demoSelectedId = null;

  let fullBar = Boolean(opts.fullBar);
  let systemMode = false;
  let slotSize = { width: fullBar ? 2008 : 1750, height: 60 };
  let visible = true;
  let tick = 0;
  let renderTimer = null;
  let inertiaTimer = null;
  let lastInertiaTs = 0;
  let lastDragPushTs = 0;
  let layoutBusy = false;
  let layoutActive = false;
  let focusBusy = false;
  let lastSessionTargets = {};
  const scroller = new TouchScroller();

  function currentViewModel() {
    if (opts.demo) {
      return buildDemoViewModel(demoSessions, demoSelectedId);
    }
    return monitor.getViewModel();
  }

  function resetScroll() {
    stopInertiaLoop();
    scroller.offset = 0;
    scroller.velocity = 0;
  }

  function getState() {
    const vm = currentViewModel();
    return {
      connected: client.connected,
      layoutActive,
      fullBar,
      systemMode,
      counts: vm.counts,
      orcaReachable: vm.orcaReachable,
    };
  }

  function notifyStateChange() {
    if (onStateChange) {
      try {
        onStateChange(getState());
      } catch {}
    }
  }

  function pushFrame(wait = false) {
    if (!client.connected || !visible || layoutBusy || !layoutActive) return Promise.resolve();
    const res = systemMode
      ? renderMinimizedDock({
          width: slotSize.width,
          height: slotSize.height,
          viewModel: currentViewModel(),
          tick,
          fps,
        })
      : renderTouchBar({
          width: slotSize.width,
          height: slotSize.height,
          viewModel: currentViewModel(),
          tick,
          fps,
          fullBar,
          demoMode: opts.demo,
          scrollX: scroller.offset,
        });
    lastSessionTargets = res.sessionTargets || {};
    if (res.scrollMetrics) {
      scroller.setMaxOffset(res.scrollMetrics.maxScrollX);
    }
    return client.render(SLOT_NAME, { svg: res.svg, regions: res.regions, wait }).catch((err) => {
      if (wait) logError(`[orca-pixel-bar] render failed: ${err.message}`);
    });
  }

  function stopInertiaLoop() {
    if (!inertiaTimer) return;
    clearInterval(inertiaTimer);
    inertiaTimer = null;
  }

  function startInertiaLoop() {
    if (inertiaTimer || !scroller.isCoasting) return;
    lastInertiaTs = Date.now();
    inertiaTimer = setInterval(() => {
      const now = Date.now();
      const dt = now - lastInertiaTs;
      lastInertiaTs = now;
      const moved = scroller.stepInertia(dt);
      if (moved) pushFrame(false);
      if (!scroller.isCoasting) stopInertiaLoop();
    }, 40);
  }

  function startRenderLoop() {
    if (renderTimer) return;
    renderTimer = setInterval(() => {
      tick += 1;
      pushFrame(false);
    }, Math.round(1000 / fps));
  }

  function stopRenderLoop() {
    if (!renderTimer) return;
    clearInterval(renderTimer);
    renderTimer = null;
  }

  async function applyLayout() {
    if (layoutBusy || !client.connected) return;
    layoutBusy = true;
    stopRenderLoop();
    try {
      const buttons = systemMode
        ? [
            { slot: SLOT_NAME, width: 1, press_feedback: true, wake: true },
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
          ]
        : fullBar
          ? [{ slot: SLOT_NAME, width: 1, press_feedback: true, wake: true }]
          : [
              { slot: SLOT_NAME, width: 15, press_feedback: true, wake: true },
              { icon: "volume_down", key: "VolumeDown", width: 1 },
              { icon: "volume_up", key: "VolumeUp", width: 1 },
            ];

      const reply = await client.setLayout(buttons, { layer: 0 });
      const slot = reply.slots.find((s) => s.name === SLOT_NAME);
      if (slot) {
        layoutActive = true;
        slotSize = { width: slot.width, height: slot.height };
        visible = slot.visible;
        const modeName = systemMode ? "system-dock" : fullBar ? "full" : "hybrid";
        log(
          `[orca-pixel-bar] layout=${modeName} slot=${slot.width}x${slot.height} visible=${slot.visible}`
        );
      }
    } finally {
      layoutBusy = false;
    }
    if (layoutActive && visible) {
      await pushFrame(true);
      startRenderLoop();
    }
    notifyStateChange();
  }

  async function releaseLayout() {
    if (layoutBusy || !layoutActive) return;
    layoutBusy = true;
    stopRenderLoop();
    resetScroll();
    systemMode = false;
    try {
      if (client.connected) {
        await client.clearLayout({ layer: 0 });
      }
      layoutActive = false;
      log("[orca-pixel-bar] no active sessions -> restored system Touch Bar");
    } catch (err) {
      logError(`[orca-pixel-bar] clearLayout failed: ${err.message}`);
    } finally {
      layoutBusy = false;
    }
    notifyStateChange();
  }

  async function syncLayoutWithSessions() {
    if (!client.connected || layoutBusy) {
      notifyStateChange();
      return;
    }
    const vm = currentViewModel();
    const hasActive = opts.demo || vm.sessions.length > 0;
    if (hasActive) {
      if (!layoutActive) {
        try {
          await applyLayout();
          if (vm.counts?.waiting > 0 || vm.counts?.error > 0) {
            client.wake().catch(() => {});
          }
        } catch (err) {
          logError(`[orca-pixel-bar] setLayout failed: ${err.message}`);
        }
      } else {
        pushFrame(false);
        notifyStateChange();
      }
    } else if (layoutActive) {
      await releaseLayout();
    } else {
      notifyStateChange();
    }
  }

  if (monitor) {
    monitor.on("attention", (sessions) => {
      const names = sessions.map((s) => `${s.agentTag}:${s.statusText}`).join(", ");
      log(`[orca-pixel-bar] attention (${names}) -> waking Touch Bar`);
      if (client.connected && layoutActive) client.wake().catch(() => {});
    });
    monitor.on("update", () => {
      void syncLayoutWithSessions();
    });
  }

  client.on("ready", async (info) => {
    log(`[orca-pixel-bar] connected to ${info.server} (${info.width}x${info.height})`);
    notifyStateChange();
    if (opts.demo) {
      try {
        await applyLayout();
      } catch (err) {
        logError(`[orca-pixel-bar] setLayout failed: ${err.message}`);
      }
    } else {
      monitor.start();
      void syncLayoutWithSessions();
    }
  });

  client.on("slot", (ev) => {
    if (ev.slot !== SLOT_NAME || !layoutActive) return;
    slotSize = { width: ev.width, height: ev.height };
    visible = ev.visible;
    if (visible) {
      pushFrame(false);
      startRenderLoop();
    } else {
      stopRenderLoop();
    }
  });

  client.on("touch", (ev) => {
    if (ev.slot !== SLOT_NAME) return;
    const now = Date.now();
    const { moved, ended } = scroller.onTouch(ev, now);
    if (ev.phase === "down") {
      stopInertiaLoop();
    } else if (moved && now - lastDragPushTs >= 33) {
      lastDragPushTs = now;
      pushFrame(false);
    } else if (ended) {
      if (scroller.isCoasting) {
        startInertiaLoop();
      } else if (scroller.wasDragging) {
        pushFrame(false);
      }
    }
  });

  client.on("tap", async (ev) => {
    if (ev.slot !== SLOT_NAME || !ev.region) return;
    if (scroller.consumeDragFlag()) return;

    if (ev.region === "to_system") {
      systemMode = true;
      resetScroll();
      try {
        await applyLayout();
      } catch (err) {
        console.error("[orca-pixel-bar] to_system failed:", err.message);
      }
      return;
    }

    if (ev.region === "to_agent") {
      systemMode = false;
      resetScroll();
      try {
        await applyLayout();
      } catch (err) {
        console.error("[orca-pixel-bar] to_agent failed:", err.message);
      }
      return;
    }

    if (ev.region === "toggle_layout") {
      fullBar = !fullBar;
      try {
        await applyLayout();
      } catch (err) {
        console.error("[orca-pixel-bar] toggle_layout failed:", err.message);
      }
      return;
    }

    if (ev.region === "back") {
      resetScroll();
      if (opts.demo) {
        demoSelectedId = null;
        pushFrame(false);
      } else {
        monitor.clearSelection();
      }
      return;
    }

    if (ev.region === "focus_session") {
      const vm = currentViewModel();
      const sel = vm.selected;
      if (!sel || focusBusy) return;
      focusBusy = true;
      try {
        if (typeof opts.onFocusSession === "function") {
          await opts.onFocusSession(sel);
        } else if (opts.demo) {
          log(`[orca-pixel-bar] demo focus_session -> ${sel.id} (${sel.worktreeName || sel.repo})`);
        } else {
          const terminalHandle =
            typeof opts.resolveTerminalHandle === "function"
              ? opts.resolveTerminalHandle(sel.paneKey || sel.id)
              : null;
          const res = await focusOrcaSession(sel, {
            orcaBin,
            orcaHost: opts.orcaHost,
            terminalHandle,
            logger: log,
          });
          if (!res.ok && res.error) {
            logError(`[orca-pixel-bar] focus_session failed: ${res.error}`);
          }
        }
      } catch (err) {
        logError(`[orca-pixel-bar] focus_session error: ${err.message}`);
      } finally {
        focusBusy = false;
      }
      return;
    }

    if (ev.region.startsWith("session:")) {
      const targetId = lastSessionTargets[ev.region];
      if (!targetId) return;
      resetScroll();
      if (opts.demo) {
        demoSelectedId = targetId;
        pushFrame(false);
      } else {
        monitor.selectSession(targetId);
      }
      return;
    }

    if (ev.region === "mascot") {
      if (opts.demo) {
        // Toggle between list view and first session detail in demo mode
        resetScroll();
        demoSelectedId = demoSelectedId ? null : demoSessions[0]?.id || null;
        pushFrame(false);
      } else {
        monitor.pollNow();
      }
    }
  });

  client.on("disconnect", () => {
    layoutActive = false;
    stopRenderLoop();
    stopInertiaLoop();
    log("[orca-pixel-bar] disconnected from tb-slotsd, retrying...");
    notifyStateChange();
  });

  client.on("error", (err) => {
    logError(`[orca-pixel-bar] socket error: ${err.message}`);
  });

  let shuttingDown = false;

  async function setFullBar(nextFullBar) {
    const next = Boolean(nextFullBar);
    if (fullBar === next) return fullBar;
    fullBar = next;
    if (layoutActive && !systemMode && client.connected) {
      try {
        await applyLayout();
      } catch (err) {
        logError(`[orca-pixel-bar] setFullBar failed: ${err.message}`);
      }
    } else {
      notifyStateChange();
    }
    return fullBar;
  }

  async function toggleFullBar() {
    return setFullBar(!fullBar);
  }

  function refresh() {
    if (monitor) monitor.pollNow();
    else pushFrame(false);
  }

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    stopRenderLoop();
    stopInertiaLoop();
    if (monitor) monitor.stop();
    try {
      if (client.connected) await client.clearLayout();
    } catch {}
    client.close();
  }

  const onSignal = async () => {
    await shutdown();
    if (typeof opts.onExit === "function") {
      opts.onExit(0);
    } else {
      process.exit(0);
    }
  };
  if (opts.registerSignals !== false) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }

  client.connect().catch((err) => {
    logError(`[orca-pixel-bar] initial connect failed (${err.message}), will retry...`);
    notifyStateChange();
  });

  return { client, monitor, shutdown, setFullBar, toggleFullBar, refresh, getState };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
}

if (isMainModule()) {
  const opts = parseArgs(process.argv.slice(2));
  startApp(opts);
}
