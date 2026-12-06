// Furniture & fixtures: simple plan symbols at true size (inches).
// Each piece is drawn centred on (0,0), width w along x and depth d along y,
// with its "front" (where you sit / stand) facing +y.
import { strokeText, measureText } from './font.js';
import { windowShape, doorShape, WINDOW_STYLES, DOOR_STYLES } from './estyles.js';

export const CATALOG = [
  { group: 'Living', items: [
    { kind: 'chair', name: 'Chair', w: 20, d: 20 },
    { kind: 'armchair', name: 'Armchair', w: 32, d: 32 },
    { kind: 'sofa', name: 'Sofa', w: 84, d: 36 },
    { kind: 'loveseat', name: 'Loveseat', w: 60, d: 36 },
    { kind: 'coffee', name: 'Coffee table', w: 48, d: 24 },
    { kind: 'endtable', name: 'End table', w: 22, d: 22 },
  ] },
  { group: 'Dining & work', items: [
    { kind: 'table', name: 'Dining table (8)', w: 72, d: 36 },
    { kind: 'table6', name: 'Dining table (6)', w: 72, d: 36 },
    { kind: 'roundtable', name: 'Round table', w: 48, d: 48 },
    { kind: 'desk', name: 'Desk', w: 60, d: 30 },
  ] },
  { group: 'Bedroom', items: [
    { kind: 'bed', name: 'Queen bed', w: 60, d: 80 },
    { kind: 'bed', name: 'King bed', w: 76, d: 80 },
    { kind: 'bed', name: 'Twin bed', w: 39, d: 75 },
    { kind: 'dresser', name: 'Dresser', w: 60, d: 20 },
  ] },
  { group: 'Kitchen', items: [
    { kind: 'sink2', name: 'Kitchen sink', w: 33, d: 22 },
    { kind: 'sinkcorner', name: 'Corner kitchen sink', w: 42, d: 42 },
    { kind: 'fridge', name: 'Refrigerator', w: 36, d: 30 },
    { kind: 'range', name: 'Range', w: 30, d: 26 },
    { kind: 'dw', name: 'Dishwasher', w: 24, d: 24 },
    { kind: 'barchair', name: 'Bar chair', w: 18, d: 18 },
    { kind: 'barstool', name: 'Bar stool', w: 16, d: 16 },
  ] },
  { group: 'Bath', items: [
    { kind: 'toilet', name: 'Toilet', w: 20, d: 28 },
    { kind: 'lav', name: 'Bath sink', w: 20, d: 17 },
    { kind: 'pedlav', name: 'Pedestal lav', w: 22, d: 18 },
    { kind: 'ovallav', name: 'Oval drop-in lav', w: 20, d: 17 },
    { kind: 'tub', name: 'Tub', w: 60, d: 30 },
    { kind: 'shower', name: 'Shower', w: 36, d: 36 },
    { kind: 'showerneo', name: 'Corner shower (neo-angle)', w: 38, d: 38 },
    { kind: 'showerdoor', name: 'Shower 30" × 48" (door at one end)', w: 48, d: 30 },
    { kind: 'showerslide', name: 'Shower 36" × 48" (sliding door)', w: 48, d: 36 },
  ] },
  { group: 'Outdoor', items: [
    { kind: 'tree', name: 'Tree', w: 120, d: 120 },
    { kind: 'tree', name: 'Large shade tree', w: 240, d: 240 },
    { kind: 'ornamental', name: 'Flowering tree', w: 96, d: 96 },
    { kind: 'evergreen', name: 'Evergreen', w: 96, d: 96 },
    { kind: 'palm', name: 'Palm', w: 120, d: 120 },
    { kind: 'shrub', name: 'Shrub', w: 36, d: 36 },
    { kind: 'shrub', name: 'Large shrub', w: 60, d: 60 },
    { kind: 'hedge', name: 'Hedge', w: 96, d: 30 },
    { kind: 'grass', name: 'Ornamental grass', w: 30, d: 30 },
  ] },
  { group: 'Plants', items: [
    { kind: 'pot', name: 'Small plant', w: 12, d: 12 },
    { kind: 'pot', name: 'Potted plant', w: 18, d: 18 },
    { kind: 'floorplant', name: 'Floor plant', w: 30, d: 30 },
    { kind: 'potpalm', name: 'Potted palm', w: 36, d: 36 },
    { kind: 'planter', name: 'Planter box', w: 36, d: 14 },
  ] },
];

// Plan symbols
CATALOG.push({ group: 'Shapes', items: [
  { kind: 'sh-square', name: 'Square', w: 36, d: 36 },
  { kind: 'sh-circle', name: 'Circle', w: 36, d: 36 },
  { kind: 'sh-oval', name: 'Oval', w: 48, d: 30 },
  { kind: 'sh-tri', name: 'Triangle', w: 36, d: 36 },
] });
// Shapes that keep their proportions when resized (a square stays square, a circle round)
export const LOCKED_SHAPES = new Set(['sh-square', 'sh-circle']);
CATALOG.push({ group: 'Symbols', items: [{ kind: 'north', name: 'North arrow', w: 30, d: 30 }, { kind: 'scalebar', name: 'Scale', w: 96, d: 30 }] });

