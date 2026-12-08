/**
 * Claude-style pixel pet ("Clawd") sprite & mini pixel tool icons for Orca Touch Bar.
 *
 * Designed on a crisp 18x18 pixel grid (rendered at scale=3 => 54x54px inside the 60px Touch Bar)
 * with classic terracotta/coral-orange blocky body, stubby side arms, 4 little legs,
 * and expressive state-driven animations + tool props.
 */

export const PALETTE = {
  C: "#D97757", // Claude signature terracotta / coral-orange body
  L: "#ED9474", // top highlight
  D: "#B55739", // bottom / shade
  K: "#1A1514", // crisp dark pixel eyes / outline
  P: "#F59EA4", // rosy blush cheeks
  M: "#FFFFFF", // pure white shine / highlight
  Y: "#FFE259", // golden sparkle / lightning / starburst
  G: "#F5B841", // warm amber / gold
  E: "#63C7FF", // cyan sparkle / sweatdrop / zzz
  A: "#FF4D5A", // alert coral red
  S: "#4CE08A", // success mint green
  V: "#B58CFF", // purple subagent / thinking accent
  R: "#2B2527", // dark terminal frame
  B: "#5A3727", // book brown
  W: "#FAF1E6", // page ivory
  g: "#C68B3C", // antique gold
};

// Base 18x18 Claude pixel pet ("Clawd")
// Rows 0..4: headroom for floating sparkles, alerts (!), zZz, starburst
// Rows 5..12: iconic wide terracotta body with stubby side arms
// Rows 13..15: 4 classic little pixel legs
const BASE_GRID = [
  "..................", // 00
  "..................", // 01
  "..................", // 02
  "..................", // 03
  "..................", // 04
  "....LLLLLLLLLL....", // 05  <- top highlight
  "...LCCCCCCCCCCL...", // 06
  "...CCCCCCCCCCCC...", // 07
  ".CCCCCCCCCCCCCCCC.", // 08  <- stubby arms out + eyes row 1
  ".CCCCCCCCCCCCCCCC.", // 09  <- stubby arms out + eyes row 2
  "...CCCCCCCCCCCC...", // 10  <- cheeks / mouth row
  "...CCCCCCCCCCCC...", // 11
  "...DDDDDDDDDDDD...", // 12  <- bottom shade
  "....DD.DD.DD.DD...", // 13  <- 4 classic little legs
  "....DD.DD.DD.DD...", // 14
  "..................", // 15
  "..................", // 16
  "..................", // 17
];

function cloneGrid(grid) {
  return grid.map((row) => row.split(""));
}

function stamp(grid, x0, y0, patch) {
  for (let dy = 0; dy < patch.length; dy++) {
    const y = y0 + dy;
    if (y < 0 || y >= grid.length) continue;
    const line = patch[dy];
    for (let dx = 0; dx < line.length; dx++) {
      const ch = line[dx];
      if (ch === ".") continue;
      const x = x0 + dx;
      if (x < 0 || x >= grid[y].length) continue;
      grid[y][x] = ch === "_" ? "." : ch;
    }
  }
}

function shiftY(grid, dy) {
  if (dy === 0) return grid;
  const h = grid.length;
  const w = grid[0].length;
  const out = Array.from({ length: h }, () => Array(w).fill("."));
  for (let y = 0; y < h; y++) {
    const ny = y + dy;
    if (ny >= 0 && ny < h) out[ny] = grid[y].slice();
  }
  return out;
}

function shiftX(grid, dx) {
  if (dx === 0) return grid;
  const h = grid.length;
  const w = grid[0].length;
  const out = Array.from({ length: h }, () => Array(w).fill("."));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = x + dx;
      if (nx >= 0 && nx < w) out[y][nx] = grid[y][x];
    }
  }
  return out;
}

// Raised arms pose (excited / waving / working)
function raiseArms(g) {
  // Clear lower arm tips at y=9 and raise them to y=7
  stamp(g, 1, 7, ["CC"]);
  stamp(g, 15, 7, ["CC"]);
  stamp(g, 1, 9, ["__"]);
  stamp(g, 15, 9, ["__"]);
}

// Alternating walking legs for working animation
function walkLegsA(g) {
  stamp(g, 4, 13, [
    "DD_DD_DD_DD",
    "DD____DD___",
  ]);
}

function walkLegsB(g) {
  stamp(g, 4, 13, [
    "DD_DD_DD_DD",
    "___DD____DD",
  ]);
}

// Expressions placed at x=5, y=8 (8 cols wide, 3 rows tall)
const EYES_NORMAL = [
  "K......K",
  "K......K",
  "........",
];

const EYES_LOOK_RIGHT = [
  ".K......K",
  ".K......K",
  ".........",
];

