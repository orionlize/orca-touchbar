import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import path from "node:path";
import {
  extractAskPromptFromToolInput,
  inspectWaitingSessionPrompt,
  isAskToolName,
} from "./orca-ask.mjs";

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
  if (/(done|complete|finish|success)/.test(raw) || /(done|complete|finish|success)/.test(outcome)) {
    return "done";
  }
  return "idle";
}

/** Whether a normalized session should be displayed (waiting, working, error, and finished/done sessions). */
export function isSessionActive(session) {
  return (
    session.state === "waiting" ||
    session.state === "working" ||
    session.state === "error" ||
    session.state === "done"
  );
}

/**
 * Extract a concise, single-line human-readable tool input summary.
 */
export function summarizeToolInput(toolName, toolInput) {
  if (toolInput === null || toolInput === undefined) return "";
  const askPrompt = extractAskPromptFromToolInput(toolName, toolInput);
  if (askPrompt?.question) return askPrompt.question;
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
  if (state === "waiting") {
    if (isAskToolName(agent?.toolName) || agent?.askPrompt?.kind === "question") {
      return "等待回应";
    }
    return "等待确认";
  }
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
  if (session.state === "done") return 4;
  return 5;
}

/**
 * Group normalized sessions by project (`repo`) and sort projects by highest-priority state.
 */
