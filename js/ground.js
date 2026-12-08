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
  const gone = new Map(), ends = [];
  for (const r of list) {
    if (!r.rev || !r.of || !byId.has(r.of)) continue;
    const P = byId.get(r.of).pts, cum = lenOf(P), L = cum[cum.length - 1];
    const a = along(P, cum, r.pts[0]), b = along(P, cum, r.pts[r.pts.length - 1]);
    if (a.d > ON || b.d > ON || Math.abs(a.s - b.s) < 1) {
      // (one end on it only: it carries the contour on, or, paired with another such of the same
      // contour, the two take it round the building, each ending at it: see below)
      if (a.d <= ON || b.d <= ON) ends.push({ of: r.of, s: a.d <= ON ? a.s : b.s });
      continue;
    }
    let s0 = Math.min(a.s, b.s), s1 = Math.max(a.s, b.s);
    const closed = Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 1;
    const iv = closed && s1 - s0 > L / 2 ? [[s1, L], [0, s0]] : [[s0, s1]]; // (round a loop: the shorter way)
    gone.set(r.of, [...(gone.get(r.of) || []), ...iv]);
  }
  // revisions of one contour that each leave it and end elsewhere (at the building, say): taken in
  // pairs along it, each pair replaces the stretch between where they leave it
  const byOf = new Map();
  for (const e of ends) byOf.set(e.of, [...(byOf.get(e.of) || []), e.s]);
  for (const [of, ss] of byOf) {
    ss.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ss.length; i += 2) if (ss[i + 1] - ss[i] > 1) gone.set(of, [...(gone.get(of) || []), [ss[i], ss[i + 1]]]);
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

// (kept for the same spots and contours: working the surface out takes a moment)
const cache = [];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export function groundModel(spots = [], contours = []) {
  spots = spots || []; contours = contours || [];
  const hit = cache.find((c) => same(c.spots, spots) && same(c.contours, contours));
  if (hit) return hit.model;
  const model = buildGround(spots, contours);
  cache.unshift({ spots: spots.slice(), contours: contours.slice(), model });
  if (cache.length > 6) cache.pop();
  return model;
}
function buildGround(spots, contours) {
  const S = (spots || []).filter((s) => s && s.p && Number.isFinite(s.z));
  contours = contourSets(contours).pieces; // (the finished ground: revisions in, what they replace out)
  const C = (contours || []).filter((c) => c && c.pts && c.pts.length >= 2 && Number.isFinite(c.z)).map((c) => ({ z: c.z, segs: segsOf(c.pts) }));
  if (!C.length) return { length: S.length, contours: 0, at: (p) => (S.length ? spotsOnly(S, p) : 0) };
  // The ground as a smooth surface held at each contour's level wherever the contour runs, and as
  // even as it can be between them (each point the average of its neighbours, worked out on a grid
  // over the contours and well past them): it runs evenly from one contour to the next, follows
  // them round the building, and past the last one levels off. Read between grid points.
  let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
  for (const c of C) for (const g of c.segs) { X0 = Math.min(X0, g[0], g[2]); Y0 = Math.min(Y0, g[1], g[3]); X1 = Math.max(X1, g[0], g[2]); Y1 = Math.max(Y1, g[1], g[3]); }
  const M = Math.max(600, 0.5 * Math.max(X1 - X0, Y1 - Y0));
  X0 -= M; Y0 -= M; X1 += M; Y1 += M;
  // (solved first on a grid four times coarser, then twice, each a start for the next: far quicker)
  const solve = (cell, coarse) => {
    const nx = Math.ceil((X1 - X0) / cell) + 1, ny = Math.ceil((Y1 - Y0) / cell) + 1;
    const Z = new Float64Array(nx * ny), fixed = new Uint8Array(nx * ny), sum = new Float64Array(nx * ny), cnt = new Uint16Array(nx * ny);
    // (each contour marks the grid points it passes closest to)
    for (const c of C) for (const [ax, ay, bx, by] of c.segs) {
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (cell / 3)));
      for (let t = 0; t <= n; t++) {
        const i = Math.round((ax + ((bx - ax) * t) / n - X0) / cell), j = Math.round((ay + ((by - ay) * t) / n - Y0) / cell), k = j * nx + i;
        sum[k] += c.z; cnt[k]++;
      }
    }
    for (let k = 0; k < nx * ny; k++) if (cnt[k]) { Z[k] = sum[k] / cnt[k]; fixed[k] = 1; }
    if (coarse) {
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; if (!fixed[k]) Z[k] = coarse.at([X0 + i * cell, Y0 + j * cell]); }
    } else {
      // (a start: each free point at the level of the nearest marked one, spread out ring by ring)
      let ring = []; const got = new Uint8Array(nx * ny);
      for (let k = 0; k < nx * ny; k++) if (fixed[k]) { got[k] = 1; ring.push(k); }
      while (ring.length) { const nxt = []; for (const k of ring) { const i = k % nx; for (const m of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k >= nx ? k - nx : -1, k < nx * (ny - 1) ? k + nx : -1]) if (m >= 0 && !got[m]) { got[m] = 1; Z[m] = Z[k]; nxt.push(m); } } ring = nxt; }
    }
    // (then evened out: each free point toward the average of its neighbours, over and over)
    const W = 1.85;
    for (let it = 0; it < 3000; it++) {
      let moved = 0;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (fixed[k]) continue;
        let a = 0, n = 0;
        if (i > 0) { a += Z[k - 1]; n++; } if (i < nx - 1) { a += Z[k + 1]; n++; }
        if (j > 0) { a += Z[k - nx]; n++; } if (j < ny - 1) { a += Z[k + nx]; n++; }
        const d = (a / n - Z[k]) * W;
        Z[k] += d;
        if (Math.abs(d) > moved) moved = Math.abs(d);
      }
      if (moved < 0.01) break;
    }
    const at = (p) => {
      const fx = Math.max(0, Math.min(nx - 1.001, (p[0] - X0) / cell)), fy = Math.max(0, Math.min(ny - 1.001, (p[1] - Y0) / cell));
      const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, k = j * nx + i;
      return (Z[k] * (1 - u) + Z[k + 1] * u) * (1 - v) + (Z[k + nx] * (1 - u) + Z[k + nx + 1] * u) * v;
    };
    return { at };
  };
  const fine = Math.max(12, Math.sqrt(((X1 - X0) * (Y1 - Y0)) / 60000));
  const surface = solve(fine, solve(fine * 2, solve(fine * 4, null)));
  const fromContours = surface.at;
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
