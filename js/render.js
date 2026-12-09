// Drawing of the background, grids, rulers and elements onto a 2D canvas.
import {
  add, sub, mul, dist, norm, offsetPolyline, closestOnPolyline, isClosed,
} from './geom.js';
import {
  wallCenter, wallPieces, openingsByWall, isHighOpening, openingGeom, cumLengths, pointAt, dimGeom, hitDistance, areaSF, pointInFill, elementBounds, elevHook, scaleBarGeom, stairGeom, stairOver,
} from './model.js';
import { strokeText, measureText } from './font.js';
import { drawPiece } from './furniture.js';
import { isEnclosed } from './fill.js';
import { roofPlanLines, roofPlanNotes, roofPlateLines } from './roof.js';
import { mullionAlong } from './estyles.js';
import { patioDrain, patioLowZ, patioMark, patioZ, sharedEdge } from './patio.js';
import { contourSets } from './ground.js';
import { floorFootprint } from './elevation.js';

export { wallCenter, hitDistance } from './model.js';

export const COLORS = {
  bg: '#0a2952',
  rulerBg: '#0b2a52',
  rulerInk: 'rgba(255,255,255,0.85)',
  gridMinor: 'rgba(255,255,255,0.10)',
  gridMajor: 'rgba(255,255,255,0.30)',
  inkCad: '#ffffff',
  inkPencil: 'rgba(236,241,250,0.97)',
  erase: 'rgba(255,120,120,0.9)',
  select: 'rgba(255,209,102,0.95)',
};

export const RULER = 22; // CSS px
export const LINE_WEIGHTS = { xfine: 0.5, fine: 1, medium: 2, heavy: 3.5, xheavy: 5 }; // CSS px, constant on screen
const WALL_LW = 1.6;     // wall outline weight, CSS px
export const WALL_WEIGHTS = { light: 0.6, normal: 1, bold: 1.4 }; // the Wall tool's Outline choice

function extendEnds(pts, eStart, eEnd) {
  if (pts.length < 2) return pts;
  const out = pts.slice();
  if (eStart) {
    const d = norm(sub(pts[0], pts[1]));
    out[0] = add(pts[0], mul(d, eStart));
  }
  if (eEnd) {
    const n = pts.length;
    const d = norm(sub(pts[n - 1], pts[n - 2]));
    out[n - 1] = add(pts[n - 1], mul(d, eEnd));
  }
  return out;
}

// How each end of a wall meets other walls: 'free', 'corner' or 'tee'.
// A wall's centreline bounds, padded by half its thickness (walls are never changed in place).
const wallBoxCache = new WeakMap();
function wallBox(o) {
  let b = wallBoxCache.get(o);
  if (!b) {
    const pad = o.thick / 2 + 0.5;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of wallCenter(o)) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    b = { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
    wallBoxCache.set(o, b);
  }
  return b;
}
function endJoins(w, center, walls) {
  const res = [];
  const n = center.length, h = w.thick / 2;
  for (const atStart of [true, false]) {
    const E = atStart ? center[0] : center[n - 1];
    const P = atStart ? center[1] : center[n - 2];
    const u = norm(sub(E, P)), nn = [-u[1], u[0]];
    // (a wall drawn by its face may meet others only at a corner of its end)
    const probes = [E, add(E, mul(nn, h)), add(E, mul(nn, -h))];
    let kind = 'free', other = null;
    const others = []; // every wall this end runs into (where several meet, the end fills to all)
    for (const o of walls) {
      if (o === w) continue;
      const bx = wallBox(o);
      if (E[0] < bx.x0 - h || E[0] > bx.x1 + h || E[1] < bx.y0 - h || E[1] > bx.y1 + h) continue; // too far to meet
      const oc = wallCenter(o);
      const c = closestOnPolyline(E, oc);
      let touches = c.d <= o.thick / 2 + 0.3;
      if (!touches && !isClosed(oc)) {
        // a corner of this end just inside the other's outline (its mitred corners included)
        const poly = [...offsetPolyline(oc, o.thick / 2, false), ...offsetPolyline(oc, -o.thick / 2, false).reverse()];
        touches = probes.slice(1).some((q) => pointInQuad(add(q, mul(u, 0.3)), poly));
      }
      if (touches) {
        const nearEnd = Math.min(dist(E, oc[0]), dist(E, oc[oc.length - 1])) <= o.thick * 0.75 + 0.3;
        const k = nearEnd && !isClosed(oc) ? 'corner' : 'tee';
        others.push({ o, kind: k });
        if (kind === 'free' || k === 'corner') { kind = k; other = o; }
      }
    }
    res.push({ kind, other, others });
  }
  return res;
}

export function pathPolyline(ctx, pts, closed) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  if (closed) ctx.closePath();
}

// ---------- grids ----------
export function drawGrid(ctx, view, W, H, g, spacing, colors) {
  // g: {ox, oy, angle}. Draw in world space; lines constant 1 CSS px.
  const s = view.scale;
  const minorPx = spacing * s;
  const majorStep = 60; // 5 feet
  const majorPx = majorStep * s;
  if (majorPx < 6) return;
  const showMinor = minorPx >= 5 && spacing < majorStep;
  const c = Math.cos(g.angle), sn = Math.sin(g.angle);
  // Visible world corners in grid frame
  const corners = [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => {
    const wx = (x - view.ox) / s - g.ox, wy = (y - view.oy) / s - g.oy;
    return [wx * c + wy * sn, -wx * sn + wy * c];
  });
  const umin = Math.min(...corners.map((p) => p[0])), umax = Math.max(...corners.map((p) => p[0]));
  const vmin = Math.min(...corners.map((p) => p[1])), vmax = Math.max(...corners.map((p) => p[1]));
  const toW = (u, v) => [g.ox + u * c - v * sn, g.oy + u * sn + v * c];
  ctx.lineWidth = (colors.lw || 1) / s;
  const pass = (step, color, skipMultipleOf) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    const i0 = Math.ceil(umin / step), i1 = Math.floor(umax / step);
    for (let i = i0; i <= i1; i++) {
      const u = i * step;
      if (skipMultipleOf && Math.abs(u / skipMultipleOf - Math.round(u / skipMultipleOf)) < 1e-6) continue;
      const a = toW(u, vmin), b = toW(u, vmax);
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
    }
    const j0 = Math.ceil(vmin / step), j1 = Math.floor(vmax / step);
    for (let j = j0; j <= j1; j++) {
      const v = j * step;
      if (skipMultipleOf && Math.abs(v / skipMultipleOf - Math.round(v / skipMultipleOf)) < 1e-6) continue;
      const a = toW(umin, v), b = toW(umax, v);
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
    }
    ctx.stroke();
  };
  if (showMinor) pass(spacing, colors.minor, majorStep);
  pass(majorStep, colors.major, 0);
}

export function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// ---------- rulers ----------
function niceStepFeet(pxPerFoot) {
  for (const s of [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000]) if (s * pxPerFoot >= 56) return s;
  return 2000;
}

export function drawRulers(ctx, view, W, H, spacing) {
  const R = RULER, s = view.scale;
  ctx.save();
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, 0, W, R); ctx.fillRect(0, H - R, W, R);
  ctx.fillRect(0, 0, R, H); ctx.fillRect(W - R, 0, R, H);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(R + 0.5, R + 0.5, W - 2 * R - 1, H - 2 * R - 1);

  const pxPerFoot = 12 * s;
  const labelFt = niceStepFeet(pxPerFoot);
  let minorIn = spacing * s >= 5 ? spacing : labelFt * 12 / 5;
  if (minorIn * s < 5) minorIn = labelFt * 12 / 2;
  const majorIn = labelFt * 12;
  ctx.fillStyle = COLORS.rulerInk;
  ctx.strokeStyle = COLORS.rulerInk;
  ctx.font = '10px -apple-system, Helvetica, sans-serif';

  const fmt = (inches) => {
    const ft = Math.round(inches / 12);
    return `${ft}'`;
  };
  // Horizontal rulers (top and bottom)
  {
    const x0 = (R - view.ox) / s, x1 = (W - R - view.ox) / s;
    ctx.beginPath();
    for (let x = Math.ceil(x0 / minorIn) * minorIn; x <= x1; x += minorIn) {
      const sx = Math.round(x * s + view.ox) + 0.5;
      const major = Math.abs(x / majorIn - Math.round(x / majorIn)) < 1e-6;
      const five = Math.abs(x / 60 - Math.round(x / 60)) < 1e-6;
      const L = major ? 9 : five ? 6 : 3;
      ctx.moveTo(sx, R); ctx.lineTo(sx, R - L);
      ctx.moveTo(sx, H - R); ctx.lineTo(sx, H - R + L);
    }
    ctx.stroke();
    ctx.textAlign = 'left';
    for (let x = Math.ceil(x0 / majorIn) * majorIn; x <= x1; x += majorIn) {
      const sx = x * s + view.ox;
      ctx.fillText(fmt(x), sx + 2, 9);
      ctx.fillText(fmt(x), sx + 2, H - 3);
    }
  }
  // Vertical rulers (left and right)
  {
    const y0 = (R - view.oy) / s, y1 = (H - R - view.oy) / s;
    ctx.beginPath();
    for (let y = Math.ceil(y0 / minorIn) * minorIn; y <= y1; y += minorIn) {
      const sy = Math.round(y * s + view.oy) + 0.5;
      const major = Math.abs(y / majorIn - Math.round(y / majorIn)) < 1e-6;
      const five = Math.abs(y / 60 - Math.round(y / 60)) < 1e-6;
      const L = major ? 9 : five ? 6 : 3;
      ctx.moveTo(R, sy); ctx.lineTo(R - L, sy);
      ctx.moveTo(W - R, sy); ctx.lineTo(W - R + L, sy);
    }
    ctx.stroke();
    for (let y = Math.ceil(y0 / majorIn) * majorIn; y <= y1; y += majorIn) {
      const sy = y * s + view.oy;
      ctx.save(); ctx.translate(10, sy + 2); ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'right'; ctx.fillText(fmt(y), 0, 0); ctx.restore();
      ctx.save(); ctx.translate(W - 4, sy + 2); ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'right'; ctx.fillText(fmt(y), 0, 0); ctx.restore();
    }
  }
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, 0, R, R); ctx.fillRect(W - R, 0, R, R);
  ctx.fillRect(0, H - R, R, R); ctx.fillRect(W - R, H - R, R, R);
  ctx.restore();
}

// ---------- elements ----------
// Walls are split into solid pieces around openings. Each piece knows how its
// ends meet other walls. Where a wall meets another (a T or a corner), its end
// is cut along the other wall instead of left square: a small "patch" polygon
// carries the body from the square end to the other wall's centreline (T) or
// far face (corner), at whatever angle they meet.
const prepCache = new WeakMap(), partialCache = new WeakMap(), prepCache3 = new WeakMap(), partialCache3 = new WeakMap();

function endDir(pts, atStart, len) {
  // Outward direction at an end, averaged over a short length for stability.
  const n = pts.length;
  const E = atStart ? pts[0] : pts[n - 1];
  let acc = 0, k = atStart ? 1 : n - 2;
  while (k > 0 && k < n - 1 && acc + dist(pts[k], atStart ? pts[k - 1] : pts[k + 1]) < len) {
    acc += dist(pts[k], atStart ? pts[k - 1] : pts[k + 1]);
    k += atStart ? 1 : -1;
  }
  return norm(sub(E, pts[k]));
}

function lineHit(P, d, Q, m) {
  const den = d[0] * m[1] - d[1] * m[0];
  if (Math.abs(den) < 1e-9) return null;
  const w = sub(Q, P);
  return (w[0] * m[1] - w[1] * m[0]) / den;
}

