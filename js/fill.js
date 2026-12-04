// Room fill: finds the area enclosed by walls/lines around a tapped point and
// returns it as a polygon (world inches). Doors and windows are treated as closed
// so a doorway doesn't let the fill leak out; a plain opening ('gap') joins the
// rooms on either side into one.
import { rdp } from './geom.js';
import { wallCenter, cumLengths, subPolyline } from './model.js';
import { pieceOutline } from './furniture.js';

const MAX_PX = 1600;

// Tries an exact fill first; if the area leaks out through a small gap, tries
// again treating gaps up to 6", 1' and 2' as closed.
// near: the room's last known bounds, when re-tracing it. Only that neighbourhood is looked
// at first (much quicker on a big plan); if the room runs out of it, the whole plan is.
export function computeRoom(elements, seed, near = null) {
  if (near) {
    const M = 48, win = { x0: near.x0 - M, y0: near.y0 - M, x1: near.x1 + M, y1: near.y1 + M };
    for (const tol of [0, 6, 12, 24]) {
      const pts = attemptRoom(elements, seed, tol, win);
      if (pts) return pts;
    }
  }
  // a new fill: first just the neighbourhood of the tap (finer, so the edges and holes sit true on
  // their lines even on a big drawing), then the whole drawing
  if (!near) {
    const M = 600, win = { x0: seed[0] - M, y0: seed[1] - M, x1: seed[0] + M, y1: seed[1] + M };
    for (const tol of [0, 6, 12, 24]) {
      const pts = attemptRoom(elements, seed, tol, win);
      if (pts) return pts;
    }
  }
  for (const tol of [0, 6, 12, 24]) {
    const pts = attemptRoom(elements, seed, tol);
    if (pts) return pts;
  }
  return null;
}

// Whether p lies inside the building (some enclosed area) rather than outside it.
// One pass finds everything reachable from the drawing's edge with doors and windows
// shut and gaps up to 6" closed; that's remembered until walls, lines or openings change.
let outsideCache = { key: null, map: null };
export function isEnclosed(elements, p) {
  const shell = elements.filter((e) => e.type === 'wall' || e.type === 'line' || e.type === 'opening');
  // elements are replaced, never changed in place, so the same objects mean the same plan
  const prev = outsideCache.key;
  if (!prev || prev.length !== shell.length || shell.some((e, i) => e !== prev[i])) outsideCache = { key: shell, map: outsideMap(shell) };
  const m = outsideCache.map;
  if (!m) return false;
  const x = Math.floor((p[0] - m.ox) / m.res), y = Math.floor((p[1] - m.oy) / m.res);
  if (x < 0 || y < 0 || x >= m.W || y >= m.H) return false;
  return !m.out[y * m.W + x] && !m.wall[y * m.W + x];
}
function outsideMap(shell) {
  const walls = shell.filter((e) => e.type === 'wall'), lines = shell.filter((e) => e.type === 'line');
  if (!walls.length && !lines.length) return null;
  const tol = 6;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (p, pad) => { x0 = Math.min(x0, p[0] - pad); y0 = Math.min(y0, p[1] - pad); x1 = Math.max(x1, p[0] + pad); y1 = Math.max(y1, p[1] + pad); };
  walls.forEach((w) => wallCenter(w).forEach((p) => grow(p, w.thick + tol)));
  lines.forEach((l) => l.pts.forEach((p) => grow(p, 2 + tol)));
  const res = Math.max(1, Math.max(x1 - x0, y1 - y0) / 800);
  const PAD = 3;
  const W = Math.ceil((x1 - x0) / res) + 2 * PAD, H = Math.ceil((y1 - y0) / res) + 2 * PAD;
  const ox = x0 - PAD * res, oy = y0 - PAD * res;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); // read back on the CPU (much faster on the iPad)
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.setTransform(1 / res, 0, 0, 1 / res, -ox / res, -oy / res);
  g.strokeStyle = '#000'; g.lineJoin = 'miter';
  const path = (pts) => { g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (const p of pts) g.lineTo(p[0], p[1]); };
  for (const w of walls) { g.lineCap = 'square'; g.lineWidth = w.thick + res + tol; path(wallCenter(w)); g.stroke(); }
  for (const l of lines) { g.lineCap = 'round'; g.lineWidth = Math.max(1.5 * res, 1) + tol; path(l.pts); g.stroke(); }
  const data = g.getImageData(0, 0, W, H).data;
  const wall = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) wall[i] = data[i * 4] < 128 ? 1 : 0;
  const out = new Uint8Array(W * H);
  const stack = [];
  const push = (i) => { if (!wall[i] && !out[i]) { out[i] = 1; stack.push(i); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % W;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (i >= W) push(i - W);
    if (i < W * (H - 1)) push(i + W);
  }
  return { W, H, ox, oy, res, out, wall };
}

