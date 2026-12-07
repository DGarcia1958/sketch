// Stage 4: export and print to scale.
// A page is laid out in inches: a margin, the drawing window, and an optional
// title block strip along the bottom. The drawing is rendered into the window at
// the chosen architectural scale (or fitted), then saved as PNG or PDF, or printed.
import { COLORS, drawGrid, drawElements, LINE_WEIGHTS } from './render.js';
import { strokeText, measureText } from './font.js';
import { drawPiece } from './furniture.js';

export const PAPERS = {
  letter: { name: 'Letter', w: 11, h: 8.5 },
  tabloid: { name: 'Tabloid', w: 17, h: 11 },
  archC: { name: '18×24', w: 24, h: 18 },
  archD: { name: '24×36', w: 36, h: 24 },
};
// world inches per paper inch
export const SCALES = {
  '1/8': { R: 96, label: '1/8" = 1\'-0"' },
  '3/16': { R: 64, label: '3/16" = 1\'-0"' },
  '1/4': { R: 48, label: '1/4" = 1\'-0"' },
  '3/8': { R: 32, label: '3/8" = 1\'-0"' },
  '1/2': { R: 24, label: '1/2" = 1\'-0"' },
  '3/4': { R: 16, label: '3/4" = 1\'-0"' },
  '1': { R: 12, label: '1" = 1\'-0"' },
  '1-1/2': { R: 8, label: '1-1/2" = 1\'-0"' },
  '3': { R: 4, label: '3" = 1\'-0"' },
  fit: { R: null, label: 'Not to scale' },
};
// Scales a view on a sheet can use (a detail beside the plan, say), with short names for buttons.
export const VIEW_SCALES = [['1/8', '⅛"'], ['1/4', '¼"'], ['3/8', '⅜"'], ['1/2', '½"'], ['3/4', '¾"'], ['1', '1"'], ['1-1/2', '1½"'], ['3', '3"']];
// A view's box on the paper (inches from the page's top-left): its area of the drawing at its scale.
export function viewBox(v) {
  const R = (SCALES[v.scale] || SCALES['1']).R;
  return { x: v.x, y: v.y, w: (v.src.x1 - v.src.x0) / R, h: (v.src.y1 - v.src.y0) / R, R };
}
// How heavy lines print: finer pens at smaller scales (1/4" = 1'-0" is the reference), times the
// Light / Normal / Bold choice.
export const LINE_CHOICE = { light: 0.7, normal: 1, bold: 1.35 };
export function lineFactor(R, choice) {
  return Math.max(0.5, Math.min(1.3, Math.sqrt(48 / R))) * (LINE_CHOICE[choice] || 1);
}
const MARGIN = 0.5, TITLE_H = 0.9, TITLE_W = 1.0; // title block: strip height (top/bottom) or width (left/right)

// Page geometry: paper size, the drawing window on the paper, and the matching
// window in the drawing (world inches), centred on c.
export function pageLayout(opts, bounds) {
  const P = PAPERS[opts.paper] || PAPERS.tabloid;
  const land = opts.orient !== 'portrait';
  const pw = land ? P.w : P.h, ph = land ? P.h : P.w;
  // the title block takes a strip along one edge of the sheet; the drawing window gets the rest
  const pos = opts.title ? (opts.titlePos === 'right' ? 'right' : 'bottom') : null; // bottom or right
  const th = pos === 'top' || pos === 'bottom' ? TITLE_H : 0, tw = pos === 'left' || pos === 'right' ? TITLE_W : 0;
  const inner = { x: MARGIN, y: MARGIN, w: pw - 2 * MARGIN, h: ph - 2 * MARGIN };
  const win = { x: inner.x + (pos === 'left' ? tw : 0), y: inner.y + (pos === 'top' ? th : 0), w: inner.w - tw, h: inner.h - th };
  const tb = !pos ? null
    : pos === 'bottom' ? { x: inner.x, y: inner.y + inner.h - th, w: inner.w, h: th }
    : pos === 'top' ? { x: inner.x, y: inner.y, w: inner.w, h: th }
    : pos === 'right' ? { x: inner.x + inner.w - tw, y: inner.y, w: tw, h: inner.h }
    : { x: inner.x, y: inner.y, w: tw, h: inner.h };
  let R = (SCALES[opts.scale] || SCALES['1/4']).R;
  let c = opts.c;
  if (!R) {
    // fit: the whole drawing, with a little air round it
    const bw = bounds ? bounds.x1 - bounds.x0 : 120, bh = bounds ? bounds.y1 - bounds.y0 : 120;
    R = Math.max(bw / (win.w * 0.92), bh / (win.h * 0.92), 1);
    c = null;
  }
  if (!c) c = bounds ? [(bounds.x0 + bounds.x1) / 2, (bounds.y0 + bounds.y1) / 2] : [0, 0];
  const fw = win.w * R, fh = win.h * R;
  return { pw, ph, win, R, th, tb, pos, frame: { x0: c[0] - fw / 2, y0: c[1] - fh / 2, x1: c[0] + fw / 2, y1: c[1] + fh / 2 }, c };
}

