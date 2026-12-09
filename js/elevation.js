// Elevations projected from the plan: four views square to a chosen wall, first placed beside
// the plan on the side each looks at (roof toward the plan, so the projection lines up).
// Each is a live element, re-projected from the plan whenever it's drawn.
//   walls: all one height (h) with a flat roof; only what's seen from outside is drawn
//   doors: head at 6'-8", with a frame line and a knob on the latch side
//   windows: 3'-0" sill to 7'-0" head: the frame, and a light line 2" inside it for the one fixed
//     sash; mullions drawn across later become pairs of light lines that break where they cross
import { wallCenter, openingGeom, uprightText, stairOver } from './model.js';
import { closestOnPolyline, offsetPolyline } from './geom.js';
import { measureText } from './font.js';
import { windowShape, doorShape } from './estyles.js';
import { roofZ, underRoof, roofSolids, parapetTopAt, roofGeometry } from './roof.js';
import { groundModel } from './ground.js';
import { patioZ, patioAt } from './patio.js';

const DOOR_HEAD = 80, WIN_SILL = 36, WIN_HEAD = 84;
const GAP = 96;       // between the plan (as far as it reaches) and the top of each elevation: clear of it
const STEP = 0.5;     // how finely each view is sampled to find what's in front
const RUN_ON = 24;    // the ground line runs on past the building at each end
const FRAME = 2;      // window frame, outer line to the light inner line
const MULLION = 2;    // a mullion's width, between its two lines
const GLASS_SET_BACK = 2.5; // glass behind the face of the frame (frames sit flush with the outside of the wall)

const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const segDist = (p, a, b) => { const v = [b[0] - a[0], b[1] - a[1]], L2 = v[0] * v[0] + v[1] * v[1] || 1, t = Math.max(0, Math.min(1, ((p[0] - a[0]) * v[0] + (p[1] - a[1]) * v[1]) / L2)); return Math.hypot(p[0] - a[0] - v[0] * t, p[1] - a[1] - v[1] * t); };
const fmtIn = (inches) => { const neg = inches < -0.25, q = Math.round(Math.abs(inches)), ft = Math.floor(q / 12); return `${neg ? '-' : ''}${ft}'-${q - ft * 12}"`; };
// Whether p is inside the polygon pts.
const inPoly = (p, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const a = pts[i], b = pts[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
// Ground level at a plan point: smooth between the spot elevations (each weighted by how near it
// is); with none, the ground is at the main floor (0).
export function gradeAt(spots, p) {
  if (spots && spots.at) return spots.at(p); // (a ground model: contours and spots)
  if (!spots || !spots.length) return 0;
  let wsum = 0, zsum = 0;
  for (const s of spots) { const d2 = (s.p[0] - p[0]) ** 2 + (s.p[1] - p[1]) ** 2; if (d2 < 0.01) return s.z; const w = 1 / d2; wsum += w; zsum += w * s.z; }
  return zsum / wsum;
}

// The four directions square to the wall nearest p (outward: the side each view looks at).
// (centerOf: a wall's centreline; sketched walls give their straightened one, so their wobble
// doesn't turn into a forest of little corners)
export function elevationDirections(wall, p, centerOf = wallCenter) {
  const c = centerOf(wall), k = closestOnPolyline(p, c).seg;
  const a = c[k], b = c[Math.min(k + 1, c.length - 1)];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1], u[0]];
  return [n, [-n[0], -n[1]], u, [-u[0], -u[1]]];
}

// Compass name for an outward direction, from the north arrow (degrees clockwise from up): the
// nearest of the eight points (north, northeast, east…).
export const COMPASS8 = ['NORTH', 'NORTHEAST', 'EAST', 'SOUTHEAST', 'SOUTH', 'SOUTHWEST', 'WEST', 'NORTHWEST'];
export function compass(d, northDeg) {
  const bearing = (Math.atan2(d[0], -d[1]) * 180) / Math.PI - (northDeg || 0); // clockwise from north
  return COMPASS8[((Math.round(bearing / 45) % 8) + 8) % 8];
}

// ---------- live elevations ----------
// A live elevation is one element: { type: 'elev', d (the side of the plan it looks at), H,
// O, ex, ey (where its ground-level origin sits on the sheet, and which ways its x and height run),
// planId (the drawing its plan is in; none: this one), hidden: [keys of projected lines erased] }.
// Its lines are projected from the plan each time it's drawn, so it follows the plan.
// In its own frame, x runs along the viewer's right (x = position along r in the plan) and h up.
export function elevFrame(d) { return { r: [d[1], -d[0]] }; }

// Where the four elevations go around the plan: { d, O, ex, ey } for each view, the roof toward the plan.
export function elevationPlacements(elements, wall, p, H, centerOf = wallCenter, datum = 0) {
  const walls = elements.filter((e) => e.type === 'wall');
  // how tall it gets: the walls, or the highest roof or parapet
  let tall = H;
  for (const r of elements) if (r.type === 'roof' && r.pts && r.pts.length >= 3) {
    const g = roofGeometry(r);
    for (const q of g.eave) tall = Math.max(tall, g.zAt(q) - datum);
    for (const q of g.parapets) tall = Math.max(tall, q.top - datum);
    for (const f of g.facets) for (const q of f.poly) tall = Math.max(tall, f.plane.z(q) - datum);
  }
  // what the plan reaches out to: walls, roofs, patios and decks; and its ground spots, dimensions,
  // notes and symbols, but only those near the building (not, say, an old detached elevation's notes)
  const reach = [];
  for (const w of walls) for (const q of centerOf(w)) reach.push([q, w.thick / 2]);
  for (const e of elements) {
    if (e.type === 'roof' && e.pts && e.pts.length >= 3) for (const q of roofGeometry(e).eave) reach.push([q, 0]);
    if (e.type === 'patio' && e.pts) for (const q of e.pts) reach.push([q, 0]);
  }
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const [q] of reach) { bx0 = Math.min(bx0, q[0]); by0 = Math.min(by0, q[1]); bx1 = Math.max(bx1, q[0]); by1 = Math.max(by1, q[1]); }
  const NEAR = 240; // (within 20' of the building)
  const near = (q) => q && q[0] > bx0 - NEAR && q[0] < bx1 + NEAR && q[1] > by0 - NEAR && q[1] < by1 + NEAR;
  for (const e of elements) {
    if (!['spot', 'dim', 'text', 'furn'].includes(e.type) || e.elevOf) continue;
    const pts = e.type === 'dim' ? (e.pts || [e.a, e.b]).filter(Boolean) : [e.p];
    if (!pts.length || !pts.every(near)) continue;
    if (e.type === 'dim') for (const q of (e.pts || [e.a, e.b]).filter(Boolean)) reach.push([q, Math.abs(e.off || 0) + 24]);
    if (e.type === 'spot' && e.p) reach.push([e.p, 50]); // (and its note beside it: about 4 feet of 6-inch letters)
    if (e.type === 'text' && e.p && !e.elevOf) { const L = measureText(e.text || ' ', e.h || 9).w, a = e.angle || 0; reach.push([e.p, e.h || 9], [[e.p[0] + Math.cos(a) * L, e.p[1] + Math.sin(a) * L], e.h || 9]); }
    if (e.type === 'furn' && e.p && !e.elevOf) reach.push([e.p, Math.max(e.w || 0, e.d || 0) / 2]);
  }
  return elevationDirections(wall, p, centerOf).map((d) => {
    let zmax = -Infinity;
    for (const [q, pad] of reach) zmax = Math.max(zmax, dot(q, d) + pad);
    const ground = zmax + GAP + tall;
    return { d, O: [d[0] * ground, d[1] * ground], ex: [d[1], -d[0]], ey: [-d[0], -d[1]] };
  });
}

// What an elevation shows, in its own frame (x, h): lines, notes and windows.
//   { k: 'line', key, pts, weight, faint? }   { k: 'text', key, x, hTop, text, h, bold }
//   { k: 'win', key, opId, x0, x1, sill, head, xs0, kx }  (a window: x of its start, and x per inch along it)
// look: the shared roof, trim and wall settings (see DEFAULT_LOOK).
const DOOR_SILL = 1.5; // a door sill's height at its face, inches
export const DEFAULT_LOOK = {
  roof: 'flat',   // 'flat' | 'shed' | 'gable'
  overhang: 0,    // roof edge past the walls, inches
  fascia: 0,      // depth of the roof edge band (0: none)
  pitch: 4,       // rise per 12 (shed and gable)
  ridge: null,    // gable: direction the ridge runs [x, y]; shed: direction it rises toward
  casing: 0,      // trim round windows and doors, inches wide (0: none)
  sill: false,    // a projecting sill under each window
  doorSill: false, // a sill (threshold) across the foot of each door and cased opening
  walls: 'none',  // 'none' | 'lap' | 'batten' | 'brick'
};
// site (optional): { floors: [{ id, name, level, height, elements }], spots: [{ p, z }] }: the floors
// (stacked, each at its level, with its level zones) and the ground's spot elevations. Without it,
// elements is a single floor at 0 on flat ground.
// How high walls rise, from the roofs and ceilings over them (shared by elevations and the 3D view).
// centers: wall id -> centreline; floorOfId: element id -> its floor ({ level, height, elements }).
export function heightRules(roofs, floors, centers, floorOfId) {
  const HR = rulesFor(roofs, floors, centers, floorOfId);
  // stairs, by floor (walls marked "Under stair" stop at the underside of the one over them)
  HR.stairsOf = new Map(floors.map((f) => [f, f.elements.filter((x) => x.type === 'stair' && x.p)]));
  // With floors stacked: where a floor above covers a wall (stands on it), the wall stops at its own
  // floor's ceiling instead of carrying on up to a roof (the roof is the upper floor's).
  if (floors.length > 1 && roofs.length) {
    const prints = new Map(floors.map((f) => [f, floorFootprint(f.elements)]));
    // (the level of the lowest floor over p, above fl's own; null where nothing stands over it)
    HR.coveredAbove = (fl, p) => { let lv = null; for (const g of floors) if ((g.level || 0) > (fl.level || 0) && prints.get(g) && prints.get(g).contains(p) && (lv == null || g.level < lv)) lv = g.level || 0; return lv; };
    HR.noRoof = rulesFor([], floors, centers, floorOfId);
  }
  return HR;
}

