import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import path from "node:path";

const AGENT_SHORT_NAMES = {
  antigravity: "AGY",
  claude: "CLAUDE",
  codex: "CODEX",
  gemini: "GEMINI",
  grok: "GROK",
  kiro: "KIRO",
  opencode: "OC",
};

const TOOL_STATUS_LABELS = {
  execute: "执行命令",
  edit: "编辑文件",
  read: "读取代码",
  search: "检索代码",
  web: "浏览网页",
  agent: "协同子任务",
  think: "深度思考中",
};

const ACTIVE_ERROR_WINDOW_MS = 10 * 60_000;
const MAX_HISTORY_STEPS = 8;

/**
 * Classify raw tool name into a visual pixel-icon category.
 * @param {string|null|undefined} toolName
 */
export function classifyTool(toolName) {
  if (!toolName) return null;
  const t = String(toolName).toLowerCase();
  if (/(exec|bash|shell|cmd|command|run_command|terminal)/.test(t)) return "execute";
  if (/(edit|write|patch|replace|create_file|notebook|apply)/.test(t)) return "edit";
  if (/(search|grep|glob|find|ripgrep|list_dir)/.test(t)) return "search";
  if (/(read|view|open|inspect|cat)/.test(t)) return "read";
  if (/(web|http|fetch|browser|url|goto|click|snapshot)/.test(t)) return "web";
  if (/(subagent|agent|task|swarm|workflow|delegate)/.test(t)) return "agent";
  return "think";
}

/**
 * Normalize raw Orca agent state into one of 5 visual states.
 */
export function normalizeState(agent) {
  const raw = String(agent?.state || agent?.mainAgent?.state || "idle").toLowerCase();
  const outcome = String(agent?.mainAgent?.outcome || "").toLowerCase();

  if (/(wait|approval|permission|confirm|input|ask|blocked|question)/.test(raw)) {
    return "waiting";
  }
  if (/(work|run|think|stream|exec|progress|active|start)/.test(raw)) {
    return "working";
  }
  if (agent?.interrupted || /(error|fail|crash|abort)/.test(raw) || /(error|fail)/.test(outcome)) {
    return "error";
  }
  if (Array.isArray(agent?.children) && agent.children.some((c) => normalizeState(c) === "waiting")) {
    return "waiting";
  }
  if (Array.isArray(agent?.children) && agent.children.some((c) => normalizeState(c) === "working")) {
    return "working";
  }
  if (/(done|complete|finish|success)/.test(raw)) {
    return "done";
  }
  return "idle";
}

/** Whether a normalized session counts as active (completed/idle sessions are excluded). */
export function isSessionActive(session, now = Date.now()) {
  if (session.state === "waiting" || session.state === "working") return true;
  if (session.state === "error" && now - session.updatedAt < ACTIVE_ERROR_WINDOW_MS) return true;
  return false;
}

/**
 * Extract a concise, single-line human-readable tool input summary.
 */
export function summarizeToolInput(toolName, toolInput) {
  if (toolInput === null || toolInput === undefined) return "";
  let raw = "";
  if (typeof toolInput === "string") {
    raw = toolInput;
  } else if (typeof toolInput === "object") {
    raw =
      toolInput.CommandLine ||
      toolInput.command ||
      toolInput.Path ||
      toolInput.path ||
      toolInput.file_path ||
      toolInput.query ||
      toolInput.pattern ||
      toolInput.url ||
      toolInput.Prompt ||
      JSON.stringify(toolInput);
  } else {
    raw = String(toolInput);
  }

  raw = raw.replace(/\s+/g, " ").trim();
  if (!raw) return "";

  if (/^\/[^\s]+$/.test(raw)) {
    const base = path.basename(raw);
    const dir = path.basename(path.dirname(raw));
    return dir && dir !== "/" ? `${dir}/${base}` : base;
  }

  return raw.length > 240 ? raw.slice(0, 239) + "…" : raw;
}

/**
 * Derive localized status text for an agent session.
 */
export function buildStatusText(state, toolCategory, agent) {
  if (state === "waiting") return "等待确认";
  if (state === "error") return agent?.interrupted ? "已中断" : "执行异常";
  if (state === "done") return "已完成";
  if (state === "idle") return "空闲待命";

  if (toolCategory && TOOL_STATUS_LABELS[toolCategory]) {
    return TOOL_STATUS_LABELS[toolCategory];
  }
  if (Array.isArray(agent?.children) && agent.children.length > 0) {
    return `子任务×${agent.children.length}`;
  }
  return "思考中…";
}

