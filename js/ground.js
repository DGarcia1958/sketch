// The ground: its level at any plan point, from the contour lines and ground spots (both given from
// the main floor, as patios are).
//
// Through the contours, the ground is the smoothest surface that passes along each at its level
// (bending as little as it can, as surveyors' terrain models do): slopes carry across the
// contours without a crease, and past the highest or lowest one the ground goes on up or down,
// easing off further out. A spot pulls the ground to its own
// level where it is, the pull fading out over five feet or so. With no contours, the ground runs
// smoothly between the spots (each weighted by how near it is); with neither, it's flat at the
// main floor.
//
// groundModel(spots, contours) gives { length, at(p) }: length counts both (none: no ground set).

const REACH = 60; // (how far a spot's pull carries, roughly: half of it at this distance)
const TENSION = 480; // (how far past the contours a slope carries on before it eases off, roughly)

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
  // (worked out on a grid over the contours and some way past them, read between grid points)
  let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
  for (const c of C) for (const g of c.segs) { X0 = Math.min(X0, g[0], g[2]); Y0 = Math.min(Y0, g[1], g[3]); X1 = Math.max(X1, g[0], g[2]); Y1 = Math.max(Y1, g[1], g[3]); }
  const M = Math.max(360, 0.15 * Math.max(X1 - X0, Y1 - Y0));
  X0 -= M; Y0 -= M; X1 += M; Y1 += M;
  const solve = (cell) => {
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
    // (the rest of the points set where the ground bends least overall: the bend measured across
    // three points each way and diagonally, plus a little pull toward level (TENSION) so far from
    // the contours a slope eases off rather than running on forever; at the grid's edge only what
    // lies inside counts, so slopes carry out to it)
    const tw = (cell / TENSION) ** 2;
    // (the measures touching a point make one fixed recipe of its neighbours: worked out once for
    // each kind of place, middle or near an edge, then reused)
    const recipes = new Map();
    const recipeAt = (i, j) => {
      const key = `${Math.min(i, 2)},${Math.min(nx - 1 - i, 2)},${Math.min(j, 2)},${Math.min(ny - 1 - j, 2)}`;
      let R = recipes.get(key);
      if (R) return R;
      const co = new Map();
      const add = (w, pts) => {
        if (pts.some(([ii, jj]) => ii < 0 || jj < 0 || ii >= nx || jj >= ny)) return;
        const ck = pts.reduce((t, [ii, jj, c]) => (ii === i && jj === j ? t + c : t), 0);
        for (const [ii, jj, c] of pts) { const o = (jj - j) * nx + (ii - i); co.set(o, (co.get(o) || 0) + w * ck * c); }
      };
      for (let o = -1; o <= 1; o++) {
        add(1, [[i + o - 1, j, 1], [i + o, j, -2], [i + o + 1, j, 1]]);
        add(1, [[i, j + o - 1, 1], [i, j + o, -2], [i, j + o + 1, 1]]);
      }
      for (const [p, q] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) add(2, [[i + p, j + q, 1], [i + p + 1, j + q, -1], [i + p, j + q + 1, -1], [i + p + 1, j + q + 1, 1]]);
      for (const o of [-1, 0]) { add(tw, [[i + o, j, -1], [i + o + 1, j, 1]]); add(tw, [[i, j + o, -1], [i, j + o + 1, 1]]); }
      const diag = co.get(0) || 0; co.delete(0);
      R = { diag, off: Int32Array.from(co.keys()), v: Float64Array.from(co.values()) };
      recipes.set(key, R);
      return R;
    };
    const rec = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) rec.push(recipeAt(i, j));
    const N = nx * ny;
    // (solved outright: the free points' equations make a banded system, factored once)
    const B = 2 * nx + 2, L = new Float64Array(N * (B + 1)), rhs = new Float64Array(N); // L[k*(B+1) + (k-j)] for j in k-B..k
    for (let k = 0; k < N; k++) {
      if (fixed[k]) { L[k * (B + 1)] = 1; rhs[k] = Z[k]; continue; }
      const R = rec[k];
      L[k * (B + 1)] = R.diag;
      for (let m = 0; m < R.off.length; m++) {
        const o = R.off[m], q = k + o;
        if (fixed[q]) rhs[k] -= R.v[m] * Z[q];
        else if (o < 0) L[k * (B + 1) - o] = R.v[m];
      }
    }
    // Cholesky, in the band
    for (let k = 0; k < N; k++) {
      const kb = k * (B + 1);
      for (let j = Math.max(0, k - B); j < k; j++) {
        const jb = j * (B + 1);
        let t = L[kb + (k - j)];
        for (let i = Math.max(0, k - B); i < j; i++) t -= L[kb + (k - i)] * L[jb + (j - i)];
        L[kb + (k - j)] = t / L[jb];
      }
      let t = L[kb];
      for (let i = Math.max(0, k - B); i < k; i++) t -= L[kb + (k - i)] ** 2;
      L[kb] = Math.sqrt(Math.max(t, 1e-12));
    }
    const y = new Float64Array(N);
    for (let k = 0; k < N; k++) { let t = rhs[k]; for (let i = Math.max(0, k - B); i < k; i++) t -= L[k * (B + 1) + (k - i)] * y[i]; y[k] = t / L[k * (B + 1)]; }
    for (let k = N - 1; k >= 0; k--) { let t = y[k]; for (let i = k + 1; i <= Math.min(N - 1, k + B); i++) t -= L[i * (B + 1) + (i - k)] * Z[i]; Z[k] = t / L[k * (B + 1)]; }
    const at = (p) => {
      const fx = Math.max(0, Math.min(nx - 1.001, (p[0] - X0) / cell)), fy = Math.max(0, Math.min(ny - 1.001, (p[1] - Y0) / cell));
      const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, k = j * nx + i;
      return (Z[k] * (1 - u) + Z[k + 1] * u) * (1 - v) + (Z[k + nx] * (1 - u) + Z[k + nx + 1] * u) * v;
    };
    return { at };
  };
  const surface = solve(Math.max(24, Math.sqrt(((X1 - X0) * (Y1 - Y0)) / 12000)));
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
