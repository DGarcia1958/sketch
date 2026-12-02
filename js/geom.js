// Geometry helpers. World units are inches; y points down (same as the screen).
// Points are arrays [x, y] or [x, y, pressure].

export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const mul = (a, s) => [a[0] * s, a[1] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
export const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
export const len = (a) => Math.hypot(a[0], a[1]);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const norm = (a) => {
  const l = len(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l] : [0, 0];
};
// Normal on the visual left of a direction (y-down coordinates).
export const leftNormal = (d) => [d[1], -d[0]];
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export function polylineLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

// Closest point on segment ab to p, with parameter t.
export function closestOnSegment(p, a, b) {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  let t = l2 > 1e-12 ? dot(sub(p, a), ab) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const q = add(a, mul(ab, t));
  return { point: q, t, d: dist(p, q) };
}

export function closestOnPolyline(p, pts) {
  let best = { point: pts[0], d: Infinity, seg: 0, t: 0 };
  for (let i = 1; i < pts.length; i++) {
    const c = closestOnSegment(p, pts[i - 1], pts[i]);
    if (c.d < best.d) best = { point: c.point, d: c.d, seg: i - 1, t: c.t };
  }
  if (pts.length === 1) best.d = dist(p, pts[0]);
  return best;
}

// Ramer–Douglas–Peucker simplification. Returns kept indices.
export function rdpIndices(pts, eps) {
  const n = pts.length;
  if (n < 3) return pts.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = 0, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = closestOnSegment(pts[i], pts[s], pts[e]).d;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

export const rdp = (pts, eps) => rdpIndices(pts, eps).map((i) => pts[i]);

// Chaikin corner cutting; keeps endpoints and interpolates pressure if present.
export function chaikin(pts, iterations = 2) {
  let p = pts;
  for (let k = 0; k < iterations; k++) {
    if (p.length < 3) return p;
    const out = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      const q = [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25];
      const r = [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75];
      if (a.length > 2) { q.push(a[2] * 0.75 + b[2] * 0.25); r.push(a[2] * 0.25 + b[2] * 0.75); }
      if (i > 0) out.push(q);
      if (i < p.length - 2) out.push(r);
    }
    out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}

export function isClosed(pts, tol = 0.01) {
  return pts.length > 3 && dist(pts[0], pts[pts.length - 1]) < tol;
}

// Offset a polyline sideways by d (positive = visual left), using mitred vertices.
export function offsetPolyline(pts, d, closed = false) {
  const n = pts.length;
  if (n < 2 || d === 0) return pts.map((p) => [p[0], p[1]]);
  const segN = [];
  for (let i = 0; i < n - 1; i++) segN.push(leftNormal(norm(sub(pts[i + 1], pts[i]))));
  const out = [];
  const last = closed ? n - 1 : n; // closed: last point duplicates first
  for (let i = 0; i < last; i++) {
    let n1, n2;
    if (closed) {
      n1 = segN[(i - 1 + segN.length) % segN.length];
      n2 = segN[i % segN.length];
    } else {
      n1 = segN[Math.max(0, i - 1)];
      n2 = segN[Math.min(segN.length - 1, i)];
    }
    let m = norm(add(n1, n2));
    if (len(m) < 1e-9) m = n2;
    const c = dot(m, n2);
    const scale = Math.min(4.8, 1 / Math.max(c, 0.21)); // keep corners down to ~25°; only hairpins are capped
    out.push(add(pts[i], mul(m, d * scale)));
  }
  if (closed) out.push(out[0]);
  return out;
}

// Signed turning angle (radians) at vertex i.
export function turnAt(pts, i) {
  const a = norm(sub(pts[i], pts[i - 1]));
  const b = norm(sub(pts[i + 1], pts[i]));
  return Math.atan2(cross(a, b), dot(a, b));
}

// Shoelace area (absolute) of a closed polygon.
export function polygonArea(pts) {
  let A = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    A += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(A) / 2;
}
