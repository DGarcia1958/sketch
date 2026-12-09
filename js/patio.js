// Patios and other slabs on the ground (outside the walls):
//   { id, type: 'patio', pts (its outline), level (its top at its high side, from the main floor),
//     slope (inches per foot; 0: level), lowLevel (instead of a slope: its top at its low side, from
//     the main floor; the slope is what gets it there), low (the edge it drains toward: pts[low] → pts[low+1]; null: level),
//     thick (its edge, inches) }
// Its top is a plane: level at its high side, falling at slope toward the low edge (square to it).
// Elevations take it as the ground where it lies in front of the walls, and draw its front edge.

const inPoly = (p, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const a = pts[i], b = pts[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
const signedArea = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };

// The way it drains (a unit vector in the plan, out across its low edge), and where it's highest along that.
export function patioDrain(pa) {
  const P = pa.pts, n = P.length;
  // the slope runs square to one edge: away from its high edge (by the house; it may end in a point,
  // as a triangle does), or, for older patios, toward its low edge
  const hi = pa.high != null && pa.high < n, e = hi ? pa.high : pa.low;
  if (!(pa.slope > 0 || pa.lowLevel != null) || e == null || e >= n) return null;
  const a = P[e], b = P[(e + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const t = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  // outward: to the right of the edge for a counter-clockwise outline (y down: signed area < 0), else the left
  let u = signedArea(P) < 0 ? [t[1], -t[0]] : [-t[1], t[0]];
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (inPoly([mid[0] + u[0], mid[1] + u[1]], P)) u = [-u[0], -u[1]];
  if (hi) u = [-u[0], -u[1]]; // (down the slope: inward from the high edge)
  // (measured from the high edge itself: a part of the outline reaching past it, such as a bump past
  // the house's corner, carries the slope on up beyond it)
  const s0 = hi ? Math.min(a[0] * u[0] + a[1] * u[1], b[0] * u[0] + b[1] * u[1]) : Math.min(...P.map((q) => q[0] * u[0] + q[1] * u[1]));
  const s1 = Math.max(...P.map((q) => q[0] * u[0] + q[1] * u[1]));
  // its slope: as set, or (lowLevel set) whatever brings its low side to that level, so two slabs
  // meeting at a corner come down to the same low edge whatever the angle they meet at
  const run = s1 - s0;
  const slope = pa.lowLevel != null ? Math.max(0, ((pa.level || 0) - pa.lowLevel) * 12) / (run || 1) : pa.slope;
  return { u, s0, run, slope };
}
// The patio another of them meets along edge i of pa (that edge lying along one of the other's), or null
export function sharedEdge(pa, i, patios) {
  const P = pa.pts, a = P[i], b = P[(i + 1) % P.length];
  const onSeg = (p, c, d) => { const v = [d[0] - c[0], d[1] - c[1]], L2 = v[0] * v[0] + v[1] * v[1] || 1, t = Math.max(0, Math.min(1, ((p[0] - c[0]) * v[0] + (p[1] - c[1]) * v[1]) / L2)); return Math.hypot(p[0] - c[0] - v[0] * t, p[1] - c[1] - v[1] * t) < 1.5; };
  for (const o of patios) {
    if (o === pa || o.id === pa.id || !o.pts || o.pts.length < 3) continue;
    for (let j = 0; j < o.pts.length; j++) {
      const c = o.pts[j], d = o.pts[(j + 1) % o.pts.length];
      if ((onSeg(a, c, d) && onSeg(b, c, d)) || (onSeg(c, a, b) && onSeg(d, a, b))) return o;
    }
  }
  return null;
}
// Its top at plan point p
export function patioZ(pa, p) {
  const dr = patioDrain(pa);
  if (!dr) return pa.level || 0;
  return (pa.level || 0) - (dr.slope / 12) * (p[0] * dr.u[0] + p[1] * dr.u[1] - dr.s0);
}
// Where its level marker sits: for a sloped one, against its high side (a little in from its high edge,
// where it was put along it, or in the middle of it), its level that of the high side, with its arrow
// pointing away down the slope; for a level one, where it was put, or in the middle.
export const MARK_INSET = 6;
export function patioMark(pa) {
  const P = pa.pts; let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], k = p[0] * q[1] - q[0] * p[1]; a += k; cx += (p[0] + q[0]) * k; cy += (p[1] + q[1]) * k; }
  const c = Math.abs(a) > 1e-9 ? [cx / (3 * a), cy / (3 * a)] : P[0];
  const dr = patioDrain(pa);
  if (!dr) return pa.mark || c;
  const u = dr.u, t = [-u[1], u[0]], line = dr.s0 + MARK_INSET;
  let along = (pa.mark || c)[0] * t[0] + (pa.mark || c)[1] * t[1];
  if (pa.high != null && pa.high < P.length) {
    // (kept along the high edge, clear of its ends)
    const e0 = P[pa.high], e1 = P[(pa.high + 1) % P.length], a0 = e0[0] * t[0] + e0[1] * t[1], a1 = e1[0] * t[0] + e1[1] * t[1];
    const lo = Math.min(a0, a1), hi = Math.max(a0, a1), pad = Math.min(12, (hi - lo) / 2);
    if (!pa.mark) along = (a0 + a1) / 2;
    along = Math.max(lo + pad, Math.min(hi - pad, along));
  }
  return [u[0] * line + t[0] * along, u[1] * line + t[1] * along];
}
// Whether a plan point w is on a patio's level marker group (its level, arrow and slope note), as drawn
export function onPatioMark(pa, w) {
  const m = patioMark(pa), dr = patioDrain(pa), v = [w[0] - m[0], w[1] - m[1]];
  if (!dr) return v[0] >= 0 && v[0] <= 50 && v[1] >= -9 && v[1] <= 0;
  const along = v[0] * dr.u[0] + v[1] * dr.u[1], across = -v[0] * dr.u[1] + v[1] * dr.u[0];
  return along >= 0 && along <= 60 && Math.abs(across) <= 10;
}
// Its top at its low side
export function patioLowZ(pa) {
  const dr = patioDrain(pa);
  return dr ? (pa.level || 0) - (dr.slope / 12) * dr.run : pa.level || 0;
}
// The top of the patio at p (the higher, where two overlap), or null outside them all.
export function patioAt(patios, p) {
  let z = null;
  for (const pa of patios) if (pa.pts && pa.pts.length >= 3 && inPoly(p, pa.pts)) { const t = patioZ(pa, p); if (z == null || t > z) z = t; }
  return z;
}
// For a new patio: its high edge: the one nearest the walls (along the house).
export function defaultHighEdge(pts, walls) {
  const segs = walls.flatMap((w) => w.pts.slice(1).map((q, k) => [w.pts[k], q]));
  if (!segs.length) return 0;
  const dSeg = (p, a, b) => { const v = [b[0] - a[0], b[1] - a[1]], L2 = v[0] * v[0] + v[1] * v[1] || 1; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * v[0] + (p[1] - a[1]) * v[1]) / L2)); return Math.hypot(p[0] - a[0] - v[0] * t, p[1] - a[1] - v[1] * t); };
  let best = 0, bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // (its middle and quarter points, so a long edge along the house wins over a short one near a corner)
    const d = [0.25, 0.5, 0.75].reduce((m, f) => m + Math.min(...segs.map(([p, q]) => dSeg([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], p, q))), 0) / 3 - L * 1e-3;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
