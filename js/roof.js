// Roofs: { type: 'roof', pts (the plate line: the outside faces of the walls it bears on, a convex
//   outline), plate (top of those walls, from the main floor), thick (the roof assembly, measured square
//   to the roof), pitch (rise per 12; ⅛ to 12), overhang, parapetH, edges: [{ kind: 'eave' | 'gable',
//   parapet?, ph?, pitch? }] }
// The underside of the roof passes through the plate at the plate line; each eave edge has a plane
// rising inward from there at its pitch, and the roof is the lowest of those planes (hips and ridges);
// gable edges stop it (rakes). The top of the roof is the assembly's thickness above the underside.
// A parapet edge has no overhang, and a parapet standing on it, level on top, its height above the
// roof there. With no eave edges the roof is flat; with one, it slopes up from that (low) edge.
// Overlapping roofs make an L, a T and so on: the higher one shows where they overlap (valleys).

import { wallCenter } from './model.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

// An edge's settings (edges saved before 'kind' existed say gable: true).
export const edgeKind = (e) => (e && (e.kind || (e.gable ? 'gable' : 'eave'))) || 'eave';

let geoCache = new WeakMap();
// The plan's walls (every floor's): a parapet is the wall it stands on carried up, as thick as it is
let roofWalls = [];
export function setRoofWalls(walls) { if (walls !== roofWalls) { roofWalls = walls || []; geoCache = new WeakMap(); } }
export const PARAPET_T = 8; // (where no wall is found under a parapet edge)
// The thickness of the wall under a roof edge (its outside face on the plate line, the wall inside it):
// the one along most of the edge, or null
function wallUnder(A, B, nin, c, side = 1) {
  const v = sub(B, A), L = Math.hypot(v[0], v[1]) || 1, t = [v[0] / L, v[1] / L];
  let best = null, bestLen = 0;
  for (const w of roofWalls) {
    if (!w.pts || !(w.thick > 0)) continue;
    const C = wallCenter(w);
    for (let k = 1; k < C.length; k++) {
      const a = C[k - 1], b = C[k], u = sub(b, a), Lu = Math.hypot(u[0], u[1]);
      if (Lu < 1 || Math.abs(cross(t, u)) / Lu > 0.05) continue; // (parallel to the edge)
      const sa = dot(sub(a, A), t), sb = dot(sub(b, A), t), ov = Math.min(L, Math.max(sa, sb)) - Math.max(0, Math.min(sa, sb));
      if (ov <= 0) continue;
      // its centreline half its thickness inside the plate line (side -1: outside it), along the
      // stretch beside the edge
      const at = (sv) => { const k = (sv - sa) / (sb - sa || 1); return [a[0] + u[0] * k, a[1] + u[1] * k]; };
      const lo = Math.max(0, Math.min(sa, sb)), hi = Math.min(L, Math.max(sa, sb));
      const da = dot(nin, at(lo)) - c, db = dot(nin, at(hi)) - c;
      if (Math.abs(da - (side * w.thick) / 2) > 1.5 || Math.abs(db - (side * w.thick) / 2) > 1.5) continue;
      if (ov > bestLen) { bestLen = ov; best = w.thick; }
    }
  }
  return bestLen > Math.min(12, L / 4) ? best : null;
}
export function roofGeometry(roof) {
  let g = geoCache.get(roof);
  if (g) return g;
  const plateLine = roof.pts; // (edge i joins points i and i + 1)
  const edgeAt = (i) => (roof.edges || [])[i] || {};
  const n = plateLine.length, oh = roof.overhang || 0, plate = roof.plate ?? 108, T = roof.thick ?? 10;
  const lines = [];
  for (let i = 0; i < n; i++) {
    const A = plateLine[i], B = plateLine[(i + 1) % n], v = sub(B, A), L = Math.hypot(v[0], v[1]) || 1;
    const e = edgeAt(i);
    lines.push({ i, A, B, nin: [v[1] / L, -v[0] / L], c: 0, gable: edgeKind(e) === 'gable', parapet: !!e.parapet, ph: e.ph ?? roof.parapetH ?? 30, pitch: (e.pitch ?? roof.pitch ?? 4) / 12 });
  }
  // inward normals
  // (from which way the outline goes round, so they're right for any outline, inside corners and all)
  let area2 = 0;
  for (let i = 0; i < n; i++) area2 += cross(plateLine[i], plateLine[(i + 1) % n]);
  for (const l of lines) { if (area2 > 0) l.nin = [-l.nin[0], -l.nin[1]]; l.c = dot(l.nin, l.A); }
  for (const l of lines) if (l.parapet) l.pt = roof.parapetT ?? wallUnder(l.A, l.B, l.nin, l.c) ?? PARAPET_T;
  // (an edge against the face of a wall beyond it — a porch roof meeting the house — stops there:
  // it has no overhang, which would run on through the wall into the room behind)
  for (const l of lines) if (!l.parapet && oh > 0) l.butt = wallUnder(l.A, l.B, l.nin, l.c, -1) != null;
  // roof edge outline: each edge pushed out by the overhang (none at a parapet, or against a wall), corners where neighbours meet
  const outLines = lines.map((l) => ({ ...l, c: l.c - (l.parapet || l.butt ? 0 : oh) }));
  const eave = outLines.map((l, i) => meet(outLines[(i - 1 + n) % n], l) || l.A);
  // planes: the underside, and the top a thickness above it (more, measured upright, the steeper it is)
  const planes = lines.filter((l) => !l.gable).map((l) => {
    const up = T * Math.sqrt(1 + l.pitch * l.pitch);
    return { ...l, under: (p) => plate + l.pitch * (dot(l.nin, p) - l.c), z: (p) => plate + up + l.pitch * (dot(l.nin, p) - l.c) };
  });
  const zAt = (p) => (planes.length ? Math.min(...planes.map((q) => q.z(p))) : plate + T);
  const underAt = (p) => (planes.length ? Math.min(...planes.map((q) => q.under(p))) : plate);
  // each plane's facet: the outline where that plane's top is the lowest
  let facets = planes.map((q) => {
    let poly = eave;
    for (const o of planes) {
      if (o === q) continue;
      // keep where q.z(p) <= o.z(p)
      const kq = q.z([0, 0]), ko = o.z([0, 0]);
      const a = [q.pitch * q.nin[0] - o.pitch * o.nin[0], q.pitch * q.nin[1] - o.pitch * o.nin[1]];
      poly = clipHalf(poly, a, ko - kq);
      if (poly.length < 3) break;
    }
    return { plane: q, poly };
  }).filter((f) => f.poly.length >= 3);
  if (!planes.length) facets = [{ plane: { z: () => plate + T, under: () => plate, pitch: 0 }, poly: eave }]; // flat
  // parapets: level on top, their height above the roof's highest point along their edge
  // parapets: level on top, their height above the roof's highest point (the top of its surface)
  let roofTop = -Infinity;
  for (const f of facets) for (const v of f.poly) roofTop = Math.max(roofTop, f.plane.z(v));
  if (!isFinite(roofTop)) roofTop = Math.max(...plateLine.map(zAt));
  const parapets = lines.filter((l) => l.parapet).map((l) => ({ i: l.i, A: l.A, B: l.B, nin: l.nin, top: roofTop + l.ph, thick: l.pt }));
  g = { roof, plateLine, eave, lines, planes, facets, zAt, underAt, plate, T, parapets, inside: (p) => insideConvex(eave, p) };
  geoCache.set(roof, g);
  return g;
}
function meet(l1, l2) {
  // the point on both lines n·p = c
  const det = l1.nin[0] * l2.nin[1] - l1.nin[1] * l2.nin[0];
  if (Math.abs(det) < 1e-9) return null;
  return [(l1.c * l2.nin[1] - l1.nin[1] * l2.c) / det, (l1.nin[0] * l2.c - l1.c * l2.nin[0]) / det];
}
// The part of a polygon where a·p <= b.
function clipHalf(poly, a, b) {
  const out = [], f = (p) => dot(a, p) - b;
  for (let i = 0; i < poly.length; i++) {
    const P = poly[i], Q = poly[(i + 1) % poly.length], fp = f(P), fq = f(Q);
    if (fp <= 1e-9) out.push(P);
    if ((fp < -1e-9 && fq > 1e-9) || (fp > 1e-9 && fq < -1e-9)) { const t = fp / (fp - fq); out.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]); }
  }
  return out;
}
// Whether p is inside an outline (any outline: a low-slope roof's may turn inward), its edges counting as in
function insideConvex(poly, p) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i], v = sub(b, a), L2 = dot(v, v) || 1, t = Math.max(0, Math.min(1, dot(sub(p, a), v) / L2));
    if (Math.hypot(p[0] - a[0] - v[0] * t, p[1] - a[1] - v[1] * t) < 1e-6) return true;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((p[1] - a[1]) * v[0]) / v[1]) inside = !inside;
  }
  return inside;
}
// An outline in convex pieces: itself, if it is; otherwise triangles (ears clipped off it)
function convexParts(P) {
  const n = P.length;
  let a2 = 0;
  for (let i = 0; i < n; i++) a2 += cross(P[i], P[(i + 1) % n]);
  const turn = (a, b, c) => cross(sub(b, a), sub(c, b)) * Math.sign(a2);
  if (P.every((b, i) => turn(P[(i - 1 + n) % n], b, P[(i + 1) % n]) >= -1e-9)) return [P];
  const V = P.slice(), out = [];
  let guard = 0;
  while (V.length > 3 && guard++ < 1000) {
    let cut = false;
    for (let i = 0; i < V.length; i++) {
      const a = V[(i - 1 + V.length) % V.length], b = V[i], c = V[(i + 1) % V.length];
      if (turn(a, b, c) <= 1e-9) continue;
      const tri = [a, b, c];
      if (V.some((q) => q !== a && q !== b && q !== c && tri.every((x, k) => cross(sub(tri[(k + 1) % 3], x), sub(q, x)) * Math.sign(a2) >= 0))) continue;
      out.push(tri); V.splice(i, 1); cut = true; break;
    }
    if (!cut) break;
  }
  if (V.length >= 3) out.push(V);
  return out;
}