const EYES_BLINK = [
  "........",
  "KK....KK",
  "........",
];

const EYES_WIDE = [
  "KM....MK",
  "KK....KK",
  "...KK...",
];

const EYES_HAPPY = [
  "KK....KK",
  "K.K..K.K",
  "P......P",
];

const EYES_ERROR = [
  "K.K..K.K",
  ".K....K.",
  "K.K..K.K",
];

const EYES_SLEEP = [
  "........",
  "KK....KK",
  "P......P",
];

/**
 * Build an 18x18 Claude pixel pet grid for a given state, tool category, and frame.
 * @param {"working"|"waiting"|"done"|"error"|"idle"} state
 * @param {string|null} toolCategory
 * @param {number} frame
 */
export function buildCharacterGrid(state, toolCategory, frame) {
  let g = cloneGrid(BASE_GRID);
  const f4 = frame % 4;
  const f8 = frame % 8;

  if (state === "working") {
    // Classic lively Clawd: walking feet, arm bounce, looking around / blinking
    if (f4 === 0 || f4 === 2) {
      walkLegsA(g);
    } else {
      walkLegsB(g);
      raiseArms(g);
    }

    if (f8 === 7) {
      stamp(g, 5, 8, EYES_BLINK);
    } else if (f4 === 1 || f4 === 2) {
      stamp(g, 5, 8, EYES_LOOK_RIGHT);
    } else {
      stamp(g, 5, 8, EYES_NORMAL);
    }

    if (f4 === 1) g = shiftY(g, -1);

    // Floating tool-specific pixel indicator above Clawd's head (rows 0..4)
    if (toolCategory === "execute") {
      // Golden lightning spark
      if (f4 % 2 === 0) {
        stamp(g, 7, 0, ["..YY", ".YY.", "YY..", ".Y.."]);
      } else {
        stamp(g, 8, 0, [".YY.", "YY..", ".YY.", "..Y."]);
      }
      stamp(g, 2, 2, f4 % 2 === 0 ? ["E"] : [".", "Y"]);
    } else if (toolCategory === "edit") {
      // Pixel pencil / writing sparkles
      const sx = f4 % 2 === 0 ? 6 : 7;
      stamp(g, sx, 0, ["...YY", "..YY.", ".GG..", "MG..."]);
      stamp(g, 13, 1, f4 % 2 === 0 ? ["E"] : ["Y"]);
    } else if (toolCategory === "read" || toolCategory === "search") {
      // Cyan pixel magnifier
      const sy = f4 % 2 === 0 ? 0 : 1;
      stamp(g, 7, sy, [".EE.", "EMME", ".EE.", "...G"]);
    } else if (toolCategory === "web") {
      // Cyan network waves
      if (f4 % 2 === 0) {
        stamp(g, 6, 1, [".EEEE.", "E....E", "..EE.."]);
      } else {
        stamp(g, 6, 0, ["EEEEEE", "......", ".EEEE."]);
      }
    } else if (toolCategory === "agent") {
      // Purple + gold companion stars
      stamp(g, 6, f4 % 2 === 0 ? 1 : 0, [".V.", "VMV", ".V."]);
      stamp(g, 11, f4 % 2 === 0 ? 0 : 1, [".Y.", "YMY", ".Y."]);
    } else {
      // Claude iconic thinking starburst ✻
      if (f4 % 2 === 0) {
        stamp(g, 7, 0, ["Y.Y.Y", ".YYY.", "Y.Y.Y"]);
      } else {
        stamp(g, 7, 0, ["..Y..", "YYYYY", "..Y.."]);
      }
    }
  } else if (state === "waiting") {
    // Both arms raised waving + jumping + bouncing red `!` badge above head
    raiseArms(g);
    stamp(g, 5, 8, EYES_WIDE);
    if (f4 === 1 || f4 === 3) g = shiftY(g, -1);

    const by = f4 % 2 === 0 ? 0 : 1;
    stamp(g, 7, by, [
      ".AA.",
      "AMMA",
      "AMMA",
      ".AA.",
      ".MM.",
    ]);
    if (f4 % 2 === 0) {
      stamp(g, 3, 2, ["Y"]);
      stamp(g, 14, 2, ["Y"]);
    }
  } else if (state === "done") {
    // Happy ^ ^ eyes + rosy cheeks + cheerful arms up on bounce + green checkmark
    stamp(g, 5, 8, EYES_HAPPY);
    if (f4 === 1) {
      raiseArms(g);
      g = shiftY(g, -1);
    }

    const sy = f4 % 2 === 0 ? 1 : 0;
    stamp(g, 7, sy, [
      "...S",
      "..S.",
      "S.S.",
      ".S..",
    ]);
    stamp(g, 3, 2 - sy, ["Y"]);
    stamp(g, 14, sy + 1, ["Y"]);
  } else if (state === "error") {
    // Dizzy x x eyes + blue sweatdrop + gentle shake + red X
    stamp(g, 5, 8, EYES_ERROR);
    if (f4 === 1) g = shiftX(g, -1);
    else if (f4 === 3) g = shiftX(g, 1);

    // Blue pixel sweatdrop beside head
    stamp(g, 14, f4 % 2 === 0 ? 4 : 5, [".E.", "EME", "EEE"]);
    // Red X above head
    stamp(g, 7, 1, [
      "A..A",
      ".AA.",
      "A..A",
    ]);
  } else {
    // Idle: peaceful sleepy - - eyes + gentle breathing + floating z Z
    stamp(g, 5, 8, EYES_SLEEP);
    if (f8 >= 4) g = shiftY(g, 1);

    if (f8 < 4) {
      stamp(g, 10, 1, [
        "EEE",
        "..E",
        ".E.",
        "EEE",
      ]);
    } else {
      stamp(g, 11, 0, [
        "EEE",
        "..E",
        ".E.",
        "EEE",
      ]);
      stamp(g, 7, 2, [
        "VV",
        ".V",
        "VV",
      ]);
    }
  }

  return g;
}

