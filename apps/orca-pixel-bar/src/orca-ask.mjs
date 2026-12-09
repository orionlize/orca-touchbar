import { execFile } from "node:child_process";
import { buildWorktreeSelector, focusOrcaSession, matchTerminalHandle } from "./orca-focus.mjs";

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanLine(text, maxLen = 120) {
  if (!text) return "";
  const s = String(text).replace(/\s+/g, " ").trim();
  return s.length > maxLen ? s.slice(0, maxLen - 1) + "…" : s;
}

export function isAskToolName(toolName) {
  if (!toolName) return false;
  return /(\bask\b|ask_question|askuserquestion|ask_user|request_user_input|user_input|question|clarify)/i.test(
    String(toolName)
  );
}

function classifyOptionTone(label, index, recommended, kind) {
  const s = String(label || "").trim();
  if (/^(no\b|deny\b|reject\b|cancel\b|abort\b|decline\b|skip\b|esc\b|拒绝|取消|否|跳过|中止)/i.test(s)) {
    return "danger";
  }
  if (
    recommended ||
    (kind === "permission" &&
      (index === 0 || /^(yes\b|allow\b|approve\b|accept\b|proceed\b|continue\b|允许|同意|批准|继续|确认)/i.test(s)))
  ) {
    return "primary";
  }
  return "neutral";
}

function parseOptionEntry(rawOpt, index, kind) {
  let label = "";
  let description = "";
  let recommended = false;

  if (typeof rawOpt === "string") {
    label = rawOpt;
  } else if (rawOpt && typeof rawOpt === "object") {
    label = String(rawOpt.label || rawOpt.title || rawOpt.text || rawOpt.value || rawOpt.name || "");
    description = String(rawOpt.description || rawOpt.detail || rawOpt.hint || "");
    if (rawOpt.recommended === true) recommended = true;
  }

  label = cleanLine(label, 64);
  description = cleanLine(description, 80);

  if (/(\(recommended\)|（推荐）|\(推荐\)|\[recommended\])/i.test(label)) {
    recommended = true;
    label = label
      .replace(/^\s*(?:\(recommended\)|（推荐）|\(推荐\)|\[recommended\])\s*/i, "")
      .replace(/\s*(?:\(recommended\)|（推荐）|\(推荐\)|\[recommended\])\s*$/i, "")
      .trim();
  }

  if (!label) return null;

  return {
    index,
    key: String(index + 1),
    label,
    description,
    recommended,
    tone: classifyOptionTone(label, index, recommended, kind),
    sendText: String(index + 1),
  };
}

/**
 * Extract structured ask/choice prompt metadata from an agent's `toolInput` payload
 * (supports Antigravity `ask_question`, Claude Code `AskUserQuestion`, and generic choice schemas).
 */
export function extractAskPromptFromToolInput(toolName, toolInput) {
  if (!toolInput) return null;

  let parsed = toolInput;
  if (typeof parsed === "string") {
    const trimmed = parsed.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  if (!parsed || typeof parsed !== "object") return null;

  const kind = isAskToolName(toolName) ? "question" : "permission";
  let questionObj = null;

  if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
    questionObj = parsed.questions[0];
  } else if (Array.isArray(parsed.options) || Array.isArray(parsed.choices)) {
    questionObj = parsed;
  }

  if (!questionObj || typeof questionObj !== "object") return null;

  const rawOptions = Array.isArray(questionObj.options)
    ? questionObj.options
    : Array.isArray(questionObj.choices)
      ? questionObj.choices
      : [];

  const options = [];
  for (let i = 0; i < rawOptions.length && options.length < 6; i++) {
    const opt = parseOptionEntry(rawOptions[i], options.length, kind);
    if (opt) options.push(opt);
  }

  if (options.length < 2) return null;

  const question = cleanLine(
    questionObj.question || questionObj.prompt || questionObj.title || questionObj.header || parsed.question || "",
    120
  );

  return {
    kind: "question",
    source: "tool_input",
    question: question || "请选择回应",
    multiSelect: Boolean(questionObj.is_multi_select || questionObj.multiSelect || questionObj.multi_select),
    cursorIndex: null,
    inputMode: "number",
    terminalHandle: null,
    canRespondDirectly: false,
    options,
  };
}