// The roof over a point (its top, or with under: its underside): the highest roof there, or null.
export function roofZ(roofs, p, under = false) {
  let z = null;
  for (const r of roofs) { const g = roofGeometry(r); if (g.inside(p)) { const v = under ? g.underAt(p) : g.zAt(p); if (z == null || v > z) z = v; } }
  return z;
}
// The top of a parapet standing at p (on a roof's parapet edge, within reach of its plate line), or null.
export function parapetTopAt(roofs, p, reach = 1) {
  let top = null;
  for (const r of roofs) for (const q of roofGeometry(r).parapets) if (distSeg(p, q.A, q.B) <= reach && (top == null || q.top > top)) top = q.top;
  return top;
}
// Under the plate line of some roof (so a wall there rises to meet the roof)?
export function underRoof(roofs, p, pad = 1) {
  return roofs.some((r) => { const g = roofGeometry(r); return insideConvex(g.plateLine, p) || g.plateLine.some((q, i) => distSeg(p, q, g.plateLine[(i + 1) % g.plateLine.length]) <= pad); });
}
function distSeg(p, a, b) { const v = sub(b, a), w = sub(p, a), t = Math.max(0, Math.min(1, dot(w, v) / (dot(v, v) || 1))); return Math.hypot(p[0] - a[0] - v[0] * t, p[1] - a[1] - v[1] * t); }

