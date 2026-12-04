// Turns raw pen strokes into clean geometry.
//  - "straight" mode: wobbly strokes become straight segments (snapped to grid,
//    0/45/90° and existing endpoints); genuinely curved parts stay as smooth curves.
//  - "sketch" mode: strokes are smoothed but keep their hand-drawn shape;
//    only the ends snap to existing work so walls still join.
import {
  add, sub, mul, dist, norm, len, rdp, rdpIndices, chaikin, closestOnSegment,
  closestOnPolyline, polylineLength, turnAt,
} from './geom.js';

// Tunable "feel" values (adjusted live from the Feel panel).
export const DEFAULT_FEEL = {
  snapPx: 16,      // snap radius on screen, px
  angleTol: 7,     // how close (°) a line must be to a snap angle
  angleStep: 45,   // snap angles: every 45° or every 15°
  cornerDeg: 50,   // how sharp a turn (°) counts as a corner rather than a curve
  straightPct: 6,  // how far (% of length) a stroke may wander and still become straight
  smoothing: 2,    // Sketch-mode smoothing passes (0 = raw)
  overshootPx: 4,  // length of overshoot ticks, px
  arcs: true,      // curved strokes snap to true arcs / circles when close enough
  waviness: 40,    // Sketch mode: % of your hand's wobble kept along the clean line
};
const F = (ctx) => ctx.feel || DEFAULT_FEEL;

// ctx: { scale, snapInc, grids:[{ox,oy,angle}], walls:[{center,thick}], lines:[pts], endpoints:[[x,y]], tool }
export function snapPoint(p, ctx, { grid = true, allowPaths = true, exclude = null } = {}) {
  const R = F(ctx).snapPx / ctx.scale;
  // 1. Existing endpoints
  let best = null;
  for (const e of ctx.endpoints) {
    if (e === exclude) continue;
    const d = dist(p, e);
    if (d < R && (!best || d < best.d)) best = { point: [e[0], e[1]], d, kind: 'endpoint', ref: e };
  }
  if (best) return best;
  // 1. ... and the middles of straight runs
  for (const e of ctx.midpoints || []) {
    const d = dist(p, e);
    if (d < R && (!best || d < best.d)) best = { point: [e[0], e[1]], d, kind: 'endpoint', ref: e, mid: true };
  }
  if (best) return best;
  // 1a. Lines: visible wall corners (face corners, where walls meet, jambs).
  if (ctx.faceCorners) {
    for (const e of ctx.faceCorners) {
      const d = dist(p, e);
      if (d < R * 1.25 && (!best || d < best.d)) best = { point: [e[0], e[1]], d, kind: 'endpoint', ref: e };
    }
    if (best) return best;
  }
  // 1b. Anywhere on the end of a wall counts as its end (not only the centre point).
  if (!ctx.faceCorners && !ctx.faceDraw) for (const w of ctx.walls) {
    if (!w.ends) continue;
    [w.center[0], w.center[w.center.length - 1]].forEach((E, k) => {
      const d = dist(p, E);
      // (reaches a square corner's outer point, too)
      if (d <= (w.thick / 2) * Math.SQRT2 + R * 0.75 && (!best || d < best.d)) best = { point: [E[0], E[1]], d, kind: 'endpoint', ref: w.ends[k] };
    });
  }
  if (best) return best;
  if (allowPaths) {
    // 2. Onto another wall's centreline (when drawing walls) or onto a line
    if (ctx.tool === 'wall' && !ctx.faceDraw) {
      for (const w of ctx.walls) {
        const c = closestOnPolyline(p, w.center);
        if (c.d < w.thick / 2 + R && (!best || c.d < best.d)) best = { point: c.point, d: c.d, kind: 'wall', path: w.center };
      }
    } else {
      for (const l of [...ctx.lines, ...(ctx.faces || [])]) {
        const c = closestOnPolyline(p, l);
        if (c.d < R && (!best || c.d < best.d)) best = { point: c.point, d: c.d, kind: 'line', path: l };
      }
    }
    if (best) {
      // Slide along the wall/line to the nearest snap increment, so a partition
      // meeting a wall lands on a round dimension.
      if (grid && ctx.snapInc > 0) {
        const g = snapToGrid(p, ctx.grids[0], ctx.snapInc);
        const c2 = closestOnPolyline(g, best.path);
        if (dist(c2.point, best.point) < ctx.snapInc * 0.75) best.point = c2.point;
      }
      return best;
    }
  }
  // 3. Grid increments (base grid and any rotated grid)
  if (grid && ctx.snapInc > 0) {
    for (const g of ctx.grids) {
      const q = snapToGrid(p, g, ctx.snapInc);
      const d = dist(p, q);
      if (!best || d < best.d) best = { point: q, d, kind: 'grid' };
    }
    if (best) return best;
  }
  return { point: [p[0], p[1]], d: 0, kind: 'none' };
}

function snapToGrid(p, g, inc) {
  const c = Math.cos(g.angle), s = Math.sin(g.angle);
  const dx = p[0] - g.ox, dy = p[1] - g.oy;
  let u = dx * c + dy * s, v = -dx * s + dy * c;
  u = Math.round(u / inc) * inc;
  v = Math.round(v / inc) * inc;
  return [g.ox + u * c - v * s, g.oy + u * s + v * c];
}

