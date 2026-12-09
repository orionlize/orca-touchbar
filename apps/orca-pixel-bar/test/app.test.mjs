import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { TouchBarClient } from "../src/tb-slots-client.mjs";
import { buildCharacterGrid, renderMascotSvg, renderToolPixelIcon } from "../src/pixel-sprite.mjs";
import { OrcaMonitor, classifyTool, groupSessionsByProject, normalizeState, parseOrcaWorktreePs } from "../src/orca-monitor.mjs";
import {
  buildWorktreeSelector,
  focusOrcaSession,
  focusOrcaWindow,
  matchTerminalHandle,
} from "../src/orca-focus.mjs";
import {
  buildChoiceKeystrokes,
  extractAskPromptFromToolInput,
  inspectWaitingSessionPrompt,
  parseTerminalScreenPrompt,
  respondToOrcaAsk,
} from "../src/orca-ask.mjs";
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

test("orca-monitor retains completed sessions, groups by project, and prioritizes waiting > working > error > done", () => {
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
              conversationName: "Finished task (should be retained)",
              lastAssistantMessage: "All checks passed",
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
        {
          worktreeId: "wt-3",
          repo: "repo-c",
          displayName: "Worktree C",
          isActive: false,
          isArchived: false,
          agents: [
            {
              paneKey: "ses-done-only",
              agentType: "codex",
              state: "idle",
              mainAgent: { outcome: "completed" },
              conversationName: "Completed via outcome",
              updatedAt: now - 30_000,
              stateStartedAt: now - 90_000,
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
  assert.equal(normalizeState({ state: "idle", mainAgent: { outcome: "completed" } }), "done");

  const parsed = parseOrcaWorktreePs(mockPs, now);
  // waiting + working + done retained; pure idle excluded
  assert.equal(parsed.sessions.length, 4);
  assert.equal(parsed.counts.waiting, 1);
  assert.equal(parsed.counts.working, 1);
  assert.equal(parsed.counts.done, 2);
  assert.equal(parsed.sessions[0].id, "ses-wait");
  assert.equal(parsed.sessions[1].id, "ses-work");
  assert.equal(parsed.sessions[2].id, "ses-done");
  assert.equal(parsed.sessions[3].id, "ses-done-only");
  assert.equal(parsed.sessions[1].toolCategory, "execute");

  // Projects grouped and ordered by highest-priority session: repo-b (waiting) > repo-a (working+done) > repo-c (done)
  assert.equal(parsed.projects.length, 3);
  assert.deepEqual(
    parsed.projects.map((p) => p.repo),
    ["repo-b", "repo-a", "repo-c"]
  );
  assert.equal(parsed.projects[1].counts.working, 1);
  assert.equal(parsed.projects[1].counts.done, 1);
  assert.equal(parsed.projects[2].state, "done");

  // 3-level navigation state machine: L1 (projects) -> L2 (project_sessions) -> L3 (detail) -> L2 -> L1
  const monitor = new OrcaMonitor();
  monitor.snapshot = { ...parsed, orcaReachable: true, error: null };
  assert.equal(monitor.getViewModel().mode, "projects");

  monitor.selectProject("repo-a");
  let vm = monitor.getViewModel();
  assert.equal(vm.mode, "project_sessions");
  assert.equal(vm.selectedProject.repo, "repo-a");
  assert.deepEqual(
    vm.projectSessions.map((s) => s.id),
    ["ses-work", "ses-done"]
  );

  monitor.selectSession("ses-done");
  vm = monitor.getViewModel();
  assert.equal(vm.mode, "detail");
  assert.equal(vm.selected.id, "ses-done");
  assert.equal(vm.selectedProject.repo, "repo-a");

  monitor.goBack();
  vm = monitor.getViewModel();
  assert.equal(vm.mode, "project_sessions");
  assert.equal(vm.selectedProject.repo, "repo-a");

  monitor.goBack();
  vm = monitor.getViewModel();
  assert.equal(vm.mode, "projects");
  assert.equal(vm.selectedProject, null);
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

  // 1) L1 Projects list view
  const projectsVm = buildDemoViewModel(sessions, null, null);
  assert.equal(projectsVm.mode, "projects");
  const projectsFrame = renderTouchBar({
    width: slot.width,
    height: slot.height,
    viewModel: projectsVm,
    tick: 0,
    fps: 8,
    fullBar: false,
    demoMode: false,
  });
  for (const r of projectsFrame.regions) {
    assert.ok(Buffer.byteLength(r.id, "utf8") <= 64, `region id <= 64 bytes: ${r.id}`);
  }
  const projRes = await client.render("orca_pixel_bar", {
    svg: projectsFrame.svg,
    regions: projectsFrame.regions,
    wait: true,
  });
  assert.equal(projRes.ok, true);
  assert.equal(projRes.rendered, true);

  // Tap first project card -> verify region is "project:0" targeting "orca-touchbar"
  const proj0Region = projectsFrame.regions.find((r) => r.id === "project:0");
  assert.ok(proj0Region, "project:0 region present");
  assert.equal(projectsFrame.projectTargets["project:0"], "orca-touchbar");

  const tapProjPromise = new Promise((resolve) => client.once("tap", resolve));
  await client.debugTouch("down", slot.x + proj0Region.x + 20, 30);
  await client.debugTouch("up", slot.x + proj0Region.x + 20, 30);
  const tapProjEv = await tapProjPromise;
  assert.equal(tapProjEv.region, "project:0");

  // 2) L2 Project sessions list view (includes waiting, working, and done sessions)
  const listVm = buildDemoViewModel(sessions, null, "orca-touchbar");
  assert.equal(listVm.mode, "project_sessions");
  const listFrame = renderTouchBar({
    width: slot.width,
    height: slot.height,
    viewModel: listVm,
    tick: 0,
    fps: 8,
    fullBar: false,
    demoMode: false,
  });
  assert.ok(listFrame.regions.some((r) => r.id === "back"), "back button present in L2 project_sessions view");
  assert.ok(listFrame.regions.some((r) => r.id === "project_context"), "project context anchor present in L2");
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

  // Tap first session card in L2 -> verify region is "session:0"
  const ses0Region = listFrame.regions.find((r) => r.id === "session:0");
  assert.ok(ses0Region, "session:0 region present");
  assert.equal(listFrame.sessionTargets["session:0"], listVm.projectSessions[0].id);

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
  const manyProjects = [
    ...sessions,
    ...["alpha-app", "beta-api", "gamma-cli"].map((repo, i) => ({
      ...sessions[0],
      id: `extra-proj-${i}`,
      repo,
      worktreeName: repo,
    })),
  ];
  const scrolledList = renderTouchBar({
    width: fullSlot.width,
    height: fullSlot.height,
    viewModel: buildDemoViewModel(manyProjects, null, null),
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

test("orca-ask parses toolInput schemas, terminal TUI menus, and dispatches Touch Bar choice responses", async () => {
  // 1) Antigravity ask_question schema
  const agyPrompt = extractAskPromptFromToolInput("ask_question", {
    questions: [
      {
        question: "选择默认 Touch Bar 布局？",
        is_multi_select: false,
        options: ["(Recommended) 混合模式", "全宽接管", "取消"],
      },
    ],
  });
  assert.ok(agyPrompt);
  assert.equal(agyPrompt.kind, "question");
  assert.equal(agyPrompt.question, "选择默认 Touch Bar 布局？");
  assert.equal(agyPrompt.options.length, 3);
  assert.equal(agyPrompt.options[0].label, "混合模式");
  assert.equal(agyPrompt.options[0].recommended, true);
  assert.equal(agyPrompt.options[0].tone, "primary");
  assert.equal(agyPrompt.options[2].tone, "danger");

  // 2) Claude Code AskUserQuestion schema
  const claudePrompt = extractAskPromptFromToolInput("AskUserQuestion", {
    questions: [
      {
        question: "Which auth strategy?",
        multiSelect: false,
        options: [
          { label: "JWT", description: "Stateless bearer token" },
          { label: "Session Cookie", description: "Server-side store" },
        ],
      },
    ],
  });
  assert.ok(claudePrompt);
  assert.equal(claudePrompt.options[0].label, "JWT");
  assert.equal(claudePrompt.options[0].description, "Stateless bearer token");

  // 3) Terminal TUI numbered menu with cursor
  const screenPrompt = parseTerminalScreenPrompt(
    [
      "╭──────────────────────────────────────────╮",
      "│ Do you want to allow `cargo test`?       │",
      "│ ❯ 1. Yes                                 │",
      "│   2. Yes, allow all during this session  │",
      "│   3. No                                  │",
      "╰──────────────────────────────────────────╯",
      "Esc to cancel · Enter to confirm",
    ],
    { toolName: "run_command" }
  );
  assert.ok(screenPrompt);
  assert.equal(screenPrompt.inputMode, "cursor");
  assert.equal(screenPrompt.cursorIndex, 0);
  assert.equal(screenPrompt.options.length, 3);
  assert.equal(screenPrompt.options[0].tone, "primary");
  assert.equal(screenPrompt.options[2].tone, "danger");
  assert.deepEqual(buildChoiceKeystrokes(screenPrompt, screenPrompt.options[0]), ["\r"]);
  assert.deepEqual(buildChoiceKeystrokes(screenPrompt, screenPrompt.options[2]), ["\x1b[B", "\x1b[B", "\r"]);

  // 4) [Y/n] terminal confirmation prompt
  const ynPrompt = parseTerminalScreenPrompt(["Apply database migration? [Y/n]"]);
  assert.ok(ynPrompt);
  assert.equal(ynPrompt.inputMode, "yesno");
  assert.equal(ynPrompt.options.length, 2);
  assert.deepEqual(buildChoiceKeystrokes(ynPrompt, ynPrompt.options[0]), ["y\r"]);
  assert.deepEqual(buildChoiceKeystrokes(ynPrompt, ynPrompt.options[1]), ["n\r"]);

  // 5) Dispatching a choice to a terminal-backed waiting session
  const calls = [];
  const fakeExec = (cmd, args, _opts, cb) => {
    calls.push({ cmd, args });
    if (args[0] === "terminal" && args[1] === "read") {
      cb(
        null,
        JSON.stringify({
          ok: true,
          result: {
            terminal: {
              tail: [
                "Choose deployment target:",
                "❯ 1. Staging (Recommended)",
                "  2. Production",
                "  3. Cancel",
              ],
            },
          },
        }),
        ""
      );
      return;
    }
    if (args[0] === "terminal" && args[1] === "send") {
      cb(null, JSON.stringify({ ok: true }), "");
      return;
    }
    cb(new Error(`unexpected call: ${cmd} ${args.join(" ")}`));
  };

  const termSession = {
    id: "term_abc123",
    paneKey: "term_abc123",
    state: "waiting",
    toolName: "ask_question",
    toolSummary: "Choose deployment target",
  };
  const inspected = await inspectWaitingSessionPrompt(termSession, {
    orcaBin: "/bin/orca",
    execFileImpl: fakeExec,
  });
  assert.ok(inspected);
  assert.equal(inspected.terminalHandle, "term_abc123");
  assert.equal(inspected.canRespondDirectly, true);

  termSession.askPrompt = inspected;
  const sendRes = await respondToOrcaAsk(termSession, inspected.options[1], {
    orcaBin: "/bin/orca",
    execFileImpl: fakeExec,
    stepDelayMs: 0,
  });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.mode, "terminal_send");
  const sendCalls = calls.filter((c) => c.args[0] === "terminal" && c.args[1] === "send");
  assert.equal(sendCalls.length, 2);
  assert.equal(sendCalls[0].args[sendCalls[0].args.indexOf("--text") + 1], "\x1b[B");
  assert.equal(sendCalls[1].args[sendCalls[1].args.indexOf("--text") + 1], "\r");
  assert.ok(!sendCalls[0].args.includes("--enter"), "must send raw PTY bytes without --enter");

  // 6) Structured chat session falls back to focusing Orca
  const chatCalls = [];
  const fakeChatExec = (cmd, args, _opts, cb) => {
    chatCalls.push({ cmd, args });
    if (args[0] === "worktree" && args[1] === "activate") {
      cb(null, JSON.stringify({ ok: true }), "");
      return;
    }
    if (cmd === "niri" && args[2] === "windows") {
      cb(null, JSON.stringify([{ id: 7, app_id: "orca", title: "Orca" }]), "");
      return;
    }
    if (cmd === "niri" && args[2] === "focus-window") {
      cb(null, "", "");
      return;
    }
    cb(new Error(`unexpected: ${cmd} ${args.join(" ")}`));
  };
  const chatRes = await respondToOrcaAsk(
    {
      id: "structured-agent-session-antigravity_1",
      paneKey: "structured-agent-session-antigravity_1",
      worktreeIdentity: "wt2:local:demo",
      state: "waiting",
      askPrompt: agyPrompt,
    },
    agyPrompt.options[0],
    {
      orcaBin: "/bin/orca",
      execFileImpl: fakeChatExec,
      env: { XDG_CURRENT_DESKTOP: "niri", NIRI_SOCKET: "/tmp/niri.sock" },
    }
  );
  assert.equal(chatRes.ok, true);
  assert.equal(chatRes.mode, "focused_orca");
});

test("renderTouchBar renders interactive ask_choice regions and feedback in detail waiting mode", () => {
  const sessions = buildDemoSessions();
  const waiting = sessions.find((s) => s.id === "demo-waiting");
  assert.ok(waiting?.askPrompt?.options?.length === 3, "demo waiting session exposes 3 ask choices");

  const vm = buildDemoViewModel(sessions, waiting.id);
  const frame = renderTouchBar({
    width: 1750,
    height: 60,
    viewModel: vm,
    tick: 0,
    fps: 8,
    fullBar: false,
    demoMode: false,
    scrollX: 0,
  });

  const choiceRegions = frame.regions.filter((r) => r.id.startsWith("ask_choice:"));
  assert.equal(choiceRegions.length, 3, "renders 3 tappable ask_choice regions");
  assert.equal(Object.keys(frame.askChoiceTargets).length, 3);
  assert.equal(frame.askChoiceTargets["ask_choice:0"].option.label, "混合模式");
  assert.ok(frame.svg.includes("等待回应"));
  assert.ok(frame.svg.includes("混合模式"));
  assert.ok(frame.svg.includes("全宽接管"));
  assert.ok(frame.svg.includes("暂不安装"));

  // Feedback state highlights the selected option
  const fbFrame = renderTouchBar({
    width: 1750,
    height: 60,
    viewModel: vm,
    tick: 1,
    fps: 8,
    fullBar: false,
    demoMode: false,
    scrollX: 0,
    askFeedback: { sessionId: waiting.id, optionIndex: 0, message: "已回应: 混合模式" },
  });
  assert.ok(fbFrame.svg.includes("已回应: 混合模式"));
});

test("OrcaMonitor auto-enters waiting ask sessions and respects manual dismissal", () => {
  const monitor = new OrcaMonitor();
  const autoFocused = [];
  monitor.on("auto_focus_ask", (s) => autoFocused.push(s.id));

  const askSession = {
    id: "ses-ask-1",
    repo: "orca-touchbar",
    state: "waiting",
    statusText: "等待回应",
    toolName: "ask_question",
    askPrompt: {
      kind: "question",
      question: "选择部署环境？",
      options: [
        { index: 0, key: "1", label: "Staging", tone: "primary" },
        { index: 1, key: "2", label: "Production", tone: "neutral" },
      ],
    },
    updatedAt: Date.now(),
  };
  const workSession = {
    id: "ses-work-1",
    repo: "other-repo",
    state: "working",
    statusText: "执行命令",
    updatedAt: Date.now() - 1000,
  };

  monitor.snapshot = {
    sessions: [askSession, workSession],
    projects: groupSessionsByProject([askSession, workSession]),
    counts: { waiting: 1, working: 1, error: 0, done: 0, total: 2 },
    fetchedAt: Date.now(),
    orcaReachable: true,
    error: null,
  };

  // 1) Auto-enters ask session directly into detail view
  const entered = monitor.maybeAutoEnterAsk();
  assert.equal(entered?.id, "ses-ask-1");
  assert.equal(monitor.getViewModel().mode, "detail");
  assert.equal(monitor.getViewModel().selected?.id, "ses-ask-1");
  assert.deepEqual(autoFocused, ["ses-ask-1"]);

  // 2) Calling again for the same ask does not re-emit
  assert.equal(monitor.maybeAutoEnterAsk(), null);
  assert.equal(autoFocused.length, 1);

  // 3) User taps Back -> dismissed for this waiting cycle, should not yank user back
  monitor.goBack();
  assert.equal(monitor.getViewModel().mode, "project_sessions");
  assert.equal(monitor.maybeAutoEnterAsk(), null);
  assert.equal(monitor.getViewModel().mode, "project_sessions");

  // 4) Session leaves waiting, then later enters a new ask -> auto-enters again
  const resumedSession = { ...askSession, state: "working", askPrompt: null };
  monitor.snapshot.sessions = [resumedSession, workSession];
  monitor.snapshot.projects = groupSessionsByProject(monitor.snapshot.sessions);
  assert.equal(monitor.maybeAutoEnterAsk(), null);

  const nextAskSession = {
    ...askSession,
    state: "waiting",
    askPrompt: {
      kind: "question",
      question: "是否运行发布脚本？",
      options: [
        { index: 0, key: "1", label: "是", tone: "primary" },
        { index: 1, key: "2", label: "否", tone: "danger" },
      ],
    },
  };
  monitor.snapshot.sessions = [nextAskSession, workSession];
  monitor.snapshot.projects = groupSessionsByProject(monitor.snapshot.sessions);
  const reEntered = monitor.maybeAutoEnterAsk();
  assert.equal(reEntered?.id, "ses-ask-1");
  assert.equal(monitor.getViewModel().mode, "detail");
  assert.deepEqual(autoFocused, ["ses-ask-1", "ses-ask-1"]);
});