// A floor's footprint: everything inside its walls (the walls too), found on a fine grid:
// wall bodies (doors and windows ignored, small gaps at corners bridged) are marked, the
// outside is flooded in from the edges, and what's left is the floor.
// -> { contains(p), rects: [[x0, y0, x1, y1]] } (plan inches), or null without walls.
// (back: for a floor on the ground, its slab kept this far in from the outside, inches, but carried
// right to the walls inside, so its stepped edge never shows through the walls' outer faces)
export function floorFootprint(elements, holes = [], back = 0) {
  const segs = [];
  for (const w of elements) {
    if (w.type !== 'wall' || !w.pts || w.pts.length < 2) continue;
    const c = wallCenter(w), r = (w.thick || 6) / 2 + 2;
    for (let i = 0; i + 1 < c.length; i++) segs.push([c[i], c[i + 1], r]);
    const a = w.pts[0], b = w.pts[w.pts.length - 1];
    if (c.length > 2 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1) segs.push([c[c.length - 1], c[0], r]);
  }
  if (!segs.length) return null;
  let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
  for (const [a, b, r] of segs) for (const q of [a, b]) { X0 = Math.min(X0, q[0] - r); Y0 = Math.min(Y0, q[1] - r); X1 = Math.max(X1, q[0] + r); Y1 = Math.max(Y1, q[1] + r); }
  let cell = 2;
  if (((X1 - X0) / cell) * ((Y1 - Y0) / cell) > 600000) cell = Math.sqrt(((X1 - X0) * (Y1 - Y0)) / 600000);
  X0 -= cell * 2; Y0 -= cell * 2;
  const nx = Math.ceil((X1 - X0) / cell) + 3, ny = Math.ceil((Y1 - Y0) / cell) + 3;
  const g = new Uint8Array(nx * ny), core = new Uint8Array(nx * ny); // g: 1 wall, 2 outside; core: inside a wall's faces
  for (const [a, b, r] of segs) {
    const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - X0) / cell)), i1 = Math.min(nx - 1, Math.ceil((Math.max(a[0], b[0]) + r - X0) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - Y0) / cell)), j1 = Math.min(ny - 1, Math.ceil((Math.max(a[1], b[1]) + r - Y0) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const d = segDist([X0 + (i + 0.5) * cell, Y0 + (j + 0.5) * cell], a, b); if (d <= r) g[j * nx + i] = 1; if (d <= r - 2.5) core[j * nx + i] = 1; }
  }
  const stack = [];
  for (let i = 0; i < nx; i++) stack.push(i, (ny - 1) * nx + i);
  for (let j = 0; j < ny; j++) stack.push(j * nx, j * nx + nx - 1);
  while (stack.length) {
    const k = stack.pop();
    if (g[k]) continue;
    g[k] = 2;
    const i = k % nx;
    if (i > 0) stack.push(k - 1);
    if (i < nx - 1) stack.push(k + 1);
    if (k >= nx) stack.push(k - nx);
    if (k < nx * (ny - 1)) stack.push(k + nx);
  }
  // ("Open to below" areas on this floor: no floor there, so nothing stands on what's under them)
  const voids = elements.filter((e) => e.type === 'void' && e.pts && e.pts.length >= 3).map((e) => e.pts);
  const inPolys = (q, list) => list.some((P) => { let c = false; for (let a = 0, b = P.length - 1; a < P.length; b = a++) { if ((P[a][1] > q[1]) !== (P[b][1] > q[1]) && q[0] < ((P[b][0] - P[a][0]) * (q[1] - P[a][1])) / (P[b][1] - P[a][1]) + P[a][0]) c = !c; } return c; });
  const voidCell = voids.length ? new Uint8Array(nx * ny) : null;
  if (voidCell) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (inPolys([X0 + (i + 0.5) * cell, Y0 + (j + 0.5) * cell], voids)) voidCell[j * nx + i] = 1;
  const inside = (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && g[j * nx + i] !== 2 && !(voidCell && voidCell[j * nx + i]);
  // (the slab stops just inside the walls' outer faces, not at the bridging margin)
  // (holes: stair openings, cut out of the slab)
  const inHole = (q) => holes.some((P) => { let c = false; for (let a = 0, b = P.length - 1; a < P.length; b = a++) { if ((P[a][1] > q[1]) !== (P[b][1] > q[1]) && q[0] < ((P[b][0] - P[a][0]) * (q[1] - P[a][1])) / (P[b][1] - P[a][1]) + P[a][0]) c = !c; } return c; });
  const hole = holes.length ? new Uint8Array(nx * ny) : null;
  if (hole) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (inHole([X0 + (i + 0.5) * cell, Y0 + (j + 0.5) * cell])) hole[j * nx + i] = 1;
  let away = null; // (with back: how many cells each is in from the outside)
  if (back > 0) {
    const steps = Math.ceil(back / cell);
    away = new Uint8Array(nx * ny).fill(255);
    let ring = [];
    for (let k = 0; k < nx * ny; k++) if (g[k] === 2) { away[k] = 0; ring.push(k); }
    for (let d = 1; d <= steps && ring.length; d++) {
      const nxt = [];
      for (const k of ring) {
        const i = k % nx;
        for (const m of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k >= nx ? k - nx : -1, k < nx * (ny - 1) ? k + nx : -1]) if (m >= 0 && away[m] === 255) { away[m] = d; nxt.push(m); }
      }
      ring = nxt;
    }
  }
  const slab = away
    ? (i, j) => inside(i, j) && away[j * nx + i] === 255 && !(hole && hole[j * nx + i])
    : (i, j) => inside(i, j) && (g[j * nx + i] === 0 || core[j * nx + i] === 1) && !(hole && hole[j * nx + i]);
  // the floor as rectangles: runs along each row, stacked where the next rows repeat them
  const rects = [], open = new Map();
  for (let j = 0; j <= ny; j++) {
    const runs = [];
    if (j < ny) for (let i = 0; i < nx; i++) if (slab(i, j)) { const s = i; while (i + 1 < nx && slab(i + 1, j)) i++; runs.push(s + ',' + i); }
    const next = new Map();
    for (const key of runs) next.set(key, open.has(key) ? open.get(key) : j);
    for (const [key, j0] of open) if (!next.has(key)) { const [a, b] = key.split(',').map(Number); rects.push([X0 + a * cell, Y0 + j0 * cell, X0 + (b + 1) * cell, Y0 + j * cell]); }
    open.clear(); for (const [k, v] of next) open.set(k, v);
  }
  // its edges (around the outside, holes and open-to-below areas): runs where floor meets no floor
  const edges = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i < nx; i++) {
    const t = j > 0 && slab(i, j - 1), u = j < ny && slab(i, j);
    if (t === u) continue;
    const s = i; while (i + 1 < nx && (j > 0 && slab(i + 1, j - 1)) === t && (j < ny && slab(i + 1, j)) === u) i++;
    edges.push([X0 + s * cell, Y0 + j * cell, X0 + (i + 1) * cell, Y0 + j * cell]);
  }
  for (let i = 0; i <= nx; i++) for (let j = 0; j < ny; j++) {
    const t = i > 0 && slab(i - 1, j), u = i < nx && slab(i, j);
    if (t === u) continue;
    const s = j; while (j + 1 < ny && (i > 0 && slab(i - 1, j + 1)) === t && (i < nx && slab(i, j + 1)) === u) j++;
    edges.push([X0 + i * cell, Y0 + s * cell, X0 + i * cell, Y0 + (j + 1) * cell]);
  }
  return { contains: (p) => inside(Math.floor((p[0] - X0) / cell), Math.floor((p[1] - Y0) / cell)), rects, edges };
}