function snapAngle(dir, ctx) {
  const a = Math.atan2(dir[1], dir[0]);
  const tol = (F(ctx).angleTol * Math.PI) / 180;
  const step = F(ctx).angleStep;
  if (!step || !tol) return null; // angle snapping turned off
  let best = null;
  for (const g of ctx.angleGrids || ctx.grids) {
    for (let k = 0; k < 360 / step; k++) {
      const cand = g.angle + (k * step * Math.PI) / 180;
      let diff = Math.atan2(Math.sin(a - cand), Math.cos(a - cand));
      if (Math.abs(diff) < tol && (!best || Math.abs(diff) < best.diff)) best = { angle: cand, diff: Math.abs(diff) };
    }
  }
  return best ? [Math.cos(best.angle), Math.sin(best.angle)] : null;
}

// Moves a curve so its start lands on newStart and end on newEnd, fading the shift along its length.
function reshape(pts, newStart, newEnd) {
  const ds = sub(newStart, pts[0]);
  const de = sub(newEnd, pts[pts.length - 1]);
  const L = polylineLength(pts) || 1;
  let acc = 0;
  return pts.map((p, i) => {
    if (i > 0) acc += dist(pts[i - 1], p);
    const t = acc / L;
    const q = add(p, add(mul(ds, 1 - t), mul(de, t)));
    if (p.length > 2) q.push(p[2]);
    return q;
  });
}

function closeIfNear(out, ctx) {
  const R = F(ctx).snapPx / ctx.scale;
  if (out.length > 3 && dist(out[0], out[out.length - 1]) < R) {
    const s = out[0];
    out[out.length - 1] = s.length > 2 ? [s[0], s[1], out[out.length - 1][2]] : [s[0], s[1]];
    return true;
  }
  return false;
}

export function interpretStroke(raw, mode, ctx) {
  if (raw.length < 2) return null;
  const px = 1 / ctx.scale;
  if (polylineLength(raw) < 6 * px) return null; // a tap, not a stroke
  {
    // Trim touch-down / lift-off flicks, but where the Pencil touched down (or lifted)
    // right on something to snap to, the stroke still starts (ends) there.
    const t = trimHooks(raw, px, ctx);
    if (t !== raw && t.length >= 2) {
      const on = (p) => snapPoint(p, ctx, { grid: false }).kind !== 'none';
      if (t[0] !== raw[0] && on(raw[0])) t[0] = raw[0];
      if (t[t.length - 1] !== raw[raw.length - 1] && on(raw[raw.length - 1])) t[t.length - 1] = raw[raw.length - 1];
    }
    raw = t;
  }
  // If the stroke ENDS by running into the end of a wall/line (and not the
  // start), work on it backwards so it continues smoothly out of that end.
  let reversed = false;
  // A clear closed loop (circle, oval) is a free-standing shape, whatever it starts near.
  const loopShape = isLoop(raw, F(ctx).snapPx / ctx.scale) && (fitsRound(raw, ctx));
  if (loopShape) ctx = { ...ctx, endDirs: null };
  else if (!continuesFrom(raw, ctx) && continuesFrom(raw.slice().reverse(), ctx)) { raw = raw.slice().reverse(); reversed = true; }
  const res = mode === 'curve' ? interpretCurve(raw, ctx) : mode === 'sketch' ? interpretSketch(raw, ctx) : interpretStraight(raw, ctx, 0, mode === 'strict');
  if (res && reversed) { res.pts.reverse(); if (res.skel) res.skel.reverse(); res.reversed = true; }
  return res;
}

// Would this loop make a clean circle or oval? (No snapping, just the shape test.)
function fitsRound(raw, ctx) {
  const free = { ...ctx, endDirs: null, snapInc: 0 };
  return !!(tryCircle(raw, free, false) || tryEllipse(raw, free, false));
}

// Does this stroke start at an existing end and head out roughly in line with it?
function continuesFrom(raw, ctx) {
  if (!ctx.endDirs) return null;
  const snap = snapPoint(raw[0], ctx, { grid: false });
  const dir = snap.kind === 'endpoint' ? ctx.endDirs.get(snap.ref) : null;
  if (!dir) return null;
  const px = 1 / ctx.scale;
  let k = 1, acc = 0;
  while (k < raw.length - 1 && acc < 15 * px) { acc += dist(raw[k - 1], raw[k]); k++; }
  const u0 = norm(sub(raw[k], raw[0]));
  return u0[0] * dir[0] + u0[1] * dir[1] >= Math.cos((35 * Math.PI) / 180) ? dir : null;
}

