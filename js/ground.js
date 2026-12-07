// The ground: its level at any plan point, from the contour lines and ground spots (both given from
// the main floor, as patios are).
//
// Between contours, the ground runs straight from the nearest contour to the nearest one of another
// level on the far side of the point (the way a surveyor reads them); past the last contour, or
// inside the top of a hill, it stays at that contour's level. A spot pulls the ground to its own
// level where it is, the pull fading out over five feet or so. With no contours, the ground runs
// smoothly between the spots (each weighted by how near it is); with neither, it's flat at the
// main floor.
//
// groundModel(spots, contours) gives { length, at(p) }: length counts both (none: no ground set).

const REACH = 60; // (how far a spot's pull carries, roughly: half of it at this distance)

function segsOf(pts) {
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]]);
  return out;
}
// the nearest point on a polyline (its segments) to p, and how far
function nearestOn(segs, p) {
  let bd = Infinity, bq = null;
  for (const [ax, ay, bx, by] of segs) {
    const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * vx + (p[1] - ay) * vy) / L2)) : 0;
    const qx = ax + vx * t, qy = ay + vy * t, d = (p[0] - qx) ** 2 + (p[1] - qy) ** 2;
    if (d < bd) { bd = d; bq = [qx, qy]; }
  }
  return { d: Math.sqrt(bd), q: bq };
}
function spotsOnly(S, p) {
  let wsum = 0, zsum = 0;
  for (const s of S) { const d2 = (s.p[0] - p[0]) ** 2 + (s.p[1] - p[1]) ** 2; if (d2 < 0.01) return s.z; const w = 1 / d2; wsum += w; zsum += w * s.z; }
  return zsum / wsum;
}

// ---------- existing and revised contours ----------
// Contours are drawn first as the site is (existing), then revised around the building: a revised
// contour ({ rev: true, of: the contour it revises }) starts on that contour and, ending back on
// it, replaces the stretch between (abandoned: shown faint, no longer the ground). Ending
// elsewhere, it carries the contour on. It takes the level of the one it revises (and a
// revision can itself be revised).
// contourSets(contours) -> { pieces: [{ id, z, rev, pts }] (the finished ground), abandoned: [{ id, z, pts }] }
const ON = 3; // (an end this close to a contour is on it)
const lenOf = (pts) => { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])); return c; };
// where p falls along a polyline (its distance along it) and how far off it p is
function along(pts, cum, p) {
  let bd = Infinity, bs = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2)) : 0;
    const d = Math.hypot(p[0] - a[0] - vx * t, p[1] - a[1] - vy * t);
    if (d < bd) { bd = d; bs = cum[i] + Math.sqrt(L2) * t; }
  }
  return { s: bs, d: bd };
}
// the part of a polyline from s0 to s1 along it
function cut(pts, cum, s0, s1) {
  const at = (s) => { let i = 0; while (i + 2 < pts.length && cum[i + 1] < s) i++; const L = cum[i + 1] - cum[i] || 1, t = Math.max(0, Math.min(1, (s - cum[i]) / L)); return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]; };
  const out = [at(s0)];
  for (let i = 0; i < pts.length; i++) if (cum[i] > s0 && cum[i] < s1) out.push([pts[i][0], pts[i][1]]);
  out.push(at(s1));
  return out;
}
export function contourOf(c, byId) { let k = c, n = 0; while (k && k.rev && k.of && byId.has(k.of) && n++ < 20) k = byId.get(k.of); return k; }
export function contourZ(c, byId) { const k = contourOf(c, byId); return k && Number.isFinite(k.z) ? k.z : c.z; }
export function contourSets(contours) {
  const list = (contours || []).filter((c) => c && c.pts && c.pts.length >= 2);
  const byId = new Map(list.map((c) => [c.id, c]));
  // the stretch of each contour its revisions replace
  const gone = new Map();
  for (const r of list) {
    if (!r.rev || !r.of || !byId.has(r.of)) continue;
    const P = byId.get(r.of).pts, cum = lenOf(P), L = cum[cum.length - 1];
    const a = along(P, cum, r.pts[0]), b = along(P, cum, r.pts[r.pts.length - 1]);
    if (a.d > ON || b.d > ON || Math.abs(a.s - b.s) < 1) continue; // (it carries the contour on: nothing replaced)
    let s0 = Math.min(a.s, b.s), s1 = Math.max(a.s, b.s);
    const closed = Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 1;
    const iv = closed && s1 - s0 > L / 2 ? [[s1, L], [0, s0]] : [[s0, s1]]; // (round a loop: the shorter way)
    gone.set(r.of, [...(gone.get(r.of) || []), ...iv]);
  }
  const pieces = [], abandoned = [];
  for (const c of list) {
    const z = contourZ(c, byId), cum = lenOf(c.pts), L = cum[cum.length - 1];
    const iv = (gone.get(c.id) || []).sort((x, y) => x[0] - y[0]), merged = [];
    for (const v of iv) { const m = merged[merged.length - 1]; if (m && v[0] <= m[1]) m[1] = Math.max(m[1], v[1]); else merged.push([...v]); }
    if (!merged.length) { pieces.push({ id: c.id, z, rev: !!c.rev, pts: c.pts }); continue; }
    let s = 0;
    for (const [a, b] of merged) {
      if (a - s > 0.5) pieces.push({ id: c.id, z, rev: !!c.rev, pts: cut(c.pts, cum, s, a) });
      abandoned.push({ id: c.id, z, pts: cut(c.pts, cum, a, b) });
      s = b;
    }
    if (L - s > 0.5) pieces.push({ id: c.id, z, rev: !!c.rev, pts: cut(c.pts, cum, s, L) });
  }
  return { pieces, abandoned };
}