// The walls under the roofs, for a roof plan (drawn dashed): each roof's plate line where the roof
// overhangs it (not at a parapet, nor with no overhang: the roof's own edge is there), and not
// where it runs inside another roof's plate line (between two wings).  [[a, b], ...]
export function roofPlateLines(roofs) {
  const out = [];
  for (const r of roofs) {
    const P = r.pts, n = P.length;
    if (!((r.overhang ?? 12) > 0)) continue;
    const others = roofs.filter((o) => o !== r && o.pts && o.pts.length >= 3);
    for (let i = 0; i < n; i++) {
      if (((r.edges || [])[i] || {}).parapet) continue;
      const a = P[i], b = P[(i + 1) % n], N = 32;
      let run = null;
      for (let k = 0; k <= N; k++) {
        const t = k / N, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        // (a hair in from the ends, so a corner shared with another roof doesn't count as inside it)
        const q = [p[0] + (b[0] - a[0]) * (0.5 - t) * 1e-3, p[1] + (b[1] - a[1]) * (0.5 - t) * 1e-3];
        const ok = !others.some((o) => insideConvex(o.pts, q) && !o.pts.some((v) => Math.hypot(v[0] - q[0], v[1] - q[1]) < 0.5));
        if (ok) { if (!run) run = [p]; else run[1] = p; } else if (run) { if (run[1]) out.push(run); run = null; }
      }
      if (run && run[1]) out.push(run);
    }
  }
  return out;
}

