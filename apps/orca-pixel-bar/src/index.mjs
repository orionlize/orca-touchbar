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
import { OrcaMonitor, groupSessionsByProject } from "./orca-monitor.mjs";
import { focusOrcaSession } from "./orca-focus.mjs";
import { respondToOrcaAsk } from "./orca-ask.mjs";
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
      statusText: "等待回应",
      toolName: "ask_question",
      toolCategory: "think",
      toolSummary: "安装 tb-slotsd 时选择哪种默认布局？",
      askPrompt: {
        kind: "question",
        source: "demo",
        question: "安装 tb-slotsd 时选择哪种默认布局？",
        multiSelect: false,
        cursorIndex: 0,
        inputMode: "cursor",
        terminalHandle: null,
        canRespondDirectly: true,
        options: [
          {
            index: 0,
            key: "1",
            label: "混合模式",
            description: "保留右侧音量键 (推荐)",
            recommended: true,
            tone: "primary",
            sendText: "1",
          },
          {
            index: 1,
            key: "2",
            label: "全宽接管",
            description: "2008×60 整条展示",
            recommended: false,
            tone: "neutral",
            sendText: "2",
          },
          {
            index: 2,
            key: "3",
            label: "暂不安装",
            description: "跳过系统服务",
            recommended: false,
            tone: "danger",
            sendText: "3",
          },
        ],
      },
      title: "安装 tb-slotsd 系统服务",
      prompt: "帮我把 tb-slotsd 安装为 systemd 服务",
      lastMessage: "已构建 release 二进制，等待选择默认 Touch Bar 布局",
      startedAt: now - 15_000,
      updatedAt: now - 1000,
      unread: true,
      children: [],
      childCount: 0,
      steps: [
        { label: "ask_question", detail: "等待选择默认 Touch Bar 布局", category: "think", state: "waiting", at: now - 1000, active: true },
        { label: "execute", detail: "cargo build --release", category: "execute", state: "working", at: now - 14_000, active: false },
      ],
    },
    {
      id: "demo-done-orca",
      repo: "orca-touchbar",
      worktreeName: "orca-touchbar",
      isActiveWorktree: true,
      agentType: "codex",
      agentTag: "CODEX",
      state: "done",
      statusText: "已完成",
      toolName: null,
      toolCategory: null,
      toolSummary: "",
      title: "补全单元与集成测试用例",
      prompt: "运行全部 Touch Bar 渲染与交互测试",
      lastMessage: "全部 18 项单元与集成测试通过",
      startedAt: now - 134_000,
      updatedAt: now - 20_000,
      unread: false,
      children: [],
      childCount: 0,
      steps: [
        { label: "done", detail: "全部 18 项单元与集成测试通过", category: "think", state: "done", at: now - 20_000, active: true },
        { label: "execute", detail: "npm test", category: "execute", state: "working", at: now - 35_000, active: false },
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
      id: "demo-error",
      repo: "orca-core",
      worktreeName: "orca-core",
      isActiveWorktree: false,
      agentType: "gemini",
      agentTag: "GEMINI",
      state: "error",
      statusText: "执行异常",
      toolName: "execute",
      toolCategory: "execute",
      toolSummary: "cargo build · exit code 101",
      title: "编译核心调度模块",
      prompt: "编译 release 目标并检查警告",
      lastMessage: "cargo build --release 退出码 101",
      startedAt: now - 185_000,
      updatedAt: now - 15_000,
      unread: true,
      children: [],
      childCount: 0,
      steps: [
        { label: "execute", detail: "cargo build · exit code 101", category: "execute", state: "error", at: now - 15_000, active: true },
      ],
    },
    {
      id: "demo-done-toonflow",
      repo: "toonflow",
      worktreeName: "toonflow",
      isActiveWorktree: false,
      agentType: "codex",
      agentTag: "CODEX",
      state: "done",
      statusText: "已完成",
      toolName: null,
      toolCategory: null,
      toolSummary: "",
      title: "剧流 studio 调度引擎调研",
      prompt: "对比剧流 studio 与 toonflow 调度引擎",
      lastMessage: "已完成调度器核心源码与插件扩展点对比报告",
      startedAt: now - 240_000,
      updatedAt: now - 60_000,
      unread: false,
      children: [],
      childCount: 0,
      steps: [
        { label: "done", detail: "已完成调度器核心源码与插件扩展点对比报告", category: "think", state: "done", at: now - 60_000, active: true },
        { label: "read_file", detail: "packages/core/engine.ts", category: "read", state: "working", at: now - 120_000, active: false },
      ],
    },
  ];
}