function rulesFor(roofs, floors, centers, floorOfId) {
  // Where a wall at plan point p meets the roof: a parapet's top, if it's under a parapet edge;
  // else the roof's underside, if it's under a roof; else null (its own height). (pad: extra reach)
  // The ceiling a wall under a roof meets: a low-slope roof's ceiling is flat, at the highest point
  // of its underside (so under a porch the wall runs straight up to the bottom of the roof's edge
  // band); a pitched roof's follows its slope.
  const lowSlope = (g) => g.lines.every((l) => l.gable || l.pitch < 2 / 12);
  const flatUnder = new Map();
  const ceilingAt = (p, pad, list = roofs) => {
    let z = null;
    for (const rf of list) {
      if (!underRoof([rf], p, pad)) continue;
      const g = roofGeometry(rf);
      let v;
      // (but a wall along an edge without a parapet — an eave — meets the roof where it is)
      const atEave = g.lines.some((l) => !l.parapet && segDist(p, l.A, l.B) <= pad + 1);
      if (lowSlope(g) && !atEave) { if (!flatUnder.has(rf.id)) flatUnder.set(rf.id, Math.max(...g.plateLine.map((q) => g.underAt(q)))); v = flatUnder.get(rf.id); }
      else v = g.inside(p) ? g.underAt(p) : null;
      if (v != null && (z == null || v > z)) z = v;
    }
    return z;
  };
  // A parapet's top, for a wall running along under it: (u: the wall's direction there) only a
  // parapet running the same way, and only along its length (a wall crossing under a parapet's line,
  // or carrying on past its end, isn't the wall it stands on)
  const parapetTopAlong = (w, p, u, reach) => {
    let top = null;
    const Lu = Math.hypot(u[0], u[1]) || 1;
    for (const rf of roofs) for (const q of roofGeometry(rf).parapets) {
      const v = [q.B[0] - q.A[0], q.B[1] - q.A[1]], L = Math.hypot(v[0], v[1]) || 1;
      if (Math.abs(u[0] * v[1] - u[1] * v[0]) / (Lu * L) > 0.15) continue;
      const t = ((p[0] - q.A[0]) * v[0] + (p[1] - q.A[1]) * v[1]) / (L * L);
      const along = Math.max(1, w.thick / 2) / L;
      if (t < -along || t > 1 + along) continue;
      if (Math.abs((p[0] - q.A[0]) * v[1] - (p[1] - q.A[1]) * v[0]) / L > reach) continue;
      if (top == null || q.top > top) top = q.top;
    }
    return top;
  };
  const roofTopAt = (w, p, pad = 0, u = null) => {
    const pt = u ? parapetTopAlong(w, p, u, w.thick + 2 + pad) : parapetTopAt(roofs, p, w.thick + 2 + pad);
    if (pt != null) return pt;
    if (!underRoof(roofs, p, w.thick + 1 + pad)) return null;
    return ceilingAt(p, w.thick + 1 + pad) ?? roofZ(roofs, p, true);
  };
  // A short wall (a column, a pier) rises as a whole to the underside of the roof over any part of
  // it, so its top comes out level and it meets the roof structure above it (a parapet's band
  // over it is drawn by the roof).
  const shortTops = new Map();
  // whether another wall on its floor meets either end of it
  const wallsOf = new Map(floors.map((fl) => [fl, fl.elements.filter((e) => e.type === 'wall' && centers.has(e.id))]));
  const joined = (w, c) => {
    const fl = floorOfId.get(w.id) || floors[0], ends = [c[0], c[c.length - 1]];
    return (wallsOf.get(fl) || []).some((o) => {
      if (o.id === w.id || o.partial || o.h > 0) return false;
      const oc = centers.get(o.id), r = (o.thick || 6) / 2 + (w.thick || 6) / 2 + 1;
      return ends.some((e) => oc.some((q, i) => i + 1 < oc.length && segDist(e, q, oc[i + 1]) <= r));
    });
  };
  const shortTop = (w) => {
    if (shortTops.has(w.id)) return shortTops.get(w.id);
    // (short: under 5' long, or a small closed shape like a column's box: under 4' across)
    const c = centers.get(w.id); let L = 0; for (let i = 1; i < c.length; i++) L += Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]);
    const xs = c.map((q) => q[0]), ys = c.map((q) => q[1]), across = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    let v;
    if (L >= 60 && across >= 48) v = undefined; // (not short)
    else if (joined(w, c)) v = undefined; // (a stub of wall joined to others is a wall, not a column)
    else {
      const pts = [...c, ...offsetPolyline(c, w.thick / 2, false), ...offsetPolyline(c, -w.thick / 2, false)];
      const tops = pts.map((q) => (underRoof(roofs, q, w.thick + 5) ? ceilingAt(q, w.thick + 5) : null)).filter((z) => z != null);
      v = tops.length ? Math.max(...tops) : null;
    }
    shortTops.set(w.id, v); return v;
  };
  // Ceilings. A full-height wall rises to the ceiling on either side of it (the higher one). The
  // ceiling over a spot: a ceiling area's there (flat, following the roof, or sloped), else the
  // underside of a roof whose ceiling follows it, else the floor's own ceiling height.
  // (roofs drawn before ceilings could be chosen: their ceiling follows the roof)
  const followRoofs = roofs.filter((rf) => rf.ceiling !== 'default');
  const ceilAreas = new Map(floors.map((fl) => [fl, fl.elements.filter((e) => e.type === 'ceiling' && e.pts && e.pts.length >= 3)]));
  const anyCeil = [...ceilAreas.values()].some((a) => a.length);
  const ceilingOver = (fl, q, base) => {
    const list = ceilAreas.get(fl) || [];
    for (let i = list.length - 1; i >= 0; i--) { // (the last drawn is on top)
      const cz = list[i];
      if (!inPoly(q, cz.pts)) continue;
      if (cz.kind === 'roof') return roofs.length ? ceilingAt(q, 0) : null;
      if (cz.kind === 'sloped') {
        const k = cz.low || 0, A = cz.pts[k % cz.pts.length], B = cz.pts[(k + 1) % cz.pts.length];
        const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
        const off = Math.abs(((q[0] - A[0]) * (B[1] - A[1]) - (q[1] - A[1]) * (B[0] - A[0])) / L);
        return base + (cz.h || 96) + ((cz.pitch || 0) / 12) * off;
      }
      return base + (cz.h || 96);
    }
    return followRoofs.length && underRoof(followRoofs, q, 0) ? ceilingAt(q, 0, followRoofs) : null;
  };
  // Along the outside of a roof (its plate line) a wall bears the roof: it rises to meet it (an eave, a gable's rake).
  // (u: the wall's direction: only a wall running along that edge, not one ending against it)
  const bearsRoof = (w, p, u) => roofs.some((rf) => {
    const P = roofGeometry(rf).plateLine;
    return P.some((a, i) => {
      const b = P[(i + 1) % P.length], v = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(v[0], v[1]) || 1;
      if (u && Math.abs(u[0] * v[1] - u[1] * v[0]) / ((Math.hypot(u[0], u[1]) || 1) * L) > 0.5) return false;
      return segDist(p, a, b) <= w.thick + 2;
    });
  });
  return { roofs, floors, centers, floorOfId, anyCeil, shortTop, parapetTopAlong, bearsRoof, roofTopAt, ceilingOver, ceilingAt };
}
// A full-height wall's top at plan point p (u: the wall's direction there; bot, top: its floor and
// its own top without roofs or ceilings).
export function wallTopAt(HR, w, p, u, bot, top) {
  const { roofs, floors, centers, floorOfId, anyCeil, shortTop, parapetTopAlong, bearsRoof, roofTopAt, ceilingOver } = HR;
  if (w.under && HR.stairsOf) {
    const hit = stairOver(w, HR.stairsOf.get(floorOfId.get(w.id) || floors[0]) || [], p);
    if (hit) return bot + hit.g.under(Math.max(0, Math.min(hit.g.run, hit.s)));
  }
  if (w.h > 0 || w.partial || (!roofs.length && !anyCeil)) return top;
  // under a floor above: up through its structure to that floor (so an outside wall runs on unbroken)
  { const lv = HR.coveredAbove ? HR.coveredAbove(floorOfId.get(w.id) || floors[0], p) : null; if (lv != null) return Math.max(lv, wallTopAt(HR.noRoof, w, p, u, bot, top)); }
  if (roofs.length) {
    const st = shortTop(w);
    if (st != null) return st;
  }
  if (roofs.length) {
    const pt = parapetTopAlong(w, p, u, w.thick + 2);
    // (unless a higher roof bears on it there: where a low roof's parapet meets a taller roof's
    // edge, the wall carries on straight up to that roof)
    // (only where the wall is under that roof itself, not just short of its edge: else where the
    // wall carries on past the taller roof, a stub of it would rise beyond the roof's bearing wall)
    if (pt != null) { const hi = HR.ceilingAt(p, 1); return hi != null && hi > pt ? hi : pt; }
  }
  let z = roofs.length && bearsRoof(w, p, u) ? roofTopAt(w, p, 0, u) : null;
  // the ceilings on its two sides
  const cc = centers.get(w.id), c = closestOnPolyline(p, cc);
  const a = cc[c.seg], b = cc[Math.min(c.seg + 1, cc.length - 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const nn = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L], reach = w.thick / 2 + 1.5;
  // (at an end, look from just inside it: the end of a wall stopped against another sits on that
  // wall's face, where the ceiling beyond it would otherwise count)
  for (const [e, f] of [[cc[0], cc[1]], [cc[cc.length - 1], cc[cc.length - 2]]]) {
    if (!f || Math.hypot(c.point[0] - e[0], c.point[1] - e[1]) >= reach) continue;
    const Lf = Math.hypot(f[0] - e[0], f[1] - e[1]) || 1, k = Math.min(reach, Lf / 2);
    c.point = [e[0] + ((f[0] - e[0]) / Lf) * k, e[1] + ((f[1] - e[1]) / Lf) * k];
  }
  const fl = floorOfId.get(w.id) || floors[0];
  for (const sd of [1, -1]) {
    const q = [c.point[0] + nn[0] * sd * reach, c.point[1] + nn[1] * sd * reach];
    const cz = ceilingOver(fl, q, bot) ?? top;
    if (z == null || cz > z) z = cz;
  }
  return z == null ? top : z;
}

export function projectElevation(elements, d, H, northDeg, centerOf = wallCenter, look = DEFAULT_LOOK, site = null) {
  look = { ...DEFAULT_LOOK, ...look };
  // Heights are worked out from the main floor (at 0 here) whatever level it's given (a 100'-0" datum,
  // say): every floor level and roof plate is taken relative to it (ground spots and patios are given from it already), and the notes add it back.
  const datum = (site && site.floors && site.floors.length && site.floors[0].level) || 0;
  const floors = site && site.floors && site.floors.length ? site.floors.map((f) => (datum ? { ...f, level: (f.level || 0) - datum } : f)) : [{ id: 'f1', name: 'Main', level: 0, height: null, elements }];
  const spots = groundModel(site && site.spots, site && site.contours); // (the ground: contours and spots, like patios given from the main floor already)
  const roofs = ((site && site.roofs) || []).filter((r) => r.pts && r.pts.length >= 3).map((r) => (datum ? { ...r, plate: (r.plate ?? 108) - datum } : r));
  const patios = ((site && site.patios) || []).filter((r) => r.pts && r.pts.length >= 3);
  const fmt = (n) => fmtIn(n + datum);
  const slabs = patios.filter((p) => p.kind !== 'deck'); // (on the ground: walls stand on them; decks stand clear)
  elements = floors.flatMap((f) => f.elements);
  const floorOfId = new Map();
  for (const f of floors) for (const e of f.elements) floorOfId.set(e.id, f);
  const zones = floors.flatMap((f) => f.elements.filter((e) => e.type === 'zone' && e.pts && e.pts.length > 2).map((z) => ({ f, z })));
  const lowest = Math.min(...floors.map((f) => f.level || 0));
  // a wall's floor level where it stands (its floor's, or a level zone's), and its own height
  const baseAt = (w, p) => { const f = floorOfId.get(w.id) || floors[0]; const z = zones.find((q) => q.f === f && inPoly(p, q.z.pts)); return (f.level || 0) + (z ? z.z.level || 0 : 0); };
  const tallOf = (w) => { const f = floorOfId.get(w.id) || floors[0]; return w.h > 0 ? w.h : f.height > 0 ? f.height : H; };
  const complex = floors.length > 1 || zones.length > 0 || spots.length > 0 || roofs.length > 0 || patios.length > 0 || floors.some((f) => f.level)
    || floors.some((f) => f.elements.some((e) => e.type === 'ceiling')); // (ceiling areas: walls' tops vary)
  // (a wall with no length — a stray tap — has no faces, and would only confuse how the others meet)
  const walls = elements.filter((e) => { if (e.type !== 'wall') return false; const c = centerOf(e); let L = 0; for (let i = 1; i < c.length; i++) L += Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]); return L > 0.5; });
  if (!walls.length) return [];
  const r = [d[1], -d[0]]; // the viewer's right, seen from outside
  // Every face of every wall, as segments: x along r, depth along d (bigger = nearer the viewer).
  // (each wall's faces run on to the outside corner where its end meets another wall, so a building's
  // face is as wide as its walls' outside corners; a free end gets its own end face)
  const centers = new Map(walls.map((w) => [w.id, centerOf(w)]));
  const faces = [];
  for (const w of walls) {
    let c = centers.get(w.id).map((q) => [q[0], q[1]]);
    if (c.length < 2) continue;
    const closed = Math.hypot(c[0][0] - c[c.length - 1][0], c[0][1] - c[c.length - 1][1]) < 0.5;
    const caps = [], miters = [], tees = []; // miters: [end index, the wall it meets at a corner]; tees: [end index, the wall whose side it runs into]
    if (!closed) {
      for (const atEnd of [false, true]) {
        const k = atEnd ? c.length - 1 : 0, q = c[k];
        // joined at a corner (to another wall's end): each face runs on to meet the matching face of
        // that wall (outside to outside, inside to inside); joined into the side of another wall (a
        // partition): as it is; not joined: a free end, with its end face
        let joined = false, corner = null, tee = null;
        for (const v of walls) {
          if (v === w) continue;
          const vc = centers.get(v.id), hit = closestOnPolyline(q, vc);
          if (hit.d >= Math.max(1.5, v.thick / 2 + 0.5)) continue; // (drawn by hand, ends often stop a little short)
          joined = true;
          if (!tee || hit.d < tee.d) tee = { v, vc, seg: hit.seg, d: hit.d };
          const nearEnd = Math.min(Math.hypot(q[0] - vc[0][0], q[1] - vc[0][1]), Math.hypot(q[0] - vc[vc.length - 1][0], q[1] - vc[vc.length - 1][1]));
          if (nearEnd <= v.thick / 2 + 1.5 && !corner) corner = { v, vc, seg: hit.seg };
        }
        if (corner) miters.push([k, corner]);
        else if (tee) tees.push([k, tee]);
        else if (!joined) caps.push(k);
      }
    }
    const sides = [1, -1].map((side) => offsetPolyline(c, (side * w.thick) / 2, closed));
    for (const [k, { v, vc, seg }] of miters) {
      const q = c[k], o = c[k === 0 ? 1 : c.length - 2], L = Math.hypot(q[0] - o[0], q[1] - o[1]) || 1, u = [(q[0] - o[0]) / L, (q[1] - o[1]) / L];
      const a = vc[seg], b = vc[Math.min(seg + 1, vc.length - 1)], Lv = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const tv = [(b[0] - a[0]) / Lv, (b[1] - a[1]) / Lv], nv = [-tv[1], tv[0]];
      const un = u[0] * nv[0] + u[1] * nv[1];
      if (Math.abs(un) < 0.05) continue; // (carrying straight on into it: both faces end at the joint)
      // which way the other wall's body lies from the corner (its far end)
      const far = Math.hypot(vc[0][0] - q[0], vc[0][1] - q[1]) > Math.hypot(vc[vc.length - 1][0] - q[0], vc[vc.length - 1][1] - q[1]) ? vc[0] : vc[vc.length - 1];
      const body = [far[0] - q[0], far[1] - q[1]];
      for (const F of sides) {
        const P0 = F[k], n = [P0[0] - q[0], P0[1] - q[1]];
        // its two choices: where this face's line meets each face of the other wall
        const ts = [1, -1].map((sd) => ((sd * v.thick) / 2 - ((P0[0] - a[0]) * nv[0] + (P0[1] - a[1]) * nv[1])) / un);
        // the outside face (on the side away from the other wall) runs to the farther; the inside to the nearer
        const outside = n[0] * body[0] + n[1] * body[1] < 0;
        const t = outside ? Math.max(...ts) : Math.min(...ts);
        F[k] = [P0[0] + u[0] * t, P0[1] + u[1] * t];
      }
    }
    // run into the side of another wall: both faces stop at that wall's near face (so where they meet,
    // an inside corner, there's an edge to draw, and nothing pokes into the other wall)
    for (const [k, { v, vc, seg }] of tees) {
      const q = c[k], o = c[k === 0 ? 1 : c.length - 2], L = Math.hypot(q[0] - o[0], q[1] - o[1]) || 1, u = [(q[0] - o[0]) / L, (q[1] - o[1]) / L];
      const a = vc[seg], b = vc[Math.min(seg + 1, vc.length - 1)], Lv = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nv = [-(b[1] - a[1]) / Lv, (b[0] - a[0]) / Lv];
      const un = u[0] * nv[0] + u[1] * nv[1];
      if (Math.abs(un) < 0.3) continue; // (meeting it at a glancing angle: left as drawn)
      for (const F of sides) {
        const P0 = F[k];
        const ts = [1, -1].map((sd) => ((sd * v.thick) / 2 - ((P0[0] - a[0]) * nv[0] + (P0[1] - a[1]) * nv[1])) / un);
        const t = Math.min(...ts);
        if (Math.abs(t) < v.thick + 3) F[k] = [P0[0] + u[0] * t, P0[1] + u[1] * t];
      }
    }
    const segsOf = (f) => { const out = []; for (let i = 1; i < f.length; i++) out.push([f[i - 1], f[i]]); return out; };
    const all = [...segsOf(sides[0]).map((sg) => [1, sg]), ...segsOf(sides[1]).map((sg) => [-1, sg])];
    // a free end's face, across the wall's thickness
    for (const k of caps) { const i = k === 0 ? 0 : sides[0].length - 1; all.push([0, [sides[0][i], sides[1][i]]]); }
    for (const [side, [A, B]] of all) {
      {
        const xa = dot(A, r), xb = dot(B, r);
        if (Math.abs(xb - xa) < 1e-6) continue; // seen edge on
        const [P, Q] = xa < xb ? [A, B] : [B, A];
        const mid = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], bot = baseAt(w, mid), fl = floorOfId.get(w.id) || floors[0];
        faces.push({ w, side, x0: Math.min(xa, xb), x1: Math.max(xa, xb), z0: dot(P, d), z1: dot(Q, d), dir: [(B[0] - A[0]), (B[1] - A[1])], bot, top: bot + tallOf(w), lowest: (fl.level || 0) <= lowest + 0.01 });
      }
    }
  }
  if (!faces.length) return [];
  const depthAt = (f, x) => f.z0 + ((f.z1 - f.z0) * (x - f.x0)) / (f.x1 - f.x0);
  let xmin = Infinity, xmax = -Infinity;
  for (const f of faces) { xmin = Math.min(xmin, f.x0); xmax = Math.max(xmax, f.x1); }
  // patios reaching past the building's ends widen the view
  for (const pa of patios) for (const q of pa.pts) { xmin = Math.min(xmin, dot(q, r)); xmax = Math.max(xmax, dot(q, r)); }
  // Each patio as seen: its outline in (x along the view, depth); at x, its front edge (nearest the viewer)
  const patioViews = patios.map((pa) => ({ pa, P: pa.pts.map((q) => [dot(q, r), dot(q, d)]) }));
  const patioFront = (x) => {
    let best = null;
    for (const pv of patioViews) {
      const P = pv.P;
      for (let k = 0; k < P.length; k++) {
        const a = P[k], b = P[(k + 1) % P.length];
        if (Math.abs(b[0] - a[0]) < 1e-9 || x < Math.min(a[0], b[0]) || x > Math.max(a[0], b[0])) continue;
        const z = a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
        if (!best || z > best.z) best = { pv, z };
      }
    }
    if (!best) return null;
    const p = [r[0] * x + d[0] * best.z, r[1] * x + d[1] * best.z];
    return { pa: best.pv.pa, z: best.z, top: patioZ(best.pv.pa, p) };
  };

  // What's in front at each sample along the view: the nearest face.
  const n = Math.ceil((xmax - xmin) / STEP);
  // Walls can each have their own height (wall.h; otherwise the elevation's). Under a flat roof a
  // taller wall further back shows above a shorter one in front: at each sample, the faces stack up
  // from the ground, nearest first, each seen from where the ones in front of it stop to its own top.
  // (Shed and gable roofs are drawn over one height for now.)
  // (partial-height walls always have their own height)
  const heightOf = (f) => (f.w.partial && f.w.h > 0 ? f.w.h : look.roof === 'flat' && f.w.h > 0 ? f.w.h : H);
  // simple case: one floor at 0, flat ground: every face from 0 to its height
  if (!complex) for (const f of faces) { f.bot = 0; f.top = heightOf(f); }
  // Under a roof, a wall (without its own height) rises or stops to meet it: gable ends fill the
  // triangle under the rakes. (planAt: the point on a face at x, in the plan)
  const planAt = (f, x) => { const z = depthAt(f, x); return [r[0] * x + d[0] * z, r[1] * x + d[1] * z]; };
  const HR = heightRules(roofs, floors, centers, floorOfId);
  const topAt = (f, x) => wallTopAt(HR, f.w, planAt(f, x), f.side ? f.dir : [-f.dir[1], f.dir[0]], f.bot, f.top); // (an end face runs across its wall)
  // The ground: a section cut just in front of the nearest wall at each sample (flat at 0 without spots)
  const ground = new Array(n).fill(0);
  // where a patio's front edge is seen: its top there, and the ground just in front of it (gline: the ground line drawn)
  const ptop = new Array(n).fill(null), pbot = new Array(n).fill(null), pid = new Array(n).fill(null), gline = new Array(n).fill(0);
  const front = new Array(n), stack = new Array(n), occ = new Array(n).fill(null);
  let lastG = 0;
  for (let i = 0; i < n; i++) {
    const x = xmin + (i + 0.5) * STEP;
    const here = [];
    for (const f of faces) if (x >= f.x0 && x <= f.x1) here.push({ f, z: depthAt(f, x) });
    here.sort((a, b) => b.z - a.z);
    const at = (z) => [r[0] * x + d[0] * z, r[1] * x + d[1] * z];
    if (here.length) {
      // at the foot of the wall in front: a patio's top, or the ground
      const pz = slabs.length ? patioAt(slabs, at(here[0].z + 1)) : null;
      if (pz != null) lastG = pz;
      else if (spots.length) lastG = gradeAt(spots, at(here[0].z + 12));
      else lastG = 0;
    }
    const g = spots.length || patios.length ? lastG : 0;
    ground[i] = g;
    gline[i] = g;
    // a patio's front edge, seen in front of the walls (or past them)
    const pf = patios.length ? patioFront(x) : null;
    let occl = null; // what the patio's face or the deck's edge hides behind it
    if (pf && (!here.length || pf.z > here[0].z + 0.5)) {
      ptop[i] = pf.top; pid[i] = pf.pa.id;
      if (pf.pa.kind === 'deck') {
        // a deck: its framing's edge, the ground carrying on under it
        pbot[i] = pf.top - (pf.pa.deckThick ?? 12);
        gline[i] = spots.length ? gradeAt(spots, at(pf.z)) : 0;
        occl = [pbot[i], pf.top];
      } else {
        // a patio: its face from its top down to the ground in front (no spots: the ground is flush with its top)
        gline[i] = spots.length ? Math.min(pf.top, gradeAt(spots, at(pf.z + 12))) : pf.top;
        occl = [gline[i], pf.top];
      }
    } else if (!here.length && spots.length) gline[i] = gradeAt(spots, at(0));
    if (occl) occ[i] = { lo: occl[0], hi: occl[1], z: pf.z };
    // nearest first, each seen where nothing nearer (nor the ground) covers it
    const segs = [];
    let covered = occl ? [[-Infinity, g], occl] : [[-Infinity, g]];
    for (const { f } of here) {
      const lo0 = f.lowest && g < f.bot ? g : f.bot, hi0 = topAt(f, x); // (the lowest floor's walls go down to the ground)
      let parts = [[lo0, hi0]];
      for (const [c0, c1] of covered) parts = parts.flatMap(([a, b]) => (c1 <= a || c0 >= b ? [[a, b]] : [...(c0 > a ? [[a, c0]] : []), ...(c1 < b ? [[c1, b]] : [])]));
      for (const [a, b] of parts) if (b - a > 1e-6) segs.push({ f, lo: a, hi: b });
      covered = [...covered, [lo0, hi0]].sort((p, q) => p[0] - q[0]).reduce((m, iv) => { const l = m[m.length - 1]; if (l && iv[0] <= l[1]) l[1] = Math.max(l[1], iv[1]); else m.push([...iv]); return m; }, []);
    }
    segs.sort((a, b) => a.lo - b.lo);
    stack[i] = segs;
    front[i] = segs.length ? segs[0].f : null;
  }
  // the face seen at height h at sample i
  const ownerAt = (i, h) => { const sg = stack[i]; if (!sg) return null; for (const g of sg) if (h >= g.lo && h < g.hi) return g.f; return null; };

  const out = [];
  const rk = (v) => Math.round(v * 2) / 2;
  // Line weights: what's nearest is drawn heaviest, fading over the building's depth; and at any
  // depth, an outline against the sky or the ground (sil) is heaviest, then an edge in front of
  // something farther back (ovl), then a fold within one surface (fold). Doors and windows, and
  // wall materials, are finer still. w: the width, in the same units as LINE_WEIGHTS (CSS px).
  const shapes = roofs.length ? solidShapes(roofSolids(roofs), r, d) : [];
  const dm = depthMap(faces, depthAt, topAt, ground, n, xmin, shapes, occ);
  let zFront = -Infinity, zBack = Infinity;
  for (const f of faces) { zFront = Math.max(zFront, f.z0, f.z1); zBack = Math.min(zBack, f.z0, f.z1); }
  for (const o of occ) if (o) zFront = Math.max(zFront, o.z);
  const span = Math.max(24, zFront - zBack);
  const BASE = { sil: 2.55, ovl: 1.75, fold: 1.0, frame: 0.7, glass: 0.4, mat: 0.35 };
  const widthOf = (cls, t) => { const f = Math.max(0, Math.min(1, (zFront - t) / span)); return Math.max(0.25, Math.round(BASE[cls] * (1 - 0.55 * f) / 0.05) * 0.05); };
  const finite = (v) => v > -Infinity && v < Infinity;
  // the class and depth of a line at q (n: the line's normal there; t: its own depth, if known)
  const judge = (q, nrm, cls, t) => {
    if (!dm) return { cls: cls || 'fold', t: zFront };
    const a = dm.at(q[0] + nrm[0] * 2, q[1] + nrm[1] * 2), b = dm.at(q[0] - nrm[0] * 2, q[1] - nrm[1] * 2), c = dm.at(q[0], q[1]);
    if (t == null) { const near = [a, b, c].filter(finite); t = near.length ? Math.max(...near) : zFront; }
    if (cls) return { cls, t };
    if (!finite(a) || !finite(b)) return { cls: 'sil', t };
    return { cls: Math.abs(a - b) > 6 ? 'ovl' : 'fold', t, gap: Math.abs(a - b) };
  };
  let weighing = false;
  const line = (pts, weight = 'medium', key = null, extra = {}) => {
    key = key || `B:${pts.map((q) => `${rk(q[0])},${rk(q[1])}`).join(';')}`;
    const { cls, ts, ...rest } = extra;
    if (rest.w != null || !weighing || pts.length < 2) { out.push({ k: 'line', key, pts, weight, ...rest }); return; }
    // along it, every 3" or so: what kind of edge it is there and how near; runs of one kind become
    // one line each (their widths are set when the lines are tidied, by each straight piece's
    // nearest point: see cleanLines)
    const runs = [], js = [];
    let cur = null;
    for (let i = 1; i < pts.length; i++) {
      const A = pts[i - 1], B = pts[i], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (L < 1e-9) continue;
      const nrm = [-(B[1] - A[1]) / L, (B[0] - A[0]) / L], k = Math.max(1, Math.round(L / 3));
      for (let j = i === 1 ? 0 : 1; j <= k; j++) {
        const u = j / k, q = [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u];
        const tq = ts ? ts[i - 1] + (ts[i] - ts[i - 1]) * u : null;
        js.push({ q, jd: judge(q, nrm, cls, tq) });
      }
    }
    // (along one edge, a fold or an overlap only just either side of the line between them — a
    // fascia's foot over its soffit, on a roof a little out of square — is all one, as most of it is)
    const gaps = js.filter((v) => v.jd.gap != null).map((v) => v.jd.gap).sort((x, y) => x - y);
    if (gaps.length) {
      const c = gaps[gaps.length >> 1] > 6 ? 'ovl' : 'fold';
      for (const v of js) if (v.jd.gap != null && v.jd.gap > 3 && v.jd.gap < 12) v.jd.cls = c;
    }
    for (const { q, jd } of js) {
      if (!cur || cur.cls !== jd.cls) { if (cur) { cur.pts.push(q); cur.ts.push(jd.t); } cur = { cls: jd.cls, pts: [], ts: [] }; runs.push(cur); }
      cur.pts.push(q); cur.ts.push(jd.t);
    }
    runs.forEach((R, i) => { if (R.pts.length > 1) out.push({ k: 'line', key: i ? `${key}~${i}` : key, pts: R.pts, weight, ...rest, cls: R.cls, ts: R.ts }); });
  };
  weighing = true;

  // Runs of the same face in front; corners where the face in front changes.
  const runs = [];
  for (let i = 0; i < n; i++) {
    const f = front[i], x = xmin + i * STEP;
    const last = runs[runs.length - 1];
    if (last && last.f === f) last.x1 = x + STEP;
    else runs.push({ f, x0: x, x1: x + STEP });
  }
  // Same plane (one wall carrying on into the next, or a hand-drawn wall's slight bend, under ~3°): no line between them.
  const sameSurface = (a, b, x) => {
    if (!a.f || !b.f) return false;
    const cr = a.f.dir[0] * b.f.dir[1] - a.f.dir[1] * b.f.dir[0];
    const la = Math.hypot(...a.f.dir), lb = Math.hypot(...b.f.dir);
    return Math.abs(cr) / (la * lb) < 0.06 && Math.abs(depthAt(a.f, x) - depthAt(b.f, x)) < 0.75;
  };
  // Stretches of building (one roof each), and where its walls meet the roof
  const stretches = [];
  { let s0 = null, w0 = null;
    for (let k = 0; k <= runs.length; k++) {
      const R = runs[k];
      if (R && R.f) { if (s0 == null) { s0 = R.x0; w0 = R.f.w.id; } continue; }
      if (s0 != null) { stretches.push({ x0: s0, x1: runs[k - 1].x1, id: w0 }); s0 = null; }
    } }
  const roof = roofFor(look, d, H, faces);
  const stretchOf = (x) => stretches.find((t) => x >= t.x0 - 0.01 && x <= t.x1 + 0.01);
  const sampleAt = (x) => Math.max(0, Math.min(n - 1, Math.floor((x - xmin) / STEP)));
  const varied = complex || walls.some((w) => w.partial) || (look.roof === 'flat' && walls.some((w) => w.h > 0 && Math.abs(w.h - H) > 0.01));
  const top = varied
    ? (x) => { const sg = stack[sampleAt(x)]; return sg && sg.length ? sg[sg.length - 1].hi : 0; }
    : (x) => { const t = stretchOf(x); return t ? roof.wallTop(x, t) : H; };
  if (roofs.length) {
    if (dm) depthLines(faces, depthAt, topAt, ground, n, xmin, shapes, dm, sameSurface, line);
  } else if (varied) {
    drawStacked(stack, n, xmin, ground, sameSurface, { ...look, ...(look.roof !== 'flat' ? { fascia: 0, overhang: 0 } : {}) }, line);
    // (a sloped roof still sits over the full-height walls)
    if (look.roof !== 'flat') for (const t of stretches) roof.draw(t, line);
  } else {
  // Corners: keyed by the walls either side, so an erased one stays erased as the plan shifts
  const edges = [];
  for (let k = 0; k < runs.length; k++) {
    const R = runs[k];
    if (!R.f) continue;
    const prev = runs[k - 1], next = runs[k + 1];
    if (!prev || !prev.f || !sameSurface(prev, R, R.x0)) edges.push({ x: R.x0, key: `C:${prev && prev.f ? prev.f.w.id : '-'}|${R.f.w.id}` });
    if (!next || !next.f) edges.push({ x: R.x1, key: `C:${R.f.w.id}|-` });
  }
  // (two corners within a few inches read as one: keep just one line)
  edges.sort((a, b) => a.x - b.x);
  let lastEdge = -Infinity;
  for (const e of edges) { if (e.x - lastEdge < 3) continue; line([[e.x, 0], [e.x, top(e.x)]], 'medium', e.key); lastEdge = e.x; }
  // The tops of the walls and the roof over each stretch
  for (const t of stretches) roof.draw(t, line);
  }
  // Ground line, heavier, running on past both ends (following the ground where it slopes)
  if (!spots.length && !patios.length) line([[xmin - RUN_ON, 0], [xmax + RUN_ON, 0]], 'heavy', 'G', { w: 4.5, earth: true });
  else {
    // the heavy line at the grade of each part of the building, broken where the grade steps
    // from one wall to another farther back or forward: no line up or down the wall there. The nearer
    // part's line runs on a little past its end, along its own slope; the one behind starts at its wall.
    const xs = (i) => xmin + (i + 0.5) * STEP;
    const dep = (i) => (front[i] ? depthAt(front[i], xs(i)) : ptop[i] != null && occ[i] ? occ[i].z : -Infinity);
    const planOf = (x, z) => [r[0] * x + d[0] * z, r[1] * x + d[1] * z];
    const gradeIn = (x, z) => { const p = planOf(x, z + 12), pz = slabs.length ? patioAt(slabs, p) : null; return pz != null ? pz : gradeAt(spots, p); };
    const parts = [];
    let cur = null;
    for (let i = 0; i < n; i++) {
      if (cur && Math.abs(gline[i] - gline[i - 1]) > 1) { parts.push(cur); cur = null; }
      if (!cur) cur = { i0: i, pts: [] };
      cur.i1 = i;
      if ((i - cur.i0) % 12 === 0 || Math.abs(gline[i] - cur.pts[cur.pts.length - 1][1]) > 0.25) cur.pts.push([xs(i), gline[i]]);
    }
    if (cur) parts.push(cur);
    // slivers under 6" (a stray sample at a wall's end, a steep bit of grade): dropped at the ends,
    // joined to the part before them elsewhere, so no stub of line floats on its own
    for (let k = 0; k < parts.length; ) {
      const P = parts[k];
      if ((P.i1 - P.i0 + 1) * STEP >= 6) { k++; continue; }
      if (k === 0 || k === parts.length - 1) parts.splice(k, 1);
      else { const Q = parts[k - 1]; Q.pts.push([xs(Q.i1) + STEP / 2, gline[Q.i1]], ...P.pts); Q.i1 = P.i1; parts.splice(k, 1); }
    }
    for (const [k, P] of parts.entries()) {
      const pts = [[xs(P.i0) - STEP / 2, gline[P.i0]], ...P.pts.filter((q) => q[0] > xs(P.i0) - STEP / 2 + 0.1), [xs(P.i1) + STEP / 2, gline[P.i1]]];
      // at each end: run on past it where the part beyond is farther back (or the elevation ends)
      const ext = (i, j, sgn) => {
        const zi = dep(i), x0 = xs(i) + (sgn * STEP) / 2, out = [];
        if (j >= 0 && j < n && dep(j) >= zi - 0.5) return out; // (the next part is as near or nearer: this one stops at it)
        const z = zi === -Infinity ? null : zi;
        for (let t = 6; t <= RUN_ON + 0.1; t += 6) { const x = x0 + sgn * t; out.push([x, z == null ? gline[i] : gradeIn(x, z)]); }
        return out;
      };
      const left = ext(P.i0, P.i0 - 1, -1).reverse(), right = ext(P.i1, P.i1 + 1, 1);
      line([...left, ...pts, ...right], 'heavy', k ? `G:${k}` : 'G', { w: 4.5, earth: true });
    }
  }
  // Patios: the top of each front edge seen, and its ends down to the ground; where a patio meets a
  // wall behind it, a light line along the wall's foot
  if (patios.length) {
    const xs = (i) => xmin + (i + 0.5) * STEP;
    let k = 0;
    for (let i = 0; i < n; ) {
      if (ptop[i] == null) { i++; continue; }
      const id = pid[i], pts = [];
      let j = i;
      for (; j < n && ptop[j] != null && pid[j] === id; j++) if ((j - i) % 12 === 0) pts.push([xs(j), ptop[j]]);
      pts.push([xs(j - 1), ptop[j - 1]]);
      line(pts, 'medium', `PT:${id}:${k}`);
      if (pbot[i] != null) {
        // a deck: the bottom of its framing, and its ends
        const bp = [];
        for (let q = i; q < j; q++) if ((q - i) % 12 === 0) bp.push([xs(q), pbot[q]]);
        bp.push([xs(j - 1), pbot[j - 1]]);
        line(bp, 'medium', `PB:${id}:${k}`);
        line([[xs(i), pbot[i]], [xs(i), ptop[i]]], 'medium', `PE:${id}:${k}a`);
        line([[xs(j - 1), pbot[j - 1]], [xs(j - 1), ptop[j - 1]]], 'medium', `PE:${id}:${k}b`);
      } else {
        // a patio: its ends down to the ground
        if (ptop[i] - gline[i] > 0.5) line([[xs(i), gline[i]], [xs(i), ptop[i]]], 'medium', `PE:${id}:${k}a`);
        if (ptop[j - 1] - gline[j - 1] > 0.5) line([[xs(j - 1), gline[j - 1]], [xs(j - 1), ptop[j - 1]]], 'medium', `PE:${id}:${k}b`);
      }
      k++; i = j;
    }
    // the wall's foot, on the patio (where it stands higher than the patio's front edge)
    let run = null;
    const flush = () => { if (run && run.pts.length > 1) line(run.pts, 'fine', `PW:${run.k}`, { cls: 'mat' }); run = null; };
    let kk = 0;
    for (let i = 0; i < n; i++) {
      const on = front[i] && ptop[i] != null && pbot[i] == null && ground[i] - ptop[i] > 0.5;
      if (!on) { flush(); continue; }
      if (!run) run = { pts: [], k: kk++ };
      if (run.pts.length === 0 || i % 12 === 0 || !(front[i + 1] && ptop[i + 1] != null)) run.pts.push([xs(i), ground[i]]);
    }
    flush();
  }

  // Doors and windows, where the face they're in is the one in front (holes: where wall
  // materials stop, round each opening and its trim)
  const holes = [];
  const visibleSpans = (w, side, xa, xb, hMid) => {
    const spans = [];
    for (let i = Math.max(0, Math.floor((xa - xmin) / STEP)); i < Math.min(n, Math.ceil((xb - xmin) / STEP)); i++) {
      const f = ownerAt(i, hMid), x = xmin + i * STEP, on = f && f.w === w && f.side === side;
      const last = spans[spans.length - 1];
      if (on) { if (last && Math.abs(last.x1 - x) < 1e-6) last.x1 = x + STEP; else spans.push({ x0: x, x1: x + STEP }); }
    }
    return spans.map((s) => ({ x0: Math.max(s.x0, xa), x1: Math.min(s.x1, xb) })).filter((s) => s.x1 - s.x0 > 1);
  };
  for (const op of elements) {
    if (op.type !== 'opening' || (op.kind !== 'door' && op.kind !== 'window' && op.kind !== 'cased')) continue;
    const doorish = op.kind === 'door' || op.kind === 'cased'; // (an opening with a head: framed like a door, no leaf)
    const w = walls.find((x) => x.id === op.wallId);
    if (!w) continue;
    const g = openingGeom(op, w);
    const side = dot(g.n, d) >= 0 ? 1 : -1; // the face toward the viewer
    const off = (side * g.thick) / 2;
    const A = [g.a[0] + g.n[0] * off, g.a[1] + g.n[1] * off], B = [g.b[0] + g.n[0] * off, g.b[1] + g.n[1] * off];
    const xA = dot(A, r), xB = dot(B, r), xa = Math.min(xA, xB), xb = Math.max(xA, xB);
    const fb = complex ? baseAt(w, [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]) : 0; // its floor level
    const spans = visibleSpans(w, side, xa, xb, fb + (doorish ? (op.head ?? DOOR_HEAD) / 2 : ((op.sill ?? WIN_SILL) + (op.head ?? WIN_HEAD)) / 2));
    if (!spans.length) continue;
    const whole = spans.reduce((t, s) => t + s.x1 - s.x0, 0) > (xb - xa) * 0.9; // (nearly) all of it shows
    const parts = whole ? [{ x0: xa, x1: xb }] : spans;
    // (where something nearer stands in front of it — a parapet, a roof, a wall — its lines are dashed there)
    const tA = dot(A, d), tB = dot(B, d), tOf = (x) => (Math.abs(xB - xA) < 1e-6 ? tA : tA + ((tB - tA) * (x - xA)) / (xB - xA));
    const ol = (pts, weight, key, extra = {}) => {
      if (!dm) { line(pts, weight, key, extra); return; }
      const hid = (x, h) => dm.at(x, h + 0.25) > tOf(x) + 1.5 && dm.at(x, h - 0.25) > tOf(x) + 1.5;
      const runs = [];
      let cur = null;
      for (let i = 1; i < pts.length; i++) {
        const P = pts[i - 1], Q = pts[i], L = Math.hypot(Q[0] - P[0], Q[1] - P[1]), k = Math.max(1, Math.ceil(L));
        for (let j = i === 1 ? 0 : 1; j <= k; j++) {
          const u = j / k, q = [P[0] + (Q[0] - P[0]) * u, P[1] + (Q[1] - P[1]) * u], m = [P[0] + (Q[0] - P[0]) * Math.max(0, u - 0.5 / k), P[1] + (Q[1] - P[1]) * Math.max(0, u - 0.5 / k)];
          const h = hid(m[0], m[1]);
          if (!cur || cur.h !== h) { const start = cur ? [cur.pts[cur.pts.length - 1]] : []; cur = { h, pts: start }; runs.push(cur); }
          cur.pts.push(q);
        }
      }
      if (!runs.some((R) => R.h)) { line(pts, weight, key, extra); return; }
      let kd = 0;
      for (const R of runs) {
        if (R.pts.length < 2) continue;
        // (simplified back to its corners)
        const P2 = simplifyIdx(R.pts, 0.05).map((j) => R.pts[j]);
        if (!R.h) line(P2, weight, `${key}~v${kd++}`, extra);
        else if (!extra.faint) line(P2, weight, `${key}~h${kd++}`, { ...extra, dash: true });
      }
    };
    // (all of it hidden behind something nearer: not drawn at all)
    if (dm) {
      const o0 = fb + (doorish ? 0 : op.sill ?? WIN_SILL), o1 = fb + (doorish ? op.head ?? DOOR_HEAD : op.head ?? WIN_HEAD);
      let seen = false;
      for (let x = xa + 1; x < xb && !seen; x += 3) for (let h = o0 + 1; h < o1 && !seen; h += 3) if (dm.at(x, h) <= tOf(x) + 1.5) seen = true;
      if (!seen) continue;
    }
    holes.push({ x0: xa - look.casing, x1: xb + look.casing, h0: fb + (doorish ? 0 : (op.sill ?? WIN_SILL) - (look.sill ? 2 : look.casing)), h1: fb + (doorish ? op.head ?? DOOR_HEAD : op.head ?? WIN_HEAD) + look.casing });
    if (look.casing > 0) {
      // trim: a band round the sides and head (and under a window, unless it has a sill)
      const c = look.casing, h0 = fb + (doorish ? 0 : op.sill ?? WIN_SILL), h1 = fb + (doorish ? op.head ?? DOOR_HEAD : op.head ?? WIN_HEAD);
      const bottom = doorish ? fb + (look.doorSill ? DOOR_SILL : 0) : look.sill ? h0 : h0 - c; // (a door's trim stands on its sill)
      ol([[xa - c, bottom], [xa - c, h1 + c], [xb + c, h1 + c], [xb + c, bottom], ...(doorish ? [] : [[xa - c, bottom]])], 'fine', `T:${op.id}`, { cls: 'frame' });
    }
    if (op.kind === 'window' && look.sill) {
      const h0 = fb + (op.sill ?? WIN_SILL), ext = look.casing + 1.5;
      ol([[xa - ext, h0], [xa - ext, h0 - 2], [xb + ext, h0 - 2], [xb + ext, h0], [xa - ext, h0]], 'fine', `S:${op.id}`, { cls: 'frame' });
    }
    if (doorish && look.doorSill) {
      // a door's sill: a band across its foot, running a little past the trim each side
      const ext = look.casing + 1;
      ol([[xa - ext, fb], [xa - ext, fb + DOOR_SILL], [xb + ext, fb + DOOR_SILL], [xb + ext, fb], [xa - ext, fb]], 'fine', `DS:${op.id}`, { cls: 'frame' });
    }
    const kx = (xB - xA) / (g.width || 1); // x per inch along the opening (negative: it runs leftward here)
    const X = (t) => xA + t * kx;
    const put = (shape, base, prefix) => shape.forEach((l) => ol(l.pts.map(([t, h]) => [X(t), base + h]), l.weight, `${prefix}:${l.key}`, { cls: l.key === 'f' ? 'frame' : 'glass', ...(l.dash ? { dash: true } : {}), ...(l.faint ? { faint: true } : {}) }));
    if (op.kind === 'cased') {
      const head = op.head ?? DOOR_HEAD;
      for (const { x0, x1 } of parts) ol([[x0, fb], [x0, fb + head], [x1, fb + head], [x1, fb]], 'medium', `O:${op.id}:${rk(x0)}`, { cls: 'frame' });
      continue;
    }
    if (op.kind === 'door') {
      const head = op.head ?? DOOR_HEAD;
      if (!whole) { for (const { x0, x1 } of parts) ol([[x0, fb], [x0, fb + head], [x1, fb + head], [x1, fb]], 'medium', `D:${op.id}:${rk(x0)}`, { cls: 'frame' }); continue; }
      out.push({ k: 'door', key: `D:${op.id}`, opId: op.id, x0: xa, x1: xb, sill: fb, head: fb + head });
      put(doorShape(op.estyle || (op.dtype === 'pair' ? 'pair' : op.dtype === 'bifold' ? 'bifold' : 'flush'), g.width, head, !op.flipH), fb, `D:${op.id}`);
      continue;
    }
    // Windows: frame, then the glass as panes between the frame and the mullions (kept on the
    // plan's window, as inches along it from its start and up from its sill).
    const sill = fb + (op.sill ?? WIN_SILL), head = fb + (op.head ?? WIN_HEAD);
    if (!whole) { for (const { x0, x1 } of parts) ol([[x0, sill], [x0, head], [x1, head], [x1, sill], [x0, sill]], 'medium', `W:${op.id}:${rk(x0)}`, { cls: 'frame' }); continue; }
    out.push({ k: 'win', key: `W:${op.id}`, opId: op.id, x0: xa, x1: xb, sill, head, xs0: xA, kx, width: g.width });
    // seen at an angle, the glass (set back in the frame) shifts sideways against the frame's face:
    // that shows as the depth of one side of each pane
    const reveal = -GLASS_SET_BACK * dot([g.n[0] * side, g.n[1] * side], r);
    const shape = windowShape(op.estyle || 'fixed', g.width, head - sill, op.mull || { v: [], h: [] });
    put(shape, sill, `W:${op.id}`);
    for (const l of shape) {
      if (!l.pane) continue;
      const [t0, t1, v0, v1] = l.pane, u0 = Math.min(X(t0), X(t1)), u1 = Math.max(X(t0), X(t1));
      if (Math.abs(reveal) > 0.25 && Math.abs(reveal) < u1 - u0) {
        const u = reveal > 0 ? u0 + reveal : u1 + reveal;
        ol([[u, sill + v0], [u, sill + v1]], 'fine', `W:${op.id}:r${l.key}`, { faint: true, cls: 'glass' });
      }
    }
  }

  // For picking a wall on the elevation: the wall seen at (x, h), and its height
  out.push({ k: 'pick', at: (x, h) => { if (x < xmin || x > xmax) return null; const f = ownerAt(sampleAt(x), h); return f ? { wallId: f.w.id, top: heightOf(f) } : null; } });
  // Wall material: lines across the walls, stopping at openings and their trim
  const bottomAt = (x) => { const sg = stack[sampleAt(x)]; return sg && sg.length ? sg[0].lo : 0; };
  if (look.walls === 'stucco') {
    // stucco: exactly the wall surface that shows (not what's in front of it: a column, a deck's
    // edge, a roof's band), traced column by column from the hidden-line work, its doors and windows
    // left out. Each run of wall that carries on smoothly from column to column is one area.
    const vis = (i, x) => {
      const out2 = [];
      for (const g of stack[i] || []) {
        const t = depthAt(g.f, x);
        // (where a roof or its band stands in front, the wall doesn't show)
        let a = null;
        for (let h = g.lo; h <= g.hi + 1e-6; h += 1) {
          const hh = Math.min(h, g.hi), ok = !dm || dm.at(x, hh - 0.01) <= t + 1.5;
          if (ok && a == null) a = hh;
          if ((!ok || hh >= g.hi) && a != null) { const b = ok ? hh : hh - 1; if (b - a > 0.5) out2.push([a, b]); a = null; }
        }
        if (a != null && g.hi - a > 0.5) out2.push([a, g.hi]); // (still showing at its top)
      }
      out2.sort((p, q) => p[0] - q[0]);
      const m = [];
      for (const iv of out2) { const l = m[m.length - 1]; if (l && iv[0] <= l[1] + 0.75) l[1] = Math.max(l[1], iv[1]); else m.push([...iv]); }
      return m;
    };
    const done = [];
    let active = [];
    for (let i = 0; i < n; i++) {
      const x = xmin + (i + 0.5) * STEP, next = [];
      for (const [a, b] of vis(i, x)) {
        // (the run in the column before that overlaps it most carries on into it)
        let ch = null, best = 0.5;
        for (const c of active) { if (c.taken) continue; const ov = Math.min(c.b, b) - Math.max(c.a, a); if (ov > best) { best = ov; ch = c; } }
        if (ch) { ch.taken = true; ch.top.push([x, b]); ch.bot.push([x, a]); ch.a = a; ch.b = b; next.push(ch); }
        else next.push({ top: [[x - STEP / 2, b], [x, b]], bot: [[x - STEP / 2, a], [x, a]], a, b, taken: true });
      }
      for (const c of active) if (!c.taken) done.push(c);
      for (const c of next) { c.taken = false; }
      active = next;
    }
    done.push(...active);
    let k = 0;
    for (const c of done) {
      const lt = c.top[c.top.length - 1], lb = c.bot[c.bot.length - 1];
      c.top.push([lt[0] + STEP / 2, lt[1]]); c.bot.push([lb[0] + STEP / 2, lb[1]]);
      if (c.top.length < 3) continue;
      const T = simplifyIdx(c.top, 0.25).map((q) => c.top[q]), B = simplifyIdx(c.bot, 0.25).map((q) => c.bot[q]);
      const pts = [...T, ...B.reverse()];
      // every door and window that overlaps it (a hole reaching past its edge is fine: see drawTexture)
      let px0 = Infinity, px1 = -Infinity, ph0 = Infinity, ph1 = -Infinity;
      for (const q of pts) { px0 = Math.min(px0, q[0]); px1 = Math.max(px1, q[0]); ph0 = Math.min(ph0, q[1]); ph1 = Math.max(ph1, q[1]); }
      const hs = holes.filter((o) => o.x1 > px0 && o.x0 < px1 && o.h1 > ph0 && o.h0 < ph1).map((o) => [[o.x0, o.h0], [o.x1, o.h0], [o.x1, o.h1], [o.x0, o.h1]]);
      out.push({ k: 'stucco', key: `MS:${k++}`, pts, holes: hs });
    }
  } else if (look.walls !== 'none') wallMaterial(look.walls, stretches, top, holes, (p, w, k, e = {}) => line(p, w, k, { ...e, cls: 'mat' }), bottomAt);
  weighing = false;

  // Notes: title under the ground line, level marks at the left end
  // (the title: centred, clear below the ground line's lowest point, and its shading)
  const title = `${compass(d, northDeg)} ELEVATION`, th = 12;
  let gLow = 0;
  for (const it of out) if (it.k === 'line' && /^G(:|$)/.test(it.key)) for (const q of it.pts) gLow = Math.min(gLow, q[1]);
  out.push({ k: 'text', key: 'T:title', x: (xmin + xmax) / 2 - measureText(title, th).w / 2, hTop: gLow - 20, text: title, h: th, bold: true });
  const xL = xmin - RUN_ON - 12, mh = 5;
  const marks = floors.length > 1 || floors[0].level
    ? [...floors.map((f, i) => [f.level || 0, `FIN. FLR. ${(f.name || '').toUpperCase()} ${fmt(f.level || 0)}`.replace(/\s+/g, ' '), `LV${i}`]),
      ...zones.map(({ f, z }, i) => [(f.level || 0) + (z.level || 0), `FIN. FLR. ${(z.name || 'ZONE').toUpperCase()} ${fmt((f.level || 0) + (z.level || 0))}`, `LZ${i}`]), [Math.max(...floors.map((f) => (f.level || 0) + (f.height > 0 ? f.height : H))), `T.O. WALL ${fmt(Math.max(...floors.map((f) => (f.level || 0) + (f.height > 0 ? f.height : H))))}`, 'LVH']]
    : [[0, `FIN. FLR. ${fmt(0)}`, 'LV0'], [H, `T.O. WALL ${fmt(H)}`, 'LVH']];
  // parapet tops (the highest and lowest, if they differ)
  const ptops = [...new Set(roofs.flatMap((rf) => roofGeometry(rf).parapets.map((q) => Math.round(q.top * 4) / 4)))].sort((a, b) => a - b);
  // (two marks closer than a foot would overlap: just the higher one)
  const pmarks = ptops.length > 1 && ptops[ptops.length - 1] - ptops[0] >= 12 ? [ptops[0], ptops[ptops.length - 1]] : ptops.slice(-1);
  for (const [k, t] of pmarks.entries()) marks.push([t, `T.O. PARAPET ${fmt(t)}`, `LP${k}`]);
  for (const [lev, text, key] of marks) {
    const x0 = xL - measureText(text, mh).w - 14; // the note, then the marker, along a short line
    // each runs from its note to just short of the building (never across it, so the walls stay whole);
    // the lowest finish floor's faint and dashed
    const end = xmin - 6;
    if (/^FIN\. FLR\./.test(text) && Math.abs(lev - lowest) < 0.01) line([[x0, lev], [end, lev]], 'fine', `${key}:l`, { dash: true, faint: true, w: 0.6 });
    else line([[x0, lev], [end, lev]], 'fine', `${key}:l`);
    line([[xL - 9, lev + 6], [xL - 6, lev], [xL - 3, lev + 6], [xL - 9, lev + 6]], 'fine', `${key}:m`); // level marker
    out.push({ k: 'text', key: `${key}:t`, x: x0, hTop: lev + 3 + mh, text, h: mh, bold: false });
  }
  // Tidy: one line for each straight piece, corner to corner (see cleanLines)
  const keepWhole = (it) => /^G(:|$)/.test(it.key) || /:m$/.test(it.key) || /:k\d+$/.test(it.key);
  const tidy = cleanLines(out.filter((it) => it.k === 'line'), widthOf, keepWhole);
  const final = [...out.filter((it) => it.k !== 'line'), ...tidy];
  // lighter lines first, so where two lines meet the heavier one shows on top
  const lw = (it) => (it.k === 'line' ? it.w ?? { fine: 1, medium: 2, heavy: 3.5 }[it.weight] ?? 2 : 0);
  return final.map((it, i) => [it, i]).sort((a, b) => lw(a[0]) - lw(b[0]) || a[1] - b[1]).map((x) => x[0]);
}