// The roof plan's lines: eaves and rakes (the outlines), hips and ridges (between a roof's facets), and
// valleys (where roofs meet), each only where that roof is the one on top.
//   [{ pts: [a, b], kind: 'eave' | 'rake' | 'hip' | 'valley', roofId }]
export function roofPlanLines(roofs) {
  const out = [];
  const geos = roofs.map(roofGeometry);
  const top = (g, p) => { const z = g.zAt(p); return geos.every((o) => o === g || !o.inside(p) || o.zAt(p) <= z + 0.5); };
  const keep = (g, a, b, kind) => {
    // split into the parts where this roof is on top
    const N = 24;
    let run = null;
    for (let k = 0; k <= N; k++) {
      const t = k / N, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const ok = kind === 'valley' || top(g, p);
      if (ok) { if (!run) run = [p]; else run[1] = p; } else if (run) { if (run[1]) out.push({ pts: run, kind, roofId: g.roof.id }); run = null; }
    }
    if (run && run[1]) out.push({ pts: run, kind, roofId: g.roof.id });
  };
  for (const g of geos) {
    // outline: eaves and rakes (the rake is the gable edge, pushed out by the overhang)
    const n = g.eave.length;
    for (let i = 0; i < n; i++) keep(g, g.eave[i], g.eave[(i + 1) % n], g.lines[i].parapet ? 'parapet' : g.lines[i].gable ? 'rake' : 'eave');
    // parapets: their inner face too (corners where the inner faces meet)
    if (g.parapets.length) {
      const inner = g.lines.map((l) => ({ ...l, c: l.c + (l.parapet ? l.pt : 0) }));
      for (const q of g.parapets) {
        const a = meet(inner[(q.i - 1 + n) % n], inner[q.i]), b = meet(inner[q.i], inner[(q.i + 1) % n]);
        if (a && b) out.push({ pts: [a, b], kind: 'parapet', roofId: g.roof.id });
      }
    }
    // between facets: hips and ridges
    const seen = new Set();
    for (const f of g.facets) {
      for (let i = 0; i < f.poly.length; i++) {
        const a = f.poly[i], b = f.poly[(i + 1) % f.poly.length];
        const onOutline = g.eave.some((q, j) => distSeg(a, q, g.eave[(j + 1) % n]) < 0.01 && distSeg(b, q, g.eave[(j + 1) % n]) < 0.01);
        if (onOutline || Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.5) continue;
        const key = [a, b].map((p) => `${Math.round(p[0] * 4)},${Math.round(p[1] * 4)}`).sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        keep(g, a, b, 'hip');
      }
    }
  }
  // valleys: where two roofs' facets cross, the line along which they're the same height
  for (let i = 0; i < geos.length; i++) for (let j = i + 1; j < geos.length; j++) {
    const parts = (g) => g.facets.flatMap((f) => convexParts(f.poly).map((poly) => ({ plane: f.plane, poly })));
    for (const fa of parts(geos[i])) for (const fb of parts(geos[j])) {
      let poly = fa.poly;
      const P = fb.poly, cb = P.reduce((s, q) => [s[0] + q[0] / P.length, s[1] + q[1] / P.length], [0, 0]);
      for (let k = 0; k < P.length && poly.length >= 3; k++) {
        // keep inside fb (convex): on the same side of each of its edges as its middle
        const A = P[k], B = P[(k + 1) % P.length], nrm = [B[1] - A[1], A[0] - B[0]];
        const sgn = dot(nrm, cb) - dot(nrm, A) > 0 ? -1 : 1; // want sgn·(nrm·p − nrm·A) <= 0
        poly = clipHalf(poly, [sgn * nrm[0], sgn * nrm[1]], sgn * dot(nrm, A));
      }
      if (poly.length < 3) continue;
      const seg = levelLine(poly, (p) => fa.plane.z(p) - fb.plane.z(p));
      if (seg) {
        const mid = [(seg[0][0] + seg[1][0]) / 2, (seg[0][1] + seg[1][1]) / 2], z = fa.plane.z(mid);
        if (geos.every((o, k) => k === i || k === j || !o.inside(mid) || o.zAt(mid) <= z + 0.5)) out.push({ pts: seg, kind: 'valley', roofId: geos[i].roof.id });
      }
    }
  }
  return out;
}
// Where a linear function f is 0 across a convex polygon: the segment, if it crosses.
function levelLine(poly, f) {
  const pts = [];
  for (let i = 0; i < poly.length; i++) {
    const P = poly[i], Q = poly[(i + 1) % poly.length], fp = f(P), fq = f(Q);
    if ((fp <= 0 && fq > 0) || (fp > 0 && fq <= 0)) { const t = fp / (fp - fq); pts.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]); }
  }
  return pts.length >= 2 && Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) > 0.5 ? [pts[0], pts[1]] : null;
}