// The Library's Elevation tab: windows and doors seen face on (width × height), any style, any size.
export const ELEV_CATALOG = [
  { group: 'Windows', items: [
    { kind: 'ew-fixed', name: 'Fixed window', w: 36, d: 48 },
    { kind: 'ew-casement', name: 'Casement window', w: 30, d: 48 },
    { kind: 'ew-dh', name: 'Double-hung window', w: 36, d: 60 },
    { kind: 'ew-slider', name: 'Slider window', w: 60, d: 36 },
    { kind: 'ew-awning', name: 'Awning window', w: 36, d: 24 },
  ] },
  { group: 'Doors', items: [
    { kind: 'ed-flush', name: 'Flush door', w: 36, d: 80 },
    { kind: 'ed-panel', name: 'Panel door', w: 36, d: 80 },
    { kind: 'ed-glass', name: 'Glass door', w: 36, d: 80 },
    { kind: 'ed-french', name: 'French doors', w: 60, d: 80 },
    { kind: 'ed-slider', name: 'Sliding glass door', w: 72, d: 80 },
  ] },
];
export const STYLE_OF = (kind) => (kind.startsWith('ew-') ? { set: WINDOW_STYLES, style: kind.slice(3), prefix: 'ew-' } : kind.startsWith('ed-') ? { set: DOOR_STYLES, style: kind.slice(3), prefix: 'ed-' } : null);

const RENAMED = { 'Dining table': 'Dining table (8)' };
export const findItem = (name) => [...CATALOG, ...ELEV_CATALOG].flatMap((g) => g.items).find((i) => i.name === (RENAMED[name] || name));

function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function ellipse(ctx, cx, cy, rx, ry) { ctx.moveTo(cx + rx, cy); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); }
function label(ctx, text, w, d) {
  const h = Math.min(d * 0.28, w * 0.18, 6);
  const m = measureText(text, h);
  ctx.save();
  ctx.translate(-m.w / 2, -h / 2);
  strokeText(ctx, text, { h });
  ctx.restore();
}
// ---------- plants ----------
// Plant outlines are irregular but fixed: each shape draws from its own seeded
// random sequence, so it looks the same every time (and on every redraw).
function seeded(kind, w, d) {
  let a = 2166136261;
  for (const ch of `${kind}:${Math.round(w)}:${Math.round(d)}`) a = Math.imul(a ^ ch.charCodeAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// A closed outline of rounded lobes through pts, each lobe bulging along its normal.
function lobes(ctx, pts, normals, bulge) {
  const n = pts.length;
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n; i++) {
    const P = pts[i], Q = pts[(i + 1) % n], N0 = normals[i], N1 = normals[(i + 1) % n];
    const chord = Math.hypot(Q[0] - P[0], Q[1] - P[1]);
    let nx = N0[0] + N1[0], ny = N0[1] + N1[1];
    const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const c = [(P[0] + Q[0]) / 2 + nx * chord * bulge, (P[1] + Q[1]) / 2 + ny * chord * bulge];
    ctx.quadraticCurveTo(c[0], c[1], Q[0], Q[1]);
  }
  ctx.closePath();
}
// A cloud-like canopy of n lobes, fitting within rx × ry.
function canopy(ctx, rx, ry, n, rnd, jit = 0.16, bulge = 0.42) {
  const pts = [], nrm = [];
  for (let i = 0; i < n; i++) {
    const a = ((i + (rnd() - 0.5) * 0.7) / n) * Math.PI * 2; // uneven spacing: lobes of different sizes
    const r = 0.86 * (1 - rnd() * jit);
    pts.push([Math.cos(a) * rx * r, Math.sin(a) * ry * r]); nrm.push([Math.cos(a), Math.sin(a)]);
  }
  lobes(ctx, pts, nrm, bulge);
}
// A pointed leaf from base (x, y) heading at angle ang.
function leaf(ctx, x, y, ang, len, wid, rib = false) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const P = (u, v) => [x + u * c - v * s, y + u * s + v * c];
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(...P(len * 0.45, wid), ...P(len, 0));
  ctx.quadraticCurveTo(...P(len * 0.45, -wid), x, y);
  if (rib) { ctx.moveTo(x, y); ctx.lineTo(...P(len * 0.8, 0)); }
}
// A palm frond: a gently curved stem with leaflets swept back along both sides.
function frond(ctx, ang, r0, len, bend, leaflet) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const P = (u, v) => [u * c - v * s, u * s + v * c];
  const at = (t) => { const u = r0 + len * t; return [u, bend * len * t * t]; }; // stem point, curving to one side
  ctx.moveTo(...P(...at(0)));
  for (let i = 1; i <= 12; i++) ctx.lineTo(...P(...at(i / 12)));
  for (let i = 2; i <= 11; i++) {
    const t = i / 12, [u, v] = at(t), L = leaflet * Math.sin(Math.PI * Math.min(1, t * 1.1)) * (1.05 - t * 0.3);
    for (const k of [1, -1]) { ctx.moveTo(...P(u, v)); ctx.lineTo(...P(u - L * 0.55, v + k * L * 0.85)); }
  }
}
// Draws the finer inner lines of a plant thinner than its outline.
function fine(ctx, draw) {
  ctx.stroke();
  ctx.save(); ctx.lineWidth *= 0.6; ctx.beginPath(); draw(); ctx.stroke(); ctx.restore();
  ctx.beginPath();
}
// The pot rim, mostly hidden under the leaves: dashed.
function pot(ctx, r) {
  ctx.save(); ctx.lineWidth *= 0.6; ctx.setLineDash([r * 0.22, r * 0.16]);
  ctx.beginPath(); ellipse(ctx, 0, 0, r, r); ctx.stroke();
  ctx.restore(); ctx.beginPath();
}