// ---------- tidying an elevation's lines ----------
// The edges come out of the hidden-line work as runs of short samples, the same edge is often found
// by two surfaces (a wall and the roof over it), and outlines run on round corners. This makes them
// one line per straight piece: each run straightened (its corners kept), cut at its corners, pieces
// along one line merged (where they overlap the heaviest wins; solid over dashed), split only where
// the weight changes, and their ends drawn together so corners and T's meet exactly.
// widthOf(cls, t): a width for an edge of a kind at a depth; keepWhole(item): left as it is.
const LW = { fine: 1, medium: 2, heavy: 3.5 };
function simplifyIdx(P, eps) {
  // Douglas–Peucker: the indices of the points that matter
  const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1;
  const stack = [[0, P.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const A = P[i], B = P[j], dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy);
    let best = -1, bd = eps;
    for (let k = i + 1; k < j; k++) {
      const d = L < 1e-9 ? Math.hypot(P[k][0] - A[0], P[k][1] - A[1]) : Math.abs(dx * (P[k][1] - A[1]) - dy * (P[k][0] - A[0])) / L;
      if (d > bd) { bd = d; best = k; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([i, best], [best, j]); }
  }
  const out = []; for (let k = 0; k < P.length; k++) if (keep[k]) out.push(k);
  return out;
}
function cleanLines(items, widthOf, keepWhole) {
  const whole = [], segs = [];
  for (const it of items) {
    if (keepWhole(it) || it.pts.length < 2) { whole.push(it); continue; }
    const idx = simplifyIdx(it.pts, 0.2);
    for (let n = 1; n < idx.length; n++) {
      const i0 = idx[n - 1], i1 = idx[n], a = it.pts[i0], b = it.pts[i1];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.3) continue;
      let w = it.w;
      if (w == null && it.cls) { let t = -Infinity; for (let k = i0; k <= i1; k++) t = Math.max(t, it.ts[k]); w = widthOf(it.cls, t); }
      if (w == null) w = LW[it.weight] ?? 2;
      // (outlines of the building merge with others within 1¾"; doors, windows and materials are
      // drawn finer and closer together: only lines right on top of each other merge)
      const detail = ['frame', 'glass', 'mat'].includes(it.cls) || !it.cls;
      segs.push({ a, b, w, weight: it.weight, dash: !!it.dash, faint: !!it.faint, detail, len: Math.hypot(b[0] - a[0], b[1] - a[1]) });
    }
  }
  // which line each piece lies along: its direction (one way round) and its distance from the origin
  for (const sg of segs) {
    let dx = sg.b[0] - sg.a[0], dy = sg.b[1] - sg.a[1];
    const L = Math.hypot(dx, dy); dx /= L; dy /= L;
    if (dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dy < 0)) { dx = -dx; dy = -dy; }
    sg.dir = [dx, dy]; sg.ang = Math.atan2(dy, dx); sg.off = -dy * sg.a[0] + dx * sg.a[1];
  }
  segs.sort((p, q) => (p.detail - q.detail) || p.ang - q.ang || p.off - q.off);
  const groups = [];
  for (const sg of segs) {
    let g = null;
    for (let k = groups.length - 1; k >= 0 && k >= groups.length - 80; k--) {
      const G = groups[k];
      if (G.detail === sg.detail && Math.abs(G.ang - sg.ang) < 0.004 && Math.abs(G.lastOff - sg.off) < (sg.detail ? 0.3 : 1.75)) { g = G; break; }
    }
    if (!g) { g = { ang: sg.ang, off: sg.off, dir: sg.dir, detail: sg.detail, list: [] }; groups.push(g); }
    g.list.push(sg); g.lastOff = sg.off;
  }
  // each group's line: where its heaviest (then longest) piece lies
  for (const g of groups) { const top = g.list.reduce((p, q) => (q.w > p.w + 0.05 || (Math.abs(q.w - p.w) <= 0.05 && q.len > p.len) ? q : p)); g.off = top.off; g.dir = top.dir; }
  const better = (p, q) => (p.dash !== q.dash ? !p.dash : p.faint !== q.faint ? !p.faint : p.w > q.w);
  const same = (p, q) => p.dash === q.dash && p.faint === q.faint && Math.abs(p.w - q.w) < 0.05;
  const out = [];
  for (const g of groups) {
    const d = g.dir, nv = [-d[1], d[0]], o = [nv[0] * g.off, nv[1] * g.off];
    const iv = g.list.map((sg) => { const t0 = sg.a[0] * d[0] + sg.a[1] * d[1], t1 = sg.b[0] * d[0] + sg.b[1] * d[1]; return { t0: Math.min(t0, t1), t1: Math.max(t0, t1), sg }; });
    const cuts = [...new Set(iv.flatMap((v) => [v.t0, v.t1]).map((t) => Math.round(t * 20) / 20))].sort((p, q) => p - q);
    let run = null;
    const flush = () => { if (run && run.t1 - run.t0 > 0.3) out.push({ sg: run.sg, t0: run.t0, t1: run.t1, o, d }); run = null; };
    for (let k = 1; k < cuts.length; k++) {
      const t0 = cuts[k - 1], t1 = cuts[k], m = (t0 + t1) / 2;
      let win = null;
      for (const v of iv) if (v.t0 <= m + 0.05 && v.t1 >= m - 0.05 && (!win || better(v.sg, win))) win = v.sg;
      if (!win) { flush(); continue; }
      if (run && same(run.sg, win) && Math.abs(run.t1 - t0) < 0.06) run.t1 = t1;
      else { flush(); run = { sg: win, t0, t1 }; }
    }
    flush();
  }
  // the pieces' ends, drawn together: ends near each other meet at one point, and an end near another
  // line's side ends exactly on it (outlines: within 2"; doors, windows and materials: ¾")
  const at = (r, t) => [r.o[0] + r.d[0] * t, r.o[1] + r.d[1] * t];
  const lines = out.map((r) => ({ sg: r.sg, a: at(r, r.t0), b: at(r, r.t1) }));
  const ends = [];
  lines.forEach((l, i) => { ends.push({ i, k: 'a' }, { i, k: 'b' }); });
  const cellOf = (p) => [Math.floor(p[0] / 2), Math.floor(p[1] / 2)];
  const grid = new Map();
  for (const e of ends) { const [cx, cy] = cellOf(lines[e.i][e.k]), c = `${cx},${cy}`; if (!grid.has(c)) grid.set(c, []); grid.get(c).push(e); }
  const joined = new Set();
  for (const e of ends) {
    if (joined.has(`${e.i}${e.k}`)) continue;
    const p = lines[e.i][e.k], [cx, cy] = cellOf(p), near = [];
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (const f of grid.get(`${x},${y}`) || []) {
      const q = lines[f.i][f.k], tol = lines[e.i].sg.detail || lines[f.i].sg.detail ? 0.5 : 2; if (!joined.has(`${f.i}${f.k}`) && Math.hypot(q[0] - p[0], q[1] - p[1]) < tol) near.push(f);
    }
    if (near.length > 1) {
      const m = near.reduce((s2, f) => [s2[0] + lines[f.i][f.k][0] / near.length, s2[1] + lines[f.i][f.k][1] / near.length], [0, 0]);
      for (const f of near) { lines[f.i][f.k] = m; joined.add(`${f.i}${f.k}`); }
    }
  }
  for (const e of ends) {
    if (joined.has(`${e.i}${e.k}`)) continue;
    const p = lines[e.i][e.k], reach = lines[e.i].sg.detail ? 0.75 : 2;
    let best = null;
    lines.forEach((l, j) => {
      if (j === e.i || (l.sg.detail && !lines[e.i].sg.detail)) return;
      const vx = l.b[0] - l.a[0], vy = l.b[1] - l.a[1], L2 = vx * vx + vy * vy;
      if (L2 < 1e-6) return;
      const t = ((p[0] - l.a[0]) * vx + (p[1] - l.a[1]) * vy) / L2;
      if (t <= 0.001 || t >= 0.999) return;
      const q = [l.a[0] + vx * t, l.a[1] + vy * t], dd = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (dd < reach && (!best || dd < best.dd)) best = { q, dd };
    });
    if (best) lines[e.i][e.k] = best.q;
  }
  const rk = (v) => Math.round(v * 2) / 2, used = new Map();
  // (scraps under 1½" left over where two edges nearly met: dropped)
  const tidy = lines.filter((l) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]) > (l.sg.detail ? 0.3 : 1.5)).map((l) => {
    let key = `S:${rk(l.a[0])},${rk(l.a[1])};${rk(l.b[0])},${rk(l.b[1])}`;
    const k = used.get(key) || 0; used.set(key, k + 1); if (k) key += `#${k}`;
    const s = l.sg;
    return { k: 'line', key, pts: [l.a, l.b], weight: s.weight || 'medium', w: s.w, ...(s.dash ? { dash: true } : {}), ...(s.faint ? { faint: true } : {}) };
  });
  const kept = whole.map((it) => { const c = { ...it }; delete c.cls; delete c.ts; if (c.w == null && it.cls) c.w = widthOf(it.cls, Math.max(...it.ts)); return c; });
  return [...kept, ...tidy];
}