function isDecorativeLine(line) {
  const s = String(line || "").trim();
  if (!s) return true;
  if (/^[-_=─━═┄┅┈┉·•*+|╭╮╰╯┌┐└┘├┤┬┴┼]+$/.test(s)) return true;
  if (/^(esc to cancel|enter to confirm|↑\/↓|tab to|press |use arrow)/i.test(s)) return true;
  return false;
}

function findQuestionAbove(lines, firstOptionLineIdx, fallback = "") {
  for (let i = firstOptionLineIdx - 1; i >= Math.max(0, firstOptionLineIdx - 6); i--) {
    const cleaned = String(lines[i] || "")
      .replace(/^[│┃|]\s*/, "")
      .replace(/\s*[│┃|]$/, "")
      .trim();
    if (!cleaned || isDecorativeLine(cleaned)) continue;
    // Skip pure header pill lines like "[?] Question" if a better line isn't needed, otherwise clean it
    return cleanLine(cleaned.replace(/^[?？•▸❯›>\s]+/, ""), 120);
  }
  return cleanLine(fallback, 120);
}

/**
 * Parse a rendered terminal screen (`orca terminal read --screen --json`) for an active
 * interactive selection menu (Claude Code, Codex, Antigravity CLI, or [Y/n] prompts).
 */