// Resolution: as sharp as possible while keeping the page canvas small enough
// for an iPad to handle (Safari limits canvas size).
export function pageDpi(L, max = 200) {
  return Math.max(72, Math.min(max, Math.floor(Math.sqrt(9.5e6 / (L.pw * L.ph)))));
}

export const WHITE = {
  bg: '#ffffff', inkCad: '#111111', inkPencil: 'rgba(25,25,25,0.95)',
  gridMinor: 'rgba(40,90,170,0.10)', gridMajor: 'rgba(40,90,170,0.28)',
};

// Renders the page to a new canvas.
// opts: { paper, orient, scale, style:'blueprint'|'white', grid, title, c, name, draw:{style, joints, overshootPx}, spacing }
export function renderPage(elements, opts, bounds) {
  const L = pageLayout(opts, bounds);
  const dpi = opts.dpi || pageDpi(L);
  const m = dpi / 96; // print pixels per screen (CSS) pixel, so line weights look as on screen
  const wf = lineFactor(L.R, opts.lines); // ...then finer or heavier for the scale and the Lines choice
  const cv = document.createElement('canvas');
  cv.width = Math.round(L.pw * dpi); cv.height = Math.round(L.ph * dpi);
  const ctx = cv.getContext('2d');
  const white = opts.style === 'white';
  const saved = { ...COLORS };
  if (white) Object.assign(COLORS, WHITE);
  try {
    // 'panel': a blueprint drawing window on a white sheet with a white title block
    ctx.fillStyle = opts.style === 'panel' ? '#ffffff' : COLORS.bg; ctx.fillRect(0, 0, cv.width, cv.height);
    if (opts.style === 'panel') { ctx.fillStyle = COLORS.bg; ctx.fillRect(L.win.x * dpi, L.win.y * dpi, L.win.w * dpi, L.win.h * dpi); }
    // drawing window
    const s = dpi / L.R; // print pixels per world inch
    const ox = L.win.x * dpi - L.frame.x0 * s, oy = L.win.y * dpi - L.frame.y0 * s;
    ctx.save();
    ctx.beginPath(); ctx.rect(L.win.x * dpi, L.win.y * dpi, L.win.w * dpi, L.win.h * dpi); ctx.clip();
    ctx.setTransform(s, 0, 0, s, ox, oy);
    if (opts.noMain) { /* a sheet of views only: no window onto the drawing */ } else if (opts.grid) {
      drawGrid(ctx, { scale: s, ox, oy }, cv.width, cv.height, { ox: 0, oy: 0, angle: 0 }, opts.spacing || 12,
        { minor: COLORS.gridMinor, major: COLORS.gridMajor, lw: m });
    }
    // Dimension text, arrowheads and gaps are sized to the drawing (like notes), as they
    // would look on a 1/4" = 1'-0" sheet; line weights stay as on screen.
    if (!opts.noMain) drawElements(ctx, elements, { scale: s / (m * wf), annoScale: (dpi / 48) / m, style: opts.draw.style, joints: opts.draw.joints, overshootPx: opts.draw.overshootPx, wallWeight: opts.draw.wallWeight, hideSpots: opts.draw.hideSpots, hideContours: opts.draw.hideContours, hideSlopes: opts.draw.hideSlopes, roofView: opts.roofView || 'outline' });
    ctx.restore();
    // views: other areas of the drawing, each at its own scale, in boxes on the sheet
    for (const v of opts.views || []) {
      const b = viewBox(v), sv = dpi / b.R, wv = lineFactor(b.R, opts.lines);
      ctx.save();
      ctx.beginPath(); ctx.rect(b.x * dpi, b.y * dpi, b.w * dpi, b.h * dpi);
      ctx.fillStyle = COLORS.bg; ctx.fill(); ctx.clip();
      ctx.setTransform(sv, 0, 0, sv, b.x * dpi - v.src.x0 * sv, b.y * dpi - v.src.y0 * sv);
      // (dimensions print the same size as on the rest of the sheet)
      drawElements(ctx, v.northArrow ? withoutNorth(elements) : elements, { scale: sv / (m * wv), annoScale: ((dpi / 48) / m) * (L.R / b.R), style: opts.draw.style, joints: opts.draw.joints, overshootPx: opts.draw.overshootPx, wallWeight: opts.draw.wallWeight, hideSpots: opts.draw.hideSpots, hideContours: opts.draw.hideContours, hideSlopes: opts.draw.hideSlopes, roofView: opts.roofView || 'outline' });
      ctx.restore();
    }
    // border and title block, in inches
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
    drawPageDecor(ctx, L, opts);
  } finally {
    Object.assign(COLORS, saved);
  }
  return { canvas: cv, layout: L, dpi };
}

