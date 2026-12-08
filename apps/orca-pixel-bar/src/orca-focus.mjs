import { execFile } from "node:child_process";

function execFileAsync(cmd, args, opts = {}, execFileImpl = execFile) {
  return new Promise((resolve, reject) => {
    execFileImpl(cmd, args, opts, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
      }
    });
  });
}

/**
 * Build an `orca --worktree <selector>` value for a normalized session.
 */
export function buildWorktreeSelector(session) {
  if (!session) return null;
  if (session.worktreeIdentity) return `identity:${session.worktreeIdentity}`;
  if (session.worktreeId && String(session.worktreeId).includes("::")) {
    return `id:${session.worktreeId}`;
  }
  if (session.worktreePath) return `path:${session.worktreePath}`;
  return null;
}

/**
 * Match a session's paneKey / terminalHandle against `orca terminal list --json` entries.
 */
export function matchTerminalHandle(terminals, session, knownHandle = null) {
  if (!Array.isArray(terminals) || terminals.length === 0) return null;
  if (knownHandle) {
    const byKnown = terminals.find((t) => t.handle === knownHandle);
    if (byKnown) return byKnown.handle;
  }
  const paneKey = session?.paneKey || session?.id || null;
  if (!paneKey) return null;

  for (const t of terminals) {
    if (
      t.handle === paneKey ||
      t.ptyId === paneKey ||
      t.leafId === paneKey ||
      t.tabId === paneKey
    ) {
      return t.handle;
    }
  }
  return null;
}

/**
 * Bring the Orca desktop window to the foreground on the current OS/compositor.
 */
export async function focusOrcaWindow({
  orcaBin = "orca",
  execFileImpl = execFile,
  env = process.env,
  platform = process.platform,
  timeoutMs = 3000,
} = {}) {
  const execOpts = { timeout: timeoutMs, env };

  // 1) Niri Wayland compositor
  const desktop = String(env.XDG_CURRENT_DESKTOP || "").toLowerCase();
  if (env.NIRI_SOCKET || desktop.includes("niri")) {
    try {
      const { stdout } = await execFileAsync("niri", ["msg", "-j", "windows"], execOpts, execFileImpl);
      const windows = JSON.parse(stdout);
      const target = Array.isArray(windows)
        ? windows.find((w) => {
            const appId = String(w?.app_id || "").toLowerCase();
            const title = String(w?.title || "");
            return appId === "orca" || appId.includes("stably-orca") || title === "Orca";
          })
        : null;
      if (target && target.id !== undefined) {
        await execFileAsync(
          "niri",
          ["msg", "action", "focus-window", "--id", String(target.id)],
          execOpts,
          execFileImpl
        );
        return { focused: true, method: "niri", windowId: target.id };
      }
    } catch {
      // Fall through to other methods
    }
  }

  // 2) Hyprland
  if (env.HYPRLAND_INSTANCE_SIGNATURE) {
    try {
      await execFileAsync("hyprctl", ["dispatch", "focuswindow", "class:^orca$"], execOpts, execFileImpl);
      return { focused: true, method: "hyprland" };
    } catch {}
  }

  // 3) Sway
  if (env.SWAYSOCK) {
    try {
      await execFileAsync("swaymsg", ['[app_id="orca"] focus'], execOpts, execFileImpl);
      return { focused: true, method: "sway" };
    } catch {}
  }

  // 4) macOS
  if (platform === "darwin") {
    try {
      await execFileAsync("open", ["-a", "Orca"], execOpts, execFileImpl);
      return { focused: true, method: "macos-open" };
    } catch {}
  }

  // 5) X11 fallback
  if (env.DISPLAY) {
    try {
      await execFileAsync("wmctrl", ["-xa", "orca"], execOpts, execFileImpl);
      return { focused: true, method: "wmctrl" };
    } catch {}
    try {
      await execFileAsync("xdotool", ["search", "--class", "orca", "windowactivate"], execOpts, execFileImpl);
      return { focused: true, method: "xdotool" };
    } catch {}
  }

  // 6) Generic Orca CLI fallback (`orca open` can raise the desktop window)
  try {
    await execFileAsync(orcaBin, ["open", "--json"], { timeout: 5000, env }, execFileImpl);
    return { focused: true, method: "orca-open" };
  } catch (err) {
    return { focused: false, method: "none", error: err.message };
  }
}