function makePatch(w, pts, k, join) {
  const atStart = k === 0;
  const E = atStart ? pts[0] : pts[pts.length - 1];
  const d = endDir(pts, atStart, w.thick);
  const n = [-d[1], d[0]];
  const oc = wallCenter(join.other);
  const c = closestOnPolyline(E, oc);
  const m = norm(sub(oc[Math.min(c.seg + 1, oc.length - 1)], oc[c.seg]));
  const sinT = Math.abs(d[0] * m[1] - d[1] * m[0]);
  if (sinT < 0.3) return null; // nearly parallel: fall back to a simple extension
  let nrm = [-m[1], m[0]];
  if (nrm[0] * d[0] + nrm[1] * d[1] < 0) nrm = [-nrm[0], -nrm[1]];
  const ho = join.other.thick / 2, h = w.thick / 2;
  const base = join.kind === 'corner' ? add(c.point, mul(nrm, ho)) : c.point;
  const lim = 4 * (h + ho);
  // Pull the square end back until both its corners are short of the target
  // line, so no corner can poke through the other wall; the patch fills the rest.
  const tAt = (off) => { const t = lineHit(add(E, mul(n, off)), d, base, m); return t == null ? 0 : t; };
  const back = Math.max(0, -Math.min(tAt(h + 0.5), tAt(-h - 0.5)));
  const Eb = add(E, mul(d, -back));
  // Other walls this end also runs into (e.g. it lands where two walls already
  // meet): each edge reaches as far as any of them really covers, so no notch
  // is left between them.
  const extra = [];
  for (const x of join.others || []) {
    if (x.o === join.other) continue;
    const xc = wallCenter(x.o), cc = closestOnPolyline(E, xc);
    const xm = norm(sub(xc[Math.min(cc.seg + 1, xc.length - 1)], xc[cc.seg]));
    if (Math.abs(d[0] * xm[1] - d[1] * xm[0]) < 0.3) continue;
    extra.push({ base: cc.point, m: xm, xc, xh: x.o.thick / 2 }); // (to its centreline: inside it, so no outline is drawn)
  }
  const edge = (off, lineOff) => {
    const P = add(Eb, mul(n, off));
    const Q = add(base, mul(nrm, lineOff));
    let t = lineHit(P, d, Q, m);
    if (t == null) t = 0;
    for (const x of extra) {
      const tx = lineHit(P, d, x.base, x.m);
      if (tx == null || tx <= t || tx > lim) continue;
      const hit = add(P, mul(d, tx)); // only where that wall is really there
      if (closestOnPolyline(hit, x.xc).d <= x.xh) t = tx;
    }
    t = Math.max(-lim, Math.min(lim, t));
    return [P, add(P, mul(d, t)), t];
  };
  const [L, L2, tL] = edge(h, 0), [R, R2, tR] = edge(-h, 0);
  const lineOff = join.kind === 'corner' ? 1 : 0; // corners also carry the outline past the far face
  return {
    inner: [L, L2, R2, R], d, n, tL, tR, L2, R2, atStart, back,
    outer: (lw) => { const [a, a2] = edge(h + lw, lw * lineOff), [b2, b3] = edge(-h - lw, lw * lineOff); return [a, a2, b3, b2]; },
  };
}

