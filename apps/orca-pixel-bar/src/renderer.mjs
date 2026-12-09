import { escapeXml } from "./tb-slots-client.mjs";
import {
  iconAlert,
  iconBack,
  iconCheck,
  iconChevronRight,
  iconCollapse,
  iconExpand,
  iconFocusOrca,
  iconFolder,
  iconSpark,
  iconSystem,
} from "./icons.mjs";
import { renderMascotSvg, renderToolPixelIcon } from "./pixel-sprite.mjs";

export const STATE_THEME = {
  working: {
    bg: "#1A1B20",
    cardBg: "#1A1B20",
    border: "#1E2028",
    accent: "#F59E0B",
    dot: "#F59E0B",
    fg: "#F3F4F8",
    sub: "#A1A6B8",
    muted: "#8E94AA",
    badgeBg: "#3A2610",
    softBg: "#262832",
    accentW: 3,
  },
  waiting: {
    bg: "#2D1116",
    cardBg: "#2D1116",
    border: "#FF4554",
    accent: "#FF4554",
    dot: "#FF4554",
    fg: "#F3F4F8",
    sub: "#D8B8BC",
    muted: "#B88C92",
    badgeBg: "#521720",
    softBg: "#521720",
    accentW: 4,
  },
  done: {
    bg: "#102219",
    cardBg: "#102219",
    border: "#1E2028",
    accent: "#34D399",
    dot: "#34D399",
    fg: "#F3F4F8",
    sub: "#A1A6B8",
    muted: "#8E94AA",
    badgeBg: "#163827",
    softBg: "#163827",
    accentW: 3,
  },
  error: {
    bg: "#2A1215",
    cardBg: "#2A1215",
    border: "#1E2028",
    accent: "#F87171",
    dot: "#F87171",
    fg: "#F3F4F8",
    sub: "#D2B0B3",
    muted: "#A68488",
    badgeBg: "#4A1B20",
    softBg: "#4A1B20",
    accentW: 3,
  },
  idle: {
    bg: "#141519",
    cardBg: "#141519",
    border: "#1E2028",
    accent: "#6B7280",
    dot: "#6B7280",
    fg: "#A1A6B8",
    sub: "#8E94AA",
    muted: "#8E94AA",
    badgeBg: "#23252E",
    softBg: "#1F212A",
    accentW: 0,
  },
};

const AGENT_BADGE_COLOR = {
  antigravity: { bg: "#2F1D42", fg: "#D8B4FE" },
  claude: { bg: "#3D2114", fg: "#FDBA74" },
  codex: { bg: "#123028", fg: "#6EE7B7" },
  gemini: { bg: "#152842", fg: "#93C5FD" },
};

const CTRL_KEY_BG = "#272932";
const SURFACE_ALT = "#1F212A";
const DIVIDER_COLOR = "#2A2D38";
const INFO_COLOR = "#60A5FA";
const ON_ACCENT_INK = "#0A0B0E";

const ASK_CHOICE_THEME = {
  primary: {
    bg: "#112B20",
    border: "#34D399",
    borderOpacity: "0.9",
    keyBg: "#34D399",
    keyFg: "#0A0B0E",
    fg: "#ECFDF5",
    sub: "#A7F3D0",
  },
  danger: {
    bg: "#32141A",
    border: "#F87171",
    borderOpacity: "0.85",
    keyBg: "#F87171",
    keyFg: "#0A0B0E",
    fg: "#FEE2E2",
    sub: "#FCA5A5",
  },
  neutral: {
    bg: "#1B2130",
    border: "#60A5FA",
    borderOpacity: "0.6",
    keyBg: "#2B3752",
    keyFg: "#93C5FD",
    fg: "#F3F4F8",
    sub: "#A1A6B8",
  },
  sent: {
    bg: "#163827",
    border: "#34D399",
    borderOpacity: "1",
    keyBg: "#34D399",
    keyFg: "#0A0B0E",
    fg: "#ECFDF5",
    sub: "#6EE7B7",
  },
};

const MARGIN_Y = 0; // Full 60px physical Touch Bar height (y=0..60, h=60)
const GAP = 8;
const RADIUS = 8; // exact match to tiny-dfr & tb-slotsd bar::RADIUS

export function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, "0")}m`;
}

export function estimateTextWidth(str, fontSize = 13, mono = false) {
  let w = 0;
  const asciiFactor = mono ? 0.59 : 0.54;
  for (const ch of String(str || "")) {
    const code = ch.codePointAt(0) || 0;
    w += code > 0x2e80 ? fontSize * 0.99 : fontSize * asciiFactor;
  }
  return w;
}

export function truncateToWidth(str, maxPx, fontSize = 13, mono = false) {
  const s = String(str || "");
  if (maxPx <= fontSize) return "";
  if (estimateTextWidth(s, fontSize, mono) <= maxPx) return s;
  const ellipsis = "…";
  const limit = Math.max(0, maxPx - estimateTextWidth(ellipsis, fontSize, mono));
  const asciiFactor = mono ? 0.59 : 0.54;
  let acc = 0;
  let out = "";
  for (const ch of s) {
    const code = ch.codePointAt(0) || 0;
    const cw = code > 0x2e80 ? fontSize * 0.99 : fontSize * asciiFactor;
    if (acc + cw > limit) break;
    acc += cw;
    out += ch;
  }
  return out.trimEnd() + ellipsis;
}

function marqueeOffset(textWidth, boxWidth, timeSec) {
  const overflow = textWidth - boxWidth;
  if (overflow <= 6) return 0;
  const speed = 28;
  const pause = 1.6;
  const travel = overflow / speed;
  const cycle = pause + travel + pause + travel;
  const t = timeSec % cycle;
  if (t < pause) return 0;
  if (t < pause + travel) return (t - pause) * speed;
  if (t < pause + travel + pause) return overflow;
  return Math.max(0, overflow - (t - pause - travel - pause) * speed);
}

function drawAccentCard(
  defs,
  vp,
  { clipId, x, w, cardH, fill, borderColor, borderWidth = 1, borderOpacity = "1", accentColor, accentW = 3 }
) {
  defs.push(
    `<clipPath id="${clipId}"><rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${w.toFixed(1)}" height="${cardH}" rx="${RADIUS}"/></clipPath>`
  );
  const half = borderWidth / 2;
  const inner = [
    `<rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${w.toFixed(1)}" height="${cardH}" rx="${RADIUS}" fill="${fill}"/>`,
  ];
  if (accentW > 0 && accentColor) {
    inner.push(
      `<rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${accentW}" height="${cardH}" fill="${accentColor}"/>`
    );
  }
  vp.push(`<g clip-path="url(#${clipId})">${inner.join("")}</g>`);
  if (borderColor && borderWidth > 0) {
    vp.push(
      `<rect x="${(x + half).toFixed(1)}" y="${(MARGIN_Y + half).toFixed(1)}" ` +
        `width="${(w - borderWidth).toFixed(1)}" height="${(cardH - borderWidth).toFixed(1)}" ` +
        `rx="${Math.max(1, RADIUS - half).toFixed(1)}" fill="none" ` +
        `stroke="${borderColor}" stroke-opacity="${borderOpacity}" stroke-width="${borderWidth}"/>`
    );
  }
}