// The equal-pane spots for mullions across a length (frame, then panes and mullions): for 2, 3 and 4 panes.
export function evenMullionSpots(len) {
  const out = [];
  for (const n of [2, 3, 4]) { const pane = (len - 2 * FRAME - (n - 1) * MULLION) / n; for (let k = 1; k < n; k++) out.push(FRAME + k * pane + (k - 0.5) * MULLION); }
  return out;
}
export const ELEV = { FRAME, MULLION };

// ---------- elevation windows and their mullions ----------
// A window's frame line runs bottom-left, top-left, top-right, bottom-right (in the elevation),
// so its corner, width, height and directions come from the line itself, wherever it's moved.
export function windowFrameOf(frame) {
  const [A, B, , D] = frame.pts;
  const W = Math.hypot(D[0] - A[0], D[1] - A[1]), H = Math.hypot(B[0] - A[0], B[1] - A[1]);
  if (W < 1e-6 || H < 1e-6) return null;
  return { A, W, H, ux: [(D[0] - A[0]) / W, (D[1] - A[1]) / W], uy: [(B[0] - A[0]) / H, (B[1] - A[1]) / H] };
}
// The light lines of the glass: one outline per pane, between the frame and the mullions,
// so the pairs of mullion lines break cleanly where they cross and meet the frame.
export function windowPaneLines(frame, uid) {
  const F = windowFrameOf(frame);
  if (!F) return [];
  const spans = (len, cuts) => {
    const out = [];
    let a = FRAME;
    for (const c of [...cuts].sort((p, q) => p - q)) {
      const b = c - MULLION / 2;
      if (b - a > 0.5) out.push([a, b]);
      a = Math.max(a, c + MULLION / 2);
    }
    if (len - FRAME - a > 0.5) out.push([a, len - FRAME]);
    return out;
  };
  const at = (u, v) => [F.A[0] + F.ux[0] * u + F.uy[0] * v, F.A[1] + F.ux[1] * u + F.uy[1] * v];
  const panes = [];
  const rv = frame.ewin.reveal || 0, tag = { paneOf: frame.id, ...(frame.group ? { group: frame.group } : {}) };
  for (const [u0, u1] of spans(F.W, frame.ewin.v)) {
    for (const [v0, v1] of spans(F.H, frame.ewin.h)) {
      panes.push({ id: uid(), type: 'line', weight: 'fine', ...tag, pts: [at(u0, v0), at(u0, v1), at(u1, v1), at(u1, v0), at(u0, v0)] });
      // the glass's edge, set back: a faint line in from the side of the pane it's shifted away from
      if (Math.abs(rv) > 0.25 && Math.abs(rv) < u1 - u0) {
        const u = rv > 0 ? u0 + rv : u1 + rv;
        panes.push({ id: uid(), type: 'line', weight: 'fine', faint: true, ...tag, pts: [at(u, v0), at(u, v1)] });
      }
    }
  }
  return panes;
}
// A line drawn across an elevation window's glass, roughly level or plumb and across most of
// it, becomes a mullion: { frame, axis: 'v' | 'h', pos } (pos along the window from its corner).
export function mullionFromStroke(elements, pts) {
  const a = pts[0], b = pts[pts.length - 1];
  for (const frame of elements) {
    if (frame.type !== 'line' || !frame.ewin) continue;
    const F = windowFrameOf(frame);
    if (!F) continue;
    const loc = (p) => { const d = [p[0] - F.A[0], p[1] - F.A[1]]; return [d[0] * F.ux[0] + d[1] * F.ux[1], d[0] * F.uy[0] + d[1] * F.uy[1]]; };
    const [ua, va] = loc(a), [ub, vb] = loc(b);
    const du = ub - ua, dv = vb - va, L = Math.hypot(du, dv);
    if (L < 1) continue;
    const reach = 12; // the ends may stop a little short of, or run a little past, the frame
    const inside = (u, v) => u > -reach && u < F.W + reach && v > -reach && v < F.H + reach;
    if (!inside(ua, va) || !inside(ub, vb)) continue;
    const tilt = Math.tan((15 * Math.PI) / 180);
    let axis = null, pos;
    if (Math.abs(du) <= Math.abs(dv) * tilt && Math.abs(dv) >= (F.H - 2 * FRAME) * 0.5) { axis = 'v'; pos = (ua + ub) / 2; }
    else if (Math.abs(dv) <= Math.abs(du) * tilt && Math.abs(du) >= (F.W - 2 * FRAME) * 0.5) { axis = 'h'; pos = (va + vb) / 2; }
    if (!axis) continue;
    const len = axis === 'v' ? F.W : F.H;
    if (pos < FRAME + MULLION || pos > len - FRAME - MULLION) continue; // too near the frame
    return { frame, axis, pos };
  }
  return null;
}

