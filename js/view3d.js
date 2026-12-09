// The 3D view: the building as a model, built from the plan (walls to the heights the elevations
// give them, openings cut through, roofs), drawn with WebGL2.
//   Look: a white study model, lit by the sun (from the drawing's place, date and time), with shadows.
//   Roof on: roofs and ceilings shown; off: hidden, walls at their full heights (a dollhouse).
//   Orbit: one finger turns it, two pinch to zoom and drag to pan. Walk: tap a spot on the floor to
//   stand there at eye height; drag to look round; pinch to step forward or back.
// Plan points (x, y) with y down the page become model points (x, -y, z), z up, so north stays north.

import { wallCenter, wallPieces, openingsByWall, openingGeom, stairGeom } from './model.js';
import { closestOnPolyline, offsetPolyline } from './geom.js';
import { prepareWalls, preparePartialWalls } from './render.js';
import { heightRules, wallTopAt, floorFootprint } from './elevation.js';
import { roofSolids, roofGeometry } from './roof.js';
import { groundModel } from './ground.js';
import { patioZ, sharedEdge } from './patio.js';
import { sunSetting, sunPosition, sunTimes, sunVector, compassName, clockText, utcOffset } from './sun.js';

const DOOR_HEAD = 80, WIN_SILL = 36, WIN_HEAD = 84, EYE = 64;
const MAT = { wall: 0, roof: 1, roofEdge: 2, ceiling: 3, ground: 4, terrain: 5 }; // (terrain: the shaped ground, gridded)
const LOOKS = {
  white: {
    bg: [0.91, 0.93, 0.95], edge: [0.18, 0.2, 0.24], edgeA: 0.55, amb: 0.5, diff: 0.55, shadows: true,
    colors: [[0.97, 0.96, 0.94], [0.8, 0.78, 0.75], [0.9, 0.89, 0.87], [0.98, 0.98, 0.98], [0.84, 0.87, 0.82], [0.84, 0.87, 0.82]],
  },
};