// (a view whose title carries the north arrow leaves out the one placed on the drawing)
export const withoutNorth = (els) => els.filter((e) => !(e.type === 'furn' && e.kind === 'north'));

// The page border and title block, drawn in paper inches (origin at the page's top-left).
export function drawPageDecor(ctx, L, opts) {
  const ink = opts.style === 'blueprint' ? 'rgba(255,255,255,0.92)' : '#111111';
  ctx.save();
  ctx.strokeStyle = ink; ctx.fillStyle = ink;
  ctx.lineWidth = 0.02;
  ctx.strokeRect(MARGIN, MARGIN, L.pw - 2 * MARGIN, L.ph - 2 * MARGIN);
  if (opts.title) titleBlock(ctx, L, opts, ink);
  // detail bubbles over the plan (in the drawing window, so they read on its colour)
  const wink = opts.style === 'white' ? '#111111' : 'rgba(255,255,255,0.92)';
  const wbg = opts.style === 'white' ? '#ffffff' : COLORS.bg;
  for (const H of calloutHosts(L, opts)) for (const c of opts.callouts || []) if (c.id !== H.id && c.R < H.R) callout(ctx, L, H, opts, c, wink, wbg);
  ctx.strokeStyle = ink; ctx.fillStyle = ink;
  for (const v of opts.views || []) if (v.title) viewTitle(ctx, v, L, opts);
  ctx.restore();
}

function text(ctx, str, x, y, h, bold, align = 'left') {
  const w = measureText(str, h).w;
  ctx.save();
  ctx.translate(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x, y);
  strokeText(ctx, str, { h, bold });
  ctx.restore();
  return w;
}