// ---------- roofs ----------
// How the roof looks in this view: wallTop(x, stretch) is where the walls meet it; draw(stretch, line)
// adds its lines. Shed and gable roofs are laid over each stretch of building as one simple roof;
// their direction (look.ridge) is a direction in the plan, and the depth of the building comes from
// its walls measured that way.
function roofFor(look, d, H, faces) {
  const r = [d[1], -d[0]];
  const oh = look.overhang || 0, F = look.fascia || 0, p = (look.pitch || 4) / 12;
  const flat = {
    wallTop: () => H,
    draw(t, line) {
      line([[t.x0, H], [t.x1, H]], 'medium', `R:${t.id}`);
      if (F > 0 || oh > 0) line([[t.x0 - oh, H], [t.x0 - oh, H + F], [t.x1 + oh, H + F], [t.x1 + oh, H], ...(oh > 0 ? [[t.x0 - oh, H]] : [])], 'medium', `RF:${t.id}`);
    },
  };
  if (look.roof === 'flat' || !look.ridge) return flat;
  const g = look.ridge, gl = Math.hypot(g[0], g[1]) || 1, ridge = [g[0] / gl, g[1] / gl];
  const along = Math.abs(dot(ridge, r)) > Math.abs(dot(ridge, d)); // the ridge (or slope) runs across this view
  // the building's depth, front to back in this view
  let z0 = Infinity, z1 = -Infinity;
  for (const f of faces) { z0 = Math.min(z0, f.z0, f.z1); z1 = Math.max(z1, f.z0, f.z1); }
  const depth = z1 - z0;
  const band = (pts, key, line) => { line(pts, 'medium', key); if (F > 0) line(pts.map(([x, h]) => [x, h + F]), 'medium', `${key}f`); };
  if (look.roof === 'gable') {
    if (along) {
      // the eaves side: the roof rises behind the eave to the ridge
      const ridgeH = H + p * (depth / 2), eave = H - p * oh;
      return {
        wallTop: () => H,
        draw(t, line) {
          line([[t.x0, H], [t.x1, H]], 'medium', `R:${t.id}`);
          band([[t.x0 - oh, eave], [t.x1 + oh, eave]], `RE:${t.id}`, line);
          line([[t.x0 - oh, eave + F], [t.x0 - oh, ridgeH], [t.x1 + oh, ridgeH], [t.x1 + oh, eave + F]], 'medium', `RR:${t.id}`);
        },
      };
    }
    // the gable end: the end wall rises to the rakes, which meet at the ridge
    return {
      wallTop: (x, t) => H + p * Math.min(x - t.x0, t.x1 - x),
      draw(t, line) {
        const xc = (t.x0 + t.x1) / 2, peak = H + p * ((t.x1 - t.x0) / 2), eave = H - p * oh;
        band([[t.x0 - oh, eave], [xc, peak], [t.x1 + oh, eave]], `RG:${t.id}`, line);
        if (F > 0) { line([[t.x0 - oh, eave], [t.x0 - oh, eave + F]], 'medium', `RGa:${t.id}`); line([[t.x1 + oh, eave], [t.x1 + oh, eave + F]], 'medium', `RGb:${t.id}`); }
      },
    };
  }
  // shed: rising toward look.ridge
  if (along) {
    // seen side-on: the roof slopes across the view
    const up = dot(ridge, r) > 0; // rising to the right
    return {
      wallTop: (x, t) => H + p * (up ? x - t.x0 : t.x1 - x),
      draw(t, line) {
        const hA = H + p * (up ? -oh : (t.x1 - t.x0) + oh), hB = H + p * (up ? (t.x1 - t.x0) + oh : -oh);
        band([[t.x0 - oh, hA], [t.x1 + oh, hB]], `RS:${t.id}`, line);
        if (F > 0) { line([[t.x0 - oh, hA], [t.x0 - oh, hA + F]], 'medium', `RSa:${t.id}`); line([[t.x1 + oh, hB], [t.x1 + oh, hB + F]], 'medium', `RSb:${t.id}`); }
      },
    };
  }
  // seen from the high or the low side
  const high = dot(ridge, d) > 0; // rising toward the viewer: the high eave in front
  const eaveH = high ? H + p * depth : H, topH = H + p * depth;
  return {
    wallTop: () => eaveH,
    draw(t, line) {
      line([[t.x0, eaveH], [t.x1, eaveH]], 'medium', `R:${t.id}`);
      const e = high ? eaveH + p * oh : eaveH - p * oh;
      band([[t.x0 - oh, e], [t.x1 + oh, e]], `RE:${t.id}`, line);
      if (!high) line([[t.x0 - oh, e + F], [t.x0 - oh, topH], [t.x1 + oh, topH], [t.x1 + oh, e + F]], 'medium', `RR:${t.id}`);
      else if (F > 0) { line([[t.x0 - oh, e], [t.x0 - oh, e + F]], 'medium', `REa:${t.id}`); line([[t.x1 + oh, e], [t.x1 + oh, e + F]], 'medium', `REb:${t.id}`); }
    },
  };
}

