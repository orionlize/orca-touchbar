/**
 * Orca trusted-worker plugin entrypoint for Orca Pixel Touch Bar.
 *
 * Orca automatically starts this worker whenever the plugin is enabled (because
 * it declares `main` + `contributes.statusBarItems`) and calls `deactivate()`
 * when Orca closes or the plugin is disabled, cleanly restoring the system
 * Touch Bar via `tb-slotsd`.
 */
import { startApp } from "./index.mjs";

const STATUS_ITEM_ID = "touchbar";

let activeApp = null;
let disposables = [];

function formatStatusBarUpdate(state) {
  if (!state.connected) {
    return {
      id: STATUS_ITEM_ID,
      text: "Touch Bar: offline",
      icon: "zap",
      tone: "warning",
      tooltip: "Waiting for tb-slotsd daemon (/run/tb-slots/slots.sock)",
    };
  }

  const waiting = state.counts?.waiting || 0;
  const working = state.counts?.working || 0;
  const error = state.counts?.error || 0;
  const modeLabel = state.fullBar ? "Full" : "Hybrid";

  if (waiting > 0) {
    return {
      id: STATUS_ITEM_ID,
      text: `Touch Bar !${waiting}`,
      icon: "zap",
      tone: "danger",
      tooltip: `Orca Touch Bar (${modeLabel}) — ${waiting} waiting, ${working} working`,
    };
  }
  if (working > 0) {
    return {
      id: STATUS_ITEM_ID,
      text: `Touch Bar (${working})`,
      icon: "zap",
      tone: "accent",
      tooltip: `Orca Touch Bar (${modeLabel}) — ${working} active`,
    };
  }
  if (error > 0) {
    return {
      id: STATUS_ITEM_ID,
      text: `Touch Bar !${error}`,
      icon: "zap",
      tone: "warning",
      tooltip: `Orca Touch Bar (${modeLabel}) — ${error} error`,
    };
  }
  return {
    id: STATUS_ITEM_ID,
    text: "Touch Bar",
    icon: "zap",
    tone: "neutral",
    tooltip: `Orca Touch Bar (${modeLabel}) — connected, idle (click to toggle Full/Hybrid)`,
  };
}

export default async function activate(orca) {
  let settings = {};
  try {
    settings = (await orca.settings.get()) || {};
  } catch (err) {
    orca.log(`failed to read settings, using defaults: ${err.message}`);
  }

  let lastStatusSig = "";
  const pushStatusBar = (state) => {
    const payload = formatStatusBarUpdate(state);
    const sig = JSON.stringify(payload);
    if (sig === lastStatusSig) return;
    lastStatusSig = sig;
    if (orca.host?.has?.("statusBar.update")) {
      orca.host.call("statusBar.update", payload).catch(() => {});
    }
  };

  const paneTerminalHandles = new Map();

  activeApp = await startApp({
    socketPath: typeof settings.socketPath === "string" && settings.socketPath.trim()
      ? settings.socketPath.trim()
      : undefined,
    fullBar: Boolean(settings.fullBar),
    fps: typeof settings.fps === "number" ? settings.fps : 8,
    pollMs: typeof settings.pollMs === "number" ? settings.pollMs : 1200,
    demo: false,
    registerSignals: false,
    logger: (msg) => orca.log(msg),
    onStateChange: pushStatusBar,
    orcaHost: orca.host,
    resolveTerminalHandle: (paneKey) => (paneKey ? paneTerminalHandles.get(paneKey) || null : null),
  });

  pushStatusBar(activeApp.getState());

  disposables.push(
    orca.events.on("agent.status.changed", (payload) => {
      if (payload?.paneKey && payload?.terminalId) {
        paneTerminalHandles.set(String(payload.paneKey), String(payload.terminalId));
        if (paneTerminalHandles.size > 128) {
          const oldestKey = paneTerminalHandles.keys().next().value;
          if (oldestKey) paneTerminalHandles.delete(oldestKey);
        }
      }
      activeApp?.refresh();
    })
  );

  disposables.push(
    orca.commands.register("touchbar.toggleFull", async () => {
      if (!activeApp) return "Touch Bar worker not active";
      const next = await activeApp.toggleFullBar();
      try {
        await orca.settings.set("fullBar", next);
      } catch {}
      return `Touch Bar layout: ${next ? "Full (2008x60)" : "Hybrid (with Volume keys)"}`;
    })
  );

  disposables.push(
    orca.commands.register("touchbar.refresh", () => {
      activeApp?.refresh();
      return "Refreshed Orca Touch Bar";
    })
  );

  disposables.push(
    orca.settings.onDidChange(async ({ key }) => {
      if (key === "fullBar" && activeApp) {
        const val = await orca.settings.get("fullBar");
        await activeApp.setFullBar(Boolean(val));
      }
    })
  );

  orca.log("Orca Touch Bar plugin activated");
}

export async function deactivate() {
  for (const d of disposables) {
    try {
      d?.dispose?.();
    } catch {}
  }
  disposables = [];

  if (activeApp) {
    const app = activeApp;
    activeApp = null;
    await app.shutdown();
  }
}