function attemptRoom(elements, seed, tol, win = null) {
  const walls = elements.filter((e) => e.type === 'wall');
  const lines = elements.filter((e) => e.type === 'line');
  if (!walls.length && !lines.length) return null;

  // Bounds of everything that can enclose a room.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (p, pad) => { x0 = Math.min(x0, p[0] - pad); y0 = Math.min(y0, p[1] - pad); x1 = Math.max(x1, p[0] + pad); y1 = Math.max(y1, p[1] + pad); };
  walls.forEach((w) => wallCenter(w).forEach((p) => grow(p, w.thick + tol)));
  lines.forEach((l) => l.pts.forEach((p) => grow(p, 2 + tol)));
  if (win) { x0 = Math.max(x0, win.x0); y0 = Math.max(y0, win.y0); x1 = Math.min(x1, win.x1); y1 = Math.min(y1, win.y1); }
  if (seed[0] < x0 || seed[0] > x1 || seed[1] < y0 || seed[1] > y1) return null;

  const res = Math.max(0.75, Math.max(x1 - x0, y1 - y0) / MAX_PX); // inches per pixel
  const PAD = 3;
  const W = Math.ceil((x1 - x0) / res) + 2 * PAD, H = Math.ceil((y1 - y0) / res) + 2 * PAD;
  const ox = x0 - PAD * res, oy = y0 - PAD * res;

  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); // read back on the CPU (much faster on the iPad)
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.setTransform(1 / res, 0, 0, 1 / res, -ox / res, -oy / res);
  g.strokeStyle = '#000';
  g.lineJoin = 'miter';
  for (const w of walls) {
    const pts = wallCenter(w);
    g.lineCap = 'square'; // closes corners and tees
    g.lineWidth = w.thick + res + tol;
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts) g.lineTo(p[0], p[1]);
    g.stroke();
  }
  // Openings: clear the wall across them. A plain opening then joins the rooms either
  // side; a door gets a thin line on the wall's centreline, so the floors on each
  // side meet there, under the door.
  const path = (run) => { g.beginPath(); g.moveTo(run[0][0], run[0][1]); for (const p of run) g.lineTo(p[0], p[1]); };
  for (const op of elements) {
    if (op.type !== 'opening' || (op.kind !== 'gap' && op.kind !== 'door' && op.kind !== 'cased')) continue;
    const w = walls.find((x) => x.id === op.wallId);
    if (!w) continue;
    const c = wallCenter(w), cum = cumLengths(c);
    const run = subPolyline(c, cum, op.s0, op.s1);
    g.strokeStyle = '#fff'; g.lineCap = 'butt'; g.lineWidth = w.thick + res + tol + 2;
    path(run); g.stroke();
    if (op.kind === 'door' || op.kind === 'cased') {
      g.strokeStyle = '#000'; g.lineCap = 'square'; g.lineWidth = Math.max(1.5 * res, 1) + tol;
      path(run); g.stroke();
    }
  }
  g.strokeStyle = '#000';
  // walls alone, before the lines: the fill tucks halfway under a wall, but only just under a line
  const wdata = g.getImageData(0, 0, W, H).data;
  const wallOnly = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) wallOnly[i] = wdata[i * 4] < 128 ? 1 : 0;
  for (const l of lines) {
    g.lineCap = 'round';
    g.lineWidth = Math.max(1.5 * res, 1) + tol;
    g.beginPath(); g.moveTo(l.pts[0][0], l.pts[0][1]);
    for (const p of l.pts) g.lineTo(p[0], p[1]);
    g.stroke();
  }
  // furniture outlines: closed shapes, so they're left unshaded inside a room
  for (const f of elements) {
    if (f.type !== 'furn') continue;
    const q = pieceOutline(f);
    g.lineCap = 'round'; g.lineWidth = Math.max(1.5 * res, 1);
    g.beginPath(); g.moveTo(q[0][0], q[0][1]); for (const p of q) g.lineTo(p[0], p[1]); g.closePath(); g.stroke();
  }
  const data = g.getImageData(0, 0, W, H).data;
  const wall = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) wall[i] = data[i * 4] < 128 ? 1 : 0;

  const sx = Math.floor((seed[0] - ox) / res), sy = Math.floor((seed[1] - oy) / res);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H || wall[sy * W + sx]) return null;

  // Scanline flood fill; touching the border means the area isn't enclosed.
  const room = new Uint8Array(W * H);
  const stack = [[sx, sy]];
  while (stack.length) {
    const [x, y] = stack.pop();
    let lx = x;
    while (lx > 0 && !wall[y * W + lx - 1] && !room[y * W + lx - 1]) lx--;
    let rx = x;
    while (rx < W - 1 && !wall[y * W + rx + 1] && !room[y * W + rx + 1]) rx++;
    if (lx === 0 || rx === W - 1 || y === 0 || y === H - 1) return null;
    for (let i = lx; i <= rx; i++) room[y * W + i] = 1;
    for (const ny of [y - 1, y + 1]) {
      let i = lx;
      while (i <= rx) {
        while (i <= rx && (wall[ny * W + i] || room[ny * W + i])) i++;
        if (i > rx) break;
        stack.push([i, ny]);
        while (i <= rx && !wall[ny * W + i] && !room[ny * W + i]) i++;
      }
    }
  }

  // Grow slightly so the fill tucks under the wall lines (never past half a wall).
  const minThick = walls.length ? Math.min(...walls.map((w) => w.thick)) : 2;
  // When gaps were bridged, grow back out by the extra barrier thickness too.
  const grow_px = Math.max(1, Math.min(3, Math.floor(minThick / 2 / res))) + Math.round(tol / 2 / res);
  let mask = room;
  // Only work inside the room's bounding box (plus the growth).
  let bx0 = W, by0 = H, bx1 = 0, by1 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (room[y * W + x]) {
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
  bx0 = Math.max(1, bx0 - grow_px - 1); by0 = Math.max(1, by0 - grow_px - 1);
  bx1 = Math.min(W - 2, bx1 + grow_px + 1); by1 = Math.min(H - 2, by1 + grow_px + 1);
  const lineGrow = 1 + Math.round(tol / 2 / res); // to a line's centre (plus any bridging)
  for (let k = 0; k < grow_px; k++) {
    const next = mask.slice();
    const pastLines = k >= lineGrow;
    for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
      const i = y * W + x;
      if (!mask[i] && wall[i] && (!pastLines || wallOnly[i]) && (mask[i - 1] || mask[i + 1] || mask[i - W] || mask[i + W] || mask[i - W - 1] || mask[i - W + 1] || mask[i + W - 1] || mask[i + W + 1])) next[i] = 1; // (all eight neighbours: square corners stay square)
    }
    mask = next;
  }

  const toWorld = (contour) => {
    const world = contour.map(([x, y]) => [ox + (x + 0.5) * res, oy + (y + 0.5) * res]);
    const simple = rdp(world.concat([world[0]]), res * 0.8);
    simple.pop();
    return simple.length >= 3 ? simple : null;
  };
  const contour = traceContour(mask, W, H);
  if (!contour || contour.length < 3) return null;
  const pts = toWorld(contour);
  if (!pts) return null;
  return { pts, holes: findHoles(mask, W, H).map(toWorld).filter(Boolean) }; // (holes from the grown fill too: they tuck under their lines)
}