// ---------- wall materials ----------
// Faint lines across the walls of each stretch, up to where they meet the roof, broken round
// openings and their trim:
//   lap: siding boards 6" apart; batten: battens 12" apart; brick: courses 8" (three bricks) apart,
//   with the head joints staggered
function wallMaterial(kind, stretches, top, holes, line, bottom = () => 0) {
  const cut = (a, b, blocks) => { // the part of a..b outside the blocks
    let out = [[a, b]];
    for (const [c, d] of blocks) out = out.flatMap(([p, q]) => (d <= p || c >= q ? [[p, q]] : [...(c > p ? [[p, c]] : []), ...(d < q ? [[d, q]] : [])]));
    return out.filter(([p, q]) => q - p > 0.5);
  };
  const across = (h, t, key) => {
    // a level line at height h, from wall end to wall end where the wall reaches that high
    let segs = [];
    const step = 6;
    let s = null;
    for (let x = t.x0; x <= t.x1 + 1e-6; x += step) {
      const xx = Math.min(x, t.x1), inWall = top(xx) > h && bottom(xx) < h;
      if (inWall && s == null) s = x; if (!inWall && s != null) { segs.push([s, x]); s = null; }
    }
    if (s != null) segs.push([s, t.x1]);
    segs = segs.flatMap(([a, b]) => cut(a, b, holes.filter((o) => h > o.h0 && h < o.h1).map((o) => [o.x0, o.x1])));
    segs.forEach(([a, b], i) => line([[a, h], [b, h]], 'fine', `${key}${i}`, { faint: true }));
  };
  const upright = (x, t, key, h0 = null, h1 = null, extra = {}) => {
    h0 = Math.max(h0 ?? -Infinity, bottom(x));
    const hi = Math.min(h1 ?? Infinity, top(x));
    if (hi <= h0) return;
    cut(h0, hi, holes.filter((o) => x > o.x0 && x < o.x1).map((o) => [o.h0, o.h1])).forEach(([a, b], i) => line([[x, a], [x, b]], 'fine', `${key}${i}`, { faint: true, ...extra }));
  };
  for (const t of stretches) {
    let maxTop = 0, minBot = 0;
    for (let x = t.x0; x <= t.x1; x += 6) { maxTop = Math.max(maxTop, top(x)); minBot = Math.min(minBot, bottom(x)); }
    const start = (gap) => Math.floor(minBot / gap) * gap + gap;
    if (kind === 'lap') for (let h = start(6); h < maxTop; h += 6) across(h, t, `M:${t.id}:${h}:`);
    else if (kind === 'batten') for (let x = t.x0 + 12; x < t.x1 - 1; x += 12) upright(x, t, `M:${t.id}:${Math.round(x - t.x0)}:`);
    else if (kind === 'metal') for (let x = t.x0 + 2.5; x < t.x1 - 0.5; x += 2.5) upright(x, t, `M:${t.id}:${Math.round((x - t.x0) * 2)}:`, null, null, { w: 0.3 }); // (ribs every 2½": very fine)
    else if (kind === 'brick') {
      for (let h = start(8), row = 0; h < maxTop; h += 8, row++) {
        across(h, t, `M:${t.id}:${h}:`);
        // head joints in this course, staggered from the one below
        for (let x = t.x0 + (row % 2 ? 12 : 4); x < t.x1 - 1; x += 16) upright(x, t, `M:${t.id}:${h}:${Math.round(x - t.x0)}:`, h - 8, h);
      }
    }
  }
}