export function parseTerminalScreenPrompt(lines, { toolName = null, toolSummary = "" } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return null;

  // Focus on the bottom 36 lines where interactive TUI prompts render
  const tail = lines.slice(-36).map((l) => String(l || "").replace(/\r$/, ""));
  const kind = isAskToolName(toolName) ? "question" : "permission";

  // 1) Numbered option list (e.g. "❯ 1. Yes", "  2. Always allow", "  3. No", "[1] Option A")
  const numberedRe = /^\s*(?:[│┃|]\s*)?([❯›>▸●•*]?)\s*(?:\[(\d+)\]|(\d+)[.)])\s+(.+?)\s*(?:[│┃|]\s*)?$/;
  const numberedMatches = [];
  for (let i = 0; i < tail.length; i++) {
    const m = tail[i].match(numberedRe);
    if (!m) continue;
    const cursorGlyph = m[1] || "";
    const num = Number(m[2] || m[3]);
    const text = cleanLine(m[4], 72);
    if (!Number.isFinite(num) || num < 1 || num > 9 || !text) continue;
    numberedMatches.push({ lineIdx: i, num, hasCursor: Boolean(cursorGlyph), text });
  }

  // Find the bottom-most sequence starting at 1 (1, 2, 3...) within close vertical proximity
  for (let start = numberedMatches.length - 1; start >= 0; start--) {
    if (numberedMatches[start].num !== 1) continue;
    const seq = [numberedMatches[start]];
    for (let j = start + 1; j < numberedMatches.length; j++) {
      const prev = seq[seq.length - 1];
      const cur = numberedMatches[j];
      if (cur.num === prev.num + 1 && cur.lineIdx - prev.lineIdx <= 3) {
        seq.push(cur);
      } else if (cur.lineIdx - prev.lineIdx > 3) {
        break;
      }
    }
    if (seq.length >= 2) {
      let cursorIndex = null;
      const options = [];
      for (let idx = 0; idx < seq.length && options.length < 6; idx++) {
        const entry = seq[idx];
        if (entry.hasCursor && cursorIndex === null) cursorIndex = idx;
        const opt = parseOptionEntry(entry.text, idx, kind);
        if (opt) {
          opt.key = String(entry.num);
          opt.sendText = String(entry.num);
          options.push(opt);
        }
      }
      if (options.length >= 2) {
        const question = findQuestionAbove(tail, seq[0].lineIdx, toolSummary);
        return {
          kind: isAskToolName(toolName) || /\?|？/.test(question) ? "question" : kind,
          source: "terminal_screen",
          question: question || (kind === "question" ? "请选择回应" : "等待确认"),
          multiSelect: false,
          cursorIndex,
          inputMode: cursorIndex !== null ? "cursor" : "number",
          terminalHandle: null,
          canRespondDirectly: true,
          options,
        };
      }
    }
  }

  // 2) Unnumbered cursor menu near bottom (e.g. "❯ Allow once" / "  Always allow" / "  Deny")
  const cursorRe = /^(\s*)(?:[│┃|]\s*)?([❯›▸●])\s+(.+?)\s*(?:[│┃|]\s*)?$/;
  for (let i = tail.length - 1; i >= 0; i--) {
    const m = tail[i].match(cursorRe);
    if (!m) continue;
    const label = cleanLine(m[3], 64);
    if (!label || isDecorativeLine(label)) continue;
    // Collect neighboring short indented lines right above/below
    const candidates = [{ lineIdx: i, hasCursor: true, text: label }];
    for (let up = i - 1; up >= Math.max(0, i - 4); up--) {
      const line = tail[up];
      if (/^\s{2,}(?:[│┃|]\s*)?[^\s]/.test(line) && !isDecorativeLine(line)) {
        const text = cleanLine(line.replace(/^\s*(?:[│┃|]\s*)?/, "").replace(/\s*(?:[│┃|]\s*)?$/, ""), 64);
        if (text && text.length <= 48 && !/[?:：]$/.test(text)) {
          candidates.unshift({ lineIdx: up, hasCursor: false, text });
          continue;
        }
      }
      break;
    }
    for (let down = i + 1; down <= Math.min(tail.length - 1, i + 4); down++) {
      const line = tail[down];
      if (/^\s{2,}(?:[│┃|]\s*)?[^\s]/.test(line) && !isDecorativeLine(line)) {
        const text = cleanLine(line.replace(/^\s*(?:[│┃|]\s*)?/, "").replace(/\s*(?:[│┃|]\s*)?$/, ""), 64);
        if (text && text.length <= 48) {
          candidates.push({ lineIdx: down, hasCursor: false, text });
          continue;
        }
      }
      break;
    }
    if (candidates.length >= 2 && candidates.length <= 6) {
      const cursorIndex = candidates.findIndex((c) => c.hasCursor);
      const options = candidates
        .map((c, idx) => parseOptionEntry(c.text, idx, kind))
        .filter(Boolean);
      if (options.length >= 2) {
        const question = findQuestionAbove(tail, candidates[0].lineIdx, toolSummary);
        return {
          kind: isAskToolName(toolName) || /\?|？/.test(question) ? "question" : kind,
          source: "terminal_screen",
          question: question || "请选择回应",
          multiSelect: false,
          cursorIndex: cursorIndex >= 0 ? cursorIndex : 0,
          inputMode: "cursor",
          terminalHandle: null,
          canRespondDirectly: true,
          options,
        };
      }
    }
    break;
  }

  // 3) Classic [Y/n] / (y/N) / [y/n] confirmation prompt
  const ynRe = /(.+?)\s*[\[(](Y\/n|y\/N|y\/n)[\])]\s*[:?]?\s*$/;
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 8); i--) {
    const m = tail[i].match(ynRe);
    if (!m) continue;
    const question = cleanLine(m[1], 120) || cleanLine(toolSummary, 120) || "是否继续？";
    const defaultYes = m[2] === "Y/n";
    return {
      kind: "permission",
      source: "terminal_screen",
      question,
      multiSelect: false,
      cursorIndex: null,
      inputMode: "yesno",
      terminalHandle: null,
      canRespondDirectly: true,
      options: [
        {
          index: 0,
          key: "Y",
          label: "确认 (Y)",
          description: "",
          recommended: defaultYes,
          tone: "primary",
          sendText: "y",
        },
        {
          index: 1,
          key: "N",
          label: "拒绝 (N)",
          description: "",
          recommended: !defaultYes,
          tone: "danger",
          sendText: "n",
        },
      ],
    };
  }

  return null;
}

