// Element model helpers: wall centrelines, openings cut into walls,
// hit-testing, bounds and transforms.
//
// Element types (all in world inches):
//   line    { id, type:'line', pts, weight, sketch, arrowStart, arrowEnd }
//   wall    { id, type:'wall', pts, thick, just, sketch, fill }
//   opening { id, type:'opening', wallId, s0, s1, kind:'door'|'window'|'gap', flipH, flipS }
//             s0/s1 are distances along the wall's centreline.
//   fill    { id, type:'fill', seed:[x,y], pts, holes, color }
//   text    { id, type:'text', p:[x,y] top-left, text, h (cap height), bold, angle }
//   furn    { id, type:'furn', kind, name, p:[x,y] centre, w, d, angle }
//   area    { id, type:'area', pts (polygon), name, pinned }
//   dim     { id, type:'dim', a:[x,y], b:[x,y], off }  off = distance of the
//             dimension line from a→b, measured to the visual left of a→b.
import {
  add, sub, mul, dist, norm, leftNormal, offsetPolyline, closestOnPolyline, isClosed, polygonArea,
} from './geom.js';
import { measureText } from './font.js';
import { pieceOutline } from './furniture.js';

// The four corners of a text note, in world coordinates.
export function textCorners(el) {
  const m = measureText(el.text, el.h);
  const c = Math.cos(el.angle || 0), s = Math.sin(el.angle || 0);
  return [[0, 0], [m.w, 0], [m.w, m.h], [0, m.h]].map(([x, y]) => [el.p[0] + x * c - y * s, el.p[1] + x * s + y * c]);
}
export const areaSF = (el) => polygonArea(el.pts) / 144;

// ---------- wall centreline ----------
const centerCache = new WeakMap();
export function wallCenter(w) {
  let c = centerCache.get(w);
  if (!c) {
    const closed = isClosed(w.pts);
    // just: 'center' = stroke is the centreline; 'left'/'right' = wall body lies on
    // that side of the stroke (as seen in the direction it was drawn).
    const off = w.just === 'left' ? w.thick / 2 : w.just === 'right' ? -w.thick / 2 : 0;
    const pts = cleanEnds(w.pts, closed ? 0 : w.thick / 2);
    c = off === 0 ? pts.map((p) => [p[0], p[1]]) : offsetPolyline(pts, off, closed);
    centerCache.set(w, c);
  }
  return c;
}

// Drops duplicate points, and very short segments at the two ends that would
// otherwise twist the wall's end (its direction comes from the last segment).
function cleanEnds(src, minEnd) {
  const pts = [src[0]];
  for (let i = 1; i < src.length; i++) if (dist(src[i], pts[pts.length - 1]) > 0.05) pts.push(src[i]);
  if (pts.length < 2) return src;
  if (minEnd > 0) {
    while (pts.length > 2 && dist(pts[0], pts[1]) < minEnd) pts.splice(1, 1);
    while (pts.length > 2 && dist(pts[pts.length - 1], pts[pts.length - 2]) < minEnd) pts.splice(pts.length - 2, 1);
  }
  return pts;
}

// ---------- arc length ----------
export function cumLengths(pts) {
  const c = [0];
  for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + dist(pts[i - 1], pts[i]));
  return c;
}

// Point and unit direction at distance s along a polyline.
export function pointAt(pts, cum, s) {
  const L = cum[cum.length - 1];
  s = Math.max(0, Math.min(L, s));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  const seg = cum[i] - cum[i - 1] || 1;
  const t = (s - cum[i - 1]) / seg;
  const a = pts[i - 1], b = pts[i];
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir: norm(sub(b, a)) };
}

export function subPolyline(pts, cum, s0, s1) {
  const out = [pointAt(pts, cum, s0).p];
  for (let i = 0; i < pts.length; i++) if (cum[i] > s0 + 1e-6 && cum[i] < s1 - 1e-6) out.push([pts[i][0], pts[i][1]]);
  out.push(pointAt(pts, cum, s1).p);
  return out;
}

// Arc-length position of the point on the polyline closest to p.
export function arcPosition(pts, cum, p) {
  const c = closestOnPolyline(p, pts);
  return { s: cum[c.seg] + c.t * (cum[c.seg + 1] - cum[c.seg]), d: c.d, point: c.point };
}