/**
 * Focus the Orca desktop window and navigate to the given session's workspace/terminal.
 */
export async function focusOrcaSession(
  session,
  {
    orcaBin = "orca",
    execFileImpl = execFile,
    env = process.env,
    platform = process.platform,
    timeoutMs = 4000,
    terminalHandle = null,
    orcaHost = null,
    logger = null,
  } = {}
) {
  if (!session) {
    return { ok: false, navigated: false, windowFocused: false, error: "no session selected" };
  }

  const execOpts = { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env };
  const selector = buildWorktreeSelector(session);
  const paneKey = String(session.paneKey || session.id || "");
  const isStructuredChat = paneKey.startsWith("structured-agent-session-");

  let navigated = false;
  let navigationMethod = null;
  let navError = null;

  // 1) Try exact terminal switch for terminal-backed agent sessions
  if (!isStructuredChat || terminalHandle) {
    let resolvedHandle = terminalHandle || (paneKey.startsWith("term_") ? paneKey : null);

    if (!resolvedHandle && paneKey) {
      try {
        const listArgs = ["terminal", "list", "--limit", "50", "--json"];
        if (selector) listArgs.splice(2, 0, "--worktree", selector);
        const { stdout } = await execFileAsync(orcaBin, listArgs, execOpts, execFileImpl);
        const parsed = JSON.parse(stdout);
        const terminals = parsed?.result?.terminals || parsed?.terminals || [];
        resolvedHandle = matchTerminalHandle(terminals, session);
      } catch (err) {
        navError = err.message;
      }
    }

    if (resolvedHandle) {
      try {
        const { stdout } = await execFileAsync(
          orcaBin,
          ["terminal", "switch", "--terminal", resolvedHandle, "--json"],
          execOpts,
          execFileImpl
        );
        const parsed = JSON.parse(stdout);
        if (parsed?.ok !== false) {
          navigated = true;
          navigationMethod = "terminal-switch";
        }
      } catch (err) {
        navError = err.message;
      }
    }
  }

  // 2) Activate the session's worktree/workspace if not already switched via terminal
  if (!navigated && selector && session.workspaceKind !== "folder") {
    try {
      const { stdout } = await execFileAsync(
        orcaBin,
        ["worktree", "activate", "--worktree", selector, "--json"],
        execOpts,
        execFileImpl
      );
      const parsed = JSON.parse(stdout);
      if (parsed?.ok !== false) {
        navigated = true;
        navigationMethod = "worktree-activate";
      }
    } catch (err) {
      navError = err.message;
    }
  }

  // 3) Fallback to plugin host workspace.open (e.g. folder workspaces)
  if (!navigated && orcaHost?.has?.("workspace.open") && session.worktreeId) {
    try {
      await orcaHost.call("workspace.open", { workspaceId: session.worktreeId });
      navigated = true;
      navigationMethod = "host-workspace-open";
    } catch (err) {
      navError = err.message;
    }
  }

  // 4) Bring Orca window to foreground
  const win = await focusOrcaWindow({ orcaBin, execFileImpl, env, platform, timeoutMs });

  const result = {
    ok: navigated || win.focused,
    navigated,
    navigationMethod,
    windowFocused: win.focused,
    windowMethod: win.method,
    error: !navigated && !win.focused ? navError || win.error || "focus failed" : null,
  };

  if (typeof logger === "function") {
    logger(
      `[orca-pixel-bar] focus_session id=${session.id} nav=${navigationMethod || "none"} win=${win.method || "none"}`
    );
  }

  return result;
}