function buildAskWaitingCards({
  defs,
  sel,
  selTheme,
  askPrompt,
  askFeedback,
  minRibbonW,
  cardH,
  now,
  timeSec,
  pulse,
}) {
  const options = askPrompt.options || [];
  const questionText = askPrompt.question || sel.toolSummary || sel.title || "请选择回应";
  const statusLabel = askPrompt.kind === "question" ? "等待回应" : "等待确认";
  const badge = AGENT_BADGE_COLOR[sel.agentType] || { bg: selTheme.badgeBg, fg: selTheme.fg };
  const badgeW = Math.max(44, sel.agentTag.length * 8.5 + 14);
  const elapsedStr = formatElapsed(now - sel.startedAt);
  const elapsedW = estimateTextWidth(elapsedStr, 12, true);

  const desiredPromptW = Math.ceil(
    Math.max(
      badgeW + 24 + estimateTextWidth(statusLabel, 13.5, false) + 14 + elapsedW + 28,
      30 + estimateTextWidth(questionText, 13, false) + 28
    )
  );
  const maxPromptW = minRibbonW < 640 ? Math.max(220, Math.round(minRibbonW * 0.42)) : Math.min(430, Math.round(minRibbonW * 0.36));
  const promptW = Math.max(240, Math.min(maxPromptW, desiredPromptW));

  const rawChoiceWidths = options.map((opt) => {
    const labelW = estimateTextWidth(opt.label, 14, false);
    const descW = opt.description ? estimateTextWidth(opt.description, 11.5, false) : 0;
    const contentW = Math.max(labelW, descW);
    return Math.max(136, Math.min(280, Math.ceil(46 + contentW + 22)));
  });

  // Expand choice cards gently when they fit comfortably inside the Touch Bar width
  const totalGaps = options.length * GAP;
  const totalNaturalW = promptW + totalGaps + rawChoiceWidths.reduce((a, b) => a + b, 0);
  const choiceWidths = [...rawChoiceWidths];
  if (totalNaturalW < minRibbonW && options.length > 0) {
    const extraPerCard = Math.floor((minRibbonW - totalNaturalW) / options.length);
    for (let i = 0; i < choiceWidths.length; i++) {
      choiceWidths[i] = Math.min(320, choiceWidths[i] + extraPerCard);
    }
  }

  const promptCard = {
    w: promptW,
    regionId: "detail_progress",
    draw: (x, w, vp) => {
      drawAccentCard(defs, vp, {
        clipId: "clip_detail_ask_hdr",
        x,
        w,
        cardH,
        fill: selTheme.cardBg,
        borderColor: selTheme.border,
        borderWidth: 1.2,
        borderOpacity: pulse.toFixed(2),
        accentColor: selTheme.accent,
        accentW: selTheme.accentW,
      });

      const leftX = x + 14;
      const innerW = Math.max(120, w - 24);
      const topY = MARGIN_Y + 7;
      const hdrClip = "clip_detail_ask_q";
      defs.push(
        `<clipPath id="${hdrClip}"><rect x="${leftX.toFixed(1)}" y="${MARGIN_Y}" width="${innerW.toFixed(1)}" height="${cardH}"/></clipPath>`
      );

      const statusX = leftX + badgeW + 22;
      const qAvailW = innerW;
      const shift = marqueeOffset(estimateTextWidth(questionText, 13, false), qAvailW, timeSec);

      vp.push(
        `<g clip-path="url(#${hdrClip})">`,
        `<rect x="${leftX.toFixed(1)}" y="${topY}" width="${badgeW}" height="18" rx="4" fill="${badge.bg}"/>`,
        `<text x="${(leftX + badgeW / 2).toFixed(1)}" y="${topY + 13}" text-anchor="middle" font-family="Monospace" font-weight="bold" font-size="11" fill="${badge.fg}">${escapeXml(sel.agentTag)}</text>`,
        iconAlert(leftX + badgeW + 12, topY + 9, selTheme.accent),
        `<text x="${statusX.toFixed(1)}" y="${topY + 13.5}" font-family="Sans" font-weight="bold" font-size="13.5" fill="${selTheme.fg}">${escapeXml(statusLabel)}</text>`,
        `<text x="${(leftX + innerW).toFixed(1)}" y="${topY + 13}" text-anchor="end" font-family="Monospace" font-weight="bold" font-size="12" fill="${selTheme.accent}">${escapeXml(elapsedStr)}</text>`,
        `<text x="${(leftX - shift).toFixed(1)}" y="${MARGIN_Y + cardH - 9}" font-family="Sans" font-weight="bold" font-size="13" fill="${selTheme.sub}">${escapeXml(questionText)}</text>`,
        `</g>`
      );
    },
  };

  const choiceCards = options.map((opt, idx) => ({
    w: choiceWidths[idx],
    regionId: `ask_choice:${idx}`,
    askChoice: { sessionId: sel.id, optionIndex: idx, option: opt },
    draw: (x, w, vp) => {
      const isSelectedFeedback =
        askFeedback && askFeedback.sessionId === sel.id && askFeedback.optionIndex === idx;
      const ct = isSelectedFeedback
        ? ASK_CHOICE_THEME.sent
        : ASK_CHOICE_THEME[opt.tone] || ASK_CHOICE_THEME.neutral;

      const clipId = `clip_ask_opt_${idx}`;
      defs.push(
        `<clipPath id="${clipId}"><rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${w.toFixed(1)}" height="${cardH}" rx="${RADIUS}"/></clipPath>`
      );
      const half = 0.6;
      const keyW = 24;
      const keyH = 24;
      const keyX = x + 11;
      const keyY = MARGIN_Y + Math.round((cardH - keyH) / 2);
      const textX = keyX + keyW + 10;
      const textAvailW = Math.max(48, x + w - 12 - textX);

      const inner = [
        `<rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${w.toFixed(1)}" height="${cardH}" rx="${RADIUS}" fill="${ct.bg}"/>`,
        `<rect x="${keyX.toFixed(1)}" y="${keyY}" width="${keyW}" height="${keyH}" rx="5" fill="${ct.keyBg}"/>`,
        isSelectedFeedback
          ? iconCheck(keyX + keyW / 2, keyY + keyH / 2, ct.keyFg)
          : `<text x="${(keyX + keyW / 2).toFixed(1)}" y="${keyY + 16.5}" text-anchor="middle" font-family="Monospace" font-weight="bold" font-size="13" fill="${ct.keyFg}">${escapeXml(opt.key || String(idx + 1))}</text>`,
      ];

      if (isSelectedFeedback) {
        const fbLabel = truncateToWidth(opt.label, textAvailW, 13.5, false);
        const fbSub = truncateToWidth(askFeedback.message || "已发送", textAvailW, 11.5, false);
        inner.push(
          `<text x="${textX.toFixed(1)}" y="${MARGIN_Y + 24}" font-family="Sans" font-weight="bold" font-size="13.5" fill="${ct.fg}">${escapeXml(fbLabel)}</text>`,
          `<text x="${textX.toFixed(1)}" y="${MARGIN_Y + cardH - 11}" font-family="Sans" font-size="11.5" fill="${ct.sub}">${escapeXml(fbSub)}</text>`
        );
      } else if (opt.description) {
        const fittedLabel = truncateToWidth(opt.label, textAvailW, 13.5, false);
        const fittedDesc = truncateToWidth(opt.description, textAvailW, 11.5, false);
        inner.push(
          `<text x="${textX.toFixed(1)}" y="${MARGIN_Y + 24}" font-family="Sans" font-weight="bold" font-size="13.5" fill="${ct.fg}">${escapeXml(fittedLabel)}</text>`,
          `<text x="${textX.toFixed(1)}" y="${MARGIN_Y + cardH - 11}" font-family="Sans" font-size="11.5" fill="${ct.sub}">${escapeXml(fittedDesc)}</text>`
        );
      } else {
        const fittedLabel = truncateToWidth(opt.label, textAvailW, 14, false);
        inner.push(
          `<text x="${textX.toFixed(1)}" y="${MARGIN_Y + cardH / 2 + 5}" font-family="Sans" font-weight="bold" font-size="14" fill="${ct.fg}">${escapeXml(fittedLabel)}</text>`
        );
      }

      vp.push(
        `<g clip-path="url(#${clipId})">${inner.join("")}</g>`,
        `<rect x="${(x + half).toFixed(1)}" y="${(MARGIN_Y + half).toFixed(1)}" width="${(w - 1.2).toFixed(1)}" height="${(cardH - 1.2).toFixed(1)}" rx="${(RADIUS - half).toFixed(1)}" fill="none" stroke="${ct.border}" stroke-opacity="${ct.borderOpacity}" stroke-width="1.2"/>`
      );
    },
  }));

  return [promptCard, ...choiceCards];
}