// A patch with nothing to do: the space just past a wall's square end is already covered by the walls
// it meets (their bodies or the patches at their corners), e.g. a wall drawn from another's outside
// corner. That end stops square where it was drawn, reaching only as far as the cover goes (so its
// corners never poke out), and the bodies merge; its patch would only pull it back or flare past the
// joint. Ends are checked one at a time, biggest patch first, so where two patches overlap only one
// gives way.
function buryEnds(out) {
  const polyOf = new Map();
  const inside = (q, self) => out.some((o) => {
    if (o.w === self) return false;
    if (o.closed) return closestOnPolyline(q, o.pts).d < o.h - 0.01;
    let poly = polyOf.get(o);
    if (!poly || poly.ext !== o.ext) { poly = { ext: o.ext, P: [...offsetPolyline(o.ext, o.h, false), ...offsetPolyline(o.ext, -o.h, false).reverse()] }; polyOf.set(o, poly); }
    return pointInQuad(q, poly.P) || o.patches.some((pa) => pa && pointInQuad(q, pa.inner));
  });
  const area = (P) => Math.abs(P.reduce((a, q, i) => { const r = P[(i + 1) % P.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0)) / 2;
  const ends = [];
  for (const p of out) if (!p.closed) for (const k of [0, 1]) if (p.patches[k]) ends.push({ p, k, a: area(p.patches[k].inner) });
  ends.sort((x, y) => y.a - x.a);
  for (const { p, k } of ends) {
    const E = k ? p.pts[p.pts.length - 1] : p.pts[0];
    const d = endDir(p.pts, k === 0, 2 * p.h), n = [-d[1], d[0]];
    // (test points a hair in from the end's corners, so a corner lying right on a face counts)
    const covered = (depth) => {
      const o = p.h - (depth <= 0.1 ? Math.min(0.2, p.h * 0.3) : p.h * 0.03);
      return [o, -o, 0].every((off) => inside(add(add(E, mul(n, off)), mul(d, depth)), p.w));
    };
    const depth = [p.h, 1, 0.5, 0.1].find((t) => t <= p.h && covered(t));
    if (depth == null) continue;
    p.patches[k] = null; p.inner[k] = depth > 0.1 ? depth : 0;
    p.ext = extendEnds(p.pts, p.inner[0], p.inner[1]);
  }
}
// Full-height walls, joined to each other. Partial-height walls (railings, low walls) are joined
// among themselves only (preparePartialWalls): they stay below the plan's cut, apart from full walls.
// (all = true: cut by every opening, high windows too, for the 3D model; else as in plan)
export function prepareWalls(elements, all = false) { return prepareWallSet(elements, false, all); }
export function preparePartialWalls(elements, all = false) { return prepareWallSet(elements, true, all); }
function prepareWallSet(elements, partial, all) {
  const cache = partial ? (all ? partialCache3 : partialCache) : all ? prepCache3 : prepCache;
  let out = cache.get(elements);
  if (out) return out;
  const walls = elements.filter((e) => e.type === 'wall' && !e.partial === !partial && e.pts && e.pts.length >= 2);
  const ops = openingsByWall(elements, all);
  out = [];
  for (const w of walls) {
    const center = wallCenter(w);
    const fullJoins = isClosed(center) ? null : endJoins(w, center, walls);
    for (const piece of wallPieces(w, ops.get(w.id))) {
      const joins = piece.closed
        ? [{ kind: 'closed' }, { kind: 'closed' }]
        : [0, 1].map((k) => (piece.openEnd[k] || !fullJoins ? { kind: 'free' } : fullJoins[k]));
      const patches = joins.map((j, k) => ((j.kind === 'corner' || j.kind === 'tee') && !piece.closed ? makePatch(w, piece.pts, k, j) : null));
      // Ends without a patch (free, or a near-parallel joint) use a plain extension.
      // (walls meeting end to end in line: the thinner one tucks into the thicker, which
      //  stops at its own end, so a jog in the face shows exactly where they meet)
      const inner = joins.map((j, k) => (patches[k] ? -patches[k].back : j.kind === 'corner' ? (w.thick > j.other.thick + 0.01 ? 0 : Math.min(w.thick / 2, j.other.thick / 2))
        : j.kind === 'tee' ? Math.min(w.thick / 2, j.other.thick / 4) : 0));
      const ext = piece.closed ? piece.pts : extendEnds(piece.pts, inner[0], inner[1]);
      out.push({ w, pts: piece.pts, closed: piece.closed, joins, inner, ext, patches, h: w.thick / 2 });
    }
  }
  buryEnds(out);
  out.nodes = buildNodes(out);
  cache.set(elements, out);
  return out;
}

// Junctions where three or more wall ends meet at one point. Pairwise corner
// patches can't describe these, so each such end stops square at the point and
// a polygon fills the junction: between each pair of neighbouring walls (going
// round the point) the outline turns at the meeting point of their faces.
function buildNodes(prep) {
  const ends = [];
  for (const p of prep) {
    if (p.closed) continue;
    [0, 1].forEach((k) => {
      if (p.joins[k].kind !== 'corner' && p.joins[k].kind !== 'tee') return;
      ends.push({ p, k, E: k ? p.pts[p.pts.length - 1] : p.pts[0] });
    });
  }
  const used = new Set(), nodes = [];
  for (let i = 0; i < ends.length; i++) {
    if (used.has(i)) continue;
    const cl = [i];
    for (let j = i + 1; j < ends.length; j++) if (!used.has(j) && dist(ends[i].E, ends[j].E) < 0.75) cl.push(j);
    if (cl.length < 3) continue;
    cl.forEach((j) => used.add(j));
    const E = ends[i].E;
    const members = cl.map((j) => {
      const { p, k } = ends[j];
      // this end now stops square at the junction point
      p.patches[k] = null; p.inner[k] = 0; p.joins[k] = { kind: 'node' };
      p.ext = extendEnds(p.pts, p.inner[0], p.inner[1]);
      const out = endDir(p.pts, k === 0, p.w.thick);
      const u = [-out[0], -out[1]]; // from the junction into the wall
      return { u, h: p.h, ang: Math.atan2(u[1], u[0]), w: p.w };
    }).sort((x, y) => x.ang - y.ang);
    const poly = (extra) => {
      // Around the point: each wall's square end (both corners), then the
      // meeting point of its face with the next wall's face.
      const pts = [];
      const hMax = Math.max(...members.map((m) => m.h)) + extra;
      for (let a = 0; a < members.length; a++) {
        const A = members[a], B = members[(a + 1) % members.length];
        let gap = B.ang - A.ang; if (gap <= 0) gap += 2 * Math.PI;
        const nA = [-A.u[1], A.u[0]], nB = [B.u[1], -B.u[0]];
        const Adec = add(E, mul(nA, -(A.h + extra))), Ainc = add(E, mul(nA, A.h + extra));
        const Bdec = add(E, mul(nB, B.h + extra));
        pts.push(Adec, Ainc);
        if (Math.abs(Math.sin(gap)) > 0.05) { // not parallel: faces meet (inside or outside corner)
          const t = lineHit(Ainc, A.u, Bdec, B.u);
          if (t != null) {
            const X = add(Ainc, mul(A.u, t));
            if (dist(X, E) <= 5 * hMax) pts.push(X);
          }
        }
      }
      return pts;
    };
    nodes.push({ E, inner: poly(0), outer: poly, fill: members.every((m) => m.w.fill && m.w.fill === members[0].w.fill) ? members[0].w.fill : null });
  }
  return nodes;
}

// Inside some wall's body (strictly), including the patched ends.
function insideWall(p, prep) {
  for (const q of prep) {
    const c = closestOnPolyline(p, q.ext);
    if (c.d < q.h - 0.01 && (q.closed || !((c.seg === 0 && c.t <= 0) || (c.seg === q.ext.length - 2 && c.t >= 1)))) return true;
    for (const pa of q.patches) if (pa && pointInQuad(p, pa.inner)) return true;
  }
  for (const nd of prep.nodes || []) if (pointInQuad(p, nd.inner)) return true;
  return false;
}
function pointInQuad(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

// ----- overshoot: short ticks where a line ENDS at a corner or junction -----
function cross2(a, b) { return a[0] * b[1] - a[1] * b[0]; }

// Splits a polyline into segments, each knowing the extent of its "run":
// the stretch of the line that continues without a sharp turn.
function addPolyline(segs, pts, owner) {
  const list = [];
  for (let i = 1; i < pts.length; i++) {
    const v = sub(pts[i], pts[i - 1]), L = Math.hypot(v[0], v[1]);
    if (L < 1e-6) continue;
    list.push({ a: pts[i - 1], b: pts[i], len: L, d: [v[0] / L, v[1] / L], owner });
  }
  const sharp = Math.cos((20 * Math.PI) / 180);
  let run = [];
  const flush = () => {
    let acc = 0;
    for (const sgm of run) { sgm.cum = acc; acc += sgm.len; }
    for (const sgm of run) { sgm.runLen = acc; segs.push(sgm); }
    run = [];
  };
  for (const sgm of list) {
    const prev = run[run.length - 1];
    if (prev && prev.d[0] * sgm.d[0] + prev.d[1] * sgm.d[1] < sharp) flush();
    run.push(sgm);
  }
  flush();
  for (const sgm of list) {
    sgm.x0 = Math.min(sgm.a[0], sgm.b[0]); sgm.x1 = Math.max(sgm.a[0], sgm.b[0]);
    sgm.y0 = Math.min(sgm.a[1], sgm.b[1]); sgm.y1 = Math.max(sgm.a[1], sgm.b[1]);
  }
}

function intersectionMarks(segs, inside, limit) {
  const marks = [];
  const minSin = Math.sin((20 * Math.PI) / 180);
  const STEP = 0.4; // inches either side of the crossing used to judge visibility
  const onSeg = (S, P) => {
    const t = ((P[0] - S.a[0]) * S.d[0] + (P[1] - S.a[1]) * S.d[1]) / S.len;
    return t >= 0 && t <= 1;
  };
  for (let i = 0; i < segs.length; i++) {
    const A = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      const B = segs[j];
      if (A.x1 < B.x0 - 0.1 || B.x1 < A.x0 - 0.1 || A.y1 < B.y0 - 0.1 || B.y1 < A.y0 - 0.1) continue;
      const r = sub(A.b, A.a), q = sub(B.b, B.a);
      const den = cross2(r, q);
      if (Math.abs(den) < minSin * A.len * B.len) continue;
      const ca = sub(B.a, A.a);
      const t = cross2(ca, q) / den, u = cross2(ca, r) / den;
      const tolA = 0.05 / A.len, tolB = 0.05 / B.len;
      if (t < -tolA || t > 1 + tolA || u < -tolB || u > 1 + tolB) continue;
      const X = add(A.a, mul(r, t));
      for (const [S, ts] of [[A, t], [B, u]]) {
        const fwd = add(X, mul(S.d, STEP)), back = add(X, mul(S.d, -STEP));
        const visF = onSeg(S, fwd) && !inside(fwd);
        const visB = onSeg(S, back) && !inside(back);
        if (visF === visB) continue;
        // Only a line that actually ends here gets a tick; one that carries on through doesn't.
        const pos = S.cum + Math.max(0, Math.min(1, ts)) * S.len;
        const remaining = visF ? pos : S.runLen - pos;
        if (remaining > limit) continue;
        marks.push({ p: X, d: visF ? mul(S.d, -1) : S.d });
      }
    }
  }
  return marks;
}

// The visible face lines of a wall piece, ending where its patches end.
function pieceFaces(p) {
  const faces = [offsetPolyline(p.ext, p.h, p.closed), offsetPolyline(p.ext, -p.h, p.closed)];
  if (p.closed) return faces;
  p.patches.forEach((pa, k) => {
    if (!pa) return;
    // At the start the outward direction is reversed, so the sides swap.
    const leftFace = k === 1 ? faces[0] : faces[1], rightFace = k === 1 ? faces[1] : faces[0];
    for (const [f, tgt, t] of [[leftFace, pa.L2, pa.tL], [rightFace, pa.R2, pa.tR]]) {
      if (k === 1) { if (t >= 0) f.push(tgt); else f[f.length - 1] = tgt; }
      else { if (t >= 0) f.unshift(tgt); else f[0] = tgt; }
    }
  });
  return faces;
}

const markCache = new WeakMap();
function overshootMarks(elements) {
  let m = markCache.get(elements);
  if (m) return m;
  const prep = prepareWalls(elements);
  const wsegs = [];
  let maxThick = 0;
  for (const p of prep) {
    maxThick = Math.max(maxThick, p.w.thick);
    const faces = pieceFaces(p);
    for (const f of faces) addPolyline(wsegs, f, p);
    if (!p.closed) {
      [0, 1].forEach((k) => {
        if (p.joins[k].kind !== 'free') return;
        const i0 = k ? faces[0].length - 1 : 0, i1 = k ? faces[1].length - 1 : 0;
        addPolyline(wsegs, [faces[0][i0], faces[1][i1]], p);
      });
    }
  }
  const wallMarks = intersectionMarks(wsegs, (pt) => insideWall(pt, prep), 2.5 * maxThick + 1);
  const lsegs = [];
  for (const l of elements) if (l.type === 'line') addPolyline(lsegs, l.pts, l);
  const lineMarks = intersectionMarks(lsegs, () => false, 1);
  m = { wallMarks, lineMarks };
  markCache.set(elements, m);
  return m;
}

// opts: { scale, style:'pencil'|'cad', joints:'precise'|'overshoot', overshootPx, dimmed:Set }
// Linework is drawn on its own transparent layer so wall interiors can be cut
// out of it, and so the Pencil style can give it a graphite grain.
let layerCanvas = null, grainPattern = null;
function getLayer(w, h) {
  if (!layerCanvas) layerCanvas = document.createElement('canvas');
  if (layerCanvas.width !== w || layerCanvas.height !== h) { layerCanvas.width = w; layerCanvas.height = h; }
  return layerCanvas;
}
function getGrain(ctx) {
  if (grainPattern) return grainPattern;
  // Coarse speckle (2×2 device pixels) so it reads as graphite even on Retina screens.
  const small = document.createElement('canvas');
  small.width = small.height = 96;
  const g = small.getContext('2d');
  const img = g.createImageData(96, 96);
  for (let i = 0; i < 96 * 96; i++) {
    const r = Math.random();
    const a = r < 0.72 ? 255 : r < 0.94 ? 215 : 160; // light graphite texture
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = a;
  }
  g.putImageData(img, 0, 0);
  const n = document.createElement('canvas');
  n.width = n.height = 192;
  const g2 = n.getContext('2d');
  g2.imageSmoothingEnabled = false;
  g2.drawImage(small, 0, 0, 192, 192);
  grainPattern = ctx.createPattern(n, 'repeat');
  return grainPattern;
}

let scratchCanvas = null;
function getScratch(w, h) {
  if (!scratchCanvas) scratchCanvas = document.createElement('canvas');
  if (scratchCanvas.width !== w || scratchCanvas.height !== h) { scratchCanvas.width = w; scratchCanvas.height = h; }
  return scratchCanvas;
}
// Splits a CSS colour into its solid version and its opacity.
export function splitAlpha(color) {
  const m = /^(hsla|rgba)\((.*),\s*([\d.]+)\)$/.exec(color.trim());
  if (!m) return { solid: color, alpha: 1 };
  return { solid: `${m[1].slice(0, 3)}(${m[2]})`, alpha: parseFloat(m[3]) };
}

const DASHES = { dashed: [10, 6], dotted: [0.1, 5], center: [18, 5, 3, 5] };

// Adds the bodies of a floor's walls (full and partial height, joints included) to ctx's path as
// closed outlines, to clip by (nonzero: overlapping pieces simply add up).
export function wallBodiesPath(ctx, elements) {
  const area = (P) => P.reduce((a, q, i) => { const r = P[(i + 1) % P.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0);
  // (each outline wound the same way, so where two overlap they add up rather than cancel)
  const one = (P, hole) => { if (P.length < 3) return; if ((area(P) < 0) !== !!hole) P = [...P].reverse(); ctx.moveTo(P[0][0], P[0][1]); for (let i = 1; i < P.length; i++) ctx.lineTo(P[i][0], P[i][1]); ctx.closePath(); };
  for (const prep of [prepareWalls(elements), preparePartialWalls(elements)]) {
    for (const p of prep) {
      if (p.closed) {
        const a = offsetPolyline(p.pts, p.h, true), b = offsetPolyline(p.pts, -p.h, true);
        // a ring: outer one way, inner the other (so the middle stays out)
        const [o, i] = Math.abs(area(a)) > Math.abs(area(b)) ? [a, b] : [b, a]; one(o); one(i, true);
      } else one([...offsetPolyline(p.ext, p.h, false), ...offsetPolyline(p.ext, -p.h, false).reverse()]);
      for (const pa of p.patches) if (pa) one(pa.inner);
    }
    for (const nd of prep.nodes || []) one(nd.inner);
  }
}

// opts: { scale, style:'pencil'|'cad', joints:'precise'|'overshoot', overshootPx, dimmed:Set }
export function drawElements(ctx, elements, opts) {
  const s = opts.scale;
  const pencil = opts.style !== 'cad';
  const ink = pencil ? COLORS.inkPencil : COLORS.inkCad;
  const lw = ((pencil ? WALL_LW * 1.5 : WALL_LW) * (WALL_WEIGHTS[opts.wallWeight] || 1)) / s; // pencil walls read bolder against the grid
  const byId = new Map(elements.map((e) => [e.id, e]));
  const inkFor = (id) => (opts.dimmed?.has(id) ? COLORS.erase : ink);
  const prep = prepareWalls(elements), pprep = preparePartialWalls(elements);
  const outerEnds = (p, lw) => p.joins.map((j, k) => (p.patches[k] ? -p.patches[k].back : j.kind === 'corner' ? p.inner[k] + lw : j.kind === 'tee' ? p.inner[k] : j.kind === 'free' ? lw : 0));

  // Room fills sit underneath everything. Glass (a window drawn on an elevation) clears every
  // other fill where it is, so it reads like a window's glass: the paper and grid show through.
  const glass = elements.filter((f) => f.type === 'fill' && f.texture === 'glass' && f.pts && f.pts.length >= 3);
  const clipGlass = () => {
    ctx.beginPath(); ctx.rect(-1e7, -1e7, 2e7, 2e7);
    for (const f of glass) { ctx.moveTo(f.pts[0][0], f.pts[0][1]); for (let i = 1; i < f.pts.length; i++) ctx.lineTo(f.pts[i][0], f.pts[i][1]); ctx.closePath(); }
    ctx.clip('evenodd');
  };
  for (const f of elements) {
    if (f.type !== 'fill' || !f.pts || f.pts.length < 3) continue;
    if (f.texture === 'glass') {
      if (opts.dimmed?.has(f.id)) { ctx.beginPath(); ctx.moveTo(f.pts[0][0], f.pts[0][1]); for (let i = 1; i < f.pts.length; i++) ctx.lineTo(f.pts[i][0], f.pts[i][1]); ctx.closePath(); ctx.fillStyle = 'rgba(255,120,120,0.35)'; ctx.fill(); }
      continue;
    }
    // see-through (a reference elevation lies under it): its texture faint, nothing hidden beneath
    if (opts.seeThrough && opts.seeThrough.has(f.id)) {
      if (f.texture && f.texture !== 'none') { ctx.save(); ctx.globalAlpha = 0.3; drawTexture(ctx, f, s, ink); ctx.restore(); }
      continue;
    }
    if (glass.length) { ctx.save(); clipGlass(); }
    ctx.beginPath();
    for (const ring of [f.pts, ...(f.holes || [])]) {
      ctx.moveTo(ring[0][0], ring[0][1]);
      for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]);
      ctx.closePath();
    }
    const dim = opts.dimmed?.has(f.id);
    if (f.color || (f.texture && f.texture !== 'none')) {
      // a shaded or textured floor hides the grid beneath it (furniture inside included)
      // (not in its holes: a window's glass in a wall's stucco shows the grid, as on a live elevation)
      ctx.save(); ctx.beginPath();
      for (const ring of [f.pts, ...(f.holes || [])]) { ctx.moveTo(ring[0][0], ring[0][1]); for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]); ctx.closePath(); }
      ctx.fillStyle = COLORS.bg; ctx.fill('evenodd'); ctx.restore();
      ctx.beginPath();
      for (const ring of [f.pts, ...(f.holes || [])]) { ctx.moveTo(ring[0][0], ring[0][1]); for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]); ctx.closePath(); }
    }
    if (f.color || dim) { ctx.fillStyle = dim ? 'rgba(255,120,120,0.35)' : f.color; ctx.fill('evenodd'); }
    if (f.texture && f.texture !== 'none') drawTexture(ctx, f, s, ink);
    if (glass.length) ctx.restore();
  }

  const edges = doorEdges(elements, byId, !!opts.live, opts.onEdgesLate);
  clearThresholds(ctx, edges);

  // Wall bodies hide the grid beneath them (on the base canvas).
  ctx.save();
  ctx.lineCap = 'butt'; ctx.lineJoin = 'miter'; ctx.miterLimit = 4.8; // real corners down to ~25° keep their point; only hairpins bevel
  ctx.strokeStyle = COLORS.bg; ctx.fillStyle = COLORS.bg;
  for (const p of prep) {
    const oe = outerEnds(p, lw);
    pathPolyline(ctx, p.closed ? p.pts : extendEnds(p.pts, oe[0], oe[1]), p.closed);
    ctx.lineWidth = p.w.thick + 2 * lw; ctx.stroke();
    for (const pa of p.patches) if (pa) { pathPolyline(ctx, pa.outer(lw), true); ctx.fill(); }
  }
  for (const nd of prep.nodes || []) { pathPolyline(ctx, nd.outer(lw), true); ctx.fill(); }
  // partial-height walls: their tops, seen from above, hide the grid too
  for (const p of pprep) {
    pathPolyline(ctx, p.ext, p.closed); ctx.lineWidth = p.w.thick; ctx.stroke();
    for (const pa of p.patches) if (pa) { pathPolyline(ctx, pa.inner, true); ctx.fill(); }
  }
  for (const nd of pprep.nodes || []) { pathPolyline(ctx, nd.inner, true); ctx.fill(); }
  ctx.restore();

  // ---- linework layer ----
  const layer = getLayer(ctx.canvas.width, ctx.canvas.height);
  const L = layer.getContext('2d');
  L.setTransform(1, 0, 0, 1, 0, 0);
  L.clearRect(0, 0, layer.width, layer.height);
  L.setTransform(ctx.getTransform());

  // Walls: paint outlines, then cut the interiors out (or fill them for poché).
  L.save();
  L.lineCap = 'butt'; L.lineJoin = 'miter'; L.miterLimit = 4.8; // real corners down to ~25° keep their point; only hairpins bevel
  for (const p of prep) {
    const oe = outerEnds(p, lw);
    pathPolyline(L, p.closed ? p.pts : extendEnds(p.pts, oe[0], oe[1]), p.closed);
    L.strokeStyle = inkFor(p.w.id); L.lineWidth = p.w.thick + 2 * lw; L.stroke();
    L.fillStyle = inkFor(p.w.id);
    for (const pa of p.patches) if (pa) { pathPolyline(L, pa.outer(lw), true); L.fill(); }
  }
  for (const nd of prep.nodes || []) { L.fillStyle = ink; pathPolyline(L, nd.outer(lw), true); L.fill(); }
  const cutOn = (g, p) => {
    pathPolyline(g, p.ext, p.closed);
    g.lineWidth = p.w.thick; g.stroke();
    for (const pa of p.patches) if (pa) { pathPolyline(g, pa.inner, true); g.fill(); }
  };
  const cutInterior = (p) => cutOn(L, p);
  // Wall fills: each colour painted solid on a scratch layer, then laid down at
  // its opacity in one go, so overlapping pieces at a joint don't double up.
  const paintWallFills = () => {
    const groups = new Map();
    for (const p of prep) if (p.w.fill) { if (!groups.has(p.w.fill)) groups.set(p.w.fill, []); groups.get(p.w.fill).push(p); }
    for (const [color, list] of groups) {
      const { solid, alpha } = splitAlpha(color);
      const F = getScratch(layer.width, layer.height).getContext('2d');
      F.setTransform(1, 0, 0, 1, 0, 0); F.clearRect(0, 0, layer.width, layer.height);
      F.setTransform(L.getTransform());
      F.lineCap = 'butt'; F.lineJoin = 'miter'; F.miterLimit = 4.8; // real corners down to ~25° keep their point; only hairpins bevel
      F.strokeStyle = F.fillStyle = solid;
      for (const p of list) cutOn(F, p);
      for (const op of elements) {
        if (op.type !== 'opening' || op.kind !== 'window' || !(op.mull && op.mull.v && op.mull.v.length)) continue;
        const w = byId.get(op.wallId);
        if (!w || w.fill !== color) continue;
        for (const poly of mullionPolys(op, w)) { pathPolyline(F, poly, true); F.fill(); }
      }
      hideUnderStairWalls(F, elements); // (not where an "Under stair" wall is hidden)
      L.save(); L.setTransform(1, 0, 0, 1, 0, 0); L.globalAlpha = alpha; L.drawImage(F.canvas, 0, 0); L.restore();
    }
  };
  L.globalCompositeOperation = 'destination-out';
  L.strokeStyle = L.fillStyle = '#000';
  for (const p of prep) cutInterior(p);
  for (const nd of prep.nodes || []) { pathPolyline(L, nd.inner, true); L.fill(); }
  L.globalCompositeOperation = 'source-over';
  L.restore();

  // Partial-height walls: below the cut, so seen from above: a light outline of the top, not cut
  // (joined like full walls: outlines painted on a scratch layer, interiors cut, laid on the linework)
  if (pprep.length) {
    const plw = 0.9 / s;
    const P = getScratch(layer.width, layer.height).getContext('2d');
    P.setTransform(1, 0, 0, 1, 0, 0); P.clearRect(0, 0, layer.width, layer.height);
    P.setTransform(L.getTransform());
    P.lineCap = 'butt'; P.lineJoin = 'miter'; P.miterLimit = 4.8;
    for (const p of pprep) {
      const oe = outerEnds(p, plw);
      pathPolyline(P, p.closed ? p.pts : extendEnds(p.pts, oe[0], oe[1]), p.closed);
      P.strokeStyle = P.fillStyle = inkFor(p.w.id); P.lineWidth = p.w.thick + 2 * plw; P.stroke();
      for (const pa of p.patches) if (pa) { pathPolyline(P, pa.outer(plw), true); P.fill(); }
    }
    for (const nd of pprep.nodes || []) { P.fillStyle = ink; pathPolyline(P, nd.outer(plw), true); P.fill(); }
    P.globalCompositeOperation = 'destination-out';
    P.strokeStyle = P.fillStyle = '#000';
    for (const p of pprep) {
      pathPolyline(P, p.ext, p.closed); P.lineWidth = p.w.thick; P.stroke();
      for (const pa of p.patches) if (pa) { pathPolyline(P, pa.inner, true); P.fill(); }
    }
    for (const nd of pprep.nodes || []) { pathPolyline(P, nd.inner, true); P.fill(); }
    P.globalCompositeOperation = 'source-over';
    L.save(); L.setTransform(1, 0, 0, 1, 0, 0); L.drawImage(P.canvas, 0, 0); L.restore();
  }
  // Edge of flooring across doorways, then door and window symbols
  drawFloorEdges(L, edges, s, ink);
  drawOpenings(L, elements, byId, s, inkFor, lw);
  if (!pencil) paintWallFills(); // (after the openings: window mullions take the wall's fill too)
  drawHighWindows(L, elements, byId, s, inkFor);

  // Single lines
  L.save();
  L.lineJoin = 'round';
  for (const l of elements) {
    if (l.type !== 'line') continue;
    const weight = l.w ?? (LINE_WEIGHTS[l.weight] || 2); // (w: an exact width, from an elevation's depth)
    L.strokeStyle = inkFor(l.id);
    L.globalAlpha = l.faint ? 0.45 : 1; // (faint: depth lines in elevation windows)
    const closed = isClosed(l.pts);
    const dash = DASHES[l.dash];
    if (dash) {
      L.setLineDash(dash.map((v) => (v * Math.max(1, weight * 0.6)) / s));
      L.lineCap = l.dash === 'dotted' ? 'round' : 'butt';
      L.lineWidth = (l.dash === 'dotted' ? weight * 1.4 : weight) / s;
      pathPolyline(L, l.pts, closed);
      L.stroke();
      L.setLineDash([]);
    } else if (pencil && l.sketch && l.pts[0].length > 2) {
      L.lineCap = 'round';
      drawPressureLine(L, l.pts, weight / s);
    } else {
      L.lineCap = opts.joints === 'overshoot' ? 'butt' : 'round';
      L.lineWidth = weight / s;
      pathPolyline(L, l.pts, closed);
      L.stroke();
    }
    if (l.arrowStart || l.arrowEnd) drawArrows(L, l, weight, s, opts.lineArrowScale || opts.arrowScale || opts.annoScale || s);
    if (l.earth) drawEarth(L, l.pts, l.earth, s, weight); // (a detached elevation's ground line)
  }
  L.restore();

  drawVoids(L, elements, s, inkFor);
  hideUnderStairWalls(L, elements);
  const saz = opts.lineArrowScale || opts.arrowScale || opts.annoScale || s;
  drawStairs(L, elements, s, inkFor, saz);
  if (!opts.noMarks) markStrayUnderWalls(L, elements, s);
  for (const st of opts.stairsAbove || []) drawStairAbove(L, st, s, ink, saz);
  drawFurniture(L, elements, s, inkFor);
  clearUnderTexts(L, elements);
  drawTexts(L, elements, s, inkFor);
  drawLiveElevations(L, elements, s, inkFor, opts.erasingKeys);
  drawLevels(L, opts.hideSpots || opts.hideContours ? elements.filter((e) => !(opts.hideSpots && e.type === 'spot') && !(opts.hideContours && e.type === 'contour')) : elements, s, inkFor, opts.hideSlopes, !!opts.contourRevise);
  drawScaleBars(L, elements, s, inkFor);
  drawRoofPlan(L, elements, s, inkFor, opts.roofView || 'outline');
  drawAreaLabels(L, elements, s, ink);
  drawDims(L, elements, s, inkFor, opts.annoScale || s, opts.arrowScale || opts.annoScale || s);

  if (opts.joints === 'overshoot') {
    const ov = (opts.overshootPx || 4) / s;
    const { wallMarks, lineMarks } = overshootMarks(elements);
    L.save();
    L.lineCap = 'butt';
    L.strokeStyle = ink;
    L.lineWidth = lw * 0.85;
    L.beginPath();
    for (const mk of wallMarks) { L.moveTo(mk.p[0], mk.p[1]); L.lineTo(mk.p[0] + mk.d[0] * ov, mk.p[1] + mk.d[1] * ov); }
    L.stroke();
    L.lineWidth = 1.2 / s;
    L.beginPath();
    for (const mk of lineMarks) { L.moveTo(mk.p[0], mk.p[1]); L.lineTo(mk.p[0] + mk.d[0] * ov, mk.p[1] + mk.d[1] * ov); }
    L.stroke();
    L.restore();
  }

  // Pencil: knock a fine graphite grain out of the linework.
  if (pencil) {
    L.save();
    L.setTransform(1, 0, 0, 1, 0, 0);
    L.globalCompositeOperation = 'destination-in';
    L.fillStyle = getGrain(L);
    L.fillRect(0, 0, layer.width, layer.height);
    L.restore();
    // Solid wall fills stay solid (no grain).
    paintWallFills();
  }

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
}