// A chair pushed partway under a table: its centre on the table edge at (x, y),
// facing the table; angle 0 = the chair sits above (outside) the edge.
function chairAt(ctx, x, y, angle) {
  const cw = 18, out = 8, back = 2, r = 2;
  const c = Math.cos(angle), s = Math.sin(angle);
  const P = (u, v) => [x + u * c - v * s, y + u * s + v * c]; // u along the edge, v outward (negative)
  const m = (u, v) => ctx.moveTo(...P(u, v)), l = (u, v) => ctx.lineTo(...P(u, v));
  const q = (cu, cv, u, v) => ctx.quadraticCurveTo(...P(cu, cv), ...P(u, v));
  const h = cw / 2;
  m(-h, 0); l(-h, -out + r); q(-h, -out, -h + r, -out); l(h - r, -out); q(h, -out, h, -out + r); l(h, 0);
  m(-h + 1, -out + back); l(h - 1, -out + back); // chair back
}

// A seat half pushed under a counter, whose edge runs across the middle (y = 0;
// the counter is on the +y side): the half that shows is solid, the half under the counter dashed.
function underCounter(ctx, w, d, shape) {
  ctx.save();
  ctx.beginPath(); ctx.rect(-w, -d, 2 * w, d); ctx.clip();
  ctx.beginPath(); shape(); ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.beginPath(); ctx.rect(-w, 0, 2 * w, d); ctx.clip();
  ctx.lineWidth *= 0.6; ctx.setLineDash([1.5, 1.2]);
  ctx.beginPath(); shape(); ctx.stroke();
  ctx.restore();
  ctx.beginPath();
}