// Removes the little flick that often happens as the Pencil touches down or
// lifts off: in the last few pixels the stroke veers off its own direction.
function trimHooks(raw, px, ctx) {
  const total = polylineLength(raw);
  if (total < 40 * px) return raw;
  const tail = Math.min(18 * px, total * 0.2);
  const trimEnd = (pts) => {
    const n = pts.length;
    const back = new Array(n).fill(0); // arc length from each point to the end
    for (let i = n - 2; i >= 0; i--) back[i] = back[i + 1] + dist(pts[i], pts[i + 1]);
    const idxAt = (d) => { let i = n - 1; while (i > 0 && back[i] < d) i--; return i; };
    // Main direction from a stretch well before the tail.
    const i0 = idxAt(tail + 8 * px);
    const a2 = pts[idxAt(tail + 30 * px)], a = pts[i0];
    const dir = norm(sub(a, a2));
    if (!dir[0] && !dir[1]) return pts;
    const dev = (p) => Math.abs((p[0] - a[0]) * dir[1] - (p[1] - a[1]) * dir[0]);
    if (dev(pts[n - 1]) < 4 * px) return pts; // no hook
    // If the stroke is already bending steadily before the tail, it's a curve.
    const c0 = pts[idxAt(tail + 50 * px)], c1 = pts[idxAt(tail)];
    const cd = norm(sub(c1, c0));
    if (cd[0] || cd[1]) {
      let sum = 0, cnt = 0;
      for (let i = idxAt(tail + 50 * px); i <= idxAt(tail); i++) {
        sum += (pts[i][0] - c0[0]) * cd[1] - (pts[i][1] - c0[1]) * cd[0]; cnt++;
      }
      if (cnt > 2 && Math.abs(sum / cnt) > 1.2 * px) return pts;
    }
    // Where does the stroke first leave its straight run?
    let s = -1;
    for (let i = i0; i < n; i++) if (dev(pts[i]) > 2.5 * px) { s = i; break; }
    if (s <= 0) return pts;
    const hookLen = back[s - 1];
    if (hookLen > tail) return pts;                          // a real return, not a flick
    if (dev(pts[n - 1]) / Math.max(hookLen, 1e-9) < 0.35) return pts; // a gentle curve
    return s - 1 > 0 ? pts.slice(0, s) : pts;
  };
  let out = trimEnd(raw);
  out = trimEnd(out.slice().reverse()).reverse();
  void ctx;
  return out;
}

// Sketch mode: the same clean, snapped skeleton as Straight mode, with some of
// your hand's wobble laid back along each straight run (Waviness setting).
// Curve mode: the stroke becomes a smooth flowing curve (no straightening, no grid);
// its ends still land on existing ends and lines so it joins up.
function interpretCurve(raw, ctx) {
  const px = 1 / ctx.scale;
  const R = F(ctx).snapPx * px;
  const loop = isLoop(raw, R) && dist(raw[0], raw[raw.length - 1]) < R * 2;
  let pts = resample(raw.map((p) => [p[0], p[1]]), 2 * px);
  if (pts.length < 3) return null;
  const half = 14 * px;
  pts = smoothPts(pts, half, loop);
  pts = smoothPts(pts, half * 0.6, loop);
  if (loop) {
    pts[pts.length - 1] = pts[0].slice();
  } else {
    const a = snapPoint(raw[0], ctx, { grid: false }), b = snapPoint(raw[raw.length - 1], ctx, { grid: false });
    pts = reshape(pts, a.point, b.point);
  }
  // fewer points, still smooth on screen
  const keep = rdpIndices(pts, 0.35 * px);
  pts = keep.map((i) => [pts[i][0], pts[i][1]]);
  if (pts.length < 2 || polylineLength(pts) < 6 * px) return null;
  return { pts, closed: loop, sketch: false, curve: true };
}

// Straight mode: the nearest drawing direction (either grid's axes and their 45°s), always.
// With angle snapping off (Q held) there is none, and the drawn angle stays.
function strictAngle(dir, ctx) {
  if (!F(ctx).angleTol) return null;
  const a = Math.atan2(dir[1], dir[0]);
  let best = null;
  for (const g of ctx.angleGrids || ctx.grids) for (let k = 0; k < 8; k++) {
    const cand = g.angle + (k * Math.PI) / 4;
    const diff = Math.abs(Math.atan2(Math.sin(a - cand), Math.cos(a - cand)));
    if (!best || diff < best.diff) best = { angle: cand, diff };
  }
  return best ? [Math.cos(best.angle), Math.sin(best.angle)] : null;
}

function interpretSketch(raw, ctx) {
  const res = interpretStraight(raw, ctx, Math.max(0, F(ctx).waviness) / 100);
  if (!res) return null;
  res.pts = res.pts.map((p) => (p.length > 2 ? p : [p[0], p[1], 0.5]));
  res.sketch = true;
  return res;
}

// Points from A to B (excluding A) following the clean line, offset sideways by
// the drawn stroke's own smoothed wobble, scaled by w and tapered to zero at the ends.
function wavySegment(piece, A, B, w, ctx) {
  const px = 1 / ctx.scale;
  const a = piece[0], b = piece[piece.length - 1];
  const L0 = dist(a, b), LA = dist(A, B);
  if (L0 < 1e-6 || LA < 1e-6 || w <= 0) return [[B[0], B[1], 0.5]];
  const u = norm(sub(b, a)), n = [-u[1], u[0]];
  const prof = resample(piece, 2 * px).map((p) => {
    const v = sub(p, a);
    return [(v[0] * u[0] + v[1] * u[1]) / L0, v[0] * n[0] + v[1] * n[1], p.length > 2 ? p[2] : 0.5];
  });
  const sm = smoothPts(prof, Math.max(F(ctx).smoothing, 0) * 5 * px, false);
  const at = (t) => {
    let best = sm[0], bd = Infinity;
    for (const q of sm) { const d = Math.abs(q[0] - t); if (d < bd) { bd = d; best = q; } }
    return best;
  };
  const uA = norm(sub(B, A)), nA = [-uA[1], uA[0]];
  const N = Math.max(2, Math.ceil(LA / (3 * px)));
  const out = [];
  for (let i = 1; i <= N; i++) {
    const t = i / N;
    const q = at(t);
    const taper = Math.min(1, (t * LA) / (12 * px), ((1 - t) * LA) / (12 * px));
    const off = q[1] * w * taper;
    out.push([A[0] + uA[0] * t * LA + nA[0] * off, A[1] + uA[1] * t * LA + nA[1] * off, q[2]]);
  }
  out[out.length - 1] = [B[0], B[1], out[out.length - 1][2]];
  return out;
}