// Floor textures for room fills, drawn in the room's outline at true size, turned to f.texAngle
// (degrees), all on one shared layout across the drawing:
//   plank  4" wood boards (long edges only); plank6: 6" boards
//   t12    12"×12" tile, grid
//   t24    24"×24" tile, grid
// (t2x12 running bond and t18 grid are still drawn for fills made with them earlier)
export const TEXTURES = { plank: 'Wood 4"', plank6: 'Wood 6"', concrete: 'Concrete', stucco: 'Stucco', metal: 'Metal siding', t12: 'Tile 12×12', t24: 'Tile 24×24', glass: 'Glass' };
const SQUARE_TILES = { t12: 12, t18: 18, t24: 24 };
// Floor patterns: the repeat (along the boards / rows, and across them), in inches.
const TEX_REPEAT = { plank: [4, 4], plank6: [6, 6], concrete: [24, 24], stucco: [24, 24], metal: [2.5, 2.5], t2x12: [12, 2], t12: [12, 12], t18: [18, 18], t24: [24, 24] };
// Where a centred floor's pattern starts: a whole tile (or board) sits in the middle of the
// room, with equal cuts on opposite sides; worked out afresh as the room or direction changes.
export function centredOrigin(f) {
  const [pu, pv] = TEX_REPEAT[f.texture] || [12, 12];
  const a = ((f.texAngle || 0) * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of f.pts) { const u = p[0] * c + p[1] * sn, v = -p[0] * sn + p[1] * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const u = (u0 + u1) / 2 - pu / 2, v = (v0 + v1) / 2 - pv / 2;
  return [u * c - v * sn, u * sn + v * c];
}
const u0Box = (f) => Math.min(...f.pts.map((p) => p[0])), v0Box = (f) => Math.min(...f.pts.map((p) => p[1]));
function drawTexture(ctx, f, s, ink) {
  // anchored to the drawing's origin, so floors with the same texture and angle line up room to room
  // (unless the floor has been lined up on a point of its own, f.texOrigin, or centred in its room)
  const A = f.texCenter ? centredOrigin(f) : f.texOrigin || [0, 0], a = ((f.texAngle || 0) * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
  // the room's extent in the pattern's own frame (u along the boards/rows, v across)
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of f.pts) {
    const dx = p[0] - A[0], dy = p[1] - A[1], u = dx * c + dy * sn, v = -dx * sn + dy * c;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  ctx.save();
  // its outline, then less its holes (each its own cut, so one reaching past the outline still just cuts)
  ctx.beginPath();
  ctx.moveTo(f.pts[0][0], f.pts[0][1]); for (let i = 1; i < f.pts.length; i++) ctx.lineTo(f.pts[i][0], f.pts[i][1]); ctx.closePath();
  ctx.clip();
  if ((f.holes || []).length) {
    ctx.beginPath();
    ctx.rect(u0Box(f) - 1e5, v0Box(f) - 1e5, 2e5, 2e5);
    for (const ring of f.holes) { ctx.moveTo(ring[0][0], ring[0][1]); for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]); ctx.closePath(); }
    ctx.clip('evenodd');
  }
  ctx.translate(A[0], A[1]); ctx.rotate(a);
  // (wood boards are closer together than tile joints, so they're drawn fainter)
  const wood = f.texture === 'plank' || f.texture === 'plank6';
  ctx.strokeStyle = ink; ctx.globalAlpha = wood ? 0.32 : 0.5; ctx.lineWidth = (wood ? 0.45 : 0.6) / s; ctx.lineCap = 'butt';
  ctx.beginPath();
  const rows = (h) => { const out = []; for (let r = Math.floor(v0 / h); r * h <= v1; r++) out.push(r); return out; };
  const seg = (x0, y0, x1, y1) => { ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); };
  if (f.texture === 'plank' || f.texture === 'plank6') {
    const W = f.texture === 'plank6' ? 6 : 4; // board edges only (end joints left out: too busy at drawing scales)
    for (const r of rows(W)) seg(u0, r * W, u1, r * W);
  } else if (f.texture === 't2x12') {
    const H = 2, Lt = 12;
    for (const r of rows(H)) {
      const v = r * H, off = (Math.abs(r) % 2) * (Lt / 2);
      seg(u0, v, u1, v);
      for (let u = Math.floor((u0 - off) / Lt) * Lt + off; u <= u1; u += Lt) seg(u, v, u, v + H);
    }
  } else if (f.texture === 'concrete') {
    // a concrete finish seen from above: a light, sparse speckle (the same in every 2' square,
    // worked out from the square's place, so it doesn't change as the room is redrawn)
    const C = 24, rnd = (a, b, k) => { const x = Math.sin(a * 127.1 + b * 311.7 + k * 74.7) * 43758.5453; return x - Math.floor(x); };
    ctx.stroke(); ctx.globalAlpha = 0.5; ctx.fillStyle = ink; ctx.beginPath();
    const dot = Math.max(0.3, 0.85 / s); // (stays a visible speck when zoomed out)
    for (let i = Math.floor(u0 / C); i * C <= u1; i++) for (let j = Math.floor(v0 / C); j * C <= v1; j++) {
      const im = ((i % 4) + 4) % 4, jm = ((j % 4) + 4) % 4; // (an 8' repeat: no visible grid)
      for (let k = 0; k < 7; k++) { const x = i * C + rnd(im, jm, k) * C, y = j * C + rnd(jm, im, k + 50) * C, r = dot * (0.7 + rnd(im, jm, k + 90) * 0.6); ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
    }
    ctx.fill(); ctx.beginPath();
  } else if (f.texture === 'metal') {
    // metal siding: very fine, faint ribs every 2½", running across the pattern's direction (upright at 0°)
    ctx.stroke(); ctx.globalAlpha = 0.3; ctx.lineWidth = 0.35 / s; ctx.beginPath();
    for (let u = Math.floor(u0 / 2.5) * 2.5; u <= u1; u += 2.5) seg(u, v0, u, v1);
  } else if (f.texture === 'stucco') {
    // stucco: a fine, dense, random stipple (the same in every 2' square, from its place; a 12' repeat)
    const C = 24, rnd = (a, b, k) => { const x = Math.sin(a * 91.7 + b * 263.3 + k * 37.1) * 43758.5453; return x - Math.floor(x); };
    ctx.stroke(); ctx.globalAlpha = 0.45; ctx.fillStyle = ink; ctx.beginPath();
    const dot = Math.max(0.1, 0.33 / s);
    for (let i = Math.floor(u0 / C); i * C <= u1; i++) for (let j = Math.floor(v0 / C); j * C <= v1; j++) {
      const im = ((i % 6) + 6) % 6, jm = ((j % 6) + 6) % 6;
      for (let k = 0; k < 60; k++) { const x = i * C + rnd(im, jm, k) * C, y = j * C + rnd(jm + 7, im, k + 50) * C, r = dot * (0.6 + rnd(im, jm, k + 90) * 0.8); ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
    }
    ctx.fill(); ctx.beginPath();
  } else if (SQUARE_TILES[f.texture]) {
    const T = SQUARE_TILES[f.texture];
    for (let v = Math.floor(v0 / T) * T; v <= v1; v += T) seg(u0, v, u1, v);
    for (let u = Math.floor(u0 / T) * T; u <= u1; u += T) seg(u, v0, u, v1);
  }
  ctx.stroke();
  ctx.restore();
}

// Lines across doorways, in the floor texture's weight, on the wall's centreline:
//   threshold (two lines 3" apart): any exterior door, and where one floor changes to another
//     (texture, angle or colour) between rooms;
//   single line: a textured floor stopping at a door into a room with no floor texture;
//   none: the same floor carrying on through, or no floor and no outside on either side.
// (a floor lined up on its own, rather than with the drawing, doesn't run on into the next room)
const layoutOrigin = (f) => (f.texCenter ? centredOrigin(f) : f.texOrigin || [0, 0]);
// Two floors (same texture and direction) line up when their patterns' start points are a whole
// number of boards / tiles apart (boards have no end joints drawn, so only across them counts).
function sameLayout(f, g) {
  const A = layoutOrigin(f), B = layoutOrigin(g), a = ((f.texAngle || 0) * Math.PI) / 180;
  const dx = B[0] - A[0], dy = B[1] - A[1], u = dx * Math.cos(a) + dy * Math.sin(a), v = -dx * Math.sin(a) + dy * Math.cos(a);
  const [pu, pv] = TEX_REPEAT[f.texture] || [12, 12];
  const whole = (x, p) => { const r = ((x % p) + p) % p; return r < 0.05 || p - r < 0.05; };
  return f.texture === 'concrete' || f.texture === 'stucco' || (whole(v, pv) && (f.texture !== 'metal' || whole(u, pu)) && (f.texture === 'plank' || f.texture === 'plank6' || whole(u, pu)));
}
const sameFloor = (f, g) => f.texture === g.texture && (f.color || '') === (g.color || '')
  && ((((f.texAngle || 0) - (g.texAngle || 0)) % 180) + 180) % 180 === 0 && sameLayout(f, g);
// Which doors get a line or a threshold: [{ g, kind: 'single' | 'threshold' }].
// While something is being dragged, doors keep the answer they had (re-checking the
// whole plan every frame is too slow); it's worked out afresh once the change lands.
// On screen (onLate given), a changed plan first shows the doors as they were, and
// the fresh answer follows a moment later, so the edit itself appears at once.
let lastEdgeKinds = new Map(), lastEdgeEls = null, edgeTimer = null;
function doorEdges(elements, byId, live, onLate) {
  if (onLate && !live && elements === lastEdgeEls) live = true; // nothing changed: same answer
  else if (onLate && !live && lastEdgeEls) {
    clearTimeout(edgeTimer);
    edgeTimer = setTimeout(() => {
      lastEdgeKinds = new Map(doorEdgesNow(elements, byId).map((e) => [e.id, e.kind]));
      lastEdgeEls = elements;
      onLate();
    }, 30);
    live = true;
  }
  if (live) {
    const out = [];
    for (const op of elements) {
      if (op.type !== 'opening' || op.kind !== 'door' || !lastEdgeKinds.has(op.id)) continue;
      const w = byId.get(op.wallId);
      if (w) out.push({ g: openingGeom(op, w), kind: lastEdgeKinds.get(op.id) });
    }
    return out;
  }
  const out = doorEdgesNow(elements, byId);
  lastEdgeKinds = new Map(out.map((e) => [e.id, e.kind]));
  lastEdgeEls = elements;
  return out;
}
function doorEdgesNow(elements, byId) {
  const floors = elements.filter((e) => e.type === 'fill' && e.pts && e.texture && e.texture !== 'none' && e.texture !== 'glass');
  const out = [];
  for (const op of elements) {
    if (op.type !== 'opening' || op.kind !== 'door') continue;
    const w = byId.get(op.wallId);
    if (!w) continue;
    const g = openingGeom(op, w);
    const mid = mul(add(g.a, g.b), 0.5);
    const floorOn = (k) => floors.find((f) => pointInFill(add(mid, mul(g.n, k * g.thick * 0.4)), f));
    const inside = (k) => isEnclosed(elements, add(mid, mul(g.n, k * (g.thick / 2 + 14))));
    const A = floorOn(1), B = floorOn(-1);
    if (A && B) { if (!sameFloor(A, B)) out.push({ g, kind: 'threshold', id: op.id }); continue; }
    const inA = !!A || inside(1), inB = !!B || inside(-1);
    if (inA !== inB) out.push({ g, kind: 'threshold', id: op.id }); // exterior door
    else if ((A || B) && inA && inB) out.push({ g, kind: 'single', id: op.id }); // floor ends at an unfloored room
  }
  return out;
}
const TH = 1.5; // half the threshold's width
// The floors stop at a threshold: the strip between its two lines is cleared back to the page.
function clearThresholds(ctx, edges) {
  ctx.save();
  ctx.fillStyle = COLORS.bg;
  ctx.beginPath();
  for (const { g, kind } of edges) {
    if (kind !== 'threshold') continue;
    const q = [add(g.a, mul(g.n, TH)), add(g.b, mul(g.n, TH)), add(g.b, mul(g.n, -TH)), add(g.a, mul(g.n, -TH))];
    ctx.moveTo(...q[0]); for (const p of q.slice(1)) ctx.lineTo(...p); ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}
function drawFloorEdges(ctx, edges, s, ink) {
  ctx.save();
  ctx.strokeStyle = ink; ctx.globalAlpha = 0.5; ctx.lineWidth = 0.6 / s; ctx.lineCap = 'butt';
  ctx.beginPath();
  const line = (g, off) => { ctx.moveTo(...add(g.a, mul(g.n, off))); ctx.lineTo(...add(g.b, mul(g.n, off))); };
  for (const { g, kind } of edges) {
    if (kind === 'threshold') { line(g, TH); line(g, -TH); } else line(g, 0);
  }
  ctx.stroke();
  ctx.restore();
}

// A window's mullions in plan, drawn as short pieces of wall: 2" long and the wall's full thickness
// (not true to size, but it reads well in a sketch). e grows each piece all round (for its outline).
function mullionPolys(op, w, e = 0) {
  const g = openingGeom(op, w), h = g.thick / 2 + e, half = 1 + e;
  const L = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]) || 1, u = [(g.b[0] - g.a[0]) / L, (g.b[1] - g.a[1]) / L], n = g.n;
  return ((op.mull && op.mull.v) || []).map((m) => {
    const t = mullionAlong(m, g.width), c = [g.a[0] + u[0] * t, g.a[1] + u[1] * t];
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [c[0] + u[0] * half * i + n[0] * h * j, c[1] + u[1] * half * i + n[1] * h * j]);
  });
}