function buildWaitingDetailCard({ defs, sel, selTheme, headline, latestProgress, minRibbonW, cardH, now, pulse }) {
  return {
    w: minRibbonW,
    regionId: "detail_progress",
    draw: (x, w, vp) => {
      drawAccentCard(defs, vp, {
        clipId: "clip_detail_wait",
        x,
        w,
        cardH,
        fill: selTheme.cardBg,
        borderColor: selTheme.border,
        borderWidth: 1.2,
        borderOpacity: pulse.toFixed(2),
        accentColor: selTheme.accent,
        accentW: selTheme.accentW,
      });

      const badge = AGENT_BADGE_COLOR[sel.agentType] || { bg: selTheme.badgeBg, fg: selTheme.fg };
      const badgeW = Math.max(44, sel.agentTag.length * 8.5 + 14);
      const leftX = x + 16;
      const topY = MARGIN_Y + 7;
      const toolCat = sel.toolCategory || "execute";
      const elapsedStr = formatElapsed(now - sel.startedAt);
      const elapsedW = estimateTextWidth(elapsedStr, 12, true);

      const rightEdgeX = x + w - 16;
      const usableW = Math.max(200, rightEdgeX - leftX);

      const ctxTitle = sel.worktreeName ? `${sel.title} · ${sel.worktreeName}` : sel.title;
      const ctxMsg = sel.lastMessage || sel.prompt || "";
      const hasContext = Boolean((ctxTitle || ctxMsg) && usableW >= 560);

      const desiredPrimaryW = Math.ceil(
        Math.max(
          badgeW + 24 + estimateTextWidth(headline, 14, false) + 14 + elapsedW + 12,
          36 + estimateTextWidth(latestProgress, 13, true)
        )
      );
      const canShowContext = hasContext && usableW - desiredPrimaryW - 28 >= 220;
      const primaryW = canShowContext ? Math.max(320, desiredPrimaryW) : usableW;

      const primClip = "clip_detail_w_prim";
      defs.push(
        `<clipPath id="${primClip}"><rect x="${leftX.toFixed(1)}" y="${MARGIN_Y}" width="${primaryW}" height="${cardH}"/></clipPath>`
      );

      const headlineX = leftX + badgeW + 24;
      const maxHeadlinePx = Math.max(80, primaryW - (badgeW + 24) - elapsedW - 14);
      const fittedHeadline = truncateToWidth(headline, maxHeadlinePx, 14, false);
      const elapsedX = Math.min(
        leftX + primaryW - elapsedW,
        headlineX + estimateTextWidth(fittedHeadline, 14, false) + 12
      );
      const fittedProgress = truncateToWidth(latestProgress, primaryW - 36, 13, true);

      vp.push(
        `<g clip-path="url(#${primClip})">`,
        `<rect x="${leftX.toFixed(1)}" y="${topY}" width="${badgeW}" height="18" rx="4" fill="${badge.bg}"/>`,
        `<text x="${(leftX + badgeW / 2).toFixed(1)}" y="${topY + 13}" text-anchor="middle" font-family="Monospace" font-weight="bold" font-size="11" fill="${badge.fg}">${escapeXml(sel.agentTag)}</text>`,
        iconAlert(leftX + badgeW + 13, topY + 9, selTheme.accent),
        `<text x="${headlineX.toFixed(1)}" y="${topY + 13.5}" font-family="Sans" font-weight="bold" font-size="14" fill="${selTheme.fg}">${escapeXml(fittedHeadline)}</text>`,
        `<text x="${elapsedX.toFixed(1)}" y="${topY + 13}" font-family="Monospace" font-weight="bold" font-size="12" fill="${selTheme.accent}">${escapeXml(elapsedStr)}</text>`,
        renderToolPixelIcon(toolCat, Math.round(leftX), MARGIN_Y + cardH - 23, 2),
        `<text x="${(leftX + 26).toFixed(1)}" y="${MARGIN_Y + cardH - 8}" font-family="Monospace" font-weight="bold" font-size="13" fill="${selTheme.fg}">${escapeXml(fittedProgress)}</text>`,
        `</g>`
      );

      if (canShowContext) {
        const divX = leftX + primaryW + 14;
        const ctxX = divX + 14;
        const ctxW = Math.max(120, rightEdgeX - ctxX);
        const ctxClip = "clip_detail_w_ctx";
        defs.push(
          `<clipPath id="${ctxClip}"><rect x="${ctxX.toFixed(1)}" y="${MARGIN_Y}" width="${ctxW.toFixed(1)}" height="${cardH}"/></clipPath>`
        );
        vp.push(
          `<rect x="${divX.toFixed(1)}" y="${MARGIN_Y + 11}" width="1" height="${cardH - 22}" fill="${selTheme.softBg}"/>`,
          `<g clip-path="url(#${ctxClip})">`,
          `<text x="${ctxX.toFixed(1)}" y="${topY + 13}" font-family="Sans" font-weight="bold" font-size="12" fill="${selTheme.fg}">${escapeXml(truncateToWidth(ctxTitle, ctxW - 4, 12, false))}</text>`,
          `<text x="${ctxX.toFixed(1)}" y="${MARGIN_Y + cardH - 9}" font-family="Sans" font-size="12" fill="${selTheme.sub}">${escapeXml(truncateToWidth(ctxMsg || "等待确认后继续执行", ctxW - 4, 12, false))}</text>`,
          `</g>`
        );
      }
    },
  };
}