// ---------- openings ----------
// A high window (clerestory, transom): its sill at or above this, well over the plan's cut. In plan
// the wall runs on solid through it and the window is drawn dashed; it may share its stretch of wall
// with a door or window below it.
export const HIGH_SILL = 80;
export const isHighOpening = (e) => e.type === 'opening' && e.kind === 'window' && (e.sill ?? 36) >= HIGH_SILL;
// The openings on each wall. In plan (the default) high windows don't cut the wall; all = true for
// every opening (the 3D model).
export function openingsByWall(elements, all = false) {
  const m = new Map();
  for (const e of elements) if (e.type === 'opening' && (all || !isHighOpening(e))) {
    if (!m.has(e.wallId)) m.set(e.wallId, []);
    m.get(e.wallId).push(e);
  }
  return m;
}

// Splits a wall's centreline into solid pieces around its openings.
// Each piece: { pts, closed, openEnd:[startIsOpening, endIsOpening] }
const pieceCache = new WeakMap();
export function wallPieces(w, openings) {
  const key = openings && openings.length ? openings : null;
  const cached = pieceCache.get(w);
  if (cached && cached.key === (key ? key.map((o) => `${o.s0},${o.s1}`).join('|') : '')) return cached.pieces;
  const center = wallCenter(w);
  const closed = isClosed(center);
  let pieces;
  if (!key) {
    pieces = [{ pts: center, closed, openEnd: [false, false] }];
  } else {
    const cum = cumLengths(center);
    const L = cum[cum.length - 1];
    const ranges = key.map((o) => [Math.max(0, Math.min(o.s0, o.s1)), Math.min(L, Math.max(o.s0, o.s1))])
      .filter(([a, b]) => b - a > 0.01).sort((a, b) => a[0] - b[0]);
    // merge overlaps
    const merged = [];
    for (const r of ranges) {
      if (merged.length && r[0] <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], r[1]);
      else merged.push([...r]);
    }
    pieces = [];
    if (!closed) {
      let s = 0;
      merged.forEach(([a, b], i) => {
        if (a - s > 0.01) pieces.push({ pts: subPolyline(center, cum, s, a), closed: false, openEnd: [i > 0, true] });
        s = b;
      });
      if (L - s > 0.01) pieces.push({ pts: subPolyline(center, cum, s, L), closed: false, openEnd: [merged.length > 0, false] });
    } else {
      // Walk around the loop using a doubled polyline.
      const loop = center.concat(center.slice(1));
      const cum2 = cumLengths(loop);
      for (let i = 0; i < merged.length; i++) {
        const start = merged[i][1];
        const end = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0] + L;
        if (end - start > 0.01) pieces.push({ pts: subPolyline(loop, cum2, start, end), closed: false, openEnd: [true, true] });
      }
    }
  }
  pieceCache.set(w, { key: key ? key.map((o) => `${o.s0},${o.s1}`).join('|') : '', pieces });
  return pieces;
}

// Geometry of an opening: jamb points on the centreline, wall direction and normal.
export function openingGeom(op, wall) {
  const center = wallCenter(wall);
  const cum = cumLengths(center);
  const a = pointAt(center, cum, Math.min(op.s0, op.s1));
  const b = pointAt(center, cum, Math.max(op.s0, op.s1));
  const dir = norm(sub(b.p, a.p));
  return {
    a: a.p, b: b.p, dir: len2(dir) ? dir : a.dir, n: leftNormal(len2(dir) ? dir : a.dir),
    width: Math.abs(op.s1 - op.s0), thick: wall.thick, center, cum,
  };
}
const len2 = (v) => v[0] * v[0] + v[1] * v[1] > 1e-12;

// Removes openings whose wall no longer exists or that fell off the wall.
export function cleanOrphans(elements) {
  const walls = new Map(elements.filter((e) => e.type === 'wall').map((w) => [w.id, w]));
  return elements.filter((e) => {
    if (e.type !== 'opening') return true;
    const w = walls.get(e.wallId);
    if (!w) return false;
    const cum = cumLengths(wallCenter(w));
    return Math.min(e.s0, e.s1) < cum[cum.length - 1] - 0.5;
  });
}

// ---------- hit testing ----------
export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