// ---------- walls of different heights ----------
// From the stacks of faces seen at each sample: the top of every face where it shows, and upright
// lines wherever the face seen changes from one side to the other (except where one wall simply
// carries on into the next). Under a flat roof with a fascia, the band follows each top.
function drawStacked(stack, n, xmin, ground, sameSurface, look, line) {
  const STEPX = STEP, F = look.fascia || 0, oh = look.overhang || 0;
  // tops (and bottoms, where a wall stops above the ground): runs of samples where they show
  const runsOf = (pick) => {
    const m = new Map(); // face → [[x0, x1], ...]
    for (let i = 0; i < n; i++) {
      for (const g of stack[i]) {
        if (!pick(g, i)) continue;
        const x = xmin + i * STEPX, list = m.get(g.f) || (m.set(g.f, []), m.get(g.f));
        const last = list[list.length - 1];
        if (last && Math.abs(last[1] - x) < 1e-6) last[1] = x + STEPX; else list.push([x, x + STEPX]);
      }
    }
    return m;
  };
  for (const [f, list] of runsOf((g) => Math.abs(g.hi - g.f.top) < 1e-6)) {
    const h = f.top;
    list.forEach(([a, b], k) => {
      line([[a, h], [b, h]], 'medium', `R:${f.w.id}:${f.side}:${k}`);
      if (F > 0 || oh > 0) line([[a - oh, h], [a - oh, h + F], [b + oh, h + F], [b + oh, h], ...(oh > 0 ? [[a - oh, h]] : [])], 'medium', `RF:${f.w.id}:${f.side}:${k}`);
    });
  }
  for (const [f, list] of runsOf((g, i) => !g.f.lowest && Math.abs(g.lo - g.f.bot) < 1e-6 && g.f.bot > ground[i] + 0.5)) {
    list.forEach(([a, b], k) => line([[a, f.bot], [b, f.bot]], 'medium', `RB:${f.w.id}:${f.side}:${k}`));
  }
  // uprights: between neighbouring samples, the heights where what's seen changes
  const owner = (sg, h) => { if (!sg) return null; for (const g of sg) if (h >= g.lo && h < g.hi) return g.f; return null; };
  let lastX = -Infinity, lastSpan = null;
  for (let i = 0; i <= n; i++) {
    const L = i > 0 ? stack[i - 1] : [], R = i < n ? stack[i] : [], x = xmin + i * STEPX;
    const cuts = [...new Set([0, ...L.flatMap((g) => [g.lo, g.hi]), ...R.flatMap((g) => [g.lo, g.hi])])].sort((a, b) => a - b);
    const spans = [];
    for (let k = 1; k < cuts.length; k++) {
      const lo = cuts[k - 1], hi = cuts[k], m = (lo + hi) / 2;
      const a = owner(L, m), b = owner(R, m);
      if (a === b || (!a && !b)) continue;
      if (a && b && sameSurface({ f: a }, { f: b }, x)) continue;
      const last = spans[spans.length - 1];
      if (last && Math.abs(last[1] - lo) < 1e-6) last[1] = hi; else spans.push([lo, hi, (a || b).w.id]);
    }
    for (const [lo, hi, id] of spans) {
      // (two corners within a few inches over the same heights read as one)
      if (x - lastX < 3 && lastSpan && Math.abs(lastSpan[0] - lo) < 1 && Math.abs(lastSpan[1] - hi) < 1) continue;
      line([[x, lo], [x, hi]], 'medium', `C:${id}:${Math.round(lo)}`);
      lastX = x; lastSpan = [lo, hi];
    }
  }
}

// The roof solids as seen: (x, h) outline and depth t = a x + b h + c
function solidShapes(solids, r, d) {
  const shapes = [];
  for (const sd of solids) {
    const P = sd.pts3.map(([X, Y, Z]) => [X * r[0] + Y * r[1], Z, X * d[0] + Y * d[1]]);
    // depth as a plane over (x, h): from three corners not in a line
    let pl = null;
    for (let i = 0; i < P.length && !pl; i++) for (let j = i + 1; j < P.length && !pl; j++) for (let k = j + 1; k < P.length && !pl; k++) {
      const [A, B, C] = [P[i], P[j], P[k]], det = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
      if (Math.abs(det) < 1e-6) continue;
      const a = ((B[2] - A[2]) * (C[1] - A[1]) - (C[2] - A[2]) * (B[1] - A[1])) / det, b = ((C[2] - A[2]) * (B[0] - A[0]) - (B[2] - A[2]) * (C[0] - A[0])) / det;
      pl = { a, b, c: A[2] - a * A[0] - b * A[1] };
    }
    shapes.push({ P, pl, kind: sd.kind, skip: sd.skip });
  }
  return shapes;
}
// What's nearest at each point of the elevation, as a grid (1" squares) of depths: walls, roof
// facets and fascias, the edges of patios and decks seen in front (occ), and the ground, which
// hides what's below it (Infinity). Nothing there: -Infinity (the sky).
function depthMap(faces, depthAt, topAt, ground, n, xmin, shapes, occ) {
  const RES = 1, gAt = (x) => ground[Math.max(0, Math.min(n - 1, Math.floor((x - xmin) / STEP)))];
  let X0 = xmin, X1 = xmin + n * STEP, H0 = Infinity, H1 = -Infinity;
  for (const f of faces) { H0 = Math.min(H0, f.bot); H1 = Math.max(H1, f.top); }
  for (const g of ground) H0 = Math.min(H0, g);
  for (const sh of shapes) for (const q of sh.P) { X0 = Math.min(X0, q[0]); X1 = Math.max(X1, q[0]); H0 = Math.min(H0, q[1]); H1 = Math.max(H1, q[1]); }
  X0 -= 4; X1 += 4; H0 -= 4; H1 += 24;
  const W = Math.ceil((X1 - X0) / RES), Hn = Math.ceil((H1 - H0) / RES);
  if (W * Hn > 6e6) return null; // (far too big: leave it)
  const zb = new Float32Array(W * Hn).fill(-Infinity);
  const put = (ci, h0, h1, depth) => {
    const r0 = Math.max(0, Math.floor((h0 - H0) / RES)), r1 = Math.min(Hn - 1, Math.ceil((h1 - H0) / RES) - 1);
    for (let rr = r0; rr <= r1; rr++) { const k = rr * W + ci, t = depth(H0 + (rr + 0.5) * RES); if (t > zb[k]) zb[k] = t; }
  };
  for (let ci = 0; ci < W; ci++) {
    const x = X0 + (ci + 0.5) * RES;
    // walls
    for (const f of faces) {
      if (x < f.x0 || x > f.x1) continue;
      const t = depthAt(f, x), g = gAt(x);
      put(ci, f.lowest && g < f.bot ? g : f.bot, topAt(f, x), () => t);
    }
    // roof facets and fascias
    for (const sh of shapes) {
      if (!sh.pl) continue;
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < sh.P.length; i++) {
        const A = sh.P[i], B = sh.P[(i + 1) % sh.P.length];
        if ((A[0] - x) * (B[0] - x) > 0 || A[0] === B[0]) continue;
        const h = A[1] + ((B[1] - A[1]) * (x - A[0])) / (B[0] - A[0]);
        lo = Math.min(lo, h); hi = Math.max(hi, h);
      }
      if (hi > lo) put(ci, lo, hi, (h) => sh.pl.a * x + sh.pl.b * h + sh.pl.c);
    }
    // a patio's face or a deck's edge, in front
    if (occ && x >= xmin && x < xmin + n * STEP) { const o = occ[Math.floor((x - xmin) / STEP)]; if (o) put(ci, o.lo, o.hi, () => o.z); }
    // the ground hides what's below it (at a wall's very end, the ground at its foot: so a post
    // standing out in front, where the ground falls away, reaches down to it at both edges)
    let g = gAt(x);
    for (const f of faces) if (f.lowest && x >= f.x0 - RES && x <= f.x1 + RES) g = Math.min(g, gAt(Math.max(Math.min(f.x0 + STEP * 0.6, (f.x0 + f.x1) / 2), Math.min(Math.max(f.x1 - STEP * 0.6, (f.x0 + f.x1) / 2), x))));
    const rTop = Math.min(Hn, Math.max(0, Math.floor((g - H0) / RES)));
    for (let rr = 0; rr < rTop; rr++) zb[rr * W + ci] = Infinity;
  }
  // the depth at (x, h)
  const at = (x, h) => {
    const ci = Math.floor((x - X0) / RES), rr = Math.floor((h - H0) / RES);
    if (ci < 0 || ci >= W || rr >= Hn) return -Infinity;
    if (rr < 0) return Infinity;
    return zb[rr * W + ci];
  };
  // nearest there (within a little), looking just above and below the point too
  const shows = (x, h, t) => {
    const ci = Math.floor((x - X0) / RES), rr = Math.floor((h - H0) / RES);
    if (ci < 0 || ci >= W) return false;
    let m = Infinity;
    for (const dr of [-1, 0, 1]) { const q = rr + dr; if (q >= 0 && q < Hn) m = Math.min(m, zb[q * W + ci]); else m = -Infinity; }
    return t >= m - 1.5;
  };
  return { at, shows, RES };
}

// ---------- walls and roofs, by a depth map ----------
// With roofs, every edge (wall corners, tops and bottoms; roof eaves, rakes, hips, ridges, valleys
// and fascia bottoms) is drawn only where it's the nearest thing there (see depthMap).
function depthLines(faces, depthAt, topAt, ground, n, xmin, shapes, dm, sameSurface, line) {
  const RES = 1, gAt = (x) => ground[Math.max(0, Math.min(n - 1, Math.floor((x - xmin) / STEP)))];
  const shows = dm.shows;
  let edgeNo = 0;
  const edge = (pts3, weight = 'medium', keep = null) => {
    // pts3: [[x, h, t], ...] along the edge; drawn where it shows (and keep(q) allows)
    const key = `Z${edgeNo++}`;
    let run = null, ts = null, part = 0;
    const flush = () => { if (run && run.length > 1) line(run, weight, `${key}:${part++}`, { ts }); run = null; ts = null; };
    for (let i = 0; i < pts3.length - 1; i++) {
      const A = pts3[i], B = pts3[i + 1], L = Math.hypot(B[0] - A[0], B[1] - A[1]), k = Math.max(1, Math.ceil(L / RES));
      for (let j = 0; j <= k; j++) {
        if (i > 0 && j === 0) continue;
        const u = j / k, q = [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u];
        if (shows(q[0], q[1], q[2]) && (!keep || keep(q, B[0] - A[0], B[1] - A[1]))) { if (!run) { run = []; ts = []; } run.push([q[0], q[1]]); ts.push(q[2]); } else flush();
      }
    }
    flush();
  };
  // wall edges
  for (const f of faces) {
    const xs = []; for (let x = f.x0; x < f.x1; x += 2) xs.push(x); xs.push(f.x1);
    // its top: where it jumps (a wall rising to a parapet beside one meeting the roof), a straight
    // step up or down, not a slope between two samples
    const topPts = [];
    for (const x of xs) {
      const h = topAt(f, x), t = depthAt(f, x), prev = topPts[topPts.length - 1];
      if (prev && Math.abs(h - prev[1]) > 1) {
        // find where it changes, to within a quarter inch; a real jump (not a steep slope): step there
        let a = prev[0], b = x;
        const ha = () => topAt(f, a), mid = (prev[1] + h) / 2, up = h > prev[1];
        while (b - a > 0.25) { const m = (a + b) / 2; if ((topAt(f, m) < mid) === up) a = m; else b = m; }
        const h0 = ha(), h1 = topAt(f, b);
        if (Math.abs(h1 - h0) > 0.75) topPts.push([a, h0, depthAt(f, a)], [a, h1, depthAt(f, a)]);
      }
      topPts.push([x, h, t]);
    }
    edge(topPts);
    if (f.bot > -Infinity && !f.lowest) edge(xs.map((x) => [x, f.bot, depthAt(f, x)]).filter((q) => q[1] > gAt(q[0]) + 0.5));
    for (const xe of [f.x0, f.x1]) {
      // (not where another wall carries straight on)
      const cont = faces.some((g) => g !== f && (Math.abs(g.x0 - xe) < 0.75 || Math.abs(g.x1 - xe) < 0.75) && sameSurface({ f }, { f: g }, xe));
      if (cont) continue;
      const t = depthAt(f, xe), g = gAt(xe === f.x0 ? Math.min((f.x0 + f.x1) / 2, xe + STEP * 0.6) : Math.max((f.x0 + f.x1) / 2, xe - STEP * 0.6)); // (the ground at its own foot)
      edge([[xe, f.lowest && g < f.bot ? g : f.bot, t], [xe, topAt(f, xe), t]]);
    }
  }
  // an edge with the same surface on both sides of it (a parapet's foot on the wall under it): no line
  const outline = (q, dx, dy) => {
    const L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
    const a = dm.at(q[0] + nx * 2, q[1] + ny * 2), b = dm.at(q[0] - nx * 2, q[1] - ny * 2);
    return !(Math.abs(a - q[2]) < 2 && Math.abs(b - q[2]) < 2);
  };
  // (a roof's edge lying in a wall that rises past it — a parapet lower than the wall given its own
  // height — is inside that wall: not drawn)
  const inWall = (q) => faces.some((f) => q[0] >= f.x0 && q[0] <= f.x1 && Math.abs(depthAt(f, q[0]) - q[2]) <= f.w.thick + 2 && topAt(f, q[0]) > q[1] + 0.5 && f.bot < q[1]);
  const notInWall = (q) => !inWall(q);
  const both = (q, dx, dy) => notInWall(q) && outline(q, dx, dy);
  // roof edges
  for (const sh of shapes) {
    const P = sh.P;
    for (let i = 0; i < P.length; i++) {
      // a parapet's foot and ends: only where nothing carries on below or beside it (over a porch)
      if (sh.kind === 'parapet' && sh.skip && sh.skip.has(i)) { const A = P[i], B = P[(i + 1) % P.length]; if (Math.hypot(B[0] - A[0], B[1] - A[1]) >= 0.5) edge([A, B], 'medium', both); continue; }
      if (sh.skip && sh.skip.has(i)) continue;
      const A = P[i], B = P[(i + 1) % P.length];
      if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 0.5) continue; // seen end on
      edge([A, B], 'medium', notInWall);
    }
  }
}