function buildLiveDetailCard({
  defs,
  sel,
  selTheme,
  activeChild,
  historySteps,
  headline,
  latestProgress,
  minRibbonW,
  cardH,
  now,
}) {
  const badgeW = Math.max(44, sel.agentTag.length * 8.5 + 14);
  const elapsedStr = formatElapsed(now - sel.startedAt);
  const elapsedW = estimateTextWidth(elapsedStr, 12, true);
  const subChipW = activeChild ? 244 : 0;
  const stepPillW = 218;
  const stepGap = 8;
  const stepsTotalW =
    historySteps.length > 0 ? historySteps.length * stepPillW + (historySteps.length - 1) * stepGap : 0;

  const rightSectionsW =
    (subChipW > 0 ? 28 + subChipW : 0) + (stepsTotalW > 0 ? 28 + stepsTotalW : 0);
  const maxPrimaryW = Math.max(460, minRibbonW - 32);
  const basePrimaryW = Math.max(460, minRibbonW - 32 - rightSectionsW);
  const neededPrimaryW = Math.ceil(
    Math.max(
      badgeW + 20 + estimateTextWidth(headline, 14, false) + 16 + elapsedW,
      36 + estimateTextWidth(latestProgress, 13, true)
    )
  );
  const primaryW = Math.min(maxPrimaryW, Math.max(basePrimaryW, neededPrimaryW));
  const ribbonW = Math.max(minRibbonW, 16 + primaryW + rightSectionsW + 16);

  return {
    w: ribbonW,
    regionId: "detail_progress",
    draw: (x, w, vp) => {
      drawAccentCard(defs, vp, {
        clipId: "clip_detail_live",
        x,
        w,
        cardH,
        fill: selTheme.cardBg,
        borderColor: selTheme.border,
        borderWidth: 1,
        accentColor: selTheme.accent,
        accentW: selTheme.accentW,
      });

      const badge = AGENT_BADGE_COLOR[sel.agentType] || { bg: selTheme.badgeBg, fg: selTheme.fg };
      const leftX = x + 16;
      const topY = MARGIN_Y + 7;
      const hasTool = Boolean(sel.toolName);
      const toolCat = sel.toolCategory || activeChild?.toolCategory || "think";

      // 1) Primary Live Execution Block (grows to fill Touch Bar width before truncating)
      const primClip = "clip_detail_prim";
      defs.push(
        `<clipPath id="${primClip}"><rect x="${leftX.toFixed(1)}" y="${MARGIN_Y}" width="${primaryW}" height="${cardH}"/></clipPath>`
      );
      const maxHeadlinePx = Math.max(80, primaryW - (badgeW + 20) - elapsedW - 14);
      const fittedHeadline = truncateToWidth(headline, maxHeadlinePx, 14, false);
      const fittedProgress = truncateToWidth(latestProgress, primaryW - 36, 13, true);

      vp.push(
        `<g clip-path="url(#${primClip})">`,
        `<rect x="${leftX.toFixed(1)}" y="${topY}" width="${badgeW}" height="18" rx="4" fill="${badge.bg}"/>`,
        `<text x="${(leftX + badgeW / 2).toFixed(1)}" y="${topY + 13}" text-anchor="middle" font-family="Monospace" font-weight="bold" font-size="11" fill="${badge.fg}">${escapeXml(sel.agentTag)}</text>`,
        sel.state === "done"
          ? iconCheck(leftX + badgeW + 11, topY + 9, selTheme.accent)
          : `<circle cx="${(leftX + badgeW + 10).toFixed(1)}" cy="${topY + 9}" r="3.8" fill="${selTheme.dot}"/>`,
        `<text x="${(leftX + badgeW + 20).toFixed(1)}" y="${topY + 13.5}" font-family="Sans" font-weight="bold" font-size="14" fill="${hasTool && sel.state === "working" ? INFO_COLOR : selTheme.fg}">${escapeXml(fittedHeadline)}</text>`,
        `<text x="${(leftX + primaryW).toFixed(1)}" y="${topY + 13}" text-anchor="end" font-family="Monospace" font-weight="bold" font-size="12" fill="${selTheme.accent}">${escapeXml(elapsedStr)}</text>`,
        renderToolPixelIcon(toolCat, Math.round(leftX), MARGIN_Y + cardH - 23, 2),
        `<text x="${(leftX + 26).toFixed(1)}" y="${MARGIN_Y + cardH - 8}" font-family="Monospace" font-size="13" fill="${selTheme.fg}">${escapeXml(fittedProgress)}</text>`,
        `</g>`
      );

      let curX = leftX + primaryW;

      // 2) Active Subagent Chip
      if (activeChild) {
        const divX = curX + 14;
        const chipX = divX + 14;
        const chipY = MARGIN_Y + 4;
        const chipH = cardH - 8;
        const subTitle = `子任务 ×${sel.children?.length || 1} · ${activeChild.statusText}`;
        const subDetail = activeChild.toolSummary || activeChild.title || "运行中";
        const subClip = "clip_detail_sub";
        defs.push(
          `<clipPath id="${subClip}"><rect x="${chipX.toFixed(1)}" y="${chipY}" width="${subChipW}" height="${chipH}" rx="6"/></clipPath>`
        );

        vp.push(
          `<rect x="${divX.toFixed(1)}" y="${MARGIN_Y + 8}" width="1" height="${cardH - 16}" fill="${DIVIDER_COLOR}"/>`,
          `<g clip-path="url(#${subClip})">`,
          `<rect x="${chipX.toFixed(1)}" y="${chipY}" width="${subChipW}" height="${chipH}" rx="6" fill="#2F1D42"/>`,
          iconSpark(chipX + 14, chipY + 14, "#D8B4FE"),
          `<text x="${(chipX + 25).toFixed(1)}" y="${chipY + 18.5}" font-family="Sans" font-weight="bold" font-size="13" fill="#D8B4FE">${escapeXml(truncateToWidth(subTitle, subChipW - 32, 13, false))}</text>`,
          `<text x="${(chipX + 10).toFixed(1)}" y="${chipY + chipH - 8}" font-family="Monospace" font-size="12" fill="#A1A6B8">${escapeXml(truncateToWidth(subDetail, subChipW - 20, 12, true))}</text>`,
          `</g>`
        );
        curX = chipX + subChipW;
      }

      // 3) Completed Step Timeline Pills
      if (historySteps.length > 0) {
        const divX = curX + 14;
        vp.push(
          `<rect x="${divX.toFixed(1)}" y="${MARGIN_Y + 8}" width="1" height="${cardH - 16}" fill="${DIVIDER_COLOR}"/>`
        );
        let sx = divX + 14;
        const pillY = MARGIN_Y + 4;
        const pillH = cardH - 8;

        for (let i = 0; i < historySteps.length; i++) {
          const step = historySteps[i];
          const stepClip = `clip_detail_st_${i}`;
          defs.push(
            `<clipPath id="${stepClip}"><rect x="${sx.toFixed(1)}" y="${pillY}" width="${stepPillW}" height="${pillH}" rx="6"/></clipPath>`
          );
          const ago = step.at ? `${formatElapsed(Math.max(0, now - step.at))} 前` : "";
          const agoW = ago ? estimateTextWidth(ago, 11, true) + 8 : 0;
          vp.push(
            `<g clip-path="url(#${stepClip})">`,
            `<rect x="${sx.toFixed(1)}" y="${pillY}" width="${stepPillW}" height="${pillH}" rx="6" fill="${SURFACE_ALT}"/>`,
            iconCheck(sx + 13, pillY + 14, "#34D399"),
            `<text x="${(sx + 23).toFixed(1)}" y="${pillY + 18.5}" font-family="Monospace" font-weight="bold" font-size="12" fill="#34D399">${escapeXml(truncateToWidth(step.label, stepPillW - 34 - agoW, 12, true))}</text>`,
            ago
              ? `<text x="${(sx + stepPillW - 10).toFixed(1)}" y="${pillY + 18}" text-anchor="end" font-family="Monospace" font-size="11" fill="#8E94AA">${escapeXml(ago)}</text>`
              : "",
            `<text x="${(sx + 10).toFixed(1)}" y="${pillY + pillH - 8}" font-family="Monospace" font-size="12.5" fill="#A1A6B8">${escapeXml(truncateToWidth(step.detail, stepPillW - 20, 12.5, true))}</text>`,
            `</g>`
          );
          sx += stepPillW + stepGap;
        }
      }
    },
  };
}

function buildIdleCard({ viewModel, viewportW, cardH }) {
  return {
    w: Math.max(360, viewportW),
    regionId: "idle_card",
    draw: (x, w, vp) => {
      const emptyTitle = viewModel.orcaReachable ? "Orca 空闲待命" : "等待连接 Orca 运行时…";
      const emptySub = viewModel.orcaReachable
        ? "当前无运行中、待确认或已结束会话"
        : "请确认 orca 守护进程已启动";
      const titleW = estimateTextWidth(emptyTitle, 14);
      vp.push(
        `<rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${w.toFixed(1)}" height="${cardH}" rx="${RADIUS}" fill="${STATE_THEME.idle.cardBg}"/>`,
        `<circle cx="${(x + 20).toFixed(1)}" cy="${MARGIN_Y + cardH / 2}" r="4" fill="${STATE_THEME.idle.dot}"/>`,
        `<text x="${(x + 32).toFixed(1)}" y="${MARGIN_Y + cardH / 2 + 5}" font-family="Sans" font-weight="bold" font-size="14" fill="${STATE_THEME.idle.fg}">${escapeXml(emptyTitle)}</text>`,
        `<text x="${(x + 44 + titleW).toFixed(1)}" y="${MARGIN_Y + cardH / 2 + 4.5}" font-family="Sans" font-size="12" fill="${STATE_THEME.idle.sub}">${escapeXml(emptySub)}</text>`,
        `<text x="${(x + w - 16).toFixed(1)}" y="${MARGIN_Y + cardH / 2 + 4.5}" text-anchor="end" font-family="Sans" font-size="12" fill="${STATE_THEME.idle.muted}">点击左侧小宠物立即刷新</text>`
      );
    },
  };
}