// The roof as solid pieces for an elevation: [{ pts3: [[x, y, z], ...], kind }]
//   facets (the top), the roof's edge (upright, its thickness deep, where there's no parapet), the
//   soffit (the underside of the overhang, back to the wall), and the outside face of each parapet.
export function roofSolids(roofs) {
  const out = [];
  for (const r of roofs) {
    const g = roofGeometry(r), n = g.eave.length;
    // (a facet's edges along a parapet are behind it: not drawn; skip: indices of edges not to draw)
    const atParapet = (a, b) => g.parapets.some((q) => distSeg(a, q.A, q.B) < 0.75 && distSeg(b, q.A, q.B) < 0.75);
    for (const f of g.facets) {
      const skip = new Set(f.poly.map((p, k) => (atParapet(p, f.poly[(k + 1) % f.poly.length]) ? k : -1)).filter((k) => k >= 0));
      out.push({ pts3: f.poly.map((p) => [p[0], p[1], f.plane.z(p)]), kind: 'facet', roofId: r.id, skip });
    }
    for (let i = 0; i < n; i++) {
      const l = g.lines[i];
      if (l.parapet) continue;
      const A = g.eave[i], B = g.eave[(i + 1) % n], v = sub(B, A), L = Math.hypot(v[0], v[1]) || 1;
      // pieces between the facets' corners along this edge, so heights stay straight on each
      const ts = [0, 1];
      for (const f of g.facets) for (const p of f.poly) if (distSeg(p, A, B) < 0.01) ts.push(dot(sub(p, A), v) / (L * L));
      const uniq = [...new Set(ts.map((t) => Math.round(t * 1e4) / 1e4))].sort((a, b) => a - b);
      for (let k = 1; k < uniq.length; k++) {
        const P = [A[0] + v[0] * uniq[k - 1], A[1] + v[1] * uniq[k - 1]], Q = [A[0] + v[0] * uniq[k], A[1] + v[1] * uniq[k]];
        out.push({ pts3: [[P[0], P[1], g.zAt(P)], [Q[0], Q[1], g.zAt(Q)], [Q[0], Q[1], g.underAt(Q)], [P[0], P[1], g.underAt(P)]], kind: 'edge', roofId: r.id });
      }
      // soffit: from the edge back to the plate line, along the underside
      // (in the same pieces as the edge, so along a gable it follows the rake up to the ridge rather
      // than running level across the end: each piece goes straight back to the plate line)
      if ((r.overhang || 0) > 0) {
        const w = sub(l.B, l.A), Lw2 = dot(w, w) || 1;
        const back = (P) => { const t = Math.max(0, Math.min(1, dot(sub(P, l.A), w) / Lw2)); return [l.A[0] + w[0] * t, l.A[1] + w[1] * t]; };
        // (its ends, where it meets the next piece or the soffit round the corner, are drawn only where
        // the underside folds there, as at a hip; across one sloping underside they're no edge at all)
        const fold = (a, b) => {
          if (g.planes.length < 2) return false;
          const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], u = sub(b, a), Lu = Math.hypot(u[0], u[1]) || 1, nrm = [-u[1] / Lu, u[0] / Lu];
          const which = (p) => { let best = 0; g.planes.forEach((q, j) => { if (q.under(p) < g.planes[best].under(p) - 1e-6) best = j; }); return best; };
          return which([m[0] + nrm[0], m[1] + nrm[1]]) !== which([m[0] - nrm[0], m[1] - nrm[1]]);
        };
        const nb = (j) => g.lines[(j + n) % n];
        for (let k = 1; k < uniq.length; k++) {
          const P = [A[0] + v[0] * uniq[k - 1], A[1] + v[1] * uniq[k - 1]], Q = [A[0] + v[0] * uniq[k], A[1] + v[1] * uniq[k]];
          const pP = back(P), pQ = back(Q), skip = new Set();
          // (shared with the soffit beside it: the next piece of this edge, or the next edge's, unless that's a parapet)
          const sharedStart = k > 1 || !nb(i - 1).parapet, sharedEnd = k < uniq.length - 1 || !nb(i + 1).parapet;
          if (sharedEnd && !fold(Q, pQ)) skip.add(1);
          if (sharedStart && !fold(pP, P)) skip.add(3);
          out.push({ pts3: [[P[0], P[1], g.underAt(P)], [Q[0], Q[1], g.underAt(Q)], [pQ[0], pQ[1], g.underAt(pQ)], [pP[0], pP[1], g.underAt(pP)]], kind: 'soffit', roofId: r.id, skip });
        }
      }
    }
    // a low-slope roof's ceiling is flat, at the highest point of its underside: a parapet band's
    // foot (seen where no wall carries on below it, over a porch) is level there
    const low = g.lines.every((l) => l.gable || l.pitch < 2 / 12), flat = Math.max(...g.plateLine.map((q) => g.underAt(q)));
    const foot = (p) => (low ? flat : g.underAt(p));
    for (const q of g.parapets) {
      // (only its top is drawn: its sides and foot are the wall's)
      out.push({ pts3: [[q.A[0], q.A[1], foot(q.A)], [q.B[0], q.B[1], foot(q.B)], [q.B[0], q.B[1], q.top], [q.A[0], q.A[1], q.top]], kind: 'parapet', roofId: r.id, skip: new Set([0, 1, 3]) });
    }
  }
  return out;
}