// ---------- the model ----------
const inPoly = (p, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const a = pts[i], b = pts[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
const segLen = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// site: { floors: [{ level, height, elements }], roofs }
export function buildScene(site, { roof = true, H = 108 } = {}) {
  const datum = (site.floors[0] && site.floors[0].level) || 0;
  const floors = site.floors.map((f) => ({ ...f, level: (f.level || 0) - datum }));
  const roofs = (site.roofs || []).filter((r) => r.pts && r.pts.length >= 3).map((r) => (datum ? { ...r, plate: (r.plate ?? 108) - datum } : r));
  const floorOfId = new Map();
  for (const f of floors) for (const e of f.elements) floorOfId.set(e.id, f);
  const walls = floors.flatMap((f) => f.elements.filter((e) => e.type === 'wall' && e.pts && e.pts.length >= 2));
  const centers = new Map(walls.map((w) => [w.id, wallCenter(w)]));
  const HR = heightRules(roofs, floors, centers, floorOfId);
  const zones = floors.flatMap((f) => f.elements.filter((e) => e.type === 'zone' && e.pts && e.pts.length > 2).map((z) => ({ f, z })));
  const floorOf = (w) => floorOfId.get(w.id) || floors[0];
  const baseAt = (w, p) => { const f = floorOf(w); const z = zones.find((q) => q.f === f && inPoly(p, q.z.pts)); return (f.level || 0) + (z ? z.z.level || 0 : 0); };
  const tallOf = (w) => { const f = floorOf(w); return w.h > 0 ? w.h : f.height > 0 ? f.height : H; };
  // The ground (contours and spots, given from the main floor): with any, it's shaped, and the
  // walls of the lowest floor run down to it as a foundation where it falls away below the floor
  const patios = (site.patios || []).filter((pa) => pa.pts && pa.pts.length >= 3);
  let G = groundModel(site.spots, site.contours);
  // (no contours or spots, but patios: the ground lies flat at the patios' level, as in elevations,
  // when that's below the floor)
  if (!G.length && patios.length) { const g0 = Math.min(0, Math.max(...patios.map((pa) => pa.level || 0))); G = { length: 1, at: () => g0, flat: true }; }
  const shaped = G.length > 0;
  const lowLv = Math.min(...floors.map((f) => f.level || 0));
  const varying = shaped || roofs.length > 0 || floors.some((f) => f.elements.some((e) => e.type === 'ceiling' || (e.type === 'wall' && e.under)));
  const footAt = (w, p) => { const b = baseAt(w, p); return shaped && (floorOf(w).level || 0) <= lowLv + 1 ? Math.min(b, G.at(p)) : b; };
  const dirAt = (w, p) => {
    const c = centers.get(w.id), hit = closestOnPolyline(p, c), a = c[hit.seg], b = c[Math.min(hit.seg + 1, c.length - 1)], L = segLen(a, b) || 1;
    return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  };
  const topAt = (w, p) => { const bot = baseAt(w, p); return wallTopAt(HR, w, p, dirAt(w, p), bot, bot + tallOf(w)); };


  const pos = [], nrm = [], mat = [];
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  const tri = (a, b, c, m) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const L = Math.hypot(n[0], n[1], n[2]);
    if (L < 1e-9) return;
    n = [n[0] / L, n[1] / L, n[2] / L];
    for (const p of [a, b, c]) {
      pos.push(p[0], p[1], p[2]); nrm.push(n[0], n[1], n[2]); mat.push(m);
      if (m !== MAT.ground) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
    }
  };
  const P3 = (q, z) => [q[0], -q[1], z]; // plan point at a height, in model space
  const quad = (a, b, c, d, m) => { tri(a, b, c, m); tri(a, c, d, m); };
  // a polygon (model points) in triangles
  const poly = (pts, m) => { for (const [i, j, k] of earClip(pts)) tri(pts[i], pts[j], pts[k], m); };

  // A length of wall along its centreline c, h either side, from botFn(p) to topFn(p) (plan points).
  // (where its top varies, it's stepped every foot so it follows a roof or sloped ceiling)
  const strip = (c, closed, h, botFn, topFn, caps) => {
    let P = varying ? resample(c, 12) : c.map((q) => [q[0], q[1]]);
    if (P.length < 2) return;
    // (where the top jumps between two steps, as where a low roof's parapet meets a taller roof,
    // find the jump and put a step either side of it, so the wall rises straight up there)
    if (varying && !closed) {
      const out = [P[0]];
      for (let i = 0; i + 1 < P.length; i++) {
        let a = P[i], b = P[i + 1];
        const za = topFn(a), zb = topFn(b), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (Math.abs(za - zb) > 1 && Math.abs(topFn(m) - (za + zb) / 2) > 0.5) {
          for (let k = 0; k < 12 && segLen(a, b) > 0.1; k++) { const q = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (Math.abs(topFn(q) - za) < Math.abs(topFn(q) - zb)) a = q; else b = q; }
          out.push(a, b);
        }
        out.push(P[i + 1]);
      }
      P = out;
    }
    const L = offsetPolyline(P, h, closed), R = offsetPolyline(P, -h, closed);
    const zb = P.map(botFn), zt = P.map(topFn);
    for (let i = 0; i + 1 < P.length; i++) {
      const j = i + 1;
      if (zt[i] - zb[i] < 0.01 && zt[j] - zb[j] < 0.01) continue;
      quad(P3(L[i], zb[i]), P3(L[j], zb[j]), P3(L[j], zt[j]), P3(L[i], zt[i]), MAT.wall);
      quad(P3(R[i], zb[i]), P3(R[j], zb[j]), P3(R[j], zt[j]), P3(R[i], zt[i]), MAT.wall);
      quad(P3(L[i], zt[i]), P3(L[j], zt[j]), P3(R[j], zt[j]), P3(R[i], zt[i]), MAT.wall);
      quad(P3(L[i], zb[i]), P3(L[j], zb[j]), P3(R[j], zb[j]), P3(R[i], zb[i]), MAT.wall);
    }
    if (caps && !closed) for (const k of [0, P.length - 1]) if (zt[k] - zb[k] > 0.01) quad(P3(L[k], zb[k]), P3(R[k], zb[k]), P3(R[k], zt[k]), P3(L[k], zt[k]), MAT.wall);
  };
  // an upright solid on a plan outline (a joint's patch, a junction), its top and foot at each corner
  const solid = (pts, botFn, topFn) => {
    const zb = pts.map(botFn), zt = pts.map(topFn), n = pts.length;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; quad(P3(pts[i], zb[i]), P3(pts[j], zb[j]), P3(pts[j], zt[j]), P3(pts[i], zt[i]), MAT.wall); }
    poly(pts.map((q, i) => P3(q, zt[i])), MAT.wall);
    poly(pts.map((q, i) => P3(q, zb[i])), MAT.wall);
  };

  for (const f of floors) {
    const els = f.elements;
    const prep = prepareWalls(els, true);
    for (const p of prep) {
      const w = p.w;
      strip(p.closed ? p.pts : p.ext, p.closed, p.h, (q) => footAt(w, q), (q) => topAt(w, q), true);
      for (const pa of p.patches) if (pa) solid(pa.inner, (q) => footAt(w, q), (q) => topAt(w, q));
    }
    for (const nd of prep.nodes || []) {
      // (a junction of three or more: as high as the walls meeting there)
      const near = prep.filter((p) => !p.closed && [p.pts[0], p.pts[p.pts.length - 1]].some((q) => segLen(q, nd.E) < 1));
      const w = near[0] && near[0].w;
      if (!w) continue;
      const top = Math.max(...near.map((p) => topAt(p.w, nd.E)));
      solid(nd.inner, (q) => footAt(w, q), () => top);
    }
    // partial-height walls (joined among themselves): their own height
    const pprep = preparePartialWalls(els, true), ptop = (w, q) => baseAt(w, q) + (w.h || 42);
    for (const p of pprep) {
      const w = p.w;
      strip(p.closed ? p.pts : p.ext, p.closed, p.h, (q) => footAt(w, q), (q) => ptop(w, q), true);
      for (const pa of p.patches) if (pa) solid(pa.inner, (q) => footAt(w, q), (q) => ptop(w, q));
    }
    for (const nd of pprep.nodes || []) {
      const near = pprep.filter((p) => !p.closed && [p.pts[0], p.pts[p.pts.length - 1]].some((q) => segLen(q, nd.E) < 1));
      const w = near[0] && near[0].w;
      if (!w) continue;
      const top = Math.max(...near.map((p) => ptop(p.w, nd.E)));
      solid(nd.inner, (q) => footAt(w, q), () => top);
    }
    // the wall over and under the openings: each wall's openings split it into stretches, and in
    // each stretch the wall is filled in between the holes of the openings over it (a high window
    // over a door: wall under the door's head, the window, wall again above it)
    const byId = new Map(els.map((e) => [e.id, e]));
    for (const [wid, ops] of openingsByWall(els, true)) {
      const w = byId.get(wid);
      if (!w || w.type !== 'wall') continue;
      const h = w.thick / 2, top = (q) => (w.partial ? baseAt(w, q) + (w.h || 42) : topAt(w, q));
      // each opening's hole, in inches above the floor (a door's down to the foot of the wall, unless
      // the ground's shaped: then the foundation runs on under it)
      const holes = ops.map((op) => {
        const window = op.kind === 'window', door = op.kind === 'door' || op.kind === 'cased';
        const head = window ? op.head ?? WIN_HEAD : door ? op.head ?? DOOR_HEAD : op.head;
        const lo = window ? op.sill ?? WIN_SILL : shaped ? 0 : -Infinity;
        return { s0: Math.min(op.s0, op.s1), s1: Math.max(op.s0, op.s1), lo, hi: head != null && head > 0 ? head : Infinity };
      });
      const cuts = [...new Set(holes.flatMap((o) => [o.s0, o.s1]))].sort((a, b) => a - b);
      for (let i = 1; i < cuts.length; i++) {
        const sa = cuts[i - 1], sb = cuts[i];
        if (sb - sa < 0.1) continue;
        const over = holes.filter((o) => o.s0 <= sa + 1e-6 && o.s1 >= sb - 1e-6).sort((a, b) => a.lo - b.lo);
        if (!over.length) continue;
        const g = openingGeom({ s0: sa, s1: sb }, w), c = [g.a, g.b];
        // the solid bands: below the lowest hole, between holes, above the highest
        const bands = [];
        let z = -Infinity;
        for (const o of over) { if (o.lo > z) bands.push([z, o.lo]); z = Math.max(z, o.hi); }
        if (z < Infinity) bands.push([z, Infinity]);
        for (const [lo, hi] of bands) {
          const zb = (q) => Math.max(footAt(w, q), lo === -Infinity ? -Infinity : baseAt(w, q) + lo);
          const zt = (q) => Math.max(zb(q), Math.min(top(q), hi === Infinity ? Infinity : baseAt(w, q) + hi));
          if (c.every((q) => zt(q) - zb(q) < 0.01)) continue;
          strip(c, false, h, zb, zt, false);
        }
      }
    }
  }

  // stairs: a solid step for each tread, closed in down to the floor it starts on
  for (const f of floors) for (const el of f.elements) {
    if (el.type !== 'stair' || !el.p) continue;
    const g = stairGeom(el), base = f.level || 0;
    const box = (s0, s1, zb, zt) => {
      const c = [g.at(s0, -g.hw), g.at(s1, -g.hw), g.at(s1, g.hw), g.at(s0, g.hw)];
      for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quad(P3(c[i], zb), P3(c[j], zb), P3(c[j], zt), P3(c[i], zt), MAT.wall); }
      quad(...c.map((q) => P3(q, zt)), MAT.wall); quad(...c.map((q) => P3(q, zb)), MAT.wall);
    };
    for (let k = 0; k < g.treads; k++) box(k * g.tread, (k + 1) * g.tread, base, base + (k + 1) * g.rh);
  }

  // the floor of each upper storey: a slab under everything inside its walls, from its level down to
  // the ceiling of the floor below (at least an inch, at most a foot thick)
  const ground0 = Math.min(...floors.map((f) => f.level || 0));
  for (const f of floors) {
    const lv = f.level || 0;
    if (lv <= ground0 + 1) continue;
    // (the stairs coming up to it: open over their whole run)
    const holes = floors.flatMap((g) => g.elements.filter((e) => e.type === 'stair' && e.p && Math.abs((g.level || 0) + stairGeom(e).rise - lv) < 3).map((e) => stairGeom(e).outline));
    const fp = floorFootprint(f.elements, holes);
    if (!fp) continue;
    const below = floors.filter((g) => (g.level || 0) < lv).reduce((a, g) => (!a || g.level > a.level ? g : a), null);
    const belowTop = below ? (below.level || 0) + (below.height > 0 ? below.height : H) : lv - 12;
    const bz = lv - Math.min(12, Math.max(1, lv - belowTop));
    for (const [ax, ay, bx, by] of fp.rects) {
      // (a hair above the level, clear of the tops of the walls below)
      quad(P3([ax, ay], lv + 0.05), P3([bx, ay], lv + 0.05), P3([bx, by], lv + 0.05), P3([ax, by], lv + 0.05), MAT.ceiling);
      quad(P3([ax, ay], bz), P3([bx, ay], bz), P3([bx, by], bz), P3([ax, by], bz), MAT.ceiling);
    }
    // (its edges, so it reads as a floor with thickness where it stops: at the stair and open areas)
    for (const [ax, ay, bx, by] of fp.edges) quad(P3([ax, ay], bz), P3([bx, by], bz), P3([bx, by], lv + 0.05), P3([ax, ay], lv + 0.05), MAT.ceiling);
  }

  if (roof) {
    // (the roof's edges and soffits; its parapets are the walls under them, carried up)
    for (const s of roofSolids(roofs)) if (s.kind === 'edge' || s.kind === 'soffit') poly(s.pts3.map((q) => [q[0], -q[1], q[2]]), MAT.roofEdge);
    for (const r of roofs) {
      const g = roofGeometry(r);
      // its top and underside, stopped an inch inside each parapet edge (an outline drawn a hair
      // outside the walls' faces would otherwise show the roof's edge through them)
      const gi = g.lines.some((l) => l.parapet) ? roofGeometry({ ...r, pts: insetOutline(g.lines, 1) }) : g;
      for (const fc of gi.facets) {
        poly(fc.poly.map((q) => [q[0], -q[1], fc.plane.z(q)]), MAT.roof);
        poly(fc.poly.map((q) => [q[0], -q[1], fc.plane.under(q)]), MAT.roofEdge);
      }
      // a roof whose ceiling stays at the floor's height: a flat ceiling under it, on the floor it covers
      if (r.ceiling === 'default') {
        const f = floors.reduce((best, fl) => { const t = (fl.level || 0) + (fl.height > 0 ? fl.height : H); return !best || Math.abs(t - g.plate) < Math.abs(best.t - g.plate) ? { fl, t } : best; }, null);
        if (f) poly(g.plateLine.map((q) => P3(q, f.t)), MAT.ceiling);
      }
    }
    // ceiling areas (flat or sloped; those following the roof are its underside)
    for (const f of floors) for (const c of f.elements) {
      if (c.type !== 'ceiling' || !c.pts || c.pts.length < 3 || c.kind === 'roof') continue;
      const base = f.level || 0;
      let zf = () => base + (c.h || 96);
      if (c.kind === 'sloped') {
        const k = c.low || 0, A = c.pts[k % c.pts.length], B = c.pts[(k + 1) % c.pts.length], L = segLen(A, B) || 1;
        zf = (q) => base + (c.h || 96) + ((c.pitch || 0) / 12) * Math.abs(((q[0] - A[0]) * (B[1] - A[1]) - (q[1] - A[1]) * (B[0] - A[0])) / L);
      }
      poly(c.pts.map((q) => P3(q, zf(q))), MAT.ceiling);
    }
  }

  // Patios and decks: a patio is a slab, its top as set (sloping to drain), its sides down to the
  // ground (at least its thickness); a deck is its top and framing band, open under, on posts at
  // its corners down to the ground
  for (const pa of patios) {
    const P = pa.pts, n = P.length, top = (q) => patioZ(pa, q), deck = pa.kind === 'deck';
    const band = deck ? pa.deckThick ?? 12 : pa.thick || 4;
    const under = (q) => (deck ? top(q) - band : Math.min(top(q) - band, G.at(q)));
    poly(P.map((q) => P3(q, top(q))), MAT.ceiling);
    if (deck) poly(P.map((q) => P3(q, top(q) - band)), MAT.wall);
    for (let i = 0; i < n; i++) {
      { const o = sharedEdge(pa, i, patios); if (o && (o.kind === 'deck') === deck) continue; } // (no side where it meets another slab)
      const a = P[i], b = P[(i + 1) % n], k = Math.max(1, Math.ceil(segLen(a, b) / 12));
      for (let j = 0; j < k; j++) {
        const q0 = [a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k], q1 = [a[0] + ((b[0] - a[0]) * (j + 1)) / k, a[1] + ((b[1] - a[1]) * (j + 1)) / k];
        quad(P3(q0, under(q0)), P3(q1, under(q1)), P3(q1, top(q1)), P3(q0, top(q0)), MAT.wall);
      }
    }
    if (deck) for (let i = 0; i < n; i++) {
      // (a post, 6" square, just in from each corner, from the framing down to the ground)
      const q = P[i], c = [0, 0]; for (const r of P) { c[0] += r[0] / n; c[1] += r[1] / n; }
      const L = segLen(q, c) || 1, m = [q[0] + ((c[0] - q[0]) / L) * 6, q[1] + ((c[1] - q[1]) / L) * 6];
      const zt = top(m) - band, zb = Math.min(G.at(m), zt);
      if (zt - zb < 1) continue;
      const sq = [[m[0] - 3, m[1] - 3], [m[0] + 3, m[1] - 3], [m[0] + 3, m[1] + 3], [m[0] - 3, m[1] + 3]];
      solid(sq, () => zb, () => zt);
    }
  }

  if (!pos.length) return null;
  // the ground, well past the building (last: it takes shadows but casts none)
  const lowest = Math.min(...floors.map((f) => f.level || 0)), pad = Math.max(360, (x1 - x0 + y1 - y0) * 0.6), gz = lowest - 0.05;
  const g0 = pos.length / 3;
  if (!shaped) quad([x0 - pad, y0 - pad, gz], [x1 + pad, y0 - pad, gz], [x1 + pad, y1 + pad, gz], [x0 - pad, y1 + pad, gz], MAT.ground);
  else terrain(x0 - pad, -(y1 + pad), x1 + pad, -(y0 - pad));
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), mat: new Float32Array(mat), box: { x0, y0, z0: Math.min(z0, lowest), x1, y1, z1 }, lowest, levels: floors.map((f) => f.level || 0), nGround: pos.length / 3 - g0, shaped: shaped && !G.flat, groundBox: [x0 - pad, -(y1 + pad), x1 + pad, -(y0 - pad)] };

  // The shaped ground over a plan rectangle: a grid following the ground's level, smooth-shaded,
  // dropping under the lowest floor (whose floor is a slab at its level, inside its walls)
  function terrain(X0, Y0, X1, Y1) {
    const low = floors.filter((f) => (f.level || 0) <= lowLv + 1);
    const fps = low.map((f) => floorFootprint(f.elements, [], 4)).filter(Boolean); // (the slab kept 2" in from the walls' outer faces)
    const inside = (q) => fps.some((fp) => fp.contains(q));
    for (const fp of fps) for (const [ax, ay, bx, by] of fp.rects) quad(P3([ax, ay], gz), P3([bx, ay], gz), P3([bx, by], gz), P3([ax, by], gz), MAT.ground);
    const cell = Math.max(12, Math.sqrt(((X1 - X0) * (Y1 - Y0)) / 40000));
    const nx = Math.ceil((X1 - X0) / cell), ny = Math.ceil((Y1 - Y0) / cell);
    const Z = new Float32Array((nx + 1) * (ny + 1)), IN = new Uint8Array((nx + 1) * (ny + 1));
    const at = (i, j) => [X0 + i * cell, Y0 + j * cell];
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const q = at(i, j), k = j * (nx + 1) + i;
      let g = G.at(q);
      const pa = patios.find((x) => inPoly(q, x.pts));
      if (pa) g = Math.min(g, patioZ(pa, q) - (pa.kind === 'deck' ? 1 : 2)); // (kept under a patio's top)
      IN[k] = inside(q) ? 1 : 0;
      Z[k] = IN[k] ? Math.min(g, gz - 1) : g;
    }
    const zAt = (i, j) => Z[Math.max(0, Math.min(ny, j)) * (nx + 1) + Math.max(0, Math.min(nx, i))];
    const vert = (i, j) => {
      const q = at(i, j), z = zAt(i, j);
      // (its normal from the slope across its neighbours; plan y runs the other way in the model)
      const dx = (zAt(i + 1, j) - zAt(i - 1, j)) / (2 * cell), dy = -(zAt(i, j + 1) - zAt(i, j - 1)) / (2 * cell), L = Math.hypot(dx, dy, 1);
      pos.push(q[0], -q[1], z); nrm.push(-dx / L, -dy / L, 1 / L); mat.push(G.flat ? MAT.ground : MAT.terrain);
    };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * (nx + 1) + i;
      if (IN[k] && IN[k + 1] && IN[k + nx + 1] && IN[k + nx + 2]) continue; // (under the floor slab)
      // (wound to face up in the model, where plan y is turned over)
      vert(i, j); vert(i, j + 1); vert(i + 1, j + 1);
      vert(i, j); vert(i + 1, j + 1); vert(i + 1, j);
    }
  }
}