function buildProjectCountPills(counts, compact = false) {
  const pills = [];
  const waiting = counts?.waiting || 0;
  const working = counts?.working || 0;
  const error = counts?.error || 0;
  const done = counts?.done || 0;

  if (waiting > 0) {
    pills.push({ text: `!${waiting}`, bg: "#FF4554", fg: ON_ACCENT_INK, bold: true });
  }
  if (working > 0) {
    pills.push({ text: compact ? `${working}` : `${working} 运行`, bg: "#3A2610", fg: "#F59E0B", bold: true });
  }
  if (error > 0) {
    pills.push({ text: compact ? `${error}` : `${error} 异常`, bg: "#521720", fg: "#F3F4F8", bold: true });
  }
  if (done > 0) {
    const onlyDone = waiting === 0 && working === 0 && error === 0;
    const text = compact ? `${done}` : onlyDone ? `${done} 已完成` : `${done} 完成`;
    pills.push({ text, bg: "#123028", fg: "#6EE7B7", bold: true });
  }
  return pills;
}

function buildProjectCards({ defs, projects, viewportW, cardH, fullBar, timeSec, pulse }) {
  const list = projects.slice(0, 24);
  const baseCardW = list.length === 1 ? Math.min(540, viewportW) : fullBar ? 356 : 368;

  return list.map((p, i) => {
    const st = STATE_THEME[p.state] || STATE_THEME.working;
    const isWaiting = p.state === "waiting";
    const cardW = isWaiting && list.length > 1 && !fullBar ? 402 : baseCardW;
    const top = p.topSession;

    return {
      w: cardW,
      regionId: `project:${i}`,
      projectRepo: p.repo,
      draw: (x, w, vp, idx) => {
        drawAccentCard(defs, vp, {
          clipId: `clip_proj_${idx}`,
          x,
          w,
          cardH,
          fill: st.cardBg,
          borderColor: st.border,
          borderWidth: isWaiting ? 1.2 : 1,
          borderOpacity: isWaiting ? pulse.toFixed(2) : "1",
          accentColor: st.accent,
          accentW: st.accentW,
        });

        const bx = x + 14;
        const rightEdge = x + w - 10;
        const by = MARGIN_Y + 6;
        const showChevron = !fullBar;
        const chevronReserve = showChevron ? 16 : 0;

        const nonZeroCount =
          (p.counts.waiting > 0 ? 1 : 0) +
          (p.counts.working > 0 ? 1 : 0) +
          (p.counts.error > 0 ? 1 : 0) +
          (p.counts.done > 0 ? 1 : 0);
        const pills = buildProjectCountPills(p.counts, fullBar && nonZeroCount >= 3);

        // Layout pills from right to left
        let pillRightX = rightEdge - chevronReserve;
        const pillElements = [];
        for (let pi = pills.length - 1; pi >= 0; pi--) {
          const pill = pills[pi];
          const pw = Math.ceil(estimateTextWidth(pill.text, 12, true) + 12);
          const px = pillRightX - pw;
          pillElements.push(
            `<rect x="${px.toFixed(1)}" y="${by}" width="${pw}" height="19" rx="4" fill="${pill.bg}"/>`,
            `<text x="${(px + pw / 2).toFixed(1)}" y="${by + 13.5}" text-anchor="middle" font-family="Monospace" font-weight="${pill.bold ? "bold" : "normal"}" font-size="12" fill="${pill.fg}">${escapeXml(pill.text)}</text>`
          );
          pillRightX = px - 5;
        }

        const nameX = bx + 20;
        const maxNameW = Math.max(60, pillRightX - nameX - 6);
        const fittedName = truncateToWidth(p.repo, maxNameW, 15, false);

        vp.push(
          iconFolder(bx + 8, by + 10, st.accent),
          `<text x="${nameX.toFixed(1)}" y="${by + 15}" font-family="Sans" font-weight="bold" font-size="15" fill="${st.fg}">${escapeXml(fittedName)}</text>`,
          ...pillElements,
          showChevron ? iconChevronRight(rightEdge - 6, by + 10, "#8E94AA") : ""
        );

        // Bottom row: preview of highest-priority session in this project
        if (top) {
          const innerW = w - 24;
          const botClipId = `clip_proj_bot_${idx}`;
          defs.push(
            `<clipPath id="${botClipId}"><rect x="${bx.toFixed(1)}" y="${MARGIN_Y + 28}" width="${innerW}" height="${cardH - 28}"/></clipPath>`
          );
          const badge = AGENT_BADGE_COLOR[top.agentType] || { bg: st.badgeBg, fg: st.fg };
          const badgeW = Math.max(40, top.agentTag.length * 8.2 + 12);
          const botY = MARGIN_Y + cardH - 8;
          const badgeY = MARGIN_Y + cardH - 23;

          let curX = bx + badgeW + 6;
          const botParts = [
            `<rect x="${bx.toFixed(1)}" y="${badgeY}" width="${badgeW}" height="18" rx="4" fill="${badge.bg}"/>`,
            `<text x="${(bx + badgeW / 2).toFixed(1)}" y="${badgeY + 13}" text-anchor="middle" font-family="Monospace" font-weight="bold" font-size="11" fill="${badge.fg}">${escapeXml(top.agentTag)}</text>`,
          ];

          if (top.state === "waiting") {
            const lbl = top.statusText || "等待确认";
            const lblW = estimateTextWidth(lbl, 13, false);
            botParts.push(
              `<text x="${curX.toFixed(1)}" y="${botY}" font-family="Sans" font-weight="bold" font-size="13" fill="${st.accent}">${escapeXml(lbl)}</text>`
            );
            curX += lblW + 6;
          } else if (top.state === "done") {
            botParts.push(iconCheck(curX + 6, botY - 4.5, st.accent));
            curX += 16;
          }

          const previewText =
            top.state === "done"
              ? top.lastMessage || top.title || "已完成"
              : top.askPrompt?.question || top.toolSummary || top.lastMessage || top.title || top.statusText;
          const previewAvailW = Math.max(40, bx + innerW - curX);
          const shift = marqueeOffset(estimateTextWidth(previewText, 13, true), previewAvailW, timeSec);
          const previewClipId = `clip_proj_pv_${idx}`;
          defs.push(
            `<clipPath id="${previewClipId}"><rect x="${curX.toFixed(1)}" y="${MARGIN_Y + 28}" width="${previewAvailW.toFixed(1)}" height="${cardH - 28}"/></clipPath>`
          );
          botParts.push(
            `<g clip-path="url(#${previewClipId})"><text x="${(curX - shift).toFixed(1)}" y="${botY}" font-family="Monospace" font-size="13" fill="${st.sub}">${escapeXml(previewText)}</text></g>`
          );
          vp.push(`<g clip-path="url(#${botClipId})">${botParts.join("")}</g>`);
        }
      },
    };
  });
}

