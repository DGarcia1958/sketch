// Shadows cast by the sun on the model: the model (as the 3D view builds it) seen from the sun, its
// nearest surface to the sun kept on a fine grid (a depth map, drawn in software). A point is in
// shadow when something on that grid lies nearer the sun than it does.
// Model points: [x, -y, z] for plan point (x, y) at height z (from the main floor), as buildScene.

const CELL = 1.5; // (inches across each grid cell, at most)
const MAXN = 2400; // (cells along a side, at most)

// sun: the direction toward the sun (unit, model). Returns (P) => true when model point P is shadowed.
export function shadowTester(scene, sun) {
  if (!scene || !scene.pos || !(sun[2] > 0.01)) return () => false;
  const L = sun;
  // the sun's view: across (u) and up (v) it, and how near the sun (along L)
  let u = [L[1], -L[0], 0]; const lu = Math.hypot(u[0], u[1]);
  u = lu > 1e-6 ? [u[0] / lu, u[1] / lu, 0] : [1, 0, 0];
  const v = [L[1] * u[2] - L[2] * u[1], L[2] * u[0] - L[0] * u[2], L[0] * u[1] - L[1] * u[0]];
  const pos = scene.pos, nv = pos.length / 3 - (scene.nGround || 0); // (the ground only takes shadows)
  const PU = new Float64Array(nv), PV = new Float64Array(nv), PD = new Float64Array(nv);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (let i = 0; i < nv; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    PU[i] = x * u[0] + y * u[1] + z * u[2]; PV[i] = x * v[0] + y * v[1] + z * v[2]; PD[i] = x * L[0] + y * L[1] + z * L[2];
    if (PU[i] < u0) u0 = PU[i]; if (PU[i] > u1) u1 = PU[i]; if (PV[i] < v0) v0 = PV[i]; if (PV[i] > v1) v1 = PV[i];
  }
  if (!(u1 > u0)) return () => false;
  u0 -= 2; v0 -= 2; u1 += 2; v1 += 2;
  const cell = Math.max(CELL, (u1 - u0) / MAXN, (v1 - v0) / MAXN);
  const W = Math.ceil((u1 - u0) / cell) + 1, H = Math.ceil((v1 - v0) / cell) + 1;
  const Z = new Float32Array(W * H).fill(-Infinity);
  // each triangle, filled into the grid (cells whose centres it covers; a thin one, seen edge on from
  // the sun, its edges' cells too, so it still casts)
  for (let t = 0; t + 2 < nv; t += 3) {
    const ax = (PU[t] - u0) / cell, ay = (PV[t] - v0) / cell, bx = (PU[t + 1] - u0) / cell, by = (PV[t + 1] - v0) / cell, cx = (PU[t + 2] - u0) / cell, cy = (PV[t + 2] - v0) / cell;
    const ad = PD[t], bd = PD[t + 1], cd = PD[t + 2];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    const put = (i, j, dd) => { if (i >= 0 && j >= 0 && i < W && j < H) { const k = j * W + i; if (dd > Z[k]) Z[k] = dd; } };
    if (Math.abs(area) > 1e-9) {
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let j = y0; j <= y1; j++) {
        const py = j + 0.5;
        for (let i = x0; i <= x1; i++) {
          const px = i + 0.5;
          const w0 = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / area, w1 = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / area, w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          put(i, j, w0 * ad + w1 * bd + w2 * cd);
        }
      }
    }
    if (Math.abs(area) < 6) for (const [p, q, pd, qd] of [[[ax, ay], [bx, by], ad, bd], [[bx, by], [cx, cy], bd, cd], [[cx, cy], [ax, ay], cd, ad]]) {
      const k = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) * 2));
      for (let s = 0; s <= k; s++) { const f = s / k; put(Math.floor(p[0] + (q[0] - p[0]) * f), Math.floor(p[1] + (q[1] - p[1]) * f), pd + (qd - pd) * f); }
    }
  }
  const BIAS = 1.5;
  return (P) => {
    const pu = P[0] * u[0] + P[1] * u[1] + P[2] * u[2], pv = P[0] * v[0] + P[1] * v[1] + P[2] * v[2], pd = P[0] * L[0] + P[1] * L[1] + P[2] * L[2];
    const i = Math.floor((pu - u0) / cell), j = Math.floor((pv - v0) / cell);
    if (i < 0 || j < 0 || i >= W || j >= H) return false;
    return Z[j * W + i] > pd + BIAS;
  };
}
