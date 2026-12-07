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

export function groundModel(spots = [], contours = []) {
  const S = (spots || []).filter((s) => s && s.p && Number.isFinite(s.z));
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
