// Cut and fill: the revised ground (existing contours with their revisions, and the ground spots: design
// grades) less the existing ground (the existing contours alone), where the grading changes it. Worked
// out on a grid; the building's footprint is left out of the totals and the tint.
import { groundModel, contourSets } from './ground.js';

// Where the ground's been changed: for each revised contour, the area between its revisions and the
// stretch of it they replace (chained end to end into an outline: across the building, where a pair
// of revisions ends at it); and round each ground spot. Outside these the two grounds differ only by
// the small give of the smooth surfaces, not by grading: left out.
function changedAreas(contours, spots) {
  const { pieces, abandoned } = contourSets(contours);
  const byId = new Map(contours.map((c) => [c.id, c]));
  const polys = [];
  for (const id of new Set(abandoned.map((a) => a.id))) {
    const parts = [...abandoned.filter((a) => a.id === id), ...pieces.filter((p) => p.rev && byId.get(p.id) && byId.get(p.id).of === id)].map((p) => p.pts);
    if (parts.length < 2) continue;
    const ring = [...parts.shift()];
    while (parts.length) {
      const end = ring[ring.length - 1];
      let best = 0, flip = false, bd = Infinity;
      parts.forEach((P, k) => {
        const d0 = Math.hypot(P[0][0] - end[0], P[0][1] - end[1]), d1 = Math.hypot(P[P.length - 1][0] - end[0], P[P.length - 1][1] - end[1]);
        if (d0 < bd) { bd = d0; best = k; flip = false; }
        if (d1 < bd) { bd = d1; best = k; flip = true; }
      });
      const P = parts.splice(best, 1)[0];
      ring.push(...(flip ? [...P].reverse() : P));
    }
    polys.push(ring);
  }
  const inPoly = (p, P) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const S = (spots || []).filter((q) => q && q.p);
  return (p) => polys.some((P) => inPoly(p, P)) || S.some((q) => Math.hypot(q.p[0] - p[0], q.p[1] - p[1]) < 120);
}

let cache = null;
// inside(p): whether plan point p is under the building. Returns null without contours, else
// { X0, Y0, cell, nx, ny, D (revised - existing, inches, per cell; NaN under the building), cut, fill (cubic yards) }
export function cutFill(spots, contours, inside, key) {
  contours = (contours || []).filter((c) => c && c.pts && c.pts.length >= 2);
  const existing = contours.filter((c) => !c.rev);
  if (!existing.length) return null;
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i]); // (elements are replaced, never changed, when edited)
  spots = spots || [];
  if (cache && same(cache.spots, spots) && same(cache.contours, contours) && cache.key === key) return cache.out;
  let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
  for (const c of existing) for (const [x, y] of c.pts) { X0 = Math.min(X0, x); Y0 = Math.min(Y0, y); X1 = Math.max(X1, x); Y1 = Math.max(Y1, y); }
  const cell = Math.max(12, Math.sqrt(((X1 - X0) * (Y1 - Y0)) / 120000));
  const nx = Math.max(1, Math.ceil((X1 - X0) / cell)), ny = Math.max(1, Math.ceil((Y1 - Y0) / cell));
  const before = groundModel([], existing), after = groundModel(spots, contours);
  const changed = changedAreas(contours, spots);
  const D = new Float32Array(nx * ny);
  let cut = 0, fill = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const p = [X0 + (i + 0.5) * cell, Y0 + (j + 0.5) * cell];
    if ((inside && inside(p)) || !changed(p)) { D[j * nx + i] = NaN; continue; }
    const dz = after.at(p) - before.at(p);
    D[j * nx + i] = dz;
    if (dz < 0) cut -= dz; else fill += dz;
  }
  const CY = (cell * cell) / 46656; // (cubic inches per inch of depth over a cell, in cubic yards)
  const out = { X0, Y0, cell, nx, ny, D, cut: cut * CY, fill: fill * CY };
  cache = { spots, contours, key, out };
  return out;
}

// The tint, as an image one pixel a cell: red for cut, blue for fill, deeper the deeper (full at 2'),
// clear where it changes by under half an inch.
export function cutFillImage(cf) {
  const cv = document.createElement('canvas');
  cv.width = cf.nx; cv.height = cf.ny;
  const g = cv.getContext('2d'), im = g.createImageData(cf.nx, cf.ny);
  for (let k = 0; k < cf.D.length; k++) {
    const dz = cf.D[k];
    if (!(Math.abs(dz) >= 0.5)) continue;
    const a = Math.min(1, 0.25 + (Math.abs(dz) / 24) * 0.75);
    const c = dz < 0 ? [239, 68, 68] : [59, 130, 246];
    im.data.set([c[0], c[1], c[2], Math.round(a * 150)], k * 4);
  }
  g.putImageData(im, 0, 0);
  return cv;
}