// A stroke that goes (nearly) all the way round, even with a small gap.
function isLoop(raw, R) {
  if (raw.length < 9) return false;
  const per = polylineLength(raw);
  if (per < 4 * R) return false;
  const gap = dist(raw[0], raw[raw.length - 1]);
  if (gap < R * 1.5) return true;
  if (gap > 0.2 * per) return false;
  const cx = raw.reduce((s, p) => s + p[0], 0) / raw.length, cy = raw.reduce((s, p) => s + p[1], 0) / raw.length;
  return Math.abs(sweepAngle(raw, [cx, cy])) > (290 * Math.PI) / 180;
}

// ---------- curve helpers ----------
// Evenly spaced points along a polyline (pressure carried along).
function resample(pts, step) {
  const out = [pts[0].slice()];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const L = dist(a, b);
    let t = step - carry;
    while (t <= L) {
      const f = t / L;
      const q = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      if (a.length > 2) q.push(a[2] + (b[2] - a[2]) * f);
      out.push(q);
      t += step;
    }
    carry = L - (t - step);
  }
  const last = pts[pts.length - 1];
  if (dist(out[out.length - 1], last) > step * 0.3) out.push(last.slice());
  else out[out.length - 1] = last.slice();
  return out;
}

// Moving-average smoothing over roughly ±half (world units). Ends stay put
// unless the path is a closed loop.
function smoothPts(pts, half, closed) {
  const n = pts.length;
  if (n < 3 || half <= 0) return pts.map((p) => p.slice());
  const step = polylineLength(pts) / (n - 1) || 1;
  const K = Math.max(1, Math.round(half / step));
  const dims = pts[0].length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = closed ? K : Math.min(K, i, n - 1 - i);
    const acc = new Array(dims).fill(0);
    for (let j = -k; j <= k; j++) {
      const q = pts[((i + j) % n + n) % n];
      for (let d = 0; d < dims; d++) acc[d] += q[d];
    }
    out.push(acc.map((v) => v / (2 * k + 1)));
  }
  return out;
}

// Least-squares circle through points (Kasa fit).
function fitCircle(pts) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
  for (const p of pts) {
    const x = p[0] - mx, y = p[1] - my, z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z;
  }
  // Solve [sxx sxy sx; sxy syy sy; sx sy n] [D E F]' = -[sxz syz sz]'
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
  const b = [-sxz, -syz, -sz];
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A);
  if (Math.abs(d) < 1e-12) return null;
  const col = (k) => A.map((row, r) => row.map((v, c) => (c === k ? b[r] : v)));
  const D = det(col(0)) / d, E = det(col(1)) / d, Fc = det(col(2)) / d;
  const cx = -D / 2, cy = -E / 2;
  const r2 = cx * cx + cy * cy - Fc;
  if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  let ss = 0;
  for (const p of pts) { const e = Math.hypot(p[0] - mx - cx, p[1] - my - cy) - r; ss += e * e; }
  return { cx: cx + mx, cy: cy + my, r, rms: Math.sqrt(ss / n) };
}

// Total signed angle swept around a centre by a path.
function sweepAngle(pts, c) {
  let total = 0;
  let prev = Math.atan2(pts[0][1] - c[1], pts[0][0] - c[0]);
  for (let i = 1; i < pts.length; i++) {
    const a = Math.atan2(pts[i][1] - c[1], pts[i][0] - c[0]);
    let d = a - prev;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    total += d; prev = a;
  }
  return total;
}

function arcPoints(c, r, a0, sweep, px) {
  const n = Math.max(8, Math.ceil((Math.abs(sweep) * r) / (4 * px)), Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), 0.5]);
  }
  return out;
}

// A curved stretch of stroke: a true arc if it's close to one, otherwise smoothed.
function curvePiece(piece, ctx, half, keepStraightish) {
  const px = 1 / ctx.scale;
  const a = piece[0], b = piece[piece.length - 1];
  const chord = dist(a, b);
  let maxDev = 0;
  for (const p of piece) maxDev = Math.max(maxDev, closestOnSegment(p, a, b).d);
  const curved = maxDev > Math.max(5 * px, (F(ctx).straightPct / 100) * chord);
  if (F(ctx).arcs && curved && piece.length > 5) {
    const fit = fitCircle(piece);
    if (fit && fit.rms <= Math.max(3 * px, 0.07 * fit.r)) {
      const c = [fit.cx, fit.cy];
      const sweep = sweepAngle(piece, c);
      if (Math.abs(sweep) > 0.25) {
        const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
        const arc = arcPoints(c, fit.r, a0, sweep, px);
        return reshape(arc, a, b); // ends stay where they were drawn
      }
    }
  }
  if (!curved && keepStraightish) return smoothPts(resample(piece, 2 * px), half, false);
  return smoothPts(resample(piece, 2 * px), Math.max(half, 6 * px), false);
}