// Dimension geometry. A dimension measures between two or more points
// (el.pts, or the older el.a / el.b) along one direction: el.axis if it was
// squared to the grid or to the walls, otherwise first→last point. The
// dimension line sits el.off to the visual left of that direction, measured
// from the first point; every point gets a mark where its extension line
// meets the dimension line.
export const dimPoints = (el) => el.pts || [el.a, el.b];
export function dimGeom(el) {
  const pts = dimPoints(el);
  const first = pts[0], last = pts[pts.length - 1];
  const span = sub(last, first);
  let d;
  if (el.axis) {
    const sg = span[0] * el.axis[0] + span[1] * el.axis[1] >= 0 ? 1 : -1;
    d = [el.axis[0] * sg, el.axis[1] * sg];
  } else d = norm(span);
  const n = [d[1], -d[0]];
  const O = add(first, mul(n, el.off));
  const marks = pts.map((p) => {
    const t = (p[0] - first[0]) * d[0] + (p[1] - first[1]) * d[1];
    return { base: p, t, at: add(O, mul(d, t)) };
  }).sort((x, y) => x.t - y.t);
  const p1 = marks[0].at, p2 = marks[marks.length - 1].at;
  return { a: first, b: last, d, n, off: el.off, p1, p2, len: marks[marks.length - 1].t - marks[0].t, marks };
}

export function pointInFill(p, f) {
  return pointInPolygon(p, f.pts) && !(f.holes || []).some((h) => pointInPolygon(p, h));
}

// Distance from p to an element (0 = on/inside it).
// Live elevations are drawn from their plan by the app: elevHook.view(el) gives
// { lines: [{ key, pts, weight, faint }], texts: [note elements], wins } in sheet coordinates.
export const elevHook = { view: null, planBox: null };
// A reference plan (type 'planref': { d, O, ex, ey }) shows the plan turned so the side the elevation
// below it looks at faces down: plan point p sits at O + ex·(p·r) − ey·(p·d), r = [d1, −d0].
// elevHook.planBox(el): its outline on the sheet (set by the app, which knows the plan).
export function planRefMatrix(el) {
  const d = el.d, r = [d[1], -d[0]], ex = el.ex, ey = el.ey;
  // [a, b, c, dd, e, f] as for a canvas transform
  return [ex[0] * r[0] - ey[0] * d[0], ex[1] * r[0] - ey[1] * d[0], ex[0] * r[1] - ey[0] * d[1], ex[1] * r[1] - ey[1] * d[1], el.O[0], el.O[1]];
}
const planBox = (el) => (elevHook.planBox ? elevHook.planBox(el) : null);
// A scale bar reads the scale of the sheet it sits on: scaleHook.at(p) → { R (drawing inches per paper
// inch), label } (set by the app; with none, 1/4" = 1'-0").
export const scaleHook = { at: null };
const NICE_FT = [1, 2, 4, 5, 8, 10, 16, 20, 25, 32, 40, 50, 64, 80, 100, 160, 200];
// Its parts, in the drawing: its scale written first, then on the same line a bar about 1½" long on
// paper (in round feet). bx: where the bar starts; ty: the top of the writing.
export function scaleBarGeom(el) {
  const sc = (scaleHook.at && scaleHook.at(el.p)) || { R: 48, label: '1/4" = 1\'-0"' };
  // (kept small on the sheet: a bar of about an inch, with 1/16"-ish lettering)
  const R = sc.R, ft = NICE_FT.find((f) => (f * 12) / R >= 0.9) || NICE_FT[NICE_FT.length - 1];
  const L = ft * 12, bh = 0.045 * R, th = 0.07 * R, nh = 0.055 * R, label = `SCALE: ${sc.label}`;
  const bx = measureText(label, th).w + 0.12 * R, ty = bh / 2 - th / 2;
  return { R, ft, L, bh, th, nh, label, bx, ty, w: bx + L, y0: Math.min(0, ty), y1: bh + nh * 1.6 };
}
const elevView = (el) => (elevHook.view ? elevHook.view(el) : { lines: [], texts: [], wins: [] });