// A roof's outline with its parapet edges moved in by d (each corner where its two edges' lines meet).
function insetOutline(lines, d) {
  const n = lines.length, L = lines.map((l) => ({ nin: l.nin, c: l.c + (l.parapet ? d : 0) }));
  return L.map((l2, i) => {
    const l1 = L[(i - 1 + n) % n], det = l1.nin[0] * l2.nin[1] - l1.nin[1] * l2.nin[0];
    if (Math.abs(det) < 1e-9) return lines[i].A; // (in line: leave the corner)
    return [(l1.c * l2.nin[1] - l1.nin[1] * l2.c) / det, (l1.nin[0] * l2.c - l1.c * l2.nin[0]) / det];
  });
}

// A polyline with points added so no run is longer than step.
function resample(c, step) {
  const out = [c[0]];
  for (let i = 1; i < c.length; i++) {
    const a = c[i - 1], b = c[i], n = Math.max(1, Math.ceil(segLen(a, b) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

// Triangles for a polygon in 3D (flat or nearly): ears clipped off it, seen square to its plane.
function earClip(P) {
  let pts = P;
  if (pts.length > 3 && segLen(pts[0], pts[pts.length - 1]) < 1e-6 && Math.abs(pts[0][2] - pts[pts.length - 1][2]) < 1e-6) pts = pts.slice(0, -1);
  const n = pts.length;
  if (n < 3) return [];
  // its normal (Newell), and the two axes to see it by
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); }
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const [i0, i1] = az >= ax && az >= ay ? [0, 1] : ax >= ay ? [1, 2] : [2, 0];
  const Q = pts.map((p) => [p[i0], p[i1]]);
  let a2 = 0;
  for (let i = 0; i < n; i++) a2 += Q[i][0] * Q[(i + 1) % n][1] - Q[(i + 1) % n][0] * Q[i][1];
  const sg = Math.sign(a2) || 1;
  const cr = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * sg;
  const V = [...Array(n).keys()], out = [];
  let guard = 0;
  while (V.length > 3 && guard++ < 5000) {
    let cut = false;
    for (let k = 0; k < V.length; k++) {
      const ia = V[(k - 1 + V.length) % V.length], ib = V[k], ic = V[(k + 1) % V.length];
      const a = Q[ia], b = Q[ib], c = Q[ic];
      if (cr(a, b, c) <= 1e-9) continue;
      let inside = false;
      for (const iq of V) {
        if (iq === ia || iq === ib || iq === ic) continue;
        const q = Q[iq];
        if (cr(a, b, q) >= 0 && cr(b, c, q) >= 0 && cr(c, a, q) >= 0) { inside = true; break; }
      }
      if (inside) continue;
      out.push([ia, ib, ic]); V.splice(k, 1); cut = true; break;
    }
    if (!cut) break; // (a twisted outline: fan the rest)
  }
  for (let k = 1; k + 1 < V.length; k++) out.push([V[0], V[k], V[k + 1]]);
  return out;
}

// ---------- matrices (column-major) ----------
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
function ortho(l, r, b, t, n, f) {
  return new Float32Array([2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, -2 / (f - n), 0, -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1]);
}
const v3sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const v3cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const v3norm = (a) => { const L = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / L, a[1] / L, a[2] / L]; };
const v3dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function lookAt(eye, at, up) {
  const z = v3norm(v3sub(eye, at)), x = v3norm(v3cross(up, z)), y = v3cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -v3dot(x, eye), -v3dot(y, eye), -v3dot(z, eye), 1]);
}
function mul4(a, b) {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; }
  return o;
}