export function buildDemoViewModel(sessions, selectedId = null, selectedProjectRepo = null) {
  const projects = groupSessionsByProject(sessions);
  const selected = selectedId ? sessions.find((s) => s.id === selectedId) || null : null;
  const resolvedRepo = selected ? selected.repo || "orca" : selectedProjectRepo;
  const selectedProject = resolvedRepo ? projects.find((p) => p.repo === resolvedRepo) || null : null;
  const projectSessions = selectedProject ? selectedProject.sessions : [];
  const counts = { waiting: 0, working: 0, error: 0, done: 0, total: sessions.length };
  for (const s of sessions) {
    if (counts[s.state] !== undefined) counts[s.state]++;
  }
  const mode = selected ? "detail" : selectedProject ? "project_sessions" : "projects";
  return {
    mode,
    projects,
    selectedProject,
    projectSessions,
    sessions,
    selected,
    focused: selected || selectedProject?.topSession || projects[0]?.topSession || sessions[0] || null,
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
  const monitor = opts.demo
    ? null
    : new OrcaMonitor({
        orcaBin,
        pollMs,
        orcaHost: opts.orcaHost,
        resolveTerminalHandle: opts.resolveTerminalHandle,
      });

  const demoSessions = opts.demo ? buildDemoSessions() : [];
  const initialDemoWaiting = opts.demo ? demoSessions.find((s) => s.state === "waiting") || null : null;
  let demoSelectedProject = initialDemoWaiting ? initialDemoWaiting.repo || "orca" : null;
  let demoSelectedId = initialDemoWaiting ? initialDemoWaiting.id : null;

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
  let askBusy = false;
  let askFeedback = null;
  let askFeedbackTimer = null;
  let lastSessionTargets = {};
  let lastProjectTargets = {};
  let lastAskChoiceTargets = {};
  const scroller = new TouchScroller();

  function setAskFeedback(next, durationMs = 2500) {
    if (askFeedbackTimer) {
      clearTimeout(askFeedbackTimer);
      askFeedbackTimer = null;
    }
    askFeedback = next;
    if (next && durationMs > 0) {
      askFeedbackTimer = setTimeout(() => {
        askFeedbackTimer = null;
        askFeedback = null;
        pushFrame(false);
      }, durationMs);
    }
  }

  function currentViewModel() {
    if (opts.demo) {
      return buildDemoViewModel(demoSessions, demoSelectedId, demoSelectedProject);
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
          askFeedback,
        });
    lastSessionTargets = res.sessionTargets || {};
    lastProjectTargets = res.projectTargets || {};
    lastAskChoiceTargets = res.askChoiceTargets || {};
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
    monitor.on("auto_focus_ask", async (session) => {
      log(
        `[orca-pixel-bar] auto-enter ask session -> ${session.id} (${session.askPrompt?.question || session.statusText})`
      );
      resetScroll();
      if (systemMode) {
        systemMode = false;
        if (client.connected && !layoutBusy) {
          try {
            await applyLayout();
          } catch (err) {
            logError(`[orca-pixel-bar] auto-enter applyLayout failed: ${err.message}`);
          }
        }
      }
      if (client.connected && layoutActive) {
        client.wake().catch(() => {});
        pushFrame(false);
      }
    });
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
      if (monitor?.selectedId) {
        monitor.dismissWaitingSession(monitor.selectedId);
      }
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
        if (demoSelectedId) {
          demoSelectedId = null;
        } else if (demoSelectedProject) {
          demoSelectedProject = null;
        }
        pushFrame(false);
      } else {
        monitor.goBack();
        const vm = currentViewModel();
        log(`[orca-pixel-bar] back -> mode=${vm.mode}${vm.selectedProject ? ` project=${vm.selectedProject.repo}` : ""}`);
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

    if (ev.region.startsWith("ask_choice:")) {
      const target = lastAskChoiceTargets[ev.region];
      const vm = currentViewModel();
      const sel = vm.selected;
      if (!target || !sel || sel.id !== target.sessionId || askBusy) return;
      askBusy = true;
      try {
        if (typeof opts.onAskRespond === "function") {
          setAskFeedback({
            sessionId: sel.id,
            optionIndex: target.optionIndex,
            message: "已发送",
          });
          pushFrame(false);
          await opts.onAskRespond(sel, target.option);
        } else if (opts.demo) {
          log(`[orca-pixel-bar] demo ask_choice -> ${sel.id} [${target.option.key}] ${target.option.label}`);
          setAskFeedback({
            sessionId: sel.id,
            optionIndex: target.optionIndex,
            message: `已选: ${target.option.label}`,
          }, 1200);
          pushFrame(false);
          setTimeout(() => {
            const targetDemo = demoSessions.find((s) => s.id === sel.id);
            if (!targetDemo || targetDemo.state !== "waiting") return;
            targetDemo.state = target.option.tone === "danger" ? "done" : "working";
            targetDemo.statusText = target.option.tone === "danger" ? "已跳过" : "执行命令";
            targetDemo.toolName = target.option.tone === "danger" ? null : "execute";
            targetDemo.toolCategory = target.option.tone === "danger" ? null : "execute";
            targetDemo.toolSummary =
              target.option.tone === "danger" ? "" : `已选择 ${target.option.label}，正在执行安装…`;
            targetDemo.askPrompt = null;
            targetDemo.updatedAt = Date.now();
            setAskFeedback(null, 0);
            pushFrame(false);
          }, 900);
        } else {
          setAskFeedback({
            sessionId: sel.id,
            optionIndex: target.optionIndex,
            message: "发送中…",
          }, 4000);
          pushFrame(false);
          const terminalHandle =
            typeof opts.resolveTerminalHandle === "function"
              ? opts.resolveTerminalHandle(sel.paneKey || sel.id)
              : null;
          const res = await respondToOrcaAsk(sel, target.option, {
            orcaBin,
            orcaHost: opts.orcaHost,
            terminalHandle,
            logger: log,
          });
          setAskFeedback({
            sessionId: sel.id,
            optionIndex: target.optionIndex,
            message: res.message || (res.ok ? "已发送" : "发送失败"),
          }, 2500);
          pushFrame(false);
          if (!res.ok && res.error) {
            logError(`[orca-pixel-bar] ask_choice failed: ${res.error}`);
          }
          if (monitor) {
            monitor.invalidateAskPrompt(sel.id);
            setTimeout(() => monitor.pollNow(), 350);
          }
        }
      } catch (err) {
        logError(`[orca-pixel-bar] ask_choice error: ${err.message}`);
        setAskFeedback({
          sessionId: sel.id,
          optionIndex: target.optionIndex,
          message: "发送失败",
        }, 2000);
        pushFrame(false);
      } finally {
        askBusy = false;
      }
      return;
    }

    if (ev.region.startsWith("project:")) {
      const targetRepo = lastProjectTargets[ev.region];
      if (!targetRepo) return;
      resetScroll();
      if (opts.demo) {
        demoSelectedProject = targetRepo;
        demoSelectedId = null;
        pushFrame(false);
      } else {
        log(`[orca-pixel-bar] open project -> ${targetRepo}`);
        monitor.selectProject(targetRepo);
      }
      return;
    }

    if (ev.region.startsWith("session:")) {
      const targetId = lastSessionTargets[ev.region];
      if (!targetId) return;
      resetScroll();
      if (opts.demo) {
        demoSelectedId = targetId;
        const found = demoSessions.find((s) => s.id === targetId);
        if (found) demoSelectedProject = found.repo || "orca";
        pushFrame(false);
      } else {
        log(`[orca-pixel-bar] open session detail -> ${targetId}`);
        monitor.selectSession(targetId);
      }
      return;
    }

    if (ev.region === "mascot") {
      if (opts.demo) {
        // Cycle L1 (projects) -> L2 (first project) -> L3 (first session) -> L1 in demo mode
        resetScroll();
        const vm = currentViewModel();
        if (vm.mode === "projects") {
          demoSelectedProject = vm.projects[0]?.repo || null;
          demoSelectedId = null;
        } else if (vm.mode === "project_sessions") {
          demoSelectedId = vm.projectSessions[0]?.id || null;
        } else {
          demoSelectedProject = null;
          demoSelectedId = null;
        }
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
    if (askFeedbackTimer) {
      clearTimeout(askFeedbackTimer);
      askFeedbackTimer = null;
    }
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