/**
 * Resolve a terminal handle for a session if it is terminal-backed.
 */
export async function resolveSessionTerminalHandle(
  session,
  { orcaBin = "orca", execFileImpl = execFile, env = process.env, timeoutMs = 3000, knownHandle = null } = {}
) {
  if (!session) return null;
  if (knownHandle) return knownHandle;

  const paneKey = String(session.paneKey || session.id || "");
  if (paneKey.startsWith("term_")) return paneKey;
  if (paneKey.startsWith("structured-agent-session-")) return null;

  const selector = buildWorktreeSelector(session);
  const listArgs = ["terminal", "list", "--limit", "50", "--json"];
  if (selector) listArgs.splice(2, 0, "--worktree", selector);

  try {
    const { stdout } = await execFileAsync(
      orcaBin,
      listArgs,
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env },
      execFileImpl
    );
    const parsed = JSON.parse(stdout);
    const terminals = parsed?.result?.terminals || parsed?.terminals || [];
    return matchTerminalHandle(terminals, session, knownHandle);
  } catch {
    return null;
  }
}

/**
 * Inspect a waiting session's live terminal screen (when terminal-backed) to extract
 * up-to-date selectable choices and cursor position.
 */
export async function inspectWaitingSessionPrompt(
  session,
  {
    orcaBin = "orca",
    execFileImpl = execFile,
    env = process.env,
    timeoutMs = 2500,
    knownHandle = null,
    orcaHost = null,
  } = {}
) {
  if (!session || session.state !== "waiting") return null;

  const basePrompt = session.askPrompt || null;
  const handle = await resolveSessionTerminalHandle(session, {
    orcaBin,
    execFileImpl,
    env,
    timeoutMs,
    knownHandle,
  });

  if (!handle) {
    return basePrompt
      ? {
          ...basePrompt,
          terminalHandle: null,
          canRespondDirectly: false,
        }
      : null;
  }

  let lines = null;
  try {
    const { stdout } = await execFileAsync(
      orcaBin,
      ["terminal", "read", "--terminal", handle, "--screen", "--limit", "40", "--json"],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env },
      execFileImpl
    );
    const parsed = JSON.parse(stdout);
    const tail = parsed?.result?.terminal?.tail || parsed?.terminal?.tail;
    if (Array.isArray(tail)) lines = tail;
  } catch {
    // Fallback to plugin host terminal.read if available
    if (orcaHost?.has?.("terminal.read")) {
      try {
        const res = await orcaHost.call("terminal.read", { terminalId: handle, maxLines: 40 });
        if (Array.isArray(res?.lines)) lines = res.lines;
      } catch {}
    }
  }

  const screenPrompt = lines
    ? parseTerminalScreenPrompt(lines, { toolName: session.toolName, toolSummary: session.toolSummary })
    : null;

  if (screenPrompt) {
    // If toolInput also provided richer labels/descriptions for the same count, enrich them
    if (basePrompt && basePrompt.options.length === screenPrompt.options.length) {
      return {
        ...screenPrompt,
        question: basePrompt.question || screenPrompt.question,
        multiSelect: basePrompt.multiSelect || screenPrompt.multiSelect,
        terminalHandle: handle,
        canRespondDirectly: true,
        options: screenPrompt.options.map((opt, idx) => ({
          ...opt,
          label: basePrompt.options[idx]?.label || opt.label,
          description: basePrompt.options[idx]?.description || opt.description,
          recommended: basePrompt.options[idx]?.recommended || opt.recommended,
          tone: basePrompt.options[idx]?.tone || opt.tone,
        })),
      };
    }
    return {
      ...screenPrompt,
      terminalHandle: handle,
      canRespondDirectly: true,
    };
  }

  if (basePrompt) {
    return {
      ...basePrompt,
      terminalHandle: handle,
      canRespondDirectly: true,
    };
  }

  return null;
}