// High windows, above the plan's cut: the wall runs on solid, and each window's drawn dashed in it
// (its glass, and its jambs across the wall), over the walls' fills.
function drawHighWindows(ctx, elements, byId, s, inkFor) {
  ctx.save();
  ctx.lineCap = 'butt'; ctx.lineWidth = 1.2 / s; ctx.setLineDash([5 / s, 3 / s]);
  for (const op of elements) {
    if (!isHighOpening(op)) continue;
    const w = byId.get(op.wallId);
    if (!w) continue;
    const g = openingGeom(op, w), h = g.thick / 2;
    ctx.strokeStyle = inkFor(op.id);
    ctx.beginPath();
    ctx.moveTo(...g.a); ctx.lineTo(...g.b);
    for (const e of [g.a, g.b]) { ctx.moveTo(...add(e, mul(g.n, h))); ctx.lineTo(...add(e, mul(g.n, -h))); }
    ctx.stroke();
  }
  ctx.restore();
}
function drawOpenings(ctx, elements, byId, s, inkFor, wallLw = 2.4 / s) {
  ctx.save();
  ctx.lineCap = 'butt';
  for (const op of elements) {
    if (op.type !== 'opening' || op.kind === 'gap') continue;
    const w = byId.get(op.wallId);
    if (!w) continue;
    const g = openingGeom(op, w);
    const h = g.thick / 2;
    ctx.strokeStyle = inkFor(op.id);
    if (isHighOpening(op)) continue; // (drawn over the wall fills: drawHighWindows)
    if (op.kind === 'window') {
      // Wall faces across the opening: light and thin. Glass: one line, a little lighter than the walls.
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 0.9 / s;
      ctx.beginPath();
      for (const k of [1, -1]) {
        ctx.moveTo(...add(g.a, mul(g.n, k * h))); ctx.lineTo(...add(g.b, mul(g.n, k * h)));
      }
      ctx.stroke();
      ctx.globalAlpha = 0.95;
      ctx.lineWidth = 2 / s;
      ctx.beginPath(); ctx.moveTo(...g.a); ctx.lineTo(...g.b); ctx.stroke();
      // mullions: short pieces of wall, the glass line cleared through them and outlined like the
      // walls, just outside their faces (the wall fill, if any, goes in with the walls' own)
      if (op.mull && op.mull.v && op.mull.v.length) {
        ctx.globalAlpha = 1; const mLw = wallLw * 0.5; ctx.lineWidth = mLw; ctx.lineJoin = 'miter'; // a little lighter than the walls
        ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = '#000';
        for (const poly of mullionPolys(op, w)) { pathPolyline(ctx, poly, true); ctx.fill(); }
        ctx.globalCompositeOperation = 'source-over';
        for (const poly of mullionPolys(op, w, mLw / 2)) { pathPolyline(ctx, poly, true); ctx.stroke(); }
      }
      ctx.restore();
    } else if (op.kind === 'cased') {
      // an opening with a head over it: the head, dashed, along both faces
      ctx.save();
      ctx.lineWidth = 1 / s; ctx.setLineDash([4 / s, 3 / s]);
      ctx.beginPath();
      for (const k of [1, -1]) { ctx.moveTo(...add(g.a, mul(g.n, k * h))); ctx.lineTo(...add(g.b, mul(g.n, k * h))); }
      ctx.stroke();
      ctx.restore();
    } else if (op.kind === 'door') {
      const sg = op.flipS ? -1 : 1;
      if (op.dtype === 'bifold') {
        // bifold: panels shown partly folded, a V of two panels off the jamb (one V, or one off
        // each jamb when the opening is wider than 3')
        const pairs = g.width > 36 ? [[g.a, g.dir], [g.b, mul(g.dir, -1)]] : [op.flipH ? [g.b, mul(g.dir, -1)] : [g.a, g.dir]];
        const p = g.width / (2 * pairs.length), th = (60 * Math.PI) / 180; // panel length; each panel 30 degrees short of fully folded open
        ctx.lineWidth = 2 / s;
        ctx.beginPath();
        for (const [J, u] of pairs) {
          const J0 = add(J, mul(g.n, h * sg));
          const apex = add(J0, add(mul(u, p * Math.cos(th)), mul(g.n, sg * p * Math.sin(th))));
          const tip = add(J0, mul(u, 2 * p * Math.cos(th)));
          ctx.moveTo(...J0); ctx.lineTo(...apex); ctx.lineTo(...tip);
        }
        ctx.stroke();
        continue;
      }
      // a single door swings from one jamb; a pair, one leaf from each jamb, meeting in the middle
      const leaves = op.dtype === 'pair'
        ? [[g.a, g.b, g.width / 2], [g.b, g.a, g.width / 2]]
        : [[op.flipH ? g.b : g.a, op.flipH ? g.a : g.b, g.width]];
      for (const [hinge, latch, lw] of leaves) {
        const H = add(hinge, mul(g.n, h * sg));
        const Lq = add(latch, mul(g.n, h * sg)), Lp = add(H, mul(sub(Lq, H), lw / g.width));
        const leafEnd = add(H, mul(g.n, sg * lw));
        ctx.lineWidth = 2 / s;
        ctx.beginPath(); ctx.moveTo(...H); ctx.lineTo(...leafEnd); ctx.stroke();
        const a1 = Math.atan2(leafEnd[1] - H[1], leafEnd[0] - H[0]);
        const a2 = Math.atan2(Lp[1] - H[1], Lp[0] - H[0]);
        let diff = a2 - a1;
        while (diff > Math.PI) diff -= 2 * Math.PI;
        while (diff <= -Math.PI) diff += 2 * Math.PI;
        ctx.lineWidth = 1 / s;
        ctx.beginPath(); ctx.arc(H[0], H[1], lw, a1, a1 + diff, diff < 0); ctx.stroke();
      }
    }
  }
  ctx.restore();
}