// Under a view: its title, in the style of the plan's own: an 18" note as it prints at
// 1/8" = 1'-0", a Heavy line under it, then its scale and a scale bar. It sits just under the
// view unless dragged elsewhere (tdx, tdy: paper inches from there).
export const VIEW_TITLE_H = 0.6;
const VIEW_NICE_FT = [1, 2, 4, 5, 8, 10, 16, 20, 25, 32, 40, 50, 64, 80, 100, 160, 200];
const VT = { th: 18 / 96, gap: 0.12, rule: 11 / 96, bar: 9 / 96, lh: 0.07, bh: 0.045, nh: 0.055 };
const VC = { r: 0.21, nh: 0.18, gap: 0.1 }; // the detail number's circle, left of the title
const NA = { d: 0.42, gap: 0.14 }; // the north arrow, left of that
function viewTitleParts(v) {
  const b = viewBox(v), t = v.title.toUpperCase();
  const label = `SCALE: ${SCALES[v.scale].label}`;
  const ft = VIEW_NICE_FT.find((f) => (f * 12) / b.R >= 0.9) || 200, L = (ft * 12) / b.R;
  const tw = measureText(t, VT.th).w, bx = measureText(label, VT.lh).w + 0.12;
  return { b, t, label, ft, L, tw, bx };
}
// where a view's title sits on the paper, and its size
export function viewTitleBox(v) {
  const q = viewTitleParts(v);
  const x = q.b.x + (v.tdx || 0), y = q.b.y + q.b.h + VT.gap + (v.tdy || 0);
  const na = v.northArrow ? NA.d + NA.gap : 0; // (room for the north arrow)
  const ci = na + (v.num && v.circle ? 2 * VC.r + VC.gap : 0); // (and for the circle)
  return { na, x, y, w: ci + Math.max(q.tw, q.bx + q.L + 0.05), h: VT.th + VT.rule + VT.bar + VT.bh + VT.nh * 1.6, ci };
}
function viewTitle(ctx, v, L, opts) {
  const q = viewTitleParts(v), tb = viewTitleBox(v), y = tb.y, x = tb.x + tb.ci;
  // the detail number in a circle, to the left, centred up and down on the title
  // the north arrow (as the Library's, turned to north), centred up and down on the title
  if (v.northArrow) {
    const k = NA.d / 30; // (the Library's is 30" across)
    ctx.save();
    ctx.translate(tb.x + NA.d / 2, y + tb.h / 2 + 0.05); ctx.rotate(((opts.north || 0) * Math.PI) / 180); ctx.scale(k, k);
    ctx.lineWidth = ((LINE_WEIGHTS.medium / 96) * lineFactor(L.R, opts.lines)) / k; ctx.lineJoin = 'round';
    drawPiece(ctx, 'north', 30, 30);
    ctx.restore();
  }
  if (v.num && v.circle) {
    const cx = tb.x + tb.na + VC.r, cy = y + tb.h / 2;
    ctx.lineWidth = (LINE_WEIGHTS.medium / 96) * lineFactor(L.R, opts.lines);
    ctx.beginPath(); ctx.arc(cx, cy, VC.r, 0, Math.PI * 2); ctx.stroke();
    text(ctx, String(v.num), cx, cy - VC.nh / 2, VC.nh, true, 'center');
  }
  text(ctx, q.t, x, y, VT.th, false);
  // the rule: a Heavy line, as it prints at this sheet's scale and Lines choice
  ctx.lineWidth = (LINE_WEIGHTS.heavy / 96) * lineFactor(L.R, opts.lines); ctx.lineCap = 'butt';
  const ry = y + VT.th + VT.rule;
  ctx.beginPath(); ctx.moveTo(x, ry); ctx.lineTo(x + Math.max(q.tw, q.bx + q.L), ry); ctx.stroke();
  // the scale, in words, then the bar (sizes as the scale bar's, on paper)
  const by = ry + VT.bar, bx = x + q.bx;
  text(ctx, q.label, x, by + VT.bh / 2 - VT.lh / 2, VT.lh, false);
  ctx.lineWidth = 0.008;
  for (let k = 0; k < 4; k++) {
    ctx.beginPath(); ctx.rect(bx + (q.L * k) / 4, by, q.L / 4, VT.bh);
    if (k % 2 === 0) ctx.fill();
    ctx.stroke();
  }
  for (const [s2, at] of [['0', bx], [`${q.ft / 2}'`, bx + q.L / 2], [`${q.ft}'`, bx + q.L]]) text(ctx, s2, at, by + VT.bh + VT.nh * 0.4, VT.nh, false, 'center');
}