/**
 * Build the raw PTY keystroke sequence for selecting `option` in `askPrompt`.
 * Sent WITHOUT `--enter` so `orca terminal send` writes control bytes verbatim.
 */
export function buildChoiceKeystrokes(askPrompt, option) {
  if (!option) return [];
  const mode = askPrompt?.inputMode || "number";

  if (mode === "cursor" && typeof askPrompt?.cursorIndex === "number") {
    const delta = option.index - askPrompt.cursorIndex;
    const steps = [];
    const arrow = delta > 0 ? "\x1b[B" : "\x1b[A";
    for (let i = 0; i < Math.abs(delta); i++) {
      steps.push(arrow);
    }
    steps.push("\r");
    return steps;
  }

  if (mode === "yesno") {
    const ch = option.sendText || (option.tone === "danger" ? "n" : "y");
    return [`${ch}\r`];
  }

  const text = option.sendText || option.key || String(option.index + 1);
  return [`${text}\r`];
}

/**
 * Dispatch a user's Touch Bar choice response back to the waiting Orca agent.
 *
 * - Terminal-backed agents: sends exact TUI keystrokes via `orca terminal send`
 * - Structured chat sessions (no terminal handle): focuses the Orca window & session
 */
export async function respondToOrcaAsk(
  session,
  option,
  {
    orcaBin = "orca",
    execFileImpl = execFile,
    env = process.env,
    platform = process.platform,
    timeoutMs = 4000,
    terminalHandle = null,
    orcaHost = null,
    stepDelayMs = 35,
    logger = null,
  } = {}
) {
  if (!session || !option) {
    return { ok: false, mode: "none", error: "missing session or option" };
  }

  const askPrompt = session.askPrompt || null;
  const handle =
    terminalHandle ||
    askPrompt?.terminalHandle ||
    (await resolveSessionTerminalHandle(session, { orcaBin, execFileImpl, env, timeoutMs }));

  if (!handle) {
    // Structured chat session or no live terminal: focus Orca so user can confirm directly
    const focused = await focusOrcaSession(session, {
      orcaBin,
      execFileImpl,
      env,
      platform,
      timeoutMs,
      orcaHost,
      logger,
    });
    return {
      ok: focused.ok,
      mode: "focused_orca",
      optionIndex: option.index,
      optionLabel: option.label,
      message: focused.ok ? "已在 Orca 打开，请确认" : "无法定位会话",
      error: focused.error || null,
    };
  }

  const keystrokes = buildChoiceKeystrokes(askPrompt, option);
  const execOpts = { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env };

  try {
    for (let i = 0; i < keystrokes.length; i++) {
      const payload = keystrokes[i];
      await execFileAsync(
        orcaBin,
        ["terminal", "send", "--terminal", handle, "--text", payload, "--json"],
        execOpts,
        execFileImpl
      );
      if (i < keystrokes.length - 1 && stepDelayMs > 0) {
        await sleep(stepDelayMs);
      }
    }

    if (typeof logger === "function") {
      logger(
        `[orca-pixel-bar] ask_respond id=${session.id} handle=${handle} choice=${option.index + 1} (${option.label}) steps=${keystrokes.length}`
      );
    }

    return {
      ok: true,
      mode: "terminal_send",
      handle,
      optionIndex: option.index,
      optionLabel: option.label,
      message: `已回应: ${option.label}`,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      mode: "terminal_send",
      handle,
      optionIndex: option.index,
      optionLabel: option.label,
      message: "发送失败",
      error: err.message,
    };
  }
}