// An arc that leaves point S heading in direction t (tangent continuation).
function tangentArc(piece, S, t, ctx) {
  if (!F(ctx).arcs || piece.length < 5) return null;
  const px = 1 / ctx.scale;
  const n = [-t[1], t[0]];
  // Centre lies on S + n*r; least squares for r from |p - C| = |r|.
  let num = 0, den = 0;
  for (const p of piece) {
    const v = sub(p, S), nv = v[0] * n[0] + v[1] * n[1];
    num += (v[0] * v[0] + v[1] * v[1]) * nv; den += nv * nv;
  }
  if (den < 1e-9) return null;
  const r = num / (2 * den);
  const R = Math.abs(r);
  if (!isFinite(R) || R < 4 * px) return null;
  const C = add(S, mul(n, r));
  let ss = 0;
  for (const p of piece) { const e = dist(p, C) - R; ss += e * e; }
  if (Math.sqrt(ss / piece.length) > Math.max(3 * px, 0.08 * R)) return null;
  const sweep = sweepAngle([S, ...piece.slice(1)], C);
  if (Math.abs(sweep) < 0.2) return null;
  return arcPoints(C, R, Math.atan2(S[1] - C[1], S[0] - C[0]), sweep, px);
}

// A closed loop that is a clear oval becomes a true ellipse.
function tryEllipse(raw, ctx, snap) {
  const px = 1 / ctx.scale;
  const R = F(ctx).snapPx * px;
  if (!F(ctx).arcs || !isLoop(raw, Math.max(R, 4 * px))) return null;
  // A room has 3+ corners; an oval may have up to two pointy ends.
  if (findCorners(raw, px, ctx).length - 2 >= 3) return null;
  const pts = resample(raw, 2 * px);
  const n = pts.length;
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= n; cy /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) { const x = p[0] - cx, y = p[1] - cy; sxx += x * x; syy += y * y; sxy += x * y; }
  sxx /= n; syy /= n; sxy /= n;
  let ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det));
  let a = Math.sqrt(2 * l1), b = Math.sqrt(2 * Math.max(l2, 1e-9));
  // How well do the points sit on that ellipse?
  const c = Math.cos(ang), s = Math.sin(ang);
  let err = 0;
  for (const p of pts) {
    const x = p[0] - cx, y = p[1] - cy;
    const u = x * c + y * s, v = -x * s + y * c;
    err += Math.abs(Math.sqrt((u / a) ** 2 + (v / b) ** 2) - 1);
  }
  if (err / n > 0.11) return null;
  if (snap) {
    // Axes square to a grid when close; centre and size on the snap increment.
    for (const g of ctx.grids) for (let k = -2; k <= 2; k++) {
      const cand = g.angle + (k * Math.PI) / 2;
      if (Math.abs(Math.atan2(Math.sin(ang - cand), Math.cos(ang - cand))) < (10 * Math.PI) / 180) { ang = cand; break; }
    }
    if (ctx.snapInc > 0) {
      const h = ctx.snapInc / 2;
      [cx, cy] = snapToGrid([cx, cy], ctx.grids[0], h);
      a = Math.max(h, Math.round(a / h) * h); b = Math.max(h, Math.round(b / h) * h);
    }
  }
  const cc = Math.cos(ang), ss = Math.sin(ang);
  const N = Math.max(48, Math.ceil((Math.PI * (a + b)) / (4 * px)));
  const t0 = Math.atan2(-(raw[0][0] - cx) * ss + (raw[0][1] - cy) * cc, ((raw[0][0] - cx) * cc + (raw[0][1] - cy) * ss) * (b / a));
  const dirSign = Math.sign(sweepAngle(raw, [cx, cy])) || 1;
  const out = [];
  for (let i = 0; i <= N; i++) {
    const t = t0 + dirSign * (2 * Math.PI * i) / N;
    const u = a * Math.cos(t), v = b * Math.sin(t);
    out.push([cx + u * cc - v * ss, cy + u * ss + v * cc, 0.5]);
  }
  out[N] = out[0].slice();
  return out;
}

// A closed loop that is nearly round becomes a true circle.
function tryCircle(raw, ctx, snap) {
  const px = 1 / ctx.scale;
  const R = F(ctx).snapPx * px;
  if (!F(ctx).arcs || !isLoop(raw, R)) return null;
  if (findCorners(raw, px, ctx).length - 2 >= 3) return null;
  const fit = fitCircle(raw);
  if (!fit || fit.rms > Math.max(3 * px, 0.09 * fit.r)) return null;
  const sweep = sweepAngle(raw, [fit.cx, fit.cy]);
  if (Math.abs(sweep) < Math.PI * 1.6) return null;
  let c = [fit.cx, fit.cy], r = fit.r;
  if (snap && ctx.snapInc > 0) {
    c = snapToGrid(c, ctx.grids[0], ctx.snapInc / 2);
    r = Math.max(ctx.snapInc / 2, Math.round(r / (ctx.snapInc / 2)) * (ctx.snapInc / 2));
  }
  const pts = arcPoints(c, r, Math.atan2(raw[0][1] - c[1], raw[0][0] - c[0]), Math.sign(sweep) * 2 * Math.PI, px);
  pts[pts.length - 1] = pts[0].slice();
  return pts;
}

// First point where the ray from o along d crosses the polyline.
function rayHit(o, d, path) {
  let best = null;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], e = sub(path[i], a);
    const den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) < 1e-9) continue;
    const w = sub(a, o);
    const t = (w[0] * e[1] - w[1] * e[0]) / den;
    const u = (w[0] * d[1] - w[1] * d[0]) / den;
    if (t > 0.01 && u >= -1e-6 && u <= 1 + 1e-6 && (!best || t < best)) best = t;
  }
  return best == null ? null : add(o, mul(d, best));
}