export function groupSessionsByProject(sessions = []) {
  const byRepo = new Map();
  for (const s of sessions) {
    const repo = s.repo || "orca";
    let list = byRepo.get(repo);
    if (!list) {
      list = [];
      byRepo.set(repo, list);
    }
    list.push(s);
  }

  const projects = [];
  for (const [repo, list] of byRepo.entries()) {
    const sorted = [...list].sort((a, b) => {
      const ta = priorityTier(a);
      const tb = priorityTier(b);
      if (ta !== tb) return ta - tb;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    const counts = { waiting: 0, working: 0, error: 0, done: 0, total: sorted.length };
    let latestUpdatedAt = 0;
    let hasActiveWorktree = false;
    for (const s of sorted) {
      if (counts[s.state] !== undefined) counts[s.state]++;
      if ((s.updatedAt || 0) > latestUpdatedAt) latestUpdatedAt = s.updatedAt || 0;
      if (s.isActiveWorktree) hasActiveWorktree = true;
    }
    const topSession = sorted[0];
    projects.push({
      repo,
      sessions: sorted,
      counts,
      state: topSession?.state || "idle",
      isActiveWorktree: hasActiveWorktree,
      priorityTier: topSession ? priorityTier(topSession) : 5,
      updatedAt: latestUpdatedAt,
      topSession,
    });
  }

  projects.sort((a, b) => {
    if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
    return b.updatedAt - a.updatedAt;
  });

  return projects;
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
      const askPrompt = state === "waiting" ? extractAskPromptFromToolInput(toolName, a.toolInput) : null;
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
        statusText: buildStatusText(state, toolCategory, { ...a, askPrompt }),
        toolName,
        toolCategory,
        toolSummary,
        askPrompt,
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
    done: 0,
    total: sessions.length,
  };
  for (const s of sessions) {
    if (counts[s.state] !== undefined) counts[s.state]++;
  }

  const projects = groupSessionsByProject(sessions);
  return { sessions, projects, counts, fetchedAt: now };
}

export function buildAskSignature(session) {
  if (!session || session.state !== "waiting") return null;
  const prompt = session.askPrompt;
  const q = prompt?.question || session.toolName || session.toolSummary || "";
  const opts = Array.isArray(prompt?.options) ? prompt.options.map((o) => o.label).join("|") : "";
  return `${session.id}::${q}::${opts}`;
}

export function isInteractiveAskSession(session) {
  if (!session || session.state !== "waiting") return false;
  return true;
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
    this.autoEnterAsk = options.autoEnterAsk !== false;
    this.orcaHost = options.orcaHost || null;
    this.resolveTerminalHandle =
      typeof options.resolveTerminalHandle === "function" ? options.resolveTerminalHandle : null;

    this._timer = null;
    this._inFlight = false;
    this._stopped = true;
    this._prevStates = new Map();
    /** @type {Map<string, Array<{ label: string, detail: string, category: string, at: number, active: boolean }>>} */
    this._stepHistory = new Map();
    /** @type {Map<string, { askPrompt: object | null, fetchedAt: number }>} */
    this._askPromptCache = new Map();
    this._inspectingAskIds = new Set();
    /** Signatures of ask prompts we already auto-entered. */
    this._autoHandledAsks = new Set();
    /** Waiting session IDs the user explicitly navigated away from during the current waiting cycle. */
    this._dismissedWaitingIds = new Set();

    /** When non-null, UI renders sessions belonging to this project (L2). */
    this.selectedProject = null;
    /** When non-null, UI renders the detailed execution progress for this session (L3). */
    this.selectedId = null;

    this.snapshot = {
      sessions: [],
      projects: [],
      counts: { waiting: 0, working: 0, error: 0, done: 0, total: 0 },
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

  dismissWaitingSession(sessionId) {
    if (!sessionId) return;
    const found = this.snapshot.sessions.find((s) => s.id === sessionId);
    if (found?.state === "waiting") {
      this._dismissedWaitingIds.add(sessionId);
      const sig = buildAskSignature(found);
      if (sig) this._autoHandledAsks.add(sig);
    }
  }

  selectProject(repo) {
    if (this.selectedId) {
      this.dismissWaitingSession(this.selectedId);
    }
    this.selectedProject = repo || null;
    this.selectedId = null;
    this.emit("update", this.getViewModel());
  }

  selectSession(id) {
    if (this.selectedId && this.selectedId !== id) {
      this.dismissWaitingSession(this.selectedId);
    }
    this.selectedId = id || null;
    if (this.selectedId) {
      const found = this.snapshot.sessions.find((s) => s.id === this.selectedId);
      if (found) {
        this.selectedProject = found.repo || "orca";
        if (found.state === "waiting") {
          this._inspectWaitingPrompts([found]);
        }
      }
    }
    this.emit("update", this.getViewModel());
  }

  goBack() {
    if (this.selectedId) {
      this.dismissWaitingSession(this.selectedId);
      this.selectedId = null;
    } else if (this.selectedProject) {
      this.selectedProject = null;
    }
    this.emit("update", this.getViewModel());
  }

  clearSelection() {
    if (this.selectedId) {
      this.dismissWaitingSession(this.selectedId);
    }
    this.selectedId = null;
    this.selectedProject = null;
    this.emit("update", this.getViewModel());
  }

  maybeAutoEnterAsk(sessions = this.snapshot.sessions) {
    const waitingIds = new Set(sessions.filter((s) => s.state === "waiting").map((s) => s.id));
    for (const id of this._dismissedWaitingIds) {
      if (!waitingIds.has(id)) this._dismissedWaitingIds.delete(id);
    }
    for (const sig of this._autoHandledAsks) {
      const id = sig.split("::")[0];
      if (!waitingIds.has(id)) this._autoHandledAsks.delete(sig);
    }

    if (!this.autoEnterAsk) return null;

    // Do not interrupt if the user is already viewing an interactive ask session
    const current = this.selectedId ? sessions.find((s) => s.id === this.selectedId) : null;
    if (current && isInteractiveAskSession(current)) {
      const curSig = buildAskSignature(current);
      if (curSig) this._autoHandledAsks.add(curSig);
      return null;
    }

    const candidate = sessions.find((s) => {
      if (!isInteractiveAskSession(s)) return false;
      if (this._dismissedWaitingIds.has(s.id)) return false;
      const sig = buildAskSignature(s);
      return Boolean(sig && !this._autoHandledAsks.has(sig));
    });

    if (!candidate) return null;

    const sig = buildAskSignature(candidate);
    if (sig) this._autoHandledAsks.add(sig);
    this.selectedId = candidate.id;
    this.selectedProject = candidate.repo || "orca";
    this.emit("auto_focus_ask", candidate);
    return candidate;
  }

  invalidateAskPrompt(sessionId) {
    if (!sessionId) return;
    this._askPromptCache.delete(sessionId);
  }

  _applyCachedAskPrompts(sessions) {
    const waitingIds = new Set();
    for (const s of sessions) {
      if (s.state !== "waiting") continue;
      waitingIds.add(s.id);
      const cached = this._askPromptCache.get(s.id);
      if (cached?.askPrompt) {
        s.askPrompt = cached.askPrompt;
        if (cached.askPrompt.kind === "question") {
          s.statusText = "等待回应";
        }
      }
    }
    for (const id of this._askPromptCache.keys()) {
      if (!waitingIds.has(id)) {
        this._askPromptCache.delete(id);
      }
    }
  }

  _inspectWaitingPrompts(sessions) {
    const now = Date.now();
    for (const s of sessions) {
      if (s.state !== "waiting") continue;
      if (this._inspectingAskIds.has(s.id)) continue;
      const cached = this._askPromptCache.get(s.id);
      const ttl = s.id === this.selectedId ? 1500 : 3500;
      if (cached && now - cached.fetchedAt < ttl) continue;

      this._inspectingAskIds.add(s.id);
      const knownHandle = this.resolveTerminalHandle ? this.resolveTerminalHandle(s.paneKey || s.id) : null;
      inspectWaitingSessionPrompt(s, {
        orcaBin: this.orcaBin,
        orcaHost: this.orcaHost,
        knownHandle,
      })
        .then((prompt) => {
          this._inspectingAskIds.delete(s.id);
          if (this._stopped) return;
          const prevSig = JSON.stringify(this._askPromptCache.get(s.id)?.askPrompt || null);
          const nextSig = JSON.stringify(prompt || null);
          this._askPromptCache.set(s.id, { askPrompt: prompt, fetchedAt: Date.now() });

          if (prevSig !== nextSig) {
            const live = this.snapshot.sessions.find((x) => x.id === s.id && x.state === "waiting");
            if (live) {
              live.askPrompt = prompt;
              if (prompt?.kind === "question") {
                live.statusText = "等待回应";
              }
              this.maybeAutoEnterAsk(this.snapshot.sessions);
              this.emit("update", this.getViewModel());
            }
          }
        })
        .catch(() => {
          this._inspectingAskIds.delete(s.id);
        });
    }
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
      // Selected session disappeared -> fall back to its project session list (L2)
      this.selectedId = null;
      return null;
    }
    return found;
  }

  getSelectedProject(projects) {
    if (!this.selectedProject) return null;
    const found = projects.find((p) => p.repo === this.selectedProject);
    if (!found) {
      // Selected project has no remaining sessions -> fall back to L1 projects list
      this.selectedProject = null;
      return null;
    }
    return found;
  }

  getViewModel() {
    const sessions = this.snapshot.sessions;
    const projects = Array.isArray(this.snapshot.projects)
      ? this.snapshot.projects
      : groupSessionsByProject(sessions);
    const selected = this.getSelectedSession();
    if (selected) {
      this.selectedProject = selected.repo || "orca";
    }
    const selectedProject = this.getSelectedProject(projects);
    const projectSessions = selectedProject ? selectedProject.sessions : [];
    const mode = selected ? "detail" : selectedProject ? "project_sessions" : "projects";
    const focused = selected || selectedProject?.topSession || projects[0]?.topSession || sessions[0] || null;
    return {
      mode,
      projects,
      selectedProject,
      projectSessions,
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
          this._applyCachedAskPrompts(next.sessions);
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

          this.maybeAutoEnterAsk(next.sessions);

          if (newlyAlerted.length > 0) {
            this.emit("attention", newlyAlerted);
          }
          this.emit("update", this.getViewModel());
          this._inspectWaitingPrompts(next.sessions);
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