// For a new patio: the edge it should drain toward: the one farthest from the walls (away from the house).
export function defaultLowEdge(pts, walls) {
  const segs = walls.flatMap((w) => w.pts.slice(1).map((q, k) => [w.pts[k], q]));
  if (!segs.length) return 0;
  const dSeg = (p, a, b) => { const v = [b[0] - a[0], b[1] - a[1]], L2 = v[0] * v[0] + v[1] * v[1] || 1; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * v[0] + (p[1] - a[1]) * v[1]) / L2)); return Math.hypot(p[0] - a[0] - v[0] * t, p[1] - a[1] - v[1] * t); };
  let best = 0, bd = -1;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const d = Math.min(...segs.map(([p, q]) => dSeg(m, p, q)));
    if (d > bd) { bd = d; best = i; }
  }
  return best;
}

// Ground level at a plan point from the spot elevations (as the elevations work it out: smooth
// between the spots, each weighted by nearness; with none, flat at the main floor).
function gradeAt(spots, p) {
  if (spots && spots.at) return spots.length ? spots.at(p) : null; // (a ground model: contours and spots)
  if (!spots || !spots.length) return null;
  let wsum = 0, zsum = 0;
  for (const s of spots) { const d2 = (s.p[0] - p[0]) ** 2 + (s.p[1] - p[1]) ** 2; if (d2 < 0.01) return s.z; const w = 1 / d2; wsum += w; zsum += w * s.z; }
  return zsum / wsum;
}
// Clearance wanted between the ground and the bottom of a deck's framing.
export const DECK_CLEARANCE = 6;
// The worst place under any deck (round its edges and across it, every foot) where the ground is
// less than DECK_CLEARANCE below the bottom of its framing: { where, under, grade, gap }, or null.
// (patio levels and ground spots are both given from the main floor)
export function deckProblem(patios, spots) {
  let worst = null;
  for (const pa of patios) {
    if (pa.kind !== 'deck' || !pa.pts || pa.pts.length < 3) continue;
    const T = pa.deckThick ?? 12, dr = patioDrain(pa), P = pa.pts, n = P.length;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = P[i], b = P[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(L / 12));
      for (let j = 0; j < k; j++) pts.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
    }
    const xs = P.map((q) => q[0]), ys = P.map((q) => q[1]);
    for (let x = Math.min(...xs) + 6; x < Math.max(...xs); x += 12) for (let y = Math.min(...ys) + 6; y < Math.max(...ys); y += 12) if (inPoly([x, y], P)) pts.push([x, y]);
    for (const p of pts) {
      const under = patioZ(pa, p) - T, grade = gradeAt(spots, p) ?? 0, gap = under - grade;
      if (gap < DECK_CLEARANCE - 0.05 && (!worst || gap < worst.gap)) {
        let where = 'under it';
        if (dr && dr.run > 1) { const f = (p[0] * dr.u[0] + p[1] * dr.u[1] - dr.s0) / dr.run; where = f > 0.8 ? 'at its low side' : f < 0.2 ? 'at its high side' : 'under it'; }
        worst = { where, under, grade, gap };
      }
    }
  }
  return worst;
}