// A detail bubble: a light dashed outline with round corners around the area a view enlarges,
// on the plan, with a tag: a circle split across, the detail number above and the sheet it is
// on below. The tag sits off the bubble's top-right corner unless dragged (tagd: paper inches).
export const TAG_OFF = [0.35, -0.3];
const TAG = { r: 0.21, nh: 0.1, sh: 0.075, rad: 0.15, off: TAG_OFF };
// Where the drawing shows on a sheet at a smaller scale than a detail's (so it can carry the
// detail's bubble): the sheet's window, and each of its views. R: its scale; (wx0, wy0) in the
// drawing lands at (px, py) on the paper; clip: its box on the paper.
export function calloutHosts(L, opts) {
  const hs = opts.noMain ? [] : [{ id: null, R: L.R, wx0: L.frame.x0, wy0: L.frame.y0, px: L.win.x, py: L.win.y, clip: L.win }];
  for (const v of opts.views || []) { const b = viewBox(v); hs.push({ id: v.id, R: b.R, wx0: v.src.x0, wy0: v.src.y0, px: b.x, py: b.y, clip: { x: b.x, y: b.y, w: b.w, h: b.h } }); }
  return hs;
}
export function calloutGeom(H, c) {
  const P = (x, y) => [H.px + (x - H.wx0) / H.R, H.py + (y - H.wy0) / H.R];
  const [x0, y0] = P(c.src.x0, c.src.y0), [x1, y1] = P(c.src.x1, c.src.y1);
  const d = c.tagd || TAG.off;
  return { x0, y0, x1, y1, rad: Math.min(TAG.rad, (x1 - x0) / 2, (y1 - y0) / 2), tc: [x1 + d[0], y0 + d[1]], r: TAG.r };
}
function callout(ctx, L, H, opts, c, ink, bg) {
  const g = calloutGeom(H, c), C = H.clip, W = L.win;
  if (g.x1 < C.x || g.x0 > C.x + C.w || g.y1 < C.y || g.y0 > C.y + C.h) return; // (not in what this shows)
  const lf = lineFactor(L.R, opts.lines);
  ctx.save();
  ctx.strokeStyle = ink; ctx.fillStyle = ink; ctx.lineCap = 'butt';
  // the bubble (inside what shows it)
  ctx.save();
  ctx.beginPath(); ctx.rect(C.x, C.y, C.w, C.h); ctx.clip();
  ctx.lineWidth = (LINE_WEIGHTS.fine / 96) * lf; ctx.setLineDash([0.1, 0.06]);
  ctx.beginPath(); ctx.roundRect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0, g.rad); ctx.stroke();
  ctx.restore();
  // the leader and tag (anywhere in the drawing window)
  ctx.beginPath(); ctx.rect(W.x, W.y, W.w, W.h); ctx.clip();
  // the leader: from the nearest point of the bubble to the tag
  const [tx, ty] = g.tc, cl = (a, lo, hi) => Math.max(lo, Math.min(hi, a));
  const qx = cl(tx, g.x0 + g.rad, g.x1 - g.rad), qy = cl(ty, g.y0 + g.rad, g.y1 - g.rad);
  const dl = Math.hypot(tx - qx, ty - qy);
  if (dl > g.rad + g.r) {
    const ux = (tx - qx) / dl, uy = (ty - qy) / dl;
    ctx.beginPath(); ctx.moveTo(qx + ux * g.rad, qy + uy * g.rad); ctx.lineTo(tx - ux * g.r, ty - uy * g.r); ctx.stroke();
  }
  // the tag
  ctx.beginPath(); ctx.arc(tx, ty, g.r, 0, Math.PI * 2);
  ctx.fillStyle = bg; ctx.fill(); ctx.fillStyle = ink;
  ctx.lineWidth = (LINE_WEIGHTS.medium / 96) * lf; ctx.stroke();
  ctx.lineWidth = (LINE_WEIGHTS.fine / 96) * lf;
  ctx.beginPath(); ctx.moveTo(tx - g.r, ty); ctx.lineTo(tx + g.r, ty); ctx.stroke();
  text(ctx, String(c.num || ''), tx, ty - g.r / 2 - TAG.nh / 2 + 0.01, TAG.nh, false, 'center');
  text(ctx, String(c.sheetNo || '—'), tx, ty + g.r / 2 - TAG.sh / 2 - 0.01, TAG.sh, false, 'center');
  ctx.restore();
}