// Closed shapes sitting inside the room (an oval, a table, a free-standing
// wall...) are left unshaded: they are the parts of the room's bounding area
// that the fill couldn't reach and that don't connect to the outside.
function findHoles(room, W, H) {
  const outside = new Uint8Array(W * H);
  const stack = [];
  const push = (i) => { if (!room[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % W;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (i >= W) push(i - W);
    if (i < W * (H - 1)) push(i + W);
  }
  const seen = new Uint8Array(W * H);
  const holes = [];
  for (let i = 0; i < W * H; i++) {
    if (room[i] || outside[i] || seen[i]) continue;
    // Collect one hole.
    const comp = new Uint8Array(W * H);
    let count = 0;
    const st = [i]; seen[i] = 1;
    while (st.length) {
      const j = st.pop(); comp[j] = 1; count++;
      const x = j % W;
      for (const k of [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, j - W, j + W]) {
        if (k >= 0 && k < W * H && !room[k] && !outside[k] && !seen[k]) { seen[k] = 1; st.push(k); }
      }
    }
    if (count < 12) continue; // specks
    const c = traceContour(comp, W, H);
    if (c && c.length >= 3) holes.push(c);
  }
  return holes;
}

// Moore-neighbour boundary tracing of the outer edge of a binary mask.
function traceContour(mask, W, H) {
  let start = -1;
  for (let i = 0; i < W * H; i++) if (mask[i]) { start = i; break; }
  if (start < 0) return null;
  const dirs = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];
  const at = (x, y) => x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x];
  const sx = start % W, sy = (start / W) | 0;
  const out = [[sx, sy]];
  let cx = sx, cy = sy, bdir = 0; // came from the west
  const limit = W * H * 2;
  for (let n = 0; n < limit; n++) {
    let found = false;
    for (let k = 1; k <= 8; k++) {
      const d = (bdir + k) % 8;
      const nx = cx + dirs[d][0], ny = cy + dirs[d][1];
      if (at(nx, ny)) {
        // Backtrack = the empty neighbour checked just before d, seen from the new pixel.
        bdir = d % 2 ? (d + 5) % 8 : (d + 6) % 8;
        cx = nx; cy = ny; found = true;
        break;
      }
    }
    if (!found) return out; // single pixel
    if (cx === sx && cy === sy) return out;
    out.push([cx, cy]);
  }
  return out;
}