// ---------- WebGL ----------
const SCENE_VS = `#version 300 es
in vec3 aPos; in vec3 aNrm; in float aMat;
uniform mat4 uVP; uniform mat4 uLightVP; uniform vec3 uSun; uniform vec3 uCam;
out vec3 vPos; out vec3 vNrm; flat out int vMat; out vec4 vLight;
void main() {
  vPos = aPos; vNrm = aNrm; vMat = int(aMat + 0.5);
  vec3 nn = dot(aNrm, uSun) < 0.0 ? -aNrm : aNrm;
  vLight = uLightVP * vec4(aPos + nn * 4.0, 1.0);
  // (roofs and ceilings sit a hair further off than they are, so where one ends flush on a wall's face
  //  the wall is what's seen, not a flicker of both)
  vec3 p = aPos;
  if (vMat >= 1 && vMat <= 3) p += normalize(aPos - uCam) * 0.35;
  gl_Position = uVP * vec4(p, 1.0);
}`;
const SCENE_FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNrm; flat in int vMat; in vec4 vLight;
uniform vec3 uCam; uniform vec3 uSun; uniform vec3 uColors[6]; uniform float uAmb; uniform float uDiff;
uniform float uGrid; uniform vec3 uGridC;
uniform int uShadows; uniform highp sampler2D uShadow; uniform float uTexel;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
void main() {
  vec3 n = normalize(vNrm);
  if (dot(n, uCam - vPos) < 0.0) n = -n;
  float lit = 1.0;
  if (uShadows == 1) {
    vec3 sc = vLight.xyz / vLight.w * 0.5 + 0.5;
    if (sc.x > 0.0 && sc.x < 1.0 && sc.y > 0.0 && sc.y < 1.0 && sc.z < 1.0) {
      float s = 0.0;
      for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) s += (sc.z - 0.0008 > texture(uShadow, sc.xy + vec2(x, y) * uTexel).r) ? 0.0 : 1.0;
      lit = s / 9.0;
    }
  }
  float df = max(dot(n, uSun), 0.0) * lit;
  // (a soft fill from the other side, and a little more from the sky, so shade isn't flat)
  float fill = 0.12 * max(dot(n, normalize(vec3(-uSun.x, -uSun.y, 0.6))), 0.0) + 0.06 * n.z;
  vec3 c = uColors[vMat] * (uAmb + fill + uDiff * df);
  // the shaped ground: a grid square in plan, draped over it so it bends with the grade (fading out
  // in the distance, where its lines would crowd together)
  if (vMat == 5 && uGrid > 0.0) {
    vec2 g = vPos.xy / uGrid, w = max(fwidth(g), vec2(1e-4));
    vec2 f = abs(fract(g - 0.5) - 0.5) / w;
    float l = 1.0 - min(min(f.x, f.y), 1.0);
    l *= clamp(1.0 - (max(w.x, w.y) - 0.12) / 0.2, 0.0, 1.0);
    c = mix(c, uGridC, l * 0.28);
  }
  oColor = vec4(c, 1.0);
  oNormal = vec4(n * 0.5 + 0.5, 1.0);
}`;
const SHADOW_VS = `#version 300 es
in vec3 aPos; uniform mat4 uLightVP;
void main() { gl_Position = uLightVP * vec4(aPos, 1.0); }`;
const SHADOW_FS = `#version 300 es
precision mediump float; out vec4 o; void main() { o = vec4(1.0); }`;
const QUAD_VS = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;
// Edges where the surface turns (normals differ) or steps (depth jumps), and round the outline.
const EDGE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uColor; uniform sampler2D uNormal; uniform highp sampler2D uDepth;
uniform vec2 uPx; uniform float uNear; uniform float uFar; uniform vec3 uEdge; uniform float uEdgeA; uniform vec3 uBg;
out vec4 o;
float lin(float d) { float z = d * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
void main() {
  float d0 = texture(uDepth, vUv).r;
  bool bg0 = d0 >= 1.0;
  vec3 n0 = texture(uNormal, vUv).xyz * 2.0 - 1.0;
  float z0 = lin(d0);
  float e = 0.0;
  vec2 offs[4] = vec2[4](vec2(uPx.x, 0.0), vec2(-uPx.x, 0.0), vec2(0.0, uPx.y), vec2(0.0, -uPx.y));
  float zs[4];
  for (int i = 0; i < 4; i++) {
    float d = texture(uDepth, vUv + offs[i]).r;
    bool bg = d >= 1.0;
    if (bg != bg0) { if (!bg0) e = 1.0; zs[i] = z0; continue; }
    zs[i] = lin(d);
    if (bg0) continue;
    vec3 n = texture(uNormal, vUv + offs[i]).xyz * 2.0 - 1.0;
    if (dot(n, n0) < 0.85) e = 1.0;
  }
  if (!bg0) {
    float lap = abs(zs[0] + zs[1] - 2.0 * z0) + abs(zs[2] + zs[3] - 2.0 * z0);
    if (lap > 0.012 * z0) e = 1.0;
  }
  vec3 c = bg0 ? uBg : texture(uColor, vUv).rgb;
  o = vec4(mix(c, uEdge, e * uEdgeA), 1.0);
}`;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const nU = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < nU; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name); }
  return { p, u };
}