// Draws one piece in local coordinates (already translated/rotated).
export function drawPiece(ctx, kind, w, d) {
  // elevation windows and doors: drawn face on, bottom at the bottom of the piece
  if (kind.startsWith('ew-') || kind.startsWith('ed-')) {
    const shape = kind.startsWith('ew-') ? windowShape(kind.slice(3), w, d) : doorShape(kind.slice(3), w, d);
    const lw = ctx.lineWidth;
    for (const l of shape) {
      ctx.beginPath();
      l.pts.forEach(([x, h], i) => (i ? ctx.lineTo(x - w / 2, d / 2 - h) : ctx.moveTo(x - w / 2, d / 2 - h)));
      ctx.lineWidth = lw * (l.weight === 'medium' ? 1.3 : 0.75);
      ctx.setLineDash(l.dash ? [lw * 4, lw * 3] : []);
      ctx.stroke();
    }
    ctx.setLineDash([]); ctx.lineWidth = lw; ctx.beginPath();
    return;
  }
  if (kind === 'scalebar') {
    // (the Library's picture of it: a bar in quarters with SCALE above)
    const h = 7, t = 'SCALE', tw = measureText(t, h).w + 4, bw = w - tw, y = -2.5;
    ctx.save(); ctx.translate(-w / 2, y + 2.5 - h / 2); strokeText(ctx, t, { h }); ctx.restore();
    for (let k = 0; k < 4; k++) { ctx.beginPath(); ctx.rect(-w / 2 + tw + (bw * k) / 4, y, bw / 4, 5); if (k % 2 === 0) { ctx.save(); ctx.fillStyle = ctx.strokeStyle; ctx.fill(); ctx.restore(); } ctx.stroke(); }
    ctx.beginPath();
    return;
  }
  if (kind === 'north') {
    // a circle with an arrow pointing north, and N
    const r = w / 2;
    ctx.beginPath(); ellipse(ctx, 0, 0, r * 0.8, r * 0.8); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(r * 0.28, r * 0.35); ctx.lineTo(0, r * 0.18); ctx.lineTo(-r * 0.28, r * 0.35); ctx.closePath(); ctx.stroke();
    ctx.save(); ctx.fillStyle = ctx.strokeStyle; ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(0, r * 0.18); ctx.lineTo(-r * 0.28, r * 0.35); ctx.closePath(); ctx.fill(); ctx.restore();
    ctx.save(); ctx.translate(0, -r * 1.05); ctx.rotate(0); ctx.beginPath(); const h = r * 0.42; ctx.translate(-measureText('N', h).w / 2, -h); strokeText(ctx, 'N', { h, bold: true }); ctx.restore();
    ctx.beginPath();
    return;
  }
  const x0 = -w / 2, y0 = -d / 2;
  ctx.beginPath();
  switch (kind) {
    case 'chair':
      rr(ctx, x0, y0, w, d, 2);
      ctx.moveTo(x0, y0 + d * 0.22); ctx.lineTo(x0 + w, y0 + d * 0.22); // back
      break;
    case 'armchair': {
      rr(ctx, x0, y0, w, d, 4);
      const arm = w * 0.18, back = d * 0.25;
      ctx.moveTo(x0 + arm, y0 + d); ctx.lineTo(x0 + arm, y0 + back); ctx.lineTo(x0 + w - arm, y0 + back); ctx.lineTo(x0 + w - arm, y0 + d);
      break;
    }
    case 'sofa': case 'loveseat': {
      rr(ctx, x0, y0, w, d, 4);
      const arm = 8, back = d * 0.28;
      ctx.moveTo(x0 + arm, y0 + d); ctx.lineTo(x0 + arm, y0 + back); ctx.lineTo(x0 + w - arm, y0 + back); ctx.lineTo(x0 + w - arm, y0 + d);
      const seats = kind === 'sofa' ? 3 : 2;
      for (let i = 1; i < seats; i++) { const x = x0 + arm + ((w - 2 * arm) * i) / seats; ctx.moveTo(x, y0 + back); ctx.lineTo(x, y0 + d); }
      break;
    }
    case 'sh-square':
      ctx.rect(x0, y0, w, d);
      break;
    case 'sh-circle': case 'sh-oval':
      ellipse(ctx, 0, 0, w / 2, d / 2);
      break;
    case 'sh-tri': // point at the top (back), flat side along the front
      ctx.moveTo(0, y0); ctx.lineTo(x0 + w, y0 + d); ctx.lineTo(x0, y0 + d); ctx.closePath();
      break;
    case 'coffee': case 'endtable': case 'desk': case 'dresser':
      rr(ctx, x0, y0, w, d, 1.5);
      if (kind === 'dresser') { for (let i = 1; i < 3; i++) { ctx.moveTo(x0 + (w * i) / 3, y0); ctx.lineTo(x0 + (w * i) / 3, y0 + d); } }
      break;
    case 'table': case 'table6': {
      rr(ctx, x0, y0, w, d, 1.5);
      // chairs pushed in partway: only the part outside the table shows (seat + back)
      // (6 seats: the side chairs sit close together near the middle, leaving the ends free for the end place settings)
      const xs = kind === 'table6'
        ? [-1, 1].map((k) => k * Math.min(w * 0.18, w / 2 - 9))
        : ((n) => Array.from({ length: n }, (_, i) => x0 + (w * (i + 0.5)) / n))(Math.max(1, Math.round(w / 24)));
      for (const cx of xs) { chairAt(ctx, cx, y0, 0); chairAt(ctx, cx, y0 + d, Math.PI); }
      if (kind === 'table6') { chairAt(ctx, x0, 0, -Math.PI / 2); chairAt(ctx, x0 + w, 0, Math.PI / 2); }
      break;
    }
    case 'roundtable': {
      ellipse(ctx, 0, 0, w / 2, d / 2);
      const n = 4, r = w / 2 + 6;
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + Math.PI / 4; ellipse(ctx, Math.cos(a) * r, Math.sin(a) * r, 8, 8); }
      break;
    }
    case 'bed': {
      rr(ctx, x0, y0, w, d, 2);
      ctx.moveTo(x0, y0 + d * 0.32); ctx.lineTo(x0 + w, y0 + d * 0.32); // top of the covers
      const pw = w > 50 ? (w - 12) / 2 : w - 8;
      if (w > 50) { rr(ctx, x0 + 4, y0 + 4, pw, 14, 4); rr(ctx, x0 + 8 + pw, y0 + 4, pw, 14, 4); }
      else rr(ctx, x0 + 4, y0 + 4, pw, 14, 4);
      ctx.moveTo(x0, y0 + d * 0.32); ctx.lineTo(x0 + w * 0.35, y0 + d * 0.45); // turned-down corner
      break;
    }
    case 'sink2':
      rr(ctx, x0, y0, w, d, 1.5);
      rr(ctx, x0 + 2, y0 + 4, w / 2 - 3, d - 6, 3); rr(ctx, x0 + w / 2 + 1, y0 + 4, w / 2 - 3, d - 6, 3);
      ellipse(ctx, 0, y0 + 2, 1, 1);
      break;
    case 'sinkcorner': {
      // an L along two walls (the back and left), a bowl in each leg, the faucet in the corner
      const D = Math.min(22, w * 0.55, d * 0.55), c = 6; // leg depth; the inside corner cut at 45 degrees
      ctx.moveTo(x0, y0); ctx.lineTo(x0 + w, y0); ctx.lineTo(x0 + w, y0 + D); ctx.lineTo(x0 + D + c, y0 + D);
      ctx.lineTo(x0 + D, y0 + D + c); ctx.lineTo(x0 + D, y0 + d); ctx.lineTo(x0, y0 + d); ctx.closePath();
      rr(ctx, x0 + D, y0 + 3, w - D - 3, D - 6, 3); // bowl along the back
      rr(ctx, x0 + 3, y0 + D, D - 6, d - D - 3, 3); // bowl along the left
      ellipse(ctx, x0 + D * 0.4, y0 + D * 0.4, 1.5, 1.5); // faucet
      ctx.moveTo(x0 + D * 0.4 + 1.1, y0 + D * 0.4 + 1.1); ctx.lineTo(x0 + D * 0.85, y0 + D * 0.85); // its spout, toward the cut
      break;
    }
    case 'fridge':
      rr(ctx, x0, y0, w, d, 1);
      ctx.moveTo(x0, y0 + d - 3); ctx.lineTo(x0 + w, y0 + d - 3);
      ctx.stroke(); ctx.beginPath(); label(ctx, 'REF', w, d);
      break;
    case 'range':
      rr(ctx, x0, y0, w, d, 1);
      for (const [cx, cy] of [[-0.25, -0.22], [0.25, -0.22], [-0.25, 0.22], [0.25, 0.22]]) ellipse(ctx, cx * w, cy * d, w * 0.14, w * 0.14);
      break;
    case 'dw':
      rr(ctx, x0, y0, w, d, 1);
      ctx.stroke(); ctx.beginPath(); label(ctx, 'DW', w, d);
      break;
    case 'barchair': // seat with a curved back, facing the counter
      underCounter(ctx, w, d, () => {
        rr(ctx, x0, y0, w, d, 3);
        ctx.moveTo(x0 + 1.5, y0 + 3.5); ctx.quadraticCurveTo(0, y0 + 1, x0 + w - 1.5, y0 + 3.5); // back
      });
      break;
    case 'barstool': // round seat
      underCounter(ctx, w, d, () => { ellipse(ctx, 0, 0, w / 2, d / 2); ellipse(ctx, 0, 0, w / 2 - 2, d / 2 - 2); });
      break;
    case 'toilet':
      rr(ctx, x0 + 1, y0, w - 2, d * 0.3, 2);                        // tank
      ellipse(ctx, 0, y0 + d * 0.3 + (d * 0.7) / 2, w / 2 - 1, (d * 0.7) / 2); // bowl
      break;
    case 'lav':
      rr(ctx, x0, y0, w, d, 2);
      ellipse(ctx, 0, 1, w * 0.34, d * 0.3);
      break;
    case 'pedlav': {
      // against the wall: a straight back with short square ends, its front a broad curve; an oval
      // bowl and the faucet behind it
      const k = d * 0.25;
      ctx.moveTo(x0, y0); ctx.lineTo(x0 + w, y0); ctx.lineTo(x0 + w, y0 + k);
      ctx.bezierCurveTo(x0 + w, y0 + d * 0.9, x0 + w * 0.78, y0 + d, 0, y0 + d);
      ctx.bezierCurveTo(x0 + w * 0.22, y0 + d, x0, y0 + d * 0.9, x0, y0 + k); ctx.closePath();
      ellipse(ctx, 0, y0 + d * 0.58, w * 0.32, d * 0.3);
      ellipse(ctx, 0, y0 + d * 0.14, 1.2, 1.2);
      break;
    }
    case 'ovallav':
      // set in a counter: the rim and the bowl inside it, a little toward the front (the faucet is on
      // the counter, not drawn)
      ellipse(ctx, 0, 0, w / 2, d / 2);
      ellipse(ctx, 0, d * 0.06, w / 2 - 2, d / 2 - 2.5);
      break;
    case 'tub':
      rr(ctx, x0, y0, w, d, 3);
      rr(ctx, x0 + 3, y0 + 3, w - 6, d - 6, 10);
      ellipse(ctx, x0 + 8, 0, 1.2, 1.2);
      break;
    case 'shower':
      rr(ctx, x0, y0, w, d, 1);
      ctx.moveTo(x0, y0); ctx.lineTo(x0 + w, y0 + d); ctx.moveTo(x0 + w, y0); ctx.lineTo(x0, y0 + d);
      ellipse(ctx, 0, 0, 2, 2);
      break;
    case 'showerdoor': {
      // alcove shower: walls at the back and both ends; glass along the long front, its door at
      // the right-hand end, hinged at the corner and swinging out (Mirror in place to hinge it left)
      const x1 = x0 + w, y1 = y0 + d, dw = Math.min(24, w * 0.5), g = 1.5;
      rr(ctx, x0, y0, w, d, 1);
      fine(ctx, () => {
        ctx.moveTo(x0, y1 - g); ctx.lineTo(x1 - dw, y1 - g); // fixed glass
        const H = [x1, y1 - g], O = [x1, y1 - g + dw]; // the door, open 90 degrees outward
        ctx.moveTo(...H); ctx.lineTo(...O);
        ctx.moveTo(...O); ctx.arc(H[0], H[1], dw, Math.PI / 2, Math.PI, false);
        ellipse(ctx, x0 + w * 0.3, y0 + d / 2, 2, 2); // drain
      });
      break;
    }
    case 'showerslide': {
      // shower cabin: walls at the back and both ends; two glass panels along the long front on
      // their own tracks, one fixed (right) and one sliding (left) past it, about 20" open between
      const x1 = x0 + w, y1 = y0 + d, g = 1.5, t = 1.2, lap = Math.min(4, w * 0.08);
      rr(ctx, x0, y0, w, d, 1);
      fine(ctx, () => {
        const mid = x0 + w / 2;
        // fixed panel, outer track; sliding panel, inner track, overlapping it a little
        ctx.moveTo(mid - lap, y1 - g); ctx.lineTo(x1, y1 - g);
        ctx.moveTo(x0, y1 - g - t); ctx.lineTo(mid + lap, y1 - g - t);
        // its handle, and which way it slides
        const hx = x0 + 3; ctx.moveTo(hx, y1 - g - t); ctx.lineTo(hx, y1 - g - t - 2.5);
        const ay = y1 - g - t - 5, a0 = x0 + w * 0.12, a1 = x0 + w * 0.34;
        ctx.moveTo(a0, ay); ctx.lineTo(a1, ay); ctx.moveTo(a1 - 2, ay - 1.5); ctx.lineTo(a1, ay); ctx.lineTo(a1 - 2, ay + 1.5);
        // square drain
        const dx = x0 + w * 0.62, dy = y0 + d * 0.62; ctx.rect(dx - 2, dy - 2, 4, 4);
      });
      break;
    }
    case 'showerneo': {
      // neo-angle corner shower: walls at the back and left; glass returns on the other two
      // sides and a short diagonal front across the open corner, all door, swinging out
      const x1 = x0 + w, y1 = y0 + d, r = Math.min(22, w * 0.58, d * 0.58); // 1'10" straight returns off each wall
      const P = [x1, y0 + r], Q = [x0 + r, y1];
      ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); ctx.lineTo(...P); ctx.lineTo(...Q); ctx.lineTo(x0, y1); ctx.closePath();
      const L = Math.hypot(Q[0] - P[0], Q[1] - P[1]), u = [(Q[0] - P[0]) / L, (Q[1] - P[1]) / L], n = [u[1], -u[0]];
      const dw = L, M = [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2];
      const H = [M[0] - (u[0] * dw) / 2, M[1] - (u[1] * dw) / 2], E = [M[0] + (u[0] * dw) / 2, M[1] + (u[1] * dw) / 2];
      fine(ctx, () => {
        const g = 1.5; // glass, just inside the curb
        ctx.moveTo(x1 - g, y0); ctx.lineTo(x1 - g, P[1] - g * 0.4);
        ctx.lineTo(H[0] - n[0] * g, H[1] - n[1] * g);
        ctx.moveTo(E[0] - n[0] * g, E[1] - n[1] * g);
        ctx.lineTo(Q[0] - g * 0.4, y1 - g); ctx.lineTo(x0, y1 - g);
        const O = [H[0] + n[0] * dw, H[1] + n[1] * dw]; // the door, open 90 degrees outward
        ctx.moveTo(H[0] - n[0] * g, H[1] - n[1] * g); ctx.lineTo(...O);
        const a0 = Math.atan2(n[1], n[0]), a1 = Math.atan2(u[1], u[0]);
        ctx.moveTo(...O); ctx.arc(H[0], H[1], dw, a0, a1, false);
        ellipse(ctx, x0 + w * 0.4, y0 + d * 0.4, 2, 2); // drain
      });
      break;
    }
    case 'tree': {
      // canopy of soft lobes; trunk and branching seen from above
      const rnd = seeded(kind, w, d), R = w / 2;
      canopy(ctx, R, d / 2, 12, rnd);
      fine(ctx, () => {
        ellipse(ctx, 0, 0, R * 0.06, R * 0.06);
        for (let i = 0; i < 5; i++) {
          const a = ((i + rnd() * 0.5) / 5) * Math.PI * 2, r1 = R * (0.38 + rnd() * 0.12);
          const B = [Math.cos(a) * r1, Math.sin(a) * r1];
          ctx.moveTo(Math.cos(a) * R * 0.06, Math.sin(a) * R * 0.06); ctx.lineTo(...B);
          for (const k of [-1, 1]) { const b = a + k * (0.25 + rnd() * 0.2), r2 = R * (0.62 + rnd() * 0.1); ctx.moveTo(...B); ctx.lineTo(Math.cos(b) * r2, Math.sin(b) * r2); }
        }
      });
      break;
    }
    case 'ornamental': {
      // a rounder, fuller canopy with blossoms
      const rnd = seeded(kind, w, d), R = w / 2;
      canopy(ctx, R, d / 2, 9, rnd, 0.08, 0.5);
      fine(ctx, () => {
        ellipse(ctx, 0, 0, R * 0.05, R * 0.05);
        for (let i = 1; i <= 16; i++) { // spread evenly (sunflower spiral), each a small five-petal blossom
          const a = i * 2.39996 + rnd() * 0.3, r = R * 0.68 * Math.sqrt(i / 16), x = Math.cos(a) * r, y = Math.sin(a) * r, b = R * 0.035;
          for (let k = 0; k < 5; k++) { const t = a + (k / 5) * Math.PI * 2; ellipse(ctx, x + Math.cos(t) * b, y + Math.sin(t) * b, b * 0.8, b * 0.8); }
        }
      });
      break;
    }
    case 'evergreen': {
      // a spiky star of needles, with branches radiating from the trunk
      const rnd = seeded(kind, w, d), n = 15, rx = w / 2, ry = d / 2, tips = [];
      for (let i = 0; i < 2 * n; i++) tips.push([((i + (rnd() - 0.5) * 0.5) / (2 * n)) * Math.PI * 2, i % 2 ? 0.66 + rnd() * 0.12 : 0.88 + rnd() * 0.12]);
      for (let i = 0; i <= 2 * n; i++) {
        const [a, r] = tips[i % (2 * n)];
        const x = Math.cos(a) * rx * r, y = Math.sin(a) * ry * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      fine(ctx, () => {
        ellipse(ctx, 0, 0, rx * 0.05, rx * 0.05);
        // branches toward every other point, long and short in turn
        for (let i = 0; i < n; i += 1) { const [a, r] = tips[2 * i], L = r * (i % 2 ? 0.55 : 0.78); ctx.moveTo(Math.cos(a) * rx * 0.05, Math.sin(a) * ry * 0.05); ctx.lineTo(Math.cos(a) * rx * L, Math.sin(a) * ry * L); }
      });
      break;
    }
    case 'palm': case 'potpalm': {
      // fronds radiating from the crown (a potted palm sits in a pot)
      const rnd = seeded(kind, w, d), R = w / 2, n = kind === 'palm' ? 8 : 6;
      const r0 = kind === 'palm' ? R * 0.05 : R * 0.12;
      if (kind === 'palm') ellipse(ctx, 0, 0, R * 0.06, R * 0.06); else pot(ctx, R * 0.3);
      fine(ctx, () => {
        for (let i = 0; i < n; i++) {
          const a = ((i + (rnd() - 0.5) * 0.5) / n) * Math.PI * 2;
          frond(ctx, a, r0, (R - r0) * (0.88 + rnd() * 0.12), (rnd() - 0.5) * 0.35, R * 0.17);
        }
      });
      break;
    }
    case 'shrub': {
      const rnd = seeded(kind, w, d), R = w / 2;
      canopy(ctx, R, d / 2, 8, rnd, 0.16, 0.45);
      fine(ctx, () => {
        // an inner ring of foliage and the stems at the centre
        canopy(ctx, R * 0.55, d / 2 * 0.55, 6, rnd, 0.2, 0.4);
        for (let i = 0; i < 5; i++) { const a = ((i + rnd() * 0.5) / 5) * Math.PI * 2; ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * R * 0.22, Math.sin(a) * R * 0.22); }
      });
      break;
    }
    case 'hedge': {
      // lobes all round a long rounded strip
      const rnd = seeded(kind, w, d), hx = w / 2 - d * 0.12, hy = d / 2 * 0.76;
      const step = d * 0.62, pts = [], nrm = [];
      const side = (x0s, y0s, x1s, y1s, nx, ny) => {
        const L = Math.hypot(x1s - x0s, y1s - y0s), m = Math.max(1, Math.round(L / step));
        for (let i = 0; i < m; i++) {
          const t = (i + (rnd() - 0.5) * 0.3) / m, j = 1 - rnd() * 0.12;
          pts.push([(x0s + (x1s - x0s) * t) * (nx ? j : 1), (y0s + (y1s - y0s) * t) * (ny ? j : 1)]); nrm.push([nx, ny]);
        }
      };
      side(-hx, -hy, hx, -hy, 0, -1); side(hx, -hy, hx, hy, 1, 0); side(hx, hy, -hx, hy, 0, 1); side(-hx, hy, -hx, -hy, -1, 0);
      lobes(ctx, pts, nrm, 0.45);
      break;
    }
    case 'grass': {
      // a fountain of fine blades
      const rnd = seeded(kind, w, d), R = w / 2;
      ellipse(ctx, 0, 0, R * 0.08, R * 0.08);
      fine(ctx, () => {
        for (let i = 0; i < 26; i++) {
          const a = ((i + rnd() * 0.6) / 26) * Math.PI * 2, L = R * (0.7 + rnd() * 0.3), sw = (rnd() - 0.5) * 0.5;
          ctx.moveTo(Math.cos(a) * R * 0.08, Math.sin(a) * R * 0.08);
          ctx.quadraticCurveTo(Math.cos(a + sw * 0.5) * L * 0.6, Math.sin(a + sw * 0.5) * L * 0.6, Math.cos(a + sw) * L, Math.sin(a + sw) * L);
        }
      });
      break;
    }
    case 'pot': {
      // a pot with a rosette of pointed leaves
      const rnd = seeded(kind, w, d), R = w / 2;
      pot(ctx, R * 0.55);
      const n = 7, ls = [];
      for (let i = 0; i < n; i++) { const a = ((i + rnd() * 0.4) / n) * Math.PI * 2; ls.push([a, R * (0.75 + rnd() * 0.2)]); }
      for (const [a, L] of ls) leaf(ctx, Math.cos(a) * R * 0.1, Math.sin(a) * R * 0.1, a, L, L * 0.24);
      fine(ctx, () => { for (const [a, L] of ls) { ctx.moveTo(Math.cos(a) * R * 0.1, Math.sin(a) * R * 0.1); ctx.lineTo(Math.cos(a) * (R * 0.1 + L * 0.8), Math.sin(a) * (R * 0.1 + L * 0.8)); } });
      break;
    }
    case 'floorplant': {
      // a pot with broad, overlapping leaves on short stems
      const rnd = seeded(kind, w, d), R = w / 2;
      pot(ctx, R * 0.4);
      const n = 9, ls = [];
      for (let i = 0; i < n; i++) {
        const a = ((i + rnd() * 0.6) / n) * Math.PI * 2, r0 = R * (0.1 + rnd() * 0.25), L = (R - r0) * (0.78 + rnd() * 0.2);
        ls.push([Math.cos(a) * r0, Math.sin(a) * r0, a + (rnd() - 0.5) * 0.5, L]);
      }
      for (const [x, y, a, L] of ls) leaf(ctx, x, y, a, L, L * 0.36);
      fine(ctx, () => { for (const [x, y, a, L] of ls) { ctx.moveTo(0, 0); ctx.lineTo(x, y); ctx.lineTo(x + Math.cos(a) * L * 0.8, y + Math.sin(a) * L * 0.8); } });
      break;
    }
    case 'planter': {
      // a long box with foliage spilling along it
      const rnd = seeded(kind, w, d);
      rr(ctx, x0, y0, w, d, 1); rr(ctx, x0 + 1.5, y0 + 1.5, w - 3, d - 3, 0.5);
      fine(ctx, () => {
        const n = Math.max(2, Math.round(w / 12));
        for (let i = 0; i < n; i++) {
          const cx = x0 + (w * (i + 0.5)) / n, r = Math.min(d * 0.4, w / n * 0.5);
          ctx.save(); ctx.translate(cx, (rnd() - 0.5) * d * 0.1); canopy(ctx, r, r, 6, rnd, 0.15, 0.45); ctx.restore();
        }
      });
      break;
    }
    default:
      rr(ctx, x0, y0, w, d, 1);
  }
  ctx.stroke();
}