function titleBlock(ctx, L, opts, ink) {
  const T = L.tb;
  if (!T) return;
  // On the left or right the strip is laid out as at the bottom, turned to read from bottom to top.
  const vertical = L.pos === 'left' || L.pos === 'right';
  const len = vertical ? T.h : T.w, dep = vertical ? T.w : T.h;
  const sepTop = vertical ? L.pos === 'right' : L.pos === 'bottom'; // the edge that faces the drawing
  // on the side, the sheet number gets its own square box at the bottom corner, reading upright
  const nb = vertical && opts.sheetNo ? dep : 0;
  // and above it a box of the issue date and revision dates, also upright
  const dates = vertical && opts.dates ? opts.dates.slice(0, 5) : null;
  const DL = 0.17, db = dates ? 0.18 + (dates.length - 1) * DL + 0.08 : 0; // (lines of 0.08", 0.09" margins)
  ctx.save();
  if (vertical) { ctx.translate(T.x, T.y + T.h); ctx.rotate(-Math.PI / 2); } else ctx.translate(T.x, T.y);
  ctx.lineWidth = 0.02;
  ctx.beginPath(); const ys = sepTop ? 0 : dep; ctx.moveTo(0, ys); ctx.lineTo(len, ys); ctx.stroke();
  // the title (with the sheet number and date) takes the rest of the strip; each drawing on the
  // sheet carries its own scale (a scale bar placed with it), and north is shown on the plan itself
  const c0 = nb + db;
  ctx.lineWidth = 0.012;
  for (const at of [nb, c0]) if (at) { ctx.beginPath(); ctx.moveTo(at, 0); ctx.lineTo(at, dep); ctx.stroke(); }
  titleCell(ctx, c0, 0, len - c0, dep, { ...opts, ...(nb ? { sheetNo: null } : {}), ...(dates ? { noDate: true } : {}) });
  ctx.restore();
  if (nb) {
    const room = T.w - 2 * PAD;
    let nh = 0.4;
    nh = Math.min(nh, (nh * room) / Math.max(1e-6, measureText(opts.sheetNo, nh).w));
    text(ctx, opts.sheetNo, T.x + T.w / 2, T.y + T.h - nb / 2 - nh / 2, nh, true, 'center');
  }
  if (dates) {
    const x0 = T.x + PAD, x1 = T.x + T.w - PAD, top = T.y + T.h - nb - db + 0.09;
    dates.forEach((d, k) => {
      if (!d) return;
      const lab = k === 0 ? 'ISSUED' : `REV ${k}`, lh = 0.06, y = top + k * DL;
      const lw = text(ctx, lab, x0, y + 0.015, lh, false);
      const room = x1 - x0 - lw - 0.06, dt = d.toUpperCase();
      const h = Math.min(0.08, (0.08 * room) / Math.max(1e-6, measureText(dt, 0.08).w));
      text(ctx, dt, x1, y + (0.08 - h), h, false, 'right');
    });
  }
}