export function hitDistance(el, p, byId) {
  // a reference plan: anywhere inside its outline (it's picked and moved as a whole)
  if (el.type === 'planref') { const q = planBox(el); return q && pointInPolygon(p, q) ? 0 : q ? closestOnPolyline(p, [...q, q[0]]).d : Infinity; }
  if (el.type === 'elev') {
    const v = elevView(el);
    let d = Infinity;
    for (const l of v.lines) d = Math.min(d, closestOnPolyline(p, l.pts).d);
    for (const t of v.texts) { const q = textCorners(t); d = Math.min(d, pointInPolygon(p, q) ? 0 : closestOnPolyline(p, [...q, q[0]]).d); }
    return d;
  }
  if (el.type === 'wall') return Math.max(0, closestOnPolyline(p, wallCenter(el)).d - el.thick / 2);
  if (el.type === 'line') return closestOnPolyline(p, el.pts).d;
  if (el.type === 'opening') {
    const w = byId && byId.get(el.wallId);
    if (!w) return Infinity;
    const g = openingGeom(el, w);
    const d = closestOnPolyline(p, [g.a, g.b]).d;
    // Include the door swing area.
    if (el.kind === 'door') {
      // (the quarter circle the leaf sweeps: in front of the wall, between hinge and latch)
      // (a pair or bifold: half the width from each jamb)
      const two = el.dtype === 'pair' || (el.dtype === 'bifold' && g.width > 36);
      const ends = two ? [[g.a, g.b], [g.b, g.a]] : [el.flipH ? [g.b, g.a] : [g.a, g.b]];
      const r = two ? g.width / 2 : el.dtype === 'bifold' ? g.width * 0.7 : g.width;
      for (const [hinge, latch] of ends) {
        const along = (p[0] - hinge[0]) * (latch[0] - hinge[0]) + (p[1] - hinge[1]) * (latch[1] - hinge[1]);
        if (dist(p, hinge) <= r && sideOf(p, g, el) > 0 && along >= 0) return 0;
      }
    }
    return Math.max(0, d - g.thick / 2);
  }
  if (el.type === 'fill') return pointInFill(p, el) ? 0 : Infinity;
  if (el.type === 'dim') { const g = dimGeom(el); return closestOnPolyline(p, [g.p1, g.p2]).d; }
  if (el.type === 'text') { const q = textCorners(el); return pointInPolygon(p, q) ? 0 : closestOnPolyline(p, [...q, q[0]]).d; }
  if (el.type === 'furn') { const q = pieceOutline(el); return pointInPolygon(p, q) ? 0 : closestOnPolyline(p, [...q, q[0]]).d; }
  if (el.type === 'stair') { const q = stairGeom(el).outline; return pointInPolygon(p, q) ? 0 : closestOnPolyline(p, [...q, q[0]]).d; }
  if (el.type === 'area') return pointInPolygon(p, el.pts) ? 0 : closestOnPolyline(p, [...el.pts, el.pts[0]]).d;
  if (el.type === 'zone' || el.type === 'roof' || el.type === 'patio' || el.type === 'void') return closestOnPolyline(p, [...el.pts, el.pts[0]]).d; // (by its outline)
  if (el.type === 'contour') return closestOnPolyline(p, el.pts).d;
  if (el.type === 'scalebar') { const g = scaleBarGeom(el); return p[0] >= el.p[0] && p[0] <= el.p[0] + g.w && p[1] >= el.p[1] + g.y0 && p[1] <= el.p[1] + g.y1 ? 0 : Infinity; }
  if (el.type === 'flmark' && p[0] >= el.p[0] && p[0] <= el.p[0] + 50 && p[1] >= el.p[1] - 10 && p[1] <= el.p[1] + 4) return 0; // (its FF note)
  if (el.type === 'spot' && p[0] >= el.p[0] && p[0] <= el.p[0] + 48 && p[1] >= el.p[1] - 13 && p[1] <= el.p[1] - 3) return 0; // (its GR note)
  if (el.type === 'spot' || el.type === 'flmark') return Math.max(0, dist(p, el.p) - 6);
  return Infinity;
}
function sideOf(p, g, el) {
  const s = (p[0] - g.a[0]) * g.n[0] + (p[1] - g.a[1]) * g.n[1];
  return el.flipS ? -s : s;
}