function buildProjectContextCard({ defs, project, cardH }) {
  const st = STATE_THEME[project.state] || STATE_THEME.working;
  const counts = project.counts || { waiting: 0, working: 0, error: 0, done: 0, total: 0 };
  let summary = `${counts.total} 会话`;
  if (counts.waiting > 0) summary += ` · !${counts.waiting} 待确认`;
  else if (counts.working > 0) summary += ` · ${counts.working} 运行`;
  else if (counts.error > 0) summary += ` · ${counts.error} 异常`;
  else if (counts.done > 0) summary = `${counts.done} 已完成`;

  return {
    w: 184,
    regionId: "project_context",
    draw: (x, w, vp) => {
      drawAccentCard(defs, vp, {
        clipId: "clip_proj_ctx",
        x,
        w,
        cardH,
        fill: SURFACE_ALT,
        borderColor: DIVIDER_COLOR,
        borderWidth: 1,
        accentColor: st.accent,
        accentW: 3,
      });
      const bx = x + 12;
      const by = MARGIN_Y + 7;
      const maxTitleW = w - 34;
      const fittedTitle = truncateToWidth(project.repo, maxTitleW, 12, false);
      const fittedSub = truncateToWidth(summary, w - 22, 11, true);
      vp.push(
        iconFolder(bx + 6, by + 8, st.accent),
        `<text x="${(bx + 17).toFixed(1)}" y="${by + 12}" font-family="Sans" font-weight="bold" font-size="12" fill="${st.fg}">${escapeXml(fittedTitle)}</text>`,
        `<text x="${bx.toFixed(1)}" y="${MARGIN_Y + cardH - 9}" font-family="Monospace" font-size="11" fill="${st.sub}">${escapeXml(fittedSub)}</text>`
      );
    },
  };
}

function buildSessionCards({ defs, sessions, viewportW, cardH, fullBar, demoMode, now, timeSec, pulse }) {
  const activeList = sessions.slice(0, 24);
  const baseCardW = activeList.length === 1 ? Math.min(540, viewportW) : fullBar ? 356 : 368;

  return activeList.map((s, i) => {
    const st = STATE_THEME[s.state] || STATE_THEME.working;
    const isWaiting = s.state === "waiting";
    const cardW = isWaiting && activeList.length > 1 && !fullBar ? 396 : baseCardW;

    return {
      w: cardW,
      regionId: `session:${i}`,
      sessionId: s.id,
      draw: (x, w, vp, idx) => {
        drawAccentCard(defs, vp, {
          clipId: `clip_card_${idx}`,
          x,
          w,
          cardH,
          fill: st.cardBg,
          borderColor: st.border,
          borderWidth: isWaiting ? 1.2 : 1,
          borderOpacity: isWaiting ? pulse.toFixed(2) : "1",
          accentColor: st.accent,
          accentW: st.accentW,
        });

        const bx = x + 14;
        const innerW = w - 26;
        const textClipId = `clip_ses_${idx}`;
        defs.push(
          `<clipPath id="${textClipId}"><rect x="${bx.toFixed(1)}" y="${MARGIN_Y}" width="${innerW}" height="${cardH}"/></clipPath>`
        );

        const badge = AGENT_BADGE_COLOR[s.agentType] || { bg: st.badgeBg, fg: st.fg };
        const badgeW = Math.max(46, s.agentTag.length * 8.8 + 14);
        const by = MARGIN_Y + 6;
        const elapsedLabel = demoMode
          ? `DEMO · ${formatElapsed(now - s.startedAt)}`
          : formatElapsed(now - s.startedAt);

        const statusIndicator = isWaiting
          ? iconAlert(bx + badgeW + 13, by + 10, st.accent)
          : s.state === "done"
            ? iconCheck(bx + badgeW + 12, by + 10, st.accent)
            : `<circle cx="${(bx + badgeW + 10).toFixed(1)}" cy="${by + 10}" r="3.8" fill="${st.dot}"/>`;
        const statusTextX = bx + badgeW + (isWaiting ? 24 : 20);

        vp.push(
          `<rect x="${bx.toFixed(1)}" y="${by}" width="${badgeW}" height="20" rx="4" fill="${badge.bg}"/>`,
          `<text x="${(bx + badgeW / 2).toFixed(1)}" y="${by + 14}" text-anchor="middle" font-family="Monospace" font-weight="bold" font-size="11.5" fill="${badge.fg}">${escapeXml(s.agentTag)}</text>`,
          statusIndicator,
          `<text x="${statusTextX.toFixed(1)}" y="${by + 15}" font-family="Sans" font-weight="bold" font-size="15" fill="${st.fg}">${escapeXml(s.statusText)}</text>`,
          `<text x="${(x + w - 12).toFixed(1)}" y="${by + 14}" text-anchor="end" font-family="Monospace" font-weight="${isWaiting ? "bold" : "normal"}" font-size="12.5" fill="${st.accent}">${escapeXml(elapsedLabel)}</text>`
        );

        const bottomY = MARGIN_Y + cardH - 8;
        if (isWaiting && s.askPrompt?.question) {
          const optCountTag = s.askPrompt.options?.length ? `[${s.askPrompt.options.length}选] ` : "";
          const tagW = optCountTag ? estimateTextWidth(optCountTag, 13, true) : 0;
          const qText = s.askPrompt.question;
          const shift = marqueeOffset(tagW + estimateTextWidth(qText, 13, false), innerW, timeSec);
          vp.push(
            `<g clip-path="url(#${textClipId})">`,
            optCountTag
              ? `<text x="${(bx - shift).toFixed(1)}" y="${bottomY}" font-family="Monospace" font-weight="bold" font-size="13" fill="${st.accent}">${escapeXml(optCountTag)}</text>`
              : "",
            `<text x="${(bx + tagW - shift).toFixed(1)}" y="${bottomY}" font-family="Sans" font-size="13" fill="${st.sub}">${escapeXml(qText)}</text>`,
            `</g>`
          );
        } else if (isWaiting && s.toolName) {
          const toolPrefixW = estimateTextWidth(`${s.toolName} `, 13, true);
          const cmdText = s.toolSummary || s.title;
          const shift = marqueeOffset(toolPrefixW + estimateTextWidth(cmdText, 13, true), innerW, timeSec);
          vp.push(
            `<g clip-path="url(#${textClipId})">`,
            `<text x="${(bx - shift).toFixed(1)}" y="${bottomY}" font-family="Monospace" font-weight="bold" font-size="13" fill="${st.accent}">${escapeXml(s.toolName)}</text>`,
            `<text x="${(bx + toolPrefixW + 4 - shift).toFixed(1)}" y="${bottomY}" font-family="Monospace" font-size="13" fill="${st.sub}">${escapeXml(cmdText)}</text>`,
            `</g>`
          );
        } else {
          const toolHint =
            s.state === "done"
              ? s.lastMessage || s.title || "已完成"
              : s.toolSummary
                ? s.isActiveWorktree
                  ? s.toolSummary
                  : `${s.worktreeName} · ${s.toolSummary}`
                : `${s.worktreeName} · ${s.title}`;
          const shift = marqueeOffset(estimateTextWidth(toolHint, 13, true), innerW, timeSec);
          vp.push(
            `<g clip-path="url(#${textClipId})">` +
              `<text x="${(bx - shift).toFixed(1)}" y="${bottomY}" font-family="Monospace" font-size="13" fill="${st.sub}">${escapeXml(toolHint)}</text>` +
              `</g>`
          );
        }
      },
    };
  });
}

/**
 * Render the complete Touch Bar SVG and interactive hit regions.
 *
 * Obsidian OLED Native + Pixel Craft design (2008x60, marginY=1 => cardH=58, rx=8):
 *   - Left fixed: Borderless Claude Pixel Pet (Clawd)
 *   - Center scrollable viewport:
 *       * `list`: Active session cards with left 3px/4px status bar (waiting highlighted)
 *       * `detail`: Compact icon back key + 3-segment live telemetry ribbon
 *                   (Current Execution + Active Subagent Chip + Recent Step Timeline)
 *   - Right fixed: Borderless icon-only charcoal control keys (`System` + `Full/Half`)
 */