// Finds sharp corners (as raw indices, including first and last) while
// letting smooth curves through: the turn is measured over a short window,
// so a gentle arc never turns enough to count.
function findCorners(raw, px, ctx) {
  const step = 3 * px, K = 4; // samples every 3 px; window ±12 px
  const samples = [0];
  let acc = 0;
  for (let i = 1; i < raw.length; i++) {
    acc += dist(raw[i - 1], raw[i]);
    if (acc >= step) { samples.push(i); acc = 0; }
  }
  if (samples[samples.length - 1] !== raw.length - 1) samples.push(raw.length - 1);
  const limit = (F(ctx).cornerDeg * Math.PI) / 180;
  const turns = samples.map((_, j) => {
    if (j < K || j >= samples.length - K) return 0;
    const a = raw[samples[j - K]], b = raw[samples[j]], c = raw[samples[j + K]];
    const d1 = norm(sub(b, a)), d2 = norm(sub(c, b));
    return Math.abs(Math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1[0] * d2[0] + d1[1] * d2[1]));
  });
  const cuts = [0];
  let j = 0;
  while (j < samples.length) {
    if (turns[j] > limit) {
      let best = j;
      while (j < samples.length && turns[j] > limit) { if (turns[j] > turns[best]) best = j; j++; }
      const ri = samples[best];
      if (ri > cuts[cuts.length - 1] && ri < raw.length - 1) cuts.push(ri);
    } else j++;
  }
  cuts.push(raw.length - 1);
  return cuts;
}

// A piece that isn't straight may still be straight runs meeting at gentle corners
// (say 45°, under the corner angle), as when tracing round angled walls. If it breaks
// into a few runs that are each truly straight, with real turns between them, cut it
// there rather than letting it become a curve. A true arc fails this: its runs bow.
function splitGentleCorners(raw, cuts, px, ctx) {
  const out = [cuts[0]];
  const straightRun = (i0, i1) => {
    const a = raw[i0], b = raw[i1], ch = dist(a, b);
    if (ch < 15 * px) return false;
    let m = 0;
    // (the wobble right at a corner doesn't count against the run)
    for (let i = i0; i <= i1; i++) if (dist(raw[i], a) > 8 * px && dist(raw[i], b) > 8 * px) m = Math.max(m, closestOnSegment(raw[i], a, b).d);
    return m <= Math.max(4 * px, 0.03 * ch);
  };
  for (let k = 1; k < cuts.length; k++) {
    const i0 = cuts[k - 1], i1 = cuts[k];
    const a = raw[i0], b = raw[i1], chord = dist(a, b);
    let maxDev = 0;
    for (let i = i0; i <= i1; i++) maxDev = Math.max(maxDev, closestOnSegment(raw[i], a, b).d);
    const straight = maxDev <= Math.max(5 * px, (F(ctx).straightPct / 100) * chord);
    if (!straight && i1 - i0 > 6) {
      const piece = raw.slice(i0, i1 + 1);
      const idx = rdpIndices(piece, Math.max(4 * px, 0.02 * chord)).map((i) => i + i0);
      let ok = idx.length >= 3 && idx.length <= 9;
      for (let j = 1; ok && j < idx.length; j++) ok = straightRun(idx[j - 1], idx[j]);
      for (let j = 1; ok && j < idx.length - 1; j++) {
        const d1 = norm(sub(raw[idx[j]], raw[idx[j - 1]])), d2 = norm(sub(raw[idx[j + 1]], raw[idx[j]]));
        ok = Math.abs(Math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1[0] * d2[0] + d1[1] * d2[1])) >= (20 * Math.PI) / 180;
      }
      // Straight runs or a curve? Whichever follows the stroke clearly more closely.
      if (ok) {
        const fit = fitCircle(piece);
        if (fit) {
          let ss = 0;
          for (let j = 1; j < idx.length; j++) for (let i = idx[j - 1]; i < idx[j]; i++) ss += closestOnSegment(raw[i], raw[idx[j - 1]], raw[idx[j]]).d ** 2;
          const polyRms = Math.sqrt(ss / Math.max(1, i1 - i0));
          if (polyRms * 2 >= fit.rms) ok = false;
        }
      }
      if (ok) for (let j = 1; j < idx.length - 1; j++) out.push(idx[j]);
    }
    out.push(i1);
  }
  return out;
}