// ---------- stairs ----------
// A straight stair: p is the middle of its bottom riser, angle the way it climbs, w its width.
// rise (floor to floor) is kept up to date by the app from the floor levels; the risers divide
// it evenly, as many as keep each one at or under maxRiser (or el.risers, when set).
export function stairGeom(el) {
  const rise = el.rise > 0 ? el.rise : 108, tread = el.tread > 0 ? el.tread : 10.5, maxR = el.maxRiser > 0 ? el.maxRiser : 7.5;
  const n = el.risers > 1 ? Math.round(el.risers) : Math.max(2, Math.ceil(rise / maxR - 1e-6));
  const rh = rise / n, treads = n - 1, run = treads * tread, hw = (el.w > 0 ? el.w : 36) / 2;
  const u = [Math.cos(el.angle || 0), Math.sin(el.angle || 0)], r = [-u[1], u[0]];
  const at = (s, x) => [el.p[0] + u[0] * s + r[0] * x, el.p[1] + u[1] * s + r[1] * x];
  const outline = [at(0, -hw), at(run, -hw), at(run, hw), at(0, hw)];
  // the break line: where it crosses the middle of the run (el.brk, or about 4' up), and how far it
  // slants (it runs from brk - sl on the left side to brk + sl on the right, going up)
  const brkAuto = Math.max(tread, Math.min(run - tread, (Math.floor(48 / rh) + 0.5) * tread));
  const brk = treads >= 2 ? Math.max(tread * 0.5, Math.min(run - tread * 0.5, el.brk > 0 ? el.brk : brkAuto)) : null;
  const sl = hw * 0.35 * (el.brkFlip ? -1 : 1); // (flipped: it slants the other way)
  // (the stair's underside, for walls under it: a slope about 10" below the nosings)
  const under = (s) => Math.max(0, rh + (s * rh) / tread - 10);
  // a plan point in the stair's own terms: s along the run, x across (left side negative)
  const local = (q) => { const d = [q[0] - el.p[0], q[1] - el.p[1]]; return [d[0] * u[0] + d[1] * u[1], d[0] * r[0] + d[1] * r[1]]; };
  return { rise, tread, n, rh, treads, run, hw, u, r, at, outline, brk, sl, under, local };
}
// Walls marked "Under stair" (they rise only to the stair's underside): the stair over plan point q,
// if any (beside it counts: a wall along its side, within its thickness and a little).
export function stairOver(w, stairs, q) {
  for (const st of stairs) {
    const g = stairGeom(st), [a, x] = g.local(q), pad = (w.thick || 6) / 2 + 2;
    if (a >= -0.5 && a <= g.run + 0.5 && Math.abs(x) <= g.hw + pad) return { st, g, s: a, x };
  }
  return null;
}
// the stair's own words: "15 risers @ 7.20", 14 treads @ 10½", run 12'-3""
export function stairSummary(el, fmt) {
  const g = stairGeom(el);
  return `${g.n} risers @ ${g.rh.toFixed(2)}", ${g.treads} treads @ ${fmt(g.tread)}, run ${fmt(g.run)}`;
}