// A stair on its own floor: its sides, a line at each riser, the UP arrow and a break line about 4'
// up; past the break (above the plan's cut) the risers are dashed.
// Its arrow, drawn as on a hand-drafted plan: the word just outside the riser it starts from, on the
// line's axis; the line from just short of the riser (a short heavy slash where it crosses it) on to
// an open arrowhead (the dimensions' own).
// (local stair coordinates: from/end along the run, dir +1 up the stair, -1 down it)
function stairArrow(ctx, el, g, from, dir, end, word, s, az) {
  const h = Math.min(5, g.hw * 0.3), m = measureText(word, h);
  const t1 = from - dir * 2.5, t0 = t1 - dir * m.w; // (t0: where the word begins, t1: where it ends)
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  // the slash at the riser
  ctx.lineWidth = (LINE_WEIGHTS.heavy || 3.5) / s;
  ctx.beginPath(); ctx.moveTo(from - 0.9, 0.9); ctx.lineTo(from + 0.9, -0.9); ctx.stroke();
  // the line, clear of the word
  ctx.lineWidth = (LINE_WEIGHTS.fine || 1) / s;
  ctx.beginPath(); ctx.moveTo(from - dir * 1.5, 0); ctx.lineTo(end, 0); ctx.stroke();
  if ((end - from) * dir > 7.5 / az) { ctx.lineWidth = 1.8 / s; openArrow(ctx, [end, 0], [dir, 0], 7.5 / az); }
  // the word, centred on the line and kept the right way up
  ctx.save();
  ctx.translate((t0 + t1) / 2, 0);
  const a = el.angle || 0;
  if (Math.cos(a) < -0.02 || (Math.abs(Math.cos(a)) <= 0.02 && Math.sin(a) > 0)) ctx.rotate(Math.PI);
  ctx.translate(-m.w / 2, -m.h / 2);
  strokeText(ctx, word, { h });
  ctx.restore();
  ctx.restore();
}
// "Open to below" areas: just their outline, light
function drawVoids(ctx, elements, s, inkFor) {
  for (const v of elements) {
    if (v.type !== 'void' || !v.pts || v.pts.length < 3) continue;
    const P = v.pts;
    ctx.save();
    ctx.strokeStyle = inkFor(v.id); ctx.lineWidth = 0.8 / s; ctx.globalAlpha *= 0.75; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(P[0][0], P[0][1]); for (const q of P.slice(1)) ctx.lineTo(q[0], q[1]); ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }
}
// how far past a stair's side its break line carries on, across a wall there: a little past that
// wall's far face, where the break crosses it (side -1: left going up, 1: right). Any wall along the side
// counts; with none there, it stops at the stair's edge.
function stairReach(elements, st, side) {
  const g = stairGeom(st);
  if (g.brk == null) return 0;
  const at = g.brk + (g.sl / g.hw) * side * g.hw; // (where the break meets this side)
  let reach = 0;
  for (const w of elements) {
    if (w.type !== 'wall' || !w.pts || w.pts.length < 2) continue;
    const c = wallCenter(w), t = w.thick || 6;
    for (let i = 0; i + 1 < c.length; i++) {
      const L = Math.hypot(c[i + 1][0] - c[i][0], c[i + 1][1] - c[i][1]), n = Math.max(1, Math.ceil(L / 2));
      for (let j = 0; j <= n; j++) {
        const q = [c[i][0] + ((c[i + 1][0] - c[i][0]) * j) / n, c[i][1] + ((c[i + 1][1] - c[i][1]) * j) / n], [a, x] = g.local(q);
        if (Math.sign(x) !== side || Math.abs(a - at) > t + 3) continue;
        const ax = Math.abs(x);
        if (ax - t / 2 > g.hw + 2 || ax + t / 2 < g.hw - 0.5) continue; // (its body meets the stair's edge)
        reach = Math.max(reach, ax + t / 2 - g.hw);
      }
    }
  }
  return reach > 0 ? Math.min(reach, 24) + 2.5 : 0; // (2½" past the face, as a break line is drawn by hand)
}
// The part of each "Under stair" wall on the low side of its stair's break line is below the plan's
// cut (under or beside the treads): wiped from the drawn walls, so only the part past the break shows.
function hideUnderStairWalls(ctx, elements) {
  const stairs = elements.filter((e) => e.type === 'stair' && e.p);
  const unders = elements.filter((e) => e.type === 'wall' && e.under && e.pts && e.pts.length >= 2);
  if (!stairs.length || !unders.length) return;
  ctx.save();
  ctx.beginPath();
  for (const w of unders) {
    const c = wallCenter(w), h = w.thick / 2 + 1.5, A = offsetPolyline(c, h, false), B = offsetPolyline(c, -h, false).reverse();
    ctx.moveTo(A[0][0], A[0][1]); for (const q of [...A.slice(1), ...B]) ctx.lineTo(q[0], q[1]); ctx.closePath();
  }
  ctx.clip('nonzero');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  for (const st of stairs) {
    const g = stairGeom(st), W = g.hw + 24, k = g.sl / g.hw, end = g.brk == null ? g.run : g.brk;
    const s0 = -4; // (a little before the first riser: the wall's end there goes too)
    const P = g.brk == null ? [g.at(s0, -W), g.at(end, -W), g.at(end, W), g.at(s0, W)] : [g.at(s0, -W), g.at(end - k * W, -W), g.at(end + k * W, W), g.at(s0, W)];
    ctx.moveTo(P[0][0], P[0][1]); for (const q of P.slice(1)) ctx.lineTo(q[0], q[1]); ctx.closePath();
  }
  ctx.fillStyle = '#000'; ctx.fill();
  ctx.restore();
}
// an "Under stair" wall with no stair over it: marked (dashed orange), so one drawn a little off isn't missed
function markStrayUnderWalls(ctx, elements, s) {
  const stairs = elements.filter((e) => e.type === 'stair' && e.p);
  for (const w of elements) {
    if (w.type !== 'wall' || !w.under || !w.pts || w.pts.length < 2) continue;
    const c = wallCenter(w);
    const qs = c.flatMap((q, i) => (i ? [[(q[0] + c[i - 1][0]) / 2, (q[1] + c[i - 1][1]) / 2], q] : [q]));
    if (qs.some((q) => stairOver(w, stairs, q))) continue;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,150,60,0.95)'; ctx.lineWidth = 2 / s; ctx.setLineDash([6 / s, 4 / s]);
    ctx.beginPath(); ctx.moveTo(c[0][0], c[0][1]); for (const q of c.slice(1)) ctx.lineTo(q[0], q[1]); ctx.stroke();
    ctx.restore();
  }
}
export function drawStairs(ctx, elements, s, inkFor, az = s) {
  for (const el of elements) {
    if (el.type !== 'stair' || !el.p) continue;
    const g = stairGeom(el), hw = g.hw, ink = inkFor(el.id);
    ctx.save();
    ctx.translate(el.p[0], el.p[1]); ctx.rotate(el.angle || 0);
    ctx.strokeStyle = ink; ctx.fillStyle = ink; ctx.lineWidth = 1.1 / s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const brk = g.brk, sl = g.sl;
    const side = (below) => {
      ctx.beginPath();
      if (below) { ctx.moveTo(-1, -hw - 1); ctx.lineTo(brk - sl, -hw - 1); ctx.lineTo(brk + sl, hw + 1); ctx.lineTo(-1, hw + 1); }
      else { ctx.moveTo(brk - sl, -hw - 1); ctx.lineTo(g.run + 1, -hw - 1); ctx.lineTo(g.run + 1, hw + 1); ctx.lineTo(brk + sl, hw + 1); }
      ctx.closePath(); ctx.clip();
    };
    const risers = () => { ctx.beginPath(); for (let k = 0; k < g.n; k++) { ctx.moveTo(k * g.tread, -hw); ctx.lineTo(k * g.tread, hw); } ctx.moveTo(0, -hw); ctx.lineTo(g.run, -hw); ctx.moveTo(0, hw); ctx.lineTo(g.run, hw); ctx.stroke(); };
    if (brk == null) risers();
    else {
      ctx.save(); side(true); risers(); ctx.restore();
      ctx.save(); side(false); ctx.lineWidth = 0.6 / s; ctx.setLineDash([4 / s, 3 / s]); risers(); ctx.restore(); // (finer: above the cut)
      // the break line, with its little zigzag (carried on across the walls beside it, where asked)
      const m = brk, z = Math.min(3, hw * 0.12), k = sl / hw, xl = -hw - (el.brkL ? stairReach(elements, el, -1) : 0), xr = hw + (el.brkR ? stairReach(elements, el, 1) : 0);
      ctx.beginPath(); ctx.moveTo(m + k * xl, xl);
      const f = sl < 0 ? -1 : 1; // (the zigzag leans with the line)
      ctx.lineTo(m - f * z * 0.6, -z * 1.5); ctx.lineTo(m + f * z, -z * 0.2); ctx.lineTo(m - f * z, z * 0.2); ctx.lineTo(m + f * z * 0.6, z * 1.5);
      ctx.lineTo(m + k * xr, xr); ctx.stroke();
    }
    // (it stops short of the break, about a tread and a half)
    stairArrow(ctx, el, g, 0, 1, Math.max(Math.min(24, g.run), (brk ?? g.run) - 1.5 * g.tread), 'UP', s, az);
    ctx.restore();
  }
}
// The same stair seen from the floor it comes up to: the opening's outline, the steps below it
// (light), and a DN arrow from the top.
export function drawStairAbove(ctx, el, s, ink, az = s) {
  const g = stairGeom(el), hw = g.hw;
  ctx.save();
  ctx.translate(el.p[0], el.p[1]); ctx.rotate(el.angle || 0);
  ctx.strokeStyle = ink; ctx.fillStyle = ink; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = 1.4 / s;
  ctx.strokeRect(0, -hw, g.run, 2 * hw);
  ctx.save(); ctx.globalAlpha *= 0.55; ctx.lineWidth = 1 / s;
  ctx.beginPath(); for (let k = 1; k < g.n - 1; k++) { ctx.moveTo(k * g.tread, -hw); ctx.lineTo(k * g.tread, hw); } ctx.stroke();
  ctx.restore();
  ctx.lineWidth = 1.1 / s;
  stairArrow(ctx, el, g, g.run, -1, Math.max(g.run * 0.35, g.run - 5 * g.tread), 'DN', s, az);
  ctx.restore();
}

function drawFurniture(ctx, elements, s, inkFor) {
  for (const el of elements) {
    if (el.type !== 'furn') continue;
    ctx.save();
    ctx.translate(el.p[0], el.p[1]);
    ctx.rotate(el.angle || 0);
    ctx.strokeStyle = inkFor(el.id);
    ctx.lineWidth = 1.1 / s;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    drawPiece(ctx, el.kind, el.w, el.d);
    ctx.restore();
  }
}