// Distance of point P from the line through O in direction d (unit).
const offLine = (P, O, d) => Math.abs((P[0] - O[0]) * d[1] - (P[1] - O[1]) * d[0]);
const pickAngle = (d, ctx) => (ctx.strictAngle ? ctx.strictAngle(d) : snapAngle(d, ctx));
function interpretStraight(raw, ctx, wavy = 0, strict = false) {
  const px = 1 / ctx.scale;
  // Carrying on from an existing end is never a free-standing circle or oval.
  const circle = !strict && !continuesFrom(raw, ctx) && (tryCircle(raw, ctx, true) || tryEllipse(raw, ctx, true));
  if (circle) return { pts: circle.map((p) => [p[0], p[1]]), closed: true, sketch: false };
  let cuts = splitGentleCorners(raw, findCorners(raw, px, ctx), px, ctx);
  if (strict) {
    // nothing curves: a bent piece breaks into straight runs where it turns
    const out = [cuts[0]];
    for (let k = 1; k < cuts.length; k++) {
      const i0 = cuts[k - 1], i1 = cuts[k], chord = dist(raw[i0], raw[i1]);
      if (i1 - i0 > 4) {
        const idx = rdpIndices(raw.slice(i0, i1 + 1), Math.max(8 * px, 0.06 * chord));
        for (let j = 1; j < idx.length - 1; j++) out.push(idx[j] + i0);
      }
      out.push(i1);
    }
    cuts = out;
    const snapA = (d) => strictAngle(d, ctx);
    ctx = { ...ctx, strictAngle: snapA };
  }

  // Points snap to the grid the stroke is actually following (base or rotated).
  ctx = withPreferredGrid(raw, ctx);
  // 1. Build the clean skeleton: straight runs (snapped) and curves.
  // (straight mode: lines follow the grids' directions, but start wherever drawn, not on a grid point)
  const startSnap = snapPoint(raw[0], ctx, { grid: !strict });
  const start = startSnap.point;
  let cur = start;
  // Starting at the end of an existing wall/line and heading out roughly in
  // line with it: carry straight on from it, or curve away tangent to it.
  let tan = startSnap.kind === 'endpoint' && ctx.endDirs ? ctx.endDirs.get(startSnap.ref) : null;
  if (tan) {
    let k = 1, acc = 0;
    while (k < raw.length - 1 && acc < 15 * px) { acc += dist(raw[k - 1], raw[k]); k++; }
    const u0 = norm(sub(raw[k], raw[0]));
    if (u0[0] * tan[0] + u0[1] * tan[1] < Math.cos((35 * Math.PI) / 180)) tan = null;
  }
  const segs = [];
  const nPieces = cuts.length - 1;
  for (let k = 0; k < nPieces; k++) {
    const piece = raw.slice(cuts[k], cuts[k + 1] + 1);
    const a = piece[0], b = piece[piece.length - 1];
    const chord = dist(a, b);
    let maxDev = 0;
    for (const p of piece) maxDev = Math.max(maxDev, closestOnSegment(p, a, b).d);
    const isLast = k === nPieces - 1;
    const straight = strict || maxDev <= Math.max(5 * px, (F(ctx).straightPct / 100) * chord);

    const along = k === 0 && tan ? tan : null;
    if (straight) {
      let end;
      const endSnap = isLast ? snapPoint(b, ctx, { grid: false }) : null;
      const vb = norm(sub(b, cur));
      const inLine = along && vb[0] * along[0] + vb[1] * along[1] > Math.cos((15 * Math.PI) / 180);
      const dirHere = inLine ? along : pickAngle(sub(b, cur), ctx);
      if (endSnap && endSnap.path && dirHere) {
        // Keep the snapped angle and stop exactly where it meets the wall/line.
        end = rayHit(cur, dirHere, endSnap.path) || endSnap.point;
      } else if (endSnap && endSnap.kind !== 'none' && (!dirHere || offLine(endSnap.point, cur, dirHere) <= Math.max(0.5, 2 * px))) {
        // (a line following a grid/snap angle only ends on a point that lies on that line)
        end = endSnap.point;
      } else {
        const v = sub(b, cur);
        const dirSnap = inLine ? along : pickAngle(v, ctx);
        if (dirSnap) {
          let L = len(v) * Math.abs(Math.cos(Math.atan2(v[1], v[0]) - Math.atan2(dirSnap[1], dirSnap[0])));
          // (straight mode: whole inches, 1" at least; otherwise grid steps)
          if (ctx.strictAngle) L = Math.max(1, Math.round(L));
          else if (ctx.snapInc > 0) L = L < ctx.snapInc ? Math.max(1, Math.round(L)) : Math.round(L / ctx.snapInc) * ctx.snapInc;
          end = add(cur, mul(dirSnap, L));
        } else {
          end = snapPoint(b, ctx, { allowPaths: false, grid: !strict }).point;
        }
      }
      segs.push({ line: true, A: cur, B: end, piece });
      cur = end;
    } else {
      let curve = (along && tangentArc(piece, cur, along, ctx)) || curvePiece(piece, ctx, 4 * px, false);
      curve = curve.map((p) => [p[0], p[1]]);
      const endPt = isLast ? snapPoint(b, ctx, { grid: !strict }).point : b;
      curve = reshape(curve, cur, endPt);
      segs.push({ line: false, pts: curve });
      cur = endPt;
    }
  }

  // 2. A shape that returns to its start: solve the last corner so the closing
  //    side keeps its own snapped angle instead of slanting to meet the start.
  const R = F(ctx).snapPx * px;
  const n = segs.length;
  if (n >= 3 && dist(cur, start) < Math.max(R * 2, (ctx.snapInc || 0) * 1.5)) {
    const last = segs[n - 1], prev = segs[n - 2];
    if (last.line && prev.line) {
      const dl = pickAngle(sub(last.piece[last.piece.length - 1], last.piece[0]), ctx);
      const dp = norm(sub(prev.B, prev.A));
      if (dl) {
        const den = dp[0] * dl[1] - dp[1] * dl[0];
        if (Math.abs(den) > 0.2) {
          const w = sub(start, prev.A);
          const t = (w[0] * dl[1] - w[1] * dl[0]) / den;
          const C = add(prev.A, mul(dp, t));
          if (t > 0) { prev.B = C; last.A = C; }
        }
      }
      last.B = start;
    }
  }

  // (straight mode: runs that ended up heading the same way are one run)
  if (strict) for (let i = segs.length - 1; i > 0; i--) {
    const a = segs[i - 1], b = segs[i];
    if (!a.line || !b.line) continue;
    const u = norm(sub(a.B, a.A)), v = norm(sub(b.B, b.A));
    if (Math.abs(u[0] * v[1] - u[1] * v[0]) < 1e-6 && u[0] * v[0] + u[1] * v[1] > 0) { a.B = b.B; a.piece = [...a.piece, ...b.piece]; segs.splice(i, 1); }
  }
  // (straight mode: a small flick where the Pencil went down or lifted off, turning away
  //  from the run beside it, is not part of the line: it's dropped)
  if (strict) {
    const runLen = (g) => (g.line ? dist(g.A, g.B) : 0);
    const small = (g, nb) => g.line && nb.line && runLen(g) * ctx.scale < 30 && runLen(g) < 0.3 * runLen(nb);
    if (segs.length >= 2 && small(segs[segs.length - 1], segs[segs.length - 2])) segs.pop();
    if (segs.length >= 2 && small(segs[0], segs[1])) {
      segs.shift();
      const g = segs[0];
      if (startSnap.kind !== 'none' && g.line) {
        // The start had snapped to something (a corner, an end, a wall): keep it there,
        // and run the next stretch from it in its own direction.
        const u = norm(sub(g.B, g.A)), nx = segs[1];
        let B = null;
        if (nx && nx.line) {
          const v = norm(sub(nx.B, nx.A)), den = u[0] * v[1] - u[1] * v[0];
          if (Math.abs(den) > 0.2) { const w = sub(nx.A, start); const t = (w[0] * v[1] - w[1] * v[0]) / den; if (t > 0) B = add(start, mul(u, t)); }
        }
        if (!B) { const L = dist(g.A, g.B); B = add(start, mul(u, ctx.strictAngle ? Math.max(1, Math.round(L)) : L)); }
        g.A = start; g.B = B;
        if (nx && nx.line) nx.A = B;
      } else { start[0] = g.A[0]; start[1] = g.A[1]; }
    }
  }
  // 3. Lay down the points, adding Sketch-mode waviness along straight runs.
  //    The clean skeleton is kept too, so the intended line is never lost.
  const out = [[start[0], start[1]]];
  const skel = [[start[0], start[1]]];
  for (const sg of segs) {
    if (sg.line) skel.push([sg.B[0], sg.B[1]]);
    else for (let i = 1; i < sg.pts.length; i++) skel.push([sg.pts[i][0], sg.pts[i][1]]);
  }
  for (const sg of segs) {
    if (sg.line) {
      if (wavy > 0) for (const q of wavySegment(sg.piece, sg.A, sg.B, wavy, ctx)) out.push(q);
      else out.push([sg.B[0], sg.B[1]]);
    } else {
      for (let i = 1; i < sg.pts.length; i++) out.push(sg.pts[i]);
    }
  }
  // Drop zero-length segments.
  const clean = [out[0]];
  for (let i = 1; i < out.length; i++) if (dist(out[i], clean[clean.length - 1]) > 0.05) clean.push(out[i]);
  if (clean.length < 2) return null;
  const closed = closeIfNear(clean, ctx);
  if (closed) skel[skel.length - 1] = skel[0].slice();
  return { pts: clean, closed, sketch: false, ...(wavy > 0 ? { skel } : {}) };
}