export function create3DView(container, { getSite, getKey, getSun, setSun, onClose, onMode, toast, getTitle }) {
  container.innerHTML = `
    <div class="bar3d">
      <button class="btn" data-a="close" title="Back to the plan">◀︎ Plan</button>
      <div class="seg seg3d" data-g="layout"><button data-v="full">Full screen</button><button data-v="split">Side by side</button></div>
      <button class="btn" data-a="roof"></button>
      <button class="btn" data-a="grid" hidden></button>
      <div class="seg seg3d" data-g="nav"><button data-v="orbit">Orbit</button><button data-v="walk">Walk</button></div>
      <button class="btn" data-a="reset">Reset view</button>
      <button class="btn" data-a="sun">Sun…</button>
      <div class="seg seg3d" data-g="spin" title="How fast the recording turns: seconds for one full turn"><button data-v="40">Slow</button><button data-v="20">Medium</button><button data-v="10">Fast</button></div>
      <button class="btn rec3d" data-a="rec">● Record</button>
      <span class="hint3d"></span>
    </div>
    <div class="stage3d"><canvas></canvas>
      <div class="sun3d" hidden>
        <label>Location <input type="text" data-s="loc" inputmode="text" placeholder="35.687, -105.938" title="Latitude, longitude (as copied from a map)"></label>
        <label>Date <input type="date" data-s="date"></label>
        <input type="range" data-s="time" min="0" max="1440" step="5">
        <div class="sunread"></div>
      </div>
    </div>`;
  const canvas = container.querySelector('canvas'), stage = container.querySelector('.stage3d');
  const hint = container.querySelector('.hint3d'), recBtn = container.querySelector('[data-a="rec"]');
  const st = { layout: 'full', look: 'white', roof: true, grid: true, nav: 'orbit' };
  try { Object.assign(st, JSON.parse(localStorage.getItem('sketch3d') || '{}')); } catch (_) { /* (none saved) */ }
  st.nav = 'orbit'; st.look = 'white'; // (the white study model only, now)
  if (!['40', '20', '10'].includes(st.spin)) st.spin = '40';
  const save = () => localStorage.setItem('sketch3d', JSON.stringify({ layout: st.layout, look: st.look, roof: st.roof, grid: st.grid, spin: st.spin }));

  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
  let ok = !!gl;
  let progScene, progShadow, progEdge, quadBuf, vao = null, nVerts = 0, scene = null;
  let fb = null, shadow = null;
  if (ok) {
    try {
      progScene = compile(gl, SCENE_VS, SCENE_FS);
      progShadow = compile(gl, SHADOW_VS, SHADOW_FS);
      progEdge = compile(gl, QUAD_VS, EDGE_FS);
    } catch (err) { console.error(err); ok = false; }
  }
  if (ok) {
    quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    // the shadow map
    const SM = 2048, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SM, SM, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    shadow = { size: SM, tex, fb: f };
  }
  if (!ok) stage.insertAdjacentHTML('beforeend', '<div class="msg3d">This device can’t show the 3D view (it needs WebGL 2).</div>');

  // the frame drawn into first: colour, normals and depth
  function ensureTargets(w, h) {
    if (fb && fb.w === w && fb.h === h) return;
    if (fb) { gl.deleteFramebuffer(fb.f); for (const t of [fb.color, fb.normal, fb.depth]) gl.deleteTexture(t); }
    const mk = (ifmt, fmt, type) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, null);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      return t;
    };
    const color = mk(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE), normal = mk(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE), depth = mk(gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT);
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, normal, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    fb = { f, w, h, color, normal, depth };
  }

  // ----- camera -----
  const cam = { yaw: -2.2, pitch: 0.5, dist: 600, target: [0, 0, 60], eye: [0, 0, EYE], wyaw: 0, wpitch: 0 };
  let viewMats = null;
  function resetCamera() {
    if (!scene) return;
    const b = scene.box, c = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2];
    const R = Math.hypot(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0) / 2 || 120;
    Object.assign(cam, { yaw: -2.2, pitch: 0.55, dist: R * 2.6, target: c });
    st.nav = 'orbit'; syncBar();
  }
  function eyeAndAt() {
    if (st.nav === 'walk') {
      const d = [Math.cos(cam.wpitch) * Math.cos(cam.wyaw), Math.cos(cam.wpitch) * Math.sin(cam.wyaw), Math.sin(cam.wpitch)];
      return { eye: cam.eye, at: [cam.eye[0] + d[0], cam.eye[1] + d[1], cam.eye[2] + d[2]] };
    }
    const t = cam.target, cp = Math.cos(cam.pitch);
    return { eye: [t[0] + cam.dist * cp * Math.cos(cam.yaw), t[1] + cam.dist * cp * Math.sin(cam.yaw), t[2] + cam.dist * Math.sin(cam.pitch)], at: t };
  }

  // ----- recording a movie: a slow orbit, from the view as set, into a video of the canvas -----
  // (only the canvas is recorded: the model, never the buttons or panels over it)
  let rec = null; // { mr, chunks, type, t0, yaw0, loop }
  function recType() {
    if (typeof MediaRecorder === 'undefined') return null;
    for (const t of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']) if (MediaRecorder.isTypeSupported(t)) return t;
    return '';
  }
  function startRec() {
    const type = recType();
    if (type == null || !canvas.captureStream) { toast && toast('This browser can\'t record video'); return; }
    if (st.nav === 'walk' || walkArm) { walkArm = false; st.nav = 'orbit'; } // (the orbit turns round the model)
    let mr;
    try { mr = new MediaRecorder(canvas.captureStream(30), { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 8e6 }); }
    catch (err) { console.error(err); toast && toast('Couldn\'t start recording'); return; }
    const r = rec = { mr, chunks: [], type: mr.mimeType || type || 'video/mp4', t0: performance.now(), last: performance.now() };
    mr.ondataavailable = (ev) => { if (ev.data && ev.data.size) r.chunks.push(ev.data); }; // (the last piece comes after Stop)
    mr.start(1000);
    const spin = (now) => {
      if (!rec) return;
      // (turning by the time passed, so it's the same speed however fast frames come; a drag still tilts)
      cam.yaw += ((now - rec.last) / 1000) * (2 * Math.PI / (+st.spin || 40)); // (st.spin: seconds a turn; it can change mid-recording)
      rec.last = now;
      const secs = Math.floor((now - rec.t0) / 1000);
      recBtn.textContent = `■ Stop ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      dirty = true; draw();
      rec.loop = requestAnimationFrame(spin);
    };
    rec.loop = requestAnimationFrame(spin);
    syncBar();
  }
  function stopRec(keep = true) {
    if (!rec) return;
    const r = rec; rec = null;
    cancelAnimationFrame(r.loop);
    r.mr.onstop = () => {
      syncBar(); redraw();
      if (!keep || !r.chunks.length) return;
      const type = r.type.split(';')[0], ext = /mp4/.test(type) ? 'mp4' : 'webm';
      const n = new Date(), p2 = (x) => String(x).padStart(2, '0'), stamp = `${n.getFullYear()}-${p2(n.getMonth() + 1)}-${p2(n.getDate())} ${p2(n.getHours())}.${p2(n.getMinutes())}`; // (local time)
      const name = `${(getTitle && getTitle()) || 'Sketch'} orbit ${stamp}.${ext}`.replace(/[\\/:*?"<>|]/g, '-');
      offerMovie(new File(r.chunks, name, { type }));
    };
    r.mr.stop();
    syncBar();
  }
  // The share sheet (Save Video, AirDrop, Messages…); a download where there's none. (If the browser
  // wants a fresh tap for it, the button offers it again.)
  let movie = null;
  async function shareMovie() {
    if (!movie) return;
    const f = movie;
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f], title: f.name }); movie = null; syncBar(); return; }
      catch (err) {
        if (err && err.name === 'AbortError') { movie = null; syncBar(); return; } // (they closed the sheet)
        if (err && err.name === 'NotAllowedError') { syncBar(); toast && toast('Tap Share video to send it'); return; }
        console.error(err);
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    movie = null; syncBar();
  }
  function offerMovie(f) { movie = f; syncBar(); shareMovie(); }

  // ----- drawing -----
  let dirty = true, raf = 0, open = false, lastKey = null, rebuildTimer = 0;
  // ----- the sun: from the drawing's place, a date and a time of day -----
  const sunPanel = container.querySelector('.sun3d'), sunRead = sunPanel.querySelector('.sunread');
  const fLoc = sunPanel.querySelector('[data-s="loc"]'), fDate = sunPanel.querySelector('[data-s="date"]'), fTime = sunPanel.querySelector('[data-s="time"]');
  let SUN = v3norm([0.55, -0.45, 0.9]), sunUp = true;
  function sunState() {
    const s = (getSun && getSun()) || {};
    return { ...sunSetting(s), north: s.north || 0 };
  }
  function updateSun(fill) {
    const s = sunState(), [y, m, d] = s.date.split('-').map(Number);
    const p = sunPosition(s.lat, s.lon, y, m, d, s.time);
    sunUp = p.alt > 0.5;
    SUN = sunUp ? v3norm(sunVector(p.alt, p.az, s.north)) : [0, 0, 1];
    const tt = sunTimes(s.lat, s.lon, y, m, d), z = utcOffset(s.lat, s.lon, y, m, d).dst ? 'daylight time' : 'standard time';
    if (fill) {
      fLoc.value = `${+s.lat.toFixed(4)}, ${+s.lon.toFixed(4)}`;
      fDate.value = s.date;
      fTime.min = tt ? tt.rise : 0; fTime.max = tt ? tt.set : 1440;
    }
    fTime.value = s.time;
    sunRead.textContent = `${clockText(s.time)} (${z})${tt ? ` · sunrise ${clockText(tt.rise)}, sunset ${clockText(tt.set)}` : ''} · ` +
      (sunUp ? `sun ${Math.round(p.alt)}° up, from the ${compassName(p.az)} (${Math.round(p.az)}°)` : 'the sun is down');
  }
  const putSun = (o) => { const s = sunState(); setSun && setSun({ lat: s.lat, lon: s.lon, date: s.date, time: s.time, ...o }); };
  fLoc.addEventListener('change', () => {
    const n = (fLoc.value.match(/-?\d+(\.\d+)?/g) || []).map(Number);
    if (n.length < 2 || Math.abs(n[0]) > 90 || Math.abs(n[1]) > 180) { toast && toast('Type the latitude and longitude, e.g. 35.687, -105.938'); updateSun(true); return; }
    putSun({ lat: n[0], lon: n[1] }); updateSun(true); redraw();
  });
  fDate.addEventListener('change', () => {
    if (!/^\d{4}-\d\d-\d\d$/.test(fDate.value)) return;
    // (the same time of day, kept inside the new day's daylight)
    const s = sunState(), [y, m, d] = fDate.value.split('-').map(Number), tt = sunTimes(s.lat, s.lon, y, m, d);
    putSun({ date: fDate.value, time: tt ? Math.max(tt.rise, Math.min(tt.set, s.time)) : s.time }); updateSun(true); redraw();
  });
  fTime.addEventListener('input', () => { putSun({ time: +fTime.value }); updateSun(false); redraw(); });
  for (const ev of ['pointerdown', 'touchstart', 'wheel']) sunPanel.addEventListener(ev, (e) => e.stopPropagation());
  function draw() {
    raf = 0;
    if (!open || !ok) return;
    if (!dirty) return;
    dirty = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = Math.max(1, Math.round(stage.clientWidth * dpr)), h = Math.max(1, Math.round(stage.clientHeight * dpr));
    if (rec) { w = Math.max(2, w & ~1); h = Math.max(2, h & ~1); } // (video wants even sizes)
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const look = LOOKS[st.look] || LOOKS.white;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(look.bg[0], look.bg[1], look.bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!scene || !vao) return;
    ensureTargets(w, h);
    const { eye, at } = eyeAndAt();
    const b = scene.box, R = Math.hypot(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0) / 2 + 60;
    const C = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2];
    const far = Math.hypot(eye[0] - C[0], eye[1] - C[1], eye[2] - C[2]) + R * 4 + 2000;
    const near = st.nav === 'walk' ? 2 : Math.max(2, Math.min(cam.dist * 0.02, 60));
    const VP = mul4(perspective(st.nav === 'walk' ? 1.2 : 0.75, w / h, near, far), lookAt(eye, at, [0, 0, 1]));
    viewMats = { VP, eye, w, h };
    // the sun's view, for shadows
    // (a low sun casts long shadows: the sun's view widened to take them in)
    const Rs = R * Math.min(3, Math.max(1, 0.7 / Math.max(SUN[2], 0.05)));
    const up = Math.abs(SUN[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
    const Ls = mul4(ortho(-Rs, Rs, -Rs, Rs, 1, Rs * 4), lookAt([C[0] + SUN[0] * Rs * 2, C[1] + SUN[1] * Rs * 2, C[2] + SUN[2] * Rs * 2], C, up));
    gl.bindVertexArray(vao);
    gl.enable(gl.DEPTH_TEST);
    if (look.shadows && sunUp) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.fb);
      gl.viewport(0, 0, shadow.size, shadow.size);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(progShadow.p);
      gl.uniformMatrix4fv(progShadow.u.uLightVP, false, Ls);
      gl.drawArrays(gl.TRIANGLES, 0, nVerts - (scene.nGround ?? 6)); // (not the ground: it only takes shadows)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb.f);
    gl.viewport(0, 0, w, h);
    gl.clearBufferfv(gl.COLOR, 0, [look.bg[0], look.bg[1], look.bg[2], 1]);
    gl.clearBufferfv(gl.COLOR, 1, [0.5, 0.5, 1, 1]);
    gl.clearBufferfv(gl.DEPTH, 0, [1]);
    const u = progScene.u;
    gl.useProgram(progScene.p);
    gl.uniformMatrix4fv(u.uVP, false, VP);
    gl.uniformMatrix4fv(u.uLightVP, false, Ls);
    gl.uniform3fv(u.uSun, SUN);
    gl.uniform3fv(u.uCam, eye);
    gl.uniform3fv(u.uColors, new Float32Array(look.colors.flat()));
    gl.uniform1f(u.uAmb, look.amb); gl.uniform1f(u.uDiff, look.diff);
    gl.uniform1f(u.uGrid, st.grid ? 12 : 0); gl.uniform3fv(u.uGridC, look.edge); // (every foot)
    gl.uniform1i(u.uShadows, look.shadows && sunUp ? 1 : 0);
    gl.uniform1f(u.uTexel, 1 / shadow.size);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, shadow.tex); gl.uniform1i(u.uShadow, 0);
    gl.drawArrays(gl.TRIANGLES, 0, nVerts);
    gl.bindVertexArray(null);
    // edges, onto the screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.DEPTH_TEST);
    gl.viewport(0, 0, w, h);
    const e = progEdge.u;
    gl.useProgram(progEdge.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    const loc = gl.getAttribLocation(progEdge.p, 'aPos');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    [fb.color, fb.normal, fb.depth].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
    gl.uniform1i(e.uColor, 0); gl.uniform1i(e.uNormal, 1); gl.uniform1i(e.uDepth, 2);
    gl.uniform2f(e.uPx, dpr * 0.75 / w, dpr * 0.75 / h);
    gl.uniform1f(e.uNear, near); gl.uniform1f(e.uFar, far);
    gl.uniform3fv(e.uEdge, look.edge); gl.uniform1f(e.uEdgeA, look.edgeA); gl.uniform3fv(e.uBg, look.bg);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(loc);
  }
  const redraw = () => { dirty = true; if (!raf) raf = requestAnimationFrame(draw); };
  // the plan changed: rebuild, a moment after the last change (so drawing stays quick)
  function checkPlan() {
    if (!open) return;
    const key = getKey();
    if (key === lastKey) return;
    lastKey = key;
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => { rebuild(); redraw(); }, scene ? 250 : 0);
  }

  function rebuild() {
    let s = null;
    try { const site = getSite(); s = site ? buildScene(site, { roof: st.roof }) : null; } catch (err) { console.error(err); }
    const old = scene && scene.box;
    scene = s;
    syncBar();
    // (a different drawing, or one that's grown or shrunk a lot: frame it again)
    const size = (b) => Math.hypot(b.x1 - b.x0, b.y1 - b.y0) || 1;
    const first = !old || (s && (size(s.box) / size(old) > 2 || size(s.box) / size(old) < 0.5
      || cam.target[0] < s.box.x0 - 120 || cam.target[0] > s.box.x1 + 120 || cam.target[1] < s.box.y0 - 120 || cam.target[1] > s.box.y1 + 120));
    if (vao) { gl.deleteVertexArray(vao); vao = null; }
    if (!scene) { hint.textContent = 'Draw some walls to see them in 3D'; dirty = true; return; }
    hint.textContent = st.nav === 'walk' ? 'Tap the floor to stand there · drag to look · pinch to step' : 'Drag to turn · pinch to zoom · two fingers to pan';
    vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const attr = (name, data, size) => {
      const loc = gl.getAttribLocation(progScene.p, name);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
      // (the shadow pass reads positions at the same place)
      const ls = gl.getAttribLocation(progShadow.p, name);
      if (ls >= 0 && ls !== loc) { gl.enableVertexAttribArray(ls); gl.vertexAttribPointer(ls, size, gl.FLOAT, false, 0, 0); }
    };
    attr('aPos', scene.pos, 3); attr('aNrm', scene.nrm, 3); attr('aMat', scene.mat, 1);
    gl.bindVertexArray(null);
    nVerts = scene.pos.length / 3;
    if (first) resetCamera();
    dirty = true;
  }

  // ----- what's under a point on screen -----
  function pick(sx, sy) {
    if (!scene || !viewMats) return null;
    const { eye } = eyeAndAt();
    // the ray through the point: unproject by inverting the view directions
    const { at } = eyeAndAt();
    const fwd = v3norm(v3sub(at, eye)), right = v3norm(v3cross(fwd, [0, 0, 1])), up = v3cross(right, fwd);
    const fov = st.nav === 'walk' ? 1.2 : 0.75, th = Math.tan(fov / 2), aspect = stage.clientWidth / stage.clientHeight;
    const nx = (sx / stage.clientWidth) * 2 - 1, ny = 1 - (sy / stage.clientHeight) * 2;
    const dir = v3norm([fwd[0] + right[0] * nx * th * aspect + up[0] * ny * th, fwd[1] + right[1] * nx * th * aspect + up[1] * ny * th, fwd[2] + right[2] * nx * th * aspect + up[2] * ny * th]);
    const P = scene.pos, N = scene.nrm, M = scene.mat;
    let best = Infinity, hit = null;
    for (let i = 0; i < P.length; i += 9) {
      const m = M[i / 3];
      if (m === MAT.roof || m === MAT.roofEdge || m === MAT.ceiling) continue; // (seen through: it's the floor you're after)
      const a = [P[i], P[i + 1], P[i + 2]], b = [P[i + 3], P[i + 4], P[i + 5]], c = [P[i + 6], P[i + 7], P[i + 8]];
      const e1 = v3sub(b, a), e2 = v3sub(c, a), pv = v3cross(dir, e2), det = v3dot(e1, pv);
      if (Math.abs(det) < 1e-12) continue;
      const tv = v3sub(eye, a), uu = v3dot(tv, pv) / det;
      if (uu < 0 || uu > 1) continue;
      const qv = v3cross(tv, e1), vv = v3dot(dir, qv) / det;
      if (vv < 0 || uu + vv > 1) continue;
      const t = v3dot(e2, qv) / det;
      if (t > 1 && t < best) { best = t; hit = { p: [eye[0] + dir[0] * t, eye[1] + dir[1] * t, eye[2] + dir[2] * t], n: [N[i], N[i + 1], N[i + 2]], dir }; }
    }
    return hit;
  }
  function walkTo(sx, sy) {
    const h = pick(sx, sy);
    if (!h) { toast('Tap a spot on the floor'); return; }
    let p = h.p;
    if (Math.abs(h.n[2]) < 0.7) {
      // a wall: stand just in front of it, on the floor you're on
      const back = v3norm([-h.dir[0], -h.dir[1], 0]);
      const floorZ = st.nav === 'walk' ? cam.eye[2] - EYE : scene.lowest;
      p = [p[0] + back[0] * 24, p[1] + back[1] * 24, floorZ];
    }
    const wasWalking = st.nav === 'walk';
    if (!wasWalking) {
      // face the way the view was looking
      const { eye, at } = eyeAndAt();
      cam.wyaw = Math.atan2(at[1] - eye[1], at[0] - eye[0]); cam.wpitch = 0;
    }
    cam.eye = [p[0], p[1], p[2] + EYE];
    st.nav = 'walk'; syncBar(); redraw();
  }

  // ----- touch and mouse -----
  const pts = new Map();
  let gesture = null, walkArm = false;
  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* (not a live pointer) */ }
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY, x0: e.offsetX, y0: e.offsetY, t0: performance.now() });
    gesture = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    const q = pts.get(e.pointerId);
    if (!q) return;
    const dx = e.offsetX - q.x, dy = e.offsetY - q.y;
    if (pts.size === 1) {
      if (Math.hypot(e.offsetX - q.x0, e.offsetY - q.y0) > 6) q.moved = true;
      const panning = e.pointerType === 'mouse' && (e.shiftKey || e.buttons === 2 || e.buttons === 4);
      if (st.nav === 'walk') { cam.wyaw += dx * 0.005; cam.wpitch = Math.max(-1.3, Math.min(1.3, cam.wpitch + dy * 0.005)); }
      else if (panning) pan(dx, dy);
      else { cam.yaw -= dx * 0.008; cam.pitch = Math.max(-0.1, Math.min(1.55, cam.pitch + dy * 0.008)); }
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      const before = Math.hypot(a.x - b.x, a.y - b.y), mid0 = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      q.x = e.offsetX; q.y = e.offsetY;
      const after = Math.hypot(a.x - b.x, a.y - b.y), mid1 = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      a.moved = b.moved = true;
      if (before > 0 && after > 0) {
        if (st.nav === 'walk') step((after - before) * 0.8);
        else cam.dist = Math.max(24, cam.dist * (before / after));
      }
      if (st.nav !== 'walk') pan(mid1[0] - mid0[0], mid1[1] - mid0[1]);
      redraw();
      return;
    }
    q.x = e.offsetX; q.y = e.offsetY;
    redraw();
  });
  const up = (e) => {
    const q = pts.get(e.pointerId);
    pts.delete(e.pointerId);
    if (!q || pts.size) return;
    const tap = !q.moved && performance.now() - q.t0 < 350;
    if (tap && (st.nav === 'walk' || walkArm)) { walkArm = false; walkTo(e.offsetX, e.offsetY); }
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', (e) => pts.delete(e.pointerId));
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (st.nav === 'walk') step(-e.deltaY * 0.5);
    else cam.dist = Math.max(24, cam.dist * Math.exp(e.deltaY * 0.0015));
    redraw();
  }, { passive: false });
  function pan(dx, dy) {
    const { eye, at } = eyeAndAt();
    const fwd = v3norm(v3sub(at, eye)), right = v3norm(v3cross(fwd, [0, 0, 1])), up2 = v3cross(right, fwd);
    const k = (cam.dist * 0.75) / Math.max(1, stage.clientHeight);
    cam.target = [cam.target[0] - right[0] * dx * k + up2[0] * dy * k, cam.target[1] - right[1] * dx * k + up2[1] * dy * k, cam.target[2] - right[2] * dx * k + up2[2] * dy * k];
  }
  function step(d) {
    cam.eye = [cam.eye[0] + Math.cos(cam.wyaw) * d, cam.eye[1] + Math.sin(cam.wyaw) * d, cam.eye[2]];
  }

  // ----- the bar -----
  function syncBar() {
    container.classList.toggle('full', st.layout === 'full');
    container.classList.toggle('split', st.layout === 'split');
    for (const g of container.querySelectorAll('.seg3d')) for (const b of g.querySelectorAll('button')) b.classList.toggle('on', st[g.dataset.g] === b.dataset.v || (g.dataset.g === 'nav' && walkArm && b.dataset.v === 'walk'));
    container.querySelector('[data-a="sun"]').classList.toggle('on', !sunPanel.hidden);
    recBtn.classList.toggle('on', !!rec);
    if (!rec) recBtn.textContent = movie ? '⇪ Share video…' : '● Record';
    container.querySelector('[data-a="roof"]').textContent = st.roof ? 'Roof: on' : 'Roof: off';
    { const gb = container.querySelector('[data-a="grid"]'); gb.textContent = st.grid ? 'Grid: on' : 'Grid: off'; gb.hidden = !(scene && scene.shaped); }
    if (scene) hint.textContent = st.nav === 'walk' || walkArm ? 'Tap the floor to stand there · drag to look · pinch to step' : 'Drag to turn · pinch to zoom · two fingers to pan';
  }
  container.querySelector('.bar3d').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = b.dataset.a, g = b.parentElement.dataset.g;
    if (a === 'close') { close(); return; }
    if (a === 'roof') { st.roof = !st.roof; save(); rebuild(); }
    if (a === 'grid') { st.grid = !st.grid; save(); }
    if (a === 'reset') { walkArm = false; resetCamera(); }
    if (a === 'rec') { if (rec) stopRec(); else if (movie) shareMovie(); else startRec(); return; }
    if (a === 'sun') { sunPanel.hidden = !sunPanel.hidden; if (!sunPanel.hidden) updateSun(true); }
    if (g === 'spin') { st.spin = b.dataset.v; save(); }
    if (g === 'layout') { st.layout = b.dataset.v; save(); onMode && onMode(st.layout); }
    if (g === 'nav') {
      if (b.dataset.v === 'walk' && st.nav !== 'walk') { walkArm = true; toast('Tap a spot on the floor to stand there'); }
      else if (b.dataset.v === 'orbit') { walkArm = false; st.nav = 'orbit'; }
    }
    syncBar(); redraw();
  });
  new ResizeObserver(() => redraw()).observe(stage);

  function openView() {
    open = true; container.hidden = false;
    syncBar(); onMode && onMode(st.layout);
    updateSun(true);
    lastKey = null; checkPlan(); redraw();
  }
  function close() {
    stopRec(true); // (what was recorded is kept)
    open = false; container.hidden = true; walkArm = false;
    onMode && onMode(null); onClose && onClose();
  }
  return { open: openView, close, isOpen: () => open, poke: checkPlan, layout: () => st.layout, _debug: () => ({ cam, nVerts, redraw }) };
}