// ---------- bounds & transforms ----------
export function elementBounds(el, byId) {
  let pts, pad = 0;
  if (el.type === 'elev') { const v = elevView(el); pts = [...v.lines.flatMap((l) => l.pts), ...v.texts.flatMap(textCorners)]; }
  if (el.type === 'planref') pts = planBox(el);
  if (el.type === 'wall') { pts = wallCenter(el); pad = el.thick / 2; }
  else if (el.type === 'line' || el.type === 'fill') pts = el.pts;
  else if (el.type === 'dim') { const g = dimGeom(el); pts = [...dimPoints(el), g.p1, g.p2]; }
  else if (el.type === 'text') pts = textCorners(el);
  else if (el.type === 'furn') pts = pieceOutline(el);
  else if (el.type === 'stair') pts = stairGeom(el).outline;
  else if (el.type === 'area' || el.type === 'zone' || el.type === 'patio' || el.type === 'void' || el.type === 'contour') pts = el.pts;
  else if (el.type === 'roof') { pts = el.pts; pad = (el.overhang || 0) + 2; }
  else if (el.type === 'spot') { pts = [el.p, [el.p[0] + 48, el.p[1] - 13]]; pad = 6; } // (and its note)
  else if (el.type === 'flmark') { pts = [el.p, [el.p[0] + 50, el.p[1] - 8]]; pad = 6; } // (and its note)
  else if (el.type === 'scalebar') { const g = scaleBarGeom(el); pts = [[el.p[0], el.p[1] + g.y0], [el.p[0] + g.w, el.p[1] + g.y1]]; }
  else if (el.type === 'opening') {
    const w = byId && byId.get(el.wallId);
    if (!w) return null;
    const g = openingGeom(el, w);
    pts = [g.a, g.b]; pad = el.kind === 'door' ? g.width : g.thick / 2;
  }
  if (!pts || !pts.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

export function unionBounds(list) {
  let b = null;
  for (const r of list) {
    if (!r) continue;
    b = b ? { x0: Math.min(b.x0, r.x0), y0: Math.min(b.y0, r.y0), x1: Math.max(b.x1, r.x1), y1: Math.max(b.y1, r.y1) } : { ...r };
  }
  return b;
}

// Whether a note reads upside down (or top to bottom): anything turned past a quarter turn.
// Notes read from the bottom of the sheet or from its right side (angles −90° to just under 90°).
export function textUpsideDown(el) {
  const a = Math.atan2(Math.sin(el.angle || 0), Math.cos(el.angle || 0)); // −π…π
  return a > Math.PI / 2 - 0.01 || a < -Math.PI / 2 - 0.01;
}
// The same note turned half a turn about its own middle, so it reads the right way up.
export function uprightText(el) {
  if (el.type !== 'text' || !textUpsideDown(el)) return el;
  const m = measureText(el.text || ' ', el.h), a = el.angle || 0;
  const c = [el.p[0] + (m.w / 2) * Math.cos(a) - (m.h / 2) * Math.sin(a), el.p[1] + (m.w / 2) * Math.sin(a) + (m.h / 2) * Math.cos(a)];
  const b = Math.atan2(Math.sin(a + Math.PI), Math.cos(a + Math.PI));
  return { ...el, angle: b, p: [c[0] - (m.w / 2) * Math.cos(b) + (m.h / 2) * Math.sin(b), c[1] - (m.w / 2) * Math.sin(b) - (m.h / 2) * Math.cos(b)] };
}

// Returns a copy of el with every point passed through f. Openings ride on their wall.
export function transformElement(el, f) {
  const mapPt = (p) => { const q = f(p); return p.length > 2 ? [q[0], q[1], p[2]] : q; };
  if (el.type === 'line' || el.type === 'wall') {
    // (a ground line's shading turns with it: its way down follows how the map turns a unit step)
    let earth = null;
    if (el.earth) { const o = f(el.pts[0]), q = f(add(el.pts[0], el.earth)), L = Math.hypot(q[0] - o[0], q[1] - o[1]) || 1; earth = [(q[0] - o[0]) / L, (q[1] - o[1]) / L]; }
    return { ...el, pts: el.pts.map(mapPt), ...(el.skel ? { skel: el.skel.map(mapPt) } : {}), ...(earth ? { earth } : {}) };
  }
  if (el.type === 'fill') return { ...el, pts: el.pts.map(mapPt), seed: f(el.seed), holes: (el.holes || []).map((h) => h.map(mapPt)) };
  if (el.type === 'text' || el.type === 'furn' || el.type === 'stair') {
    // position follows the point; rotation follows how the map turns a unit step
    const a0 = el.angle || 0;
    const p = f(el.p), q = f(add(el.p, [Math.cos(a0), Math.sin(a0)]));
    return { ...el, p, angle: Math.atan2(q[1] - p[1], q[0] - p[0]) };
  }
  if (el.type === 'patio') return { ...el, pts: el.pts.map(mapPt), ...(el.mark ? { mark: mapPt(el.mark) } : {}) };
  if (el.type === 'area' || el.type === 'zone' || el.type === 'void' || el.type === 'roof' || el.type === 'ceiling' || el.type === 'contour') return { ...el, pts: el.pts.map(mapPt) }; // (a roof's edges and low side, and a ceiling's low edge, are by side number: they go with their sides)
  if (el.type === 'scalebar') return { ...el, p: f(el.p) }; // (it stays level)
  if (el.type === 'spot' || el.type === 'flmark') return { ...el, p: f(el.p) };
  if (el.type === 'elev' || el.type === 'planref') {
    // its frame: where its origin sits, and which ways x and height run
    const O = f(el.O), X = f(add(el.O, el.ex)), Y = f(add(el.O, el.ey));
    return { ...el, O, ex: sub(X, O), ey: sub(Y, O) };
  }
  if (el.type === 'dim') {
    const pts = dimPoints(el);
    const out = el.pts ? { ...el, pts: pts.map(f) } : { ...el, a: f(el.a), b: f(el.b) };
    if (el.axis) out.axis = norm(sub(f(add(pts[0], el.axis)), f(pts[0])));
    return out;
  }
  return el;
}

export const translateFn = (dx, dy) => (p) => [p[0] + dx, p[1] + dy];
export const rotateFn = (cx, cy, ang) => {
  const c = Math.cos(ang), s = Math.sin(ang);
  return (p) => [cx + (p[0] - cx) * c - (p[1] - cy) * s, cy + (p[0] - cx) * s + (p[1] - cy) * c];
};

// Mirror a wall's side when it is flipped so its body stays on the same side.
export function mirrorFn(cx, horizontal) {
  return horizontal ? (p) => [2 * cx - p[0], p[1]] : (p) => [p[0], 2 * cx - p[1]];
}

export { add, sub, mul, dist, norm, leftNormal };