const PAD = 0.16;
// Title (its own size, shrunk if needed to fit its box) with the date under it.
function titleCell(ctx, x, y, w, h, opts) {
  // one or two lines, as typed for the sheet; the second smaller. Left-justified, and the whole
  // stack (with the date, when shown) centred across the box.
  const l1 = (opts.title_text || opts.title2 || opts.name || 'Untitled').toUpperCase(); // (a second line alone is the title)
  const l2 = opts.title_text && opts.title2 ? opts.title2.toUpperCase() : '';
  const SMALL = 0.6, GAP = 0.35, DH = 0.12, DGAP = 0.1; // (second line's size, gap between lines, the date)
  let room = w - 2 * PAD;
  // the sheet's number, large, at the right of the title box
  if (opts.sheetNo) {
    const nh = Math.min(0.34, h - 0.3), nw = measureText(opts.sheetNo, nh).w;
    text(ctx, opts.sheetNo, x + w - PAD - nw, y + (h - nh) / 2, nh, true);
    room -= nw + 0.2;
  }
  const fit = (t, hh) => (t ? (hh * room) / Math.max(1e-6, measureText(t, hh).w) : Infinity);
  const dateH = opts.noDate ? 0 : DGAP + DH;
  // first line: its chosen size, shrunk to fit the length and (with the rest of the stack) the width
  let th = Math.min(opts.titleH || 0.24, fit(l1, 1));
  const stack = (t) => t + (l2 ? t * GAP + t * SMALL : 0) + dateH;
  const avail = h - 0.2;
  if (stack(th) > avail) th = Math.max(0.05, (avail - dateH) / (1 + (l2 ? GAP + SMALL : 0)));
  const th2 = l2 ? Math.min(th * SMALL, fit(l2, 1)) : 0;
  const total = th + (l2 ? th * GAP + th2 : 0) + dateH;
  let ty = y + (h - total) / 2;
  text(ctx, l1, x + PAD, ty, th, true);
  ty += th;
  if (l2) { ty += th * GAP; text(ctx, l2, x + PAD, ty, th2, true); ty += th2; }
  if (opts.noDate) return; // (the dates box has them)
  const date = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase();
  text(ctx, date, x + PAD, ty + DGAP, DH, false);
}
// North arrow, turned to opts.north degrees (clockwise from straight up the page); the N stays upright.
function northArrow(ctx, nx, ny, r, opts) {
  const a = ((opts.north || 0) * Math.PI) / 180;
  ctx.lineWidth = 0.014;
  ctx.beginPath(); ctx.arc(nx, ny, r, 0, Math.PI * 2); ctx.stroke();
  ctx.save(); ctx.translate(nx, ny); ctx.rotate(a);
  ctx.beginPath(); ctx.moveTo(0, -r * 0.85); ctx.lineTo(r * 0.38, r * 0.6); ctx.lineTo(0, r * 0.32); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, -r * 0.85); ctx.lineTo(-r * 0.38, r * 0.6); ctx.lineTo(0, r * 0.32); ctx.closePath(); ctx.stroke();
  ctx.restore();
  const nr = r + 0.11;
  text(ctx, 'N', nx + Math.sin(a) * nr, ny - Math.cos(a) * nr - 0.055, 0.11, true, 'center');
}

// A page as a JPEG for a PDF: { jpg bytes, its pixel size, the paper size in inches }.
export async function pdfPage(canvas, wIn, hIn) {
  const jpg = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
  return { img: new Uint8Array(await jpg.arrayBuffer()), pxW: canvas.width, pxH: canvas.height, wIn, hIn };
}
// A PDF of one or more pages, each holding its page image at the paper's true size.
export function makePdfPages(pages) {
  const enc = new TextEncoder();
  const parts = [], offsets = [];
  let pos = 0;
  const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); pos += b.length; };
  const obj = (n, ...body) => { offsets[n] = pos; push(`${n} 0 obj\n`); body.forEach(push); push('\nendobj\n'); };
  push('%PDF-1.4\n');
  // objects: 1 catalog, 2 pages, then three per page (page, contents, image)
  const pageNo = (i) => 3 + i * 3;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageNo(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  pages.forEach((pg, i) => {
    const n = pageNo(i), W = +(pg.wIn * 72).toFixed(2), H = +(pg.hIn * 72).toFixed(2);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(n + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${pg.pxW} /Height ${pg.pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.img.length} >>\nstream\n`, pg.img, '\nendstream');
  });
  const count = 3 + pages.length * 3;
  const xref = pos;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
// A one-page PDF.
export async function makePdf(canvas, wIn, hIn) { return makePdfPages([await pdfPage(canvas, wIn, hIn)]); }
