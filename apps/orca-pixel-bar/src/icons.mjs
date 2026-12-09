/**
 * Crisp inline SVG vector icons for Orca Touch Bar (zero external assets).
 * Styled to match native macOS / tb-slotsd Touch Bar system keys.
 */

export function iconBack(cx, cy) {
  const x = cx - 11.5;
  const y = cy - 11.5;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.9583)" fill="none" stroke="#E5E7EB" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M15 18l-6-6 6-6"/>` +
    `</g>`
  );
}

export function iconSystem(cx, cy) {
  const x = cx - 11.5;
  const y = cy - 11.5;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.9583)" fill="none" stroke="#E5E7EB" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
    `<rect x="3" y="4" width="7" height="7" rx="1.5"/>` +
    `<rect x="14" y="4" width="7" height="7" rx="1.5"/>` +
    `<rect x="3" y="14" width="7" height="7" rx="1.5"/>` +
    `<rect x="14" y="14" width="7" height="7" rx="1.5"/>` +
    `</g>`
  );
}

export function iconExpand(cx, cy) {
  const x = cx - 11;
  const y = cy - 11;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.9167)" fill="none" stroke="#E5E7EB" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">` +
    `<polyline points="15 3 21 3 21 9"/>` +
    `<polyline points="9 21 3 21 3 15"/>` +
    `<line x1="21" y1="3" x2="14" y2="10"/>` +
    `<line x1="3" y1="21" x2="10" y2="14"/>` +
    `</g>`
  );
}

export function iconCollapse(cx, cy) {
  const x = cx - 11;
  const y = cy - 11;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.9167)" fill="none" stroke="#E5E7EB" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">` +
    `<polyline points="4 14 10 14 10 20"/>` +
    `<polyline points="20 10 14 10 14 4"/>` +
    `<line x1="14" y1="10" x2="21" y2="3"/>` +
    `<line x1="3" y1="21" x2="10" y2="14"/>` +
    `</g>`
  );
}

export function iconAlert(cx, cy, color = "#FF4554") {
  const x = cx - 7;
  const y = cy - 7;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.5833)" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">` +
    `<circle cx="12" cy="12" r="9"/>` +
    `<line x1="12" y1="7.8" x2="12" y2="12.5"/>` +
    `<circle cx="12" cy="16.2" r="1.2" fill="${color}" stroke="none"/>` +
    `</g>`
  );
}

export function iconCheck(cx, cy, color = "#34D399") {
  const x = cx - 6;
  const y = cy - 6;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.5)" fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">` +
    `<polyline points="20 6 9 17 4 12"/>` +
    `</g>`
  );
}

export function iconSpark(cx, cy, color = "#D8B4FE") {
  const x = cx - 6.5;
  const y = cy - 6.5;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.5417)" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/>` +
    `</g>`
  );
}

export function iconFocusOrca(cx, cy, color = "#60A5FA") {
  const x = cx - 11.5;
  const y = cy - 11.5;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.9583)" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M15 3h6v6"/>` +
    `<path d="M10 14L21 3"/>` +
    `<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>` +
    `</g>`
  );
}

export function iconFolder(cx, cy, color = "#F59E0B") {
  const x = cx - 8;
  const y = cy - 8;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.6667)" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>` +
    `</g>`
  );
}

export function iconChevronRight(cx, cy, color = "#8E94AA") {
  const x = cx - 6.5;
  const y = cy - 6.5;
  return (
    `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(0.5417)" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M9 18l6-6-6-6"/>` +
    `</g>`
  );
}