function cleanText(text, maxLen = 48) {
  if (!text) return "";
  const s = String(text).replace(/\s+/g, " ").trim();
  return s.length > maxLen ? s.slice(0, maxLen - 1) + "…" : s;
}

function priorityTier(session) {
  if (session.state === "waiting") return 0;
  if (session.state === "working") return session.isActiveWorktree ? 1 : 2;
  if (session.state === "error") return 3;
  return 4;
}

function parseChildren(rawChildren, now) {
  if (!Array.isArray(rawChildren)) return [];
  return rawChildren.map((c, idx) => {
    const state = normalizeState(c);
    const toolName = c.toolName ? String(c.toolName) : null;
    const toolCategory = state === "working" ? classifyTool(toolName) : null;
    const toolSummary = state === "working" ? summarizeToolInput(toolName, c.toolInput) : "";
    const agentType = String(c.agentType || "subagent").toLowerCase();
    return {
      id: String(c.paneKey || `child-${idx}`),
      agentTag: AGENT_SHORT_NAMES[agentType] || agentType.toUpperCase().slice(0, 6),
      state,
      statusText: buildStatusText(state, toolCategory, c),
      toolName,
      toolCategory,
      toolSummary,
      title: cleanText(c.taskTitle || c.displayName || c.prompt || "子任务", 30),
      startedAt: Number(c.stateStartedAt || c.updatedAt || now),
    };
  });
}

/**
 * Parse `orca worktree ps --json` output into ONLY active cross-session agent records.
 */