export function drawTextEl(ctx, el, color) {
  ctx.save();
  ctx.translate(el.p[0], el.p[1]);
  ctx.rotate(el.angle || 0);
  ctx.strokeStyle = color;
  strokeText(ctx, el.text, { h: el.h, bold: el.bold });
  ctx.restore();
}
// Notes sit on a clear patch: the linework beneath each one (walls, lines, furniture) is
// wiped from the layer, a little past the letters, so nothing competes with the text.
function clearUnderTexts(ctx, elements) {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  ctx.beginPath();
  for (const el of elements) {
    if (el.type !== 'text' || !el.text || !el.text.trim()) continue;
    const m = measureText(el.text, el.h), pad = el.h * 0.3;
    const c = Math.cos(el.angle || 0), sn = Math.sin(el.angle || 0);
    const P = (x, y) => [el.p[0] + x * c - y * sn, el.p[1] + x * sn + y * c];
    ctx.moveTo(...P(-pad, -pad)); ctx.lineTo(...P(m.w + pad, -pad)); ctx.lineTo(...P(m.w + pad, m.h + pad)); ctx.lineTo(...P(-pad, m.h + pad)); ctx.closePath();
  }
  ctx.fill('nonzero');
  ctx.restore();
}
// Roofs on the plan: 'outline' (overhead, as on a floor plan: the eave line dashed), 'full' (the
// roof plan: eaves, rakes, hips, ridges and valleys), or 'none'.
function drawRoofPlan(ctx, elements, s, inkFor, view) {
  if (view === 'none') return;
  const roofs = elements.filter((e) => e.type === 'roof' && e.pts && e.pts.length >= 3);
  if (!roofs.length) return;
  const lines = roofPlanLines(roofs);
  ctx.save();
  ctx.lineCap = 'round';
  // the roof plan on its own ('roofplan'): the walls below it dashed, where the roof overhangs them
  if (view === 'roofplan') {
    ctx.strokeStyle = inkFor(roofs[0].id); ctx.lineWidth = 0.9 / s; ctx.globalAlpha = 0.7;
    ctx.setLineDash([7 / s, 5 / s]); ctx.lineCap = 'butt';
    ctx.beginPath();
    for (const [a, b] of roofPlateLines(roofs)) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1; ctx.lineCap = 'round';
    view = 'full';
  }
  for (const l of lines) {
    if (view === 'outline' && l.kind !== 'eave' && l.kind !== 'rake') continue; // (parapets stand on the walls already drawn)
    ctx.strokeStyle = inkFor(l.roofId);
    ctx.lineWidth = (view === 'full' && (l.kind === 'eave' || l.kind === 'rake') ? 1.6 : 1.1) / s;
    ctx.globalAlpha = view === 'outline' ? 0.6 : 1;
    ctx.setLineDash(view === 'outline' ? [9 / s, 6 / s] : []);
    ctx.beginPath(); ctx.moveTo(l.pts[0][0], l.pts[0][1]); ctx.lineTo(l.pts[1][0], l.pts[1][1]); ctx.stroke();
  }
  // the roof plan's notes: parapet tops and low-slope arrows
  if (view === 'full') {
    ctx.setLineDash([]); ctx.globalAlpha = 1; ctx.strokeStyle = inkFor(roofs[0].id); ctx.lineWidth = 1 / s;
    for (const n of roofPlanNotes(roofs, fmtLv)) {
      if (n.kind === 'arrow') {
        const [a, b] = [n.a, n.b], ang = Math.atan2(b[1] - a[1], b[0] - a[0]), k = 6;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
        ctx.moveTo(b[0] - k * Math.cos(ang - 0.45), b[1] - k * Math.sin(ang - 0.45)); ctx.lineTo(b[0], b[1]); ctx.lineTo(b[0] - k * Math.cos(ang + 0.45), b[1] - k * Math.sin(ang + 0.45));
        ctx.stroke();
      } else {
        const h = 6, w = measureText(n.text, h).w;
        ctx.save(); ctx.translate(n.p[0], n.p[1]); ctx.rotate(n.angle); ctx.translate(-w / 2, -h / 2); strokeText(ctx, n.text, { h }); ctx.restore();
      }
    }
  }
  ctx.restore();
}
// Scale bars: the sheet's scale written above a bar in round feet, alternate quarters filled, with
// 0, half and the whole length under it. All drawn at true size, so they print right at any scale.
function drawScaleBars(ctx, elements, s, inkFor) {
  for (const el of elements) {
    if (el.type !== 'scalebar') continue;
    const g = scaleBarGeom(el), [x0, y] = el.p, x = x0 + g.bx; // (x: where the bar starts)
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = inkFor(el.id); ctx.lineWidth = Math.max(0.6 / s, g.R * 0.008);
    ctx.save(); ctx.translate(x0, y + g.ty); strokeText(ctx, g.label, { h: g.th }); ctx.restore();
    for (let k = 0; k < 4; k++) {
      ctx.beginPath(); ctx.rect(x + (g.L * k) / 4, y, g.L / 4, g.bh);
      if (k % 2 === 0) ctx.fill();
      ctx.stroke();
    }
    const mark = (t, at) => { const w = measureText(t, g.nh).w; ctx.save(); ctx.translate(at - w / 2, y + g.bh + g.nh * 0.4); strokeText(ctx, t, { h: g.nh }); ctx.restore(); };
    mark('0', x); mark(`${g.ft / 2}'`, x + g.L / 2); mark(`${g.ft}'`, x + g.L);
    ctx.restore();
  }
}
// Level zones (dashed, with their floor level) and ground spots (a target with the ground level).
// The main floor's level (+100'-0", say): patio levels are kept from it, and shown with it added.
let planDatum = 0;
export function setPlanDatum(n) { planDatum = n || 0; }
// a true level (FF, GR, a roof's plate): no + sign; fmtLvDiff: a difference (a level zone, from its floor)
const fmtLvAt = (n, plus) => { const neg = n < -0.01, q = Math.round(Math.abs(n) * 4) / 4, ft = Math.floor(q / 12), inch = +(q - ft * 12).toFixed(2); return `${neg ? '-' : plus && n > 0.01 ? '+' : ''}${ft}'-${inch}"`; };
const fmtLv = (n) => fmtLvAt(n, false), fmtLvDiff = (n) => fmtLvAt(n, true);
// A level marker: a small target, quarters filled, with its level beside it (sized to the
// drawing, as S notes are: 6" letters)
function levelTarget(ctx, m, text, s) {
  const hs = 6, r = 3.5;
  ctx.save(); ctx.lineWidth = Math.min(1 / s, 0.5);
  ctx.beginPath(); ctx.arc(m[0], m[1], r, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(m[0], m[1]); ctx.arc(m[0], m[1], r, -Math.PI / 2, 0); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(m[0], m[1]); ctx.arc(m[0], m[1], r, Math.PI / 2, Math.PI); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(m[0] - r * 1.5, m[1]); ctx.lineTo(m[0] + r * 1.5, m[1]); ctx.moveTo(m[0], m[1] - r * 1.5); ctx.lineTo(m[0], m[1] + r * 1.5); ctx.stroke();
  ctx.translate(m[0] + r * 1.7, m[1] - r * 0.6 - hs); strokeText(ctx, text, { h: hs });
  ctx.restore();
}
// Contours: the finished set dashed, with its levels along it; what revisions replaced, very faint.
// While revising, the existing ones dotted and the revisions dashed. None runs through the
// building or across a patio.
let fpCache = { walls: null, fp: null };
function buildingFootprint(elements) {
  const walls = elements.filter((e) => e.type === 'wall' && !e.partial);
  if (!(fpCache.walls && fpCache.walls.length === walls.length && fpCache.walls.every((w, i) => w === walls[i]))) fpCache = { walls, fp: walls.length ? floorFootprint(walls) : null };
  return fpCache.fp;
}
const inPolyR = (p, P) => { let c = false; for (let a = 0, b = P.length - 1; a < P.length; b = a++) if ((P[a][1] > p[1]) !== (P[b][1] > p[1]) && p[0] < ((P[b][0] - P[a][0]) * (p[1] - P[a][1])) / (P[b][1] - P[a][1]) + P[a][0]) c = !c; return c; };
// a polyline's runs that stay out of the building and the patios (looked at every few inches)
function clearRuns(pts, blocked) {
  const runs = [];
  let cur = null;
  const put = (p) => { if (blocked(p)) { if (cur && cur.length > 1) runs.push(cur); cur = null; } else (cur || (cur = [])).push(p); };
  put(pts[0]);
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
    for (let k = 1; k <= n; k++) put([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  if (cur && cur.length > 1) runs.push(cur);
  return runs;
}
function contourLabels(ctx, pts, text) {
  const segs = [];
  let total = 0;
  for (let i = 0; i + 1 < pts.length; i++) { const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]); segs.push({ a, b, L, s0: total }); total += L; }
  if (total < 96) return;
  const h = 8, w = measureText(text, h).w, n = Math.max(1, Math.round(total / 600));
  for (let k = 0; k < n; k++) {
    const at = (total * (k + 0.5)) / n, g = segs.find((q) => at <= q.s0 + q.L) || segs[segs.length - 1];
    if (!g || g.L < 1e-6) continue;
    const t = (at - g.s0) / g.L, p = [g.a[0] + (g.b[0] - g.a[0]) * t, g.a[1] + (g.b[1] - g.a[1]) * t];
    let ang = Math.atan2(g.b[1] - g.a[1], g.b[0] - g.a[0]);
    if (ang > Math.PI / 2 || ang <= -Math.PI / 2) ang += Math.PI;
    ctx.save(); ctx.translate(p[0], p[1]); ctx.rotate(ang); ctx.translate(-w / 2, -h - 2.5); strokeText(ctx, text, { h }); ctx.restore();
  }
}
function drawContours(ctx, elements, s, inkFor, revising) {
  const cs = elements.filter((e) => e.type === 'contour');
  if (!cs.length) return;
  const fp = buildingFootprint(elements);
  const patios = elements.filter((e) => e.type === 'patio' && e.pts && e.pts.length >= 3).map((e) => e.pts);
  const blocked = (p) => (fp && fp.contains(p)) || patios.some((P) => inPolyR(p, P));
  const { pieces, abandoned } = contourSets(cs);
  ctx.save();
  ctx.lineCap = 'round';
  for (const a of abandoned) {
    ctx.strokeStyle = inkFor(a.id); ctx.globalAlpha = 0.22; ctx.lineWidth = 0.8 / s; ctx.setLineDash([12, 6]);
    for (const r of clearRuns(a.pts, blocked)) { pathPolyline(ctx, r, false); ctx.stroke(); }
  }
  for (const c of pieces) {
    ctx.strokeStyle = ctx.fillStyle = inkFor(c.id); ctx.globalAlpha = 0.9; ctx.lineWidth = 1.2 / s;
    const dotted = revising && !c.rev;
    ctx.setLineDash(dotted ? [0.5, 5] : [12, 6]); if (dotted) ctx.lineWidth = 2 / s;
    const runs = clearRuns(c.pts, blocked);
    for (const r of runs) { pathPolyline(ctx, r, false); ctx.stroke(); }
    ctx.setLineDash([]);
    const text = fmtLv((c.z || 0) + planDatum);
    for (const r of runs) contourLabels(ctx, r, text);
  }
  ctx.restore();
}
function drawLevels(ctx, elements, s, inkFor, hideSlopes = false, revising = false) {
  drawContours(ctx, elements, s, inkFor, revising);
  // floor level markers: FF and the level, where they're put
  for (const f of elements) {
    if (f.type !== 'flmark') continue;
    ctx.save(); ctx.strokeStyle = ctx.fillStyle = inkFor(f.id); ctx.globalAlpha = 0.9;
    levelTarget(ctx, f.p, `FF ${fmtLv(f.z || 0)}`, s);
    ctx.restore();
  }
  for (const z of elements) {
    if (z.type !== 'zone' || !z.pts || z.pts.length < 3) continue;
    ctx.save();
    ctx.strokeStyle = inkFor(z.id); ctx.globalAlpha = 0.7; ctx.lineWidth = 1 / s; ctx.setLineDash([8 / s, 5 / s]);
    pathPolyline(ctx, z.pts, true); ctx.stroke(); ctx.setLineDash([]);
    const c = centroid(z.pts), text = `${z.name ? `${z.name.toUpperCase()} ` : ''}FF ${fmtLvDiff(z.level || 0)}`, h = 10 / s;
    ctx.globalAlpha = 0.9; ctx.translate(c[0] - measureText(text, h).w / 2, c[1] + h * 1.2); strokeText(ctx, text, { h });
    ctx.restore();
  }
  // Patios: outline dashed, their level at the high side, and an arrow down the slope to the low side's level
  for (const pa of elements) {
    if (pa.type !== 'patio' || !pa.pts || pa.pts.length < 3) continue;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = inkFor(pa.id); ctx.globalAlpha = 0.75; ctx.lineWidth = 1 / s; ctx.setLineDash([3 / s, 4 / s]);
    // (where two slabs meet: drawn once, lighter: a joint, not an edge)
    const allPa = elements.filter((e) => e.type === 'patio' && e.pts && e.pts.length >= 3);
    for (let i = 0; i < pa.pts.length; i++) {
      const o = sharedEdge(pa, i, allPa);
      if (o && o.id < pa.id) continue;
      ctx.globalAlpha = o ? 0.3 : 0.75;
      ctx.beginPath(); ctx.moveTo(...pa.pts[i]); ctx.lineTo(...pa.pts[(i + 1) % pa.pts.length]); ctx.stroke();
    }
    ctx.setLineDash([]);
    const dr = patioDrain(pa);
    ctx.globalAlpha = 0.9;
    // its level marker: a small target, with the level of its top there; under the level, an arrow
    // down the slope and the slope (they go together: drag the marker and they come along)
    const m = patioMark(pa), hs = 6, r = 3.5;
    if (!dr || hideSlopes) { levelTarget(ctx, m, fmtLv(patioZ(pa, m) + planDatum), s); ctx.restore(); continue; }
    // sloped: the target against its high side, with the high side's level; from it an arrow away down the
    // slope, the level on one side of it and the slope on the other (read from the bottom or the right)
    const lt = fmtLv((pa.level || 0) + planDatum), note = 'SLOPE', nh = hs * 0.85, u = dr.u;
    levelTarget(ctx, m, '', s);
    const W = Math.max(measureText(lt, hs).w, measureText(note, nh).w), a0 = r * 1.5, a1 = r * 1.7 + W + 6;
    ctx.save(); ctx.translate(m[0], m[1]); ctx.rotate(Math.atan2(u[1], u[0]));
    ctx.lineCap = ctx.lineJoin = 'round'; ctx.lineWidth = Math.min(1.5 / s, 0.7);
    ctx.beginPath(); ctx.moveTo(a0, 0); ctx.lineTo(a1, 0); ctx.stroke();
    ctx.lineWidth = Math.min(2.8 / s, 1.3); openArrow(ctx, [a1, 0], [1, 0], 3.2);
    // (turned to read: when the arrow points left, or straight down, the text reads back toward the target)
    const flip = u[0] < -1e-6 || (Math.abs(u[0]) <= 1e-6 && u[1] > 0);
    const put = (t, h, above) => {
      const w = measureText(t, h).w;
      ctx.save();
      if (flip) { ctx.rotate(Math.PI); ctx.translate(-r * 1.7 - w, above ? -2.1 - h : 1.8); }
      else ctx.translate(r * 1.7, above ? -2.1 - h : 1.8);
      strokeText(ctx, t, { h }); ctx.restore(); return w;
    };
    put(lt, hs, true); put(note, nh, false);
    ctx.restore();
    ctx.restore();
  }
  for (const p of elements) {
    if (p.type !== 'spot') continue;
    // (sized to the drawing, as S notes are: it zooms and prints with everything else)
    const r = 3.5;
    ctx.save();
    ctx.strokeStyle = inkFor(p.id); ctx.lineWidth = Math.min(1.2 / s, 0.6);
    ctx.beginPath(); ctx.arc(p.p[0], p.p[1], r, 0, Math.PI * 2); ctx.moveTo(p.p[0] - r * 1.6, p.p[1]); ctx.lineTo(p.p[0] + r * 1.6, p.p[1]); ctx.moveTo(p.p[0], p.p[1] - r * 1.6); ctx.lineTo(p.p[0], p.p[1] + r * 1.6); ctx.stroke();
    const text = `GR ${fmtLv((p.z || 0) + planDatum)}`, h = 6; // (kept from the main floor; shown as a true level)
    ctx.translate(p.p[0] + r * 1.8, p.p[1] - r * 1.6 - h); strokeText(ctx, text, { h });
    ctx.restore();
  }
}
// The ground under an elevation's ground line: a band below it (the way down is down, a unit
// vector), shading from the line's ink to nothing, following the line through its steps.
const EARTH_PX = 9;
function drawEarth(ctx, pts, down, s, lineW) {
  ctx.save();
  ctx.setLineDash([]); ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  const N = 9, band = EARTH_PX / s, top = lineW / 2 / s, step = band / N;
  ctx.lineWidth = step * 1.15;
  const a0 = ctx.globalAlpha;
  for (let i = 0; i < N; i++) {
    const o = top + step * (i + 0.5);
    ctx.globalAlpha = a0 * 0.95 * Math.pow(1 - i / N, 0.8);
    ctx.beginPath();
    pts.forEach((p, k) => { const q = [p[0] + down[0] * o, p[1] + down[1] * o]; if (k) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
    ctx.stroke();
  }
  ctx.restore();
}
// Live elevations: their lines and notes, projected from the plan (see elevHook).
// erasingKeys: "elevId|key" of lines the eraser is over, shown in the eraser's colour.
function drawLiveElevations(ctx, elements, s, inkFor, erasingKeys) {
  if (!elevHook.view) return;
  for (const el of elements) {
    if (el.type !== 'elev' || el.ref) continue; // (a reference elevation: drawn by the app, on screen only)
    const v = elevHook.view(el), ink = inkFor(el.id);
    for (const f of v.fills || []) drawTexture(ctx, f, s, ink); // (stucco walls, under the lines)
    if (v.shades && v.shades.length) {
      // (the sun's shadows: a light tone, laid down in one go so where pieces meet it doesn't double)
      ctx.save(); ctx.fillStyle = ink; ctx.globalAlpha = 0.2; ctx.beginPath();
      for (const P of v.shades) { ctx.moveTo(P[0][0], P[0][1]); for (let i = 1; i < P.length; i++) ctx.lineTo(P[i][0], P[i][1]); ctx.closePath(); }
      ctx.fill('nonzero'); ctx.restore();
    }
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const l of v.lines) {
      ctx.strokeStyle = erasingKeys && erasingKeys.has(`${el.id}|${l.key}`) ? COLORS.erase : ink;
      ctx.globalAlpha = l.faint ? 0.45 : 1;
      ctx.lineWidth = (l.w ?? LINE_WEIGHTS[l.weight] ?? 2) / s;
      ctx.setLineDash(l.dash ? [5 / s, 4 / s] : []);
      pathPolyline(ctx, l.pts, false); ctx.stroke();
      if (l.earth) drawEarth(ctx, l.pts, l.earth, s, l.w ?? 3.5);
    }
    ctx.restore();
    for (const t of v.texts) drawTextEl(ctx, t, ink);
  }
}
function drawTexts(ctx, elements, s, inkFor) {
  for (const el of elements) if (el.type === 'text' && el.text) drawTextEl(ctx, el, inkFor(el.id));
}

// Polygon centroid (for placing an area's label).
export function centroid(pts) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length], k = p[0] * q[1] - q[0] * p[1];
    a += k; cx += (p[0] + q[0]) * k; cy += (p[1] + q[1]) * k;
  }
  if (Math.abs(a) < 1e-9) return pts[0];
  return [cx / (3 * a), cy / (3 * a)];
}
export function areaLabel(el) {
  const sf = areaSF(el);
  const v = sf >= 100 ? Math.round(sf) : Math.round(sf * 10) / 10;
  return `${el.name ? el.name.toUpperCase() + '\n' : ''}${v.toLocaleString()} SF`;
}
// An area's name and size, centred on it (h = letter height in world units).
export function drawAreaLabel(ctx, el, h, color) {
  const text = areaLabel(el), c = centroid(el.pts), m = measureText(text, h);
  ctx.save();
  ctx.translate(c[0] - m.w / 2, c[1] - m.h / 2);
  ctx.strokeStyle = color;
  strokeText(ctx, text, { h, align: 'center' });
  ctx.restore();
}
function drawAreaLabels(ctx, elements, s, ink) {
  for (const el of elements) if (el.type === 'area' && el.pinned) drawAreaLabel(ctx, el, 7, ink);
}