export function renderTouchBar({
  width,
  height,
  viewModel,
  tick,
  fps,
  fullBar,
  demoMode = false,
  scrollX = 0,
  askFeedback = null,
}) {
  const now = Date.now();
  const projects = viewModel.projects || [];
  const sessions = viewModel.sessions || [];
  const mode =
    viewModel.mode === "detail" && viewModel.selected
      ? "detail"
      : viewModel.mode === "project_sessions" && viewModel.selectedProject
        ? "project_sessions"
        : "projects";
  const focused =
    viewModel.selected || viewModel.selectedProject?.topSession || viewModel.focused || sessions[0] || null;
  const state = focused?.state || "idle";
  const theme = STATE_THEME[state] || STATE_THEME.idle;

  const safeFps = Math.max(1, fps);
  const timeSec = tick / safeFps;
  const spriteFrame = Math.floor(tick / Math.max(1, Math.round(safeFps / 4)));
  const pulse = 0.55 + 0.45 * Math.sin(timeSec * Math.PI * 2.8);
  const cardH = Math.max(20, height - MARGIN_Y * 2);

  const defs = [];
  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="#000000"/>`];
  const regions = [];
  const sessionTargets = {};
  const projectTargets = {};
  const askChoiceTargets = {};

  // 1) Left Fixed: Borderless Claude Pixel Pet (54x54 centered in 62x58)
  const mascotAreaW = 62;
  parts.push(
    renderMascotSvg({
      state,
      toolCategory: focused?.toolCategory || null,
      frame: spriteFrame,
      x: 4,
      y: Math.max(1, Math.round((height - 54) / 2) + 2),
      scale: 3,
    })
  );
  regions.push({ id: "mascot", x: 0, y: MARGIN_Y, w: mascotAreaW, h: cardH });

  // Right fixed icon-only keys (`Focus Orca` in detail mode + `System` + `Full/Half`)
  const toggleW = 56;
  const sysBtnW = 56;
  const focusBtnW = 56;
  const toggleX = width - toggleW;
  const sysBtnX = toggleX - GAP - sysBtnW;
  const focusBtnX = sysBtnX - GAP - focusBtnW;

  // 2) Scrollable Agent Viewport
  const viewportX = mascotAreaW + GAP;
  const rightBoundaryX = mode === "detail" ? focusBtnX : sysBtnX;
  const viewportW = Math.max(160, rightBoundaryX - GAP - viewportX);
  const vpClipId = "clip_agent_viewport";
  defs.push(
    `<clipPath id="${vpClipId}"><rect x="${viewportX}" y="${MARGIN_Y}" width="${viewportW}" height="${cardH}"/></clipPath>`
  );

  let cards = [];
  if (mode === "detail") {
    const sel = viewModel.selected;
    const selTheme = STATE_THEME[sel.state] || STATE_THEME.working;
    const isWaiting = sel.state === "waiting";
    const backW = 48;
    const minRibbonW = Math.max(260, viewportW - backW - GAP);
    const activeChildren = (sel.children || []).filter((c) => c.state === "working" || c.state === "waiting");
    const activeChild = activeChildren[0] || (sel.children || [])[0] || null;
    const historySteps = (sel.steps || []).slice(1, 7);

    const headline = isWaiting
      ? sel.toolName
        ? `等待确认 · ${sel.toolName}`
        : "等待确认"
      : sel.state === "error"
        ? sel.statusText
        : sel.toolName
          ? `${sel.statusText} · ${sel.toolName}`
          : activeChild
            ? `子任务 · ${activeChild.statusText}`
            : sel.statusText;

    const latestProgress =
      sel.toolSummary ||
      (activeChild && (activeChild.toolSummary || activeChild.title)) ||
      sel.lastMessage ||
      sel.title ||
      "执行中…";

    const hasAskChoices = isWaiting && Array.isArray(sel.askPrompt?.options) && sel.askPrompt.options.length > 0;
    const detailCards = hasAskChoices
      ? buildAskWaitingCards({
          defs,
          sel,
          selTheme,
          askPrompt: sel.askPrompt,
          askFeedback,
          minRibbonW,
          cardH,
          now,
          timeSec,
          pulse,
        })
      : [
          isWaiting
            ? buildWaitingDetailCard({ defs, sel, selTheme, headline, latestProgress, minRibbonW, cardH, now, pulse })
            : buildLiveDetailCard({
                defs,
                sel,
                selTheme,
                activeChild,
                historySteps,
                headline,
                latestProgress,
                minRibbonW,
                cardH,
                now,
              }),
        ];

    cards = [
      {
        w: backW,
        regionId: "back",
        draw: (x, w, vp) => {
          vp.push(
            `<rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${w}" height="${cardH}" rx="${RADIUS}" fill="${CTRL_KEY_BG}"/>`,
            iconBack(x + w / 2, MARGIN_Y + cardH / 2)
          );
        },
      },
      ...detailCards,
    ];
  } else if (mode === "project_sessions") {
    const proj = viewModel.selectedProject;
    const projSessions = viewModel.projectSessions || proj.sessions || [];
    const backW = 48;
    const backCard = {
      w: backW,
      regionId: "back",
      draw: (x, w, vp) => {
        vp.push(
          `<rect x="${x.toFixed(1)}" y="${MARGIN_Y}" width="${w}" height="${cardH}" rx="${RADIUS}" fill="${CTRL_KEY_BG}"/>`,
          iconBack(x + w / 2, MARGIN_Y + cardH / 2)
        );
      },
    };
    const ctxCard = buildProjectContextCard({ defs, project: proj, cardH });
    const innerViewportW = Math.max(240, viewportW - backW - ctxCard.w - GAP * 2);
    const sessionCards = buildSessionCards({
      defs,
      sessions: projSessions,
      viewportW: innerViewportW,
      cardH,
      fullBar,
      demoMode,
      now,
      timeSec,
      pulse,
    });
    cards = [backCard, ctxCard, ...sessionCards];
  } else if (projects.length === 0) {
    cards = [buildIdleCard({ viewModel, viewportW, cardH })];
  } else {
    cards = buildProjectCards({ defs, projects, viewportW, cardH, fullBar, timeSec, pulse });
  }

  // Horizontal scroll layout & hit-region projection
  const contentW = cards.length > 0 ? cards.reduce((acc, c) => acc + c.w, 0) + (cards.length - 1) * GAP : 0;
  const maxScrollX = Math.max(0, contentW - viewportW);
  const clampedScrollX = Math.max(0, Math.min(maxScrollX, Number(scrollX) || 0));

  const vpParts = [];
  let curX = viewportX - clampedScrollX;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const x = curX;
    curX += c.w + GAP;

    if (x + c.w < viewportX - 2 || x > viewportX + viewportW + 2) continue;
    c.draw(x, c.w, vpParts, i);

    if (c.regionId) {
      const rx1 = Math.max(viewportX, x);
      const rx2 = Math.min(viewportX + viewportW, x + c.w);
      if (rx2 - rx1 >= 10) {
        regions.push({ id: c.regionId, x: Math.round(rx1), y: MARGIN_Y, w: Math.round(rx2 - rx1), h: cardH });
        if (c.sessionId) sessionTargets[c.regionId] = c.sessionId;
        if (c.projectRepo) projectTargets[c.regionId] = c.projectRepo;
        if (c.askChoice) askChoiceTargets[c.regionId] = c.askChoice;
      }
    }
  }

  // Edge fade gradients when scrolled
  if (clampedScrollX > 2) {
    defs.push(
      `<linearGradient id="fade_l" x1="0" y1="0" x2="1" y2="0">` +
        `<stop offset="0%" stop-color="#000000" stop-opacity="0.95"/>` +
        `<stop offset="100%" stop-color="#000000" stop-opacity="0"/>` +
        `</linearGradient>`
    );
    vpParts.push(`<rect x="${viewportX}" y="${MARGIN_Y}" width="24" height="${cardH}" fill="url(#fade_l)"/>`);
  }
  if (clampedScrollX < maxScrollX - 2) {
    defs.push(
      `<linearGradient id="fade_r" x1="0" y1="0" x2="1" y2="0">` +
        `<stop offset="0%" stop-color="#000000" stop-opacity="0"/>` +
        `<stop offset="100%" stop-color="#000000" stop-opacity="0.95"/>` +
        `</linearGradient>`
    );
    vpParts.push(
      `<rect x="${viewportX + viewportW - 24}" y="${MARGIN_Y}" width="24" height="${cardH}" fill="url(#fade_r)"/>`
    );
  }

  parts.push(`<g clip-path="url(#${vpClipId})">${vpParts.join("")}</g>`);

  // Subtle 2px bottom scrollbar indicator when scrollable
  if (maxScrollX > 0) {
    const trackY = height - 3;
    const thumbRatio = Math.max(0.12, Math.min(1, viewportW / contentW));
    const thumbW = Math.max(28, Math.round(viewportW * thumbRatio));
    const thumbX = viewportX + Math.round((clampedScrollX / maxScrollX) * Math.max(0, viewportW - thumbW));
    parts.push(
      `<rect x="${viewportX}" y="${trackY}" width="${viewportW}" height="2" rx="1" fill="#1F212A"/>`,
      `<rect x="${thumbX}" y="${trackY}" width="${thumbW}" height="2" rx="1" fill="${theme.accent}"/>`
    );
  }

  // 3) Far-Right Fixed: `Focus Orca` (detail mode) + `System` + `Full/Half` keys
  const midY = MARGIN_Y + cardH / 2;
  if (mode === "detail") {
    const sel = viewModel.selected;
    const selTheme = STATE_THEME[sel.state] || STATE_THEME.working;
    const isWaiting = sel.state === "waiting";
    const half = 0.6;
    const btnFill = isWaiting ? selTheme.softBg : "#152842";
    const btnStroke = isWaiting ? selTheme.accent : INFO_COLOR;
    const btnStrokeOp = isWaiting ? pulse.toFixed(2) : "0.75";
    const btnInk = isWaiting ? selTheme.fg : "#93C5FD";
    parts.push(
      `<rect x="${focusBtnX}" y="${MARGIN_Y}" width="${focusBtnW}" height="${cardH}" rx="${RADIUS}" fill="${btnFill}"/>`,
      `<rect x="${(focusBtnX + half).toFixed(1)}" y="${(MARGIN_Y + half).toFixed(1)}" width="${(focusBtnW - 1.2).toFixed(1)}" height="${(cardH - 1.2).toFixed(1)}" rx="${(RADIUS - half).toFixed(1)}" fill="none" stroke="${btnStroke}" stroke-opacity="${btnStrokeOp}" stroke-width="1.2"/>`,
      iconFocusOrca(focusBtnX + focusBtnW / 2, midY, btnInk)
    );
    regions.push({ id: "focus_session", x: focusBtnX, y: MARGIN_Y, w: focusBtnW, h: cardH });
  }
  parts.push(
    `<rect x="${sysBtnX}" y="${MARGIN_Y}" width="${sysBtnW}" height="${cardH}" rx="${RADIUS}" fill="${CTRL_KEY_BG}"/>`,
    iconSystem(sysBtnX + sysBtnW / 2, midY),
    `<rect x="${toggleX}" y="${MARGIN_Y}" width="${toggleW}" height="${cardH}" rx="${RADIUS}" fill="${CTRL_KEY_BG}"/>`,
    fullBar ? iconCollapse(toggleX + toggleW / 2, midY) : iconExpand(toggleX + toggleW / 2, midY)
  );
  regions.push(
    { id: "to_system", x: sysBtnX, y: MARGIN_Y, w: sysBtnW, h: cardH },
    { id: "toggle_layout", x: toggleX, y: MARGIN_Y, w: toggleW, h: cardH }
  );

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs>${defs.join("")}</defs>${parts.join("")}</svg>`,
    regions,
    sessionTargets,
    projectTargets,
    askChoiceTargets,
    scrollMetrics: { scrollX: clampedScrollX, maxScrollX, viewportX, viewportW, contentW },
  };
}

/**
 * Render the compact 1-unit Claude Pixel Pet dock slot shown on the left edge
 * when switched to the System Touch Bar (`systemMode = true`).
 * Tapping anywhere on this slot returns to the full Agent Touch Bar (`region: "to_agent"`).
 */
export function renderMinimizedDock({ width, height, viewModel, tick, fps }) {
  const counts = viewModel.counts || { waiting: 0, working: 0, total: 0 };
  const hasWaiting = counts.waiting > 0;
  const focused =
    (hasWaiting && (viewModel.sessions || []).find((s) => s.state === "waiting")) ||
    viewModel.selected ||
    viewModel.focused ||
    (viewModel.sessions || [])[0] ||
    null;
  const state = hasWaiting ? "waiting" : focused?.state || "idle";
  const theme = STATE_THEME[state] || STATE_THEME.idle;
  const isWaiting = state === "waiting";

  const safeFps = Math.max(1, fps);
  const timeSec = tick / safeFps;
  const spriteFrame = Math.floor(tick / Math.max(1, Math.round(safeFps / 4)));
  const pulse = 0.55 + 0.45 * Math.sin(timeSec * Math.PI * 2.8);

  const cardH = Math.max(20, height - MARGIN_Y * 2);
  const sw = isWaiting ? 1.2 : 1;
  const half = sw / 2;

  const activeCount = counts.total || (viewModel.sessions || []).length;
  const badgeText = hasWaiting ? `!${counts.waiting}` : `${activeCount}`;
  const borderOp = isWaiting ? pulse.toFixed(2) : "1";

  const defs = [
    `<clipPath id="clip_dock"><rect x="0" y="${MARGIN_Y}" width="${width}" height="${cardH}" rx="${RADIUS}"/></clipPath>`,
  ];
  const inner = [
    `<rect x="0" y="${MARGIN_Y}" width="${width}" height="${cardH}" rx="${RADIUS}" fill="${theme.cardBg}"/>`,
  ];
  if (theme.accentW > 0) {
    inner.push(`<rect x="0" y="${MARGIN_Y}" width="${theme.accentW}" height="${cardH}" fill="${theme.accent}"/>`);
  }

  const mascotX = width >= 110 ? 12 : Math.max(4, Math.round((width - 48) / 2));
  const mascotY = Math.max(2, Math.round((height - 54) / 2) + 2);
  inner.push(
    renderMascotSvg({
      state,
      toolCategory: focused?.toolCategory || null,
      frame: spriteFrame,
      x: mascotX,
      y: mascotY,
      scale: 3,
    })
  );

  if (width >= 104 && activeCount > 0) {
    const pillW = Math.max(28, badgeText.length * 9 + 14);
    const pillH = 22;
    const pillX = width - 12 - pillW;
    const pillY = Math.round((height - pillH) / 2);
    const pillBg = hasWaiting ? STATE_THEME.waiting.accent : theme.accent;
    inner.push(
      `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="11" fill="${pillBg}"/>`,
      `<text x="${(pillX + pillW / 2).toFixed(1)}" y="${pillY + 15.5}" text-anchor="middle" font-family="Monospace" font-weight="bold" font-size="12" fill="${ON_ACCENT_INK}">${escapeXml(badgeText)}</text>`
    );
  }

  const parts = [
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#000000"/>`,
    `<g clip-path="url(#clip_dock)">${inner.join("")}</g>`,
    `<rect x="${half}" y="${MARGIN_Y + half}" width="${(width - sw).toFixed(1)}" height="${(cardH - sw).toFixed(1)}" rx="${(RADIUS - half).toFixed(1)}" fill="none" stroke="${theme.border}" stroke-opacity="${borderOp}" stroke-width="${sw}"/>`,
  ];

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs>${defs.join("")}</defs>${parts.join("")}</svg>`,
    regions: [{ id: "to_agent", x: 0, y: MARGIN_Y, w: width, h: cardH }],
    sessionTargets: {},
    scrollMetrics: { scrollX: 0, maxScrollX: 0, viewportX: 0, viewportW: width, contentW: width },
  };
}