export function parseOrcaWorktreePs(payload, now = Date.now()) {
  const worktrees = payload?.result?.worktrees || payload?.worktrees || [];
  const sessions = [];

  for (const wt of worktrees) {
    if (wt.isArchived) continue;
    const agents = Array.isArray(wt.agents) ? wt.agents : [];
    const repoName = wt.repo || "orca";
    const wtName = wt.displayName || (wt.branch ? wt.branch.replace(/^refs\/heads\//, "") : repoName);

    for (const a of agents) {
      const state = normalizeState(a);
      const startedAt = Number(a.stateStartedAt || a.mainAgent?.stateStartedAt || a.updatedAt || now);
      const updatedAt = Number(a.updatedAt || startedAt || now);

      if (!isSessionActive({ state, updatedAt }, now)) {
        continue;
      }

      const toolName = a.toolName ? String(a.toolName) : null;
      const toolCategory = state === "working" || state === "waiting" ? classifyTool(toolName) : null;
      const toolSummary = state === "working" || state === "waiting" ? summarizeToolInput(toolName, a.toolInput) : "";
      const agentType = String(a.agentType || "agent").toLowerCase();
      const agentTag = AGENT_SHORT_NAMES[agentType] || agentType.toUpperCase().slice(0, 6);

      const title = cleanText(
        a.taskTitle || a.conversationName || a.displayName || a.prompt || wtName,
        160
      );
      const children = parseChildren(a.children, now);

      sessions.push({
        id: String(a.paneKey || `${wt.worktreeId}:${agentType}:${startedAt}`),
        paneKey: a.paneKey ? String(a.paneKey) : null,
        worktreeId: wt.worktreeId || wtName,
        worktreeIdentity: wt.identity?.key ? String(wt.identity.key) : null,
        worktreePath: wt.path ? String(wt.path) : null,
        workspaceKind: wt.workspaceKind || "git",
        repo: repoName,
        worktreeName: cleanText(wtName, 22),
        isActiveWorktree: Boolean(wt.isActive),
        agentType,
        agentTag,
        state,
        statusText: buildStatusText(state, toolCategory, a),
        toolName,
        toolCategory,
        toolSummary,
        title,
        prompt: cleanText(a.prompt || "", 240),
        lastMessage: cleanText(a.lastAssistantMessage || "", 240),
        startedAt,
        updatedAt,
        unread: Boolean(a.activity?.unread || wt.unread),
        children,
        childCount: children.length,
        steps: [],
      });
    }
  }

  sessions.sort((a, b) => {
    const ta = priorityTier(a);
    const tb = priorityTier(b);
    if (ta !== tb) return ta - tb;
    return b.updatedAt - a.updatedAt;
  });

  const counts = {
    waiting: 0,
    working: 0,
    error: 0,
    total: sessions.length,
  };
  for (const s of sessions) {
    if (counts[s.state] !== undefined) counts[s.state]++;
  }

  return { sessions, counts, fetchedAt: now };
}

/**
 * Live poller for active Orca cross-session agent states + per-session execution step history.
 */
export class OrcaMonitor extends EventEmitter {
  constructor(options = {}) {
    super();
    this.orcaBin = options.orcaBin || process.env.ORCA_BIN || "orca";
    this.pollMs = options.pollMs ?? 1200;
    this.limit = options.limit ?? 50;
    this.timeoutMs = options.timeoutMs ?? 4000;

    this._timer = null;
    this._inFlight = false;
    this._stopped = true;
    this._prevStates = new Map();
    /** @type {Map<string, Array<{ label: string, detail: string, category: string, at: number, active: boolean }>>} */
    this._stepHistory = new Map();

    /** When non-null, UI renders the detailed execution progress for this session. */
    this.selectedId = null;

    this.snapshot = {
      sessions: [],
      counts: { waiting: 0, working: 0, error: 0, total: 0 },
      fetchedAt: Date.now(),
      orcaReachable: false,
      error: null,
    };
  }

  start() {
    if (!this._stopped) return;
    this._stopped = false;
    this.pollNow();
    this._timer = setInterval(() => this.pollNow(), this.pollMs);
  }

  stop() {
    this._stopped = true;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  selectSession(id) {
    this.selectedId = id || null;
    this.emit("update", this.getViewModel());
  }

  clearSelection() {
    this.selectedId = null;
    this.emit("update", this.getViewModel());
  }

  _recordSteps(sessions, now) {
    const activeIds = new Set();
    for (const s of sessions) {
      activeIds.add(s.id);
      let list = this._stepHistory.get(s.id);
      if (!list) {
        list = [];
        this._stepHistory.set(s.id, list);
      }

      const label = s.toolName ? s.toolName : s.statusText;
      const detail = s.toolSummary || (s.state === "waiting" ? "等待确认" : s.statusText);
      const category = s.toolCategory || "think";
      const sig = `${s.state}|${label}|${detail}`;
      const latest = list[0];

      if (!latest || latest.sig !== sig) {
        if (latest) latest.active = false;
        list.unshift({
          sig,
          label,
          detail,
          category,
          state: s.state,
          at: now,
          active: true,
        });
        if (list.length > MAX_HISTORY_STEPS) list.length = MAX_HISTORY_STEPS;
      } else {
        latest.active = true;
      }

      s.steps = list.map(({ sig: _sig, ...rest }) => rest);
    }

    // Prune step history for sessions that are no longer active
    for (const id of this._stepHistory.keys()) {
      if (!activeIds.has(id)) {
        this._stepHistory.delete(id);
      }
    }
  }

  getSelectedSession() {
    if (!this.selectedId) return null;
    const found = this.snapshot.sessions.find((s) => s.id === this.selectedId);
    if (!found) {
      // Selected session completed or disappeared -> auto-return to active list
      this.selectedId = null;
      return null;
    }
    return found;
  }

  getViewModel() {
    const sessions = this.snapshot.sessions;
    const selected = this.getSelectedSession();
    const focused = selected || sessions[0] || null;
    return {
      mode: selected ? "detail" : "list",
      sessions,
      selected,
      focused,
      counts: this.snapshot.counts,
      orcaReachable: this.snapshot.orcaReachable,
      error: this.snapshot.error,
    };
  }

  pollNow() {
    if (this._inFlight || this._stopped) return;
    this._inFlight = true;

    execFile(
      this.orcaBin,
      ["worktree", "ps", "--limit", String(this.limit), "--json"],
      { timeout: this.timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        this._inFlight = false;
        if (this._stopped) return;

        if (err) {
          this.snapshot = {
            ...this.snapshot,
            orcaReachable: false,
            error: err.message,
            fetchedAt: Date.now(),
          };
          this.emit("update", this.getViewModel());
          return;
        }

        try {
          const now = Date.now();
          const parsed = JSON.parse(stdout);
          const next = parseOrcaWorktreePs(parsed, now);
          this._recordSteps(next.sessions, now);

          const newlyAlerted = [];
          const nextStates = new Map();
          for (const s of next.sessions) {
            nextStates.set(s.id, s.state);
            const prev = this._prevStates.get(s.id);
            if (prev !== s.state && (s.state === "waiting" || s.state === "error")) {
              newlyAlerted.push(s);
            }
          }
          this._prevStates = nextStates;

          this.snapshot = {
            ...next,
            orcaReachable: true,
            error: null,
          };

          if (newlyAlerted.length > 0) {
            this.emit("attention", newlyAlerted);
          }
          this.emit("update", this.getViewModel());
        } catch (parseErr) {
          this.snapshot = {
            ...this.snapshot,
            orcaReachable: false,
            error: parseErr.message,
            fetchedAt: Date.now(),
          };
          this.emit("update", this.getViewModel());
        }
      }
    );
  }
}