// Notes for the roof plan: each parapet's top (T.O.P.), and an arrow down each low slope with its slope.
// [{ kind: 'text', p, text, angle } | { kind: 'arrow', a, b }]
export function roofPlanNotes(roofs, fmt) {
  const out = [];
  for (const r of roofs) {
    const g = roofGeometry(r);
    for (const q of g.parapets) {
      const m = [(q.A[0] + q.B[0]) / 2 + q.nin[0] * (q.thick + 14), (q.A[1] + q.B[1]) / 2 + q.nin[1] * (q.thick + 14)];
      let ang = Math.atan2(q.B[1] - q.A[1], q.B[0] - q.A[0]);
      if (ang > Math.PI / 2 + 0.01) ang -= Math.PI; else if (ang < -Math.PI / 2 - 0.01) ang += Math.PI;
      out.push({ kind: 'text', p: m, text: `T.O.P. ${fmt(Math.round(q.top))}`, angle: ang });
    }
    for (const f of g.facets) {
      const pl = f.plane;
      if (!(pl.pitch > 0) || pl.pitch >= 2 / 12 - 1e-9) continue; // (only low slopes get an arrow)
      const c = f.poly.reduce((s2, p) => [s2[0] + p[0] / f.poly.length, s2[1] + p[1] / f.poly.length], [0, 0]);
      const L = 36, a = [c[0] + pl.nin[0] * L / 2, c[1] + pl.nin[1] * L / 2], b = [c[0] - pl.nin[0] * L / 2, c[1] - pl.nin[1] * L / 2];
      out.push({ kind: 'arrow', a, b });
      const per12 = pl.pitch * 12, frac = { 0.125: '1/8', 0.25: '1/4', 0.375: '3/8', 0.5: '1/2', 0.75: '3/4' }[Math.round(per12 * 1000) / 1000]; // (the note font has no ¼ sign)
      let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (ang > Math.PI / 2 + 0.01) ang -= Math.PI; else if (ang < -Math.PI / 2 - 0.01) ang += Math.PI;
      out.push({ kind: 'text', p: [c[0] + 8 * Math.sin(ang), c[1] - 8 * Math.cos(ang)], text: `${frac ? `${frac}"` : `${+per12.toFixed(2)}"`}:12`, angle: ang, centred: true });
    }
  }
  return out;
}