export function groundModel(spots = [], contours = []) {
  const S = (spots || []).filter((s) => s && s.p && Number.isFinite(s.z));
  contours = contourSets(contours).pieces; // (the finished ground: revisions in, what they replace out)
  const C = (contours || []).filter((c) => c && c.pts && c.pts.length >= 2 && Number.isFinite(c.z)).map((c) => ({ z: c.z, segs: segsOf(c.pts) }));
  if (!C.length) return { length: S.length, contours: 0, at: (p) => (S.length ? spotsOnly(S, p) : 0) };
  const fromContours = (p) => {
    const near = C.map((c) => nearestOn(c.segs, p));
    let i1 = 0;
    for (let i = 1; i < near.length; i++) if (near[i].d < near[i1].d) i1 = i;
    const n1 = near[i1], z1 = C[i1].z;
    if (n1.d < 1e-6) return z1;
    const v1 = [n1.q[0] - p[0], n1.q[1] - p[1]];
    // the nearest contour of another level on the far side
    let i2 = -1;
    for (let j = 0; j < C.length; j++) {
      if (j === i1 || Math.abs(C[j].z - z1) < 1e-6) continue;
      const v2 = [near[j].q[0] - p[0], near[j].q[1] - p[1]];
      if (v1[0] * v2[0] + v1[1] * v2[1] >= 0) continue;
      if (i2 < 0 || near[j].d < near[i2].d) i2 = j;
    }
    if (i2 < 0) return z1;
    const d1 = n1.d, d2 = near[i2].d;
    return z1 + (C[i2].z - z1) * (d1 / (d1 + d2));
  };
  // each spot: how far it sits off the contours' ground
  const R = S.map((s) => ({ p: s.p, r: s.z - fromContours(s.p) }));
  const w0 = 1 / (REACH * REACH);
  const at = (p) => {
    const g = fromContours(p);
    if (!R.length) return g;
    let wsum = w0, rsum = 0;
    for (const s of R) { const d2 = (s.p[0] - p[0]) ** 2 + (s.p[1] - p[1]) ** 2; if (d2 < 0.01) return g + s.r; const w = 1 / d2; wsum += w; rsum += w * s.r; }
    return g + rsum / wsum;
  };
  return { length: S.length + C.length, contours: C.length, at };
}