const ROUND = new Set(['sh-circle', 'sh-oval', 'barstool', 'roundtable', 'tree', 'ornamental', 'evergreen', 'palm', 'potpalm', 'shrub', 'grass', 'pot', 'floorplant']);
// The piece's outline in world coordinates (for hit-testing and room fills).
export function pieceOutline(el) {
  const c = Math.cos(el.angle || 0), s = Math.sin(el.angle || 0);
  const round = ROUND.has(el.kind);
  const pts = [];
  if (round) {
    for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; pts.push([Math.cos(a) * el.w / 2, Math.sin(a) * el.d / 2]); }
  } else if (el.kind === 'sh-tri') {
    pts.push([0, -el.d / 2], [el.w / 2, el.d / 2], [-el.w / 2, el.d / 2]);
  } else if (el.kind === 'showerneo') {
    // (matches drawPiece: the open corner cut on the diagonal)
    const x0 = -el.w / 2, y0 = -el.d / 2, x1 = el.w / 2, y1 = el.d / 2, r = Math.min(22, el.w * 0.58, el.d * 0.58);
    pts.push([x0, y0], [x1, y0], [x1, y0 + r], [x0 + r, y1], [x0, y1]);
  } else if (el.kind === 'sinkcorner') {
    // (matches drawPiece: an L, its inside corner cut at 45 degrees)
    const x0 = -el.w / 2, y0 = -el.d / 2, x1 = el.w / 2, y1 = el.d / 2, D = Math.min(22, el.w * 0.55, el.d * 0.55), c = 6;
    pts.push([x0, y0], [x1, y0], [x1, y0 + D], [x0 + D + c, y0 + D], [x0 + D, y0 + D + c], [x0 + D, y1], [x0, y1]);
  } else {
    pts.push([-el.w / 2, -el.d / 2], [el.w / 2, -el.d / 2], [el.w / 2, el.d / 2], [-el.w / 2, el.d / 2]);
  }
  return pts.map(([x, y]) => [el.p[0] + x * c - y * s, el.p[1] + x * s + y * c]);
}