// With two grids on, use for point-snapping only the one whose directions the
// stroke follows (angle snapping still considers both).
function withPreferredGrid(raw, ctx) {
  if (!ctx.grids || ctx.grids.length < 2) return ctx;
  const px = 1 / ctx.scale;
  let k = 1, acc = 0;
  while (k < raw.length - 1 && acc < 40 * px) { acc += dist(raw[k - 1], raw[k]); k++; }
  const v = sub(raw[k], raw[0]);
  if (Math.hypot(v[0], v[1]) < 1e-9) return ctx;
  const a = Math.atan2(v[1], v[0]);
  const off = (g) => { const x = Math.abs(((a - g.angle) % (Math.PI / 2) + Math.PI / 2) % (Math.PI / 2)); return Math.min(x, Math.PI / 2 - x); };
  const best = ctx.grids.reduce((b2, g) => (off(g) < off(b2) ? g : b2));
  const angleGrids = ctx.grids;
  return { ...ctx, grids: [best], angleGrids };
}

// Recognises a small hand-drawn "V" at the end of an existing line as an
// arrowhead. Returns { id, end:'start'|'end' } or null.
// lines: [{ id, pts }]
export function detectArrowhead(raw, ctx, lines) {
  const px = 1 / ctx.scale;
  const L = polylineLength(raw);
  if (L < 10 * px || L > 110 * px) return null;
  const cuts = findCorners(raw, px, ctx);
  if (cuts.length !== 3) return null;
  const tip = raw[cuts[1]];
  const a1 = norm(sub(raw[0], tip)), a2 = norm(sub(raw[raw.length - 1], tip));
  const reach = Math.max(F(ctx).snapPx * 1.5, 24) * px;
  let best = null;
  for (const l of lines) {
    const n = l.pts.length;
    if (n < 2) continue;
    for (const [end, E, prev] of [['end', l.pts[n - 1], l.pts[n - 2]], ['start', l.pts[0], l.pts[1]]]) {
      const d = dist(tip, E);
      if (d > reach || (best && d >= best.d)) continue;
      const out = norm(sub(E, prev)); // pointing out of the line at this end
      const back1 = a1[0] * out[0] + a1[1] * out[1], back2 = a2[0] * out[0] + a2[1] * out[1];
      const side1 = out[0] * a1[1] - out[1] * a1[0], side2 = out[0] * a2[1] - out[1] * a2[0];
      if (back1 < -0.2 && back2 < -0.2 && side1 * side2 < 0) best = { id: l.id, end, d };
    }
  }
  return best;
}
