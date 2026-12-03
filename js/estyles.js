// Windows and doors as seen in elevation, in their own frame: x across from the left edge,
// h up from the bottom (sill or floor), all in inches. Each line: { key, pts, weight, faint?, dash? }.
// Live elevations map these onto the projected opening; Library pieces draw them as they are.

export const WINDOW_STYLES = { fixed: 'Fixed', casement: 'Casement', dh: 'Double-hung', slider: 'Slider', awning: 'Awning' };
export const DOOR_STYLES = { flush: 'Flush', panel: 'Panel', glass: 'Glass', french: 'French pair', pair: 'Pair', bifold: 'Bifold', slider: 'Sliding glass' };

const FRAME = 2, MULLION = 2;

// Where a mullion sits along a length: inches from the start, or { n, k }: the k-th of n equal panes.
export function mullionAlong(m, len) {
  return typeof m === 'number' ? m : FRAME + m.k * ((len - 2 * FRAME - (m.n - 1) * MULLION) / m.n) + (m.k - 0.5) * MULLION;
}
// The parts of lo..hi between cuts (each cut half wide either side).
function spans(lo, hi, cuts, half) {
  const out = [];
  let a = lo;
  for (const c of [...cuts].sort((p, q) => p - q)) {
    if (c - half - a > 0.5) out.push([a, c - half]);
    a = Math.max(a, c + half);
  }
  if (hi - a > 0.5) out.push([a, hi]);
  return out;
}
const rect = (x0, h0, x1, h1) => [[x0, h0], [x0, h1], [x1, h1], [x1, h0], [x0, h0]];

// A window W wide and H tall: frame, the glass as panes between frame and mullions (mull: { v, h }),
// and the style's marks. Panes are tagged { pane: [u0, u1, v0, v1] } so a caller can add depth lines.
export function windowShape(style, W, H, mull = { v: [], h: [] }) {
  const out = [{ key: 'f', pts: rect(0, 0, W, H), weight: 'medium' }];
  const vc = (mull.v || []).map((m) => mullionAlong(m, W)), hc = (mull.h || []).map((m) => mullionAlong(m, H));
  if (style === 'dh') hc.push(H / 2);      // the two sashes meet halfway up
  if (style === 'slider') vc.push(W / 2);  // and halfway across
  const us = spans(FRAME, W - FRAME, vc, MULLION / 2), vs = spans(FRAME, H - FRAME, hc, MULLION / 2);
  us.forEach(([u0, u1], i) => vs.forEach(([v0, v1], j) => out.push({ key: `p${i},${j}`, pts: rect(u0, v0, u1, v1), weight: 'fine', pane: [u0, u1, v0, v1] })));
  // opening sashes: dashed lines meeting at the hinge side
  const g = [FRAME, W - FRAME, FRAME, H - FRAME];
  if (style === 'casement') out.push({ key: 'm', pts: [[g[1], g[3]], [g[0], (g[2] + g[3]) / 2], [g[1], g[2]]], weight: 'fine', dash: true });
  if (style === 'awning') out.push({ key: 'm', pts: [[g[0], g[2]], [(g[0] + g[1]) / 2, g[3]], [g[1], g[2]]], weight: 'fine', dash: true });
  return out;
}

const circle = (cx, cy, r) => { const pts = []; for (let i = 0; i <= 12; i++) { const t = (i / 12) * Math.PI * 2; pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); } return pts; };

// A door W wide and H tall (to its head): frame, leaf details and hardware. latchRight: the knob's side.
export function doorShape(style, W, H, latchRight = true) {
  const out = [{ key: 'f', pts: [[0, 0], [0, H], [W, H], [W, 0]], weight: 'medium' }];
  if (W > 8) out.push({ key: 'fi', pts: [[2, 0], [2, H - 2], [W - 2, H - 2], [W - 2, 0]], weight: 'fine' });
  const knob = (x) => { if (x > 3 && x < W - 3) out.push({ key: `k${Math.round(x)}`, pts: circle(x, 36, 1.25), weight: 'fine' }); };
  const kx = latchRight ? W - 5 : 5;
  if (style === 'panel') {
    out.push({ key: 'pl', pts: rect(7, 8, W - 7, 34), weight: 'fine' }, { key: 'pu', pts: rect(7, 42, W - 7, H - 9), weight: 'fine' });
    knob(kx);
  } else if (style === 'glass') {
    out.push({ key: 'g', pts: rect(7, 12, W - 7, H - 9), weight: 'fine' });
    knob(kx);
  } else if (style === 'french') {
    out.push({ key: 'c', pts: [[W / 2, 0], [W / 2, H - 2]], weight: 'fine' });
    out.push({ key: 'gl', pts: rect(7, 12, W / 2 - 5, H - 9), weight: 'fine' }, { key: 'gr', pts: rect(W / 2 + 5, 12, W - 7, H - 9), weight: 'fine' });
    knob(W / 2 - 4); knob(W / 2 + 4);
  } else if (style === 'pair') {
    out.push({ key: 'c', pts: [[W / 2, 0], [W / 2, H - 2]], weight: 'fine' });
    knob(W / 2 - 4); knob(W / 2 + 4);
  } else if (style === 'bifold') {
    const n = W > 36 ? 4 : 2; // panels
    for (let i = 1; i < n; i++) out.push({ key: `b${i}`, pts: [[(W * i) / n, 0], [(W * i) / n, H - 2]], weight: 'fine' });
    if (n === 4) { knob(W / 4 + 3); knob((3 * W) / 4 - 3); } else knob(W / 2 + (latchRight ? 3 : -3));
  } else if (style === 'slider') {
    out.push({ key: 'sl', pts: rect(2, 0, W / 2 + 1, H - 2), weight: 'fine' }, { key: 'sr', pts: rect(W / 2 - 1, 0, W - 2, H - 2), weight: 'fine' });
    out.push({ key: 'gl', pts: rect(6, 4, W / 2 - 3, H - 6), weight: 'fine' }, { key: 'gr', pts: rect(W / 2 + 3, 4, W - 6, H - 6), weight: 'fine' });
    out.push({ key: 'h', pts: [[W / 2 - 5, 30], [W / 2 - 5, 42]], weight: 'fine' });
  } else {
    knob(kx);
  }
  return out;
}