// Feet-and-inches label, to the nearest inch.
export function formatDim(inches) {
  const q = Math.round(Math.abs(inches));
  const ft = Math.floor(q / 12), inch = q - ft * 12;
  return ft ? `${ft}'-${inch}"` : `${inch}"`;
}

function openArrow(ctx, tip, dir, size) {
  const ang = (42 * Math.PI) / 180;
  const rot = (v, a) => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a)];
  const b = mul(dir, -size);
  ctx.beginPath();
  ctx.moveTo(...add(tip, rot(b, ang))); ctx.lineTo(...tip); ctx.lineTo(...add(tip, rot(b, -ang)));
  ctx.stroke();
}

// Dimensions: light extension lines, a light dimension line with open arrows
// where it meets them, and the length written alongside.
// s sets line weights; z sets sizes (text, arrows, gaps). On screen they are the same;
// on a printed page z follows the drawing, so dimensions shrink with the scale like notes do.
// az: what arrowheads are sized to (by default the same as z)
export function drawDim(ctx, el, s, color, others = null, z = s, az = z) {
  const g = dimGeom(el);
  if (g.len < 1e-6) return;
  const gap = 12 / z, over = 9 / z; // clear gap between a measured point and its extension line
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color;
  ctx.globalAlpha = 0.8;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = 0.8 / s;
  ctx.beginPath();
  // Extension lines only where the dimension line sits off its point:
  // from just short of the point to a little past the dimension line.
  for (const m of g.marks) {
    const v = sub(m.at, m.base), L = Math.hypot(v[0], v[1]);
    if (L > gap * 1.5) {
      const u = [v[0] / L, v[1] / L];
      ctx.moveTo(...add(m.base, mul(u, gap)));
      ctx.lineTo(...add(m.at, mul(u, over)));
    }
  }
  // The dimension line carries on a little past the end extension lines.
  const runOn = 10 / z;
  ctx.moveTo(...add(g.p1, mul(g.d, -runOn))); ctx.lineTo(...add(g.p2, mul(g.d, runOn)));
  ctx.stroke();

  // Each segment: open arrows at both of its ends, and its own label.
  let ang = Math.atan2(g.d[1], g.d[0]);
  // Keep text upright; a vertical line reads bottom-to-top, so "above" is its left.
  if (ang >= Math.PI / 2 - 1e-6) ang -= Math.PI; else if (ang < -Math.PI / 2 - 1e-6) ang += Math.PI;
  const up = [Math.sin(ang), -Math.cos(ang)];      // "above" in the label's own frame
  const along = [Math.cos(ang), Math.sin(ang)];
  ctx.font = '600 9px -apple-system, Helvetica, sans-serif';
  const th = 11 / z, lift = 3 / z;
  const labels = [];
  const notes = el.notes || {};
  let seg = -1; // each segment's number in order along the string (its note, if any: el.notes[seg])
  for (let i = 0; i < g.marks.length - 1; i++) {
    const A = g.marks[i].at, B = g.marks[i + 1].at;
    const segLen = g.marks[i + 1].t - g.marks[i].t;
    if (segLen < 0.25) continue; // two points at the same place
    seg++;
    const note = notes[seg] && notes[seg].text ? notes[seg] : null;
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 1.8 / s;
    const size = 7.5 / az; // dimension arrowheads (line arrows are drawn separately)
    if (segLen > 2.4 * size) {
      openArrow(ctx, A, mul(g.d, -1), size);
      openArrow(ctx, B, g.d, size);
    } else {
      // tight: arrows sit outside, pointing in at the marks
      openArrow(ctx, A, g.d, size);
      openArrow(ctx, B, mul(g.d, -1), size);
    }
    const label = note && note.replace ? note.text : formatDim(segLen);
    const tw = (ctx.measureText(label).width + 6) / z;
    const fits = segLen * z > ctx.measureText(label).width + 30;
    const spot = (t, extra = 0) => add(add(A, mul(sub(B, A), t)), mul(up, lift + th / 2 + extra));
    let pos;
    if (!fits) {
      // too short for its label: lift it clear, above the segment
      pos = spot(0.5, th);
    } else {
      pos = spot(0.5);
      if (others && others.length) {
        const clear = (c) => {
          for (const [ox, oy] of [[0, 0], [-0.5, 0], [0.5, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
            const q = add(add(c, mul(along, ox * tw)), mul(up, oy * th));
            for (const o of others) if (o.hit(q) < 2 / z) return false;
          }
          return true;
        };
        const margin = Math.min(0.45, (tw / 2 + 10 / z) / Math.max(segLen, 1e-6));
        for (const t of [0.5, 0.38, 0.62, 0.26, 0.74, 0.15, 0.85]) {
          if (t < margin || t > 1 - margin) continue;
          if (clear(spot(t))) { pos = spot(t); break; }
        }
      }
    }
    labels.push([pos, label]);
    // a note under the number: below the dimension line, mid-segment
    if (note && !note.replace) labels.push([add(add(A, mul(sub(B, A), 0.5)), mul(up, -(lift + th / 2))), note.text]);
  }
  ctx.globalAlpha = 1;
  for (const [pos, label] of labels) {
    ctx.save();
    ctx.translate(pos[0], pos[1]);
    ctx.rotate(ang);
    ctx.scale(1 / z, 1 / z);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 4; ctx.strokeStyle = COLORS.bg;
    ctx.strokeText(label, 0, 0);
    ctx.fillText(label, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

function drawDims(ctx, elements, s, inkFor, z = s, az = z) {
  const dims = elements.filter((e) => e.type === 'dim');
  if (!dims.length) return;
  // Things a label should stay clear of.
  const byId = new Map(elements.map((e) => [e.id, e]));
  // (anything whose bounds are well away from a spot can't be in the way: skip the exact check)
  const obstacles = elements.filter((e) => e.type === 'wall' || e.type === 'line' || e.type === 'opening')
    .map((e) => {
      const b = elementBounds(e, byId), m = 12 + 4 / z;
      return { hit: (q) => (b && (q[0] < b.x0 - m || q[0] > b.x1 + m || q[1] < b.y0 - m || q[1] > b.y1 + m) ? Infinity : hitDistance(e, q, byId)) };
    });
  for (const el of dims) drawDim(ctx, el, s, inkFor(el.id), obstacles, z, az);
}

// Open arrowheads at either end of a line.
function drawArrows(ctx, l, weight, s, z = s) {
  // same size, shape and weight as a dimension's arrowheads, whatever the line's weight
  const pts = l.pts;
  const cum = cumLengths(pts);
  const L = cum[cum.length - 1];
  const size = 7.5 / z;
  const back = Math.min(size, L / 2);
  const heads = [];
  if (l.arrowEnd) heads.push([pts[pts.length - 1], pointAt(pts, cum, L - back).p]);
  if (l.arrowStart) heads.push([pts[0], pointAt(pts, cum, back).p]);
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = 1.8 / s;
  for (const [tip, from] of heads) openArrow(ctx, tip, norm(sub(tip, from)), size);
  ctx.restore();
}

function drawPressureLine(ctx, pts, base) {
  for (let i = 1; i < pts.length; i++) {
    const p = (pts[i - 1][2] + pts[i][2]) / 2;
    ctx.lineWidth = base * (0.45 + 1.1 * Math.min(1, p));
    ctx.beginPath();
    ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
    ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
  }
}