/**
 * Convert a 2D pixel grid into compact run-length merged SVG <rect> elements.
 */
export function gridToSvgRects(grid, offsetX, offsetY, scale = 3) {
  const parts = [];
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y];
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      if (ch === "." || !PALETTE[ch]) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < row.length && row[x + run] === ch) {
        run++;
      }
      const rx = offsetX + x * scale;
      const ry = offsetY + y * scale;
      const rw = run * scale;
      parts.push(
        `<rect x="${rx}" y="${ry}" width="${rw}" height="${scale}" fill="${PALETTE[ch]}"/>`
      );
      x += run;
    }
  }
  return `<g shape-rendering="crispEdges">${parts.join("")}</g>`;
}

/**
 * Render the animated Claude pixel pet SVG fragment (18x18 * 3 = 54x54px).
 */
export function renderMascotSvg({ state, toolCategory = null, frame = 0, x = 0, y = 3, scale = 3 }) {
  const grid = buildCharacterGrid(state, toolCategory, frame);
  return gridToSvgRects(grid, x, y, scale);
}

// 10x10 mini pixel icons for tools (rendered at scale=2 => 20x20px)
const TOOL_ICONS = {
  execute: [
    "..........",
    ".KKKKKKKK.",
    "KRRRRRRRRK",
    "KRYYRRRRRK",
    "KRRYYRRRRK",
    "KRYYRREEKK",
    "KRRRRRRRRK",
    ".KKKKKKKK.",
    "..........",
    "..........",
  ],
  edit: [
    "......KK..",
    ".....KYYK.",
    "....KYYYK.",
    "...KGGYK..",
    "..KGGGK...",
    ".KGGGK....",
    ".KWWK.....",
    ".KKK......",
    "..........",
    "..........",
  ],
  read: [
    ".KKKKKKKK.",
    "KBBWWWWBBK",
    "KBWMMMWWBK",
    "KBWggMWWBK",
    "KBWMMMWWBK",
    "KBWggMWWBK",
    "KBWWWWWWBK",
    ".KKKKKKKK.",
    "..........",
    "..........",
  ],
  search: [
    "..KKKK....",
    ".KMEEMK...",
    "KMEEEEMK..",
    "KMEEEEMK..",
    ".KMEEMK...",
    "..KKKKGK..",
    "......KGK.",
    ".......KGK",
    "........KK",
    "..........",
  ],
  web: [
    "..KKKKKK..",
    ".KEEMMEEK.",
    "KEEMMMMEEK",
    "KMMMMMMMMK",
    "KEEMMMMEEK",
    ".KEEMMEEK.",
    "..KKKKKK..",
    "..........",
    "..........",
    "..........",
  ],
  agent: [
    "...KKKK...",
    "..KVVVVK..",
    ".KVMMVVMK.",
    ".KVVVVVVK.",
    "..KVVVVK..",
    ".KVVGGVVK.",
    "KVVVVVVVVK",
    ".KKKKKKKK.",
    "..........",
    "..........",
  ],
  think: [
    "....YY....",
    "...YMMY...",
    ".Y.YMMY.Y.",
    "..YMMMMY..",
    "...YMMY...",
    "....YY....",
    "...GGGG...",
    "....GG....",
    "..........",
    "..........",
  ],
};

export function renderToolPixelIcon(category, x, y, scale = 2) {
  const raw = TOOL_ICONS[category] || TOOL_ICONS.think;
  const grid = raw.map((r) => r.split(""));
  return gridToSvgRects(grid, x, y, scale);
}
