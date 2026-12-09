// Architectural sketch app — main controller.
import { dist, isClosed, polylineLength, closestOnPolyline, offsetPolyline, add as vAdd, sub as vSub, mul as vMul, norm as vNorm } from './geom.js';
import { interpretStroke, snapPoint, detectArrowhead, DEFAULT_FEEL } from './stroke.js';
import {
  COLORS, RULER, LINE_WEIGHTS, TEXTURES, drawGrid, drawRulers, drawElements, wallBodiesPath, hexToRgba, pathPolyline, drawDim,
  drawTextEl, drawAreaLabel, areaLabel, centroid, centredOrigin,
  setPlanDatum,
} from './render.js';
import {
  wallCenter, wallPieces, openingsByWall, isHighOpening, dimGeom, dimPoints, cumLengths, arcPosition, openingGeom, subPolyline, textCorners, cleanOrphans, hitDistance, pointInPolygon, pointInFill,
  elementBounds, unionBounds, transformElement, translateFn, rotateFn, uprightText, textUpsideDown, elevHook, scaleHook, planRefMatrix, stairGeom, stairSummary,
} from './model.js';
import { computeRoom } from './fill.js';
import { roofGeometry, edgeKind, roofPlanLines, setRoofWalls } from './roof.js';
import { defaultHighEdge, patioDrain, patioLowZ, patioMark, onPatioMark, deckProblem, DECK_CLEARANCE } from './patio.js';
import { WINDOW_STYLES, DOOR_STYLES, mullionAlong } from './estyles.js';
import { elevationPlacements, COMPASS8, compass, projectElevation, DEFAULT_LOOK, mullionFromStroke, windowPaneLines, windowFrameOf, floorFootprint } from './elevation.js';
import { cutFill, cutFillImage } from './cutfill.js';
import { PAPERS, SCALES, WHITE, pageLayout, renderPage, makePdf, makePdfPages, pdfPage, drawPageDecor, lineFactor, VIEW_SCALES, VIEW_TITLE_H, viewBox, viewTitleBox, calloutGeom, calloutHosts, TAG_OFF, withoutNorth } from './export.js';
import { measureText } from './font.js';
import { CATALOG, ELEV_CATALOG, STYLE_OF, LOCKED_SHAPES, findItem, drawPiece, pieceOutline } from './furniture.js';
import { saveDrawing, getDrawing, deleteDrawing, listDrawings, requestPersistence } from './store.js';
import { create3DView, buildScene } from './view3d.js';
import { groundModel, contourZ } from './ground.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#canvas');
const ctx = canvas.getContext('2d');
const stage = $('#stage');
const log = (m) => window.__log?.(m);

const GRID2_COLORS = ['#ffd166', '#6ee7b7', '#f78fb3', '#9ad0ff'];
const WALL_PRESETS = [1, 2, 4, 6, 8, 10, 12];
const MIN_SCALE = 0.05, MAX_SCALE = 40; // CSS px per inch
const PALETTE = [
  { key: 'yellow', room: 'rgba(255,214,102,0.30)', wall: '#ffd166' },
  { key: 'green', room: 'rgba(110,231,183,0.28)', wall: '#6ee7b7' },
  { key: 'pink', room: 'rgba(247,143,179,0.28)', wall: '#f78fb3' },
  { key: 'blue', room: 'rgba(154,208,255,0.30)', wall: '#9ad0ff' },
  { key: 'orange', room: 'rgba(255,160,90,0.30)', wall: '#e8a87c' },
  { key: 'white', room: 'rgba(255,255,255,0.18)', wall: '#ffffff' },
  { key: 'none', room: null, wall: null },
];

// Palette entry for a key: a built-in colour, or a custom one "c:h,s,l,a".
function palEntry(key) {
  if (key && key.startsWith('c:')) {
    const [h, sat, l, a] = key.slice(2).split(',').map(Number);
    return {
      key, room: `hsla(${h},${sat}%,${l}%,${a})`, wall: a < 1 ? `hsla(${h},${sat}%,${l}%,${a})` : `hsl(${h},${sat}%,${l}%)`,
      preview: `hsla(${h},${sat}%,${l}%,${Math.max(a, 0.85)})`,
    };
  }
  const p = PALETTE.find((x) => x.key === key);
  return p ? { ...p, preview: p.room ? p.room.replace(/[\d.]+\)$/, '0.85)') : null } : null;
}

// ---------- preferences (per device) ----------
const prefs = Object.assign({
  tool: 'line', mode: 'straight', style: 'pencil', joints: 'precise',
  weight: 'medium', arrows: 'none', dash: 'solid', wallThick: 6, wallJust: 'center', stairW: 36, stairTread: 10.5, stairMaxRiser: 7.5, stairEnd: 'bottom', stairJust: 'center',
  fillTarget: 'room', fillColor: 'yellow', fillTexture: 'none', fillTexAngle: 0, customColors: [], stretchFree: false, stretchLock: true, stretchShape: 'lasso', stretchAdd: false, rectKind: 'wall', textH: 9, textBold: false, furnItem: 'Chair', lastDoc: null,
  export: { paper: 'tabloid', orient: 'landscape', scale: '1/4', style: 'white', grid: false, title: true },
}, JSON.parse(localStorage.getItem('sketch-prefs') || '{}'));
prefs.feel = Object.assign({}, DEFAULT_FEEL, prefs.feel || {});
const savePrefs = () => localStorage.setItem('sketch-prefs', JSON.stringify(prefs));
if (prefs.textH === 4) prefs.textH = 5; // XS notes are now 5" tall
// (the starting maximum riser is now 7½": a device still on the old 7¾" default moves to it, once)
if (!prefs.stairRiser75) { if (prefs.stairMaxRiser === 7.75) prefs.stairMaxRiser = 7.5; prefs.stairRiser75 = true; }
prefs.mode = 'straight'; // (the old Sketch look is gone: lines are Straight or Curve, prefs.lineKind)
if (prefs.lineKind !== 'curve') prefs.lineKind = 'straight';

// ---------- document ----------
let doc = null;
let undoStack = [], redoStack = [];
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function newDoc(name) {
  return {
    id: uid(), name, created: Date.now(), updated: Date.now(),
    elements: [],
    grid: { spacing: 12, snap: 6 },
    grid2: { on: false, angle: 30, ox: 0, oy: 0, color: GRID2_COLORS[0] },
    view: { scale: 2, ox: RULER + 30, oy: RULER + 30 },
    thumb: null,
    // (a new drawing's main floor sits at the usual 100'-0" datum)
    floors: [{ id: 'f1', name: 'Main floor', level: 1200, height: null }], curFloor: 'f1', floorEls: {},
  };
}

async function openDoc(d) {
  await loadElevationPlans(d);
  ensureFloors(d);
  // roof plates are true levels; one given from the main floor (below it, with the main floor at
  // +100'-0", say) was meant from it
  { const ml = (d.floors.find((f) => !f.roof) || {}).level || 0;
    if (ml >= 120 && d.elements.some((e) => e.type === 'roof' && (e.plate ?? 108) < ml - 120)) d.elements = d.elements.map((e) => (e.type === 'roof' && (e.plate ?? 108) < ml - 120 ? { ...e, plate: (e.plate ?? 108) + ml } : e)); }
  // (roofs traced with a corner tapped twice: the doubled corner kept once)
  if (d.elements.some((e) => e.type === 'roof' && dedupeRoof(e) !== e)) d.elements = d.elements.map((e) => (e.type === 'roof' ? dedupeRoof(e) : e));
  // (a door or window stored twice in exactly one spot, on any floor: kept once)
  { let gone = 0;
    const r = dedupeOpenings(d.elements); d.elements = r.els; gone += r.n;
    for (const k of Object.keys(d.floorEls || {})) { const q = dedupeOpenings(d.floorEls[k]); d.floorEls[k] = q.els; gone += q.n; }
    if (gone) setTimeout(() => { scheduleSave(); toast(`Removed ${gone} duplicate door${gone === 1 ? '' : 's'}/window${gone === 1 ? '' : 's'} (each was stored twice in exactly the same spot)`, 6000); }, 0); }
  doc = d;
  curSheetId = null;
  syncLevelsLabel();
  if (doc.elements.some((e) => e.type === 'opening' && e.kind === 'gap')) { try { doc.elements = splitGapOpenings(doc.elements); } catch (err) { log(`opening split failed: ${err.message}`); } }
  // bring floor fills up to date with how rooms are now joined (no undo step)
  if (doc.elements.some((e) => e.type === 'fill')) { try { doc.elements = refreshFills(doc.elements, doc.elements, true); } catch (err) { log(`fill refresh failed: ${err.message}`); } }
  // XS notes grew from 4" to 5" tall
  if (doc.elements.some((e) => e.type === 'text' && e.h === 4)) doc.elements = doc.elements.map((e) => (e.type === 'text' && e.h === 4 ? { ...e, h: 5 } : e));
  stageAt = null; // measure the drawing area afresh for this drawing
  undoStack = []; redoStack = [];
  selection.clear(); pendingCut = null; hideChooser();
  prefs.lastDoc = doc.id; savePrefs();
  $('#doc-name').textContent = doc.name;
  syncGridPanel();
  updateUndoButtons();
  renderOptions();
  requestRender();
}

// While the app is served from the Mac (the dev server), every save is also copied there, to
// Documents/Sketch App Backups. (Hosted for real, there's no Mac to copy to: nothing happens.)
let backupFailed = false;
function backupToMac(d) {
  if (location.protocol === 'https:') { remindBackup(); return; }
  if (location.protocol !== 'http:' || location.hostname === 'localhost') return; // (not the Mac's own test copies)
  fetch('/__backup', { method: 'POST', headers: { 'X-Doc-Id': encodeURIComponent(d.id), 'X-Doc-Name': encodeURIComponent(d.name || 'Untitled') }, body: JSON.stringify({ app: 'sketch', version: 1, drawings: [{ ...d, thumb: null }] }) })
    .then((r) => { backupFailed = !r.ok; }).catch(() => { backupFailed = true; });
}
// Hosted, drawings live only on the iPad: every few days, a reminder to save a backup copy.
let reminded = false;
function remindBackup() {
  if (reminded) return;
  const last = prefs.lastBackupAt || 0, days = (Date.now() - last) / 864e5;
  if (!last) { prefs.lastBackupAt = Date.now(); savePrefs(); return; } // (counting from first use)
  if (days < 4) return;
  reminded = true;
  toast(`It's been ${Math.floor(days)} days since your last backup: Drawings › Export backup saves a copy to Files.`, 7000);
}
let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 600);
}
async function saveNow() {
  clearTimeout(saveTimer);
  if (!doc) return;
  doc.updated = Date.now();
  doc.thumb = makeThumb(doc);
  try { await saveDrawing(doc); } catch (e) { console.error('Save failed', e); }
  backupToMac(doc);
}

// Room fills follow their walls: re-trace them whenever walls or lines change.
// Re-traces room fills when what encloses them changes (or always, with force).
// Two fills that now cover the same room (say, after a wall was opened up) become
// one: the newer fill (earlier in the list) is kept.
function refreshFills(prev, next, force = false) {
  const geo = (els) => els.filter((e) => e.type === 'wall' || e.type === 'line' || e.type === 'furn' || e.type === 'opening');
  const a = geo(prev), b = geo(next);
  if (!force && a.length === b.length && a.every((e, i) => e === b[i])) return next;
  // Only floors near what changed can have changed: the rest keep their outline (tracing
  // a room is slow, and a plan can have many). A change reaches a floor if it touches
  // the floor's bounds, widened by the largest gap a room tracing bridges (2').
  let near = () => true;
  if (!force) {
    const inA = new Set(a), inB = new Set(b), byId = new Map([...prev, ...next].map((e) => [e.id, e]));
    const changed = [...a.filter((e) => !inB.has(e)), ...b.filter((e) => !inA.has(e))].map((e) => elementBounds(e, byId));
    const cb = unionBounds(changed.filter(Boolean));
    const M = 30;
    near = (f) => {
      if (!cb || !f.pts) return true;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of f.pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
      return !(cb.x1 < x0 - M || cb.x0 > x1 + M || cb.y1 < y0 - M || cb.y0 > y1 + M);
    };
  }
  const traced = next.map((e) => {
    if (e.type !== 'fill' || !near(e)) return e;
    const r = computeRoom(next, e.seed, e.pts && unionBounds([{ x0: Math.min(...e.pts.map((p) => p[0])), y0: Math.min(...e.pts.map((p) => p[1])), x1: Math.max(...e.pts.map((p) => p[0])), y1: Math.max(...e.pts.map((p) => p[1])) }]));
    return r ? { ...e, pts: r.pts, holes: r.holes } : e;
  });
  const kept = [];
  return traced.filter((e) => {
    if (e.type !== 'fill') return true;
    if (kept.some((k) => pointInFill(e.seed, k))) return false; // same room as a fill already kept
    kept.push(e);
    return true;
  });
}

function commit(elements) {
  let next = attachToElevations(doc.elements, cleanOrphans(elements));
  next = refreshFills(doc.elements, next);
  undoStack.push(doc.elements);
  if (undoStack.length > 300) undoStack.shift();
  redoStack = [];
  const before = doc.elements;
  doc.elements = next;
  pruneSelection();
  updateUndoButtons();
  checkDecks(before, next);
  scheduleSave();
  requestRender();
}
// A deck with less than DECK_CLEARANCE between its framing and the ground under it: say so (when a deck changes, or when
// the ground changes so a deck that was clear no longer is).
const decksAndSpots = (els) => els.filter((e) => (e.type === 'patio' && e.kind === 'deck') || e.type === 'spot' || e.type === 'contour');
const groundOfEls = (els) => groundModel(els.filter((e) => e.type === 'spot'), els.filter((e) => e.type === 'contour'));
function checkDecks(before, next) {
  const a = decksAndSpots(before), b = decksAndSpots(next);
  if (!b.some((e) => e.type === 'patio') || (a.length === b.length && a.every((e, i) => e === b[i]))) return;
  const spots = groundOfEls(next);
  const noMark = (e) => { const c = { ...e }; delete c.mark; return JSON.stringify(c); };
  const deckChanged = b.some((e) => e.type === 'patio' && !a.includes(e) && !a.some((x) => x.id === e.id && noMark(x) === noMark(e)));
  const was = deckChanged ? null : deckProblem(a.filter((e) => e.type === 'patio'), groundOfEls(before));
  const now = deckProblem(b.filter((e) => e.type === 'patio'), spots);
  if (now && (deckChanged || !was)) {
    setTimeout(() => alert(`The ground is too close under the deck.\n\n${now.where[0].toUpperCase() + now.where.slice(1)}, the bottom of the deck framing is at ${fmtLevel(now.under + mainLevel())} and the ground is at ${fmtLevel(now.grade + mainLevel())}${spots.length ? '' : ' (with no ground spots or contours, the ground is taken as flat at the main floor)'}: ${now.gap > 0 ? `only ${formatInches(now.gap)} clear` : 'no clearance'}, where it needs ${formatInches(DECK_CLEARANCE)}.\n\nRaise the deck, use a thinner assembly, or lower the ground (spots or contours) near it.`), 0);
  }
}
function undo() {
  if (!undoStack.length) return;
  stretchBox = null; // the box may no longer sit around what it moved
  if (prefs.tool === 'stretch') renderOptions();
  redoStack.push(doc.elements);
  doc.elements = undoStack.pop();
  pruneSelection(); updateUndoButtons(); scheduleSave(); requestRender();
}
function redo() {
  if (!redoStack.length) return;
  stretchBox = null; // the box may no longer sit around what it moved
  if (prefs.tool === 'stretch') renderOptions();
  undoStack.push(doc.elements);
  doc.elements = redoStack.pop();
  pruneSelection(); updateUndoButtons(); scheduleSave(); requestRender();
}
function updateUndoButtons() {
  $('#btn-undo').disabled = !undoStack.length;
  $('#btn-redo').disabled = !redoStack.length;
}
const byIdMap = (els = doc.elements) => new Map(els.map((e) => [e.id, e]));

// ---------- view ----------
let W = 0, H = 0, dpr = 1;
// When the top bar grows or shrinks (e.g. selection options appear), the drawing
// area moves on screen. Shift the view the other way so the drawing stays put
// under the Pencil instead of jumping.
let stageAt = null;
function holdDrawingStill() {
  const r = canvas.getBoundingClientRect();
  if (doc && stageAt && (r.left !== stageAt[0] || r.top !== stageAt[1])) {
    doc.view.ox -= r.left - stageAt[0];
    doc.view.oy -= r.top - stageAt[1];
    requestRender();
  }
  stageAt = [r.left, r.top];
}
function resize() {
  holdDrawingStill();
  dpr = window.devicePixelRatio || 1;
  W = stage.clientWidth; H = stage.clientHeight;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  requestRender();
}
new ResizeObserver(resize).observe(stage);

const toWorld = (sx, sy) => [(sx - doc.view.ox) / doc.view.scale, (sy - doc.view.oy) / doc.view.scale];
const toScreen = (p) => [p[0] * doc.view.scale + doc.view.ox, p[1] * doc.view.scale + doc.view.oy];
function zoomAt(sx, sy, factor) {
  const v = doc.view;
  const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
  const [wx, wy] = toWorld(sx, sy);
  v.scale = s; v.ox = sx - wx * s; v.oy = sy - wy * s;
}

function drawingBounds(els) {
  const byId = byIdMap(els);
  return unionBounds(els.map((e) => elementBounds(e, byId)));
}

function fitView() {
  const b = drawingBounds(doc.elements);
  if (!b) { doc.view = { scale: 2, ox: RULER + 30, oy: RULER + 30 }; requestRender(); scheduleSave(); return; }
  const m = RULER + 40;
  const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min((W - 2 * m) / Math.max(1, b.x1 - b.x0), (H - 2 * m) / Math.max(1, b.y1 - b.y0))));
  doc.view = { scale: s, ox: W / 2 - ((b.x0 + b.x1) / 2) * s, oy: H / 2 - ((b.y0 + b.y1) / 2) * s };
  requestRender(); scheduleSave();
}

// ---------- rendering ----------
let renderQueued = false;
let view3d = null; // (the 3D view, made at the end)
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
  if (view3d) view3d.poke();
}

// How much an on-screen annotation grows or shrinks at zoom s (pixels an inch): 1 at 1/4" = 1'-0"
// (2 px an inch), easing with the square root of the zoom, held between lo and hi.
function zoomEase(s, lo, hi) { return Math.max(lo, Math.min(hi, Math.sqrt(s / 2))); }
function gridList() {
  const g = [{ ox: 0, oy: 0, angle: 0 }];
  if (doc.grid2.on) g.push({ ox: doc.grid2.ox, oy: doc.grid2.oy, angle: (doc.grid2.angle * Math.PI) / 180 });
  return g;
}

function render() {
  if (!doc) return;
  const v = doc.view;
  if (lenEdit) placeLenBox();
  if (rectEdit) placeRectBox();
  if (circEdit) placeCircBox();
  // (Export: the picked sheet's own floor, or the roof plan)
  syncStairs(doc);
  const els = preview || (prefs.tool === 'export' ? sheetElements(curSheet()) : doc.elements);
  // Export preview in White: black lines on white, as it will print
  const exporting = prefs.tool === 'export';
  const savedColors = exporting && prefs.export.style === 'white' ? { ...COLORS } : null;
  if (savedColors) Object.assign(COLORS, WHITE);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, W, H);

  ctx.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.ox, dpr * v.oy);
  // (in Export, the grid shows only if it will print)
  if (exporting ? prefs.export.grid : !doc.grid.hidden) drawGrid(ctx, v, W, H, { ox: 0, oy: 0, angle: 0 }, doc.grid.spacing, { minor: COLORS.gridMinor, major: COLORS.gridMajor });
  if (doc.grid2.on && !exporting) {
    const g2 = doc.grid2;
    drawGrid(ctx, v, W, H, { ox: g2.ox, oy: g2.oy, angle: (g2.angle * Math.PI) / 180 }, doc.grid.spacing,
      { minor: hexToRgba(g2.color, 0.16), major: hexToRgba(g2.color, 0.42) });
  }
  // (Export preview: lines at the weight they will print, for this scale and the Lines choice)
  const pL = exporting ? exportLayout() : null;
  // the other floors, faded underneath (the one below most clearly)
  const otherFloors = !exporting && !prefs.hideOtherFloors && doc.floors && doc.floors.length > 1 && !curFloor().roof;
  const drawOtherFloors = (clip) => {
    const me = curFloor().level || 0;
    for (const f of doc.floors) {
      const fe = f.id !== doc.curFloor && !f.roof && doc.floorEls[f.id];
      if (!fe || !fe.length) continue;
      if (clip && (f.level || 0) >= me) continue; // (only the floors below show through)
      ctx.save();
      if (clip) { ctx.beginPath(); wallBodiesPath(ctx, els); ctx.clip(); }
      ctx.globalAlpha = (f.level || 0) < me ? 0.3 : 0.16;
      drawElements(ctx, fe, { scale: v.scale, style: prefs.style, joints: prefs.joints, overshootPx: prefs.feel.overshootPx, wallWeight: prefs.wallWeight, live: true });
      ctx.restore();
    }
  };
  drawCutFill(exporting);
  if (otherFloors) drawOtherFloors(false);
  const refTop = !!prefs.refOnTop || !!refCopy; // (picking lines to copy: the orange comes to the top)
  if (!exporting && !refTop) drawRefElevations(els);
  setPlanDatum(mainLevel());
  setRoofWalls(planWalls());
  // with a reference underneath, the stucco (and other fills) over it are see-through on screen
  const seeThrough = !exporting && !refTop && prefs.showRefs !== false ? fillsOverRefs(els) : null;
  drawElements(ctx, els, {
    seeThrough,
    stairsAbove: curFloor().roof ? [] : stairsComingUp(doc),
    noMarks: exporting,
    scale: exporting ? 96 / (lineFactor(pL.R, prefs.export.lines) * pL.R) : v.scale, style: prefs.style, joints: prefs.joints, overshootPx: prefs.feel.overshootPx, dimmed: erasing,
    hideSpots: prefs.showSpots === false && !groundPick, hideContours: prefs.showContours === false && !contourMode, contourRevise: contourMode === 'revise',
    hideSlopes: prefs.showSlopes === false,
    // Export preview: dimensions sized as they will print (to the drawing), not to the screen
    // On screen, sizes ease with the zoom around 1/4" = 1'-0" (24 px a foot):
    //   dimensions (text and arrowheads) grow a little zoomed in (up to 1.6×) and shrink a little
    //   zoomed out (text to 85%, arrowheads to 80%);
    //   arrowheads on lines keep their size zoomed in and shrink only to 90% zoomed out.
    annoScale: prefs.tool === 'export' ? 2 : v.scale / zoomEase(v.scale, 0.85, 1.6),
    arrowScale: prefs.tool === 'export' ? undefined : v.scale / zoomEase(v.scale, 0.8, 1.6),
    lineArrowScale: prefs.tool === 'export' ? undefined : v.scale / zoomEase(v.scale, 0.9, 1),
    live: !!preview, // mid-drag: skip the slow whole-plan checks
    erasingKeys,
    roofView: exporting ? sheetRoofView(curSheet()) : curFloor().roof ? 'roofplan' : prefs.tool === 'roof' ? 'full' : prefs.hideRoofOutline ? 'none' : 'outline',
    wallWeight: prefs.wallWeight,
    onEdgesLate: requestRender, // after an edit, door thresholds catch up a moment later
  });
  // the floors below show through this floor's walls too (faded, as underneath)
  if (otherFloors) drawOtherFloors(true);
  if (savedColors) Object.assign(COLORS, savedColors);
  // Reference plans (on screen only, faint): the plan turned to sit above an elevation
  if (!exporting) for (const r of els) {
    if (r.type !== 'planref') continue;
    const pe = planRefEls();
    if (!pe.length) continue;
    ctx.save(); ctx.transform(...planRefMatrix(r)); ctx.globalAlpha = selection.has(r.id) ? 1 : 0.42; // (faint in the background; full strength while picked)
    drawElements(ctx, pe, { scale: v.scale, style: prefs.style, joints: prefs.joints, overshootPx: prefs.feel.overshootPx, wallWeight: prefs.wallWeight, live: true, roofView: 'outline' });
    ctx.restore();
  }
  // a reference elevation on top (thin, so where nothing changed it sits inside the lines; never printed)
  if (!exporting && refTop) drawRefElevations(els, true);
  // drawing contours: the edge of the 3D model's ground, dashed, so the contours can be carried
  // past it (beyond them, the ground there is only guessed)
  if (contourMode && !exporting) {
    if (!contourBox) { try { ensureFloors(doc); const sc = buildScene({ ...siteOf(doc), contours: [], spots: [] }); contourBox = (sc && sc.groundBox) || 'none'; } catch (err) { contourBox = 'none'; } }
    if (contourBox !== 'none') {
      const [a0, b0, a1, b1] = contourBox;
      ctx.save(); ctx.setLineDash([14 / v.scale, 8 / v.scale]); ctx.strokeStyle = 'rgba(147,197,253,0.9)'; ctx.lineWidth = 1.5 / v.scale;
      ctx.strokeRect(a0, b0, a1 - a0, b1 - b0);
      ctx.setLineDash([]); ctx.fillStyle = 'rgba(147,197,253,0.95)'; ctx.font = `${12 / v.scale}px -apple-system, Helvetica, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText('Edge of 3D ground: carry contours past it', a0 + 6 / v.scale, b0 - 4 / v.scale);
      ctx.restore();
    }
  }
  drawSelection(els);
  // a roof's corner that turns inward (while one is dragged there, and for a while after)
  if (roofBad && (roofBad.live || performance.now() < roofBad.until)) {
    ctx.save(); ctx.strokeStyle = '#ff4d4d'; ctx.lineWidth = 3 / v.scale;
    for (const q of roofBad.pts) { ctx.beginPath(); ctx.arc(q[0], q[1], 16 / v.scale, 0, Math.PI * 2); ctx.stroke(); }
    ctx.restore();
  }

  // Note being written
  if (textEdit) {
    const t = { ...textEdit, text: (textEdit.text || '').toUpperCase() || ' ' };
    drawTextEl(ctx, t, COLORS.select);
    const q = textCorners({ ...t, text: t.text.trim() ? t.text : 'M' });
    ctx.save(); ctx.setLineDash([5 / v.scale, 4 / v.scale]); ctx.strokeStyle = 'rgba(255,209,102,0.7)'; ctx.lineWidth = 1 / v.scale;
    pathPolyline(ctx, [...q, q[0]], true); ctx.stroke(); ctx.restore();
  }
  // Furniture about to be placed (follows a hovering Pencil)
  if (prefs.tool === 'furn' && furnHover) {
    const it = findItem(prefs.furnItem);
    if (it) {
      ctx.save(); ctx.translate(furnHover[0], furnHover[1]);
      ctx.globalAlpha = 0.6; ctx.strokeStyle = COLORS.select; ctx.lineWidth = 1.2 / v.scale;
      drawPiece(ctx, it.kind, it.w, it.d); ctx.restore();
    }
  }
  // Roof tool: the roof being traced, and the picked roof's plate line (gable edges dashed)
  if (prefs.tool === 'roof') {
    ctx.save();
    ctx.strokeStyle = COLORS.select; ctx.lineWidth = 2 / v.scale;
    if (roofPts.length) {
      ctx.setLineDash([6 / v.scale, 4 / v.scale]); pathPolyline(ctx, roofPts, false); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = COLORS.select; for (const q of roofPts) { ctx.beginPath(); ctx.arc(q[0], q[1], 4 / v.scale, 0, Math.PI * 2); ctx.fill(); }
    }
    const cur = (preview || doc.elements).find((e) => e.id === roofPick && e.type === 'roof');
    if (cur) {
      const P = cur.pts;
      P.forEach((a, i) => {
        const b = P[(i + 1) % P.length], e = (cur.edges || [])[i] || {};
        ctx.lineWidth = (i === roofEdge ? 6 : 2) / v.scale;
        ctx.setLineDash(e.parapet ? [2 / v.scale, 4 / v.scale] : edgeKind(e) === 'gable' ? [10 / v.scale, 6 / v.scale] : []);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      });
      ctx.setLineDash([]);
      // its corners: handles to drag
      ctx.fillStyle = COLORS.bg; ctx.lineWidth = 2 / v.scale;
      P.forEach((q, i) => { ctx.fillStyle = roofCorner && roofCorner.id === cur.id && roofCorner.idx === i ? COLORS.select : COLORS.bg; ctx.beginPath(); ctx.arc(q[0], q[1], 6 / v.scale, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); });
      // and the middle of each edge: drag it out for a new corner
      if (!roofDrag || !roofDrag.moving) {
        ctx.fillStyle = COLORS.select; ctx.globalAlpha = 0.85;
        P.forEach((a, i) => { const b = P[(i + 1) % P.length]; ctx.beginPath(); ctx.arc((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 3.5 / v.scale, 0, Math.PI * 2); ctx.fill(); });
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
  }
  // Ceiling tool: every ceiling area on this floor, plus the one being traced
  if (prefs.tool === 'ceiling') {
    // (open-to-below areas: tinted while making them, the picked one stronger)
    if (prefs.ceilMake === 'open') for (const a of els) {
      if (a.type !== 'void' || !a.pts || a.pts.length < 3) continue;
      ctx.save(); pathPolyline(ctx, a.pts, true); ctx.fillStyle = a.id === ceilPick ? 'rgba(253,186,116,0.28)' : 'rgba(253,186,116,0.12)'; ctx.fill(); ctx.restore();
    }
    for (const a of els) {
      if (a.type !== 'ceiling' || !a.pts || a.pts.length < 3) continue;
      const on = a.id === ceilPick;
      ctx.save();
      pathPolyline(ctx, a.pts, true);
      ctx.fillStyle = on ? 'rgba(147,197,253,0.24)' : 'rgba(147,197,253,0.12)'; ctx.fill();
      ctx.setLineDash([7 / v.scale, 4 / v.scale]); ctx.strokeStyle = 'rgba(147,197,253,0.95)'; ctx.lineWidth = (on ? 2 : 1.3) / v.scale; ctx.stroke();
      if (on && a.kind === 'sloped') { // its low edge, bold
        const k = a.low || 0, A = a.pts[k % a.pts.length], B = a.pts[(k + 1) % a.pts.length];
        ctx.setLineDash([]); ctx.lineWidth = 4 / v.scale; ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
      }
      let cx = 0, cy = 0; for (const q of a.pts) { cx += q[0]; cy += q[1]; } cx /= a.pts.length; cy /= a.pts.length;
      ctx.setLineDash([]); ctx.fillStyle = 'rgba(191,219,254,1)'; ctx.font = `${12 / v.scale}px -apple-system, Helvetica, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(ceilLabel(a), cx, cy);
      ctx.restore();
    }
    if (ceilPts.length) {
      ctx.save(); ctx.strokeStyle = 'rgba(147,197,253,1)'; ctx.lineWidth = 2 / v.scale; ctx.setLineDash([6 / v.scale, 4 / v.scale]);
      pathPolyline(ctx, ceilPts, false); ctx.stroke();
      ctx.fillStyle = '#fff'; for (const q of ceilPts) { ctx.beginPath(); ctx.arc(q[0], q[1], 4 / v.scale, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
    }
  }
  // Area tool: every area shown, plus the one being traced
  if (prefs.tool === 'area') {
    const sa = selectedArea();
    for (const a of els) {
      if (a.type !== 'area') continue;
      const on = sa && a.id === sa.id;
      ctx.save();
      pathPolyline(ctx, a.pts, true);
      ctx.fillStyle = on ? 'rgba(110,231,183,0.22)' : 'rgba(110,231,183,0.12)'; ctx.fill();
      ctx.setLineDash([7 / v.scale, 4 / v.scale]); ctx.strokeStyle = 'rgba(110,231,183,0.95)'; ctx.lineWidth = (on ? 2 : 1.3) / v.scale; ctx.stroke();
      ctx.restore();
      drawAreaLabel(ctx, a, 11 / v.scale, 'rgba(160,245,210,1)');
      if (on) {
        const r = HANDLE_PX / 2 / v.scale;
        ctx.save(); ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(110,231,183,1)'; ctx.lineWidth = 2 / v.scale;
        for (const q of a.pts) { ctx.beginPath(); ctx.rect(q[0] - r, q[1] - r, 2 * r, 2 * r); ctx.fill(); ctx.stroke(); }
        ctx.restore();
      }
    }
    if (areaPts.length) {
      ctx.save();
      ctx.strokeStyle = 'rgba(110,231,183,0.95)'; ctx.lineWidth = 1.5 / v.scale; ctx.setLineDash([6 / v.scale, 4 / v.scale]);
      pathPolyline(ctx, areaPts, areaPts.length > 2); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(110,231,183,1)';
      for (const q of areaPts) { ctx.beginPath(); ctx.arc(q[0], q[1], 4 / v.scale, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
      if (areaPts.length > 2) drawAreaLabel(ctx, { pts: areaPts, name: '' }, 11 / v.scale, 'rgba(160,245,210,1)');
    }
  }
  // Rectangle being dragged, with its size shown
  if (rectDrag && (rectDrag.a[0] !== rectDrag.b[0] || rectDrag.a[1] !== rectDrag.b[1])) {
    const [a, b] = [rectDrag.a, rectDrag.b];
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.5 / v.scale;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    if (prefs.rectKind === 'wall') {
      // wall body drawn inside the outside faces
      const t = prefs.wallThick;
      ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.lineWidth = t; ctx.lineJoin = 'miter';
      if (x1 - x0 > t && y1 - y0 > t) ctx.strokeRect(x0 + t / 2, y0 + t / 2, x1 - x0 - t, y1 - y0 - t);
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1 / v.scale;
      if (x1 - x0 > 2 * t && y1 - y0 > 2 * t) ctx.strokeRect(x0 + t, y0 + t, x1 - x0 - 2 * t, y1 - y0 - 2 * t);
    }
    ctx.restore();
    const extra = 22 / v.scale;
    if (x1 - x0 > 0.5) drawDim(ctx, { a: [x0, y0], b: [x1, y0], off: extra }, v.scale, COLORS.select);
    if (y1 - y0 > 0.5) drawDim(ctx, { a: [x1, y0], b: [x1, y1], off: extra }, v.scale, COLORS.select);
  }
  // Circle being dragged: its outline, the radius, and its diameter
  if (circDrag && circDrag.r > 0) {
    const { c, r } = circDrag;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.5 / v.scale;
    ctx.beginPath(); ctx.arc(c[0], c[1], r, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = COLORS.select; ctx.beginPath(); ctx.arc(c[0], c[1], 3 / v.scale, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    drawDim(ctx, { a: [c[0] - r, c[1]], b: [c[0] + r, c[1]], off: r + 22 / v.scale }, v.scale, COLORS.select);
  }
  // Oval being dragged: its box, faint, the oval in it, and its sizes
  if (ovalDrag && ovalDrag.a[0] !== ovalDrag.b[0] && ovalDrag.a[1] !== ovalDrag.b[1]) {
    const [a, b] = [ovalDrag.a, ovalDrag.b];
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.3)'; ctx.lineWidth = 1 / v.scale; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.5 / v.scale;
    ctx.beginPath(); ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    const extra = 22 / v.scale;
    drawDim(ctx, { a: [x0, y0], b: [x1, y0], off: extra }, v.scale, COLORS.select);
    drawDim(ctx, { a: [x1, y0], b: [x1, y1], off: extra }, v.scale, COLORS.select);
  }
  // Floor pattern being lined up: where it starts
  if (texPick && texPick.origin) {
    const q = texPick.origin;
    ctx.save(); ctx.fillStyle = COLORS.select; ctx.beginPath(); ctx.arc(q[0], q[1], 5 / v.scale, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  }
  // First trim cut
  if (trimCut) {
    const r2 = 7 / v.scale;
    ctx.save(); ctx.strokeStyle = 'rgba(255,120,120,0.95)'; ctx.lineWidth = 2.5 / v.scale;
    ctx.beginPath();
    ctx.moveTo(trimCut.P[0] - r2, trimCut.P[1] - r2); ctx.lineTo(trimCut.P[0] + r2, trimCut.P[1] + r2);
    ctx.moveTo(trimCut.P[0] + r2, trimCut.P[1] - r2); ctx.lineTo(trimCut.P[0] - r2, trimCut.P[1] + r2);
    ctx.stroke(); ctx.restore();
  }
  // A string being changed: drawn in the pick colour, its points marked (and the segment picked for a note)
  const ed = prefs.tool === 'dim' && dimEdit && doc.elements.find((e) => e.id === dimEdit.id && e.type === 'dim');
  if (ed) {
    drawDim(ctx, ed, v.scale, COLORS.select);
    ctx.fillStyle = COLORS.select;
    for (const p of dimPoints(ed)) { ctx.beginPath(); ctx.arc(p[0], p[1], 4 / v.scale, 0, Math.PI * 2); ctx.fill(); }
    const sg = dimEdit.seg != null && dimSegments(ed).segs[dimEdit.seg];
    if (dimEdit.mode === 'note' && sg) { ctx.save(); ctx.strokeStyle = COLORS.select; ctx.globalAlpha = 0.35; ctx.lineWidth = 8 / v.scale; ctx.beginPath(); ctx.moveTo(...sg.A); ctx.lineTo(...sg.B); ctx.stroke(); ctx.restore(); }
  }
  // Dimension string being picked
  if (dimChain.length) {
    if (dimChain.length > 1) drawDim(ctx, { pts: dimChain, ...dimAxisFor(dimChain, dimMeasure), off: 0 }, v.scale, COLORS.select);
    ctx.fillStyle = COLORS.select;
    for (const p of dimChain) { ctx.beginPath(); ctx.arc(p[0], p[1], 4 / v.scale, 0, Math.PI * 2); ctx.fill(); }
  }
  if (live && prefs.tool === 'dim' && live.pts.length > 1) {
    const a = dimSnap(live.pts[0]), b = live.pts[live.pts.length - 1];
    ctx.setLineDash([6 / v.scale, 4 / v.scale]); ctx.strokeStyle = COLORS.select; ctx.lineWidth = 1.2 / v.scale;
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
  }
  // Live stroke preview
  if (live && prefs.tool !== 'dim' && live.pts.length > 1) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(live.pts[0][0], live.pts[0][1]);
    for (const p of live.pts) ctx.lineTo(p[0], p[1]);
    if (prefs.tool === 'wall' && !live.clean) {
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = prefs.wallThick;
      ctx.stroke();
    }
    ctx.strokeStyle = prefs.tool === 'opening' ? 'rgba(255,140,140,0.95)' : live.clean ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5 / v.scale;
    ctx.stroke();
    // a wall: its body where it will land (on the stroke, or to its left or right)
    if (prefs.tool === 'wall' && live.clean && live.clean.length > 1) {
      const just = live.rev && prefs.wallJust !== 'center' ? (prefs.wallJust === 'left' ? 'right' : 'left') : prefs.wallJust;
      const h = prefs.wallThick / 2, off = just === 'left' ? h : just === 'right' ? -h : 0;
      const c = off ? offsetPolyline(live.clean, off, false) : live.clean;
      ctx.save();
      ctx.beginPath(); ctx.moveTo(c[0][0], c[0][1]);
      for (const p of c) ctx.lineTo(p[0], p[1]);
      ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
      ctx.strokeStyle = 'rgba(255,209,102,0.28)'; ctx.lineWidth = prefs.wallThick; ctx.stroke();
      ctx.restore();
    }
    // what the stroke will become (Straight or Curve)
    if (live.clean && live.clean.length > 1) {
      ctx.beginPath(); ctx.moveTo(live.clean[0][0], live.clean[0][1]);
      for (const p of live.clean) ctx.lineTo(p[0], p[1]);
      ctx.strokeStyle = COLORS.select; ctx.lineWidth = 2 / v.scale; ctx.stroke();
    }
  }
  // Pending first cut of an opening
  if (pendingCut) {
    const w = byIdMap().get(pendingCut.wallId);
    if (w) {
      const g = openingGeom({ s0: pendingCut.s, s1: pendingCut.s + 0.01 }, w);
      const half = w.thick / 2 + 8 / v.scale;
      const p = g.a;
      ctx.strokeStyle = 'rgba(255,120,120,0.95)'; ctx.lineWidth = 2.5 / v.scale; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p[0] + g.n[0] * half, p[1] + g.n[1] * half);
      ctx.lineTo(p[0] - g.n[0] * half, p[1] - g.n[1] * half);
      ctx.stroke();
    }
  }
  // Door waiting for its handing tap
  if (pendingDoor) {
    const w = byIdMap().get(pendingDoor.wallId);
    if (w) {
      const g = openingGeom(pendingDoor, w);
      ctx.strokeStyle = 'rgba(255,209,102,0.55)'; ctx.lineWidth = g.thick + 10 / v.scale; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.moveTo(...g.a); ctx.lineTo(...g.b); ctx.stroke();
      // faint quarter circles on both sides from both jambs
      ctx.setLineDash([5 / v.scale, 4 / v.scale]); ctx.lineWidth = 1 / v.scale; ctx.strokeStyle = 'rgba(255,209,102,0.7)';
      for (const hinge of [g.a, g.b]) for (const sgn of [1, -1]) {
        const c = [hinge[0] + g.n[0] * sgn * g.thick / 2, hinge[1] + g.n[1] * sgn * g.thick / 2];
        const toOther = hinge === g.a ? g.dir : [-g.dir[0], -g.dir[1]];
        const a1 = Math.atan2(toOther[1], toOther[0]), a2 = Math.atan2(g.n[1] * sgn, g.n[0] * sgn);
        let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d <= -Math.PI) d += 2 * Math.PI;
        ctx.beginPath(); ctx.arc(c[0], c[1], g.width, a1, a1 + d, d < 0); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
  }
  // Erase trail
  if (eraseTrail.length > 1) {
    ctx.strokeStyle = 'rgba(255,140,140,0.35)';
    ctx.lineWidth = (ERASE_PX * 2) / v.scale;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(...eraseTrail[0]);
    for (const p of eraseTrail) ctx.lineTo(...p);
    ctx.stroke();
  }
  // Stretch box and the points it will move
  let sbox = null, drawing = null;
  if (prefs.tool === 'stretch') {
    if (drag && drag.kind === 'stretchBox') {
      const shape = stretchShapeOf(drag);
      drawing = drag.lasso ? drag.path : shape;
      const polys = [...(drag.add && stretchBox ? stretchBox.polys : []), ...(shape ? [shape] : [])];
      sbox = polys.length ? makeRegion(polys) : null;
    } else if (stretchBox) sbox = drag && drag.delta ? shiftRegion(stretchBox, drag.delta[0], drag.delta[1]) : stretchBox;
  }
  if (prefs.tool === 'stretch' && (sbox || drawing)) {
    ctx.save();
    ctx.setLineDash([7 / v.scale, 4 / v.scale]);
    ctx.strokeStyle = COLORS.select; ctx.lineWidth = 1.5 / v.scale;
    ctx.fillStyle = 'rgba(255,209,102,0.07)';
    for (const q of sbox ? sbox.polys : []) {
      if (drag && drag.kind === 'stretchBox' && q === sbox.polys[sbox.polys.length - 1] && stretchShapeOf(drag)) continue; // drawn below
      ctx.beginPath(); q.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p))); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    if (drawing && drawing.length > 1) { // the shape being drawn, closing back to its start
      ctx.beginPath(); drawing.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = COLORS.select;
    const r = 3 / v.scale;
    if (sbox) for (const el of els) if (el.type === 'wall' || el.type === 'line') for (const p of el.pts) {
      if (inBox(p, sbox) && (el.pts.length < 40 || el.pts.indexOf(p) % 6 === 0)) { ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.restore();
  }
  // Stretch alignment guides
  if (drag && drag.kind === 'stretch' && drag.guides) {
    ctx.save();
    ctx.setLineDash([4 / v.scale, 4 / v.scale]);
    ctx.strokeStyle = 'rgba(110,231,183,0.95)'; ctx.lineWidth = 1.2 / v.scale;
    for (const [a, b] of drag.guides) {
      const d = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(...d) || 1, ext = 30 / v.scale;
      ctx.beginPath();
      ctx.moveTo(a[0] - d[0] / L * ext, a[1] - d[1] / L * ext); ctx.lineTo(b[0] + d[0] / L * ext, b[1] + d[1] / L * ext);
      ctx.stroke();
    }
    ctx.restore();
  }
  // Marquee
  if (drag && (drag.kind === 'marquee' || drag.kind === 'refPick') && drag.cur) {
    const [a, b] = [drag.start, drag.cur];
    ctx.setLineDash([6 / v.scale, 4 / v.scale]);
    ctx.strokeStyle = COLORS.select; ctx.lineWidth = 1 / v.scale;
    if (drag.path) { // lasso: the loop drawn so far, closed back to where it started
      ctx.beginPath(); drag.path.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.lineTo(b[0], b[1]); ctx.closePath(); ctx.stroke();
    } else ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    ctx.setLineDash([]);
  }
  // Export: the page window over the drawing, everything else dimmed
  if (prefs.tool === 'export') {
    const L = exportLayout(), f = L.frame, R = L.R;
    // the whole sheet, in the drawing's units: paper inches × R
    const px0 = f.x0 - L.win.x * R, py0 = f.y0 - L.win.y * R, pW = L.pw * R, pH = L.ph * R;
    const a = toWorld(0, 0), b = toWorld(W, H);
    ctx.save();
    if (viewPick) {
      // drawing a view's area: the sheets step aside (outlines only), so all of the drawing shows,
      // including any part lying under a sheet; the areas other views show stay outlined
      ctx.setLineDash([10 / v.scale, 6 / v.scale]); ctx.strokeStyle = 'rgba(255,209,102,0.45)'; ctx.lineWidth = 1.2 / v.scale;
      for (const o of sheetsOf()) { const r = sheetRect(exportLayout(o)); ctx.strokeRect(r.x0, r.y0, r.w, r.h); }
      ctx.setLineDash([6 / v.scale, 4 / v.scale]); ctx.strokeStyle = 'rgba(255,209,102,0.6)';
      for (const w of curSheet().views || []) if (w.id !== viewPick.id) ctx.strokeRect(w.src.x0, w.src.y0, w.src.x1 - w.src.x0, w.src.y1 - w.src.y0);
      ctx.restore();
    } else {
    ctx.beginPath(); ctx.rect(a[0], a[1], b[0] - a[0], b[1] - a[1]); ctx.rect(px0, py0, pW, pH);
    ctx.fillStyle = 'rgba(4,14,32,0.6)'; ctx.fill('evenodd');
    // the sheet's margins and title block area, as they will print
    const paper = prefs.export.style !== 'blueprint'; // White and Blue on white print on white paper
    ctx.beginPath(); ctx.rect(px0, py0, pW, pH); ctx.rect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0);
    ctx.fillStyle = paper ? 'rgba(250,250,247,0.96)' : COLORS.bg; ctx.fill('evenodd');
    // (a sheet of views only covers the drawing under it)
    if (viewsOnly(curSheet())) { ctx.fillStyle = prefs.export.style === 'white' ? '#ffffff' : COLORS.bg; ctx.fillRect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0); }
    drawSheetViews(L, els);
    ctx.save();
    ctx.translate(px0, py0); ctx.scale(R, R);
    drawPageDecor(ctx, L, sheetDecor(curSheet()));
    ctx.restore();
    // the other sheets: outlined, with their numbers (tap one to set it up)
    for (const o of sheetsOf()) {
      if (o.id === curSheet().id) continue;
      const OL = exportLayout(o), r = sheetRect(OL);
      ctx.save();
      ctx.setLineDash([10 / v.scale, 6 / v.scale]); ctx.strokeStyle = 'rgba(255,209,102,0.7)'; ctx.lineWidth = 1.5 / v.scale;
      ctx.strokeRect(r.x0, r.y0, r.w, r.h);
      ctx.setLineDash([]);
      ctx.translate(r.x0 + 10 / v.scale, r.y0 + 22 / v.scale); ctx.scale(1 / v.scale, 1 / v.scale);
      ctx.font = '600 15px -apple-system, Helvetica, sans-serif'; ctx.fillStyle = 'rgba(255,209,102,0.95)';
      ctx.fillText(`${o.number || ''} ${o.title || ''}`.trim(), 0, 0);
      ctx.restore();
    }
    ctx.setLineDash([8 / v.scale, 5 / v.scale]); ctx.strokeStyle = COLORS.select; ctx.lineWidth = 2 / v.scale;
    ctx.strokeRect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0);
    ctx.restore();
    }
  }
  // Snap indicator (pen hover or stroke start)
  if (snapMark) {
    const r = 6 / v.scale;
    ctx.strokeStyle = COLORS.select;
    ctx.lineWidth = 1.5 / v.scale;
    ctx.beginPath();
    if (snapMark.kind === 'endpoint') ctx.rect(snapMark.point[0] - r, snapMark.point[1] - r, 2 * r, 2 * r);
    else ctx.arc(snapMark.point[0], snapMark.point[1], r, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawRulers(ctx, v, W, H, doc.grid.spacing);
  drawMoveReadout();
  placeFloatBar();
  if (prefs.tool === 'export') {
    const L = exportLayout(), q = toScreen([L.frame.x0 - L.win.x * L.R, L.frame.y0 - L.win.y * L.R]);
    const S = curSheet();
    const t = `${S.number || ''} · ${PAPERS[S.paper].name} ${S.orient} · ${S.scale === 'fit' ? `fitted (about 1" = ${formatInches(L.R)})` : SCALES[S.scale].label}`;
    ctx.save(); ctx.font = '600 13px -apple-system, Helvetica, sans-serif'; ctx.textBaseline = 'bottom';
    const x = Math.max(RULER + 6, q[0]), y = Math.max(RULER + 20, q[1] - 6);
    ctx.lineWidth = 4; ctx.strokeStyle = COLORS.bg; ctx.strokeText(t, x, y); ctx.fillStyle = COLORS.select; ctx.fillText(t, x, y);
    ctx.restore();
  }
  const ftPx = 12 * v.scale;
  $('#scale-readout').textContent = ftPx >= 1 ? `1' = ${ftPx.toFixed(ftPx < 10 ? 1 : 0)} px` : `10' = ${(ftPx * 10).toFixed(1)} px`;
}

// Cut and fill (Levels › Show cut/fill): the revised ground less the existing, tinted under the
// drawing (red cut, blue fill), with the totals; it follows the contours as they're revised.
let cutFillImg = null;
function drawCutFill(exporting) {
  const ro = $('#cutfill-readout');
  const cf = prefs.showCutFill && !exporting ? cutFillNow() : null;
  if (!cf) { ro.hidden = true; return; }
  if (!cutFillImg || cutFillImg.cf !== cf) cutFillImg = { cf, img: cutFillImage(cf) };
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(cutFillImg.img, cf.X0, cf.Y0, cf.nx * cf.cell, cf.ny * cf.cell);
  ctx.restore();
  const f1 = (n) => (n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString()), net = cf.cut - cf.fill;
  ro.innerHTML = `<span class="cut">Cut ${f1(cf.cut)} CY</span> · <span class="fill">Fill ${f1(cf.fill)} CY</span> · Net ${Math.abs(net) < 0.05 ? 'balanced' : `${f1(Math.abs(net))} CY ${net > 0 ? 'to haul off' : 'to bring in'}`}`;
  ro.hidden = false;
}
function cutFillNow() {
  if (!doc) return null;
  ensureFloors(doc);
  const site = siteOf(doc), lowLv = Math.min(...site.floors.map((f) => f.level || 0));
  let fps = null; // (the building's footprint: worked out only when the cut and fill are)
  const inside = (p) => (fps || (fps = site.floors.filter((f) => (f.level || 0) <= lowLv + 1).map((f) => floorFootprint(f.elements)).filter(Boolean))).some((fp) => fp.contains(p));
  const key = site.floors.map((f) => f.elements.filter((e) => e.type === 'wall').length).join(); // (refreshed as walls come and go)
  try { return cutFill(site.spots, site.contours, inside, key); } catch (err) { console.error(err); return null; }
}
function drawSelection(els) {
  if (!selection.size) return;
  const s = doc.view.scale;
  const byId = byIdMap(els);
  const ops = openingsByWall(els);
  const fillTool = prefs.tool === 'fill';
  // Highlights are drawn solid on their own layer, then laid down translucent,
  // so overlapping bands at a joint don't build up into blobs.
  const hl = getHighlightLayer();
  const H2 = hl.getContext('2d');
  H2.setTransform(1, 0, 0, 1, 0, 0); H2.clearRect(0, 0, hl.width, hl.height);
  H2.setTransform(ctx.getTransform());
  H2.lineCap = 'butt'; H2.lineJoin = 'round';
  H2.strokeStyle = H2.fillStyle = 'rgb(255,209,102)';
  for (const id of selection) {
    const el = byId.get(id);
    if (!el) continue;
    if (el.type === 'wall') {
      for (const piece of wallPieces(el, ops.get(el.id))) {
        if (fillTool) {
          // In the Fill tool: a light outline along both faces, so the colour shows.
          H2.lineWidth = 1.5 / s; H2.setLineDash([6 / s, 4 / s]);
          for (const k of [1, -1]) { pathPolyline(H2, offsetPolyline(piece.pts, (k * el.thick) / 2, piece.closed), piece.closed); H2.stroke(); }
          H2.setLineDash([]);
        } else {
          pathPolyline(H2, piece.pts, piece.closed);
          H2.lineWidth = el.thick + 8 / s; H2.stroke();
        }
      }
    } else if (el.type === 'line' || el.type === 'contour') {
      pathPolyline(H2, el.pts, false);
      H2.lineCap = 'round'; H2.lineWidth = ((LINE_WEIGHTS[el.weight] || 2) + 8) / s; H2.stroke(); H2.lineCap = 'butt';
    } else if (el.type === 'text' || el.type === 'furn' || el.type === 'area' || el.type === 'stair' || el.type === 'void') {
      const q = el.type === 'text' ? textCorners(el) : el.type === 'area' ? areaNoteBox(el, 2) : el.type === 'stair' ? stairGeom(el).outline : el.type === 'void' ? el.pts : pieceOutline(el);
      pathPolyline(H2, [...q, q[0]], true); H2.lineWidth = 6 / s; H2.stroke();
    } else if (el.type === 'spot' || el.type === 'flmark') {
      // a ground spot (or level marker): a ring round its crosshair, and the spot's GR note boxed
      H2.beginPath(); H2.arc(el.p[0], el.p[1], Math.max(6, 10 / s), 0, Math.PI * 2); H2.lineWidth = 6 / s; H2.stroke();
      if (el.type === 'spot') { H2.lineWidth = 4 / s; H2.strokeRect(el.p[0] + 5, el.p[1] - 13, 44, 10); }
    } else if (el.type === 'dim') {
      const g = dimGeom(el);
      H2.beginPath(); H2.moveTo(...g.p1); H2.lineTo(...g.p2);
      H2.lineWidth = 10 / s; H2.stroke();
    } else if (el.type === 'opening') {
      const w = byId.get(el.wallId);
      if (!w) continue;
      const g = openingGeom(el, w);
      H2.beginPath(); H2.moveTo(...g.a); H2.lineTo(...g.b);
      H2.lineWidth = g.thick + 10 / s; H2.stroke();
    } else if (el.type === 'elev') {
      H2.lineCap = 'round'; H2.lineWidth = 7 / s;
      // (a wall picked on it: just that wall's tops and corners)
      const wid = elevWallPick && elevWallPick.elevId === el.id ? elevWallPick.wallId : null;
      const oid = elevOpPick && elevOpPick.elevId === el.id ? elevOpPick.opId : null;
      for (const l of elevView(el).lines) {
        if (wid && !(l.key.startsWith(`R:${wid}`) || l.key.startsWith(`C:${wid}`) || l.key.includes(`|${wid}`))) continue;
        if (oid && !(l.key.startsWith(`W:${oid}:`) || l.key.startsWith(`D:${oid}:`))) continue;
        pathPolyline(H2, l.pts, false); H2.stroke();
      }
      H2.lineCap = 'butt';
    } else if (el.type === 'fill') {
      H2.beginPath();
      for (const ring of [el.pts, ...(el.holes || [])]) { H2.moveTo(...ring[0]); for (const p of ring) H2.lineTo(...p); H2.closePath(); }
      H2.setLineDash([8 / s, 5 / s]); H2.lineWidth = 2 / s; H2.stroke(); H2.setLineDash([]);
    }
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = fillTool ? 0.95 : 0.45;
  ctx.drawImage(hl, 0, 0);
  ctx.restore();
  // Rotate handle (Select tool)
  const rh = rotateHandle(els);
  if (rh) {
    ctx.save();
    ctx.strokeStyle = COLORS.select; ctx.lineWidth = 1.5 / s;
    ctx.setLineDash([4 / s, 3 / s]);
    ctx.beginPath(); ctx.moveTo(rh.top[0], rh.top[1]); ctx.lineTo(rh.p[0], rh.p[1]); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(rh.p[0], rh.p[1], 9 / s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // curved-arrow glyph
    ctx.beginPath(); ctx.arc(rh.p[0], rh.p[1], 4.5 / s, -Math.PI * 0.9, Math.PI * 0.5); ctx.stroke();
    if (drag && drag.kind === 'rotate' && drag.deg != null) {
      ctx.translate(rh.p[0], rh.p[1]); ctx.scale(1 / s, 1 / s);
      ctx.font = '600 13px -apple-system, Helvetica, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      const t = `${drag.deg > 0 ? '+' : ''}${Math.round(drag.deg * 10) / 10}°`;
      ctx.lineWidth = 4; ctx.strokeStyle = COLORS.bg; ctx.strokeText(t, 0, -14); ctx.fillStyle = COLORS.select; ctx.fillText(t, 0, -14);
    }
    ctx.restore();
  }
  // Vertex handles (Select tool only)
  ctx.save();
  const r = HANDLE_PX / 2 / s;
  for (const h of prefs.tool === 'select' ? selectionHandles(els) : []) {
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = COLORS.select; ctx.lineWidth = 2 / s;
    // (the middle of a level's edge, where a corner can be pulled out: a small round one)
    if (h.ins != null) { ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.arc(h.p[0], h.p[1], r * 0.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.globalAlpha = 1; continue; }
    ctx.beginPath(); ctx.rect(h.p[0] - r, h.p[1] - r, 2 * r, 2 * r); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}
let highlightCanvas = null;
function getHighlightLayer() {
  if (!highlightCanvas) highlightCanvas = document.createElement('canvas');
  if (highlightCanvas.width !== canvas.width || highlightCanvas.height !== canvas.height) {
    highlightCanvas.width = canvas.width; highlightCanvas.height = canvas.height;
  }
  return highlightCanvas;
}

function makeThumb(d) {
  const tw = 300, th = 200;
  const c = document.createElement('canvas');
  c.width = tw; c.height = th;
  const g = c.getContext('2d');
  g.fillStyle = COLORS.bg; g.fillRect(0, 0, tw, th);
  const b = drawingBounds(d.elements);
  if (!b) return c.toDataURL('image/jpeg', 0.7);
  const s = Math.min((tw - 24) / Math.max(1, b.x1 - b.x0), (th - 24) / Math.max(1, b.y1 - b.y0));
  const view = { scale: s, ox: tw / 2 - ((b.x0 + b.x1) / 2) * s, oy: th / 2 - ((b.y0 + b.y1) / 2) * s };
  g.setTransform(s, 0, 0, s, view.ox, view.oy);
  if (!d.grid.hidden) drawGrid(g, view, tw, th, { ox: 0, oy: 0, angle: 0 }, d.grid.spacing, { minor: COLORS.gridMinor, major: COLORS.gridMajor });
  drawElements(g, d.elements, { scale: s, style: 'cad', joints: 'precise' });
  return c.toDataURL('image/jpeg', 0.7);
}

// ---------- toast ----------
let toastTimer = null;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  // (an instruction — Tap…, Draw…, Drag… — shows in the accent yellow, as in the bar)
  t.classList.toggle('do', /^(now\s+)?(tap|draw|drag|pick|choose|trace|hold|press|put|move|type|enter|select)\b/i.test(msg));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------- input state ----------
const touches = new Map();     // finger pointers
let gesture = null;            // pan/pinch state
let tapInfo = null;            // multi-finger tap detection (undo/redo)
let live = null;               // stroke in progress {pts}
let penId = null;
// Palm rejection: a hand resting on the screen to steady the Pencil isn't a pan.
// Touches that are down when the Pencil touches, or that land while it's drawing or
// just after, are the palm: ignored until lifted (and a pan they started is undone).
const palm = new Set();
let penUpAt = -1e9;
let touchView = null;          // the view when the current touch gesture began
let palmHand = false;          // a palm is on the screen: every touch with it is palm too
// Contact width (px) from which a touch is a palm. Measured on the iPad: fingertips 63
// (84 for some), the side of the hand 84-125, often several contacts at once.
const PALM_W = 100;
// Turn every current touch into palm, undoing any pan or zoom they made.
function rejectTouches() {
  if (touches.size && touchView) { Object.assign(doc.view, touchView); requestRender(); }
  for (const id of touches.keys()) palm.add(id);
  touches.clear(); gesture = null; tapInfo = null; touchView = null;
}
let erasing = new Set();
let erasingKeys = new Set(); // live elevation lines under the eraser: "elevId|key"
let eraseTrail = [];
let snapMark = null;
let g2Drag = null;
let positioningGrid2 = false;
let spaceDown = false;
let mousePan = null;
let drag = null;               // select-tool drag
let viewPick = null;           // Export: drawing a box around the area a view shows ({ id } to redo a view's area)
let curViewId = null;          // Export: the view being set up
let moveReadout = null;        // { d: [dx, dy], at: [sx, sy] } while something is being moved
let preview = null;            // elements shown while dragging (not yet committed)
let pendingCut = null;         // first cut of an opening { wallId, s }
let tapStart = null;           // for fill-tool taps
let pendingDoor = null;        // door waiting for its handing tap { wallId, s0, s1, id? }
let stretchBox = null;         // Stretch tool: { x0, y0, x1, y1 } in world inches
let freeHeld = false;          // Q held down on a keyboard: snapping and sticky holds are off
let elevPick = false;          // Select tool: waiting for the wall the elevations are square to
let elevFresh = null;          // every side has an elevation: { all (placements), H } while a side to make afresh is picked
let matchPick = null;          // Match: waiting for a tap on a fill (its color) or a line (its weight): { what, use }
let texPick = null;            // Fill tool: lining up a floor's pattern { id, origin } (origin once the first point is tapped)
let dimMeasure = 'auto';      // Dimension tool: how the string being picked measures: 'auto', 'straight', 'u' or 'v' (see dimFrame)
let dimEdit = null;          // an existing string being changed: { id, mode: 'add' | 'note', seg? (the segment picked for its note) }
let dimLast = null;           // and the dimension just made or slid (its measuring is offered in the bar)
let dimChain = [];             // Dimension tool: points tapped so far for a dimension string
let stairDrag = null;          // Stair tool: { a: where it was tapped, el: the stair as dragged so far }
let rectDrag = null;           // Rectangle tool: { a, b } corners while dragging
let circDrag = null;           // Circle (Line tool): { c, r } centre and radius while dragging
let ovalDrag = null;           // Oval (Line tool): { a, b } corners of its box while dragging
let trimCut = null;            // Trim tool: first cut { id, P (world point) }
const selection = new Set();
const ERASE_PX = 12;
const HANDLE_PX = 14;

function capture(e) {
  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic or already-ended pointer */ }
}

function localXY(e) {
  const r = canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

// Snapping a drawn line's points to fixed grid positions (and rounding its length) only
// at normal zoom. Zoomed in (a snap step over ~30 px on screen) points land where you put
// them; lines still lock to grid directions and snap to existing corners and lines.
function drawSnapInc() {
  const inc = doc.grid.snap || 0;
  return inc && inc * doc.view.scale <= 30 ? inc : 0;
}
// Where two walls' ends meet at a corner but their centrelines stop short of (or run past)
// each other (e.g. drawn as two strokes), the true joint is where the centrelines cross.
// Returns [{ w, atStart, X }] for each end that should be there.
function cornerMeets(walls) {
  const ends = [];
  for (const w of walls) {
    if (w.curve || !w.pts || w.pts.length < 2 || isClosed(w.pts)) continue;
    const c = wallCenter(w), n = c.length;
    ends.push({ w, atStart: true, E: c[0], d: vNorm(vSub(c[0], c[1])) });
    ends.push({ w, atStart: false, E: c[n - 1], d: vNorm(vSub(c[n - 1], c[n - 2])) });
  }
  const out = [];
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
    const a = ends[i], b = ends[j];
    if (a.w === b.w) continue;
    const reach = Math.max(a.w.thick, b.w.thick) * 0.75;
    if (dist(a.E, b.E) > reach) continue;
    const den = a.d[0] * b.d[1] - a.d[1] * b.d[0];
    if (Math.abs(den) < 0.3) continue; // in line or nearly: not a corner
    const w0 = vSub(b.E, a.E), t = (w0[0] * b.d[1] - w0[1] * b.d[0]) / den;
    const X = vAdd(a.E, vMul(a.d, t));
    if (dist(X, a.E) < 0.01 && dist(X, b.E) < 0.01) continue; // already meet
    if (dist(X, a.E) > a.w.thick || dist(X, b.E) > b.w.thick) continue;
    out.push({ w: a.w, atStart: a.atStart, X }, { w: b.w, atStart: b.atStart, X });
  }
  return out;
}
// Centrelines with corner ends moved to where they truly meet (for snapping).
function metCenters(walls) {
  const m = new Map();
  for (const { w, atStart, X } of cornerMeets(walls)) {
    const c = m.get(w) || wallCenter(w).map((p) => [p[0], p[1]]);
    c[atStart ? 0 : c.length - 1] = X; m.set(w, c);
  }
  return m;
}
// Move the stored ends of walls (by id) so their corners meet on the centrelines.
function meetCornersIn(list, ids) {
  const meets = cornerMeets(list.filter((x) => x.type === 'wall'));
  const moved = new Map();
  for (let i = 0; i + 1 < meets.length; i += 2) {
    const pair = [meets[i], meets[i + 1]];
    if (!pair.some((m) => ids.has(m.w.id))) continue; // only joints that involve a wall just drawn
    for (const { w, atStart, X } of pair) {
      const key = `${w.id}|${atStart}`;
      if (moved.has(key)) continue; // (an end meets one corner only)
      moved.set(key, true);
      const c = wallCenter(w), E = atStart ? c[0] : c[c.length - 1], dv = vSub(X, E);
      const pts = (moved.get(w.id) || w.pts).map((p) => [p[0], p[1]]);
      const k = atStart ? 0 : pts.length - 1;
      pts[k] = [pts[k][0] + dv[0], pts[k][1] + dv[1]];
      moved.set(w.id, pts);
    }
  }
  return moved.size ? list.map((x) => (moved.has(x.id) ? { ...x, pts: moved.get(x.id) } : x)) : list;
}
function buildSnapCtx(excludeIds = null, tool = prefs.tool) {
  const els = doc.elements.filter((e) => !excludeIds || !excludeIds.has(e.id));
  const endpoints = [];
  // Drawing a centred wall: other walls' ends and corners are taken at their centrelines, so the
  // new wall's centreline meets theirs (walls are kept by a face, but join through the middle).
  const centreDraw = tool === 'wall' && prefs.wallJust === 'center';
  const met = tool === 'wall' ? metCenters(els.filter((e) => e.type === 'wall')) : new Map();
  const centerOf = (w) => met.get(w) || wallCenter(w);
  const ptsOf = (el) => (centreDraw && el.type === 'wall' && (el.just !== 'center' || met.has(el)) ? centerOf(el) : el.pts);
  for (const el0 of els) {
    if (el0.type !== 'line' && el0.type !== 'wall') continue;
    if (tool === 'line' && el0.type === 'wall' && !excludeIds) continue;
    const el = { ...el0, pts: ptsOf(el0) };
    if (el.sketch || isClosed(el.pts)) {
      if (!isClosed(el.pts)) endpoints.push(el.pts[0], el.pts[el.pts.length - 1]);
      else if (!el.sketch) endpoints.push(...el.pts);
    } else {
      endpoints.push(...el.pts); // straight-mode vertices are few and useful
    }
  }
  // Nodes: the middle of each straight run, and where lines (or walls) cross.
  // (A stroke's end only takes one if that keeps it on its grid direction.)
  const runs = els.filter((e) => (e.type === 'line' || e.type === 'wall') && !e.sketch && !e.curve && e.pts && e.pts.length >= 2 && !(tool === 'line' && e.type === 'wall' && !excludeIds));
  const midpoints = [];
  for (const e of runs) for (let i = 1; i < e.pts.length; i++) midpoints.push([(e.pts[i - 1][0] + e.pts[i][0]) / 2, (e.pts[i - 1][1] + e.pts[i][1]) / 2]);
  const crossings = [];
  if (runs.length < 400) {
    const segsOf = (e) => { const out = []; for (let i = 1; i < e.pts.length; i++) out.push([e.pts[i - 1], e.pts[i]]); return out; };
    const box = (e) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of e.pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); } return [x0, y0, x1, y1]; };
    const boxes = runs.map(box), segs = runs.map(segsOf);
    for (let a = 0; a < runs.length; a++) for (let b = a + 1; b < runs.length; b++) {
      const A = boxes[a], B = boxes[b];
      if (A[0] > B[2] || B[0] > A[2] || A[1] > B[3] || B[1] > A[3]) continue;
      for (const [p1, p2] of segs[a]) for (const [q1, q2] of segs[b]) {
        const r = [p2[0] - p1[0], p2[1] - p1[1]], t2 = [q2[0] - q1[0], q2[1] - q1[1]], den = r[0] * t2[1] - r[1] * t2[0];
        if (Math.abs(den) < 1e-9) continue;
        const w = [q1[0] - p1[0], q1[1] - p1[1]], t = (w[0] * t2[1] - w[1] * t2[0]) / den, u = (w[0] * r[1] - w[1] * r[0]) / den;
        if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) crossings.push([p1[0] + r[0] * t, p1[1] + r[1] * t]);
      }
    }
  }
  // Which way each open end points (for carrying a new stroke straight on from it).
  const endDirs = new Map();
  for (const el of els) {
    if ((el.type !== 'line' && el.type !== 'wall') || isClosed(el.pts) || el.pts.length < 2) continue;
    endDirs.set(el.pts[0], endDirection(el.pts, true));
    endDirs.set(el.pts[el.pts.length - 1], endDirection(el.pts, false));
    const c = ptsOf(el);
    if (c !== el.pts) { endDirs.set(c[0], endDirection(c, true)); endDirs.set(c[c.length - 1], endDirection(c, false)); }
  }
  // Lines snap to what you see of walls: their corners and faces (not centrelines).
  // A wall drawn by a face snaps to walls' face corners too (inside and outside, ends, where they meet).
  let lineExtras = {};
  const faceDraw = tool === 'wall' && !centreDraw && !excludeIds;
  if ((tool === 'line' || faceDraw) && !excludeIds) {
    const t = dimTargets();
    const faces = t.edges.filter((e) => !els.some((l) => l.type === 'line' && l.pts === e));
    // a line leaving a wall-end corner carries on in the wall's direction
    for (const w of els) {
      if (w.type !== 'wall' || isClosed(w.pts)) continue;
      const c = idealCenter(w);
      for (const atStart of [true, false]) {
        const E = atStart ? c[0] : c[c.length - 1], d = endDirection(c, atStart);
        for (const q of t.corners) if (dist(q, E) <= w.thick / 2 + 0.05 && Math.abs((q[0] - E[0]) * d[0] + (q[1] - E[1]) * d[1]) < 0.05) endDirs.set(q, d);
      }
    }
    if (faceDraw) { endpoints.push(...t.corners); lineExtras = { faceDraw: true, faces }; } // (a face meets faces and face corners, not centrelines)
    else lineExtras = { faceCorners: t.corners, faces };
  }
  return {
    ...lineExtras,
    endDirs,
    scale: doc.view.scale,
    snapInc: drawSnapInc(),
    grids: gridList(),
    walls: els.filter((e) => e.type === 'wall').map((w) => ({
      center: centerOf(w), thick: w.thick,
      ends: isClosed(w.pts) ? null : [w.pts[0], w.pts[w.pts.length - 1]],
    })),
    lines: [...els.filter((e) => e.type === 'line').map((l) => l.pts), ...els.filter((e) => e.type === 'elev' && !(e.ref && prefs.showRefs === false)).flatMap((e) => elevView(e).lines.map((l) => l.pts))],
    midpoints,
    endpoints: [...endpoints, ...crossings, ...els.filter((e) => e.type === 'elev' && !(e.ref && prefs.showRefs === false)).flatMap((e) => elevView(e).lines.flatMap((l) => (isClosed(l.pts) ? l.pts : [l.pts[0], l.pts[l.pts.length - 1]])))],
    tool,
    feel: prefs.feel,
  };
}
let snapCtxCache = null;

// Outward direction at one end of a polyline, measured over the last foot or so.
function endDirection(pts, atStart) {
  const n = pts.length;
  const E = atStart ? pts[0] : pts[n - 1];
  let k = atStart ? 1 : n - 2;
  while (k > 0 && k < n - 1 && dist(E, pts[k]) < 12) k += atStart ? 1 : -1;
  const v = [E[0] - pts[k][0], E[1] - pts[k][1]], L = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / L, v[1] / L];
}

// A new stroke that starts (or ends) at the end of a matching wall/line and
// carries on in roughly the same direction becomes part of that element.
function mergeContinuation(el, els) {
  if (isClosed(el.pts)) return null;
  const same = (x) => x.type === el.type && x.id !== el.id && !isClosed(x.pts) && (el.type === 'wall'
    ? x.thick === el.thick && x.just === 'center' && el.just === 'center'
    : x.weight === el.weight && (x.dash || 'solid') === (el.dash || 'solid'));
  const cos35 = Math.cos((35 * Math.PI) / 180);
  for (const x of els) {
    if (!same(x)) continue;
    for (const xAtEnd of [true, false]) {
      const XE = xAtEnd ? x.pts[x.pts.length - 1] : x.pts[0];
      for (const elAtStart of [true, false]) {
        const EE = elAtStart ? el.pts[0] : el.pts[el.pts.length - 1];
        if (dist(XE, EE) > 0.5) continue;
        if (el.type === 'line' && (xAtEnd ? x.arrowEnd : x.arrowStart)) continue;
        const dOut = endDirection(x.pts, !xAtEnd);            // leaving x at the joint
        const dIn = endDirection(el.pts, elAtStart).map((v) => -v); // entering el from the joint
        if (dOut[0] * dIn[0] + dOut[1] * dIn[1] < cos35) continue;
        // el, oriented to run away from the joint
        const run = elAtStart ? el.pts : el.pts.slice().reverse();
        let pts, shift = 0;
        if (xAtEnd) pts = [...x.pts, ...run.slice(1)];
        else {
          const back = run.slice().reverse();
          pts = [...back.slice(0, -1), ...x.pts];
          shift = polylineLength(back); // openings on x move along by the added length
        }
        const merged = { ...x, pts, sketch: x.sketch || el.sketch };
        delete merged.skel;
        if (x.skel && el.skel) {
          const erun = elAtStart ? el.skel : el.skel.slice().reverse();
          merged.skel = xAtEnd ? [...x.skel, ...erun.slice(1)] : [...erun.slice().reverse().slice(0, -1), ...x.skel];
        }
        if (el.type === 'line') {
          if (xAtEnd) merged.arrowEnd = elAtStart ? el.arrowEnd : el.arrowStart;
          else merged.arrowStart = elAtStart ? el.arrowEnd : el.arrowStart;
        }
        return { merged, shift };
      }
    }
  }
  return null;
}

// ---------- joining two walls into one ----------
// Two walls that meet end to end (their centrelines' ends together), running on in line (or bending
// less than 35°, as a stroke drawn on from a wall's end does), same thickness and height: one wall.
// A joint that runs dead straight leaves no corner behind. Openings on both keep their places.
// Returns the new element list, or null when they can't join.
function joinWalls(list, idA, idB, maxTurnDeg = 35) {
  const A = list.find((x) => x.id === idA), B = list.find((x) => x.id === idB);
  if (!A || !B || A.type !== 'wall' || B.type !== 'wall' || A === B) return null;
  if (isClosed(A.pts) || isClosed(B.pts) || A.curve || B.curve) return null;
  if (Math.abs(A.thick - B.thick) > 0.01 || !!A.partial !== !!B.partial || (A.h || 0) !== (B.h || 0) || (A.floor ?? null) !== (B.floor ?? null)) return null;
  const ca = wallCenter(A), cb = wallCenter(B);
  let best = null;
  for (const aEnd of [true, false]) for (const bStart of [true, false]) {
    const PA = aEnd ? ca[ca.length - 1] : ca[0], PB = bStart ? cb[0] : cb[cb.length - 1];
    const d = dist(PA, PB);
    if (d <= 0.75 && (!best || d < best.d)) best = { aEnd, bStart, d };
  }
  if (!best) return null;
  // A running into the joint, B running away from it
  const ra = best.aEnd ? ca : ca.slice().reverse(), rb = best.bStart ? cb : cb.slice().reverse();
  const dOut = vNorm(vSub(ra[ra.length - 1], ra[ra.length - 2])), dOn = vNorm(vSub(rb[1], rb[0]));
  if (dOut[0] * dOn[0] + dOut[1] * dOn[1] < Math.cos((maxTurnDeg * Math.PI) / 180)) return null;
  const J = vMul(vAdd(ra[ra.length - 1], rb[0]), 0.5);
  let pts = [...ra.slice(0, -1), J, ...rb.slice(1)];
  // (dead straight through the joint: no corner left there)
  const k = ra.length - 1, P = pts[k - 1], N = pts[k + 1];
  const u = vNorm(vSub(N, P)), off = Math.abs((J[0] - P[0]) * u[1] - (J[1] - P[1]) * u[0]);
  if (off < 0.05) pts = [...pts.slice(0, k), ...pts.slice(k + 1)];
  const La = polylineLength(ca), Lb = polylineLength(cb);
  const merged = faceWall({ ...A, pts, just: 'center', sketch: A.sketch || B.sketch });
  delete merged.skel;
  const remap = (op, rev, base, L) => (rev
    ? { ...op, wallId: merged.id, s0: base + L - op.s1, s1: base + L - op.s0, flipH: !op.flipH, flipS: !op.flipS }
    : { ...op, wallId: merged.id, s0: base + op.s0, s1: base + op.s1 });
  return list.flatMap((x) => {
    if (x.id === A.id) return [merged];
    if (x.id === B.id) return [];
    if (x.type === 'opening' && x.wallId === A.id) return [remap(x, !best.aEnd, 0, La)];
    if (x.type === 'opening' && x.wallId === B.id) return [remap(x, !best.bStart, La, Lb)];
    return [x];
  });
}

// ---------- selection helpers ----------
function pruneSelection() {
  if (!doc) return;
  const ids = new Set(doc.elements.map((e) => e.id));
  for (const id of [...selection]) if (!ids.has(id)) selection.delete(id);
  if (prefs.tool === 'select') renderOptions();
}

const PRIORITY = { opening: 0, dim: 0.5, text: 0.6, area: 0.6, furn: 0.8, stair: 0.85, void: 2.9, line: 1, elev: 1.5, wall: 2, roof: 2.8, zone: 2.9, spot: 0.7, flmark: 0.7, fill: 3, patio: 2.95, planref: 3.3 };
// The box around an area's note on the drawing (only when it is shown there).
const AREA_LABEL_H = 7;
function areaNoteBox(el, pad = 0) {
  const c = centroid(el.pts), m = measureText(areaLabel(el), AREA_LABEL_H);
  const x0 = c[0] - m.w / 2 - pad, x1 = c[0] + m.w / 2 + pad, y0 = c[1] - m.h / 2 - pad, y1 = c[1] + m.h / 2 + pad;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}
function hitTest(p, tolPx = 10) { return hitCandidates(p, tolPx)[0] || null; }
// Everything under p, the one a tap picks first (see PRIORITY), then the rest in order.
function hitCandidates(p, tolPx = 10) {
  const tol = tolPx / doc.view.scale;
  const byId = byIdMap();
  const all = [];
  for (const el of doc.elements) {
    let d;
    if (el.type === 'spot' && prefs.showSpots === false) continue; // (hidden)
    if (el.type === 'contour' && prefs.showContours === false) continue;
    if (el.type === 'fill' && prefs.tool === 'select') continue; // (fills: the bottom layer, picked with the Fill tool; a box still takes them along)
    if (el.type === 'elev' && el.ref && (el.refLock || prefs.showRefs === false)) continue; // (a locked reference: never picked)
    if (el.type === 'area') {
      // Areas are edited in the Area tool; Select can only pick a note shown on the drawing.
      if (!el.pinned) continue;
      const q = areaNoteBox(el, tol);
      d = p[0] >= q[0][0] && p[0] <= q[1][0] && p[1] >= q[0][1] && p[1] <= q[2][1] ? 0 : Infinity;
    } else if (el.type === 'patio') {
      // a patio or deck: by its outline, or anywhere inside it (anything else there comes first)
      d = el.pts && el.pts.length >= 3 && pointInPolygon(p, el.pts) ? 0 : hitDistance(el, p, byId);
    } else d = hitDistance(el, p, byId);
    if (d > tol) continue;
    let pr = PRIORITY[el.type] ?? 3;
    // a tap right on a ground spot's marker picks the spot, even over a door or window there
    if ((el.type === 'spot' || el.type === 'flmark') && (dist(p, el.p) * doc.view.scale <= 14 || (el.type === 'flmark' && d === 0))) pr = -1;
    if (el.type === 'opening') {
      // a tap only in a door's swing (not on the door itself) gives way to walls and lines there
      const w = byId.get(el.wallId), g = w && openingGeom(el, w);
      if (g && closestOnPolyline(p, [g.a, g.b]).d - g.thick / 2 > tol) pr = 2.5;
      // (a high window over a door or window: that one first, the high window on the next tap)
      else if (isHighOpening(el)) pr += 0.1;
    }
    all.push({ el, score: pr * 1000 + d });
  }
  return all.sort((a, b) => a.score - b.score).map((x) => x.el);
}

// Vertices that can be dragged on selected lines/walls.
// Levels drawn as outlines, reshaped by their corners
const LEVEL_SHAPES = new Set(['patio', 'zone', 'roof', 'void']);
// A corner added to an outline, after corner i (in the middle of edge i), or corner k taken out: the edges'
// own settings (a roof's eaves and gables, a patio's high edge) stay with their edges.
function polyInsert(el, i) {
  const P = el.pts, b = P[(i + 1) % P.length], out = { ...el, pts: [...P.slice(0, i + 1), [(P[i][0] + b[0]) / 2, (P[i][1] + b[1]) / 2], ...P.slice(i + 1)] };
  if (el.edges) { const e = P.map((_, k) => el.edges[k]); e.splice(i + 1, 0, e[i] && { ...e[i] }); out.edges = e; }
  for (const f of ['high', 'low']) if (el[f] != null && el[f] > i) out[f] = el[f] + 1;
  return out;
}
function polyRemove(el, k) {
  const n = el.pts.length, prev = (k - 1 + n) % n, out = { ...el, pts: el.pts.filter((_, j) => j !== k) };
  if (el.edges) { const e = el.pts.map((_, j) => el.edges[j]); e.splice(k, 1); out.edges = e; }
  // (the two edges at it become one: it keeps the settings of the one before)
  for (const f of ['high', 'low']) if (el[f] != null) { let v = el[f] === k ? prev : el[f]; if (v > k) v -= 1; out[f] = v; }
  return out;
}
function selectionHandles(els) {
  const out = [];
  const byId = byIdMap(els);
  for (const id of selection) {
    const el = byId.get(id);
    // a window's mullions: drag them along it
    if (el && el.type === 'opening' && el.kind === 'window' && el.mull && (el.mull.v || []).length) {
      const w = byId.get(el.wallId);
      if (w) {
        const g = openingGeom(el, w), L = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]) || 1;
        el.mull.v.forEach((m, k) => { const t = mullionAlong(m, g.width); out.push({ id, mull: k, p: [g.a[0] + ((g.b[0] - g.a[0]) * t) / L, g.a[1] + ((g.b[1] - g.a[1]) * t) / L] }); });
      }
      continue;
    }
    // a stair on its own: a handle at each corner and the middle of each end; dragging one moves the
    // whole stair, that point snapping (to a landing's edge, a wall's face or corner)
    if (el && el.type === 'stair' && selection.size === 1) {
      const g = stairGeom(el);
      for (const sa of [0, g.run]) for (const x of [-g.hw, 0, g.hw]) out.push({ id, stairPt: [sa, x], p: g.at(sa, x) });
      if (g.brk != null) out.push({ id, stairBrk: true, p: g.at(g.brk, 0) }); // (its break line: slide it along the run)
      continue;
    }
    // a Library piece on its own: pull handles at its sides and corners
    if (el && el.type === 'furn' && selection.size === 1 && el.kind !== 'north') {
      const c = Math.cos(el.angle || 0), sn = Math.sin(el.angle || 0);
      for (const sx of [-1, 0, 1]) for (const sy of [-1, 0, 1]) {
        if (!sx && !sy) continue;
        const x = (sx * el.w) / 2, y = (sy * el.d) / 2;
        out.push({ id, fsize: [sx, sy], p: [el.p[0] + x * c - y * sn, el.p[1] + x * sn + y * c] });
      }
      continue;
    }
    // a patio, deck, level zone or roof on its own: its corners to drag, and the middle of each edge to
    // pull out a new corner
    if (el && LEVEL_SHAPES.has(el.type) && selection.size === 1 && el.pts && el.pts.length >= 3) {
      const P = el.pts;
      P.forEach((q, i) => out.push({ id, idx: i, p: q, poly: true }));
      // (not where a patio's level marker sits: that's for dragging it along its edge)
      const pm = el.type === 'patio' ? patioMark(el) : null;
      P.forEach((q, i) => { const b = P[(i + 1) % P.length], m = [(q[0] + b[0]) / 2, (q[1] + b[1]) / 2]; if (!pm || Math.hypot(m[0] - pm[0], m[1] - pm[1]) * doc.view.scale > 2.5 * HANDLE_PX) out.push({ id, ins: i, p: m, poly: true }); });
      continue;
    }
    if (!el || (el.type !== 'line' && el.type !== 'wall')) continue;
    const n = el.pts.length;
    const closed = isClosed(el.pts);
    const all = n <= 16 && !el.sketch;
    for (let i = 0; i < n; i++) {
      if (closed && i === n - 1) continue;
      if (!all && i !== 0 && i !== n - 1) continue;
      out.push({ id, idx: i, p: el.pts[i] });
    }
  }
  return out;
}

function handleAt(sp) {
  for (const h of selectionHandles(doc.elements)) {
    const q = toScreen(h.p);
    if (Math.hypot(q[0] - sp[0], q[1] - sp[1]) <= HANDLE_PX) return h;
  }
  return null;
}

// Moves vertex idx of el to q. Long curves bend smoothly toward the new end.
function moveVertex(el, idx, q) {
  const pts = el.pts.map((p) => p.slice());
  const n = pts.length;
  const old = pts[idx];
  const dx = q[0] - old[0], dy = q[1] - old[1];
  if (n > 16 || el.sketch) {
    const cum = cumLengths(pts), L = cum[n - 1] || 1;
    for (let i = 0; i < n; i++) {
      const t = idx === 0 ? 1 - cum[i] / L : cum[i] / L;
      pts[i][0] += dx * t; pts[i][1] += dy * t;
    }
  } else {
    pts[idx][0] = q[0]; pts[idx][1] = q[1];
    if (isClosed(el.pts) && idx === 0) { pts[n - 1][0] = q[0]; pts[n - 1][1] = q[1]; }
  }
  const out = { ...el, pts };
  delete out.skel;
  return out;
}

// ---------- pointer handling ----------
canvas.addEventListener('pointerdown', (e) => {
  if (!doc) return;
  closePopovers();
  const [sx, sy] = localXY(e);
  if (e.pointerType === 'touch') {
    if (penId !== null || performance.now() - penUpAt < 250) { palm.add(e.pointerId); return; } // palm while (or just after) drawing
    if ((e.width || 0) >= PALM_W || palmHand) { palmHand = true; rejectTouches(); palm.add(e.pointerId); return; } // a broad contact: the side of a hand
    capture(e);
    if (!touches.size) touchView = { ox: doc.view.ox, oy: doc.view.oy, scale: doc.view.scale };
    touches.set(e.pointerId, { x: sx, y: sy, x0: sx, y0: sy });
    if (!tapInfo || touches.size === 1) tapInfo = { t0: performance.now(), max: touches.size, moved: false };
    tapInfo.max = Math.max(tapInfo.max, touches.size);
    startGesture();
    return;
  }
  // Pen or mouse
  if (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2 || spaceDown)) {
    mousePan = { x: sx, y: sy, ox: doc.view.ox, oy: doc.view.oy };
    capture(e);
    return;
  }
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  if (lenEdit) closeLenBox();
  if (rectEdit) closeRectBox();
  if (matchPick) { const wp = toWorld(sx, sy); setTimeout(() => doMatch(wp), 0); return; }
  if (breakPick) { const wp = toWorld(sx, sy); setTimeout(() => breakAt(wp), 0); return; }
  if (alignPick) { const wp = toWorld(sx, sy); setTimeout(() => alignAt(wp), 0); return; }
  if (elevPick) { const wp = toWorld(sx, sy); setTimeout(() => elevationsFrom(wp), 0); return; }
  if (groundPick) { const wp = toWorld(sx, sy); setTimeout(() => placeSpot(wp), 0); return; }
  if (flPick) { const wp = toWorld(sx, sy); setTimeout(() => placeFloorMark(wp), 0); return; }
  if (patioEdgePick) { const wp = toWorld(sx, sy); setTimeout(() => pickPatioEdge(wp), 0); return; }
  if (penId !== null) { log(`pen ignored: penId stuck=${penId} new=${e.pointerId}`); return; }
  penId = e.pointerId;
  capture(e);
  if (e.pointerType === 'pen' && touches.size) rejectTouches(); // the hand was already resting on the screen: a palm, not a pan
  hideChooser();
  const wp = toWorld(sx, sy);
  if (pendingDoor) { tapStart = { sp: [sx, sy], wp, handing: true }; return; }
  if (positioningGrid2) {
    g2Drag = { start: wp, ox: doc.grid2.ox, oy: doc.grid2.oy };
    return;
  }
  switch (prefs.tool) {
    case 'erase':
      erasing = new Set(); eraseTrail = [wp];
      eraseAt(wp);
      break;
    case 'select':
      startSelectDrag(wp, [sx, sy]);
      break;
    case 'export': {
      // drawing the area for a view (anywhere, sheets included: they step aside meanwhile)
      if (viewPick) { drag = { kind: 'viewPick', start: wp, cur: wp }; break; }
      // a tap on another sheet makes it the one being set up
      const other = sheetsOf().find((x) => x.id !== curSheet().id && (() => { const r = sheetRect(exportLayout(x)); return wp[0] >= r.x0 && wp[0] <= r.x0 + r.w && wp[1] >= r.y0 && wp[1] <= r.y0 + r.h; })());
      if (other) { curSheetId = other.id; curViewId = null; viewPick = null; exportReady = null; renderOptions(); requestRender(); break; }
      // a view: its box on the sheet moves it on the paper; the outline of its area moves what it shows
      { const L0 = exportLayout(), vs = curSheet().views || [];
        // a detail bubble's tag drags on its own (any sheet's view whose bubble shows here)
        const hosts = calloutHosts(L0, { views: vs, noMain: viewsOnly(curSheet()) });
        const onTag = sheetCallouts().reverse().find((c) => hosts.some((H) => { if (c.id === H.id || c.R >= H.R) return false; const g = calloutGeom(H, c); return inRect(wp, paperRectOnSheet({ x: g.tc[0] - g.r, y: g.tc[1] - g.r, w: 2 * g.r, h: 2 * g.r }, L0)); }));
        if (onTag) { if (vs.some((v) => v.id === onTag.id) && curViewId !== onTag.id) { curViewId = onTag.id; renderOptions(); } drag = { kind: 'viewTag', id: onTag.id, start: wp, d0: onTag.tagd || TAG_OFF, R: L0.R }; requestRender(); break; }
        // a view's title drags on its own
        const onTitle = titledViews(curSheet()).reverse().find((v) => v.title && inRect(wp, paperRectOnSheet(viewTitleBox(v), L0)));
        if (onTitle) { if (curViewId !== onTitle.id) { curViewId = onTitle.id; renderOptions(); } drag = { kind: 'viewTitle', id: onTitle.id, start: wp, dx0: onTitle.tdx || 0, dy0: onTitle.tdy || 0, R: L0.R }; requestRender(); break; }
        const onBox = [...vs].reverse().find((v) => inRect(wp, viewRectOnSheet(v, L0)));
        if (onBox) { if (curViewId !== onBox.id) { curViewId = onBox.id; renderOptions(); } drag = { kind: 'viewMove', id: onBox.id, start: wp, x0: onBox.x, y0: onBox.y, R: L0.R }; requestRender(); break; }
        const onSrc = [...vs].reverse().find((v) => inRect(wp, v.src));
        if (onSrc) { if (curViewId !== onSrc.id) { curViewId = onSrc.id; renderOptions(); } drag = { kind: 'viewSrc', id: onSrc.id, start: wp, src0: onSrc.src }; requestRender(); break; }
        if (curViewId) { curViewId = null; renderOptions(); requestRender(); } }
      const L = exportLayout(), sh = sheetRect(L);
      const T = L.tb && { x0: sh.x0 + L.tb.x * L.R, y0: sh.y0 + L.tb.y * L.R, x1: sh.x0 + (L.tb.x + L.tb.w) * L.R, y1: sh.y0 + (L.tb.y + L.tb.h) * L.R };
      if (T && wp[0] >= T.x0 && wp[0] <= T.x1 && wp[1] >= T.y0 && wp[1] <= T.y1) drag = { kind: 'title', sheet: sh }; // move the title block to another edge
      else if (prefs.export.scale !== 'fit') drag = { kind: 'page', start: wp, c0: L.c };
      break;
    }
    case 'stretch':
      drag = stretchBox && inBox(wp, stretchBox) ? { kind: 'stretch', start: wp, ...stretchAnchors(doc.elements, stretchBox, wp) } : { kind: 'stretchBox', start: wp, cur: wp, lasso: prefs.stretchShape !== 'box', path: [wp], add: prefs.stretchAdd && !!stretchBox };
      break;
    case 'fill':
      tapStart = { sp: [sx, sy], wp };
      break;
    case 'text': case 'furn': case 'roof':
      tapStart = { sp: [sx, sy], wp };
      // a corner of the picked roof: drag it
      if (prefs.tool === 'roof' && !roofPts.length && roofPick) {
        const r = doc.elements.find((x) => x.id === roofPick && x.type === 'roof');
        const k = r ? r.pts.findIndex((q) => { const s2 = toScreen(q); return Math.hypot(s2[0] - sx, s2[1] - sy) <= HANDLE_PX + 4; }) : -1;
        if (k >= 0) roofDrag = { id: r.id, idx: k, sp: [sx, sy], wp };
        else if (r) {
          // the middle of an edge: a new corner there, dragged out
          const m = r.pts.findIndex((a, i) => { const b = r.pts[(i + 1) % r.pts.length], s2 = toScreen([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); return Math.hypot(s2[0] - sx, s2[1] - sy) <= HANDLE_PX; });
          if (m >= 0) roofDrag = { id: r.id, idx: m + 1, ins: m, sp: [sx, sy], wp };
        }
      }
      break;
    case 'ceiling':
      tapStart = { sp: [sx, sy], wp };
      break;
    case 'area': {
      const sa = selectedArea();
      if (sa && !areaPts.length) {
        const k = sa.pts.findIndex((q) => { const s2 = toScreen(q); return Math.hypot(s2[0] - sx, s2[1] - sy) <= HANDLE_PX; });
        if (k >= 0) { areaDrag = { id: sa.id, idx: k }; break; }
      }
      tapStart = { sp: [sx, sy], wp };
      break;
    }
    case 'stair':
      stairDrag = { a: freeHeld ? wp : dimSnap(wp), el: null };
      break;
    case 'rect': {
      const a = rectSnap(wp);
      rectDrag = { a, b: a };
      break;
    }
    case 'oval': {
      const a = freeHeld ? wp : snapPoint(wp, buildSnapCtx(null, 'line'), { grid: true }).point;
      ovalDrag = { a, b: a };
      break;
    }
    case 'circle':
      circDrag = { c: freeHeld ? wp : snapPoint(wp, buildSnapCtx(null, 'line'), { grid: true }).point, r: 0 };
      break;
    default:
      if (prefs.tool === 'dim' && !dimChain.length && !dimEdit) {
        const hit = doc.elements.filter((x) => x.type === 'dim').find((x) => hitDistance(x, wp) <= 12 / doc.view.scale);
        if (hit) { if (dimLast !== hit.id) { dimLast = hit.id; renderOptions(); } drag = { kind: 'dimOff', id: hit.id, start: wp, startSp: [sx, sy], off0: hit.off, n: dimGeom(hit).n, fromDimTool: true }; break; }
      }
      snapCtxCache = buildSnapCtx();
      live = { pts: [[wp[0], wp[1], pressureOf(e)]] };
      snapMark = null;
  }
  requestRender();
});

function pressureOf(e) {
  if (e.pointerType === 'pen') return e.pressure || 0.5;
  return 0.5;
}

canvas.addEventListener('pointermove', (e) => onPointerMove(e));
function onPointerMove(e) {
  if (!doc) return;
  const [sx, sy] = localXY(e);
  if (touches.has(e.pointerId)) {
    const t = touches.get(e.pointerId);
    t.x = sx; t.y = sy;
    if (Math.hypot(sx - t.x0, sy - t.y0) > 10 && tapInfo) tapInfo.moved = true;
    moveGesture();
    return;
  }
  if (mousePan) {
    doc.view.ox = mousePan.ox + (sx - mousePan.x);
    doc.view.oy = mousePan.oy + (sy - mousePan.y);
    requestRender();
    return;
  }
  if (e.pointerId !== penId) {
    // Pencil hover (or mouse move): preview the snap point.
    if (prefs.tool === 'furn') { furnHover = furnSnap(toWorld(sx, sy)); requestRender(); return; }
    if ((e.pointerType === 'pen' || e.pointerType === 'mouse') && (prefs.tool === 'line' || prefs.tool === 'wall') && !positioningGrid2) {
      if (!snapCtxCache || snapCtxCache.scale !== doc.view.scale) snapCtxCache = buildSnapCtx();
      const s = snapPoint(toWorld(sx, sy), snapCtxCache, { grid: false });
      snapMark = s.kind !== 'none' ? s : null;
      requestRender();
    }
    return;
  }
  let evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  if (!evs.length) evs = [e];
  // Only a stroke being drawn (or erased) needs every in-between point; a drag only needs where the Pencil is now.
  if (!live && prefs.tool !== 'erase' && evs.length > 1) evs = [evs[evs.length - 1]];
  for (const ev of evs) {
    const [x, y] = localXY(ev);
    const wp = toWorld(x, y);
    if (drag && drag.kind === 'dimOff') {
      let off = drag.off0 + (wp[0] - drag.start[0]) * drag.n[0] + (wp[1] - drag.start[1]) * drag.n[1];
      if (prefs.mode === 'straight' && doc.grid.snap && !freeHeld) off = Math.round(off / (doc.grid.snap / 2)) * (doc.grid.snap / 2);
      drag.moved = drag.moved || Math.abs(off - drag.off0) > 0;
      preview = doc.elements.map((x) => (x.id === drag.id ? { ...x, off } : x));
      continue;
    }
    if (g2Drag) {
      doc.grid2.ox = g2Drag.ox + wp[0] - g2Drag.start[0];
      doc.grid2.oy = g2Drag.oy + wp[1] - g2Drag.start[1];
    } else if (prefs.tool === 'export' && drag && drag.kind === 'title') {
      // the title block goes to the bottom or the right edge, whichever the Pencil is nearer
      const sh = drag.sheet, fx = (wp[0] - sh.x0) / sh.w, fy = (wp[1] - sh.y0) / sh.h;
      const pos = 1 - fx < 1 - fy ? 'right' : 'bottom';
      if (pos !== prefs.export.titlePos) { prefs.export.titlePos = pos; savePrefs(); exportReady = null; }
    } else if (prefs.tool === 'export' && drag && drag.kind === 'viewPick') {
      drag.cur = wp;
    } else if (prefs.tool === 'export' && drag && drag.kind === 'viewMove') {
      const v = (curSheet().views || []).find((x) => x.id === drag.id), q = 0.125; // (on the paper, in 1/8" steps)
      if (v) setView(drag.id, clampView({ ...v, x: Math.round((drag.x0 + (wp[0] - drag.start[0]) / drag.R) / q) * q, y: Math.round((drag.y0 + (wp[1] - drag.start[1]) / drag.R) / q) * q }));
    } else if (prefs.tool === 'export' && drag && drag.kind === 'viewTag') {
      const q = 1 / 16, d = [0, 1].map((k) => Math.round((drag.d0[k] + (wp[k] - drag.start[k]) / drag.R) / q) * q);
      setView(drag.id, { tagd: d });
    } else if (prefs.tool === 'export' && drag && drag.kind === 'viewTitle') {
      const v = (curSheet().views || []).find((x) => x.id === drag.id), q = 1 / 16; // (on the paper, in 1/16" steps)
      if (v) {
        let tdx = Math.round((drag.dx0 + (wp[0] - drag.start[0]) / drag.R) / q) * q, tdy = Math.round((drag.dy0 + (wp[1] - drag.start[1]) / drag.R) / q) * q;
        // (kept inside the drawing window)
        const W0 = exportLayout().win, t = viewTitleBox({ ...titledViews(curSheet()).find((x) => x.id === v.id), tdx, tdy });
        tdx += Math.max(0, W0.x - t.x) - Math.max(0, t.x + t.w - (W0.x + W0.w));
        tdy += Math.max(0, W0.y - t.y) - Math.max(0, t.y + t.h - (W0.y + W0.h));
        setView(drag.id, { tdx, tdy });
      }
    } else if (prefs.tool === 'export' && drag && drag.kind === 'viewSrc') {
      const dx = Math.round(wp[0] - drag.start[0]), dy = Math.round(wp[1] - drag.start[1]), o = drag.src0; // (in 1" steps)
      setView(drag.id, { src: { x0: o.x0 + dx, y0: o.y0 + dy, x1: o.x1 + dx, y1: o.y1 + dy } });
    } else if (prefs.tool === 'export' && drag && drag.kind === 'page') {
      const inc = 6; // the page slides in 6" steps
      setSheet({ c: [drag.c0[0] + Math.round((wp[0] - drag.start[0]) / inc) * inc, drag.c0[1] + Math.round((wp[1] - drag.start[1]) / inc) * inc] });
      renderOptions();
    } else if (prefs.tool === 'erase') {
      eraseTrail.push(wp);
      eraseAt(wp);
    } else if (prefs.tool === 'select') {
      moveSelectDrag(wp, [x, y]);
    } else if (prefs.tool === 'roof' && roofDrag) {
      const [x2, y2] = localXY(ev);
      if (!roofDrag.moving && Math.hypot(x2 - roofDrag.sp[0], y2 - roofDrag.sp[1]) < 8) continue;
      roofDrag.moving = true;
      let r0 = doc.elements.find((x) => x.id === roofDrag.id);
      if (!r0) continue;
      if (roofDrag.ins != null) r0 = polyInsert(r0, roofDrag.ins);
      const q = roofCornerSnap(wp, r0, roofDrag), k = roofDrag.idx;
      roofDrag.d = [q[0] - r0.pts[k][0], q[1] - r0.pts[k][1]];
      let r1 = { ...r0, pts: r0.pts.map((p, i) => (i === k ? q : p)) };
      // dropped on the corner next to it: that corner goes (three at least)
      const n = r1.pts.length;
      if (n > 3 && [(k + n - 1) % n, (k + 1) % n].some((j) => dist(r1.pts[j], q) * doc.view.scale < HANDLE_PX)) r1 = polyRemove(r1, k);
      preview = doc.elements.map((x) => (x.id === roofDrag.id ? r1 : x));
      if (roofShapeOK(r1)) roofBad = null; else markRoofBad(r1.pts, true);
    } else if (prefs.tool === 'area' && areaDrag) {
      const q = dimSnap(wp);
      const a0 = doc.elements.find((x) => x.id === areaDrag.id);
      if (a0) areaDrag.d = [q[0] - a0.pts[areaDrag.idx][0], q[1] - a0.pts[areaDrag.idx][1]];
      preview = doc.elements.map((x) => (x.id === areaDrag.id ? { ...x, pts: x.pts.map((p, i) => (i === areaDrag.idx ? q : p)) } : x));
    } else if (prefs.tool === 'stair' && stairDrag) {
      stairDrag.el = stairFrom(stairDrag.a, wp);
      preview = stairDrag.el ? [...doc.elements, stairDrag.el] : null;
      stairDrag.text = stairDrag.el ? stairSummary(stairDrag.el, formatInches) : null;
    } else if (prefs.tool === 'rect' && rectDrag) {
      rectDrag.b = rectSnap(wp);
    } else if (prefs.tool === 'oval' && ovalDrag) {
      ovalDrag.b = freeHeld ? wp : snapPoint(wp, buildSnapCtx(null, 'line'), { grid: true }).point;
    } else if (prefs.tool === 'circle' && circDrag) {
      // (the radius in whole inches, or half inches when zoomed well in; type the exact size after)
      const st = doc.view.scale > 8 ? 0.5 : 1;
      circDrag.r = Math.round(dist(circDrag.c, wp) / st) * st;
    } else if (prefs.tool === 'stretch' && drag) {
      if (drag.kind === 'stretchBox') { drag.cur = wp; if (drag.lasso) drag.path.push(wp); }
      else {
        const [dx, dy] = stretchDelta(drag, wp);
        drag.delta = [dx, dy];
        preview = keepJoints(doc.elements, stretchElements(doc.elements, stretchBox, dx, dy));
      }
    } else if (live && shiftHeld && (prefs.tool === 'line' || prefs.tool === 'wall')) {
      // Shift: a straight run from where the stroke began, along the nearest grid direction
      const a = live.pts[0], v = axisLock([wp[0] - a[0], wp[1] - a[1]]), pr = pressureOf(ev), n = 12;
      live.pts = Array.from({ length: n + 1 }, (_, i) => [a[0] + (v[0] * i) / n, a[1] + (v[1] * i) / n, i ? pr : a[2]]);
    } else if (live) {
      live.pts.push([wp[0], wp[1], pressureOf(ev)]);
    }
  }
  {
    const d = moveDeltaNow(), [x, y] = localXY(e);
    moveReadout = d ? { d, at: [x, y] } : stairDrag && stairDrag.text ? { text: stairDrag.text, at: [x, y] } : drag && (drag.kind === 'wallTop' || drag.kind === 'mull' || drag.kind === 'fsize' || drag.kind === 'repeat' || drag.kind === 'stairBrk') ? moveReadout : null;
    if (live && (prefs.tool === 'line' || prefs.tool === 'wall')) liveLength([x, y]);
  }
  requestRender();
}

function endPointer(e, cancelled) {
  if (palm.has(e.pointerId)) { palm.delete(e.pointerId); if (!palm.size && !touches.size) palmHand = false; return; }
  // iPadOS cancels touches it decides were a palm: undo what they did
  if (cancelled && touches.has(e.pointerId)) { rejectTouches(); palm.delete(e.pointerId); if (!palm.size) palmHand = false; return; }
  if (touches.has(e.pointerId)) {
    touches.delete(e.pointerId);
    if (touches.size === 0 && tapInfo) {
      const quick = performance.now() - tapInfo.t0 < 350 && !tapInfo.moved;
      if (quick && tapInfo.max === 2) undo();
      if (quick && tapInfo.max === 3) redo();
      tapInfo = null;
      scheduleSave(); // persist view
    }
    startGesture();
    return;
  }
  if (mousePan) { mousePan = null; scheduleSave(); return; }
  if (e.pointerId !== penId) return;
  penId = null;
  if (e.pointerType === 'pen') penUpAt = performance.now();
  moveReadout = null;
  if (g2Drag) { g2Drag = null; scheduleSave(); requestRender(); return; }
  const [sx, sy] = localXY(e);
  if (drag && drag.kind === 'dimOff') {
    const d = drag; drag = null;
    const p = preview; preview = null;
    const really = d.startSp ? Math.hypot(sx - d.startSp[0], sy - d.startSp[1]) > 10 : d.moved;
    if (!cancelled && p && d.moved && really) commit(p);
    else if (!cancelled && d.cycleTo && !really) { selection.clear(); selection.add(d.cycleTo.id); expandGroups(); renderOptions(); }
    else if (!cancelled && d.fromDimTool && !really) {
      // just a tap on an existing dimension: start a new string from here
      dimChain.push(dimSnap(d.start));
      renderOptions();
    }
    requestRender(); return;
  }
  if (tapStart && tapStart.handing) {
    if (!cancelled && Math.hypot(sx - tapStart.sp[0], sy - tapStart.sp[1]) < 14) applyHanding(tapStart.wp);
    tapStart = null; requestRender(); return;
  }
  switch (prefs.tool) {
    case 'erase':
      if (!cancelled && (erasing.size || erasingKeys.size)) {
        const gone = erasing, keys = erasingKeys;
        erasing = new Set(); erasingKeys = new Set();
        commit(doc.elements.filter((el) => !gone.has(el.id)).map((el) => {
          if (el.type !== 'elev' || el.ref) return el;
          const add = [...keys].filter((k) => k.startsWith(`${el.id}|`)).map((k) => k.slice(el.id.length + 1));
          return add.length ? { ...el, hidden: [...new Set([...(el.hidden || []), ...add])] } : el;
        }));
      }
      erasing = new Set(); erasingKeys = new Set(); eraseTrail = [];
      break;
    case 'select':
      endSelectDrag(cancelled);
      break;
    case 'export':
      if (drag && drag.kind === 'viewPick') {
        const a = drag.start, c = drag.cur; drag = null;
        const src = { x0: Math.round(Math.min(a[0], c[0])), y0: Math.round(Math.min(a[1], c[1])), x1: Math.round(Math.max(a[0], c[0])), y1: Math.round(Math.max(a[1], c[1])) };
        if (!cancelled && src.x1 - src.x0 >= 6 && src.y1 - src.y0 >= 6) {
          if (viewPick.id) { const v = (curSheet().views || []).find((x) => x.id === viewPick.id); if (v) setView(v.id, clampView({ ...v, src })); }
          else if (addView(src) === false) src.refused = true; // (still drawing a box: try again)
          if (!src.refused) viewPick = null;
        }
        renderOptions(); requestRender();
      } else if (drag && (drag.kind === 'page' || drag.kind === 'title' || drag.kind === 'viewMove' || drag.kind === 'viewTitle' || drag.kind === 'viewTag' || drag.kind === 'viewSrc')) { drag = null; renderOptions(); }
      break;
    case 'stretch': {
      const d = drag; drag = null;
      if (!d || cancelled) { preview = null; break; }
      if (d.kind === 'stretchBox') {
        const shape = stretchShapeOf(d);
        if (shape) stretchBox = makeRegion([...(d.add ? stretchBox.polys : []), shape]);
        else if (!d.add) stretchBox = null; // a tap outside clears the selection (unless adding)
        renderOptions();
      } else if (preview && d.delta && (d.delta[0] || d.delta[1])) {
        const p = preview; preview = null;
        commit(keepJoints(doc.elements, p));
        stretchBox = shiftRegion(stretchBox, d.delta[0], d.delta[1]);
      } else preview = null;
      break;
    }
    case 'text': case 'furn': case 'area': case 'roof': case 'ceiling': {
      if (prefs.tool === 'roof' && roofDrag) {
        const rd = roofDrag; roofDrag = null;
        if (roofBad && roofBad.live) roofBad = null;
        const p = preview; preview = null;
        if (rd.moving) {
          tapStart = null;
          if (!cancelled && p) {
            const r1 = p.find((x) => x.id === rd.id);
            if (r1 && !roofShapeOK(r1)) refuseRoof(r1);
            else { roofBad = null; roofCorner = null; commit(p); }
          }
          requestRender(); break;
        }
        // just a tap on a corner: pick it (to delete); on an edge's middle: as any tap
        if (!cancelled && rd.ins == null) { roofCorner = roofCorner && roofCorner.id === rd.id && roofCorner.idx === rd.idx ? null : { id: rd.id, idx: rd.idx }; roofEdge = null; tapStart = null; renderOptions(); requestRender(); break; }
      }
      if (prefs.tool === 'area' && areaDrag) {
        areaDrag = null;
        const p = preview; preview = null;
        if (!cancelled && p) commit(p);
        renderOptions(); break;
      }
      const tap = !cancelled && tapStart && Math.hypot(sx - tapStart.sp[0], sy - tapStart.sp[1]) < 12;
      const wp0 = tapStart && tapStart.wp;
      tapStart = null;
      if (!tap) break;
      if (prefs.tool === 'text') textTap(wp0);
      else if (prefs.tool === 'furn') placeFurniture(wp0);
      else if (prefs.tool === 'roof') roofTap(wp0);
      else if (prefs.tool === 'ceiling') ceilTap(wp0);
      else areaTap(wp0);
      break;
    }
    case 'stair': {
      const sd = stairDrag; stairDrag = null; preview = null;
      if (!cancelled && sd && sd.el) { commit([...doc.elements, sd.el]); toast(`Stair: ${stairSummary(sd.el, formatInches)}`, 4000); }
      break;
    }
    case 'rect': {
      const r = rectDrag; rectDrag = null;
      if (!cancelled && r) finishRect(r.a, r.b);
      break;
    }
    case 'oval': {
      const o = ovalDrag; ovalDrag = null;
      if (!cancelled && o) finishOval(o.a, o.b);
      break;
    }
    case 'circle': {
      const r = circDrag; circDrag = null;
      if (!cancelled && r) finishCircle(r.c, r.r);
      break;
    }
    case 'fill':
      if (!cancelled && tapStart && Math.hypot(sx - tapStart.sp[0], sy - tapStart.sp[1]) < 12) fillAt(tapStart.wp);
      tapStart = null;
      break;
    default:
      if (live && !cancelled) finishStroke(live.pts);
      live = null; snapCtxCache = null;
  }
  requestRender();
}
canvas.addEventListener('pointerup', (e) => endPointer(e, false));
canvas.addEventListener('pointercancel', (e) => endPointer(e, true));
canvas.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch' && penId === null) { snapMark = null; requestRender(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// While a line or wall is drawn: what it will become, and the length of its last run.
function strokeKind() { return prefs.lineKind === 'curve' ? 'curve' : 'strict'; }
function liveSnapCtx() {
  let c = snapCtxCache || (snapCtxCache = buildSnapCtx());
  if (freeHeld) c = { ...c, faceCorners: [], faces: [], endDirs: new Map(), snapInc: 0, grids: [], walls: [], lines: [], endpoints: [], midpoints: [], feel: { ...c.feel, snapPx: 0, angleTol: 0 } };
  return c;
}
function liveLength(at) {
  const now = performance.now();
  if (live.t && now - live.t < 45) { if (live.text) moveReadout = { text: live.text, at }; return; }
  live.t = now;
  const r = live.pts.length > 2 ? interpretStroke(live.pts, strokeKind(), liveSnapCtx()) : null;
  live.clean = r ? r.pts : null;
  live.rev = !!(r && r.reversed);
  if (!r) { live.text = null; return; }
  const n = r.pts.length;
  const L = r.curve ? polylineLength(r.pts) : dist(r.pts[n - 2], r.pts[n - 1]);
  live.text = r.curve ? `Curve ${formatInches(L)}` : formatInches(L);
  moveReadout = { text: live.text, at };
}

// After a straight line or wall is drawn, its last run's length can be typed in a box
// beside it (Return sets it; the run keeps its start and direction).
let lenEdit = null; // { id, atEnd }
const lenBox = document.createElement('div');
lenBox.id = 'len-box'; lenBox.hidden = true;
lenBox.innerHTML = '<span>Length</span><input type="text" inputmode="text" autocomplete="off" autocorrect="off" spellcheck="false"><button class="btn">Set</button>';
document.body.append(lenBox);
const lenInput = lenBox.querySelector('input');
lenBox.addEventListener('pointerdown', (e) => e.stopPropagation());
function closeLenBox() { lenEdit = null; lenBox.hidden = true; lenInput.blur(); }
function lenRun(el, atEnd) {
  const n = el.pts.length;
  return atEnd ? [el.pts[n - 2], el.pts[n - 1]] : [el.pts[1], el.pts[0]];
}
function openLenBox(id, atEnd) {
  const el = doc.elements.find((x) => x.id === id);
  if (!el || el.curve || !el.pts || el.pts.length < 2) { closeLenBox(); return; }
  lenEdit = { id, atEnd };
  const [A, B] = lenRun(el, atEnd);
  lenInput.value = formatInches(dist(A, B));
  lenBox.hidden = false;
  placeLenBox();
}
function placeLenBox() {
  if (!lenEdit) return;
  const el = doc.elements.find((x) => x.id === lenEdit.id);
  if (!el) { closeLenBox(); return; }
  const [A, B] = lenRun(el, lenEdit.atEnd), m = toScreen([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]);
  const r = canvas.getBoundingClientRect();
  // beside the run, not on it: to the right of an upright one, below a level one
  const upright = Math.abs(B[1] - A[1]) > Math.abs(B[0] - A[0]);
  const x = upright ? m[0] + 22 : m[0] - 90, y = upright ? m[1] - 20 : m[1] + 18;
  lenBox.style.left = `${Math.max(8, Math.min(innerWidth - 220, r.left + x))}px`;
  lenBox.style.top = `${Math.max(8, Math.min(innerHeight - 60, r.top + y))}px`;
}
function applyLenBox() {
  if (!lenEdit) return;
  const L = parseLength(lenInput.value);
  const el = doc.elements.find((x) => x.id === lenEdit.id);
  if (!el || !L || L <= 0) { toast('Type a length like 12\'6, 42 or 3\'-6 1/2"'); return; }
  const [A, B] = lenRun(el, lenEdit.atEnd), d = dist(A, B) || 1;
  const P = [A[0] + ((B[0] - A[0]) / d) * L, A[1] + ((B[1] - A[1]) / d) * L];
  const pts = el.pts.map((p) => [p[0], p[1]]);
  if (lenEdit.atEnd) pts[pts.length - 1] = P; else pts[0] = P;
  commit(doc.elements.map((x) => (x.id === el.id ? { ...x, pts } : x)));
  toast(`Set to ${formatInches(L)}`);
  closeLenBox(); requestRender();
}
lenInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') { e.preventDefault(); applyLenBox(); }
  else if (e.key === 'Escape') closeLenBox();
});
lenBox.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); applyLenBox(); });

// After a rectangle is drawn, its width and depth can be typed (the corner it was started from stays put).
let rectEdit = null; // { id, anchor, sx, sy }
const rectBox = document.createElement('div');
rectBox.id = 'rect-box'; rectBox.hidden = true;
rectBox.innerHTML = '<span>Width</span><input type="text" inputmode="text" autocomplete="off" autocorrect="off" spellcheck="false"><span>×</span><span>Depth</span><input type="text" inputmode="text" autocomplete="off" autocorrect="off" spellcheck="false"><button class="btn">Set</button>';
document.body.append(rectBox);
const [rectW, rectD] = rectBox.querySelectorAll('input');
rectBox.addEventListener('pointerdown', (e) => e.stopPropagation());
function closeRectBox() { rectEdit = null; rectBox.hidden = true; rectW.blur(); rectD.blur(); }
// a rectangle's outside box (walls: their outside faces)
function rectOuter(el) {
  const xs = el.pts.map((q) => q[0]), ys = el.pts.map((q) => q[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
function openRectBox(id, a, b) {
  const el = doc.elements.find((x) => x.id === id);
  if (!el) return;
  rectEdit = { id, anchor: [a[0], a[1]], sx: b[0] >= a[0] ? 1 : -1, sy: b[1] >= a[1] ? 1 : -1 };
  const o = rectOuter(el);
  rectW.value = formatInches(o.x1 - o.x0); rectD.value = formatInches(o.y1 - o.y0);
  rectBox.hidden = false;
  placeRectBox();
}
function placeRectBox() {
  if (!rectEdit) return;
  const el = doc.elements.find((x) => x.id === rectEdit.id);
  if (!el) { closeRectBox(); return; }
  const o = rectOuter(el), m = toScreen([(o.x0 + o.x1) / 2, o.y1]);
  const r = canvas.getBoundingClientRect();
  rectBox.style.left = `${Math.max(8, Math.min(innerWidth - 400, r.left + m[0] - 180))}px`;
  rectBox.style.top = `${Math.max(8, Math.min(innerHeight - 60, r.top + m[1] + 16))}px`;
}
function applyRectBox() {
  if (!rectEdit) return;
  const el = doc.elements.find((x) => x.id === rectEdit.id);
  const W = parseLength(rectW.value), D = parseLength(rectD.value);
  if (!el || !W || !D || W <= 0 || D <= 0) { toast('Type sizes like 12\'6, 42 or 3\'-6 1/2"'); return; }
  const wall = el.type === 'wall';
  if (wall && (W <= el.thick * 2 || D <= el.thick * 2)) { toast('Too small for walls that thick'); return; }
  const { anchor: A, sx, sy } = rectEdit;
  const pts = rectPts(A, [A[0] + sx * W, A[1] + sy * D], wall ? el.thick / 2 : 0);
  const next = wall ? faceWall({ ...el, pts, just: 'center' }) : { ...el, pts };
  commit(doc.elements.map((x) => (x.id === el.id ? next : x)));
  toast(`Set to ${formatInches(W)} × ${formatInches(D)}`);
  closeRectBox(); requestRender();
}
for (const inp of [rectW, rectD]) inp.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') { e.preventDefault(); if (inp === rectW) { rectD.focus(); rectD.select(); } else applyRectBox(); }
  else if (e.key === 'Escape') closeRectBox();
  else if (e.key === 'Tab') { e.preventDefault(); (inp === rectW ? rectD : rectW).focus(); }
});
rectBox.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); applyRectBox(); });
// a rectangle's points from two opposite corners (h: half a wall in from the outside faces)
function rectPts(a, b, h) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  return [[x0 + h, y0 + h], [x1 - h, y0 + h], [x1 - h, y1 - h], [x0 + h, y1 - h], [x0 + h, y0 + h]];
}

function finishStroke(raw) {
  let sctx = snapCtxCache || buildSnapCtx();
  // Q held: nothing to snap to (no ends, walls, lines or grid; no angle locking)
  if (freeHeld) sctx = { ...sctx, faceCorners: [], faces: [], endDirs: new Map(), snapInc: 0, grids: [], walls: [], lines: [], endpoints: [], feel: { ...sctx.feel, snapPx: 0, angleTol: 0 } };
  if (prefs.tool === 'opening') { cutAt(raw); return; }
  if (prefs.tool === 'trim') { trimAt(raw); return; }
  if (prefs.tool === 'dim') {
    const tapLike = polylineLength(raw) * doc.view.scale < 8 || dist(raw[0], raw[raw.length - 1]) * doc.view.scale < 14;
    if (dimEdit) { if (tapLike) dimEditTap(raw[0]); return; }
    if (tapLike || dimChain.length) {
      // A tap: add a point to the dimension string (tapping the last one again finishes it).
      const p = dimSnap(raw[0]);
      const last = dimChain[dimChain.length - 1];
      if (last && dist(p, last) * doc.view.scale < 14) { finishDimChain(); return; }
      dimChain.push(p);
      renderOptions(); requestRender();
      return;
    }
    const a = dimSnap(raw[0]), b = dimSnap(raw[raw.length - 1]);
    if (dist(a, b) * doc.view.scale < 8) return;
    // Nearly square to a grid: measure straight along that grid direction.
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const tol = shiftHeld ? Math.PI / 4 + 1e-6 : (Math.max(prefs.feel.angleTol || 0, 8) * Math.PI) / 180;
    let axis = null;
    for (const g of gridList()) for (let k = 0; k < 4; k++) {
      const c = g.angle + (k * Math.PI) / 2;
      if (Math.abs(Math.atan2(Math.sin(ang - c), Math.cos(ang - c))) < tol) axis = [Math.cos(c), Math.sin(c)];
    }
    const el = { id: uid(), type: 'dim', a, b, off: 0, ...(axis ? { axis } : {}) };
    commit([...doc.elements, el]);
    dimLast = el.id; renderOptions();
    toast('Drag the dimension line to move it off the points');
    return;
  }
  if (prefs.tool === 'line') {
    // A small "V" drawn at a line's end turns into an arrowhead.
    const lines = doc.elements.filter((x) => x.type === 'line');
    const hit = detectArrowhead(raw, sctx, lines);
    if (hit) {
      commit(doc.elements.map((x) => (x.id === hit.id ? { ...x, [hit.end === 'end' ? 'arrowEnd' : 'arrowStart']: true } : x)));
      toast('Arrowhead added');
      return;
    }
  }
  const result = interpretStroke(raw, strokeKind(), sctx);
  if (!result) return;
  // a line drawn across an elevation window's glass: a mullion
  if (prefs.tool === 'line') {
    if (liveMullion(result.pts)) return;
    const m = mullionFromStroke(doc.elements, result.pts); if (m) { addMullion(m); return; }
  }
  // shortest stroke kept: 14 px on screen, but never more than 1 1/2" (walls: their thickness)
  const minLen = Math.max(Math.min(14 / doc.view.scale, 1), prefs.tool === 'wall' ? prefs.wallThick : 0);
  if (polylineLength(result.pts) < minLen) return; // an accidental touch, not a stroke
  if (contourMode && prefs.tool === 'line') { const pts = result.pts.map((q) => [q[0], q[1]]); if (contourMode === 'revise') reviseContour(pts); else setTimeout(() => addContour(pts), 0); return; }
  if (prefs.tool === 'wall' && !prefs.wallPartial) ensureCeiling();
  // (a short stroke that snapped back onto itself: nothing to keep)
  {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of result.pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    if (Math.hypot(x1 - x0, y1 - y0) < minLen) return;
  }
  if (!result.closed) {
    const targets = prefs.tool === 'wall'
      ? doc.elements.filter((x) => x.type === 'wall').map((w) => ({ pts: wallCenter(w), h: w.thick / 2 }))
      : doc.elements.filter((x) => x.type === 'line').map((l) => ({ pts: l.pts, h: 0 }));
    // (a wall drawn by a face already snapped to the faces it meets: its ends stay put)
    if (!freeHeld && !(prefs.tool === 'wall' && prefs.wallJust !== 'center')) result.pts = fitEndsToTargets(result.pts, targets, joinReach());
  }
  const reach = joinReach();
  // A stroke worked backwards keeps its body on the side you drew it.
  const just = result.reversed && prefs.wallJust !== 'center' ? (prefs.wallJust === 'left' ? 'right' : 'left') : prefs.wallJust;
  const skel = result.skel ? syncSkel(result.skel, result.pts) : null;
  const el = prefs.tool === 'wall'
    ? { id: uid(), type: 'wall', pts: result.pts, thick: prefs.wallThick, just, sketch: result.sketch, ...(skel ? { skel } : {}), ...(result.curve ? { curve: true } : {}), ...(prefs.wallUnder ? { under: true } : prefs.wallPartial ? { partial: true, h: prefs.partialH || 42 } : {}) }
    : {
      id: uid(), type: 'line', pts: result.pts, weight: prefs.weight, sketch: result.sketch, ...(skel ? { skel } : {}), ...(result.curve ? { curve: true } : {}),
      arrowStart: prefs.arrows === 'start' || prefs.arrows === 'both',
      arrowEnd: prefs.arrows === 'end' || prefs.arrows === 'both',
      ...(prefs.dash !== 'solid' ? { dash: prefs.dash } : {}),
    };
  // Loose ends of existing work near the new stroke reach (or trim) to meet it too.
  const kind = el.type;
  const newTarget = [{ pts: kind === 'wall' ? wallCenter(el) : el.pts, h: kind === 'wall' ? el.thick / 2 : 0 }];
  const allTargets = doc.elements.filter((x) => x.type === kind)
    .map((x) => ({ id: x.id, pts: x.type === 'wall' ? wallCenter(x) : x.pts, h: x.type === 'wall' ? x.thick / 2 : 0 }));
  const others = doc.elements.map((x) => {
    if (x.type !== kind || isClosed(x.pts)) return x;
    const guard = [...allTargets.filter((t) => t.id !== x.id), ...newTarget];
    let pts = x.pts;
    if (kind === 'wall' && x.just !== 'center') return x; // face-drawn walls: leave their stroke alone
    pts = fitEndsToTargets(pts, newTarget, reach, guard);
    if (pts === x.pts || pts.length === x.pts.length && pts.every((p, i) => p === x.pts[i])) return x;
    return x.skel ? { ...x, pts, skel: syncSkel(x.skel, pts) } : { ...x, pts };
  });
  // (the length box goes on the run the stroke ended with)
  const endP = result.reversed ? el.pts[0] : el.pts[el.pts.length - 1];
  // A straight stroke that turns is cut at each turn, so a stray tail (or any leg) can be
  // picked and deleted on its own: lines into one piece per run; a wall loses only a
  // short tail at either end (its legs stay one wall, so its corners stay clean).
  // Each new (or merged) centred wall is then kept by its outer face (faceWall).
  const pieces = splitAtTurns(el, result);
  let list = others, boxAt = null;
  for (const pc of pieces) {
    const ends = pieces.length === 1 || pc === pieces[0] || pc === pieces[pieces.length - 1];
    const mm = ends ? mergeContinuation(pc, list) : null;
    const made = mm ? mm.merged : pc;
    // which end of it is where the stroke finished (checked before a wall moves to its face)
    const n = made.pts.length;
    const atEnd = dist(made.pts[n - 1], endP) < 0.01 ? true : dist(made.pts[0], endP) < 0.01 ? false : null;
    const fin = faceWall(made);
    if (atEnd != null && !fin.curve) boxAt = { id: fin.id, atEnd };
    list = mm
      ? list.map((x) => (x.id === fin.id ? fin : mm.shift && x.type === 'opening' && x.wallId === fin.id ? { ...x, s0: x.s0 + mm.shift, s1: x.s1 + mm.shift } : x))
      : [...list, fin];
  }
  // a new wall that makes a corner with another's end: both ends meet on the centrelines
  if (el.type === 'wall' && prefs.wallJust === 'center') { // (a wall drawn by a face stays where its face was drawn)
    const ids = new Set(list.filter((x) => !others.includes(x)).map((x) => x.id));
    list = meetCornersIn(list, ids);
  }
  commit(list);
  if (boxAt && !result.closed && !result.curve) openLenBox(boxAt.id, boxAt.atEnd);
}

function splitAtTurns(el, result) {
  if (result.closed || result.curve || !el.pts || el.pts.length < 3) return [el];
  const P = el.pts.map((p) => [p[0], p[1]]), n = P.length;
  const piece = (pts, first, last) => {
    const x = { ...el, id: first ? el.id : uid(), pts };
    if (el.type === 'line') { x.arrowStart = first && el.arrowStart; x.arrowEnd = last && el.arrowEnd; }
    return x;
  };
  if (el.type === 'line') return P.slice(1).map((q, i) => piece([P[i], q], i === 0, i === n - 2));
  // walls: a short end run (a tail) comes off as its own piece
  const runL = (i) => dist(P[i], P[i + 1]);
  const tail = (i, j) => runL(i) < Math.max(18, 0.25 * runL(j));
  let a = 0, b = n - 1;
  const out = [];
  if (n >= 3 && tail(0, 1)) { out.push(piece([P[0], P[1]], true, false)); a = 1; }
  const tailEnd = n - a >= 3 && tail(n - 2, n - 3);
  if (tailEnd) b = n - 2;
  out.push(piece(P.slice(a, b + 1), a === 0, !tailEnd));
  if (tailEnd) out.push(piece([P[n - 2], P[n - 1]], false, true));
  return out.length > 1 ? out : [el];
}

// How far an end may reach or trim to meet a wall: follows the Snap reach setting.
const joinReach = () => (prefs.feel.snapPx * 1.25) / doc.view.scale;

// Freehand ends rarely land exactly on the wall they're aimed at. An end that
// runs a little past a wall is trimmed back to it; an end that stops a little
// short is extended to meet it.
function fitEndsToTargets(pts, targets, reach, guard = targets) {
  if (!targets.length || pts.length < 2 || reach <= 0) return pts;
  const segHit = (p1, p2, q1, q2) => {
    const r = [p2[0] - p1[0], p2[1] - p1[1]], s = [q2[0] - q1[0], q2[1] - q1[1]];
    const den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) < 1e-9) return null;
    const w = [q1[0] - p1[0], q1[1] - p1[1]];
    const t = (w[0] * s[1] - w[1] * s[0]) / den, u = (w[0] * r[1] - w[1] * r[0]) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
  };
  const fixEnd = (path) => {
    // path runs toward the end we are fixing (last point).
    const n = path.length;
    // 1. Trim: last crossing of a target within `reach` of the end.
    let acc = 0;
    for (let i = n - 1; i > 0 && acc <= reach; i--) {
      const a = path[i - 1], b = path[i];
      let bestT = null;
      for (const { pts: tp } of targets) for (let k = 1; k < tp.length; k++) {
        const t = segHit(a, b, tp[k - 1], tp[k]);
        if (t != null && (bestT == null || t > bestT)) bestT = t;
      }
      if (bestT != null) {
        const hit = [a[0] + (b[0] - a[0]) * bestT, a[1] + (b[1] - a[1]) * bestT];
        const rest = (1 - bestT) * dist(a, b) + acc;
        if (rest > 0.5 && rest <= reach && i - 1 >= 0) return [...path.slice(0, i), hit];
        if (rest <= 0.5) return path; // already ends right on it
        break;                        // that crossing is too far back to be an overshoot
      }
      acc += dist(a, b);
    }
    // 2. Extend: carry on in the end's direction until a target, if close.
    const tip = path[n - 1];
    if (guard.some((tp) => closestOnPolyline(tip, tp.pts).d <= tp.h + 1 / doc.view.scale)) return path; // already joined
    let k = n - 2, back = 0;
    while (k > 0 && back < 10 / doc.view.scale) { back += dist(path[k], path[k + 1]); k--; }
    const e = path[n - 1], d0 = [e[0] - path[k][0], e[1] - path[k][1]], L = Math.hypot(d0[0], d0[1]);
    if (L < 1e-6) return path;
    const far = [e[0] + (d0[0] / L) * reach, e[1] + (d0[1] / L) * reach];
    let best = null;
    for (const { pts: tp } of targets) for (let j = 1; j < tp.length; j++) {
      const t = segHit(e, far, tp[j - 1], tp[j]);
      if (t != null && t > 1e-6 && (best == null || t < best)) best = t;
    }
    if (best == null) return path;
    const hitP = [e[0] + (far[0] - e[0]) * best, e[1] + (far[1] - e[1]) * best];
    // straight on: move the end itself rather than adding a point
    if (n >= 2) {
      const a = path[n - 2], u1 = norm2(e, a), u2 = norm2(hitP, e);
      if (u1[0] * u2[0] + u1[1] * u2[1] > 0.9995) return [...path.slice(0, n - 1), hitP];
    }
    return [...path, hitP];
  };
  let out = fixEnd(pts.map((p) => p.slice()));
  out = fixEnd(out.slice().reverse()).reverse();
  return out;
}

function eraseAt(wp) {
  const R = ERASE_PX / doc.view.scale;
  const byId = byIdMap();
  for (const el of doc.elements) {
    if (el.type === 'elev') {
      // a live elevation's projected lines are hidden one by one (Select it to bring them back)
      for (const l of elevView(el).lines) if (closestOnPolyline(wp, l.pts).d < R) erasingKeys.add(`${el.id}|${l.key}`);
      continue;
    }
    if (el.type === 'fill' || el.type === 'area' || erasing.has(el.id)) continue; // fills via Select/Fill; areas via the Area tool
    if (hitDistance(el, wp, byId) < R) erasing.add(el.id);
  }
}

// ---------- text tool ----------
let textEdit = null; // the note being written/edited: { id?, p, text, h, bold, angle }
const textPanel = $('#text-editor');
const teText = $('#te-text');
function textTap(wp) {
  const hit = doc.elements.filter((e) => e.type === 'text').find((e) => hitDistance(e, wp) <= 8 / doc.view.scale);
  if (hit) { openTextEditor({ ...hit }); return; }
  const inc = doc.grid.snap || 0;
  const p = inc ? [Math.round(wp[0] / inc) * inc, Math.round(wp[1] / inc) * inc] : wp;
  openTextEditor({ p, text: '', h: prefs.textH, bold: prefs.textBold, angle: 0 });
}
function openTextEditor(state) {
  textEdit = state;
  teText.value = state.text || '';
  $('#te-delete').hidden = !state.id;
  syncTextPanel();
  textPanel.hidden = false;
  teText.focus(); // keyboard, or write straight into the box with the Pencil (Scribble)
  requestRender();
}
function syncTextPanel() {
  if (!textEdit) return;
  $('#te-size').querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.v === textEdit.h));
  $('#te-bold').classList.toggle('on', !!textEdit.bold);
}
function closeTextEditor() { stopKeyRepeat(); textEdit = null; textPanel.hidden = true; teText.blur(); requestRender(); }
// Uppercase, with accents dropped (Î → I): the lettering has plain capitals only.
const noteText = (v) => (v || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
teText.addEventListener('input', () => { if (textEdit) { textEdit.text = noteText(teText.value); requestRender(); } });
$('#te-size').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
  if (!textEdit) return;
  textEdit.h = +b.dataset.v; prefs.textH = textEdit.h; savePrefs(); syncTextPanel(); requestRender();
}));
$('#te-bold').addEventListener('click', () => {
  if (!textEdit) return;
  textEdit.bold = !textEdit.bold; prefs.textBold = textEdit.bold; savePrefs(); syncTextPanel(); requestRender();
});
$('#te-done').addEventListener('click', () => {
  if (!textEdit) return;
  const t = textEdit, text = noteText(teText.value).replace(/\s+$/, '');
  closeTextEditor();
  if (t.id) {
    commit(text ? doc.elements.map((e) => (e.id === t.id ? { ...e, text, h: t.h, bold: t.bold } : e)) : doc.elements.filter((e) => e.id !== t.id));
  } else if (text) {
    commit([...doc.elements, { id: uid(), type: 'text', p: t.p, text, h: t.h, bold: !!t.bold, angle: t.angle || 0 }]);
  }
  renderOptions();
});
$('#te-cancel').addEventListener('click', closeTextEditor);
// Editing keys (◀ ▶ ⌫ Clear), handy with the Pencil when no keyboard is up. They act on pointerdown and cancel
// the touch: on iPad a cancelled Pencil tap never becomes a click, and an uncancelled one near the box can be
// taken by Scribble as a written dot or "i". Cancelling also keeps the cursor in the box. ⌫ ◀ ▶ repeat when held.
let keyTimer = null;
function editKey(k) {
  if (!textEdit) return;
  const v = teText.value;
  let a = teText.selectionStart ?? v.length, b = teText.selectionEnd ?? v.length;
  if (k === 'left') a = b = Math.max(0, (a === b ? a - 1 : a));
  else if (k === 'right') a = b = Math.min(v.length, (a === b ? b + 1 : b));
  else if (k === 'clear') { teText.value = ''; a = b = 0; }
  else if (k === 'back') {
    if (a === b) { if (a === 0) return; a -= 1; }
    teText.value = v.slice(0, a) + v.slice(b); b = a;
  }
  try { teText.setSelectionRange(a, b); } catch (_) {}
  textEdit.text = noteText(teText.value); requestRender();
}
function stopKeyRepeat() { clearTimeout(keyTimer); keyTimer = null; }
$('#te-keys').querySelectorAll('button').forEach((btn) => {
  const k = btn.dataset.k;
  const press = (e) => {
    e.preventDefault();
    stopKeyRepeat();
    editKey(k);
    if (k === 'clear') return;
    const repeat = (ms) => { keyTimer = setTimeout(() => { editKey(k); repeat(70); }, ms); };
    repeat(450);
  };
  btn.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  btn.addEventListener('pointerdown', press);
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, stopKeyRepeat);
});
$('#te-delete').addEventListener('click', () => {
  if (!textEdit || !textEdit.id) return;
  const id = textEdit.id; closeTextEditor();
  commit(doc.elements.filter((e) => e.id !== id));
});
textPanel.addEventListener('pointerdown', (e) => e.stopPropagation());

// ---------- furniture tool ----------
let furnHover = null;
const furnPanel = $('#furn-panel');
function furnSnap(wp) {
  const inc = freeHeld ? 0 : doc.grid.snap || 0;
  return inc ? [Math.round(wp[0] / inc) * inc, Math.round(wp[1] / inc) * inc] : wp;
}
function placeFurniture(wp) {
  const it = findItem(prefs.furnItem) || CATALOG[0].items[0];
  if (it.kind === 'scalebar') {
    // a scale bar: it reads the scale of the sheet it's placed on
    const el = { id: uid(), type: 'scalebar', p: furnSnap(wp) };
    commit([...doc.elements, el]);
    setTool('select'); selection.add(el.id); renderOptions(); requestRender();
    toast('Scale placed: it shows the scale of the sheet it sits on (set in Export)', 4500);
    return;
  }
  // (a north arrow comes in pointing north, as set for the drawing)
  const el = { id: uid(), type: 'furn', kind: it.kind, name: it.name, p: furnSnap(wp), w: it.w, d: it.d, angle: it.kind === 'north' ? ((doc.north || 0) * Math.PI) / 180 : 0 };
  commit([...doc.elements, el]);
  // ready to move and turn: switch to Select with the new piece selected
  setTool('select');
  selection.add(el.id);
  renderOptions(); requestRender();
}
// The Library: plan pieces (furniture, fixtures, plants, symbols) and elevation pieces (windows, doors).
bindSeg($('#lib-tabs'), () => prefs.libTab || 'plan', (v) => { prefs.libTab = v; savePrefs(); buildFurnPanel(); });
function buildFurnPanel() {
  const list = $('#furn-list');
  list.innerHTML = '';
  $('#lib-tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === (prefs.libTab || 'plan')));
  for (const g of prefs.libTab === 'elev' ? ELEV_CATALOG : CATALOG) {
    const h = document.createElement('h4'); h.textContent = g.group; list.append(h);
    const grid = document.createElement('div'); grid.className = 'furn-grid';
    for (const it of g.items) {
      const b = document.createElement('button');
      b.className = 'furn-item' + (prefs.furnItem === it.name ? ' on' : '');
      const cv = document.createElement('canvas');
      const dpr2 = window.devicePixelRatio || 1;
      cv.width = 100 * dpr2; cv.height = 70 * dpr2;
      const g2 = cv.getContext('2d');
      const k = Math.min(86 / it.w, 56 / it.d);
      g2.setTransform(dpr2 * k, 0, 0, dpr2 * k, 50 * dpr2, 35 * dpr2);
      g2.strokeStyle = '#e9f0fb'; g2.lineWidth = 1.2 / k;
      drawPiece(g2, it.kind, it.w, it.d);
      const t = document.createElement('span'); t.textContent = `${it.name}`;
      const sz = document.createElement('small'); sz.textContent = `${formatInches(it.w)} × ${formatInches(it.d)}`; sz.style.color = 'var(--muted)';
      b.append(cv, t, sz);
      b.addEventListener('click', () => { prefs.furnItem = it.name; savePrefs(); furnPanel.hidden = true; renderOptions(); toast(`Tap to place: ${it.name}`); });
      grid.append(b);
    }
    list.append(grid);
  }
}
function openFurnPanel() { buildFurnPanel(); closePopovers(); furnPanel.hidden = false; }
furnPanel.addEventListener('pointerdown', (e) => e.stopPropagation());

// ---------- ceiling tool ----------
// Ceiling areas: where a ceiling isn't the floor's ceiling height (or the roof's underside). Made by
// tapping a room, or by tracing corners. Each is flat at a height, follows the roof, or slopes up
// from one of its edges (its low edge) at a pitch. Seen only while the Ceiling tool is on.
let ceilPts = [];      // corners traced so far
let ceilPick = null;   // the ceiling area picked
let ceilLowTap = false; // picking a sloped ceiling's low edge
const ceilFloorH = () => { const f = curFloor(); return f && f.height > 0 ? f.height : prefs.lastCeiling || 108; };
function ceilLabel(c) {
  return c.kind === 'roof' ? 'CLG follows roof' : c.kind === 'sloped' ? `CLG ${formatInches(c.h || 96)} sloping ${c.pitch || 0}:12` : `CLG ${formatInches(c.h || 96)}`;
}
function makeCeiling(pts) {
  const a = prompt('Ceiling height here (flat; you can make it follow the roof or slope after)', formatInches(prefs.ceilH || ceilFloorH()));
  const h = a == null ? null : parseLength(a);
  if (!(h > 0)) return;
  prefs.ceilH = h; savePrefs();
  const el = { id: uid(), type: 'ceiling', pts, kind: 'flat', h };
  commit([...doc.elements, el]);
  ceilPick = el.id; ceilPts = [];
  renderOptions(); requestRender();
}
// An "Open to below" area: no floor there (the floor below rises to what's above it)
function makeVoid(pts) {
  const el = { id: uid(), type: 'void', pts };
  commit([...doc.elements, el]);
  ceilPick = el.id; ceilPts = [];
  renderOptions(); requestRender();
  toast('Open to below: no floor here in 3D; the walls below it rise to the roof or ceiling above', 4500);
}
const makeCeilOrVoid = (pts) => (prefs.ceilMake === 'open' ? makeVoid(pts) : makeCeiling(pts));
function ceilTap(wp) {
  const cur = doc.elements.find((e) => e.id === ceilPick && e.type === 'ceiling');
  if (cur && ceilLowTap) {
    // the edge nearest the tap is the low side
    let best = -1, bd = Infinity;
    cur.pts.forEach((a, i) => { const b = cur.pts[(i + 1) % cur.pts.length], d = closestOnPolyline(wp, [a, b]).d; if (d < bd) { bd = d; best = i; } });
    ceilLowTap = false;
    if (best >= 0 && bd * doc.view.scale < 40) commit(doc.elements.map((e) => (e.id === cur.id ? { ...e, low: best } : e)));
    renderOptions(); requestRender(); return;
  }
  if (ceilPts.length) {
    const p = dimSnap(wp);
    if (ceilPts.length >= 3 && dist(p, ceilPts[0]) * doc.view.scale < 14) { makeCeilOrVoid(ceilPts.slice()); return; }
    ceilPts.push(p); renderOptions(); requestRender(); return;
  }
  const want = prefs.ceilMake === 'open' ? 'void' : 'ceiling';
  const hit = [...doc.elements].reverse().find((e) => e.type === want && pointInPolygon(wp, e.pts));
  if (hit) { ceilPick = ceilPick === hit.id ? null : hit.id; renderOptions(); requestRender(); return; }
  ceilPick = null;
  if (prefs.ceilTrace) { ceilPts = [dimSnap(wp)]; renderOptions(); requestRender(); return; }
  const room = computeRoom(doc.elements, wp);
  if (!room) { toast('No closed room here: walls must enclose it. Or switch to Trace corners.'); renderOptions(); return; }
  makeCeilOrVoid(room.pts.map((q) => [q[0], q[1]]));
}

// ---------- area tool ----------
let areaPts = [];      // corners tapped so far
let areaDrag = null;   // dragging a corner of the selected area { id, idx }
function areaTap(wp) {
  if (!areaPts.length) {
    const hit = [...doc.elements].reverse().find((e) => e.type === 'area' && pointInPolygon(wp, e.pts));
    if (hit) { selection.clear(); selection.add(hit.id); renderOptions(); requestRender(); return; }
    selection.clear();
  }
  const p = dimSnap(wp);
  if (areaPts.length >= 3 && dist(p, areaPts[0]) * doc.view.scale < 14) { finishArea(); return; }
  areaPts.push(p);
  renderOptions(); requestRender();
}
function finishArea() {
  if (patioMode) {
    patioMode = false;
    if (areaPts.length >= 3) {
      const level = askPatioLevel(prefs.patioLevel ?? -8);
      if (level != null) {
        prefs.patioLevel = level; savePrefs();
        const pts = areaPts.slice();
        const el = { id: uid(), type: 'patio', pts, level, slope: prefs.patioSlope ?? 0.25, high: defaultHighEdge(pts, doc.elements.filter((e) => e.type === 'wall')), thick: 4 };
        commit([...doc.elements, el]);
        areaPts = []; setTool('select'); selection.clear(); selection.add(el.id);
        toast('Patio added, sloping away from the house. Set its level, slope and its high edge (along the house) above.', 5000);
        renderOptions(); requestRender(); return;
      }
    }
    areaPts = []; setTool('select'); renderOptions(); requestRender();
    return;
  }
  if (zoneMode) {
    zoneMode = false;
    if (areaPts.length >= 3) {
      const level = askLevel('Floor level of this zone, from this floor (e.g. -1\'4")', -8);
      if (level != null) {
        const name = prompt('Name for the zone (optional)', '') || '';
        commit([...doc.elements, { id: uid(), type: 'zone', pts: areaPts.slice(), level, name: name.trim() }]);
      }
    }
    areaPts = []; setTool('select'); renderOptions(); requestRender(); openLevelsPanel();
    return;
  }
  if (areaPts.length >= 3) {
    const el = { id: uid(), type: 'area', pts: areaPts.slice(), name: '', pinned: false };
    commit([...doc.elements, el]);
    selection.clear(); selection.add(el.id);
    toast(`Area: ${areaLabel(el).replace('\n', ' · ')}`, 4000);
  }
  areaPts = [];
  renderOptions(); requestRender();
}
function selectedArea() {
  const id = [...selection][0];
  const el = id && doc.elements.find((e) => e.id === id);
  return el && el.type === 'area' ? el : null;
}

// ---------- roof tool ----------
// A roof is traced along the outside of the walls it sits on (its plate line), corner by corner;
// it must be convex (a rectangle, say): overlapping roofs make L and T shapes, with valleys where
// they meet. Tap a roof to pick it; with one picked, tap one of its edges to make it a gable or an eave.
let roofPts = [];
let roofPick = null; // id of the roof being set up
let roofDrag = null; // dragging a corner of the picked roof { id, idx, sp, wp, moving, d }
let roofEdge = null; // and the edge of it picked (its index), if any
let roofCorner = null; // { id, idx }: a corner of it tapped (to delete)
let roofMixed = null; // id of the roof whose edges are being set one by one (parapet or overhang)
let roofTapPar = true; // with Mixed edges: a tap on an edge switches its parapet (else it sets the low side / gable end)
function roofTap(wp) {
  const R = 14 / doc.view.scale;
  const roofs = doc.elements.filter((e) => e.type === 'roof');
  if (!roofPts.length) {
    // an edge of the picked roof: eave ↔ gable
    const cur = roofs.find((r) => r.id === roofPick);
    if (cur) {
      // one of its edges: pick it (its kind and parapet are then set above)
      const P = cur.pts;
      for (let i = 0; i < P.length; i++) {
        if (closestOnPolyline(wp, [P[i], P[(i + 1) % P.length]]).d < R) {
          const form = roofForm(cur);
          // mixed edges: a parapet on this edge or not (an overhang)
          if (roofMixed === cur.id && form !== 'custom' && (roofTapPar || !(form === 'shed' || form === 'gable'))) {
            const es = P.map((_, k) => ({ ...((cur.edges || [])[k] || {}), kind: edgeKind((cur.edges || [])[k]) }));
            es[i].parapet = !es[i].parapet; if (!es[i].parapet) delete es[i].parapet;
            commit(doc.elements.map((e) => (e.id === cur.id ? { ...e, edges: es } : e)));
            roofEdge = null; renderOptions(); requestRender(); return;
          }
          // low slope: the edge it slopes down to; gable: a gable end or not; otherwise: set that edge on its own
          if (form === 'shed' || form === 'gable') {
            { const r1 = shapeRoof(cur, form, form === 'shed' ? { low: i } : { toggle: i }); if (!roofShapeOK(r1)) refuseRoof(r1); else commit(doc.elements.map((e) => (e.id === cur.id ? r1 : e))); }
            roofEdge = null;
          } else roofEdge = roofEdge === i ? null : i;
          renderOptions(); requestRender(); return;
        }
      }
    }
    // a roof: pick it
    // (inside it, or on one of its edges)
    const hit = roofs.find((r) => roofGeometry(r).inside(wp)) || roofs.find((r) => { const e = roofGeometry(r).eave || []; return closestOnPolyline(wp, [...r.pts, r.pts[0]]).d < R || (e.length > 2 && closestOnPolyline(wp, [...e, e[0]]).d < R); });
    if (hit) { if (hit.id !== roofPick) { roofMixed = roofEdgeMode(hit) === 'mixed' ? hit.id : null; roofTapPar = true; } roofPick = hit.id; roofEdge = null; roofCorner = null; renderOptions(); requestRender(); return; }
    roofPick = null; roofEdge = null; roofCorner = null;
  }
  // (a wall's corner first, from farther off, as when dragging a roof's corner)
  let p = null;
  if (!freeHeld) { const Rw = Math.max(prefs.feel.snapPx * 2.5, 40) / doc.view.scale; let bd = Rw; for (const q of dimTargets().wallCorners || []) { const dd = dist(wp, q); if (dd < bd) { bd = dd; p = [q[0], q[1]]; } } }
  if (!p) p = dimSnap(wp);
  if (roofPts.length >= 3 && dist(p, roofPts[0]) * doc.view.scale < 16) { finishRoof(); return; }
  // (a second tap on the corner just placed, e.g. a double-registered tap, isn't another corner)
  if (roofPts.length && dist(p, roofPts[roofPts.length - 1]) * doc.view.scale < 8) return;
  roofPts.push(p);
  renderOptions(); requestRender();
}
// A roof's form, picked for the whole roof: 'hip' (eaves all round), 'gable' (gable ends), 'shed' (low
// slope: down to one edge), 'flat', or 'custom' (each edge set on its own). Older roofs: from their edges.
function roofForm(r) {
  if (r.form) return r.form;
  const k = r.pts.map((_, i) => edgeKind((r.edges || [])[i])), nE = k.filter((x) => x === 'eave').length;
  return !nE ? 'flat' : nE === k.length ? 'hip' : nE === 1 ? 'shed' : 'gable';
}
// Overhangs or parapets all round (or a mix, set edge by edge)
function roofEdgeMode(r) {
  const ps = r.pts.map((_, i) => !!((r.edges || [])[i] || {}).parapet);
  return ps.every(Boolean) ? 'parapet' : ps.some(Boolean) ? 'mixed' : 'overhang';
}
// The roof with its edges remade for a form (and low edge / gable ends), keeping parapets as they are.
function shapeRoof(r0, form, opts = {}) {
  const r = dedupeRoof(r0);
  const P = r.pts, n = P.length, len = (i) => dist(P[i], P[(i + 1) % n]);
  const old = P.map((_, i) => (r.edges || [])[i] || {});
  const parapet = opts.parapet ?? (roofEdgeMode(r) === 'parapet');
  const keep = form === 'custom' || (opts.parapet == null && roofEdgeMode(r) === 'mixed'); // each edge's parapet as it is
  let kinds;
  let low = r.low;
  if (form === 'hip') kinds = P.map(() => 'eave');
  else if (form === 'flat') kinds = P.map(() => 'gable');
  else if (form === 'shed') {
    if (opts.low != null) low = opts.low;
    if (low == null || low >= n) { low = 0; for (let i = 1; i < n; i++) if (len(i) > len(low)) low = i; } // the longest edge
    kinds = P.map((_, i) => (i === low ? 'eave' : 'gable'));
  } else if (form === 'gable') {
    if (opts.toggle != null) kinds = old.map((e, i) => (i === opts.toggle ? (edgeKind(e) === 'gable' ? 'eave' : 'gable') : edgeKind(e)));
    else if (roofForm(r) === 'gable') kinds = old.map(edgeKind);
    else if (n === 4) { const g = len(0) + len(2) <= len(1) + len(3) ? [0, 2] : [1, 3]; kinds = P.map((_, i) => (g.includes(i) ? 'gable' : 'eave')); }
    else { let s0 = 0; for (let i = 1; i < n; i++) if (len(i) < len(s0)) s0 = i; kinds = P.map((_, i) => (i === s0 ? 'gable' : 'eave')); }
  } else kinds = old.map(edgeKind);
  const edges = kinds.map((kind, i) => {
    const e = { kind };
    if (keep ? old[i].parapet : parapet) e.parapet = true;
    if (keep && old[i].ph) e.ph = old[i].ph;
    return e;
  });
  const out = { ...r, form, edges };
  if (form === 'shed') out.low = low; else delete out.low;
  // a low-slope roof starts at 1/4" in 12; the steep forms at the usual pitch
  if (form === 'shed' && (r.pitch ?? 4) > 2) out.pitch = 0.25;
  if ((form === 'hip' || form === 'gable') && (r.pitch ?? 4) < 2) out.pitch = prefs.roofPitch >= 2 ? prefs.roofPitch : 4;
  return out;
}
// Where a dragged roof corner lands: a wall corner or face nearby (not this roof's own corners
// or edges, which would hold it where it was), else the grid. Q, held: exactly where the Pencil is.
// Wall corners come first, from farther off, and hold: once on one, the corner stays there until
// the finger is well away from it (st: the drag's own state, which keeps the corner it's on).
function roofCornerSnap(p, roof, st = {}) {
  if (freeHeld) { st.lock = null; return [p[0], p[1]]; }
  const own = [...roof.pts, ...roofGeometry(roof).eave];
  const mine = (q) => own.some((o) => Math.abs(o[0] - q[0]) < 0.01 && Math.abs(o[1] - q[1]) < 0.01);
  const s = doc.view.scale;
  const Rc = Math.max(prefs.feel.snapPx * 1.5, 24) / s, Re = Math.max(prefs.feel.snapPx, 14) / s, Rw = Math.max(prefs.feel.snapPx * 2.5, 40) / s;
  const { corners, edges, wallCorners } = dimTargets();
  // (a wall corner counts even where this roof's corner already is: so it can go back onto it)
  let best = null;
  for (const q of wallCorners || []) { const d = dist(p, q); if (d < Rw && (!best || d < best.d)) best = { q, d }; }
  // held: unless another wall corner is clearly nearer (the wall's other face, a few inches off)
  if (st.lock) { const dl = dist(p, st.lock); if (dl < Rw * 1.6 && !(best && best.d < dl * 0.5)) return [st.lock[0], st.lock[1]]; }
  st.lock = null;
  if (best) { st.lock = best.q; return [best.q[0], best.q[1]]; }
  best = null;
  for (const q of corners) { if (mine(q)) continue; const d = dist(p, q); if (d < Rc && (!best || d < best.d)) best = { q, d }; }
  if (best) return [best.q[0], best.q[1]];
  for (const e of edges) { if (e.some(mine)) continue; const c = closestOnPolyline(p, e); if (c.d < Re && (!best || c.d < best.d)) best = { q: c.point, d: c.d }; }
  if (best) return [best.q[0], best.q[1]];
  return snapPoint(p, { ...buildSnapCtx(null, 'line'), walls: [], endpoints: [] }, { allowPaths: false }).point;
}
// No inside corners (turning the same way at every corner)
// The corners of an outline that turn inward (against the way it goes round), nearly straight ones aside
function insideCorners(P) {
  let a = 0;
  for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; }
  const out = [];
  for (let i = 0; i < P.length; i++) {
    const o = P[(i - 1 + P.length) % P.length], b = P[i], c = P[(i + 1) % P.length];
    const z = (b[0] - o[0]) * (c[1] - b[1]) - (b[1] - o[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 0.01 * Math.hypot(b[0] - o[0], b[1] - o[1]) * Math.hypot(c[0] - b[0], c[1] - b[1])) continue;
    if (Math.sign(z) !== Math.sign(a)) out.push(i);
  }
  return out;
}
let roofBad = null; // { pts, live, until }: a roof's inside corners, shown in red
function markRoofBad(P, live) {
  const bad = P ? insideCorners(P) : [];
  roofBad = bad.length ? { pts: bad.map((i) => P[i]), live, until: performance.now() + 6000 } : null;
  if (roofBad && !live) setTimeout(requestRender, 6100);
}
// Whether a roof's outline works for its form: a low-slope (shed) or flat roof is one plane, any outline
// will do; with two or more sloping edges (hips, gables) the planes meet in hips and ridges, which need
// every corner turning out (an L is two roofs, overlapped)
function roofShapeOK(r) {
  const sloped = r.pts.filter((_, i) => edgeKind((r.edges || [])[i]) === 'eave').length;
  return sloped <= 1 || convexPoly(r.pts);
}
const ROOF_INSIDE_MSG = 'A hip or gable roof can\'t turn inward (the corner circled in red). Make it low slope or flat, or overlap two roofs for an L.';
function refuseRoof(r) { markRoofBad(r.pts, false); toast(ROOF_INSIDE_MSG, 6000); requestRender(); }
// A roof without doubled corners (two taps on one spot leave a corner twice, with an edge of no
// length between them, which reads as a corner turning inward): each doubled corner kept once,
// with the edge that leaves it.
function dedupeRoof(r) {
  if (!r || !r.pts) return r;
  const P = r.pts, E = r.edges || [];
  const keep = P.map((q, i) => dist(q, P[(i + 1) % P.length]) >= 0.5);
  if (keep.every(Boolean) || keep.filter(Boolean).length < 3) return r;
  return { ...r, pts: P.filter((_, i) => keep[i]), ...(r.edges ? { edges: E.filter((_, i) => keep[i]) } : {}) };
}
function convexPoly(P0) {
  const P = P0.filter((q, i) => dist(q, P0[(i + 1) % P0.length]) >= 0.5);
  let sg = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length], c = P[(i + 2) % P.length];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 0.01 * Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1])) continue; // (nearly straight on)
    if (sg && Math.sign(z) !== sg) return false;
    sg = Math.sign(z);
  }
  return true;
}
function finishRoof() {
  if (roofPts.length >= 3) {
    const real = doc.floors.filter((x) => !x.roof);
    const f = curFloor().roof ? real.reduce((a, b) => ((b.level || 0) > (a.level || 0) ? b : a), real[0]) : curFloor();
    let plate = (f.level || 0) + (f.height > 0 ? f.height : prefs.elevH || 108);
    { // (each roof asks where it sits: its plate, prefilled with the floor's ceiling height)
      const dl = mainLevel();
      const n = askLevel(`Plate height for this roof: top of the walls it bears on, from the main floor (FF ${fmtElev(dl)})`, plate - dl);
      if (n == null) { roofPts = []; renderOptions(); requestRender(); return; }
      plate = n + dl;
    }
    roofPts = roofPts.filter((q, i) => dist(q, roofPts[(i + 1) % roofPts.length]) >= 0.5);
    let el = { id: uid(), type: 'roof', pts: roofPts.slice(), plate, ceiling: 'default', thick: prefs.roofThick ?? 10, overhang: prefs.roofOverhang ?? 12, pitch: prefs.roofPitch || 4, parapetH: 30, edges: roofPts.map(() => ({ kind: 'eave' })) };
    // (an outline with an inside corner can't be a hip roof: it starts as a low-slope one)
    const inside = !convexPoly(el.pts);
    if (inside) el = { ...shapeRoof(el, 'shed'), form: 'shed', pitch: Math.min(el.pitch, 0.25) };
    commit([...doc.elements, el]);
    roofPick = el.id;
    toast(inside ? 'Roof added as low slope (it has an inside corner). Tap the edge it slopes down to, and set its edges (overhang or parapet) above.' : 'Roof added. Pick its type (hip, gable, low slope, flat) and its edges (overhang or parapet) above.', 6000);
  }
  roofPts = [];
  renderOptions(); requestRender();
}
// ---------- rectangle tool ----------
function rectSnap(p) {
  if (freeHeld) return p;
  // Wall rectangles are drawn by their outside faces, so corners snap to
  // visible wall corners and faces (then the grid), like dimension points.
  if (prefs.rectKind === 'wall') return dimSnap(p);
  return snapPoint(p, buildSnapCtx(null, 'line'), { grid: true }).point;
}
// A floor's ceiling height (full-height walls rise to it): asked when its first wall is drawn.
function ensureCeiling() {
  const f = curFloor();
  if (!f || f.roof || f.height > 0) return;
  const a = prompt(`Ceiling height on ${f.name} (full-height walls rise to it; change it any time in Levels)`, formatInches(prefs.lastCeiling || 108));
  const n = a == null ? null : parseLength(a);
  if (!(n > 0)) return;
  prefs.lastCeiling = n; savePrefs();
  doc.floors = doc.floors.map((x) => (x.id === f.id ? { ...x, height: n } : x));
  scheduleSave(); syncLevelsLabel();
}
function finishRect(a, b) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  if ((x1 - x0) * doc.view.scale < 8 || (y1 - y0) * doc.view.scale < 8) return;
  const wall = prefs.rectKind === 'wall';
  if (wall && (x1 - x0 <= prefs.wallThick * 2 || y1 - y0 <= prefs.wallThick * 2)) { toast('Too small for walls that thick'); return; }
  if (wall) ensureCeiling();
  // Walls: the box you drag is the outside faces; the centreline sits half a wall inside it.
  const h = wall ? prefs.wallThick / 2 : 0;
  const pts = rectPts(a, b, h);
  const el = wall
    ? { id: uid(), type: 'wall', pts, thick: prefs.wallThick, just: 'center', sketch: false }
    : { id: uid(), type: 'line', pts, weight: prefs.weight, sketch: false, ...(prefs.dash !== 'solid' ? { dash: prefs.dash } : {}) };
  commit([...doc.elements, wall ? faceWall(el) : el]);
  openRectBox(el.id, a, b);
}

// ---------- circle and oval (Line tool) ----------
// Each is a closed line of short straight pieces (fine enough to read as round at any size),
// marked circle: true or oval: true so its size can be set again.
// (c: centre, rx along u, ry square to it; u: its long direction, [1, 0] unless turned)
function ovalPts(c, rx, ry, u = [1, 0]) {
  const n = 4 * Math.ceil(Math.max(48, Math.min(180, Math.round(Math.max(rx, ry) * 1.5))) / 4); // (a multiple of 4: a point at each end of the width and depth)
  const w = [-u[1], u[0]], out = [];
  for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2, x = rx * Math.cos(t), y = ry * Math.sin(t); out.push([c[0] + u[0] * x + w[0] * y, c[1] + u[1] * x + w[1] * y]); }
  out.push([out[0][0], out[0][1]]);
  return out;
}
const circlePts = (c, r) => ovalPts(c, r, r);
// its centre and sizes, from its points (so it follows any move or turn): u along the width
function shapeOf(el) {
  const P = el.pts.slice(0, -1), c = [P.reduce((s, q) => s + q[0], 0) / P.length, P.reduce((s, q) => s + q[1], 0) / P.length];
  if (el.circle) return { c, rx: P.reduce((s, q) => s + dist(c, q), 0) / P.length, u: [1, 0] };
  // (an oval's points run from the end of its width (index 0) a quarter of the way round to the end of its depth)
  const p0 = P[0], p1 = P[Math.round(P.length / 4) % P.length], rx = dist(c, p0), ry = dist(c, p1);
  return { c, rx, ry, u: rx > 1e-6 ? [(p0[0] - c[0]) / rx, (p0[1] - c[1]) / rx] : [1, 0] };
}
function finishCircle(c, r) {
  if (r * doc.view.scale < 4) return;
  const el = { id: uid(), type: 'line', pts: circlePts(c, r), circle: true, weight: prefs.weight, sketch: false, ...(prefs.dash !== 'solid' ? { dash: prefs.dash } : {}) };
  commit([...doc.elements, el]);
  openCircBox(el.id);
}
function finishOval(a, b) {
  const w = Math.abs(b[0] - a[0]), d = Math.abs(b[1] - a[1]);
  if (w * doc.view.scale < 8 || d * doc.view.scale < 8) return;
  const el = { id: uid(), type: 'line', pts: ovalPts([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], w / 2, d / 2), oval: true, weight: prefs.weight, sketch: false, ...(prefs.dash !== 'solid' ? { dash: prefs.dash } : {}) };
  commit([...doc.elements, el]);
  openCircBox(el.id);
}
// the size box, under the shape: a circle's diameter, or an oval's width × depth; type, Return
let circEdit = null; // { id }
const circBox = document.createElement('div');
circBox.id = 'circ-box'; circBox.hidden = true;
circBox.innerHTML = '<span class="l1">Diameter</span><input type="text" inputmode="text" autocomplete="off" autocorrect="off" spellcheck="false"><span class="l2">× Depth</span><input type="text" inputmode="text" autocomplete="off" autocorrect="off" spellcheck="false"><button class="btn">Set</button>';
document.body.append(circBox);
const [circD, circD2] = circBox.querySelectorAll('input');
circBox.addEventListener('pointerdown', (e) => e.stopPropagation());
function closeCircBox() { circEdit = null; circBox.hidden = true; circD.blur(); circD2.blur(); }
const q4 = (n) => formatInches(Math.round(n * 4) / 4);
function openCircBox(id) {
  const el = doc.elements.find((x) => x.id === id);
  if (!el) return;
  circEdit = { id };
  const o = shapeOf(el), oval = !el.circle;
  circBox.querySelector('.l1').textContent = oval ? 'Width' : 'Diameter';
  circBox.querySelector('.l2').hidden = circD2.hidden = !oval;
  circD.value = q4(o.rx * 2);
  if (oval) circD2.value = q4(o.ry * 2);
  circBox.hidden = false;
  placeCircBox();
}
function placeCircBox() {
  if (!circEdit) return;
  const el = doc.elements.find((x) => x.id === circEdit.id);
  if (!el) { closeCircBox(); return; }
  const ys = el.pts.map((q) => q[1]), xs = el.pts.map((q) => q[0]);
  const m = toScreen([(Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys)]);
  const rc = canvas.getBoundingClientRect();
  circBox.style.left = `${Math.max(8, Math.min(innerWidth - 400, rc.left + m[0] - 150))}px`;
  circBox.style.top = `${Math.max(8, Math.min(innerHeight - 60, rc.top + m[1] + 16))}px`;
}
function applyCircBox() {
  if (!circEdit) return;
  const el = doc.elements.find((x) => x.id === circEdit.id);
  if (!el) { closeCircBox(); return; }
  const W = parseLength(circD.value), D = el.circle ? W : parseLength(circD2.value);
  if (!W || !D || W <= 0 || D <= 0) { toast('Type sizes like 3\'6, 42 or 3\'-6 1/2"'); return; }
  const o = shapeOf(el);
  commit(doc.elements.map((x) => (x.id === el.id ? { ...x, pts: ovalPts(o.c, W / 2, D / 2, o.u) } : x)));
  toast(el.circle ? `Diameter ${formatInches(W)}` : `Set to ${formatInches(W)} × ${formatInches(D)}`);
  closeCircBox(); requestRender();
}
for (const inp of [circD, circD2]) inp.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') { e.preventDefault(); applyCircBox(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeCircBox(); }
});
circBox.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); applyCircBox(); });

// A wall drawn by its centreline is kept by its outer face (the longer one: outside its turns,
// round the outside of a room; the left one for a straight run). Its nodes are then on the
// wall's faces, never inside it; the centreline (for joins, elevations) is worked out from that.
function faceWall(w) {
  if (!w || w.type !== 'wall' || w.just !== 'center' || !w.pts || w.pts.length < 2) return w;
  const h = w.thick / 2, closed = isClosed(w.pts), pts = w.pts.map((p) => [p[0], p[1]]);
  const L = offsetPolyline(pts, h, closed), R = offsetPolyline(pts, -h, closed);
  const useL = polylineLength(L) >= polylineLength(R) - 0.01;
  const out = { ...w, pts: useL ? L : R, just: useL ? 'right' : 'left' };
  delete out.skel;
  return out;
}

// ---------- trim tool ----------
// Cut a wall or line in two places and the stretch between goes (even around
// a corner); or cut once and tap the end piece to remove it.
// A cut across a wall or line snaps along it to nearby features: the faces of walls
// that meet it, corners, ends, and the jambs of other openings. Returns arc position s.
function snapCutS(el, path, cum, s) {
  const R = 3; // only jumps to a feature less than 3" away along the wall
  const reach = el.type === 'wall' ? el.thick / 2 + 1 : 1;
  let best = null;
  for (const q of dimTargets().corners) {
    const a = arcPosition(path, cum, q);
    if (a.d > reach) continue;
    const ds = Math.abs(a.s - s);
    if (ds < R && (!best || ds < best.ds)) best = { s: a.s, ds };
  }
  return best ? best.s : null;
}

function trimTarget(raw) {
  let best = null;
  for (const el of doc.elements) {
    if (el.type !== 'wall' && el.type !== 'line') continue;
    const path = el.type === 'wall' ? wallCenter(el) : el.pts;
    for (let i = 1; i < raw.length; i++) for (let k = 1; k < path.length; k++) {
      const hit = segIntersect(raw[i - 1], raw[i], path[k - 1], path[k]);
      if (hit) { const d = dist(hit, raw[0]); if (!best || d < best.d) best = { el, P: hit, d, path }; }
    }
  }
  if (best) {
    const cum = cumLengths(best.path), sn = snapCutS(best.el, best.path, cum, arcPosition(best.path, cum, best.P).s);
    if (sn != null) best.P = pointAtArc(best.path, cum, sn);
  }
  return best;
}

// Splits polyline Q, removing the stretch between world points PA and PB
// (PB null = from PA to the end) that contains world point M. Returns the kept pieces.
function cutPolyline(Q, PA, PB, M) {
  const closed = isClosed(Q);
  const cum = cumLengths(Q), L = cum[cum.length - 1];
  const sA = arcPosition(Q, cum, PA).s, sM = arcPosition(Q, cum, M).s;
  if (PB == null) {
    if (closed) return null;
    return sM > sA ? [subPolyline(Q, cum, 0, sA)] : [subPolyline(Q, cum, sA, L)];
  }
  const sB = arcPosition(Q, cum, PB).s;
  const lo = Math.min(sA, sB), hi = Math.max(sA, sB);
  const mInside = sM > lo && sM < hi;
  if (!closed) {
    if (!mInside) return null;
    return [subPolyline(Q, cum, 0, lo), subPolyline(Q, cum, hi, L)].filter((p) => polylineLength(p) > 0.5);
  }
  // closed: keep the arc that doesn't contain M
  if (mInside) {
    const loop = Q.concat(Q.slice(1)), cum2 = cumLengths(loop);
    return [subPolyline(loop, cum2, hi, lo + L)];
  }
  return [subPolyline(Q, cum, lo, hi)];
}

function pointAtArc(Q, cum, s) {
  for (let i = 1; i < Q.length; i++) if (cum[i] >= s) {
    const f = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
    return [Q[i - 1][0] + (Q[i][0] - Q[i - 1][0]) * f, Q[i - 1][1] + (Q[i][1] - Q[i - 1][1]) * f];
  }
  return Q[Q.length - 1];
}

// Positions along a wall/line where it meets other walls or lines (crossings,
// T-junctions, shared corners), as world points. These bound a trim.
function junctionPoints(el) {
  const Q = el.type === 'wall' ? wallCenter(el) : el.pts;
  const out = [];
  for (const o of doc.elements) {
    if (o === el || (o.type !== 'wall' && o.type !== 'line')) continue;
    const O = o.type === 'wall' ? wallCenter(o) : o.pts;
    // (hand-drawn ends often stop a little short, so allow a few pixels' slack)
    const reach = (o.type === 'wall' ? o.thick / 2 : 0) + (el.type === 'wall' ? el.thick / 2 : 0) + Math.max(1, 8 / doc.view.scale);
    for (let i = 1; i < Q.length; i++) for (let k = 1; k < O.length; k++) {
      const x = segIntersect(Q[i - 1], Q[i], O[k - 1], O[k]);
      if (x) out.push(x);
    }
    // the other's ends touching this one (T-junctions and corners)
    if (!isClosed(O)) for (const E of [O[0], O[O.length - 1]]) {
      const c = closestOnPolyline(E, Q);
      if (c.d <= reach) out.push(c.point);
    }
  }
  return out;
}

// Removes the piece of el around point T: from the nearest boundary on one side
// to the nearest on the other. Boundaries are junctions with other walls/lines,
// the optional cut point, and the ends; a closed shape with too few junctions
// falls back to its corners.
function trimPiece(el, T, cutP) {
  const Q = el.type === 'wall' ? wallCenter(el) : el.pts;
  const closed = isClosed(Q);
  const cum = cumLengths(Q), L = cum[cum.length - 1];
  let bs = junctionPoints(el).map((p) => arcPosition(Q, cum, p).s);
  if (cutP) bs.push(arcPosition(Q, cum, cutP).s);
  // each side of a wall is its own piece: corners count as boundaries too
  const anchors = findAnchors(Q);
  for (const i of anchors) if (closed || (i !== 0 && i !== Q.length - 1)) bs.push(cum[i]);
  const sT = arcPosition(Q, cum, T).s;
  bs = bs.filter((b) => Math.abs(b - sT) > 0.25);
  let lo = null, hi = null;
  if (!closed) {
    for (const b of bs) { if (b < sT && (lo == null || b > lo)) lo = b; if (b > sT && (hi == null || b < hi)) hi = b; }
    if (lo == null && hi == null) { toast('Nothing crosses this to trim back to: use Erase to remove it'); return; }
    const PA = lo == null ? null : pointAtArc(Q, cum, lo), PB = hi == null ? null : pointAtArc(Q, cum, hi);
    if (!PA) applyTrim(el, PB, null, T);
    else if (!PB) applyTrim(el, PA, null, T);
    else applyTrim(el, PA, PB, T);
    return;
  }
  // closed: nearest boundary either way round
  if (bs.length < 2) { toast('Nothing to trim back to here'); return; }
  const fwd = (b) => ((b - sT) % L + L) % L;
  let up = null, dn = null;
  for (const b of bs) {
    if (up == null || fwd(b) < fwd(up)) up = b;
    if (dn == null || fwd(b) > fwd(dn)) dn = b;
  }
  applyTrim(el, pointAtArc(Q, cum, dn), pointAtArc(Q, cum, up), T);
}

function trimAt(raw) {
  const tapLike = polylineLength(raw) * doc.view.scale < 8 || dist(raw[0], raw[raw.length - 1]) * doc.view.scale < 10;
  if (tapLike) {
    const T = raw[0];
    if (trimCut) {
      const el = doc.elements.find((e) => e.id === trimCut.id);
      if (el && hitDistance(el, T) <= 10 / doc.view.scale) { trimPiece(el, T, trimCut.P); return; }
    }
    // a plain tap: trim that piece back to where it meets other walls/lines
    const el = doc.elements.filter((e) => e.type === 'wall' || e.type === 'line')
      .find((e) => hitDistance(e, T) <= 8 / doc.view.scale);
    if (!el) { toast('Tap a wall or line piece to trim it, or cut across one first'); return; }
    trimCut = null;
    trimPiece(el, T, null);
    return;
  }
  const t = trimTarget(raw);
  if (!t) { toast('Draw the cut across a wall or line'); return; }
  if (trimCut && trimCut.id === t.el.id && dist(trimCut.P, t.P) > 1) {
    // remove the stretch between the cuts; for a closed shape, the shorter way round
    const Q = t.el.pts;
    const cum = cumLengths(Q), L = cum[cum.length - 1];
    const sA = arcPosition(Q, cum, trimCut.P).s, sB = arcPosition(Q, cum, t.P).s;
    const lo = Math.min(sA, sB), hi = Math.max(sA, sB);
    let mid = (lo + hi) / 2;
    if (isClosed(Q) && hi - lo > L / 2) mid = ((hi + lo + L) / 2) % L;
    applyTrim(t.el, trimCut.P, t.P, pointAtArc(Q, cum, mid));
    return;
  }
  trimCut = { id: t.el.id, P: t.P };
  renderOptions(); requestRender();
}

// Removes the stretch of el between world points PA and PB (PB null = to the end) that contains M.
// Returns the new element list, or null if nothing would be removed.
function trimElements(elements, el, PA, PB, M) {
  // Cut the drawn line (and its clean skeleton, if any) at the same world points.
  const pieces = cutPolyline(el.pts, PA, PB, M);
  if (!pieces || !pieces.length) return null;
  const skelPieces = el.skel ? cutPolyline(el.skel, PA, PB, M) : null;
  const newEls = pieces.filter((p) => p.length >= 2 && polylineLength(p) > 0.5).map((p, i) => {
    const n = { ...el, id: i === 0 ? el.id : uid(), pts: p };
    delete n.skel;
    if (skelPieces && skelPieces.length === pieces.length) n.skel = skelPieces[i];
    return n;
  });
  // Doors/windows stay on whichever remaining piece they sit on.
  const ops = el.type === 'wall' ? reassignOpenings(el, newEls, elements) : [];
  const others = elements.filter((x) => x.id !== el.id && !(x.type === 'opening' && x.wallId === el.id));
  return [...others, ...newEls, ...ops];
}
function applyTrim(el, PA, PB, M) {
  const next = trimElements(doc.elements, el, PA, PB, M);
  trimCut = null;
  if (!next) { toast('Nothing to remove there'); renderOptions(); requestRender(); return; }
  commit(next);
  renderOptions();
}

// A plain opening isn't kept as an opening: the wall is cut through there, leaving the
// pieces either side as walls of their own. op = { wallId, s0, s1 } (an existing opening's
// own record, if it has an id, goes too). Returns the new element list, or null.
function cutOpening(elements, op) {
  const w = elements.find((e) => e.id === op.wallId);
  if (!w) return null;
  const g = openingGeom(op, w);
  const c = wallCenter(w), cum = cumLengths(c);
  const M = pointAtArc(c, cum, (op.s0 + op.s1) / 2);
  const rest = op.id ? elements.filter((e) => e.id !== op.id) : elements;
  return trimElements(rest, w, g.a, g.b, M);
}
// Older drawings: turn any plain openings into real breaks in the wall.
function splitGapOpenings(elements) {
  for (let n = 0; n < 200; n++) {
    const op = elements.find((e) => e.type === 'opening' && e.kind === 'gap');
    if (!op) break;
    elements = cutOpening(elements, op) || elements.filter((e) => e.id !== op.id);
  }
  return elements;
}

// ---------- dimensions ----------
// The "obvious points" a dimension can grab: every visible corner (wall
// corners, where walls meet, opening jambs, line ends and bends), plus the
// wall faces and lines themselves as edges. Built once per drawing state.
const dimTargetCache = new WeakMap();
function dimTargets() {
  let t = dimTargetCache.get(doc.elements);
  if (t) return t;
  const els = doc.elements;
  const byId = byIdMap(els);
  const walls = els.filter((e) => e.type === 'wall').map((w) => ({ w, c: idealCenter(w), h: w.thick / 2, closed: isClosed(w.pts) }));
  // strictly inside some wall's body = hidden
  const hidden = (p) => walls.some(({ c, h, closed }) => {
    const q = closestOnPolyline(p, c);
    if (q.d >= h - 0.05) return false;
    return closed || !((q.seg === 0 && q.t <= 0) || (q.seg === c.length - 2 && q.t >= 1));
  });
  const corners = [], edges = [], segs = [], wallCorners = [];
  for (const W of walls) {
    for (const k of [1, -1]) {
      const face = offsetPolyline(W.c, (k * W.w.thick) / 2, W.closed);
      edges.push(face);
      face.forEach((p) => { corners.push(p); wallCorners.push(p); });
      // face segments, with open ends stretched so faces of walls that meet can cross
      const ext = face.map((p) => p.slice());
      if (!W.closed && ext.length > 1) {
        const n = ext.length;
        const d0 = norm2(ext[0], ext[1]), d1 = norm2(ext[n - 1], ext[n - 2]);
        ext[0] = [ext[0][0] + d0[0] * W.w.thick, ext[0][1] + d0[1] * W.w.thick];
        ext[n - 1] = [ext[n - 1][0] + d1[0] * W.w.thick, ext[n - 1][1] + d1[1] * W.w.thick];
      }
      for (let i = 1; i < ext.length; i++) segs.push({ a: ext[i - 1], b: ext[i], w: W.w });
    }
  }
  // where faces of different walls meet
  for (let i = 0; i < segs.length; i++) for (let k = i + 1; k < segs.length; k++) {
    if (segs[i].w === segs[k].w) continue;
    const x = segIntersect(segs[i].a, segs[i].b, segs[k].a, segs[k].b);
    if (x) { corners.push(x); wallCorners.push(x); }
  }
  for (const e of els) {
    if (e.type === 'opening') {
      const w = byId.get(e.wallId);
      if (!w) continue;
      const g = openingGeom(e, w), h = g.thick / 2;
      // jambs placed on the wall's intended straight line
      const ic = idealCenter(w);
      const ja = closestOnPolyline(g.a, ic).point, jb = closestOnPolyline(g.b, ic).point;
      const v = [jb[0] - ja[0], jb[1] - ja[1]], L = Math.hypot(v[0], v[1]) || 1, nn = [-v[1] / L, v[0] / L];
      for (const P of [ja, jb]) for (const k of [1, -1]) corners.push([P[0] + nn[0] * k * h, P[1] + nn[1] * k * h]);
    } else if (e.type === 'line') {
      edges.push(e.pts);
      const n = e.pts.length;
      if (n <= 16 && !e.sketch) e.pts.forEach((p) => corners.push(p));
      else corners.push(e.pts[0], e.pts[n - 1]);
    } else if (e.type === 'furn') {
      // The piece's true size (w × d): table top corners, not its chairs or rounded corners.
      const o = pieceOutline(e);
      edges.push([...o, o[0]]);
      if (o.length <= 8) o.forEach((p) => corners.push(p)); // (straight-sided shapes: every corner)
      else { corners.push(e.p); for (let i = 0; i < o.length; i += o.length / 4) corners.push(o[i]); } // round: centre + quadrants
    }
  }
  // on the roof plan: the roofs' edges and corners, the walls below, and the ridge, hip and valley ends
  if (curFloor().roof) {
    const roofs = els.filter((e) => e.type === 'roof' && e.pts && e.pts.length >= 3);
    for (const r of roofs) {
      const g = roofGeometry(r);
      edges.push([...g.eave, g.eave[0]], [...r.pts, r.pts[0]]);
      corners.push(...g.eave, ...r.pts);
    }
    if (roofs.length) for (const l of roofPlanLines(roofs)) corners.push(l.pts[0], l.pts[1]);
  }
  t = { corners: corners.filter((p) => !hidden(p)), edges, wallCorners: wallCorners.filter((p) => !hidden(p)) };
  dimTargetCache.set(doc.elements, t);
  return t;
}
function norm2(from, to) {
  const v = [from[0] - to[0], from[1] - to[1]], L = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / L, v[1] / L];
}

// Which way a dimension string measures: across the walls its points sit on
// (perpendicular to them), squared to the grid when close; failing that,
// from the first point to the last.
function chainAxis(pts) {
  let sum = null;
  const votes = [];
  for (const p of pts) {
    let best = null;
    for (const w of doc.elements) {
      if (w.type !== 'wall') continue;
      const c = idealCenter(w), q = closestOnPolyline(p, c);
      if (q.d <= w.thick / 2 + 3 && (!best || q.d < best.d)) {
        const a = c[q.seg], b = c[Math.min(q.seg + 1, c.length - 1)];
        const t = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(t[0], t[1]) || 1;
        best = { d: q.d, n: [-t[1] / L, t[0] / L] };
      }
    }
    if (!best) continue;
    // vote: points on the same set of parallel walls agree
    const v = votes.find((x) => Math.abs(x.n[0] * best.n[0] + x.n[1] * best.n[1]) > 0.9);
    if (v) { const sg = v.n[0] * best.n[0] + v.n[1] * best.n[1] >= 0 ? 1 : -1; v.sum[0] += best.n[0] * sg; v.sum[1] += best.n[1] * sg; v.count++; }
    else votes.push({ n: best.n, sum: best.n.slice(), count: 1 });
  }
  votes.sort((x, y) => y.count - x.count);
  if (votes.length && (votes.length === 1 || votes[0].count > votes[1].count)) sum = votes[0].sum;
  let d = sum;
  if (d) {
    // Points stacked across the walls measure across them; points strung out
    // along a wall (a corner, then door jambs...) measure along it.
    const L0 = Math.hypot(d[0], d[1]) || 1;
    const nrm = [d[0] / L0, d[1] / L0], tan = [-nrm[1], nrm[0]];
    const spread = (u) => { const t = pts.map((p) => p[0] * u[0] + p[1] * u[1]); return Math.max(...t) - Math.min(...t); };
    if (spread(tan) > spread(nrm)) d = tan;
  }
  if (!d) d = [pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]];
  const L = Math.hypot(d[0], d[1]);
  if (L < 1e-9) return [1, 0];
  d = [d[0] / L, d[1] / L];
  const ang = Math.atan2(d[1], d[0]);
  const tol = (Math.max(prefs.feel.angleTol || 0, 8) * Math.PI) / 180;
  for (const g of gridList()) for (let k = 0; k < 4; k++) {
    const c = g.angle + (k * Math.PI) / 2;
    if (Math.abs(Math.atan2(Math.sin(ang - c), Math.cos(ang - c))) < tol) return [Math.cos(c), Math.sin(c)];
  }
  return d;
}

// The building's two directions at these points: along the walls they touch (or the grid's). u, then v square to it.
function dimFrame(pts) {
  let t = null;
  for (const p of pts) {
    let best = null;
    for (const w of doc.elements) {
      if (w.type !== 'wall') continue;
      const c = idealCenter(w), q = closestOnPolyline(p, c);
      if (q.d <= w.thick / 2 + 3 && (!best || q.d < best.d)) {
        const a = c[q.seg], b = c[Math.min(q.seg + 1, c.length - 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        best = { d: q.d, t: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] };
      }
    }
    if (best) { t = best.t; break; }
  }
  if (!t) { const g = gridList(); const a = g[g.length - 1].angle; t = [Math.cos(a), Math.sin(a)]; }
  // u: the one nearer to across the page
  if (Math.abs(t[0]) < Math.abs(t[1])) t = [-t[1], t[0]];
  if (t[0] < 0) t = [-t[0], -t[1]];
  return [t, [-t[1], t[0]]];
}
// The directions a dimension can be projected on: the building's two at these points (u, v: see
// dimFrame), then the base grid's two and the second grid's two, each only if not already there.
// [[key, dir]]: keys 'u', 'v', 'g0' 'g1' (base grid), 'g2' 'g3' (second grid)
function dimDirs(pts) {
  const [u, v] = dimFrame(pts), out = [['u', u], ['v', v]];
  gridList().forEach((g, i) => {
    for (const [k, a] of [[`g${i * 2}`, g.angle], [`g${i * 2 + 1}`, g.angle + Math.PI / 2]]) {
      const d = [Math.cos(a), Math.sin(a)];
      if (!out.some(([, e]) => Math.abs(e[0] * d[0] + e[1] * d[1]) > 0.999)) out.push([k, d]);
    }
  });
  return out;
}
// A dimension's axis for a way of measuring: 'straight' (point to point), a dimDirs key, or 'auto'.
function dimAxisFor(pts, how) {
  if (how === 'straight') return {};
  if (how !== 'auto') { const hit = dimDirs(pts).find(([k]) => k === how); if (hit) return { axis: hit[1] }; }
  return { axis: chainAxis(pts) };
}
// Which of those a dimension does now
function dimMeasureOf(el) {
  if (!el.axis) return 'straight';
  const c = (d) => Math.abs(d[0] * el.axis[0] + d[1] * el.axis[1]);
  const hit = dimDirs(dimPoints(el)).find(([, d]) => c(d) > 0.999);
  return hit ? hit[0] : 'other';
}
// The choices, each with the length it would give: Straight | Projected ⤡ | Projected ⤢ | ↔ | ↕ ...
function dimMeasureItems(pts) {
  const glyph = (d) => { let a = (Math.atan2(d[1], d[0]) * 180) / Math.PI; a = ((a % 180) + 180) % 180; return a < 22.5 || a >= 157.5 ? '↔' : a < 67.5 ? '⤡' : a < 112.5 ? '↕' : '⤢'; };
  const len = (ax) => formatInches(Math.round(dimGeom({ pts, ...ax, off: 0 }).len * 4) / 4);
  return [['straight', `Straight ${len({})}`], ...dimDirs(pts).map(([k, d]) => [k, `Projected ${glyph(d)} ${len({ axis: d })}`])];
}
function setDimMeasure(id, how) {
  commit(doc.elements.map((e) => {
    if (e.id !== id) return e;
    const n = { ...e }; delete n.axis;
    return { ...n, ...dimAxisFor(dimPoints(e), how) };
  }));
  renderOptions(); requestRender();
}

// A string's segments in order (as they're drawn and numbered: el.notes is keyed by these numbers),
// each with where it runs along the string's direction (world: p·d).
function dimSegments(el) {
  const g = dimGeom(el), out = [];
  const w = (m) => m.base[0] * g.d[0] + m.base[1] * g.d[1];
  for (let i = 0; i < g.marks.length - 1; i++) {
    if (g.marks[i + 1].t - g.marks[i].t < 0.25) continue;
    out.push({ n: out.length, w0: w(g.marks[i]), w1: w(g.marks[i + 1]), A: g.marks[i].at, B: g.marks[i + 1].at });
  }
  return { g, segs: out };
}
// The string with its points changed: notes stay with the part of the string they were on.
function dimWithPoints(el, pts) {
  const { g, segs } = dimSegments(el);
  const out = { ...el, pts, axis: el.axis || g.d }; // (a straight string keeps its direction as points are added)
  delete out.a; delete out.b;
  if (el.notes) {
    const after = dimSegments(out).segs, notes = {};
    for (const s0 of segs) {
      const nt = el.notes[s0.n]; if (!nt) continue;
      const mid = (s0.w0 + s0.w1) / 2, hit = after.find((s1) => mid >= s1.w0 - 0.01 && mid <= s1.w1 + 0.01);
      if (hit && !notes[hit.n]) notes[hit.n] = nt;
    }
    out.notes = notes;
  }
  return out;
}
// A tap while changing a string: add a point (or take one of its points out), or pick a segment for a note.
function dimEditTap(wp) {
  const el = doc.elements.find((e) => e.id === dimEdit.id && e.type === 'dim');
  if (!el) { dimEdit = null; renderOptions(); return; }
  const pts = dimPoints(el);
  if (dimEdit.mode === 'add') {
    const k = pts.findIndex((q) => dist(q, wp) * doc.view.scale < 14);
    if (k >= 0) {
      if (pts.length <= 2) { toast('A dimension needs at least two points'); return; }
      commit(doc.elements.map((e) => (e.id === el.id ? dimWithPoints(el, pts.filter((_, j) => j !== k)) : e)));
    } else {
      const p = dimSnap(wp);
      commit(doc.elements.map((e) => (e.id === el.id ? dimWithPoints(el, [...pts, p]) : e)));
    }
    renderOptions(); requestRender(); return;
  }
  // a note: the segment tapped (near the dimension line)
  const { g, segs } = dimSegments(el);
  const across = Math.abs((wp[0] - g.p1[0]) * g.n[0] + (wp[1] - g.p1[1]) * g.n[1]);
  const w = wp[0] * g.d[0] + wp[1] * g.d[1];
  const hit = across * doc.view.scale < 40 && segs.find((sg) => w >= sg.w0 && w <= sg.w1);
  if (!hit) { toast('Tap a segment of the dimension line'); return; }
  dimEdit = { ...dimEdit, seg: hit.n };
  editDimNote(el, hit.n);
}
function editDimNote(el, n) {
  const cur = (el.notes || {})[n];
  const a = prompt('Note for this segment (EQ, CLR, VIF…); leave empty for none', cur ? cur.text : '');
  if (a == null) { renderOptions(); requestRender(); return; }
  setDimNote(el.id, n, a.trim() ? { replace: false, ...(cur || {}), text: a.trim() } : null);
}
function setDimNote(id, n, note) {
  commit(doc.elements.map((e) => {
    if (e.id !== id) return e;
    const notes = { ...(e.notes || {}) };
    if (note) notes[n] = note; else delete notes[n];
    const out = { ...e, notes }; if (!Object.keys(notes).length) delete out.notes;
    return out;
  }));
  renderOptions(); requestRender();
}
// Start changing a string (from the Dimension tool or a selected dimension)
function startDimEdit(id, mode) {
  if (prefs.tool !== 'dim') setTool('dim');
  dimChain = []; dimLast = id; dimEdit = { id, mode };
  renderOptions(); requestRender();
}

function finishDimChain() {
  if (dimChain.length >= 2) {
    const el = { id: uid(), type: 'dim', pts: dimChain.slice(), ...dimAxisFor(dimChain, dimMeasure), off: 0 };
    commit([...doc.elements, el]);
    dimLast = el.id;
    toast('Drag the dimension line to move it where you want it');
  }
  dimChain = []; dimMeasure = 'auto';
  renderOptions(); requestRender();
}

// Where a dimension point lands: the nearest visible corner if one is close,
// otherwise the nearest wall face or line, otherwise the grid.
function dimSnap(p) {
  const s = doc.view.scale;
  const Rc = Math.max(prefs.feel.snapPx * 1.5, 24) / s, Re = Math.max(prefs.feel.snapPx, 14) / s;
  const { corners, edges } = dimTargets();
  let best = null;
  for (const q of corners) { const d = dist(p, q); if (d < Rc && (!best || d < best.d)) best = { q, d }; }
  if (best) return [best.q[0], best.q[1]];
  for (const e of edges) { const c = closestOnPolyline(p, e); if (c.d < Re && (!best || c.d < best.d)) best = { q: c.point, d: c.d }; }
  if (best) return [best.q[0], best.q[1]];
  return snapPoint(p, { ...buildSnapCtx(null, 'line'), walls: [], endpoints: [] }, { allowPaths: false }).point;
}

// ---------- openings ----------
function segIntersect(p1, p2, q1, q2) {
  const r = [p2[0] - p1[0], p2[1] - p1[1]], s = [q2[0] - q1[0], q2[1] - q1[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const w = [q1[0] - p1[0], q1[1] - p1[1]];
  const t = (w[0] * s[1] - w[1] * s[0]) / den, u = (w[0] * r[1] - w[1] * r[0]) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [p1[0] + r[0] * t, p1[1] + r[1] * t] : null;
}

// A cut is a short stroke drawn across a wall. Two cuts on one wall make an opening.
function cutAt(raw) {
  const walls = doc.elements.filter((e) => e.type === 'wall');
  if (!walls.length) { toast('Draw the cut across a wall'); return; }
  // Where does the stroke cross a wall centreline? Fall back to the nearest wall.
  let best = null;
  for (const w of walls) {
    const c = wallCenter(w), cum = cumLengths(c);
    // Where the cut stroke actually crosses the centreline...
    for (let i = 1; i < raw.length && !(best && best.d === 0); i++) {
      for (let k = 1; k < c.length; k++) {
        const hit = segIntersect(raw[i - 1], raw[i], c[k - 1], c[k]);
        if (hit) { const a = arcPosition(c, cum, hit); best = { w, a, c, cum, d: 0 }; break; }
      }
    }
    if (best && best.d === 0) break;
    // ...or failing that, the stroke point nearest to it.
    for (const p of raw) {
      const a = arcPosition(c, cum, p);
      if (a.d <= w.thick / 2 + 6 / doc.view.scale && (!best || a.d < best.d)) best = { w, a, c, cum, d: a.d };
    }
  }
  if (!best) { toast('Draw the cut across a wall'); return; }
  let s = best.a.s;
  const sn = snapCutS(best.w, best.c, best.cum, s);
  if (sn != null) s = sn;
  else if (prefs.mode === 'straight' && doc.grid.snap > 0) {
    const sp = snapPoint(best.a.point, buildSnapCtx(), { allowPaths: false }).point;
    s = arcPosition(best.c, best.cum, sp).s;
  }
  const L = best.cum[best.cum.length - 1];
  s = Math.max(0, Math.min(L, s));
  if (pendingCut && pendingCut.wallId === best.w.id && Math.abs(pendingCut.s - s) >= 6) {
    const s0 = Math.min(pendingCut.s, s), s1 = Math.max(pendingCut.s, s);
    pendingCut = null;
    showChooser({ wallId: best.w.id, s0, s1 });
  } else {
    pendingCut = { wallId: best.w.id, s };
    toast('Now draw the second cut at the other side of the opening');
  }
}

// How far the thing being dragged has moved, across and up/down, shown next to the Pencil.
function moveDeltaNow() {
  if (g2Drag) return [doc.grid2.ox - g2Drag.ox, doc.grid2.oy - g2Drag.oy];
  if (prefs.tool === 'area' && areaDrag && areaDrag.d) return areaDrag.d;
  if (prefs.tool === 'roof' && roofDrag && roofDrag.d) return roofDrag.d;
  if (!drag) return null;
  if (drag.kind === 'dimOff' && preview) {
    const el = preview.find((e) => e.id === drag.id), k = el ? el.off - drag.off0 : 0;
    return [drag.n[0] * k, drag.n[1] * k];
  }
  if (drag.kind === 'stretch' && drag.delta) return drag.delta;
  if ((drag.kind === 'move' || drag.kind === 'vertex' || drag.kind === 'slide') && drag.d) return drag.d;
  return null;
}
function drawMoveReadout() {
  const r = moveReadout;
  if (!r || !penId) return;
  const fmt = (n) => (Math.abs(n) < 0.125 ? '0"' : formatInches(Math.abs(n)));
  const parts = r.text ? [r.text, ''] : [`${r.d[0] < -0.12 ? '←' : '→'} ${fmt(r.d[0])}`, `${r.d[1] < -0.12 ? '↑' : '↓'} ${fmt(r.d[1])}`];
  ctx.save();
  ctx.font = '600 14px -apple-system, Helvetica, sans-serif'; ctx.textBaseline = 'middle';
  const gap = 14, w0 = ctx.measureText(parts[0]).width, w1 = ctx.measureText(parts[1]).width;
  const w = w0 + gap + w1 + 20, h = 28;
  // above and to the right of the Pencil tip, kept on screen
  let x = r.at[0] + 22, y = r.at[1] - 22 - h;
  if (x + w > W - 8) x = r.at[0] - 22 - w;
  if (y < 8) y = r.at[1] + 22;
  ctx.fillStyle = 'rgba(14,26,48,0.92)'; ctx.strokeStyle = 'rgba(255,209,102,0.9)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, 8) : ctx.rect(x, y, w, h); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffd166';
  ctx.fillText(parts[0], x + 10, y + h / 2);
  ctx.fillText(parts[1], x + 10 + w0 + gap, y + h / 2);
  ctx.restore();
}

function formatInches(n) {
  n = Math.round(n * 4) / 4;
  if (n >= 12) {
    const ft = Math.floor(n / 12), inch = +(n - ft * 12).toFixed(2);
    return `${ft}'-${inch}"`;
  }
  return `${+n.toFixed(2)}"`;
}
function parseLength(str) {
  // Accepts 7, 7.5, 7", 1'2", 1' 2, 1.5', 3'-0"
  let s = String(str).trim().replace(/[″”]/g, '"').replace(/[′’]/g, "'").replace(/½/g, ' 1/2').replace(/¼/g, ' 1/4').replace(/¾/g, ' 3/4');
  // fractions: 6 1/2 → 6.5, 1/2 → 0.5
  s = s.replace(/(\d+)[\s-]+(\d+)\/(\d+)/g, (m, a, b, c) => String(+a + +b / +c)).replace(/(\d+)\/(\d+)/g, (m, b, c) => String(+b / +c));
  const m = s.match(/^(?:(\d+(?:\.\d+)?)\s*')?\s*-?\s*(?:(\d+(?:\.\d+)?)\s*"?)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return (m[1] ? parseFloat(m[1]) * 12 : 0) + (m[2] ? parseFloat(m[2]) : 0);
}

function hideChooser() { $('#chooser').hidden = true; }
// Choosing what goes in a new opening, then its sizes (each kind remembers the last ones used):
//   door (single, double, bifold): width, head height; window: width, head height, window height;
//   opening: width, head height (blank or "none": the wall is cut full height).
const OPEN_DEFAULTS = { door: { head: 80 }, window: { head: 84, h: 48 }, opening: { head: 84 } };
function openDefaults(kind) { return { ...OPEN_DEFAULTS[kind], ...((prefs.openDefaults || {})[kind] || {}) }; }
function saveOpenDefaults(kind, v) { prefs.openDefaults = { ...(prefs.openDefaults || {}), [kind]: v }; savePrefs(); }
// A new width for the opening: a jamb that sits flush on a wall face stays put; otherwise it
// grows or shrinks about its middle. A moved jamb ending up within 3" of a face goes flush to it.
function resizeOpening(op, w, n) {
  const c = wallCenter(w), cum = cumLengths(c), L = cum[cum.length - 1];
  const flush = (s) => { const q = snapCutS(w, c, cum, s); return q != null && Math.abs(q - s) < 0.01; };
  let s0, s1;
  if (flush(op.s0) && !flush(op.s1)) { s0 = op.s0; s1 = s0 + n; }
  else if (flush(op.s1) && !flush(op.s0)) { s1 = op.s1; s0 = s1 - n; }
  else { const m = (op.s0 + op.s1) / 2; s0 = m - n / 2; s1 = m + n / 2; }
  if (s0 < 0) { s1 -= s0; s0 = 0; }
  if (s1 > L) { s0 -= s1 - L; s1 = L; }
  s0 = Math.max(0, s0);
  // (a jamb 0-3" from a face lands on it: an opening is flush with a wall it meets, or 3" or more off it)
  const q0 = snapCutS(w, c, cum, s0), q1 = snapCutS(w, c, cum, s1);
  if (q0 != null && !flush(op.s0)) { const d = q0 - s0; s0 += d; if (!flush(op.s1)) s1 += d; }
  else if (q1 != null && !flush(op.s1)) { const d = q1 - s1; s1 += d; if (!flush(op.s0)) s0 += d; }
  op.s0 = Math.max(0, s0); op.s1 = Math.min(L, s1);
}
function showChooser(op) {
  const w = byIdMap().get(op.wallId);
  const g = openingGeom(op, w);
  const mid = toScreen([(g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2]);
  const box = $('#chooser');
  const place = () => {
    box.style.left = `${Math.min(W - 150, Math.max(150, mid[0]))}px`;
    box.style.top = `${Math.max(170, mid[1] - 20)}px`;
    box.hidden = false;
  };
  const btn = (text, fn, primary) => { const b = document.createElement('button'); b.className = 'btn' + (primary ? ' primary' : ''); b.textContent = text; b.addEventListener('click', fn); return b; };
  // 1. what it is
  const pickKind = () => {
    box.innerHTML = '';
    const title = document.createElement('div'); title.className = 'title';
    title.textContent = `Opening ${formatInches(op.s1 - op.s0)} wide: what goes in it?`;
    const row = document.createElement('div'); row.className = 'row';
    row.append(btn('Door', () => sizes('door'), true), btn('Double door', () => sizes('pair')), btn('Bifold', () => sizes('bifold')), btn('Window', () => sizes('window')), btn('Opening', () => sizes('gap')));
    const row2 = document.createElement('div'); row2.className = 'row';
    row2.append(btn('Cancel', hideChooser));
    box.append(title, row, row2);
    place();
  };
  // 2. its sizes
  const sizes = (kind) => {
    const k = kind === 'window' ? 'window' : kind === 'gap' ? 'opening' : 'door';
    const d = openDefaults(k);
    box.innerHTML = '';
    const title = document.createElement('div'); title.className = 'title';
    title.textContent = { door: 'Door', pair: 'Double door', bifold: 'Bifold', window: 'Window', gap: 'Opening' }[kind];
    const form = document.createElement('div'); form.className = 'open-form';
    const field = (label, val, hint) => {
      const l = document.createElement('label'); l.textContent = label;
      const i = document.createElement('input'); i.type = 'text'; i.value = val; i.autocomplete = 'off'; i.setAttribute('autocorrect', 'off'); i.spellcheck = false;
      if (hint) i.placeholder = hint;
      i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); ok(); } else if (e.key === 'Escape') hideChooser(); });
      l.append(i); form.append(l); return i;
    };
    const fW = field('Width', formatInches(op.s1 - op.s0));
    const fH = field('Head height', k === 'opening' && d.head == null ? '' : formatInches(d.head), k === 'opening' ? 'none' : '');
    const fWH = k === 'window' ? field('Window height', formatInches(d.h)) : null;
    const ok = () => {
      const wd = parseLength(fW.value);
      if (!wd || wd <= 0) { toast('Type a width, like 3\' or 2\'8"'); return; }
      const none = k === 'opening' && /^\s*(none|no|-)?\s*$/i.test(fH.value);
      const hd = none ? null : parseLength(fH.value);
      if (!none && (!hd || hd <= 0)) { toast('Type a head height, like 6\'8"'); return; }
      const wh = fWH ? parseLength(fWH.value) : null;
      if (fWH && (!wh || wh <= 0 || wh >= hd)) { toast('The window height must be less than its head height'); return; }
      if (Math.abs(wd - (op.s1 - op.s0)) > 0.01) resizeOpening(op, w, wd);
      saveOpenDefaults(k, k === 'window' ? { head: hd, h: wh } : { head: hd });
      hideChooser();
      if (kind === 'door' || kind === 'pair' || kind === 'bifold') { askHanding({ wallId: op.wallId, s0: op.s0, s1: op.s1, head: hd, ...(kind !== 'door' ? { dtype: kind } : {}) }); return; }
      if (kind === 'gap' && none) {
        const next = cutOpening(doc.elements, op);
        if (next) commit(next); else toast('Couldn\'t open the wall there');
        return;
      }
      const el = kind === 'window'
        ? { id: uid(), type: 'opening', wallId: op.wallId, s0: op.s0, s1: op.s1, kind: 'window', head: hd, sill: hd - wh, flipH: false, flipS: false }
        : { id: uid(), type: 'opening', wallId: op.wallId, s0: op.s0, s1: op.s1, kind: 'cased', head: hd, flipH: false, flipS: false };
      commit([...doc.elements, el]);
    };
    const row = document.createElement('div'); row.className = 'row';
    row.append(btn('OK', ok, true), btn('Back', pickKind), btn('Cancel', hideChooser));
    box.append(title, form, row);
    place();
  };
  pickKind();
}
$('#chooser').addEventListener('pointerdown', (e) => e.stopPropagation());

// Door handing: tap on the side the door swings into, near the hinge jamb.
function askHanding(op) {
  pendingDoor = op;
  const banner = $('#banner');
  const both = op.dtype === 'pair' || (op.dtype === 'bifold' && Math.abs(op.s1 - op.s0) > 36);
  banner.innerHTML = `<span>${both ? 'Tap the side the doors open into' : 'Tap where the door swings: on the side it opens into, near the hinge'}</span>`;
  const cancel = document.createElement('button');
  cancel.className = 'btn'; cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => { pendingDoor = null; banner.hidden = true; requestRender(); });
  banner.append(cancel);
  banner.hidden = false;
  requestRender();
}
function applyHanding(p) {
  const op = pendingDoor;
  pendingDoor = null;
  $('#banner').hidden = true;
  const w = byIdMap().get(op.wallId);
  if (!w) return;
  const g = openingGeom(op, w);
  const flipS = (p[0] - g.a[0]) * g.n[0] + (p[1] - g.a[1]) * g.n[1] < 0;
  const flipH = dist(p, g.b) < dist(p, g.a);
  if (op.id) {
    commit(doc.elements.map((e) => (e.id === op.id ? { ...e, kind: 'door', flipH, flipS } : e)));
    renderOptions();
  } else {
    commit([...doc.elements, { id: uid(), type: 'opening', wallId: op.wallId, s0: op.s0, s1: op.s1, kind: 'door', flipH, flipS, ...(op.dtype ? { dtype: op.dtype } : {}), ...(op.head ? { head: op.head } : {}) }]);
  }
}

// ---------- fill tool ----------
// Walls joined to w (ends meeting, T-junctions, crossings), followed through
// the whole connected group.
function connectedWalls(w0) {
  const walls = doc.elements.filter((e) => e.type === 'wall');
  const info = new Map(walls.map((w) => [w, { c: wallCenter(w), h: w.thick / 2 }]));
  const touches = (a, b) => {
    const A = info.get(a), B = info.get(b);
    for (const E of [A.c[0], A.c[A.c.length - 1]]) if (closestOnPolyline(E, B.c).d <= B.h + 0.5) return true;
    for (const E of [B.c[0], B.c[B.c.length - 1]]) if (closestOnPolyline(E, A.c).d <= A.h + 0.5) return true;
    for (let i = 1; i < A.c.length; i++) for (let k = 1; k < B.c.length; k++) if (segIntersect(A.c[i - 1], A.c[i], B.c[k - 1], B.c[k])) return true;
    return false;
  };
  const group = new Set([w0]);
  const queue = [w0];
  while (queue.length) {
    const a = queue.pop();
    for (const b of walls) if (!group.has(b) && touches(a, b)) { group.add(b); queue.push(b); }
  }
  return [...group];
}

// Fill tool. Tapping an existing fill (or filled wall) picks it so it can be
// deleted or recoloured; tapping an empty room or a plain wall fills it.
function fillAt(wp) {
  if (texPick && texPick.match) {
    // copy the layout of the floor tapped, so this one carries on from it
    const id = texPick.id;
    const src = [...doc.elements].reverse().find((x) => x.type === 'fill' && x.id !== id && x.texture && pointInFill(wp, x));
    if (!src) { toast('Tap inside another wood or tile floor'); return; }
    texPick = null;
    const origin = src.texCenter ? centredOrigin(src) : src.texOrigin;
    commit(doc.elements.map((e) => {
      if (e.id !== id) return e;
      const n = { ...e, texture: src.texture, texAngle: src.texAngle || 0 };
      delete n.texOrigin; delete n.texCenter;
      if (origin) n.texOrigin = origin;
      return n;
    }));
    prefs.fillTexture = src.texture; prefs.fillTexAngle = src.texAngle || 0; savePrefs();
    selection.clear(); selection.add(id);
    renderOptions(); requestRender();
    return;
  }
  if (texPick) {
    const { id, origin } = texPick, q = dimSnap(wp);
    if (!origin) {
      // first point: the pattern starts (a full tile or board) at the corner or wall face tapped
      commit(doc.elements.map((e) => { if (e.id !== id) return e; const n = { ...e, texOrigin: q }; delete n.texCenter; return n; }));
      texPick = { id, origin: q };
    } else if (dist(q, origin) * doc.view.scale > 8) {
      // second point: the boards / rows run from the first point towards it
      const deg = (Math.atan2(q[1] - origin[1], q[0] - origin[0]) * 180) / Math.PI;
      const n = ((deg % 180) + 180) % 180;
      prefs.fillTexAngle = n; savePrefs();
      commit(doc.elements.map((e) => (e.id === id ? { ...e, texAngle: n } : e)));
      texPick = null;
    } else { toast('Tap a second point a little further along'); }
    selection.clear(); selection.add(id);
    renderOptions(); requestRender();
    return;
  }
  const pal = palEntry(prefs.fillColor) || PALETTE[0];
  selection.clear();
  if (prefs.fillTarget === 'wall') {
    const byId = byIdMap();
    const w = doc.elements.filter((e) => e.type === 'wall').find((x) => hitDistance(x, wp, byId) <= 6 / doc.view.scale);
    if (!w) { toast('Tap on a wall to fill it and the walls joined to it'); renderOptions(); return; }
    const group = connectedWalls(w);
    const ids = new Set(group.map((x) => x.id));
    const already = pal.wall && group.every((x) => x.fill === pal.wall);
    if (!already && pal.wall) commit(doc.elements.map((x) => (ids.has(x.id) ? { ...x, fill: pal.wall } : x)));
    if (!pal.wall) { commit(doc.elements.map((x) => { if (!ids.has(x.id)) return x; const n = { ...x }; delete n.fill; return n; })); renderOptions(); return; }
    ids.forEach((id) => selection.add(id));
    renderOptions(); requestRender();
    return;
  }
  // Room: pick an existing fill, or trace a new one.
  // (with Glass chosen, a tap inside a wall's stucco or another finish makes glass there, in the lines around it)
  const glassing = prefs.fillTexture === 'glass';
  const existing = [...doc.elements].reverse().find((x) => x.type === 'fill' && pointInFill(wp, x) && (!glassing || x.texture === 'glass'));
  if (existing) {
    selection.add(existing.id);
    renderOptions(); requestRender();
    return;
  }
  const tex = prefs.fillTexture !== 'none' ? prefs.fillTexture : null;
  if (!pal.room && !tex) { renderOptions(); return; }
  const t0 = performance.now();
  const room = computeRoom(doc.elements, wp);
  log(`room fill ${room ? room.pts.length + ' pts, ' + room.holes.length + ' holes' : 'none'} in ${Math.round(performance.now() - t0)}ms`);
  if (!room) { toast('No closed room here. Walls or lines must enclose the area (gaps up to 2\' are bridged; doors count as closed).'); renderOptions(); return; }
  // New fills go first so they draw beneath everything else.
  const el = { id: uid(), type: 'fill', seed: wp, pts: room.pts, holes: room.holes, color: tex === 'glass' ? null : pal.room };
  if (tex === 'glass') el.texture = 'glass';
  else if (tex) {
    el.texture = tex; el.texAngle = prefs.fillTexAngle || 0;
    // next to a room with the same floor: carry that floor on through, lined up with it
    const nb = neighbourFloor(el);
    if (nb) {
      el.texAngle = nb.texAngle || 0;
      const o = nb.texCenter ? centredOrigin(nb) : nb.texOrigin;
      if (o) el.texOrigin = o;
    }
  }
  commit([el, ...doc.elements]);
  selection.add(el.id);
  renderOptions();
}

// The floor with the same texture that this new one adjoins most (across a wall or doorway), if any.
function neighbourFloor(el) {
  const reach = 14; // a wall's thickness and then some
  let best = null;
  for (const f of doc.elements) {
    if (f.type !== 'fill' || f.texture !== el.texture || !f.pts) continue;
    let n = 0;
    for (const p of el.pts) if (closestOnPolyline(p, [...f.pts, f.pts[0]]).d <= reach) n++;
    if (n >= 2 && (!best || n > best.n)) best = { f, n };
  }
  return best && best.f;
}

function deleteFillSelection() {
  const picked = selectedElements();
  if (!picked.length) return;
  const ids = new Set(picked.map((e) => e.id));
  commit(doc.elements.filter((e) => !(ids.has(e.id) && e.type === 'fill')).map((e) => {
    if (!ids.has(e.id) || e.type !== 'wall') return e;
    const n = { ...e }; delete n.fill; return n;
  }));
  selection.clear();
  renderOptions(); requestRender();
}

function recolorFillSelection(key) {
  const pal = palEntry(key);
  if (!pal || !selection.size) return;
  if (!pal.room && !selectedElements().some((e) => e.type === 'fill' && e.texture)) { deleteFillSelection(); return; }
  commit(doc.elements.map((e) => {
    if (!selection.has(e.id)) return e;
    if (e.type === 'fill') return pal.room ? { ...e, color: pal.room } : e.texture ? { ...e, color: null } : e;
    if (e.type === 'wall') return { ...e, fill: pal.wall };
    return e;
  }));
}

// ---------- colour picker ----------
function hslToRgb(h, sat, l) {
  sat /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, a = sat * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}
const picker = { h: 45, s: 80, l: 60, a: 0.35, done: null, kind: 'room' };
// Any CSS color as the wheel's hue, saturation, lightness (0–100) and opacity
function cssToHsla(c) {
  if (!c) return null;
  // (an hsl color, as custom colors are kept, is taken exactly)
  const m = /^hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*(?:,\s*([\d.]+))?\s*\)$/.exec(c.trim());
  if (m) return { h: +m[1], s: +m[2], l: +m[3], a: m[4] != null ? +m[4] : 1 };
  const g = (cssToHsla.g ||= document.createElement('canvas').getContext('2d'));
  g.fillStyle = '#000'; g.fillStyle = c;
  const v = g.fillStyle;
  let r, gr, b, a = 1;
  const hex = /^#([0-9a-f]{6})$/i.exec(v), rgba = /^rgba?\(([^)]+)\)$/.exec(v);
  if (hex) { const n = parseInt(hex[1], 16); r = n >> 16; gr = (n >> 8) & 255; b = n & 255; }
  else if (rgba) { const p = rgba[1].split(',').map((x) => parseFloat(x)); [r, gr, b] = p; if (p.length > 3) a = p[3]; }
  else return null;
  r /= 255; gr /= 255; b /= 255;
  const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b), l = (mx + mn) / 2;
  let h = 0, sat = 0;
  if (mx !== mn) {
    const d = mx - mn;
    sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (gr - b) / d + (gr < b ? 6 : 0) : mx === gr ? (b - r) / d + 2 : (r - gr) / d + 4;
    h *= 60;
  }
  return { h, s: Math.round(sat * 100), l: Math.round(l * 100), a: Math.round(a * 100) / 100 };
}
function openColorPicker(kind, done) {
  picker.kind = kind; picker.done = done;
  // opens on the last color used for this kind of fill
  const last = prefs.lastPick && prefs.lastPick[kind];
  if (last) Object.assign(picker, { h: last.h, s: last.s, l: last.l, a: last.a });
  else picker.a = kind === 'wall' ? 1 : 0.35;
  const panel = $('#color-panel');
  syncPicker(true);
  panel.hidden = false;
}
function syncPicker(redrawWheel) {
  const c = $('#cp-wheel'), g = c.getContext('2d');
  const N = c.width, R = N / 2;
  if (redrawWheel || syncPicker.lastL !== picker.l) {
    const img = g.createImageData(N, N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - R + 0.5, dy = y - R + 0.5, r = Math.hypot(dx, dy);
      const i = (y * N + x) * 4;
      if (r > R) { img.data[i + 3] = 0; continue; }
      const h = (Math.atan2(dy, dx) * 180) / Math.PI + 360;
      const [rr, gg, bb] = hslToRgb(h % 360, (r / R) * 100, picker.l);
      img.data[i] = rr; img.data[i + 1] = gg; img.data[i + 2] = bb; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    syncPicker.lastL = picker.l;
    syncPicker.base = g.getImageData(0, 0, N, N);
  } else g.putImageData(syncPicker.base, 0, 0);
  // marker
  const ang = (picker.h * Math.PI) / 180, rad = (picker.s / 100) * R;
  g.strokeStyle = '#fff'; g.lineWidth = 2.5;
  g.beginPath(); g.arc(R + Math.cos(ang) * rad, R + Math.sin(ang) * rad, 7, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = '#000'; g.lineWidth = 1;
  g.beginPath(); g.arc(R + Math.cos(ang) * rad, R + Math.sin(ang) * rad, 8.5, 0, Math.PI * 2); g.stroke();
  // the gray strip: black to white, marked where the color is a gray
  { const gc = $('#cp-gray'), gg = gc.getContext('2d'), W = gc.width, H = gc.height;
    const gr = gg.createLinearGradient(0, 0, W, 0); gr.addColorStop(0, '#000'); gr.addColorStop(1, '#fff');
    gg.fillStyle = gr; gg.fillRect(0, 0, W, H);
    if (picker.s < 0.5) { const x = (picker.l / 100) * W; gg.lineWidth = 4; gg.strokeStyle = picker.l > 50 ? '#000' : '#fff'; gg.strokeRect(x - 7, 3, 14, H - 6); } }
  $('#cp-light').value = picker.l; $('#cp-alpha').value = Math.round(picker.a * 100);
  $('#cp-light-v').textContent = `${picker.l}%`; $('#cp-alpha-v').textContent = `${Math.round(picker.a * 100)}%`;
  $('#cp-sat-v').textContent = `${Math.round(picker.s)}%`;
  const col = `hsla(${Math.round(picker.h)},${Math.round(picker.s)}%,${picker.l}%,${picker.a})`;
  $('#cp-preview').style.background = `linear-gradient(${col},${col}), #0a2952`; // shown over the blueprint blue
}
(function setupPicker() {
  const c = $('#cp-wheel');
  let dragging = false;
  const pick = (e) => {
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * c.width - c.width / 2, y = ((e.clientY - r.top) / r.height) * c.height - c.height / 2;
    picker.h = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    picker.s = Math.min(100, (Math.hypot(x, y) / (c.width / 2)) * 100);
    syncPicker(false);
  };
  c.addEventListener('pointerdown', (e) => { dragging = true; try { c.setPointerCapture(e.pointerId); } catch (_) {} pick(e); });
  c.addEventListener('pointermove', (e) => { if (dragging) pick(e); });
  c.addEventListener('pointerup', () => { dragging = false; });
  // grays: a tap or drag on the strip picks a gray (no hue), from black to white
  { const gc = $('#cp-gray'); let gd = false;
    const gpick = (e) => { const r = gc.getBoundingClientRect(); picker.s = 0; picker.l = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100); syncPicker(false); };
    gc.addEventListener('pointerdown', (e) => { gd = true; try { gc.setPointerCapture(e.pointerId); } catch (_) {} gpick(e); });
    gc.addEventListener('pointermove', (e) => { if (gd) gpick(e); });
    gc.addEventListener('pointerup', () => { gd = false; }); }
  $('#cp-light').addEventListener('input', (e) => { picker.l = +e.target.value; syncPicker(false); });
  $('#cp-alpha').addEventListener('input', (e) => { picker.a = +e.target.value / 100; syncPicker(false); });
  $('#cp-cancel').addEventListener('click', () => { $('#color-panel').hidden = true; });
  // Match: tap a filled wall or room; the wheel takes on its color and opacity (kept for next time),
  // to use as it is or adjust, then Use color, here or on another floor
  $('#cp-match').addEventListener('click', (ev) => {
    ev.stopPropagation();
    const kind = picker.kind, done = picker.done;
    $('#color-panel').hidden = true;
    matchPick = { what: 'color', colorOnly: true, raw: true, use: (c) => {
      const hsla = cssToHsla(c);
      if (!hsla) { toast('That color can’t be picked up'); return; }
      Object.assign(picker, hsla);
      prefs.lastPick = { ...(prefs.lastPick || {}), [kind]: hsla }; savePrefs();
      picker.kind = kind; picker.done = done;
      syncPicker(true); $('#color-panel').hidden = false;
    } };
    toast('Tap a filled wall or room: the wheel takes on its color', 4000);
  });
  $('#cp-use').addEventListener('click', () => {
    const key = `c:${Math.round(picker.h)},${Math.round(picker.s)},${picker.l},${picker.a}`;
    prefs.customColors = [key, ...prefs.customColors.filter((k) => k !== key)].slice(0, 6);
    prefs.lastPick = { ...(prefs.lastPick || {}), [picker.kind]: { h: picker.h, s: picker.s, l: picker.l, a: picker.a } };
    savePrefs();
    $('#color-panel').hidden = true;
    if (picker.done) picker.done(key);
  });
  $('#color-panel').addEventListener('pointerdown', (e) => e.stopPropagation());
})();

// ---------- select tool ----------
// Moves hold at exactly 0 across (or up/down) while they are nearly straight up/down
// (or across): within a few pixels of zero, or within a few degrees of the axis.
// Once the hold lets go, movement picks up from 0 (not from where the Pencil has
// got to) and goes in 1" steps; coming back into the zone holds at 0 again.
// st: per-drag memory of where each axis let go.
function stickZero(d, st = {}) {
  if (freeHeld) return [d[0], d[1]];
  const k = 6 / doc.view.scale, lean = Math.tan((5 * Math.PI) / 180), step = 1;
  const out = [0, 0];
  for (const a of [0, 1]) {
    const v = d[a], T = Math.max(k, lean * Math.abs(d[1 - a]));
    const s0 = st[a] || (st[a] = { lock: true, base: 0 });
    if (Math.abs(v) < T) { s0.lock = true; s0.base = 0; out[a] = 0; continue; }
    if (s0.lock) { s0.lock = false; s0.base = Math.sign(v) * T; }
    out[a] = Math.round((v - s0.base) / step) * step;
  }
  return out;
}
// stickZero along whichever grid the move is heading along most nearly: the main grid
// (across/up-down) or, when it's on, the second grid at its angle. While the move holds
// to one of that grid's lines it goes freely along it in 1" steps.
// Returns { out: [dx, dy], locked: on a grid line, framed: along the second grid }.
function stickAxes(d, st) {
  const frames = [0];
  if (doc.grid2 && doc.grid2.on && ((doc.grid2.angle % 90) + 90) % 90) frames.push((doc.grid2.angle * Math.PI) / 180);
  let best = 0, bestDev = Infinity;
  frames.forEach((a, i) => {
    const c = Math.cos(a), sn = Math.sin(a), u = d[0] * c + d[1] * sn, v = -d[0] * sn + d[1] * c;
    const m = Math.max(Math.abs(u), Math.abs(v)), dev = m ? Math.min(Math.abs(u), Math.abs(v)) / m : 0;
    if (dev < bestDev - 1e-9) { bestDev = dev; best = i; }
  });
  const f = st.frames || (st.frames = []);
  const sf = f[best] || (f[best] = {});
  if (best === 0) { const z = stickZero(d, sf); return { out: z, locked: z[0] === 0 || z[1] === 0, framed: false }; }
  const a = frames[best], c = Math.cos(a), sn = Math.sin(a);
  const z = stickZero([d[0] * c + d[1] * sn, -d[0] * sn + d[1] * c], sf);
  return { out: [z[0] * c - z[1] * sn, z[0] * sn + z[1] * c], locked: z[0] === 0 || z[1] === 0, framed: true };
}
function snapDelta(dx, dy, st) {
  if (freeHeld) return [dx, dy];
  const r = stickAxes([dx, dy], st);
  // along a grid line: 1" steps, free of the grid snap
  if (r.locked || r.framed || prefs.mode !== 'straight' || !doc.grid.snap) return r.out;
  const inc = doc.grid.snap;
  return [Math.round(r.out[0] / inc) * inc, Math.round(r.out[1] / inc) * inc];
}

let selectMore = false; // Select tool: taps add to (or take away from) the selection
let elevWallPick = null; // a wall picked on a selected elevation: { elevId, wallId }
let elevOpPick = null;   // a window or door picked on one: { elevId, opId }
function startSelectDrag(wp, sp) {
  if (repeatPick) { drag = { kind: 'repeat', start: wp, sp0: sp }; return; }
  if (mirrorPick) { drag = { kind: 'mirror', start: wp, cur: wp }; return; }
  // On a selected elevation: tap a wall to pick it (its height can then be set), or drag its top
  if (refCopy) { drag = { kind: 'refPick', start: wp, cur: wp, sp0: sp }; return; }
  const selEl = selection.size === 1 ? doc.elements.find((x) => x.type === 'elev' && !x.ref && selection.has(x.id)) : null;
  if (selEl) {
    const v = elevView(selEl), [x, h] = toElevLocal(selEl, wp);
    // a window or door: pick it (its style and sizes can then be set)
    const op = [...v.wins, ...v.doors].find((o) => x >= o.x0 && x <= o.x1 && h >= o.sill && h <= o.head);
    if (op) { elevOpPick = { elevId: selEl.id, opId: op.opId }; elevWallPick = null; renderOptions(); requestRender(); return; }
    elevOpPick = null;
    const pick = v.pick && v.pick(x, Math.max(0.1, h));
    const near = pick && Math.abs(h - pick.top) * doc.view.scale < 16;
    const topPick = !pick && v.pick && h > 0 && (() => { const q = v.pick(x, h - 12 / doc.view.scale); return q && Math.abs(h - q.top) * doc.view.scale < 16 ? q : null; })();
    const p = near ? pick : topPick || pick;
    if (p) {
      elevWallPick = { elevId: selEl.id, wallId: p.wallId };
      if (near || topPick) drag = { kind: 'wallTop', elevId: selEl.id, wallId: p.wallId, h0: p.top, t0: performance.now(), sp0: sp };
      renderOptions(); requestRender();
      return;
    }
  }
  elevWallPick = null; elevOpPick = null;
  const rh = rotateHandle(doc.elements);
  if (rh) {
    const q = toScreen(rh.p);
    if (Math.hypot(q[0] - sp[0], q[1] - sp[1]) <= 18) {
      drag = { kind: 'rotate', C: rh.C, a0: Math.atan2(wp[1] - rh.C[1], wp[0] - rh.C[0]), deg: 0, handle: rh };
      return;
    }
  }
  const h = handleAt(sp);
  if (h && h.mull != null) { drag = { kind: 'mull', id: h.id, k: h.mull }; return; }
  if (h && h.fsize) { drag = { kind: 'fsize', id: h.id, s: h.fsize }; return; }
  if (h && h.stairPt) { drag = { kind: 'stairMove', id: h.id, pt: h.stairPt }; return; }
  if (h && h.stairBrk) { drag = { kind: 'stairBrk', id: h.id }; return; }
  if (h && h.poly) {
    // a level's corner (or a new one, pulled from the middle of an edge)
    const el = byIdMap().get(h.id);
    drag = { kind: 'vertex', h: h.ins != null ? { id: h.id, idx: h.ins + 1 } : { id: h.id, idx: h.idx }, ins: h.ins, poly: true, joined: [], start: wp, sctx: buildSnapCtx(new Set([h.id]), el.type) };
    return;
  }
  if (h) {
    // Drag a vertex; other ends joined to it come along only if they're selected too
    // (only what's selected moves: an unselected line ending there stays put).
    const el = byIdMap().get(h.id);
    const joined = [];
    for (const o of doc.elements) {
      if ((o.type !== 'line' && o.type !== 'wall') || o.id === h.id || !selection.has(o.id)) continue;
      o.pts.forEach((p, i) => { if (dist(p, el.pts[h.idx]) < 0.5) joined.push({ id: o.id, idx: i }); });
    }
    drag = { kind: 'vertex', h, joined, start: wp, sctx: buildSnapCtx(new Set([h.id, ...joined.map((j) => j.id)]), el.type) };
    return;
  }
  // a patio's or deck's level marker: drag it to where its level should read
  const pm = doc.elements.find((e) => e.type === 'patio' && e.pts && e.pts.length >= 3 && (() => { const q = toScreen(patioMark(e)); return Math.hypot(q[0] - sp[0], q[1] - sp[1]) <= 14 || onPatioMark(e, toWorld(sp[0], sp[1])); })());
  if (pm) {
    if (!selection.has(pm.id)) { selection.clear(); selection.add(pm.id); renderOptions(); }
    drag = { kind: 'pmark', id: pm.id, start: wp, sp0: sp, m0: patioMark(pm), moved: false };
    requestRender(); return;
  }
  // Tapping again where the one thing selected is, picks the next thing under it (a patio under a
  // floor fill, a wall under a note…), round and round
  const cands = hitCandidates(wp);
  let hit = cands[0] || null, cycleTo = null;
  // (a floor fill is the bottom layer: with one selected, a tap on anything over it picks that thing)
  if (!selectMore && selection.size === 1 && cands.length > 1 && !(cands.find((c) => selection.has(c.id)) || {}).type?.startsWith('fill')) {
    const k = cands.findIndex((c) => selection.has(c.id));
    if (k >= 0) { hit = cands[k]; cycleTo = cands[(k + 1) % cands.length]; }
  }
  if (hit) {
    let untap = false;
    if (selectMore) {
      if (selection.has(hit.id)) untap = true; // a tap (no drag) on a selected item takes it out again
      else { selection.add(hit.id); expandGroups(); renderOptions(); }
    } else if (!selection.has(hit.id)) { selection.clear(); selection.add(hit.id); expandGroups(); renderOptions(); }
    if (hit.type === 'area') { drag = null; if (untap) { selection.delete(hit.id); renderOptions(); } requestRender(); return; } // a note sits at its area's centre; it doesn't move
    if (hit.type === 'dim' && selection.size === 1) {
      drag = { kind: 'dimOff', id: hit.id, start: wp, startSp: sp, off0: hit.off, n: dimGeom(hit).n, cycleTo };
      return;
    }
    if (hit.type === 'opening' && selection.size === 1) {
      const w = byIdMap().get(hit.wallId);
      const c = wallCenter(w), cum = cumLengths(c);
      drag = { kind: 'slide', id: hit.id, c, cum, s: arcPosition(c, cum, wp).s, orig: hit, moved: false, cycleTo, start: wp };
    } else {
      drag = { kind: 'move', start: wp, moved: false, untap: untap ? hit : null, cycleTo };
    }
    return;
  }
  drag = { kind: 'marquee', start: wp, cur: wp, ...(prefs.lasso ? { path: [wp] } : {}) };
}

function moveSelectDrag(wp, sp) {
  if (!drag) return;
  const els = doc.elements;
  if (drag.kind === 'mirror') {
    drag.cur = wp;
    const ax = mirrorAxisOf(drag);
    drag.ax = ax;
    if (!ax) { preview = null; requestRender(); return; }
    // the mirror line, shown long and dashed, with the result
    const R = 1e3, line = { id: '__mirror', type: 'line', pts: [[ax.A[0] - ax.u[0] * R, ax.A[1] - ax.u[1] * R], [ax.A[0] + ax.u[0] * R, ax.A[1] + ax.u[1] * R]], dash: 'center', weight: 'fine' };
    preview = [...mirroredDrawing(els, ax.A, ax.u, prefs.mirrorMode || 'copy').els, line];
    requestRender(); return;
  }
  if (drag.kind === 'repeat') {
    const v = [wp[0] - drag.start[0], wp[1] - drag.start[1]];
    if (Math.hypot(v[0], v[1]) * doc.view.scale < 10) { drag.dir = null; preview = null; moveReadout = null; requestRender(); return; }
    let best = null, bd = -2;
    for (const u of repeatDirs()) { const c = (u[0] * v[0] + u[1] * v[1]) / Math.hypot(v[0], v[1]); if (c > bd) { bd = c; best = u; } }
    if (!drag.dir || drag.dir[0] !== best[0] || drag.dir[1] !== best[1]) { drag.dir = best; preview = [...els, ...repeatCopies(els, best, repeatPick.n, repeatPick.sp)]; }
    moveReadout = { text: `${repeatPick.total} in all, ${formatInches(repeatPick.sp)} apart (${formatInches(repeatPick.n * repeatPick.sp)} first to last)`, at: sp };
    requestRender(); return;
  }
  if (drag.kind === 'pmark') {
    if (!drag.moved && Math.hypot(sp[0] - drag.sp0[0], sp[1] - drag.sp0[1]) < 4) return;
    drag.moved = true;
    const m = [drag.m0[0] + wp[0] - drag.start[0], drag.m0[1] + wp[1] - drag.start[1]];
    preview = els.map((x) => (x.id === drag.id ? { ...x, mark: m } : x));
    requestRender(); return;
  }
  if (drag.kind === 'mull') {
    // a window's mullion, slid along it: in ½" steps, or exactly where it makes equal panes
    const op = els.find((x) => x.id === drag.id), w = op && els.find((x) => x.id === op.wallId);
    if (!w) return;
    const g = openingGeom(op, w), L = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]) || 1;
    let t = ((wp[0] - g.a[0]) * (g.b[0] - g.a[0]) + (wp[1] - g.a[1]) * (g.b[1] - g.a[1])) / L * (g.width / L);
    t = Math.max(4, Math.min(g.width - 4, t));
    const even = freeHeld ? null : evenSpots(g.width).find((q) => Math.abs(q.at - t) < 1.5);
    const m = even ? { n: even.n, k: even.k } : freeHeld ? t : Math.round(t * 2) / 2;
    drag.moved = true;
    preview = els.map((x) => (x.id === op.id ? { ...x, mull: { ...x.mull, v: x.mull.v.map((q, k) => (k === drag.k ? m : q)) } } : x));
    moveReadout = { text: `${formatInches(even ? even.at : t)} from the end${even ? ` · ${even.n} equal panes` : ''}`, at: toScreen(wp) };
    return;
  }
  if (drag.kind === 'stairBrk') {
    const el = els.find((x) => x.id === drag.id);
    if (!el) return;
    const g = stairGeom(el);
    let a = g.local(wp)[0];
    a = Math.max(g.tread * 0.5, Math.min(g.run - g.tread * 0.5, freeHeld ? a : Math.round(a)));
    drag.moved = true;
    preview = els.map((x) => (x.id === el.id ? { ...x, brk: a } : x));
    moveReadout = { text: `Break ${formatInches(a)} along the run, ${formatInches(Math.round(g.rh * (1 + a / g.tread)))} above the floor`, at: toScreen(wp) };
    return;
  }
  if (drag.kind === 'stairMove') {
    const el = els.find((x) => x.id === drag.id);
    if (!el) return;
    const q = freeHeld ? wp : dimSnap(wp), P0 = stairGeom(el).at(drag.pt[0], drag.pt[1]);
    drag.moved = true;
    preview = els.map((x) => (x.id === el.id ? { ...x, p: [x.p[0] + q[0] - P0[0], x.p[1] + q[1] - P0[1]] } : x));
    return;
  }
  if (drag.kind === 'fsize') {
    // a Library piece pulled by a side or corner: the opposite side (or corner) stays put
    const f = els.find((x) => x.id === drag.id);
    if (!f) return;
    const c = Math.cos(f.angle || 0), sn = Math.sin(f.angle || 0), [sx, sy] = drag.s;
    const dx = wp[0] - f.p[0], dy = wp[1] - f.p[1], lx = dx * c + dy * sn, ly = -dx * sn + dy * c;
    const snap = (n) => Math.max(1, freeHeld ? n : Math.round(n * 2) / 2);
    let w = sx ? snap((lx + (sx * f.w) / 2) * sx) : f.w, d = sy ? snap((ly + (sy * f.d) / 2) * sy) : f.d;
    if (LOCKED_SHAPES.has(f.kind)) { const m = sx && sy ? Math.max(w, d) : sx ? w : d; w = d = m; }
    // centre: halfway from the fixed side to the pulled one (unchanged along an axis not pulled)
    const cx = sx ? sx * (w - f.w) / 2 : 0, cy = sy ? sy * (d - f.d) / 2 : 0;
    const p = [f.p[0] + cx * c - cy * sn, f.p[1] + cx * sn + cy * c];
    drag.moved = true;
    preview = els.map((x) => (x.id === f.id ? { ...x, w, d, p } : x));
    moveReadout = { text: `${formatInches(w)} × ${formatInches(d)}`, at: toScreen(wp) };
    return;
  }
  if (drag.kind === 'wallTop') {
    const e = els.find((x) => x.id === drag.elevId);
    if (!e) return;
    // (only on purpose: hold on the wall's top a moment first; a quick drag there changes nothing)
    if (!drag.armed) {
      if (drag.dead) return;
      const far = Math.hypot(sp[0] - drag.sp0[0], sp[1] - drag.sp0[1]) > 6;
      if (performance.now() - drag.t0 < 450) { if (far) { drag.dead = true; toast('To change a wall\'s height, hold on its top line a moment, then drag', 3500); } return; }
      drag.armed = true;
    }
    let h = toElevLocal(e, wp)[1];
    h = Math.max(12, freeHeld ? h : Math.round(h * 2) / 2);
    drag.newH = h; drag.moved = true;
    const plan = planOf(e);
    if (plan === doc) preview = els.map((x) => (x.id === drag.wallId ? { ...x, h } : x));
    moveReadout = { text: `Wall ${formatInches(h)}`, at: toScreen(wp) };
    return;
  }
  if (drag.kind === 'rotate') {
    let ang = Math.atan2(wp[1] - drag.C[1], wp[0] - drag.C[0]) - drag.a0;
    ang = Math.atan2(Math.sin(ang), Math.cos(ang));
    let deg = (ang * 180) / Math.PI;
    const near15 = Math.round(deg / 15) * 15;
    if (prefs.mode === 'straight' || Math.abs(deg - near15) < 3) deg = near15;
    drag.deg = deg;
    const f = rotateFn(drag.C[0], drag.C[1], (deg * Math.PI) / 180);
    const moving = withAttachedDims(els);
    preview = keepJoints(els, els.map((el) => (moving.has(el.id) ? turnElement(el, f) : el)), true);
    return;
  }
  if (drag.kind === 'vertex' && drag.poly) {
    let el = byIdMap(els).get(drag.h.id);
    if (!el) return;
    if (drag.ins != null) el = polyInsert(el, drag.ins);
    const v0 = el.pts[drag.h.idx];
    let q;
    if (el.type === 'roof') q = roofCornerSnap(wp, el, drag); // (a roof's corner: onto the walls' corners, as with the Roof tool)
    else {
      const sn = freeHeld ? { kind: 'none', point: wp } : snapPoint(wp, drag.sctx, { grid: prefs.mode === 'straight' });
      const z = stickZero([wp[0] - v0[0], wp[1] - v0[1]], drag.stick || (drag.stick = {}));
      q = sn.kind !== 'none' ? sn.point : [v0[0] + z[0], v0[1] + z[1]];
      q = [z[0] === 0 ? v0[0] : q[0], z[1] === 0 ? v0[1] : q[1]];
    }
    drag.d = [q[0] - v0[0], q[1] - v0[1]];
    let out = { ...el, pts: el.pts.map((p, j) => (j === drag.h.idx ? q : p)) };
    // dropped on the corner next to it: that corner goes (an outline keeps three at least)
    const n = out.pts.length, k = drag.h.idx, nb = [(k + n - 1) % n, (k + 1) % n].find((j) => dist(out.pts[j], q) * doc.view.scale < HANDLE_PX);
    drag.merge = nb != null && n > 3;
    if (drag.merge) out = polyRemove(out, k);
    if (out.type === 'roof') { if (roofShapeOK(out)) roofBad = null; else markRoofBad(out.pts, true); }
    preview = els.map((x) => (x.id === out.id ? out : x));
    requestRender(); return;
  }
  if (drag.kind === 'vertex') {
    const sn = freeHeld ? { kind: 'none', point: wp } : snapPoint(wp, drag.sctx, { grid: prefs.mode === 'straight' });
    const v0 = byIdMap(els).get(drag.h.id).pts[drag.h.idx];
    const z = stickZero([wp[0] - v0[0], wp[1] - v0[1]], drag.stick || (drag.stick = {}));
    // landing on something (a corner, end, wall or grid point) wins; otherwise 1" steps from where the hold let go
    let q = sn.kind !== 'none' ? sn.point : [v0[0] + z[0], v0[1] + z[1]];
    q = [z[0] === 0 ? v0[0] : q[0], z[1] === 0 ? v0[1] : q[1]];
    drag.d = [q[0] - v0[0], q[1] - v0[1]];
    const targets = new Map([[drag.h.id, [drag.h.idx]]]);
    for (const j of drag.joined) { if (!targets.has(j.id)) targets.set(j.id, []); targets.get(j.id).push(j.idx); }
    preview = els.map((el) => {
      const idxs = targets.get(el.id);
      if (!idxs) return el;
      let out = el;
      for (const i of idxs) out = moveVertex(out, i, q);
      return out;
    });
  } else if (drag.kind === 'move') {
    let [dx, dy] = [wp[0] - drag.start[0], wp[1] - drag.start[1]];
    if (!drag.moved && Math.hypot(dx, dy) * doc.view.scale < 4) return;
    drag.moved = true;
    if (shiftHeld) [dx, dy] = axisLock([dx, dy]);
    [dx, dy] = snapDelta(dx, dy, drag.stick || (drag.stick = {}));
    if (shiftHeld) [dx, dy] = axisLock([dx, dy]);
    { const r = selection.size === 1 ? els.find((x) => x.type === 'elev' && x.ref && selection.has(x.id)) : null;
      if (r && !freeHeld) [dx, dy] = refSnap(r, dx, dy); }
    drag.d = [dx, dy];
    const f = translateFn(dx, dy);
    const moving = withAttachedDims(els);
    preview = keepJoints(els, els.map((el) => (moving.has(el.id) ? transformElement(el, f) : el)), true);
  } else if (drag.kind === 'slide') {
    // (a finger's or the Pencil's wobble in a tap isn't a slide: so a second tap still goes on to the next thing there)
    if (!drag.moved && drag.start && dist(wp, drag.start) * doc.view.scale < 6) return;
    const L = drag.cum[drag.cum.length - 1];
    let ds = arcPosition(drag.c, drag.cum, wp).s - drag.s;
    if (prefs.mode === 'straight' && doc.grid.snap && !freeHeld) ds = Math.round(ds / doc.grid.snap) * doc.grid.snap;
    const o = drag.orig, w = o.s1 - o.s0;
    const s0 = Math.max(0, Math.min(L - w, o.s0 + ds));
    { const pa = subPolyline(drag.c, drag.cum, o.s0, o.s0)[0], pb = subPolyline(drag.c, drag.cum, s0, s0)[0]; if (pa && pb) drag.d = [pb[0] - pa[0], pb[1] - pa[1]]; }
    drag.moved = drag.moved || Math.abs(ds) > 0;
    preview = els.map((el) => (el.id === o.id ? { ...el, s0, s1: s0 + w } : el));
  } else if (drag.kind === 'marquee' || drag.kind === 'refPick') {
    drag.cur = wp;
    if (drag.path && dist(wp, drag.path[drag.path.length - 1]) * doc.view.scale > 3) { drag.path.push(wp); requestRender(); } if (drag.kind === 'refPick') requestRender();
  }
}

function endSelectDrag(cancelled) {
  const d = drag;
  drag = null;
  if (!d) return;
  if (d.kind === 'mirror') {
    preview = null;
    if (cancelled || !d.ax) { requestRender(); return; } // (a tap: still waiting for a drag)
    mirrorPick = null;
    const mode = prefs.mirrorMode || 'copy';
    const r = mirroredDrawing(doc.elements, d.ax.A, d.ax.u, mode);
    commit(r.els);
    selection.clear(); r.ids.forEach((id) => selection.add(id));
    renderOptions(); requestRender();
    toast(mode === 'copy' ? 'Mirrored copy added (Undo to take it back)' : mode === 'flip' ? 'Moved to the mirrored side' : 'Flipped in place');
    return;
  }
  if (d.kind === 'repeat') {
    preview = null; moveReadout = null;
    if (cancelled || !d.dir) { requestRender(); return; } // (a tap: still waiting for a drag)
    const rp = repeatPick; repeatPick = null;
    const copies = repeatCopies(doc.elements, d.dir, rp.n, rp.sp);
    commit([...doc.elements, ...copies]);
    selection.clear(); copies.forEach((c) => selection.add(c.id));
    renderOptions(); requestRender();
    toast(`${rp.total} in all, ${formatInches(rp.sp)} apart (Undo to take the copies back)`);
    return;
  }
  if (d.kind === 'mull' || d.kind === 'fsize' || d.kind === 'stairMove' || d.kind === 'stairBrk') {
    const p = preview; preview = null; moveReadout = null;
    if (!cancelled && d.moved && p) commit(p);
    renderOptions(); requestRender();
    return;
  }
  if (d.kind === 'wallTop') {
    preview = null; moveReadout = null;
    const e = doc.elements.find((x) => x.id === d.elevId);
    if (!cancelled && d.moved && e) setWallHeight(e, d.wallId, d.newH);
    renderOptions(); requestRender();
    return;
  }
  if (d.kind === 'refPick') { if (!cancelled) refPickEnd(d); return; }
  if (d.kind === 'marquee') {
    const a = d.start, b = d.cur || d.start;
    const loop = d.path && d.path.length > 2 ? [...d.path, b] : null;
    const box = loop
      ? { x0: Math.min(...loop.map((q) => q[0])), y0: Math.min(...loop.map((q) => q[1])), x1: Math.max(...loop.map((q) => q[0])), y1: Math.max(...loop.map((q) => q[1])) }
      : { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
    if (!selectMore) selection.clear();
    if ((box.x1 - box.x0) * doc.view.scale > 6 || (box.y1 - box.y0) * doc.view.scale > 6) {
      const byId = byIdMap();
      // (lasso: everything wholly inside the loop: its points, or for a piece without them its box's corners)
      const inLoop = (el, r) => {
        const P = el.type === 'wall' ? [...offsetPolyline(wallCenter(el), el.thick / 2, false), ...offsetPolyline(wallCenter(el), -el.thick / 2, false)]
          : el.pts && el.pts.length ? el.pts : [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
        return P.every((q) => pointInPolygon(q, loop));
      };
      for (const el of doc.elements) {
        const r = elementBounds(el, byId);
        if (el.type === 'elev' && el.ref && el.refLock) continue;
        if (el.type === 'area' || !r || r.x0 < box.x0 || r.x1 > box.x1 || r.y0 < box.y0 || r.y1 > box.y1) continue;
        if (!loop || inLoop(el, r)) selection.add(el.id);
      }
      // roofs, patios and decks on the walls picked come along (their overhangs often reach past the box)
      const wallsIn = doc.elements.filter((e) => e.type === 'wall' && selection.has(e.id));
      if (wallsIn.length) {
        const wb = unionBounds(wallsIn.map((w) => elementBounds(w, byId)));
        for (const el of doc.elements) {
          if ((el.type !== 'roof' && el.type !== 'patio') || selection.has(el.id) || !el.pts) continue;
          const pad = (el.overhang || 0) + 30;
          if (el.pts.every((q) => q[0] >= wb.x0 - pad && q[0] <= wb.x1 + pad && q[1] >= wb.y0 - pad && q[1] <= wb.y1 + pad)) selection.add(el.id);
        }
      }
      expandGroups();
    }
    renderOptions();
    return;
  }
  // a tap (no drag) on the one thing selected: the next thing under it
  if (!cancelled && d.cycleTo && !d.moved && !preview) {
    selection.clear(); selection.add(d.cycleTo.id); expandGroups();
    renderOptions(); requestRender(); return;
  }
  const p = preview;
  preview = null;
  if (!cancelled && p && d.kind === 'rotate') { if (d.deg) commit(keepJoints(doc.elements, p, true)); return; }
  // (a roof dragged out of shape: say where, and leave it as it was)
  const badRoof = !cancelled && p && d.kind === 'vertex' && d.poly ? p.find((x) => x.id === d.h.id && x.type === 'roof' && !roofShapeOK(x)) : null;
  if (d.poly) roofBad = null;
  if (badRoof) refuseRoof(badRoof);
  else if (!cancelled && p && (d.kind === 'vertex' || d.moved)) {
    // (an end dragged: only what's selected moves; a piece meeting it that isn't selected stays put)
    let next = keepJoints(doc.elements, p, d.kind !== 'vertex', d.kind === 'vertex' && !d.poly ? new Set(selection) : null);
    // a wall's end dragged onto the end of another running on in line: they become one wall
    if (d.kind === 'vertex' && !d.poly) {
      const w = next.find((x) => x.id === d.h.id);
      if (w && w.type === 'wall' && (d.h.idx === 0 || d.h.idx === w.pts.length - 1)) {
        for (const o of next) {
          if (o.type !== 'wall' || o.id === w.id) continue;
          const j = joinWalls(next, o.id, w.id, 3);
          if (j) { next = j; selection.delete(w.id); toast('Joined into one wall (Undo to keep them apart)'); break; }
        }
      }
    }
    commit(next);
  }
  else if (!cancelled && d.kind === 'move' && !d.moved && d.untap) {
    const g = d.untap.group;
    for (const e of doc.elements) if (e.id === d.untap.id || (g && e.group === g)) selection.delete(e.id);
    renderOptions(); requestRender();
  }
}

// Where the rotate handle sits: above the middle of the selection.
function rotateHandle(els) {
  if (prefs.tool !== 'select' || !selection.size) return null;
  const byId = byIdMap(els);
  const sel = [...selection].map((id) => byId.get(id)).filter(Boolean);
  if (!sel.length || sel.every((e) => e.type === 'opening' || e.type === 'area')) return null;
  // (nor for levels on their own: patios, decks, level zones, roofs and their markers; reshape them by their corners)
  if (sel.every((e) => LEVEL_SHAPES.has(e.type) || e.type === 'spot' || e.type === 'flmark')) return null;
  // while rotating, keep the handle where it started
  if (drag && drag.kind === 'rotate' && drag.handle) return drag.handle;
  const b = unionBounds(sel.map((e) => elementBounds(e, byId)));
  if (!b) return null;
  const C = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  const top = [C[0], b.y0];
  const h = { C, top, p: [C[0], b.y0 - 34 / doc.view.scale] };
  if (drag && drag.kind === 'rotate') drag.handle = h;
  return h;
}

// ---------- keep joints through moves ----------
// Before a move: which wall/line ends meet which (shared corners, and ends
// butting into another's side). After: any that came apart are rebuilt.
// A butting end slides along its own line to meet the other again; a shared
// corner goes to where the two lines now cross.
const centreOf = (e) => (e.type === 'wall' ? wallCenter(e) : e.pts);
function endDirOf(c, atStart) {
  // direction pointing out of the end, measured over about a foot
  const n = c.length, E = atStart ? c[0] : c[n - 1];
  let k = atStart ? 1 : n - 2;
  while (k > 0 && k < n - 1 && dist(E, c[k]) < 12) k += atStart ? 1 : -1;
  return norm2(E, c[k]);
}
const jointCache = new WeakMap();
function captureJoints(els) {
  let joints = jointCache.get(els);
  if (!joints) { joints = findJoints(els); jointCache.set(els, joints); }
  return joints;
}
function findJoints(els) {
  const joints = [];
  const items = els.filter((e) => (e.type === 'wall' || e.type === 'line') && e.pts.length >= 2);
  // each piece's centreline and bounds, worked out once
  const box = new Map(items.map((e) => {
    const c = centreOf(e), pad = (e.type === 'wall' ? e.thick / 2 : 0) + 0.6;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of c) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return [e, { c, x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad }];
  }));
  for (const X of items) {
    const cx = box.get(X).c;
    if (isClosed(cx)) continue;
    for (const xs of [true, false]) {
      const E = xs ? cx[0] : cx[cx.length - 1];
      for (const Y of items) {
        if (Y === X || Y.type !== X.type) continue;
        const by = box.get(Y);
        if (E[0] < by.x0 || E[0] > by.x1 || E[1] < by.y0 || E[1] > by.y1) continue; // too far to touch
        const cy = by.c;
        const yEnds = isClosed(cy) ? [] : [[true, cy[0]], [false, cy[cy.length - 1]]];
        const corner = yEnds.find(([, P]) => dist(P, E) < 0.6);
        if (corner) { joints.push({ kind: 'corner', x: X.id, xs, y: Y.id, ys: corner[0] }); continue; }
        const h = Y.type === 'wall' ? Y.thick / 2 : 0;
        if (closestOnPolyline(E, cy).d <= h + 0.6) joints.push({ kind: 'tee', x: X.id, xs, y: Y.id });
      }
    }
  }
  return joints;
}
function lineLine(P, d, Q, e) {
  const den = d[0] * e[1] - d[1] * e[0];
  if (Math.abs(den) < 1e-6) return null;
  const t = ((Q[0] - P[0]) * e[1] - (Q[1] - P[1]) * e[0]) / den;
  return [P[0] + d[0] * t, P[1] + d[1] * t];
}
// Moves the centreline end of e (a fresh copy) to P; for walls drawn by a face
// the drawn line moves by the same amount.
function moveEndTo(e, atStart, P) {
  const c = centreOf({ ...e }), cur = atStart ? c[0] : c[c.length - 1];
  const q = atStart ? e.pts[0] : e.pts[e.pts.length - 1];
  q[0] += P[0] - cur[0]; q[1] += P[1] - cur[1];
}
// wallsOnly: only walls keep their joints (moving or turning selected lines leaves the lines they
// touch where they are; walls still stay joined)
// only: if given, just the joints between these pieces are kept (the rest come apart)
function keepJoints(before, after, wallsOnly = false, only = null) {
  const prevById = new Map(before.map((e) => [e.id, e]));
  const joints = captureJoints(before).filter((j) => (!wallsOnly || (prevById.get(j.x) || {}).type === 'wall') && (!only || (only.has(j.x) && only.has(j.y))));
  if (!joints.length) return after;
  const changed = new Set(after.filter((e) => prevById.get(e.id) !== e).map((e) => e.id));
  if (!changed.size) return after;
  // pieces are copied only when a joint actually touches them
  const afterById = new Map(after.map((e) => [e.id, e]));
  const work = new Map();
  const workOf = (id) => {
    if (work.has(id)) return work.get(id);
    const e = afterById.get(id);
    const w = e && (e.type === 'wall' || e.type === 'line') ? { ...e, pts: e.pts.map((p) => p.slice()) } : e;
    work.set(id, w);
    return w;
  };
  const limit = 50 * 12;
  let fixed = 0;
  for (const j of joints) {
    if (!changed.has(j.x) && !changed.has(j.y)) continue;
    const X = workOf(j.x), Y = workOf(j.y);
    if (!X || !Y) continue;
    const cx = centreOf({ ...X }), cy = centreOf({ ...Y });
    const EX = j.xs ? cx[0] : cx[cx.length - 1];
    const dX = endDirOf(cx, j.xs);
    if (j.kind === 'corner') {
      const EY = j.ys ? cy[0] : cy[cy.length - 1];
      if (dist(EX, EY) < 0.3) continue;
      let P = lineLine(EX, dX, EY, endDirOf(cy, j.ys));
      if (!P || dist(P, EX) > limit || dist(P, EY) > limit) {
        // (nearly) in line: the end that didn't move goes to the one that did
        P = changed.has(j.x) && !changed.has(j.y) ? EX : changed.has(j.y) && !changed.has(j.x) ? EY : [(EX[0] + EY[0]) / 2, (EX[1] + EY[1]) / 2];
      }
      moveEndTo(X, j.xs, P); moveEndTo(Y, j.ys, P);
      fixed++;
    } else {
      const h = Y.type === 'wall' ? Y.thick / 2 : 0;
      if (closestOnPolyline(EX, cy).d <= h + 0.6) continue; // still touching
      // slide X's end along its own line until it meets Y's centreline again
      let best = null;
      for (let k = 1; k < cy.length; k++) {
        const P = lineLine(EX, dX, cy[k - 1], [cy[k][0] - cy[k - 1][0], cy[k][1] - cy[k - 1][1]]);
        if (!P) continue;
        const onSeg = closestOnPolyline(P, [cy[k - 1], cy[k]]).d < 0.01;
        if (!onSeg) continue;
        const dd = dist(P, EX);
        if (dd <= limit && (!best || dd < best.dd)) best = { P, dd };
      }
      if (best) { moveEndTo(X, j.xs, best.P); fixed++; }
    }
  }
  if (!fixed) return after;
  return after.map((e) => {
    const w = work.get(e.id);
    if (!w || w === e || !(w.type === 'wall' || w.type === 'line')) return e;
    const moved = w.pts.some((p, i) => dist(p, e.pts[i]) > 0.01);
    if (!moved) return e;
    return w.skel ? { ...w, skel: syncSkel(w.skel, w.pts) } : w;
  });
}

// ---------- clean up joints ----------
// Tidies wall and line joints that nearly meet: ends that almost touch become
// one corner; ends that stop just short of a wall/line reach it; ends that
// poke a little past one are trimmed back. Works on the selection, or on
// everything when nothing is selected.
function cleanupJoints() {
  log(`cleanup start: ${doc.elements.length} elements, ${selection.size} selected`);
  const inScope = (e) => !selection.size || selection.has(e.id);
  const tolOf = (e) => (e.type === 'wall' ? Math.max(e.thick * 1.5, 9) : 6);
  let els = doc.elements.map((e) => ((e.type === 'wall' || e.type === 'line') ? { ...e, pts: e.pts.map((p) => p.slice()) } : e));
  const open = els.filter((e) => (e.type === 'wall' || e.type === 'line') && !isClosed(e.pts) && e.pts.length >= 2);
  // Work on the wall's centreline ends (for walls drawn by a face, the drawn
  // line is moved by the same amount).
  const centre = (e) => (e.type === 'wall' ? wallCenter({ ...e, pts: e.pts }) : e.pts);
  const endOf = (e, atStart) => { const c = centre(e); return (atStart ? c[0] : c[c.length - 1]).slice(0, 2); };
  const moveEnd = (e, atStart, P) => {
    const cur = endOf(e, atStart), d = [P[0] - cur[0], P[1] - cur[1]];
    const q = atStart ? e.pts[0] : e.pts[e.pts.length - 1];
    q[0] += d[0]; q[1] += d[1];
  };
  let fixes = 0;
  // 1. ends that nearly meet
  const ends = [];
  for (const e of open) { ends.push({ e, s: true }); ends.push({ e, s: false }); }
  for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length; b++) {
    const A = ends[a], B = ends[b];
    if (A.e === B.e || A.e.type !== B.e.type) continue;
    if (!inScope(A.e) && !inScope(B.e)) continue;
    const PA = endOf(A.e, A.s), PB = endOf(B.e, B.s);
    const d = dist(PA, PB);
    if (d < 0.05 || d > Math.max(tolOf(A.e), tolOf(B.e))) continue;
    // keep the end that's already right (on the grid, or on the longer element); move the other
    const inc = doc.grid.snap || 0;
    const onGrid = (P) => inc > 0 && Math.abs(P[0] / inc - Math.round(P[0] / inc)) < 0.01 && Math.abs(P[1] / inc - Math.round(P[1] / inc)) < 0.01;
    let keepA;
    if (!inScope(A.e)) keepA = true; else if (!inScope(B.e)) keepA = false;
    else if (onGrid(PA) !== onGrid(PB)) keepA = onGrid(PA);
    else keepA = polylineLength(A.e.pts) >= polylineLength(B.e.pts);
    if (keepA) moveEnd(B.e, B.s, PA); else moveEnd(A.e, A.s, PB);
    fixes++;
  }
  // 2. ends just short of, or just past, another wall/line
  els = els.map((e) => {
    if (!open.includes(e) || !inScope(e)) return e;
    const targets = els.filter((o) => o !== e && o.type === e.type)
      .map((o) => ({ pts: centre(o), h: o.type === 'wall' ? o.thick / 2 : 0 }));
    if (!targets.length) return e;
    const c = centre(e).map((p) => p.slice(0, 2));
    const fitted = fitEndsToTargets(c, targets, tolOf(e));
    const s0 = fitted[0], s1 = fitted[fitted.length - 1];
    const moved0 = dist(s0, c[0]) > 0.01, moved1 = dist(s1, c[c.length - 1]) > 0.01;
    if (!moved0 && !moved1) return e;
    if (moved0) moveEnd(e, true, s0);
    if (moved1) moveEnd(e, false, s1);
    fixes += (moved0 ? 1 : 0) + (moved1 ? 1 : 0);
    return { ...e };
  });
  // keep skeleton ends in step with moved ends
  els = els.map((e) => (e.skel && (e.type === 'wall' || e.type === 'line') ? { ...e, skel: syncSkel(e.skel, e.pts) } : e));
  log(`cleanup: ${open.length} open walls/lines, ${fixes} fixes`);
  if (!fixes) { toast(`No loose joints found (${open.length} open walls/lines checked)`); return; }
  commit(els);
  toast(`Cleaned up ${fixes} joint${fixes === 1 ? '' : 's'}`);
}

// ---------- groups ----------
function expandGroups() {
  const gs = new Set(doc.elements.filter((e) => selection.has(e.id) && e.group).map((e) => e.group));
  if (gs.size) for (const e of doc.elements) if (e.group && gs.has(e.group)) selection.add(e.id);
}
function groupSelection() {
  const g = uid();
  commit(doc.elements.map((e) => (selection.has(e.id) && e.type !== 'opening' ? { ...e, group: g } : e)));
  toast('Grouped: tap any part to select them all');
  renderOptions();
}
function ungroupSelection() {
  commit(doc.elements.map((e) => { if (!selection.has(e.id) || !e.group) return e; const n = { ...e }; delete n.group; return n; }));
  renderOptions();
}

// ---------- separate ----------
// How many straight/curved runs (between real corners) a wall or line has.
function segmentCount(e) {
  return findAnchors(e.skel || e.pts).length - 1;
}

// Doors/windows on an old wall move to whichever new wall piece they sit on.
function reassignOpenings(oldWall, newEls, elements = doc.elements) {
  return elements.filter((o) => o.type === 'opening' && o.wallId === oldWall.id).map((o) => {
    const g = openingGeom(o, oldWall);
    for (const ne of newEls) {
      if (ne.type !== 'wall') continue;
      const c = wallCenter(ne);
      if (closestOnPolyline(g.a, c).d > ne.thick / 2 + 0.5 || closestOnPolyline(g.b, c).d > ne.thick / 2 + 0.5) continue;
      const cum = cumLengths(c);
      const sa = arcPosition(c, cum, g.a).s, sb = arcPosition(c, cum, g.b).s;
      return { ...o, wallId: ne.id, s0: Math.min(sa, sb), s1: Math.max(sa, sb) };
    }
    return null;
  }).filter(Boolean);
}

// Intersect: brings two walls/lines together where their lines meet. Ends short of
// the meeting point are extended to it, overshooting ends are trimmed back, and a
// piece the other one runs into partway along is left alone (a T).
// corner = true: always make an L, clipping each piece at the meeting point and keeping its longer part.
function intersectSelection(corner) {
  const [A, B] = selectedElements();
  if (!A || !B) return;
  const fa = fitAxis(A), fb = fitAxis(B);
  if (corner && fa && fb && fa.straight && fb.straight) { cornerStraight(A, B, fa, fb); return; }
  const ideal = (e) => (e.type === 'wall' ? idealCenter(e) : (e.skel || e.pts)).map((p) => [p[0], p[1]]);
  const cA = ideal(A), cB = ideal(B);
  // Which ends face each other: try all four pairings, keep the one whose ends are nearest the meeting point.
  let best = null;
  for (const sa of [true, false]) for (const sb of [true, false]) {
    const EA = sa ? cA[0] : cA[cA.length - 1], EB = sb ? cB[0] : cB[cB.length - 1];
    const X = lineLine(EA, endDirOf(cA, sa), EB, endDirOf(cB, sb));
    if (!X) continue;
    const score = dist(X, EA) + dist(X, EB);
    if (!best || score < best.score) best = { sa, sb, X, score };
  }
  if (!best) { toast('These run parallel, so they never meet'); return; }
  if (Math.max(...best.X.map(Math.abs)) > 1e6) { toast('These are too nearly parallel to meet'); return; }
  // What happens to one piece's end: extend to X, trim back to X, or stay (X is partway along it).
  const plan = (c, atStart, X) => {
    const cum = cumLengths(c), L = cum[cum.length - 1];
    const E = atStart ? c[0] : c[c.length - 1], dOut = endDirOf(c, atStart);
    const beyond = (X[0] - E[0]) * dOut[0] + (X[1] - E[1]) * dOut[1];
    const near = closestOnPolyline(X, c);
    if (beyond > 0.05 || near.d > 0.5) return beyond > -0.05 ? { act: 'extend' } : { act: 'stay' };
    const sX = arcPosition(c, cum, X).s, tail = atStart ? sX : L - sX;
    if (tail < 0.05) return { act: 'none' };
    if (corner) return tail < L / 2 ? { act: 'trim', sX } : { act: 'stay' };
    return tail < Math.min(L / 2, 18) ? { act: 'trim', sX } : { act: 'stay' }; // only a short overshoot is trimmed
  };
  let pA = plan(cA, best.sa, best.X), pB = plan(cB, best.sb, best.X);
  // Intersect, lines crossing (or one meeting the other partway): each is cut there, so the crossing is a node
  if (!corner && A.type === 'line' && B.type === 'line' && (pA.act === 'stay' || pB.act === 'stay')) {
    const X = best.X;
    const reach = (e, c, atStart, p) => (p.act === 'extend' || p.act === 'trim' ? (() => { const n = { ...e, pts: e.pts.map((q) => q.slice()) }; moveEndTo(n, atStart, X); return [n]; })() : p.act === 'stay' ? splitLineAt(e, X) : [e]);
    const outA = reach(A, cA, best.sa, pA), outB = reach(B, cB, best.sb, pB);
    if (outA && outB) {
      commit([...doc.elements.filter((e) => e.id !== A.id && e.id !== B.id), ...outA, ...outB]);
      selection.clear(); renderOptions();
      toast('Intersected: they now meet at a node');
      return;
    }
  }
  if (pA.act === 'stay' && pB.act === 'stay') { toast(corner ? 'These cross near the middle of both: use Trim to remove the parts you don\'t want' : 'These cross partway along both: tap Corner to clip them into an L'); return; }
  if (pA.act === 'none' && pB.act === 'none') { toast('Already joined'); return; }
  // A piece that runs into the side of the other (a T) meets it at its face, if it's a line meeting a wall.
  const meetPoint = (mover, other, otherC, sOther) => {
    if (!(mover.type === 'line' && other.type === 'wall')) return best.X;
    const c = mover === A ? cA : cB, atStart = mover === A ? best.sa : best.sb;
    const E = atStart ? c[0] : c[c.length - 1], d = endDirOf(c, atStart);
    const dO = endDirOf(otherC, sOther), n = [-dO[1], dO[0]], h = other.thick / 2;
    const cands = [1, -1].map((k) => lineLine(E, d, [best.X[0] + n[0] * k * h, best.X[1] + n[1] * k * h], dO)).filter(Boolean);
    return cands.sort((p, q) => dist(p, E) - dist(q, E))[0] || best.X;
  };
  const apply = (e, c, atStart, p, P) => {
    if (p.act === 'stay' || p.act === 'none') return e;
    const n = { ...e, pts: e.pts.map((q) => q.slice()) };
    // cut a polyline (the drawn points, or the skeleton) back to where it passes P
    const cutAt = (pts) => {
      const cum = cumLengths(pts), L = cum[cum.length - 1], sP = arcPosition(pts, cum, P).s;
      return atStart ? subPolyline(pts, cum, sP, L) : subPolyline(pts, cum, 0, sP);
    };
    if (p.act === 'trim') {
      n.pts = cutAt(n.pts);
      if (n.skel) n.skel = cutAt(n.skel);
    }
    moveEndTo(n, atStart, P);
    if (n.skel) n.skel = syncSkel(n.skel, n.pts);
    return n;
  };
  const tee = pA.act === 'stay' || pB.act === 'stay';
  const PA = tee && pB.act === 'stay' ? meetPoint(A, B, cB, best.sb) : best.X;
  const PB = tee && pA.act === 'stay' ? meetPoint(B, A, cA, best.sa) : best.X;
  const nA = apply(A, cA, best.sa, pA, PA), nB = apply(B, cB, best.sb, pB, PB);
  // keep doors and windows where they were on the changed walls
  const fresh = new Map([[A.id, nA], [B.id, nB]]);
  const ops = [];
  for (const [old, neu] of [[A, nA], [B, nB]]) if (old !== neu && old.type === 'wall') ops.push(...reassignOpenings(old, [neu]));
  const opIds = new Set(ops.map((o) => o.id));
  const changedWalls = new Set([[A, nA], [B, nB]].filter(([o, n]) => o !== n && o.type === 'wall').map(([o]) => o.id));
  const els = doc.elements
    .filter((e) => !(e.type === 'opening' && changedWalls.has(e.wallId) && !opIds.has(e.id))) // trimmed away with the wall
    .map((e) => fresh.get(e.id) || (opIds.has(e.id) ? ops.find((o) => o.id === e.id) : e));
  commit(els);
  renderOptions();
  toast(tee ? 'Joined at a T' : 'Joined at a corner');
}

// Break line: two lines that cross (or one ending on the other); the one tapped is cut there.
let breakPick = null; // { ids: [a, b], X }
function linesCross(A, B) {
  for (let i = 1; i < A.pts.length; i++) for (let j = 1; j < B.pts.length; j++) {
    const p1 = A.pts[i - 1], p2 = A.pts[i], q1 = B.pts[j - 1], q2 = B.pts[j];
    const r = [p2[0] - p1[0], p2[1] - p1[1]], t2 = [q2[0] - q1[0], q2[1] - q1[1]], den = r[0] * t2[1] - r[1] * t2[0];
    if (Math.abs(den) < 1e-9) continue;
    const w = [q1[0] - p1[0], q1[1] - p1[1]], t = (w[0] * t2[1] - w[1] * t2[0]) / den, u = (w[0] * r[1] - w[1] * r[0]) / den;
    const e = 1e-6;
    if (t < -e || t > 1 + e || u < -e || u > 1 + e) continue;
    const X = [p1[0] + r[0] * t, p1[1] + r[1] * t];
    // (where both only end there, there's nothing to break)
    const atEnd = (L) => dist(X, L.pts[0]) < 0.05 || dist(X, L.pts[L.pts.length - 1]) < 0.05;
    if (atEnd(A) && atEnd(B)) continue;
    return X;
  }
  return null;
}
// Every point where line A crosses another line or a wall (its centreline and both faces).
function crossingsOf(A) {
  const out = [];
  const segsX = (P, Q) => {
    for (let i = 1; i < P.length; i++) for (let j = 1; j < Q.length; j++) {
      const p1 = P[i - 1], p2 = P[i], q1 = Q[j - 1], q2 = Q[j];
      const r = [p2[0] - p1[0], p2[1] - p1[1]], t2 = [q2[0] - q1[0], q2[1] - q1[1]], den = r[0] * t2[1] - r[1] * t2[0];
      if (Math.abs(den) < 1e-9) continue;
      const w = [q1[0] - p1[0], q1[1] - p1[1]], t = (w[0] * t2[1] - w[1] * t2[0]) / den, u = (w[0] * r[1] - w[1] * r[0]) / den;
      if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) continue;
      out.push([p1[0] + r[0] * t, p1[1] + r[1] * t]);
    }
  };
  for (const o of doc.elements) {
    if (o.id === A.id || !o.pts || o.pts.length < 2) continue;
    if (o.type === 'line') segsX(A.pts, o.pts);
    else if (o.type === 'wall') { const c = wallCenter(o), cl = isClosed(c); for (const P of [c, offsetPolyline(c, o.thick / 2, cl), offsetPolyline(c, -o.thick / 2, cl)]) segsX(A.pts, P); }
  }
  return out;
}
function breakAt(wp) {
  const bp = breakPick; breakPick = null;
  if (!bp) return;
  // one line selected: break it where tapped, at the crossing nearby if there is one
  if (bp.one) {
    const e = byIdMap().get(bp.one);
    if (!e) { renderOptions(); return; }
    const on = closestOnPolyline(wp, e.pts);
    if (on.d * doc.view.scale > 30) { toast('Tap on the selected line: nothing broken'); renderOptions(); requestRender(); return; }
    const X = crossingsOf(e).filter((q) => dist(q, wp) * doc.view.scale < 30).sort((a, b) => dist(a, wp) - dist(b, wp))[0];
    const parts = splitLineAt(e, X || on.point);
    if (parts.length < 2) { toast('That\'s the end of the line: nothing broken'); renderOptions(); requestRender(); return; }
    commit(doc.elements.flatMap((x) => (x.id === e.id ? parts : [x])));
    selection.clear(); renderOptions(); requestRender();
    toast(X ? 'Line broken where they cross' : 'Line broken where tapped');
    return;
  }
  const byId = byIdMap();
  const cands = bp.ids.map((id) => byId.get(id)).filter(Boolean)
    .map((e) => ({ e, d: hitDistance(e, wp, byId) })).sort((a, b) => a.d - b.d);
  const hit = cands[0];
  if (!hit || hit.d > 14 / doc.view.scale) { toast('Not on either line: nothing broken'); renderOptions(); requestRender(); return; }
  const parts = splitLineAt(hit.e, bp.X);
  if (parts.length < 2) { toast('That line already ends there'); renderOptions(); requestRender(); return; }
  commit(doc.elements.flatMap((x) => (x.id === hit.e.id ? parts : [x])));
  selection.clear(); renderOptions(); requestRender();
  toast('Line broken where they cross');
}

// Align: two walls side by side. Tap a face of one: it stays put, and the other slides straight
// across (square to the face) until its face on that same side lines up with the one tapped.
let alignPick = null; // { ids: [a, b] }
// Repeat: copies of the selection in a row. { n: copies, sp: spacing } once typed; then a drag gives the way.
let repeatPick = null;
function openRepeatPanel() {
  closePopovers();
  movePanel.innerHTML = '';
  const h = document.createElement('h3'); h.textContent = 'Repeat in a row'; movePanel.append(h);
  const field = (label, value) => {
    const row = document.createElement('div'); row.className = 'dist';
    const l = document.createElement('span'); l.textContent = label; l.style.minWidth = '5.5em';
    const input = document.createElement('input'); input.type = 'text'; input.inputMode = 'decimal'; input.value = value;
    row.append(l, input); movePanel.append(row); return input;
  };
  const nIn = field('Total', String(prefs.repeatTotal || 11));
  const spIn = field('Spacing', formatInches(prefs.repeatSp || 10.5));
  const hint = document.createElement('p'); hint.className = 'hint'; hint.textContent = 'Total: how many there will be in all after the repeat, the one selected included (11 = it plus 10 copies). Spacing: from one to the next. Then drag from the drawing the way they should go.'; movePanel.append(hint);
  const go = document.createElement('button'); go.className = 'btn primary'; go.textContent = 'Drag the direction';
  go.addEventListener('click', () => {
    const total = Math.round(parseFloat(nIn.value)), sp = parseLength(spIn.value), n = total - 1;
    if (!(total >= 2 && total <= 200)) { toast('Total: how many in all, from 2 to 200'); return; }
    if (!(sp > 0)) { toast('Spacing: a distance, like 10.5 or 10 1/2'); return; }
    prefs.repeatTotal = total; prefs.repeatSp = sp; savePrefs();
    repeatPick = { n, total, sp };
    movePanel.hidden = true;
    renderOptions(); requestRender();
  });
  movePanel.append(go);
  for (const i of [nIn, spIn]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });
  movePanel.hidden = false;
  setTimeout(() => nIn.focus(), 0);
}
// The ways a row can go: along either grid, square to it, or at 45°.
function repeatDirs() {
  const angs = [0];
  if (doc.grid2 && doc.grid2.on) angs.push((doc.grid2.angle * Math.PI) / 180);
  const out = [];
  for (const a of angs) for (let k = 0; k < 8; k++) { const t = a + (k * Math.PI) / 4; out.push([Math.cos(t), Math.sin(t)]); }
  return out;
}
// Copies of the selection (with attached dimensions and openings) stepped k × spacing along dir, k = 1..n.
function repeatCopies(els, dir, n, sp) {
  const copying = withAttachedDims(els);
  const src = els.filter((x) => copying.has(x.id));
  const out = [];
  for (let k = 1; k <= n; k++) out.push(...cloneElements(src, els, translateFn(dir[0] * sp * k, dir[1] * sp * k)));
  return out;
}
function alignAt(wp) {
  const ap = alignPick; alignPick = null;
  if (!ap) return;
  const byId = byIdMap();
  const [A, B] = ap.ids.map((id) => byId.get(id));
  if (!A || !B) return;
  // the face nearest the tap, of either wall
  let best = null;
  for (const w of [A, B]) {
    const c = wallCenter(w), h = w.thick / 2;
    for (const side of [1, -1]) {
      const f = offsetPolyline(c, side * h, isClosed(c));
      const hit = closestOnPolyline(wp, f);
      if (!best || hit.d < best.d) best = { w, f, hit, side, d: hit.d };
    }
  }
  if (!best || best.d > 24 / doc.view.scale) { toast('Not on a face of either wall: nothing moved'); renderOptions(); requestRender(); return; }
  const T = best.w, M = T === A ? B : A;
  const f = best.f, i = Math.min(best.hit.seg, f.length - 2);
  const m = vNorm(vSub(f[i + 1], f[i]));
  // outward, from the tapped wall's middle toward that face
  const tc = wallCenter(T), ci = closestOnPolyline(best.hit.point, tc).point;
  let o = vNorm(vSub(best.hit.point, ci));
  if (!isFinite(o[0])) o = [-m[1], m[0]];
  // the stretch of the moving wall that runs alongside: the segment most nearly parallel and nearest
  const mc = wallCenter(M);
  let seg = -1, segD = Infinity;
  for (let k = 0; k + 1 < mc.length; k++) {
    const d = vNorm(vSub(mc[k + 1], mc[k]));
    if (Math.abs(d[0] * m[1] - d[1] * m[0]) > 0.035) continue; // (within about 2°)
    const mid = vMul(vAdd(mc[k], mc[k + 1]), 0.5), dd = dist(mid, best.hit.point);
    if (dd < segD) { segD = dd; seg = k; }
  }
  if (seg < 0) { toast('The walls aren’t parallel: nothing moved'); renderOptions(); requestRender(); return; }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const delta = dot(best.hit.point, o) - (dot(mc[seg], o) + M.thick / 2);
  if (Math.abs(delta) < 0.01) { toast('Already lined up'); renderOptions(); requestRender(); return; }
  const v = vMul(o, delta), mv = (p) => [p[0] + v[0], p[1] + v[1]];
  const moved = { ...M, pts: M.pts.map(mv), ...(M.skel ? { skel: M.skel.map(mv) } : {}) };
  commit(doc.elements.map((x) => (x.id === M.id ? moved : x)));
  renderOptions(); requestRender();
  toast(`Wall slid ${formatInches(Math.abs(delta))} to line up`);
}

// A line cut in two where it passes X (both pieces keep its weight and style).
function splitLineAt(e, X) {
  const c = e.pts.map((p) => [p[0], p[1]]), cum = cumLengths(c), L = cum[cum.length - 1];
  const sX = arcPosition(c, cum, X).s;
  if (sX < 0.05 || sX > L - 0.05) return [e];
  const a = subPolyline(c, cum, 0, sX), b = subPolyline(c, cum, sX, L);
  a[a.length - 1] = [X[0], X[1]]; b[0] = [X[0], X[1]];
  const base = { ...e }; delete base.skel;
  return [{ ...base, pts: a, arrowEnd: false }, { ...base, id: uid(), pts: b, arrowStart: false }];
}

// Radius: rounds the corner where two straight walls (or two straight lines) meet, with an arc of the
// radius asked for (to a wall's centreline), and joins them into one piece running round it.
function radiusSelection() {
  const [A, B] = selectedElements();
  if (!A || !B || A.type !== B.type) return;
  if (isClosed(A.pts) || isClosed(B.pts)) { toast('Radius joins two pieces with open ends'); return; }
  // each piece's line: a wall's centreline (straightened if sketched), a line's points
  const ideal = (e) => (e.type === 'wall' ? idealCenter(e) : (e.skel || e.pts)).map((p) => [p[0], p[1]]);
  const cA = ideal(A), cB = ideal(B);
  // The ends that make the corner: of the four pairings, the one whose end runs meet nearest their ends.
  // (Only the last straight run at each end matters, so either piece may already bend or curve.)
  let best = null;
  for (const sa of [true, false]) for (const sb of [true, false]) {
    const EA = sa ? cA[0] : cA[cA.length - 1], EB = sb ? cB[0] : cB[cB.length - 1];
    const dA = endDirOf(cA, sa), dB = endDirOf(cB, sb);
    const X = lineLine(EA, dA, EB, dB);
    if (!X || Math.max(...X.map(Math.abs)) > 1e6) continue;
    const score = dist(X, EA) + dist(X, EB);
    if (!best || score < best.score) best = { sa, sb, X, dA, dB, score };
  }
  if (!best) { toast('These run parallel, so there\'s no corner to round'); return; }
  const { sa, sb, X } = best;
  const uA = [-best.dA[0], -best.dA[1]], uB = [-best.dB[0], -best.dB[1]]; // from the corner back along each
  const theta = Math.acos(Math.max(-1, Math.min(1, uA[0] * uB[0] + uA[1] * uB[1])));
  if (theta < 0.05 || theta > Math.PI - 0.05) { toast('These are too nearly in line to round'); return; }
  const ans = prompt(`Radius of the corner${A.type === 'wall' ? ' (to the centre of the walls)' : ''}`, formatInches(prefs.lastRadius || 24));
  const r = ans == null ? null : parseLength(ans);
  if (!r || r <= 0) return;
  prefs.lastRadius = r; savePrefs();
  const t = r / Math.tan(theta / 2);
  const TA = [X[0] + uA[0] * t, X[1] + uA[1] * t], TB = [X[0] + uB[0] * t, X[1] + uB[1] * t];
  // Each piece, from its far end to where the arc starts. The arc may start in a gap past the piece's
  // end (it's extended to there), or back along its end run: the straight stretch at that end (a
  // sketched end that wobbles a little counts as straight), but not round its next bend.
  const kept = (c, atStart, T) => {
    const pts = atStart ? [...c].reverse() : c; // (ordered far end → corner end)
    const n = pts.length, E = pts[n - 1], d = endDirOf(c, atStart);
    const k = (T[0] - E[0]) * d[0] + (T[1] - E[1]) * d[1]; // how far past the end T is
    if (k >= -0.01) return [...pts, T];
    // back along the end run: segments heading the same way (within 4°)
    let run = 0, m = n - 1;
    while (m > 0) {
      const a = pts[m - 1], b = pts[m], L = dist(a, b);
      if (L > 1e-9 && ((b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1]) / L < Math.cos((4 * Math.PI) / 180)) break;
      run += L; m--;
    }
    if (-k > run - 0.25) return null;
    // cut where T is (it lies on the run)
    const out = pts.slice(0, m + 1);
    let left = -k;
    for (let q = n - 1; q > m; q--) {
      const L = dist(pts[q - 1], pts[q]);
      if (left <= L) { out.push(...pts.slice(m + 1, q)); break; }
      left -= L;
    }
    out.push(T);
    return out;
  };
  const keptA = kept(cA, sa, TA), keptB0 = kept(cB, sb, TB);
  if (!keptA || !keptB0) {
    // room: from the corner back along the end runs (or to the ends, if they stop short)
    const room = (c, atStart) => { const E = atStart ? c[0] : c[c.length - 1]; return dist(X, E) + (atStart ? dist(c[0], c[1]) : dist(c[c.length - 1], c[c.length - 2])); };
    toast(`Too big for these pieces: try a radius under about ${formatInches(Math.max(1, Math.floor((Math.min(room(cA, sa), room(cB, sb)) - 1) * Math.tan(theta / 2))))}`);
    return;
  }
  const keptB = keptB0.reverse(); // (corner → far end)
  const unit = (v) => { const L = Math.hypot(v[0], v[1]) || 1; return [v[0] / L, v[1] / L]; };
  const bis = unit([uA[0] + uB[0], uA[1] + uB[1]]), h = r / Math.sin(theta / 2);
  const C = [X[0] + bis[0] * h, X[1] + bis[1] * h];
  const a = Math.atan2(TA[1] - C[1], TA[0] - C[0]), b = Math.atan2(TB[1] - C[1], TB[0] - C[0]);
  let sweep = b - a; while (sweep > Math.PI) sweep -= 2 * Math.PI; while (sweep < -Math.PI) sweep += 2 * Math.PI; // the short way round
  const n = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 36))); // (every 5°)
  const arc = []; for (let k = 1; k < n; k++) { const q = a + (sweep * k) / n; arc.push([C[0] + r * Math.cos(q), C[1] + r * Math.sin(q)]); }
  const pts = [...keptA, ...arc, ...keptB].map((p) => [p[0], p[1]]);
  const merged = { ...A, pts, ...(A.type === 'wall' ? { just: 'center' } : {}) };
  delete merged.skel; delete merged.sketch;
  // doors and windows come along onto the joined wall
  const ops = A.type === 'wall' ? [...reassignOpenings(A, [merged]), ...reassignOpenings(B, [merged])] : [];
  const opIds = new Set(ops.map((o) => o.id));
  const els = doc.elements
    .filter((e) => e.id !== B.id && !(e.type === 'opening' && (e.wallId === A.id || e.wallId === B.id) && !opIds.has(e.id)))
    .map((e) => (e.id === A.id ? merged : opIds.has(e.id) ? ops.find((o) => o.id === e.id) : e));
  commit(els);
  selection.clear(); selection.add(merged.id);
  renderOptions();
  toast(`Corner rounded to a ${formatInches(r)} radius`);
}

// Corner for two straight pieces: find where their lines cross, keep the longer
// part of each, and clip everything beyond the corner (whatever state the ends are in).
// Best-fit straight line through a wall's or line's points: its direction, and how
// far the points stray from it (hand-drawn wobble, or a piece that doubles back on itself).
function fitAxis(e) {
  const pts = (e.type === 'wall' ? wallCenter(e) : e.pts).map((p) => [p[0], p[1]]);
  if (pts.length < 2) return null;
  const n = pts.length, P = [pts.reduce((a, p) => a + p[0], 0) / n, pts.reduce((a, p) => a + p[1], 0) / n];
  let xx = 0, xy = 0, yy = 0;
  for (const p of pts) { const x = p[0] - P[0], y = p[1] - P[1]; xx += x * x; xy += x * y; yy += y * y; }
  const ang = 0.5 * Math.atan2(2 * xy, xx - yy), d = [Math.cos(ang), Math.sin(ang)];
  let dev = 0, lo = Infinity, hi = -Infinity;
  for (const p of pts) {
    const x = p[0] - P[0], y = p[1] - P[1], t = x * d[0] + y * d[1];
    dev = Math.max(dev, Math.abs(-x * d[1] + y * d[0])); lo = Math.min(lo, t); hi = Math.max(hi, t);
  }
  const len = hi - lo;
  if (len < 1e-6) return null;
  return { P, d, dev, len, straight: dev <= Math.max(3, len * 0.05) };
}
// (a point left in line between its neighbours is dropped: the run is one straight piece)
function dropInLine(pts) {
  return pts.filter((p, i, a) => i === 0 || i === a.length - 1
    || Math.abs((p[0] - a[i - 1][0]) * (a[i + 1][1] - p[1]) - (p[1] - a[i - 1][1]) * (a[i + 1][0] - p[0])) > 0.01 * dist(a[i - 1], a[i + 1]));
}
function cornerStraight(A, B, xa, xb) {
  const X = lineLine(xa.P, xa.d, xb.P, xb.d);
  if (!X || Math.max(...X.map(Math.abs)) > 1e6) { toast('These run parallel, so they never meet'); return; }
  let changed = false;
  const clip = (e, ax) => {
    // which side of the corner holds most of the piece
    const t = (p) => (p[0] - X[0]) * ax.d[0] + (p[1] - X[1]) * ax.d[1];
    const ts = e.pts.map(t), side = Math.max(...ts) >= -Math.min(...ts) ? 1 : -1;
    const cut = (pts) => {
      const kept = pts.filter((p) => t(p) * side > 0.05);
      if (!kept.length) return null;
      const startNear = dist(kept[0], X) <= dist(kept[kept.length - 1], X);
      return { pts: startNear ? [[X[0], X[1]], ...kept] : [...kept, [X[0], X[1]]], atStart: startNear };
    };
    if (e.type === 'wall' && e.just !== 'center') {
      // a wall kept by a face: corner its centreline at X, then lay the face back beside it
      const off = e.just === 'left' ? e.thick / 2 : -e.thick / 2;
      const r = cut(wallCenter(e));
      if (!r) return e;
      // (a point left in line between its neighbours is dropped: the run is one straight piece)
      const n = { ...e, pts: offsetPolyline(dropInLine(r.pts), -off, false) };
      delete n.skel;
      if (n.pts.length !== e.pts.length || n.pts.some((p, i) => dist(p, e.pts[i]) > 0.01)) changed = true;
      return n;
    }
    const r = cut(e.pts);
    if (!r) return e;
    const n = { ...e, pts: e.skel ? r.pts : dropInLine(r.pts) };
    if (e.skel) { const k = cut(e.skel); n.skel = k ? k.pts : [[X[0], X[1]], r.pts[r.atStart ? r.pts.length - 1 : 0]]; }
    moveEndTo(n, r.atStart, X); // for walls drawn by a face, puts the centreline end on the corner
    if (n.skel) n.skel = syncSkel(n.skel, n.pts);
    if (n.pts.length !== e.pts.length || n.pts.some((p, i) => dist(p, e.pts[i]) > 0.01)) changed = true;
    return n;
  };
  const nA = clip(A, xa), nB = clip(B, xb);
  if (!changed) { toast('Already a clean corner'); return; }
  const fresh = new Map([[A.id, nA], [B.id, nB]]);
  const ops = [];
  for (const [old, neu] of [[A, nA], [B, nB]]) if (old !== neu && old.type === 'wall') ops.push(...reassignOpenings(old, [neu]));
  const opIds = new Set(ops.map((o) => o.id));
  const changedWalls = new Set([[A, nA], [B, nB]].filter(([o, n]) => o !== n && o.type === 'wall').map(([o]) => o.id));
  commit(doc.elements
    .filter((e) => !(e.type === 'opening' && changedWalls.has(e.wallId) && !opIds.has(e.id)))
    .map((e) => fresh.get(e.id) || (opIds.has(e.id) ? ops.find((o) => o.id === e.id) : e)));
  renderOptions();
  toast('Joined at a corner');
}

// Splits each selected wall/line at its real corners into separate pieces.
function separateSelection() {
  let els = doc.elements;
  const newSel = [];
  for (const e of selectedElements()) {
    if ((e.type !== 'wall' && e.type !== 'line') || segmentCount(e) < 2) { newSel.push(e.id); continue; }
    const base = e.skel || e.pts;
    const idx = findAnchors(base);
    const cum = cumLengths(e.pts);
    const pieces = [];
    for (let k = 0; k < idx.length - 1; k++) {
      const A = base[idx[k]], B = base[idx[k + 1]];
      // the drawn line between the same two corners
      const sa = arcPosition(e.pts, cum, A).s, sb = arcPosition(e.pts, cum, B).s;
      const drawn = e.skel ? subPolyline(e.pts, cum, Math.min(sa, sb), Math.max(sa, sb)) : e.pts.slice(idx[k], idx[k + 1] + 1);
      const skel = e.skel ? base.slice(idx[k], idx[k + 1] + 1) : null;
      const n = { ...e, id: uid(), pts: drawn.map((p) => p.slice()) };
      delete n.skel;
      if (skel) n.skel = skel.map((p) => p.slice());
      if (e.type === 'line') { n.arrowStart = k === 0 ? e.arrowStart : false; n.arrowEnd = k === idx.length - 2 ? e.arrowEnd : false; }
      pieces.push(n);
    }
    const ops = e.type === 'wall' ? reassignOpenings(e, pieces) : [];
    els = [...els.filter((x) => x.id !== e.id && !(x.type === 'opening' && x.wallId === e.id)), ...pieces, ...ops];
    pieces.forEach((p) => newSel.push(p.id));
  }
  commit(els);
  selection.clear();
  newSel.forEach((id) => selection.add(id));
  toast('Separated into individual pieces');
  renderOptions();
}

// The selection plus any dimensions measured entirely on selected walls/lines,
// so dimensions travel with what they measure.
function withAttachedDims(els) {
  const ids = new Set(selection);
  // what's drawn on a live elevation goes where it goes
  for (const e of els) if (e.elevOf && ids.has(e.elevOf)) ids.add(e.id);
  const byId = byIdMap(els);
  const owners = [...selection].map((id) => byId.get(id)).filter((e) => e && (e.type === 'wall' || e.type === 'line' || e.type === 'furn'));
  if (!owners.length) return ids;
  const near = (o, p) => {
    if (o.type === 'furn') { const q = pieceOutline(o); return closestOnPolyline(p, [...q, q[0]]).d <= 1 || dist(p, o.p) <= 1; }
    return hitDistance(o, p, byId) <= (o.type === 'wall' ? o.thick * 0.5 + 0.5 : 1);
  };
  for (const d of els) {
    if (d.type !== 'dim' || ids.has(d.id)) continue;
    const pts = d.pts || [d.a, d.b];
    // (an outside corner sits a little beyond the faces, so allow for the wall's thickness)
    if (pts.every((p) => owners.some((o) => near(o, p)))) ids.add(d.id);
  }
  return ids;
}

function selectedElements() {
  return doc ? doc.elements.filter((e) => selection.has(e.id)) : [];
}

function updateSelected(fn) {
  commit(doc.elements.map((e) => (selection.has(e.id) ? fn(e) : e)));
  renderOptions();
}

function rotateSelection(deg) {
  const byId = byIdMap();
  const b = unionBounds(selectedElements().map((e) => elementBounds(e, byId)));
  if (!b) return;
  const f = rotateFn((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (deg * Math.PI) / 180);
  const moving = withAttachedDims(doc.elements);
  commit(keepJoints(doc.elements, doc.elements.map((e) => (moving.has(e.id) ? turnElement(e, f) : e)), true));
}
// ---------- elevations ----------
// The elevation groups in the drawing (each made by Make elevations, still grouped), by title.
function elevationGroups(els = doc.elements) {
  const out = [];
  for (const t of els) {
    if (t.type !== 'text' || !t.group || !/ ELEVATION$/.test(t.text || '')) continue;
    if (!out.some((g) => g.group === t.group)) out.push({ group: t.group, title: t.text, els: els.filter((e) => e.group === t.group) });
  }
  return out;
}
// Turns the elevations upright (ground at the bottom, read as seen from outside) and lines them up
// two across beside the plan, on this same canvas, ready for finishing; then frames them on an
// Elevations sheet (and the plan on its own sheet, if it has none yet). Live elevations keep
// following the plan; older ones (still-grouped lines) just move.
function arrangeElevations() {
  const lives = doc.elements.filter((e) => e.type === 'elev' && !e.ref);
  const groups = elevationGroups();
  if (!lives.length && !groups.length) { toast('No elevations to arrange'); return; }
  // a reference copy of the plan above each live elevation, lined up with it?
  const withRefs = lives.length > 0 && confirm('Also put a faint reference copy of the plan above each elevation, turned and lined up with it (for working on it)? You can delete them later.');
  const REF_GAP = 36;
  // the plan's depth, seen from each side (for the room a copy needs above its elevation)
  const refEls = withRefs ? planRefEls() : [];
  const refPts = refEls.flatMap((x) => { const b = elementBounds(x, byIdMap()); return b ? [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]] : []; });
  const depthOf = (d) => { const z = refPts.map((q) => q[0] * d[0] + q[1] * d[1]); return z.length ? { zmin: Math.min(...z), zmax: Math.max(...z) } : null; };
  const units = [];
  for (const e of lives) {
    const f = rotateFn(e.O[0], e.O[1], -Math.atan2(e.ex[1], e.ex[0]));
    units.push({ title: elevView(e).title, ids: new Set([e.id, ...doc.elements.filter((x) => x.elevOf === e.id).map((x) => x.id)]), f, elev: e, depth: withRefs ? depthOf(e.d) : null });
  }
  for (const g of groups) {
    // its ground line: the longest heavy line; "up" is the side the building is on
    const ground = g.els.filter((e) => e.type === 'line' && e.weight === 'heavy')
      .sort((a, b) => polylineLength(b.pts) - polylineLength(a.pts))[0];
    if (!ground) continue;
    const A = ground.pts[0], B = ground.pts[ground.pts.length - 1];
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, gd = [(B[0] - A[0]) / L, (B[1] - A[1]) / L];
    let side = 0;
    for (const e of g.els) if (e.type === 'line' && e !== ground) for (const p of e.pts) side += (p[0] - A[0]) * -gd[1] + (p[1] - A[1]) * gd[0];
    const up = side >= 0 ? [-gd[1], gd[0]] : [gd[1], -gd[0]];
    units.push({ title: g.title, ids: new Set(g.els.map((e) => e.id)), f: rotateFn((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, -Math.PI / 2 - Math.atan2(up[1], up[0])) });
  }
  const moving = new Set(units.flatMap((u) => [...u.ids]));
  // the plan: everything else
  const planB = unionBounds(doc.elements.filter((e) => !moving.has(e.id)).map((e) => elementBounds(e, byIdMap())));
  for (const u of units) {
    u.els = doc.elements.filter((e) => u.ids.has(e.id)).map((e) => turnElement(e, u.f));
    u.b = unionBounds(u.els.map((e) => elementBounds(e, byIdMap([...doc.elements, ...u.els]))));
    // (room above it for its reference plan)
    if (u.b && u.depth) u.b = { ...u.b, y0: u.b.y0 - (u.depth.zmax - u.depth.zmin) - REF_GAP };
  }
  const order = COMPASS8;
  units.sort((a, b) => order.indexOf((a.title || '').split(' ')[0]) - order.indexOf((b.title || '').split(' ')[0]));
  // two across, 10' apart, starting 20' to the right of the plan, level with its top
  const gap = 120, cols = 2, colW = [0, 0], rowH = [];
  units.forEach((u, i) => { const c = i % cols, r = Math.floor(i / cols); colW[c] = Math.max(colW[c], u.b.x1 - u.b.x0); rowH[r] = Math.max(rowH[r] || 0, u.b.y1 - u.b.y0); });
  const X0 = planB ? planB.x1 + 240 : 0, Y0 = planB ? planB.y0 : 0;
  const placed = new Map();
  units.forEach((u, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    const x = X0 + (c ? colW[0] + gap : 0), y = Y0 + rowH.slice(0, r).reduce((t, h) => t + h + gap, 0) + (rowH[r] - (u.b.y1 - u.b.y0));
    const f = translateFn(x - u.b.x0, y - u.b.y0);
    for (const e of u.els) placed.set(e.id, transformElement(e, f));
  });
  // each live elevation's reference plan: just above its top, lined up with it
  const refs = [];
  for (const u of units) {
    if (!u.elev || !u.depth) continue;
    const pe = placed.get(u.elev.id);
    if (!pe) continue;
    let top = 0;
    for (const it of elevView(u.elev).local) if (it.k === 'line') for (const q of it.pts) top = Math.max(top, q[1]);
    const k = top + REF_GAP + u.depth.zmax;
    refs.push({ id: uid(), type: 'planref', d: u.elev.d, ex: pe.ex, ey: pe.ey, O: [pe.O[0] + pe.ey[0] * k, pe.O[1] + pe.ey[1] * k] });
  }
  // (any earlier reference plans would no longer line up: they go, and new ones take their place)
  commit([...doc.elements.filter((e) => e.type !== 'planref').map((e) => placed.get(e.id) || e), ...refs]);
  // sheets: the plan's (if there isn't one yet), and one framing the elevations
  const elB = unionBounds([...placed.values()].map((e) => elementBounds(e, byIdMap())));
  const ss = sheetsOf();
  const E = prefs.export;
  if (ss.length === 1 && !ss[0].c && planB) doc.sheets = [{ ...ss[0], title: ss[0].title || 'FLOOR PLAN', c: [(planB.x0 + planB.x1) / 2, (planB.y0 + planB.y1) / 2] }];
  const ev = doc.sheets.find((x) => /ELEVATION/i.test(x.title || ''));
  const c = [(elB.x0 + elB.x1) / 2, (elB.y0 + elB.y1) / 2];
  if (ev) doc.sheets = doc.sheets.map((x) => (x === ev ? { ...x, c } : x));
  else doc.sheets = [...doc.sheets, { id: uid(), number: 'A-201', title: 'ELEVATIONS', paper: E.paper, orient: 'landscape', scale: '1/8', c }];
  scheduleSave();
  selection.clear(); renderOptions(); fitView();
  toast('Elevations turned upright beside the plan, and framed on sheet A-201 (see Export). They still follow the plan.', 5000);
}

// ---------- floors, level zones and ground ----------
// A drawing's floors are layers drawn in the same place: doc.floors [{ id, name, level, height }]
// (level: its finish floor above the main floor, 0; height: its walls' usual height, or none: the
// elevation's). The floor being worked on is in doc.elements; the others wait in doc.floorEls,
// shown faded underneath. Elevations, what's drawn on them, and ground spots belong to no floor.
const isGlobal = (e) => e.type === 'elev' || e.type === 'planref' || !!e.elevOf || e.type === 'spot' || e.type === 'contour' || e.type === 'roof' || e.type === 'patio';
function ensureFloors(d) {
  if (!d.floors || !d.floors.length) d.floors = [{ id: 'f1', name: 'Main floor', level: 0, height: null }];
  if (!d.curFloor || !d.floors.some((f) => f.id === d.curFloor)) d.curFloor = d.floors[0].id;
  if (!d.floorEls) d.floorEls = {};
}
const curFloor = () => doc.floors.find((f) => f.id === doc.curFloor) || doc.floors[0];
// The Roof plan layer: drawn like a floor (its own notes and dimensions), but it shows only the roofs,
// with the walls below dashed; it isn't a floor, so elevations leave it out.
const roofLayer = () => doc.floors.find((f) => f.roof);
const sheetFloor = (s) => doc.floors.find((f) => f.id === (s.floor || doc.curFloor)) || curFloor();
const sheetRoofView = (s) => (sheetFloor(s).roof ? 'roofplan' : s.roofView || 'outline');
function switchFloor(id) {
  if (id === doc.curFloor) return;
  prevFloor = { doc: doc.id, id: doc.curFloor };
  const keep = doc.elements.filter(isGlobal), mine = doc.elements.filter((e) => !isGlobal(e));
  const fe = { ...doc.floorEls, [doc.curFloor]: mine };
  doc.elements = [...(fe[id] || []), ...keep];
  delete fe[id];
  doc.floorEls = fe; doc.curFloor = id;
  undoStack = []; redoStack = []; updateUndoButtons(); // (undo stays on one floor)
  selection.clear(); scheduleSave(); syncLevelsLabel(); renderOptions(); requestRender();
  toast(`Now drawing on: ${curFloor().name}`);
}
// A drawing's floors with their elements, and its ground spots (for elevations).
function siteOf(d) {
  return {
    floors: d.floors.filter((f) => !f.roof).map((f) => ({ ...f, elements: f.id === d.curFloor ? d.elements.filter((e) => !isGlobal(e)) : (d.floorEls && d.floorEls[f.id]) || [] })),
    spots: d.elements.filter((e) => e.type === 'spot'),
    contours: d.elements.filter((e) => e.type === 'contour'),
    roofs: d.elements.filter((e) => e.type === 'roof'),
    patios: d.elements.filter((e) => e.type === 'patio'),
  };
}
// Stairs: each climbs from its own floor to the next floor up (or, with none above, its ceiling).
function stairRiseOn(d, fid) {
  const fl = (d.floors || []).find((f) => f.id === fid) || (d.floors || [])[0];
  if (!fl) return 108;
  const lv = fl.level || 0;
  const above = d.floors.filter((f) => !f.roof && (f.level || 0) > lv + 0.5).sort((a, b) => a.level - b.level)[0];
  return above ? above.level - lv : fl.height > 0 ? fl.height : 108;
}
// (their rise follows the floor levels: brought up to date before drawing and before 3D)
function syncStairs(d) {
  if (!d || !d.floors) return;
  const fix = (els, fid) => { for (const e of els || []) if (e.type === 'stair') { const r = stairRiseOn(d, fid); if (e.rise !== r) e.rise = r; } };
  fix(d.elements, d.curFloor);
  for (const f of d.floors) if (f.id !== d.curFloor) fix(d.floorEls && d.floorEls[f.id], f.id);
}
// stairs on the floors below that come up to this one (their opening is drawn here)
function stairsComingUp(d) {
  if (!d || !d.floors || d.floors.length < 2) return [];
  const me = (d.floors.find((f) => f.id === d.curFloor) || {}).level || 0;
  return d.floors.filter((f) => f.id !== d.curFloor && !f.roof).flatMap((f) => ((d.floorEls && d.floorEls[f.id]) || []).filter((e) => e.type === 'stair' && e.p && Math.abs((f.level || 0) + (e.rise || 108) - me) < 3));
}
// The stair being placed: a is where the tap began, b where the Pencil is. The stroke runs along the
// stair's left edge, centre or right edge (as dragged); from the bottom it's dragged the way it goes
// up, from the top (at a landing) the way it goes down.
function stairFrom(a, b) {
  const v = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(v[0], v[1]);
  if (L * doc.view.scale < 14) return null;
  let d = [v[0] / L, v[1] / L];
  if (!freeHeld) {
    let best = null, bd = -2;
    for (const u of repeatDirs()) { const c = u[0] * d[0] + u[1] * d[1]; if (c > bd) { bd = c; best = u; } }
    if (bd > Math.cos((10 * Math.PI) / 180)) d = best;
    else { const t = Math.round((Math.atan2(d[1], d[0]) * 180) / Math.PI) * (Math.PI / 180); d = [Math.cos(t), Math.sin(t)]; }
  }
  const top = prefs.stairEnd === 'top', up = top ? [-d[0], -d[1]] : d;
  const w = prefs.stairW || 36, R = [-d[1], d[0]];
  const off = prefs.stairJust === 'left' ? w / 2 : prefs.stairJust === 'right' ? -w / 2 : 0;
  const c = [a[0] + R[0] * off, a[1] + R[1] * off];
  const el = { id: uid(), type: 'stair', p: c, angle: Math.atan2(up[1], up[0]), w, tread: prefs.stairTread || 10.5, maxRiser: prefs.stairMaxRiser || 7.5, rise: stairRiseOn(doc, doc.curFloor) };
  if (top) { const run = stairGeom(el).run; el.p = [c[0] - up[0] * run, c[1] - up[1] * run]; }
  return el;
}
function syncLevelsLabel() {
  if (!doc) return;
  $('#levels-label').textContent = doc.floors.length > 1 ? curFloor().name : 'Levels';
  const o = jumpFloor();
  $('#btn-floorjump').hidden = !o;
  if (o) $('#floorjump-label').textContent = o.name;
  // the one-tap switch for seeing the other floors (faded underneath, and through this floor's walls)
  const ob = $('#btn-otherfloors');
  ob.hidden = !o;
  ob.classList.toggle('on', !prefs.hideOtherFloors);
  $('#otherfloors-label').textContent = 'Others'; // (lit while the other floors show)
  ob.title = prefs.hideOtherFloors ? 'Other floors hidden: tap to show them' : 'Other floors showing: tap to hide them';
}
$('#btn-otherfloors').addEventListener('click', () => { prefs.hideOtherFloors = !prefs.hideOtherFloors; savePrefs(); syncLevelsLabel(); if (!levelsPanel.hidden) openLevelsPanel(); requestRender(); });
// The quick jump: the floor last worked on (in this drawing), or else the one below (or above)
let prevFloor = null; // { doc: drawing id, id: floor id }
function jumpFloor() {
  if (!doc || doc.floors.length < 2) return null;
  const others = doc.floors.filter((f) => f.id !== doc.curFloor);
  const p = prevFloor && prevFloor.doc === doc.id && others.find((f) => f.id === prevFloor.id);
  if (p) return p;
  const me = curFloor().level || 0, real = others.filter((f) => !f.roof);
  const below = real.filter((f) => (f.level || 0) < me).sort((a, b) => (b.level || 0) - (a.level || 0))[0];
  return below || real.sort((a, b) => (a.level || 0) - (b.level || 0))[0] || others[0];
}
$('#btn-floorjump').addEventListener('click', () => { const o = jumpFloor(); if (o) switchFloor(o.id); });
// Ground spot elevations and level zones: picking where they go
let groundPick = false;
// Contours: drawn with the Line tool (straight or curved) while contourMode is on; each asks its
// level as a true elevation (the main floor's datum, 100'-0" say), kept from the main floor as spots are.
let contourBox = null; // (the 3D model's ground, while drawing contours: worked out once each time)
let contourMode = false; // 'existing' (drawing the site as it is) or 'revise' (reshaping them around the building)
// A revised contour: it starts on the contour it revises (or ends on it, drawn the other way), takes
// its level, and ending back on it replaces the stretch between. Its ends are put right on it.
function reviseContour(pts) {
  const cs = doc.elements.filter((e) => e.type === 'contour');
  const reach = Math.max(24, 20 / doc.view.scale);
  const nearest = (p) => { let best = null; for (const c of cs) { const h = closestOnPolyline(p, c.pts); if (h.d <= reach && (!best || h.d < best.h.d)) best = { c, h }; } return best; };
  let a = nearest(pts[0]), b = nearest(pts[pts.length - 1]);
  if (!a && !b) { toast('Start a revised contour on the contour it changes (and end it back on that contour to replace the part between)', 6000); requestRender(); return; }
  if (!a) { pts = pts.slice().reverse(); [a, b] = [b, null]; }
  const byId = byIdMap(), z = contourZ(a.c, byId);
  if (b && b.c.id !== a.c.id && Math.abs(contourZ(b.c, byId) - z) > 0.01) { toast(`That runs from the ${fmtElev(z + mainLevel())} contour to the ${fmtElev(contourZ(b.c, byId) + mainLevel())} one: a contour keeps one level. Start and end it on the same contour.`, 6000); requestRender(); return; }
  pts = pts.map((q) => [q[0], q[1]]);
  pts[0] = a.h.point.slice(0, 2);
  if (b && b.c.id === a.c.id) pts[pts.length - 1] = b.h.point.slice(0, 2);
  else if (b) pts[pts.length - 1] = b.h.point.slice(0, 2); // (onto another piece of the same level: joined, nothing replaced)
  commit([...doc.elements, { id: uid(), type: 'contour', rev: true, of: a.c.id, pts, z }]);
}
function askContourLevel(cur) {
  const ml = mainLevel(), def = cur != null ? cur + ml : prefs.lastContour != null ? prefs.lastContour : ml - 12;
  const a = prompt(`Contour elevation (the main floor is FF ${fmtElev(ml)}; e.g. ${fmtElev(ml - 18)})`, fmtElev(def));
  if (a == null) return null;
  const neg = /^\s*-/.test(a), n = parseLength(a.replace(/^\s*[-+]/, ''));
  if (n == null) { toast('Use an elevation like 98\'-6"'); return null; }
  const v = neg ? -n : n;
  prefs.lastContour = v; savePrefs();
  return v - ml;
}
function addContour(pts) {
  const z = askContourLevel(null);
  if (z == null) { requestRender(); return; }
  commit([...doc.elements, { id: uid(), type: 'contour', pts, z }]);
}
const askDeckThick = (cur) => { const a = prompt('Deck assembly thickness: decking, joists and beam (top of the deck to the bottom of its framing)', formatInches(cur)); if (a == null) return null; const n = parseLength(a); if (!(n > 0)) { toast('Type a thickness like 12" or 1\'-2"'); return null; } prefs.deckThick = n; savePrefs(); return n; };
let patioMode = false;     // the Area tool is tracing a patio
let patioEdgePick = null;  // id of the patio whose high edge (along the house) is to be tapped
function pickPatioEdge(wp) {
  const pa = doc.elements.find((e) => e.id === patioEdgePick && e.type === 'patio');
  patioEdgePick = null;
  if (!pa) { renderOptions(); return; }
  let best = -1, bd = Infinity;
  pa.pts.forEach((a, i) => { const d = closestOnPolyline(wp, [a, pa.pts[(i + 1) % pa.pts.length]]).d; if (d < bd) { bd = d; best = i; } });
  if (bd * doc.view.scale > 40) { toast('Tap one of the patio\'s edges'); renderOptions(); return; }
  commit(doc.elements.map((e) => { if (e.id !== pa.id) return e; const o = { ...e, high: best, slope: e.slope > 0 ? e.slope : 0.25 }; delete o.low; return o; }));
  renderOptions(); requestRender();
}
function startPatio() {
  patioMode = true; zoneMode = false; areaPts = []; levelsPanel.hidden = true; setTool('area');
  toast('Tap the corners of the patio (round its edge), then Done', 5000);
}
function placeSpot(wp) {
  const p = dimSnap(wp);
  const a = prompt('Ground level here, from the main floor (e.g. -1\'6", -8, 0)', prefs.lastGrade || '-1\'-0"');
  groundPick = false;
  if (a == null) { renderOptions(); return; }
  const neg = /^\s*-/.test(a), n = parseLength(a.replace(/^\s*[-+]/, ''));
  if (n == null) { toast('Use a height like -1\'6" or -8'); renderOptions(); return; }
  prefs.lastGrade = a; savePrefs();
  commit([...doc.elements, { id: uid(), type: 'spot', p, z: neg ? -n : n }]);
  renderOptions(); openLevelsPanel();
}
// Floor level markers (FF and the level): placed on this floor, then dragged where they should read.
// The level starts as this floor's (or the level zone's, when put inside one); select one to change it.
let flPick = false;
function placeFloorMark(wp) {
  flPick = false;
  const p = dimSnap(wp), z = doc.elements.find((e) => e.type === 'zone' && e.pts && e.pts.length >= 3 && pointInPolygon(p, e.pts));
  commit([...doc.elements, { id: uid(), type: 'flmark', p, z: (curFloor().level || 0) + (z ? z.level || 0 : 0) }]);
  renderOptions(); toast('Floor level marker placed: drag it to move it; select it to change its level');
}
let zoneMode = false; // the Area tool is drawing a level zone
// The main floor's level (+100'-0", say): patio levels are kept from it, and shown with it added.
// Every floor's walls (for parapets: as thick as the wall under them); the same list while nothing changes
let planWallsMemo = { els: null, fe: null, out: [] };
function planWalls() {
  const m = planWallsMemo;
  if (m.els === doc.elements && m.fe === doc.floorEls) return m.out;
  const out = [];
  for (const f of doc.floors) {
    if (f.roof) continue;
    const els = f.id === doc.curFloor ? doc.elements : (doc.floorEls && doc.floorEls[f.id]) || [];
    for (const e of els) if (e.type === 'wall') out.push(e);
  }
  planWallsMemo = { els: doc.elements, fe: doc.floorEls, out };
  return out;
}
function mainLevel() { return doc && doc.floors ? (doc.floors.find((f) => !f.roof) || {}).level || 0 : 0; }
// A patio's level: asked as up or down from the main floor, which is named, true level and all
const askPatioLevel = (cur) => askLevel(`Top of the patio at its high side (along the house): how far above or below the main floor, FF ${fmtElev(mainLevel())}? (e.g. -6" for 6" below)`, cur);
const fmtLevel = (n) => (n < -0.01 ? `-${formatInches(-n)}` : n > 0.01 ? `+${formatInches(n)}` : '0\'-0"');
// A true elevation (the main floor's datum, or a level measured on it): no + sign, it isn't a difference
const fmtElev = (n) => (n < -0.01 ? `-${formatInches(-n)}` : n > 0.01 ? formatInches(n) : '0\'-0"');
const askLevel = (q, cur) => { const a = prompt(q, fmtLevel(cur || 0)); if (a == null) return null; const neg = /^\s*-/.test(a), n = parseLength(a.replace(/^\s*[-+]/, '')); return n == null ? null : neg ? -n : n; };
const levelsPanel = $('#levels-panel');
levelsPanel.addEventListener('pointerdown', (e) => e.stopPropagation());
function openLevelsPanel() {
  closePopovers();
  const P = levelsPanel;
  P.innerHTML = '';
  const h = (t) => { const e = document.createElement('h3'); e.textContent = t; P.append(e); };
  const hint = (t) => { const e = document.createElement('p'); e.className = 'hint'; e.textContent = t; P.append(e); };
  const btn = (text, fn, cls = '') => { const b = document.createElement('button'); b.className = `btn ${cls}`; b.textContent = text; b.addEventListener('click', fn); return b; };
  const row = (...kids) => { const r = document.createElement('div'); r.className = 'floor-row'; r.append(...kids); P.append(r); return r; };
  h('Floors');
  for (const f of [...doc.floors].sort((a, b) => (b.roof ? 1e9 : b.level || 0) - (a.roof ? 1e9 : a.level || 0))) {
    const on = f.id === doc.curFloor;
    if (f.roof) {
      row(btn(`${on ? '● ' : ''}${f.name}`, () => { switchFloor(f.id); openLevelsPanel(); }, `grow ${on ? 'on' : ''}`),
        btn('…', () => {
          const a = prompt(`Rename ${f.name} (or type DELETE to remove it and the notes and dimensions on it; the roofs stay)`, f.name);
          if (a == null) return;
          if (a.trim() === 'DELETE') {
            if (f.id === doc.curFloor) switchFloor(doc.floors.find((x) => !x.roof).id);
            const fe = { ...doc.floorEls }; delete fe[f.id];
            doc.floorEls = fe; doc.floors = doc.floors.filter((x) => x.id !== f.id);
            doc.sheets = (doc.sheets || []).map((x) => (x.floor === f.id ? { ...x, floor: null } : x));
          } else doc.floors = doc.floors.map((x) => (x.id === f.id ? { ...x, name: a.trim() || x.name } : x));
          scheduleSave(); syncLevelsLabel(); openLevelsPanel(); requestRender();
        }));
      continue;
    }
    const ml = mainLevel(), isMain = f === doc.floors.find((x) => !x.roof);
    row(btn(`${on ? '● ' : ''}${f.name}`, () => { switchFloor(f.id); openLevelsPanel(); }, `grow ${on ? 'on' : ''}`),
      // The main floor holds the drawing's datum (e.g. 100'-0"); every other floor is typed as its
      // height above (or below) the main floor, and moves with it when the datum changes.
      btn(isMain ? fmtElev(f.level || 0) : `${fmtElev(f.level || 0)} (${fmtLevel((f.level || 0) - ml)})`, () => {
        const n = isMain ? askLevel(`Main floor elevation (the datum, e.g. 100'-0"). The other floors move with it`, f.level)
          : askLevel(`${f.name}: how far above the main floor (negative: below)`, (f.level || 0) - ml);
        if (n == null) return;
        const lvl = isMain ? n : ml + n, dz = lvl - (f.level || 0);
        if (Math.abs(dz) < 1e-6) return;
        // (floor level markers carry their floor's level)
        const shift = (els) => (els || []).map((e) => (e.type === 'flmark' ? { ...e, z: (e.z || 0) + dz } : e));
        const moving = isMain ? doc.floors.filter((x) => !x.roof) : [f];
        for (const m of moving) {
          if (m.id === doc.curFloor) doc.elements = shift(doc.elements);
          else if (doc.floorEls[m.id]) doc.floorEls = { ...doc.floorEls, [m.id]: shift(doc.floorEls[m.id]) };
        }
        doc.floors = doc.floors.map((x) => (moving.includes(x) ? { ...x, level: (x.level || 0) + dz } : x));
        // (roofs keep their plates as true levels: they ride with the datum)
        if (isMain) doc.elements = doc.elements.map((e) => (e.type === 'roof' && e.plate != null ? { ...e, plate: e.plate + dz } : e));
        scheduleSave(); openLevelsPanel(); requestRender();
      }),
      btn(f.height > 0 ? `ceiling ${formatInches(f.height)}` : 'ceiling …', () => { const a = prompt(`Ceiling height on ${f.name}: full-height walls rise to it (empty: each elevation's)`, f.height > 0 ? formatInches(f.height) : ''); if (a == null) return; const n = a.trim() ? parseLength(a) : null; doc.floors = doc.floors.map((x) => (x.id === f.id ? { ...x, height: n > 0 ? n : null } : x)); scheduleSave(); openLevelsPanel(); requestRender(); }),
      btn('…', () => {
        const a = prompt(`Rename ${f.name} (or type DELETE to remove this floor and what's drawn on it)`, f.name);
        if (a == null) return;
        if (a.trim() === 'DELETE') {
          if (doc.floors.filter((x) => !x.roof).length < 2) { toast('A drawing keeps at least one floor'); return; }
          if (f.id === doc.curFloor) switchFloor(doc.floors.find((x) => x.id !== f.id && !x.roof).id);
          const fe = { ...doc.floorEls }; delete fe[f.id];
          doc.floorEls = fe; doc.floors = doc.floors.filter((x) => x.id !== f.id);
        } else doc.floors = doc.floors.map((x) => (x.id === f.id ? { ...x, name: a.trim() || x.name } : x));
        scheduleSave(); syncLevelsLabel(); openLevelsPanel(); requestRender();
      }));
  }
  row(btn('+ Floor', () => {
    const top = Math.max(...doc.floors.filter((f) => !f.roof).map((f) => f.level || 0));
    const nReal = doc.floors.filter((f) => !f.roof).length;
    const name = prompt('Name for the new floor', nReal === 1 ? 'Upper floor' : `Floor ${nReal + 1}`);
    if (name == null) return;
    const ml = mainLevel(), up = askLevel('How far above the main floor (negative: below)', top - ml + 121);
    if (up == null) return;
    const level = ml + up;
    const f = { id: uid(), name: name.trim() || 'Floor', level, height: null };
    doc.floors = [...doc.floors, f];
    switchFloor(f.id); openLevelsPanel();
  }), ...(roofLayer() ? [] : [btn('+ Roof plan', () => {
    const f = { id: uid(), name: 'Roof plan', roof: true };
    doc.floors = [...doc.floors, f];
    switchFloor(f.id); openLevelsPanel();
    toast('Roof plan: only the roofs show, with the walls below dashed. Notes and dimensions you add here stay on the roof plan.', 6000);
  })]), btn(prefs.hideOtherFloors ? 'Show other floors' : 'Hide other floors', () => { prefs.hideOtherFloors = !prefs.hideOtherFloors; savePrefs(); syncLevelsLabel(); openLevelsPanel(); requestRender(); }));
  hint('Each floor is drawn in the same place; the others show faded underneath. The main floor\'s level is the datum (e.g. 100\'-0"); the other floors are set by how far above it they are. The Roof plan shows only the roofs: draw its notes and dimensions on it, and pick it as a sheet\'s Floor shown in Export.');
  if (curFloor().roof) { P.hidden = false; return; } // (no level zones on the roof plan)
  h(`Level zones on ${curFloor().name}`);
  const zones = doc.elements.filter((e) => e.type === 'zone');
  for (const z of zones) row(btn(`${z.name || 'Zone'} ${fmtLevel(z.level || 0)}`, () => { const n = askLevel('Floor level of this zone, from this floor', z.level); if (n != null) commit(doc.elements.map((x) => (x.id === z.id ? { ...x, level: n } : x))); openLevelsPanel(); }, 'grow'),
    btn('Remove', () => { commit(doc.elements.filter((x) => x.id !== z.id)); openLevelsPanel(); }, 'danger'));
  row(btn('+ Level zone', () => { zoneMode = true; patioMode = false; areaPts = []; levelsPanel.hidden = true; setTool('area'); toast('Tap the corners of the zone (round the outside of its walls), then Done'); }));
  hint('A part of this floor at another level: a sunken room, a step down to the garage. Its walls stand at its level.');
  row(btn(flPick ? 'Tap the drawing…' : '+ Floor level marker', () => { flPick = true; levelsPanel.hidden = true; toast(`Tap where the ${curFloor().name} level marker goes`); }));
  hint('A target with FF and the floor level, on this floor. Drag it to move it.');
  h('Ground');
  const spots = doc.elements.filter((e) => e.type === 'spot');
  row(btn('+ Patio / slab', startPatio));
  row(btn(groundPick ? 'Tap the drawing…' : '+ Ground spot', () => { groundPick = true; levelsPanel.hidden = true; toast('Tap a corner of the building (or anywhere) to set the ground level there'); }),
    ...(spots.length ? [btn(`Remove ${spots.length} spot${spots.length > 1 ? 's' : ''}`, () => { if (confirm('Remove all the ground spots? (The ground goes back to flat at the main floor.)')) { commit(doc.elements.filter((e) => e.type !== 'spot')); openLevelsPanel(); } }, 'danger')] : []));
  const contours = doc.elements.filter((e) => e.type === 'contour');
  row(btn('+ Existing contours', () => { levelsPanel.hidden = true; setTool('line'); contourMode = 'existing'; contourBox = null; renderOptions(); requestRender(); toast('Draw the contours as the site is now, as if the building weren\'t there: each line, then its elevation. Done when finished.', 6000); }),
    ...(contours.length ? [btn('Revise contours', () => { levelsPanel.hidden = true; setTool('line'); contourMode = 'revise'; contourBox = null; renderOptions(); requestRender(); toast('Existing contours are dotted. Draw each revised contour from the one it changes, around the building, and back onto it: the part it replaces goes faint.', 7000); })] : []),
    ...(contours.length ? [btn(prefs.showCutFill ? 'Hide cut/fill' : 'Show cut/fill', () => { prefs.showCutFill = !prefs.showCutFill; savePrefs(); openLevelsPanel(); requestRender(); })] : []),
    ...(contours.length ? [btn(prefs.showContours === false ? 'Show contours' : 'Hide contours', () => { prefs.showContours = prefs.showContours === false; if (!prefs.showContours) selection.forEach((id) => { const e = doc.elements.find((x) => x.id === id); if (e && e.type === 'contour') selection.delete(id); }); savePrefs(); openLevelsPanel(); renderOptions(); requestRender(); })] : []));
  hint(contours.length ? `${contours.length} contour${contours.length > 1 ? 's' : ''}: the ground runs straight from one to the next (spots adjust it nearby), in elevations and 3D. Select one to change its elevation; reshape it with Stretch.` : 'Contour lines set the ground\'s shape around the building, as on a site plan: each has its elevation (the main floor is the datum).');
  row(btn(prefs.showSpots === false ? 'Show ground spots' : 'Hide ground spots', () => { prefs.showSpots = prefs.showSpots === false; if (!prefs.showSpots) selection.forEach((id) => { const e = doc.elements.find((x) => x.id === id); if (e && e.type === 'spot') selection.delete(id); }); savePrefs(); openLevelsPanel(); renderOptions(); requestRender(); }),
    ...(doc.elements.some((e) => e.type === 'patio' && e.slope > 0) ? [btn(prefs.showSlopes === false ? 'Show patio slopes' : 'Hide patio slopes', () => { prefs.showSlopes = prefs.showSlopes === false; savePrefs(); openLevelsPanel(); requestRender(); })] : []));
  hint(spots.length ? 'The ground runs smoothly between the spots; elevations cut it just in front of the nearest wall. Select a spot to change or remove it.' : 'No ground spots yet: the ground is flat at the main floor.');
  P.hidden = false;
}
$('#btn-levels').addEventListener('click', (e) => { e.stopPropagation(); if (!levelsPanel.hidden) { levelsPanel.hidden = true; return; } openLevelsPanel(); });

// ---------- live elevations ----------
// New lines, notes, dimensions and pieces drawn over a live elevation belong to it from then on.
function attachToElevations(prev, next) {
  const elevs = next.filter((e) => e.type === 'elev' && !e.ref);
  if (!elevs.length) return next;
  const had = new Set(prev.map((e) => e.id));
  const boxes = elevs.map((e) => ({ id: e.id, b: elementBounds(e) })).filter((x) => x.b);
  return next.map((e) => {
    if (had.has(e.id) || e.elevOf || !['line', 'text', 'dim', 'furn'].includes(e.type)) return e;
    const b = elementBounds(e, byIdMap(next));
    if (!b) return e;
    const c = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], m = 12;
    const hit = boxes.find((x) => c[0] >= x.b.x0 - m && c[0] <= x.b.x1 + m && c[1] >= x.b.y0 - m && c[1] <= x.b.y1 + m);
    return hit ? { ...e, elevOf: hit.id } : e;
  });
}
// Plans of live elevations kept in other drawings, by drawing id (loaded when a drawing opens).
const planDocs = new Map();
// Which way is north on a plan, in degrees clockwise from up: from its north arrow (on any floor);
// without one, from the drawing's North setting (Export's sheet setup).
function northOf(plan) {
  if (!plan) return 0;
  const els = [...plan.elements, ...Object.values(plan.floorEls || {}).flat()];
  const a = els.find((e) => e.type === 'furn' && e.kind === 'north');
  if (a) return ((((a.angle || 0) * 180) / Math.PI) % 360 + 360) % 360;
  return plan.north || 0;
}
function planOf(e) {
  if (!e.planId || e.planId === doc.id) return doc;
  return planDocs.get(e.planId) || null;
}
// What a live elevation shows, in sheet coordinates (and its windows, for mullions). The projection
// is redone only when its plan or view changes; moving it just re-places the lines.
const elevLocal = new Map(); // elev id → { planEls, d, H, north, local }
const elevWorld = new WeakMap(); // elev element → view
// An elevation turned by angle a (radians) about the middle of its drawing: the same view, drawn turned
function turnElev(e, a) {
  const ls = elevView(e).lines;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of ls) for (const q of l.pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  const C = ls.length ? [(x0 + x1) / 2, (y0 + y1) / 2] : e.O, c = Math.cos(a), sn = Math.sin(a);
  const R = (v) => [v[0] * c - v[1] * sn, v[0] * sn + v[1] * c];
  const o = R([e.O[0] - C[0], e.O[1] - C[1]]);
  return { ...e, O: [C[0] + o[0], C[1] + o[1]], ex: R(e.ex), ey: R(e.ey) };
}
// ...and stood upright (its up the sheet's up), as edited elevations are
function uprightElev(e) {
  const a = -Math.PI / 2 - Math.atan2(e.ey[1], e.ey[0]);
  return Math.abs(Math.sin(a / 2)) < 1e-6 ? e : turnElev(e, a);
}
function elevView(e) {
  let v = elevWorld.get(e);
  const plan = planOf(e);
  // (while a wall's height is being dragged on an elevation, show it as it goes)
  const planEls = plan ? (plan === doc && preview && drag && drag.kind === 'wallTop' ? preview : plan.elements) : null;
  let L = elevLocal.get(e.id);
  if (!L || L.planEls !== planEls || L.floorEls !== (plan && plan.floorEls) || L.floors !== (plan && plan.floors) || L.d !== e.d || L.H !== e.H || L.look !== e.look || L.north !== northOf(plan)) {
    let site = null;
    if (plan) { ensureFloors(plan); site = siteOf({ ...plan, elements: planEls }); }
    L = { planEls, floorEls: plan && plan.floorEls, floors: plan && plan.floors, d: e.d, H: e.H, look: e.look, north: northOf(plan),
      local: planEls ? projectElevation(planEls, e.d, e.H, northOf(plan), idealCenter, e.look, site) : [] };
    elevLocal.set(e.id, L);
    v = null;
  }
  if (v && v.local === L.local) return v;
  const P = (x, h) => [e.O[0] + e.ex[0] * x + e.ey[0] * h, e.O[1] + e.ex[1] * x + e.ey[1] * h];
  const hidden = new Set(e.hidden || []);
  const ang = Math.atan2(e.ex[1], e.ex[0]);
  v = { local: L.local, lines: [], texts: [], wins: [], doors: [], fills: [], title: '', missing: !planEls };
  for (const it of L.local) {
    if (it.k === 'win') { v.wins.push(it); continue; }
    if (it.k === 'pick') { v.pick = it.at; continue; }
    if (it.k === 'stucco') { if (!hidden.has(it.key)) v.fills.push({ key: it.key, pts: it.pts.map(([x, h]) => P(x, h)), holes: it.holes.map((hl) => hl.map(([x, h]) => P(x, h))), texture: 'stucco' }); continue; }
    if (hidden.has(it.key) || hidden.has(it.key.split('~')[0])) continue;
    if (it.k === 'door') { v.doors.push(it); continue; }
    if (it.k === 'line') v.lines.push({ key: it.key, pts: it.pts.map(([x, h]) => P(x, h)), weight: it.weight, w: it.w, faint: it.faint, dash: it.dash, ...(it.earth ? { earth: [-e.ey[0], -e.ey[1]] } : {}) });
    else if (it.k === 'text') {
      if (it.key === 'T:title') v.title = it.text;
      v.texts.push(uprightText({ id: `${e.id}:${it.key}`, type: 'text', key: it.key, p: P(it.x, it.hTop), text: it.text, h: it.h, bold: it.bold, angle: ang }));
    }
  }
  elevWorld.set(e, v);
  return v;
}
elevHook.view = elevView;
// ---------- reference plans ----------
// What a reference plan shows: this floor's plan (walls, doors and windows, fills, roofs, notes and
// dimensions near the building), not elevations or anything drawn on them, nor ground spots.
let planRefCache = { els: null, list: [], box: null };
function planRefEls() {
  if (planRefCache.els === doc.elements) return planRefCache.list;
  const byId = byIdMap();
  const core = doc.elements.filter((e) => e.type === 'wall' || e.type === 'roof');
  const cb = unionBounds(core.map((e) => elementBounds(e, byId)));
  let list = [], box = null;
  if (cb) {
    const pad = 240, nearB = (b) => b && b.x0 > cb.x0 - pad && b.x1 < cb.x1 + pad && b.y0 > cb.y0 - pad && b.y1 < cb.y1 + pad;
    list = doc.elements.filter((e) => !['elev', 'planref', 'spot', 'scalebar'].includes(e.type) && !e.elevOf && nearB(elementBounds(e, byId)));
    box = unionBounds(list.map((e) => elementBounds(e, byId)));
  }
  planRefCache = { els: doc.elements, list, box };
  return list;
}
// its outline on the sheet: the plan's bounds, turned and placed
elevHook.planBox = (r) => {
  planRefEls();
  const b = planRefCache.box;
  if (!b) return null;
  const [a, bb, c, d, e, f] = planRefMatrix(r);
  return [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].map(([x, y]) => [a * x + c * y + e, bb * x + d * y + f]);
};
// A point on the sheet in an elevation's own frame (x along it, h up).
function toElevLocal(e, p) {
  const q = [p[0] - e.O[0], p[1] - e.O[1]];
  return [q[0] * e.ex[0] + q[1] * e.ex[1], q[0] * e.ey[0] + q[1] * e.ey[1]];
}
// Loads the plans that this drawing's live elevations read from other drawings.
async function loadElevationPlans(d) {
  const ids = new Set(d.elements.filter((e) => e.type === 'elev' && e.planId && e.planId !== d.id).map((e) => e.planId));
  for (const id of ids) { try { const pd = await getDrawing(id); if (pd) planDocs.set(id, pd); } catch (_) { /* not there */ } }
}
// A line drawn across a live elevation's window: a mullion, kept on the plan's window
// (inches along it from its start; inches up from its sill), so every view of it shows it.
function liveMullion(pts) {
  const a = pts[0], b = pts[pts.length - 1];
  for (const e of doc.elements) {
    if (e.type !== 'elev') continue;
    const v = elevView(e);
    const [xa, ha] = toElevLocal(e, a), [xb, hb] = toElevLocal(e, b);
    for (const w of v.wins) {
      const W = w.x1 - w.x0, H = w.head - w.sill, reach = 12;
      const inside = (x, h) => x > w.x0 - reach && x < w.x1 + reach && h > w.sill - reach && h < w.head + reach;
      if (!inside(xa, ha) || !inside(xb, hb)) continue;
      const dx = xb - xa, dh = hb - ha, tilt = Math.tan((15 * Math.PI) / 180);
      let axis = null, pos;
      if (Math.abs(dx) <= Math.abs(dh) * tilt && Math.abs(dh) >= H * 0.45) { axis = 'v'; pos = ((xa + xb) / 2 - w.xs0) / w.kx; }
      else if (Math.abs(dh) <= Math.abs(dx) * tilt && Math.abs(dx) >= W * 0.45) { axis = 'h'; pos = (ha + hb) / 2 - w.sill; }
      if (!axis) continue;
      const len = axis === 'v' ? w.width : H;
      // near where it would make 2, 3 or 4 equal panes: kept as that ({ n, k }), so the panes stay
      // equal if the window changes size; otherwise inches along it, to the half inch
      const even = evenSpots(len).find((q) => Math.abs(q.at - pos) < 1.5);
      const m = even ? { n: even.n, k: even.k } : Math.round(pos * 2) / 2;
      const at = even ? even.at : m;
      if (at < 4 || at > len - 4) { toast('Too near the frame for a mullion'); return true; }
      setWindowMullion(e, w.opId, axis, m, len);
      return true;
    }
  }
  return false;
}
// Where mullions go for 2, 3 or 4 equal panes across a length: [{ n, k, at }].
function evenSpots(len) {
  const f = 2, mw = 2, out = [];
  for (const n of [2, 3, 4]) { const pane = (len - 2 * f - (n - 1) * mw) / n; for (let k = 1; k < n; k++) out.push({ n, k, at: f + k * pane + (k - 0.5) * mw }); }
  return out;
}
const mullionAt = (m, len) => (typeof m === 'number' ? m : evenSpots(len).find((q) => q.n === m.n && q.k === m.k).at);
// Changes a plan window or door (its style, sizes, mullions), wherever the plan is.
function setOpening(e, opId, patch) {
  const plan = planOf(e);
  if (!plan) { toast("This elevation's plan drawing can't be found"); return; }
  const els = plan.elements.map((x) => { if (x.id !== opId) return x; const n = { ...x, ...patch }; for (const k of Object.keys(patch)) if (patch[k] == null) delete n[k]; return n; });
  if (plan === doc) { commit(els); renderOptions(); return; }
  plan.elements = els; plan.updated = Date.now();
  saveDrawing(plan).catch(() => {});
  renderOptions(); requestRender();
}
// A plan wall's own height (null: the elevation's height again).
function setWallHeight(e, wallId, h) {
  const plan = planOf(e);
  if (!plan) { toast("This elevation's plan drawing can't be found"); return; }
  const els = plan.elements.map((x) => { if (x.id !== wallId) return x; const n = { ...x }; if (h) n.h = h; else delete n.h; return n; });
  if (plan === doc) { commit(els); return; }
  plan.elements = els; plan.updated = Date.now();
  saveDrawing(plan).catch(() => {});
  requestRender();
}
function setWindowMullion(e, opId, axis, pos, len) {
  const plan = planOf(e);
  if (!plan) { toast("This elevation's plan drawing can't be found"); return; }
  const op = plan.elements.find((x) => x.id === opId);
  if (!op) return;
  const m = { v: [...((op.mull && op.mull.v) || [])], h: [...((op.mull && op.mull.h) || [])] };
  if (m[axis].some((q) => Math.abs(mullionAt(q, len) - mullionAt(pos, len)) < 3)) { toast('There is already a mullion there'); return; }
  m[axis].push(pos);
  const els = plan.elements.map((x) => (x.id === opId ? { ...x, mull: m } : x));
  if (plan === doc) { commit(els); return; }
  // the plan is another drawing: change it there (this can't be undone from here)
  plan.elements = els; plan.updated = Date.now();
  saveDrawing(plan).catch(() => {});
  requestRender();
}
// Turns a live elevation into plain lines and notes (no longer following the plan).
function detachElevation(e) {
  // (each line on its own, not grouped: ready to edit)
  const v = elevView(e);
  const src = { d: e.d, H: e.H, O: e.O, ex: e.ex, ey: e.ey, ...(e.look ? { look: e.look } : {}), ...(e.planId ? { planId: e.planId } : {}) }; // (for Compare with plan)
  const lines = v.lines.map((l) => ({ id: uid(), type: 'line', pts: l.pts, weight: l.weight, detSrc: src, ...(l.w != null ? { w: l.w } : {}), ...(l.earth ? { earth: l.earth } : {}), ...(l.faint ? { faint: true } : {}), ...(l.dash ? { dash: 'dashed' } : {}) }));
  const texts = v.texts.map((t) => ({ id: uid(), type: 'text', p: t.p, text: t.text, h: t.h, bold: t.bold, angle: t.angle }));
  // (stucco walls: fills of their own, behind the lines)
  const fills = (v.fills || []).map((f) => ({ id: uid(), type: 'fill', seed: f.pts[0], pts: f.pts, holes: f.holes, color: null, texture: f.texture, texAngle: 0 }));
  commit([...fills, ...doc.elements.filter((x) => x.id !== e.id).map((x) => { if (x.elevOf !== e.id) return x; const n = { ...x }; delete n.elevOf; return n; }), ...lines, ...texts]);
  selection.clear(); renderOptions();
}

// ---------- reference elevations ----------
// A live elevation used as a reference ({ ref: true }): drawn faint and orange under everything, on
// screen only (never exported or printed), still following the plan. Put it over a detached, edited
// elevation to see what the plan has changed since. Until it's locked (refLock) it's picked and
// dragged like anything else, snapping to line up with the lines under it; locked, taps pass
// through it. Copy from reference picks its lines (taps, or a box) and adds them as plain lines.
const REF_INK = '#ff9a3c';
let refCopy = null; // { picked: Set of `${refId}|${lineKey}` } while picking lines to copy
const refsOf = (els) => els.filter((e) => e.type === 'elev' && e.ref);
// The fills lying over a reference elevation (their ids), or null
function fillsOverRefs(els) {
  const refs = refsOf(els);
  if (!refs.length) return null;
  const boxes = refs.map((r) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const l of elevView(r).lines) for (const q of l.pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); } return [x0, y0, x1, y1]; });
  const out = new Set();
  for (const f of els) if (f.type === 'fill' && f.pts && f.pts.some((q) => boxes.some((b) => q[0] >= b[0] && q[0] <= b[2] && q[1] >= b[1] && q[1] <= b[3]))) out.add(f.id);
  return out.size ? out : null;
}
function drawRefElevations(els, over = false) {
  const refs = refsOf(els);
  if (!refs.length || (prefs.showRefs === false && !refCopy)) return;
  const s = doc.view.scale;
  ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const r of refs) {
    for (const l of elevView(r).lines) {
      const picked = refCopy && refCopy.picked.has(`${r.id}|${l.key}`);
      ctx.strokeStyle = picked ? COLORS.select : REF_INK;
      ctx.globalAlpha = picked ? 1 : over ? 0.95 : refCopy ? 0.9 : 0.7;
      ctx.lineWidth = over && !picked ? 1.3 / s : Math.max((l.w ?? LINE_WEIGHTS[l.weight] ?? 2) * (picked ? 1.6 : 1), 1.2) / s;
      ctx.setLineDash(l.dash ? [5 / s, 4 / s] : []);
      pathPolyline(ctx, l.pts, false); ctx.stroke();
    }
    // its notes (levels, title): orange too, and picked as lines are
    ctx.setLineDash([]);
    for (const t of elevView(r).texts) {
      const picked = refCopy && refCopy.picked.has(`${r.id}|t:${t.key}`);
      ctx.globalAlpha = picked ? 1 : over ? 0.95 : refCopy ? 0.9 : 0.7;
      ctx.lineWidth = (picked ? 1.8 : 1.1) / s;
      drawTextEl(ctx, t, picked ? COLORS.select : REF_INK);
    }
  }
  ctx.restore();
}
// Whether p is on a note (within its letters' box, a little round it)
function onRefText(t, p, pad) {
  const w = measureText(t.text || ' ', t.h).w, a = -(t.angle || 0), dx = p[0] - t.p[0], dy = p[1] - t.p[1];
  const x = dx * Math.cos(a) - dy * Math.sin(a), y = dx * Math.sin(a) + dy * Math.cos(a);
  return x >= -pad && x <= w + pad && y >= -pad && y <= t.h + pad;
}
// Moving a reference by (dx, dy): nudged so as many of its line ends as possible land on the
// line ends of what's under it (within a few pixels), when at least three do.
function refSnap(r, dx, dy) {
  // (it reaches a good way: dropped by hand, it's rarely closer than a finger's width)
  const tol = 30 / doc.view.scale, cell = tol;
  const mine = []; for (const l of elevView(r).lines) { mine.push(l.pts[0], l.pts[l.pts.length - 1]); }
  if (!mine.length) return [dx, dy];
  const grid = new Map(), key = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  const addT = (p) => { const k = key(p[0], p[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); };
  for (const e of doc.elements) {
    if (e.type === 'line' && e.pts && e.pts.length) { addT(e.pts[0]); addT(e.pts[e.pts.length - 1]); }
    else if (e.type === 'elev' && !e.ref) for (const l of elevView(e).lines) { addT(l.pts[0]); addT(l.pts[l.pts.length - 1]); }
  }
  const near = (x, y, rad) => {
    const out = [], cx = Math.floor(x / cell), cy = Math.floor(y / cell), n = Math.ceil(rad / cell);
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) for (const p of grid.get(`${cx + i},${cy + j}`) || []) if (Math.hypot(p[0] - x, p[1] - y) <= rad) out.push(p);
    return out;
  };
  // candidate corrections: from each of my ends to target ends close to where it is now
  const cands = [];
  for (const p of mine) for (const q of near(p[0] + dx, p[1] + dy, tol)) cands.push([q[0] - p[0] - dx, q[1] - p[1] - dy]);
  if (!cands.length) return [dx, dy];
  cands.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  // the one where most of its ends land on ends (a few at least, and more than chance)
  let best = null, bestN = Math.max(3, Math.round(mine.length * 0.04));
  const seen = new Set();
  for (const c of cands) {
    const k = `${Math.round(c[0] * 2)},${Math.round(c[1] * 2)}`;
    if (seen.has(k)) continue;
    seen.add(k); if (seen.size > 150) break;
    let n = 0;
    for (const p of mine) if (near(p[0] + dx + c[0], p[1] + dy + c[1], 0.5).length) n++;
    if (n > bestN) { bestN = n; best = c; }
  }
  return best ? [dx + best[0], dy + best[1]] : [dx, dy];
}
// Copy from reference: a tap picks (or drops) the nearest orange line; a box picks every line in it.
function refPickEnd(d) {
  const a = d.start, b = d.cur || d.start, refs = refsOf(doc.elements);
  const boxed = (Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1])) * doc.view.scale > 8;
  if (boxed) {
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    const inBoxP = (p) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
    for (const r of refs) for (const l of elevView(r).lines) if (l.pts.every(inBoxP)) refCopy.picked.add(`${r.id}|${l.key}`);
    for (const r of refs) for (const t of elevView(r).texts) { const w = measureText(t.text || ' ', t.h).w, c = Math.cos(t.angle || 0), sn = Math.sin(t.angle || 0); if (inBoxP(t.p) && inBoxP([t.p[0] + w * c - t.h * sn, t.p[1] + w * sn + t.h * c])) refCopy.picked.add(`${r.id}|t:${t.key}`); }
  } else {
    let best = null, bd = 14 / doc.view.scale;
    for (const r of refs) for (const t of elevView(r).texts) if (!best && onRefText(t, a, 4 / doc.view.scale)) { best = `${r.id}|t:${t.key}`; bd = 0; }
    for (const r of refs) for (const l of elevView(r).lines) { const q = closestOnPolyline(a, l.pts).d; if (q < bd) { bd = q; best = `${r.id}|${l.key}`; } }
    if (best) { if (refCopy.picked.has(best)) refCopy.picked.delete(best); else refCopy.picked.add(best); }
  }
  renderOptions(); requestRender();
}
function copyFromRef() {
  const add = [];
  for (const r of refsOf(doc.elements)) for (const t of elevView(r).texts) {
    if (refCopy.picked.has(`${r.id}|t:${t.key}`)) add.push({ id: uid(), type: 'text', p: t.p.slice(), text: t.text, h: t.h, bold: t.bold, angle: t.angle });
  }
  for (const r of refsOf(doc.elements)) for (const l of elevView(r).lines) {
    if (!refCopy.picked.has(`${r.id}|${l.key}`)) continue;
    add.push({ id: uid(), type: 'line', pts: l.pts.map((p) => [p[0], p[1]]), weight: l.weight, ...(l.w != null ? { w: l.w } : {}), ...(l.faint ? { faint: true } : {}), ...(l.dash ? { dash: 'dashed' } : {}), ...(l.earth ? { earth: l.earth } : {}) }); // (a ground line keeps its earth below)
  }
  refCopy = null;
  if (add.length) { commit([...doc.elements, ...add]); selection.clear(); add.forEach((x) => selection.add(x.id)); toast(`${add.length} item${add.length > 1 ? 's' : ''} copied into your elevation`); }
  renderOptions(); requestRender();
}
// A detached elevation, compared with its plan now: a reference made where it was detached.
function compareWithPlan(src) {
  const r = { id: uid(), type: 'elev', ...src, hidden: [], ref: true, refLock: true };
  prefs.showRefs = true; savePrefs();
  commit([...doc.elements, r]); selection.clear(); renderOptions(); requestRender();
  toast('The plan as it is now shows in orange under your elevation. If it doesn\'t line up, use Move reference.', 5000);
}

// ---------- match ----------
// Picks up a color from a fill (or a filled wall), or a weight from a line, by tapping it.
function startMatch(what, use, colorOnly = false) {
  matchPick = { what, use, colorOnly };
  closeToolPop();
  toast(what === 'color' ? 'Tap a filled room or wall to use its color' : 'Tap a line to use its weight', 4000);
}
// A fill's color as a palette key (a built-in color, or a custom one, added to the swatches)
function colorKey(c) {
  if (!c) return null;
  const p = PALETTE.find((x) => x.room === c || x.wall === c);
  if (p) return p.key;
  const m = /^hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*(?:,\s*([\d.]+))?\s*\)$/.exec(c);
  if (!m) return null;
  const key = `c:${Math.round(+m[1])},${Math.round(+m[2])},${+m[3]},${m[4] != null ? +m[4] : 1}`;
  if (!prefs.customColors.includes(key)) { prefs.customColors = [key, ...prefs.customColors].slice(0, 6); savePrefs(); }
  return key;
}
function doMatch(wp) {
  const m = matchPick; matchPick = null;
  if (!m) return;
  if (m.what === 'color') {
    const byId = byIdMap();
    const w = doc.elements.filter((e) => e.type === 'wall' && e.fill).find((e) => hitDistance(e, wp, byId) <= Math.max(e.thick / 2, 8 / doc.view.scale));
    const f = w ? null : [...doc.elements].reverse().find((e) => e.type === 'fill' && (e.color || e.texture) && pointInFill(wp, e));
    // (a fill with only a texture, no color, matches as no color plus its texture)
    if (m.colorOnly && f && !f.color) { toast('That fill has a floor but no color'); renderOptions(); return; }
    if (m.raw) { const c = w ? w.fill : f && f.color; if (!c) { toast(w || f ? 'That fill has no color' : 'No filled room or wall there'); renderOptions(); return; } m.use(c); toast('Color matched: set it as it is or adjust it, then Use color'); renderOptions(); return; }
    const key = f && !f.color && f.texture ? 'none' : colorKey(w ? w.fill : f && f.color);
    if (!key) { toast(w || f ? 'That color can’t be picked up' : 'No filled room or wall there'); renderOptions(); return; }
    m.use(key, f || w);
    toast(f && f.texture && !m.colorOnly ? `Matched: ${TEXTURES[f.texture] || f.texture}${f.color ? ' and its color' : ''}` : 'Color matched');
  } else {
    const l = hitCandidates(wp).find((e) => e.type === 'line');
    if (!l) { toast('No line there'); renderOptions(); return; }
    m.use(l);
    toast(`Weight matched: ${WEIGHT_NAMES[nearestWeight(l)] || ''}`);
  }
  renderOptions(); requestRender();
}
// A line's weight as one of the named weights (lines from an elevation carry an exact width, w)
function nearestWeight(l) {
  if (l.w == null) return l.weight || 'medium';
  return Object.entries(LINE_WEIGHTS).reduce((b, [k, v]) => (Math.abs(v - l.w) < Math.abs(LINE_WEIGHTS[b] - l.w) ? k : b), 'medium');
}

// From the wall tapped: four simple elevations, square to it, placed around the plan.
function elevationsFrom(wp) {
  const byId = byIdMap();
  let best = null;
  for (const w of doc.elements) {
    if (w.type !== 'wall') continue;
    const d = hitDistance(w, wp, byId);
    if (d <= 12 / doc.view.scale && (!best || d < best.d)) best = { w, d };
  }
  if (!best) { toast('Tap on a wall'); return; }
  // With roofs, the walls under them meet the roof (from its plate height): no need to ask. The
  // elevation's own height is then just for walls outside every roof: the floor's wall height, or the
  // lowest plate above that floor.
  const roofs = doc.elements.filter((e) => e.type === 'roof');
  let H;
  elevPick = false;
  if (roofs.length) {
    const f = doc.floors.filter((x) => !x.roof).reduce((a2, b2) => ((b2.level || 0) < (a2.level || 0) ? b2 : a2));
    const plates = roofs.map((r) => (r.plate ?? 0) - (f.level || 0)).filter((x) => x > 0);
    H = f.height > 0 ? f.height : plates.length ? Math.min(...plates) : prefs.elevH || 108;
  } else {
    const ans = prompt('Wall height for the elevations (e.g. 9\', 8\'6")', formatInches(prefs.elevH || 108));
    H = ans == null ? null : parseLength(ans);
    if (!H || H <= 0) { renderOptions(); requestRender(); return; }
    prefs.elevH = H; savePrefs();
  }
  // only the sides that don't have one yet: a live elevation looking that way, or a detached one
  // (its title note, "SOUTH ELEVATION" say, still on the drawing)
  const all = elevationPlacements(doc.elements, best.w, wp, H, idealCenter, (doc.floors.find((x) => !x.roof) || {}).level || 0);
  if (!all.length) { toast('No walls to project'); renderOptions(); return; }
  const north = northOf(doc);
  const lives = doc.elements.filter((x) => x.type === 'elev' && !x.ref && (!x.planId || x.planId === doc.id));
  // (notes show in capitals whatever was typed: compare that way, spaces tidied)
  const titles = new Set(doc.elements.filter((x) => x.type === 'text' && !x.elevOf).map((x) => (x.text || '').toUpperCase().replace(/\s+/g, ' ').trim()).filter((t) => / ELEVATION$/.test(t)));
  const has = (pl) => lives.some((x) => x.d[0] * pl.d[0] + x.d[1] * pl.d[1] > 0.999) || titles.has(`${compass(pl.d, north)} ELEVATION`);
  const made = all.filter((pl) => !has(pl)).map((pl) => ({ id: uid(), type: 'elev', ...pl, H, hidden: [] }));
  if (!made.length) { elevFresh = { all, H }; renderOptions(); return; } // (then: which side to make afresh)
  commit([...doc.elements, ...made]);
  selection.clear();
  renderOptions();
  fitView();
  const names = made.map((m) => compass(m.d, north).toLowerCase());
  toast(made.length === all.length ? 'Four live elevations added around the plan. They follow the plan as it changes; anything you draw on one moves with it.'
    : `Added the ${names.join(', ')} elevation${made.length > 1 ? 's' : ''} (the other sides already have one).`, 5000);
}

// Rotating: notes turned past a quarter turn flip to read the right way up (unless that's switched off).
// Mirror: the selection reflected across a line (A, direction u).
// mode 'copy': a mirrored copy beside the originals; 'flip': the originals move to the mirrored spot;
// 'place': flipped where they are, across a line through the selection's middle, square to the drag.
let mirrorPick = null; // { } while waiting for the drag
function reflectFn(A, u) {
  return (p) => { const v = [p[0] - A[0], p[1] - A[1]], k = 2 * (v[0] * u[0] + v[1] * u[1]); const r = (n) => Math.round(n * 1e4) / 1e4; return [r(A[0] - v[0] + k * u[0]), r(A[1] - v[1] + k * u[1])]; };
}
const textCentre = (t) => { const m = measureText(t.text || ' ', t.h), a = t.angle || 0; return [t.p[0] + (m.w / 2) * Math.cos(a) - (m.h / 2) * Math.sin(a), t.p[1] + (m.w / 2) * Math.sin(a) + (m.h / 2) * Math.cos(a)]; };
// One element reflected: shapes follow the points; walls keep their body on the right side, doors
// swing to the mirrored side, dimensions stay on the mirrored side, notes stay readable.
function mirrorElement(e, f) {
  if (e.type === 'elev' || e.type === 'planref') return e; // (an elevation's frame isn't mirrored)
  let t = transformElement(e, f);
  if (e.type === 'wall' && (e.just === 'left' || e.just === 'right')) t = { ...t, just: e.just === 'left' ? 'right' : 'left' };
  if (e.type === 'opening') t = { ...t, flipS: !e.flipS };
  if (e.type === 'dim' && typeof e.off === 'number') t = { ...t, off: -e.off };
  if (e.type === 'furn') {
    // (its front faces the mirrored way)
    const a = e.angle || 0, o = f(e.p), y = f([e.p[0] - Math.sin(a), e.p[1] + Math.cos(a)]);
    t = { ...t, angle: Math.atan2(y[1] - o[1], y[0] - o[0]) - Math.PI / 2 };
  }
  if (e.type === 'text') {
    // the note's box lands mirrored; the words still read forwards (and upright)
    const c = f(textCentre(e)), a = t.angle + Math.PI;
    const m = measureText(e.text || ' ', e.h);
    t = { ...t, angle: a, p: [c[0] - (m.w / 2) * Math.cos(a) + (m.h / 2) * Math.sin(a), c[1] - (m.w / 2) * Math.sin(a) - (m.h / 2) * Math.cos(a)] };
    if (prefs.textUpright !== false) t = uprightText(t);
  }
  return t;
}
// What the drawing becomes for a mirror across (A, u) in this mode.
function mirroredDrawing(els, A, u, mode) {
  const f = reflectFn(A, u);
  const moving = withAttachedDims(els);
  const src = els.filter((x) => moving.has(x.id) || (x.type === 'opening' && moving.has(x.wallId)));
  if (mode === 'copy') {
    // copies with new ids (openings follow their walls), each then reflected
    const out = cloneElements(src, els, (p) => p).map((c) => mirrorElement(c, f));
    return { els: [...els, ...out], ids: out.map((c) => c.id) };
  }
  const ids = new Set(src.map((x) => x.id));
  const out = els.map((x) => (ids.has(x.id) ? mirrorElement(x, f) : x));
  return { els: out, ids: [...ids] };
}
function mirrorAxisOf(d) {
  // the drag's way, snapped like Repeat
  const v = [d.cur[0] - d.start[0], d.cur[1] - d.start[1]], L = Math.hypot(v[0], v[1]);
  if (L * doc.view.scale < 10) return null;
  let best = null, bd = -2;
  for (const u of repeatDirs()) { const c = (u[0] * v[0] + u[1] * v[1]) / L; if (c > bd) { bd = c; best = u; } }
  if (prefs.mirrorMode === 'place') {
    const byId = byIdMap(), b = unionBounds(selectedElements().map((e) => elementBounds(e, byId)));
    if (!b) return null;
    return { A: [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], u: [-best[1], best[0]] };
  }
  return { A: d.start, u: best };
}

function turnElement(e, f) {
  const t = transformElement(e, f);
  return prefs.textUpright !== false ? uprightText(t) : t;
}

// Copy and Paste (kept while the app is open, across floors and drawings). A paste lands in the
// same spot in plan, so things copied on one floor sit right over the originals on another;
// pasted where the originals still are, it's set off like Duplicate so it can be seen.
let clip = null; // { els, ids }
function copySelection() {
  if (!selection.size) return;
  const copying = withAttachedDims(doc.elements);
  const els = doc.elements.filter((x) => copying.has(x.id) || (x.type === 'opening' && copying.has(x.wallId)));
  // (a door or window copied without its wall: where it sits in plan, so a paste can find the wall there)
  const byId = byIdMap(), ids = new Set(els.map((e) => e.id));
  const loose = els.filter((e) => e.type === 'opening' && !ids.has(e.wallId) && byId.get(e.wallId)).map((e) => {
    const g = openingGeom(e, byId.get(e.wallId));
    return { op: JSON.parse(JSON.stringify(e)), a: g.a, b: g.b, dir: g.dir, t: g.thick };
  });
  clip = { els: JSON.parse(JSON.stringify(els)), ids: els.map((e) => e.id), loose };
  const n = els.filter((e) => e.type !== 'opening').length + loose.length;
  toast(`Copied ${n} item${n === 1 ? '' : 's'}. Paste on any floor, in the same spot${loose.length ? ' (doors and windows go into the wall there)' : ''}`);
  renderOptions();
}
// Doors and windows copied on their own: each goes into the wall on this floor that runs through
// the same spot (same place and width; heights as copied). Those with no wall there are left out.
function pasteLoose(loose, els) {
  const walls = els.filter((e) => e.type === 'wall' && e.pts && e.pts.length >= 2);
  const out = [];
  let missed = 0;
  for (const L of loose) {
    let best = null;
    for (const w of walls) {
      const c = wallCenter(w), cum = cumLengths(c), pa = arcPosition(c, cum, L.a), pb = arcPosition(c, cum, L.b);
      // (walls stacked roughly over each other: their bodies overlap in plan, and they run the same way)
      const tol = (w.thick + (L.t || w.thick)) / 2 + 2;
      if (pa.d > tol || pb.d > tol) continue;
      const v = [pb.point[0] - pa.point[0], pb.point[1] - pa.point[1]], lv = Math.hypot(v[0], v[1]);
      if (!lv || Math.abs((v[0] * L.dir[0] + v[1] * L.dir[1]) / lv) < 0.98) continue;
      const d = pa.d + pb.d;
      if (!best || d < best.d) best = { w, c, d, s0: pa.s, s1: pb.s };
    }
    if (!best || Math.abs(best.s1 - best.s0) < 1) { missed++; continue; }
    // (a wall drawn the other way: the hinge and swing stay where they were)
    const back = best.s1 < best.s0;
    const op = { ...L.op, id: uid(), wallId: best.w.id, s0: Math.min(best.s0, best.s1), s1: Math.max(best.s0, best.s1) };
    if (back) { op.flipH = !op.flipH; op.flipS = !op.flipS; }
    out.push(op);
  }
  return { out, missed };
}
// Two doors or windows in one spot: the same wall, the same kind, the same ends (within ½")
const sameOpening = (a, b) => a.type === 'opening' && b.type === 'opening' && a.wallId === b.wallId && a.kind === b.kind && Math.abs(a.s0 - b.s0) < 0.5 && Math.abs(a.s1 - b.s1) < 0.5;
// A list of elements with any door or window stacked exactly on an earlier one taken out
function dedupeOpenings(els) {
  if (!els) return { els, n: 0 };
  const kept = [], byWall = new Map();
  let n = 0;
  for (const e of els) {
    if (e.type === 'opening') {
      const on = byWall.get(e.wallId) || [];
      if (on.some((o) => sameOpening(o, e))) { n++; continue; }
      on.push(e); byWall.set(e.wallId, on);
    }
    kept.push(e);
  }
  return { els: n ? kept : els, n };
}
function pasteClip() {
  if (!clip || !doc) return;
  const here = new Set(doc.elements.map((e) => e.id));
  const off = clip.ids.some((id) => here.has(id)) ? Math.max(doc.grid.snap || 0, 24) : 0;
  let copies = cloneElements(clip.els.filter((e) => e.type !== 'opening'), clip.els, translateFn(off, off));
  let missed = 0, dupes = 0;
  if (clip.loose && clip.loose.length) {
    if (off && !copies.length) { toast('These doors and windows are already here: paste them on another floor'); return; }
    const r = pasteLoose(clip.loose, doc.elements);
    // (one already there, in exactly that spot: not pasted again)
    const fresh = r.out.filter((o) => !doc.elements.some((e) => sameOpening(e, o)));
    dupes = r.out.length - fresh.length;
    copies = [...copies, ...fresh]; missed = r.missed;
    if (!copies.length && dupes) { toast(`Already here: ${dupes === 1 ? 'that door or window is' : 'those doors and windows are'} on these walls in exactly that spot`); return; }
    if (!copies.length) { toast('No wall here runs through those doors and windows: nothing pasted'); return; }
  }
  if (!copies.length) return;
  if (prefs.tool !== 'select') setTool('select');
  commit([...doc.elements, ...copies]);
  selection.clear();
  copies.forEach((c) => selection.add(c.id));
  renderOptions(); requestRender();
  const n = copies.filter((e) => e.type !== 'opening').length;
  const nl = copies.filter((e) => e.type === 'opening' && !copies.some((c) => c.id === e.wallId)).length;
  toast(`Pasted ${n + nl} item${n + nl === 1 ? '' : 's'}${off ? ' (set off from the originals)' : ' in the same spot'}${missed ? `; ${missed} left out (no wall there)` : ''}${dupes ? `; ${dupes} already there, skipped` : ''}`);
}

function deleteSelection() {
  if (!selection.size) return;
  commit(doc.elements.filter((e) => !selection.has(e.id) && !(e.elevOf && selection.has(e.elevOf))));
  selection.clear();
  renderOptions();
}

// Copies of elements, moved by f, with new ids (groups, openings and window glass kept together).
// src: the elements to copy; all: where their walls' openings are found.
function cloneElements(src, all, f) {
  const idMap = new Map();
  const copies = [];
  const groupMap = new Map();
  for (const e of src) {
    if (e.type === 'opening') continue;
    const c = { ...transformElement(e, f), id: uid() };
    if (e.group) { if (!groupMap.has(e.group)) groupMap.set(e.group, uid()); c.group = groupMap.get(e.group); }
    idMap.set(e.id, c.id);
    copies.push(c);
  }
  // Openings come along with their walls.
  for (const e of all) {
    if (e.type === 'opening' && idMap.has(e.wallId)) copies.push({ ...e, id: uid(), wallId: idMap.get(e.wallId) });
  }
  // a copied window's glass belongs to the copied frame
  for (const c of copies) if (c.paneOf) c.paneOf = idMap.get(c.paneOf) || c.paneOf;
  return copies;
}
function duplicateSelection() {
  const off = Math.max(doc.grid.snap || 0, 24);
  const copying = withAttachedDims(doc.elements);
  const copies = cloneElements(doc.elements.filter((x) => copying.has(x.id)), doc.elements, translateFn(off, off));
  commit([...doc.elements, ...copies]);
  selection.clear();
  copies.forEach((c) => selection.add(c.id));
  renderOptions();
}

// ---------- stretch tool ----------
// The Stretch selection is a region: one or more shapes (boxes or lasso loops), plus their bounds.
const inBox = (p, b) => p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1
  && (!b.polys || b.polys.some((q) => pointInPolygon(p, q)));
function makeRegion(polys) {
  const all = polys.flat();
  return { polys, x0: Math.min(...all.map((p) => p[0])), y0: Math.min(...all.map((p) => p[1])), x1: Math.max(...all.map((p) => p[0])), y1: Math.max(...all.map((p) => p[1])) };
}
const shiftRegion = (r, dx, dy) => makeRegion(r.polys.map((q) => q.map((p) => [p[0] + dx, p[1] + dy])));
// The shape being drawn, as a polygon (null while it's still too small).
function stretchShapeOf(d) {
  const sc = doc.view.scale;
  if (d.lasso) {
    const pts = [];
    for (const p of d.path) if (!pts.length || dist(p, pts[pts.length - 1]) * sc > 4) pts.push(p);
    if (pts.length < 3) return null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return (Math.max(...xs) - Math.min(...xs)) * sc > 8 && (Math.max(...ys) - Math.min(...ys)) * sc > 8 ? pts : null;
  }
  const a = d.start, b = d.cur;
  if (!(Math.abs(b[0] - a[0]) * sc > 8 && Math.abs(b[1] - a[1]) * sc > 8)) return null;
  return [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]];
}

// Stretches one polyline. Only its real corners and ends ("anchors") decide
// what moves: an anchor inside the box moves by (dx, dy), and the points in
// between follow proportionally. So a hand-drawn wall whose end is boxed gets
// longer or shorter as a whole, rather than a chunk of it sliding off.
// The real corners and ends of a polyline (indices). Turning is measured over
// about a foot either side, so hand wobble doesn't count as a corner.
function findAnchors(pts) {
  const n = pts.length;
  const anchors = [0];
  const sharp = Math.cos((30 * Math.PI) / 180);
  for (let i = 1; i < n - 1; i++) {
    let a = i - 1, b = i + 1;
    while (a > 0 && dist(pts[a], pts[i]) < 12) a--;
    while (b < n - 1 && dist(pts[b], pts[i]) < 12) b++;
    const u = [pts[i][0] - pts[a][0], pts[i][1] - pts[a][1]], v = [pts[b][0] - pts[i][0], pts[b][1] - pts[i][1]];
    const lu = Math.hypot(...u), lv = Math.hypot(...v);
    if (lu > 0 && lv > 0 && (u[0] * v[0] + u[1] * v[1]) / (lu * lv) < sharp) {
      // a run of turning points within a foot is one corner (hand wobble); real corners further apart all count
      const prev = anchors[anchors.length - 1];
      if (prev === i - 1 && prev !== 0 && dist(pts[prev], pts[i]) < 12) anchors[anchors.length - 1] = i; else anchors.push(i);
    }
  }
  if (anchors[anchors.length - 1] !== n - 1) anchors.push(n - 1);
  return anchors;
}

// Keeps a skeleton's ends where the drawn line's ends ended up after joining.
function syncSkel(skel, pts) {
  const out = skel.map((p) => [p[0], p[1]]);
  out[0] = [pts[0][0], pts[0][1]];
  out[out.length - 1] = [pts[pts.length - 1][0], pts[pts.length - 1][1]];
  return out;
}

// The wall a hand-drawn (Sketch) wall stands for: each run between its real
// corners that is meant to be straight becomes a straight line; genuine
// curves are kept. Used so dimensions measure the intended wall, not the wobble.
const idealCache = new WeakMap();
function idealCenter(w) {
  let c = idealCache.get(w);
  if (c) return c;
  if (w.skel && w.skel.length >= 2) {
    const closed = isClosed(w.skel);
    const off = w.just === 'left' ? w.thick / 2 : w.just === 'right' ? -w.thick / 2 : 0;
    c = off ? offsetPolyline(w.skel, off, closed) : w.skel.map((p) => [p[0], p[1]]);
    idealCache.set(w, c);
    return c;
  }
  const pts = wallCenter(w);
  if (!w.sketch || pts.length < 3) { idealCache.set(w, pts); return pts; }
  const anchors = findAnchors(pts);
  c = [pts[0]];
  for (let k = 0; k < anchors.length - 1; k++) {
    const i0 = anchors[k], i1 = anchors[k + 1];
    const A = pts[i0], B = pts[i1], L = dist(A, B);
    let maxDev = 0;
    for (let i = i0; i <= i1; i++) maxDev = Math.max(maxDev, closestOnPolyline(pts[i], [A, B]).d);
    if (maxDev <= Math.max(4, 0.08 * L)) c.push(B);              // meant to be straight
    else for (let i = i0 + 1; i <= i1; i++) c.push(pts[i]);      // a real curve
  }
  idealCache.set(w, c);
  return c;
}

function stretchPolyline(pts, box, dx, dy) {
  const n = pts.length;
  if (pts.every((p) => inBox(p, box))) return pts.map((p) => (p.length > 2 ? [p[0] + dx, p[1] + dy, p[2]] : [p[0] + dx, p[1] + dy]));
  const closed = isClosed(pts);
  const anchors = findAnchors(pts);
  const disp = anchors.map((i) => (inBox(pts[i], box) || (closed && (i === 0 || i === n - 1) && (inBox(pts[0], box) || inBox(pts[n - 1], box))) ? 1 : 0));
  if (!disp.some((d) => d)) return pts;
  const cum = cumLengths(pts);
  const out = pts.map((p) => p.slice());
  for (let k = 0; k < anchors.length - 1; k++) {
    const i0 = anchors[k], i1 = anchors[k + 1], d0 = disp[k], d1 = disp[k + 1];
    const span = cum[i1] - cum[i0] || 1;
    for (let i = i0; i <= i1; i++) {
      const f = d0 + (d1 - d0) * ((cum[i] - cum[i0]) / span);
      out[i][0] = pts[i][0] + dx * f; out[i][1] = pts[i][1] + dy * f;
    }
  }
  return out;
}

// For a stretch drag: the corner being moved ("lead": the boxed corner
// nearest where the drag started) and the corners it connects to outside the
// box ("neighbours"), so the move can line walls up with them.
function stretchAnchors(els, box, start) {
  let lead = null;
  const neighbors = [], dirs = [];
  for (const e of els) {
    if (e.type !== 'wall' && e.type !== 'line') continue;
    const base = e.skel || e.pts;
    if (!base.some((p) => inBox(p, box))) continue;
    // the directions its sides run (a drag can keep to one of them, as to a grid line)
    for (let k = 0; k + 1 < base.length; k++) {
      const a = base[k], b = base[k + 1];
      if (!inBox(a, box) && !inBox(b, box)) continue;
      const L = dist(a, b); if (L < 12) continue;
      const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      if (!dirs.some((q) => Math.abs(q[0] * u[0] + q[1] * u[1]) > 0.9998)) dirs.push(u);
    }
    const idx = findAnchors(base);
    const closed = isClosed(base);
    for (let k = 0; k < idx.length; k++) {
      const p = base[idx[k]];
      if (!inBox(p, box)) continue;
      if (!lead || dist(p, start) < dist(lead, start)) lead = p;
      const nb = [idx[k - 1], idx[k + 1]];
      if (closed) { if (k === 0) nb[0] = idx[idx.length - 2]; if (k === idx.length - 1) nb[1] = idx[1]; }
      for (const j of nb) if (j != null && !inBox(base[j], box)) neighbors.push(base[j]);
    }
  }
  return { lead: lead || start, neighbors, dirs };
}

// Snapped stretch movement: the lead corner lines up with a neighbouring
// corner (making that wall square), holds its line when dragged nearly
// straight, or lands on the grid. "Free" turns all of that off.
// The grid direction (main grid, or the second grid at its angle) a move starting along raw is
// heading along: within 20° of it (any angle with force), else null.
function gridLockDir(raw, force, extra = []) {
  const L = Math.hypot(raw[0], raw[1]); if (!L) return null;
  const frames = [0];
  if (doc.grid2 && doc.grid2.on) frames.push((doc.grid2.angle * Math.PI) / 180);
  // the grids' lines, and the walls being stretched (along them and square to them)
  const cands = [];
  for (const a of frames) cands.push([Math.cos(a), Math.sin(a)], [-Math.sin(a), Math.cos(a)]);
  for (const u of extra) cands.push(u, [-u[1], u[0]]);
  let best = null, bc = -1;
  for (const u of cands) {
    const c = Math.abs(raw[0] * u[0] + raw[1] * u[1]) / L;
    if (c > bc) { bc = c; best = u; }
  }
  return force || bc >= Math.cos((20 * Math.PI) / 180) ? best : null;
}
function stretchDelta(d, wp) {
  const raw = [wp[0] - d.start[0], wp[1] - d.start[1]];
  d.guides = null;
  if (freeHeld) return raw;
  // Locked to a grid line: the one the drag starts along (once it has gone a little way), for the
  // whole drag. Shift locks to the nearest grid line whatever the start.
  if (prefs.stretchLock !== false || shiftHeld) {
    if (d.lockDir === undefined || (shiftHeld && !d.lockDir)) {
      if (Math.hypot(raw[0], raw[1]) * doc.view.scale < 12) return [0, 0];
      d.lockDir = gridLockDir(raw, shiftHeld, d.dirs || []);
    }
    if (d.lockDir) {
      const u = d.lockDir, Ld = d.lead;
      let t = Math.round(raw[0] * u[0] + raw[1] * u[1]);
      // the lead corner squares up with a neighbouring corner along that line
      const R = 12 / doc.view.scale;
      let g = null;
      for (const nb of d.neighbors) {
        const tn = (nb[0] - Ld[0]) * u[0] + (nb[1] - Ld[1]) * u[1];
        if (Math.abs(tn - t) < R && (!g || Math.abs(tn - t) < Math.abs(g.t - t))) g = { nb, t: tn };
      }
      if (g) t = g.t;
      const out = [u[0] * t, u[1] * t];
      if (g) d.guides = [[g.nb, [Ld[0] + out[0], Ld[1] + out[1]]]];
      return out;
    }
  }
  const st = d.stick || (d.stick = {});
  const r = stickAxes(raw, st);
  if (prefs.stretchFree || r.framed) return r.out; // along the second grid: 1" steps along its line
  const L = d.lead, tgt = [L[0] + raw[0], L[1] + raw[1]];
  const R = 12 / doc.view.scale;
  let ax = null, ay = null;
  for (const nb of d.neighbors) {
    if (Math.abs(tgt[0] - nb[0]) < R && (!ax || Math.abs(tgt[0] - nb[0]) < Math.abs(tgt[0] - ax[0]))) ax = nb;
    if (Math.abs(tgt[1] - nb[1]) < R && (!ay || Math.abs(tgt[1] - nb[1]) < Math.abs(tgt[1] - ay[1]))) ay = nb;
  }
  // held at 0 near the axis; otherwise 1" steps, or lined up with a neighbouring corner
  const z = r.out;
  const out = [z[0] === 0 ? 0 : ax ? ax[0] - L[0] : z[0], z[1] === 0 ? 0 : ay ? ay[1] - L[1] : z[1]];
  const P = [L[0] + out[0], L[1] + out[1]], gs = [];
  if (ax && z[0] !== 0) gs.push([ax, P]);
  if (ay && z[1] !== 0) gs.push([ay, P]);
  d.guides = gs.length ? gs : null;
  return out;
}

// Moves every point inside the box by (dx, dy). Lines and walls that cross the
// box edge stretch; doors and windows inside the box ride along their walls.
function stretchElements(els, box, dx, dy) {
  const byId = byIdMap(els);
  // Remember where each door/window jamb sits in the world before anything moves.
  const jambs = new Map();
  for (const e of els) if (e.type === 'opening') {
    const w = byId.get(e.wallId);
    if (!w) continue;
    const g = openingGeom(e, w);
    jambs.set(e.id, [g.a, g.b]);
  }
  const out = els.map((e) => {
    if (e.type === 'line' || e.type === 'wall') {
      if (!e.pts.some((p) => inBox(p, box))) return e;
      return { ...e, pts: stretchPolyline(e.pts, box, dx, dy), ...(e.skel ? { skel: stretchPolyline(e.skel, box, dx, dy) } : {}) };
    }
    if ((e.type === 'text' || e.type === 'furn') && inBox(e.p, box)) return { ...e, p: [e.p[0] + dx, e.p[1] + dy] };
    if ((e.type === 'spot' || e.type === 'flmark') && inBox(e.p, box)) return { ...e, p: [e.p[0] + dx, e.p[1] + dy] };
    // a roof's corners inside the box come along (so it stays on the walls it was traced round)
    if (e.type === 'roof' && e.pts.some((p) => inBox(p, box))) return { ...e, pts: e.pts.map((p) => (inBox(p, box) ? [p[0] + dx, p[1] + dy] : p)) };
    if ((e.type === 'patio' || e.type === 'zone' || e.type === 'ceiling' || e.type === 'contour') && (e.pts.some((p) => inBox(p, box)) || (e.mark && inBox(e.mark, box)))) return { ...e, pts: e.pts.map((p) => (inBox(p, box) ? [p[0] + dx, p[1] + dy] : p)), ...(e.mark && inBox(e.mark, box) ? { mark: [e.mark[0] + dx, e.mark[1] + dy] } : {}) };
    if (e.type === 'dim') {
      const mv = (p) => (inBox(p, box) ? [p[0] + dx, p[1] + dy] : p);
      if (e.pts) return e.pts.some((p) => inBox(p, box)) ? { ...e, pts: e.pts.map(mv) } : e;
      return inBox(e.a, box) || inBox(e.b, box) ? { ...e, a: mv(e.a), b: mv(e.b) } : e;
    }
    if (e.type === 'fill' && inBox(e.seed, box)) {
      const all = e.pts.every((p) => inBox(p, box));
      const mv = (p) => [p[0] + dx, p[1] + dy];
      return { ...e, seed: mv(e.seed), pts: all ? e.pts.map(mv) : e.pts, holes: all ? (e.holes || []).map((h) => h.map(mv)) : e.holes };
    }
    return e;
  });
  const newById = byIdMap(out);
  return out.map((e) => {
    if (e.type !== 'opening' || !jambs.has(e.id)) return e;
    const w = newById.get(e.wallId);
    const [ja, jb] = jambs.get(e.id);
    const inA = inBox(ja, box), inB = inBox(jb, box);
    if (!w || (w === byId.get(e.wallId) && !inA && !inB)) return e;
    // Each jamb inside the box moves; the other stays put. So boxing one side
    // of a door makes it wider or narrower.
    const c = wallCenter(w), cum = cumLengths(c), L = cum[cum.length - 1];
    const sA = arcPosition(c, cum, inA ? [ja[0] + dx, ja[1] + dy] : ja).s;
    const sB = arcPosition(c, cum, inB ? [jb[0] + dx, jb[1] + dy] : jb).s;
    let s0 = Math.min(sA, sB), s1 = Math.max(sA, sB);
    if (s1 - s0 < 6) s1 = Math.min(L, s0 + 6);
    return { ...e, s0, s1 };
  });
}

// ---------- touch gestures ----------
function startGesture() {
  const pts = [...touches.values()];
  if (!pts.length) { gesture = null; return; }
  const v = doc.view;
  if (pts.length === 1) {
    gesture = { kind: 'pan', x: pts[0].x, y: pts[0].y, ox: v.ox, oy: v.oy };
  } else {
    const [a, b] = pts;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    gesture = { kind: 'pinch', d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), s0: v.scale, world: toWorld(mx, my) };
  }
}
function moveGesture() {
  if (!gesture) return;
  const pts = [...touches.values()];
  const v = doc.view;
  if (gesture.kind === 'pan' && pts.length === 1) {
    v.ox = gesture.ox + pts[0].x - gesture.x;
    v.oy = gesture.oy + pts[0].y - gesture.y;
  } else if (gesture.kind === 'pinch' && pts.length >= 2) {
    const [a, b] = pts;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    v.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, gesture.s0 * d / gesture.d0));
    v.ox = mx - gesture.world[0] * v.scale;
    v.oy = my - gesture.world[1] * v.scale;
  }
  hideChooser();
  requestRender();
}

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [sx, sy] = localXY(e);
  if (e.ctrlKey || e.metaKey) zoomAt(sx, sy, Math.exp(-e.deltaY * 0.01));
  else { doc.view.ox -= e.deltaX; doc.view.oy -= e.deltaY; }
  hideChooser();
  requestRender(); scheduleSave();
}, { passive: false });

// A finger whose lift was never reported (iPadOS can drop it, e.g. while the app is busy) would stay
// in touches as a ghost: the next pinch then measures from it, and zooms the wrong way. The browser's
// own count of fingers down is the truth: anything beyond it is dropped (the newest kept).
function pruneGhostTouches(n) {
  if (touches.size <= n) return;
  const keep = [...touches.entries()].slice(-n);
  touches.clear();
  for (const [id, t] of keep) touches.set(id, t);
  if (!touches.size) { gesture = null; tapInfo = null; } else startGesture();
}
let fingersDown = 0;
canvas.addEventListener('touchstart', (e) => { fingersDown = e.touches.length; pruneGhostTouches(e.touches.length); }, { passive: true });
// (all fingers up: a moment later, so the lifts' own pointer events, a two-finger tap's undo say, come first)
const allUp = (e) => { fingersDown = e.touches.length; if (!fingersDown) setTimeout(() => { if (!fingersDown) pruneGhostTouches(0); }, 120); };
canvas.addEventListener('touchend', allUp, { passive: true });
canvas.addEventListener('touchcancel', allUp, { passive: true });

// Stop Safari's own pinch-zoom of the page.
['gesturestart', 'gesturechange', 'gestureend'].forEach((t) => document.addEventListener(t, (e) => e.preventDefault()));
document.addEventListener('touchmove', (e) => { if (e.target === canvas) e.preventDefault(); }, { passive: false });

window.addEventListener('keydown', (e) => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return; // typing, not shortcuts
  if (e.code === 'Space') spaceDown = true;
  if (e.key === 'Shift' && !shiftHeld) { shiftHeld = true; showLockBadge(true); }
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  // Q, held: no snapping or sticky holds while it's down
  if (!mod && k === 'q') { e.preventDefault(); if (!freeHeld) { freeHeld = true; snapCtxCache = null; showFreeBadge(true); } return; }
  // arrows: nudge what's selected 1" (Shift: 1'-0", Option: 1/2"), or by a distance typed first
  const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  // a length typed right after drawing goes into the length box
  if (lenEdit && !mod && /^[0-9.'"\/ -]$/.test(e.key) && document.activeElement !== lenInput) { e.preventDefault(); lenInput.value = e.key; lenInput.focus(); return; }
  if (lenEdit && !mod && e.key === 'Escape') { closeLenBox(); return; }
  if (rectEdit && !mod && e.key === 'Escape') { closeRectBox(); return; }
  const selecting = prefs.tool === 'select' && selection.size;
  if (arrow && !mod && selecting) {
    e.preventDefault();
    let step = e.shiftKey ? 12 : e.altKey ? 0.5 : 1;
    if (moveEntry) {
      const n = parseLength(moveEntry);
      setMoveEntry('');
      if (!n) { toast('Type a distance like 42.5, 3\'6 1/2 or 3\'-6.5", then an arrow'); return; }
      step = Math.round(n * 2) / 2;
    }
    nudgeSelection(arrow[0] * step, arrow[1] * step);
    return;
  }
  // typing a distance to move by (digits, feet and inch marks, a point, a fraction)
  if (!mod && selecting && /^[0-9.'"\/ -]$/.test(e.key) && (moveEntry || /[0-9.]/.test(e.key))) { e.preventDefault(); setMoveEntry(moveEntry + e.key); return; }
  if (!mod && moveEntry && e.key === 'Backspace') { e.preventDefault(); setMoveEntry(moveEntry.slice(0, -1)); return; }
  if (!mod && moveEntry && e.key === 'Escape') { setMoveEntry(''); return; }
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && k === 'd') { e.preventDefault(); duplicateSelection(); }
  else if (mod && k === 'c' && selection.size) { e.preventDefault(); copySelection(); }
  else if (mod && k === 'v' && clip) { e.preventDefault(); pasteClip(); }
  else if (!mod && (e.key === 'Delete' || e.key === 'Backspace')) (prefs.tool === 'fill' ? deleteFillSelection() : deleteSelection());
  else if (!mod && e.key === 'Escape') { selection.clear(); pendingCut = null; dimChain = []; dimEdit = null; pendingDoor = null; flPick = false; $('#banner').hidden = true; hideChooser(); renderOptions(); requestRender(); }
  else if (!mod && { v: 1, s: 1, l: 1, w: 1, r: 1, t: 1, x: 1, u: 1, a: 1, d: 1, o: 1, f: 1, e: 1, k: 1, c: 1 }[k]) { if (k === 'r' && (prefs.tool === 'line' || prefs.tool === 'wall')) { prefs.rectKind = prefs.tool; savePrefs(); } setTool({ v: 'select', s: 'stretch', l: 'line', w: 'wall', r: 'rect', t: 'trim', x: 'text', u: 'furn', a: 'area', d: 'dim', o: 'opening', f: 'fill', e: 'erase', k: 'roof', c: 'ceiling' }[k]); }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') spaceDown = false;
  if (e.key === 'Shift') { shiftHeld = false; showLockBadge(false); }
  if (e.key.toLowerCase() === 'q' && freeHeld) { freeHeld = false; snapCtxCache = null; showFreeBadge(false); }
});
// (if the app loses the keyboard while Q is down, snapping comes back)
let shiftHeld = false; // Shift, held: a stretch keeps to the grid line it starts along
window.addEventListener('blur', () => { shiftHeld = false; if (lockBadge) showLockBadge(false); if (freeHeld) { freeHeld = false; snapCtxCache = null; showFreeBadge(false); } });
// The distance being typed for a move, shown at the top until an arrow is pressed.
let moveEntry = '', moveBadge = null;
function setMoveEntry(v) {
  moveEntry = v;
  if (!moveBadge) { moveBadge = document.createElement('div'); moveBadge.id = 'move-badge'; document.body.append(moveBadge); }
  const n = parseLength(v);
  moveBadge.textContent = `Move ${n ? formatHalf(Math.round(n * 2) / 2) : v || ''} — press an arrow`;
  moveBadge.hidden = !v;
  placeBadge(moveBadge);
}
// Notes at the top go just under the options bar (above it the iPad's status bar hides them).
function placeBadge(b) {
  const r = ($('#options') || $('#topbar')).getBoundingClientRect();
  b.style.top = `${Math.max(14, r.bottom + 10)}px`;
}
// Inches as feet-inches with halves: 42.5 → 3'-6½"
function formatHalf(n) {
  const neg = n < 0; n = Math.abs(n);
  const ft = Math.floor(n / 12 + 1e-9), inch = n - ft * 12, whole = Math.floor(inch + 1e-9), half = inch - whole >= 0.25 ? '½' : '';
  return `${neg ? '−' : ''}${ft ? `${ft}'-` : ''}${whole || !half || ft ? whole : ''}${half}"`;
}
// A small note on the drawing while Q is held.
let freeBadge = null;
// Shift held: v kept to the nearest grid direction (across or along either grid)
function axisLock(v) {
  let best = null, bd = -1;
  for (const g of gridList()) for (let k = 0; k < 2; k++) {
    const c = g.angle + (k * Math.PI) / 2, u = [Math.cos(c), Math.sin(c)], d = Math.abs(v[0] * u[0] + v[1] * u[1]);
    if (d > bd) { bd = d; best = u; }
  }
  const t = v[0] * best[0] + v[1] * best[1];
  return [best[0] * t, best[1] * t];
}
let lockBadge = null;
function showLockBadge(on) {
  if (!lockBadge) { lockBadge = document.createElement('div'); lockBadge.id = 'lock-badge'; lockBadge.textContent = 'Axis lock'; document.body.append(lockBadge); }
  lockBadge.hidden = !on;
  placeBadge(lockBadge);
}
function showFreeBadge(on) {
  if (!freeBadge) { freeBadge = document.createElement('div'); freeBadge.id = 'free-badge'; freeBadge.textContent = 'Snapping off'; document.body.append(freeBadge); }
  freeBadge.hidden = !on;
  placeBadge(freeBadge);
}
// Moves the selection (with dimensions attached to it) by dx, dy inches.
// Stretch tool: moves what's in the selection by an exact amount, as a drag would
function stretchBy(dx, dy) {
  if (!stretchBox) { movePanel.hidden = true; return; }
  commit(keepJoints(doc.elements, stretchElements(doc.elements, stretchBox, dx, dy)));
  stretchBox = shiftRegion(stretchBox, dx, dy);
  renderOptions(); requestRender();
}
function nudgeSelection(dx, dy) {
  const f = translateFn(dx, dy);
  const moving = withAttachedDims(doc.elements);
  commit(keepJoints(doc.elements, doc.elements.map((e) => (moving.has(e.id) ? transformElement(e, f) : e)), true));
  renderFloatBar();
}

// ---------- toolbar ----------
function setTool(t) {
  if (lenEdit) closeLenBox();
  if (rectEdit) closeRectBox();
  if (circEdit) closeCircBox();
  breakPick = null; alignPick = null; repeatPick = null; mirrorPick = null;
  prefs.tool = t; savePrefs();
  texPick = null; elevPick = false; matchPick = null; elevFresh = null; patioEdgePick = null;
  if (t !== 'export') { viewPick = null; curViewId = null; }
  if (t !== 'area') patioMode = false;
  if (t !== 'line') contourMode = false;
  if (t !== 'ceiling') { ceilPts = []; ceilPick = null; ceilLowTap = false; }
  if (t !== 'roof') { roofPts = []; roofPick = null; roofEdge = null; roofMixed = null; roofDrag = null; roofCorner = null; }
  if (t !== 'dim') { dimLast = null; dimMeasure = 'auto'; dimEdit = null; }
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === (t === 'rect' ? (prefs.rectKind === 'line' ? 'line' : 'wall') : t === 'circle' || t === 'oval' ? 'line' : t)));
  snapMark = null;
  if (t !== 'select') selection.clear();
  if (t !== 'stretch') stretchBox = null;
  if (t !== 'opening') pendingCut = null;
  pendingDoor = null; $('#banner').hidden = true;
  dimChain = [];
  rectDrag = null; circDrag = null; ovalDrag = null; trimCut = null; stairDrag = null;
  areaPts = []; areaDrag = null; furnHover = null;
  if (textEdit) closeTextEditor();
  hideChooser();
  renderOptions();
  requestRender();
}
document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => {
  setTool(b.dataset.tool);
  if (TOOL_POPS[b.dataset.tool]) openToolPop(b.dataset.tool); else closeToolPop();
}));

// ---------- tool settings pop-up ----------
// Some tools keep their settings in a pop-up beside the tool's button instead of the
// top bar. It opens when the tool is picked, showing the last settings used, and
// closes with Done, on picking another tool, or as soon as the Pencil starts on the drawing.
const toolPop = $('#tool-pop');
const WEIGHT_NAMES = { xfine: 'Very fine', fine: 'Fine', medium: 'Medium', heavy: 'Heavy', xheavy: 'Heavier' };
const weightItems = Object.entries(WEIGHT_NAMES);
// Each tool's pop-up: build(section) adds its settings, section(name) giving the helpers for one
// labelled group; summary() is the short text on the top bar's button that reopens it.
const TOOL_POPS = {
  stretch: {
    title: 'Stretch',
    build(section) {
      section('Select with').seg([['lasso', 'Lasso'], ['box', 'Box']], () => prefs.stretchShape || 'lasso', (v) => { prefs.stretchShape = v; savePrefs(); renderOptions(); });
      section('Each new shape').seg([['new', 'Starts over'], ['add', 'Adds to it']], () => (prefs.stretchAdd ? 'add' : 'new'), (v) => { prefs.stretchAdd = v === 'add'; savePrefs(); renderOptions(); });
      section('Moves').seg([['snap', 'Snap to grid'], ['free', 'Free']], () => (prefs.stretchFree ? 'free' : 'snap'), (v) => { prefs.stretchFree = v === 'free'; savePrefs(); renderOptions(); });
      section('Started along a grid line or wall').seg([['lock', 'Stays on it'], ['loose', 'Can leave it']], () => (prefs.stretchLock !== false ? 'lock' : 'loose'), (v) => { prefs.stretchLock = v === 'lock'; savePrefs(); renderOptions(); });
    },
    summary: () => `${prefs.stretchShape === 'box' ? 'Box' : 'Lasso'} · ${prefs.stretchAdd ? 'Add' : 'New'} · ${prefs.stretchFree ? 'Free' : 'Snap'}`,
  },
  line: {
    title: 'Line',
    build(section) {
      const wsec = section('Weight');
      wsec.seg(weightItems, () => prefs.weight, (v) => { prefs.weight = v; savePrefs(); renderOptions(); });
      wsec.button('Match…', () => startMatch('weight', (l) => { prefs.weight = nearestWeight(l); savePrefs(); }));
      section('Style').seg(dashItems, () => prefs.dash, (v) => { prefs.dash = v; savePrefs(); renderOptions(); });
      section('Arrows').seg(arrowsItems, () => prefs.arrows, (v) => { prefs.arrows = v; savePrefs(); renderOptions(); });
    },
    summary: () => `${WEIGHT_NAMES[prefs.weight] || 'Medium'} · ${(dashItems.find((d) => d[0] === prefs.dash) || dashItems[0])[1]}${prefs.arrows && prefs.arrows !== 'none' ? ` · ${(arrowsItems.find((a) => a[0] === prefs.arrows) || ['', ''])[1]}` : ''}`,
  },
  wall: {
    title: 'Wall',
    build(section) {
      section('Thickness').thicknessSeg(() => prefs.wallThick, (n) => { prefs.wallThick = n; savePrefs(); renderOptions(); });
      // (as you travel along the stroke: its left face has the wall on its right, and the other way round;
      //  the wall's just says which side its body is on)
      section('The stroke you draw is the wall\'s face (as you draw it)').seg([['right', 'Left face'], ['center', 'Centerline'], ['left', 'Right face']],
        () => prefs.wallJust, (v) => { prefs.wallJust = v; savePrefs(); renderOptions(); });
      // full height (cut by the plan), or a partial-height wall seen from above
      // (Under stair: it rises only to the underside of the stair over it, and the plan shows it past the stair's break line)
      section('Height').seg([['full', 'Full height'], ['partial', 'Partial height'], ['under', 'Under stair']], () => (prefs.wallUnder ? 'under' : prefs.wallPartial ? 'partial' : 'full'), (v) => { prefs.wallPartial = v === 'partial'; prefs.wallUnder = v === 'under'; savePrefs(); renderOptions(); });
      if (prefs.wallPartial && !prefs.wallUnder) {
        const hs = [30, 36, 42, 48];
        section('Height above floor').seg([...hs.map((n) => [String(n), formatInches(n)]), ['custom', hs.includes(prefs.partialH || 42) ? 'Custom…' : `Custom ${formatInches(prefs.partialH)}`]], () => (hs.includes(prefs.partialH || 42) ? String(prefs.partialH || 42) : 'custom'), (v) => {
          if (v === 'custom') { const a = prompt('Height above the floor', formatInches(prefs.partialH || 42)); const n = a == null ? null : parseLength(a); if (n > 0) prefs.partialH = n; }
          else prefs.partialH = +v;
          savePrefs(); renderOptions();
        });
      }
      // how heavy every wall's outline is drawn (on screen and in exports)
      section('Outline (all walls)').seg([['light', 'Light'], ['normal', 'Normal'], ['bold', 'Bold']], () => prefs.wallWeight || 'normal', (v) => { prefs.wallWeight = v; savePrefs(); exportReady = null; renderOptions(); requestRender(); });
    },
    summary: () => `${formatInches(prefs.wallThick)} · ${prefs.wallJust === 'right' ? 'Left face' : prefs.wallJust === 'left' ? 'Right face' : 'Centerline'}${prefs.wallUnder ? ' · under stair' : ''}${!prefs.wallUnder && prefs.wallPartial ? ` · partial ${formatInches(prefs.partialH || 42)}` : ''}`,
  },
  rect: {
    title: 'Rectangle',
    build(section) {
      section('Draw as').seg([['wall', 'Walls'], ['line', 'Lines']], () => prefs.rectKind, (v) => { prefs.rectKind = v; savePrefs(); renderOptions(); });
      if (prefs.rectKind === 'wall') section('Wall thickness').thicknessSeg(() => prefs.wallThick, (n) => { prefs.wallThick = n; savePrefs(); renderOptions(); });
      else section('Line weight').seg(weightItems, () => prefs.weight, (v) => { prefs.weight = v; savePrefs(); renderOptions(); });
    },
    summary: () => (prefs.rectKind === 'wall' ? `Walls · ${formatInches(prefs.wallThick)}` : `Lines · ${WEIGHT_NAMES[prefs.weight] || 'Medium'}`),
  },
  fill: {
    title: 'Fill',
    build(section) {
      // (with a fill picked, these change it; otherwise they're for the next one)
      section('Fill a').seg([['room', 'Room'], ['wall', 'Wall']], () => prefs.fillTarget, (v) => { prefs.fillTarget = v; savePrefs(); selection.clear(); renderOptions(); requestRender(); });
      section('Color').swatches(() => prefs.fillColor, (k) => { prefs.fillColor = k; savePrefs(); recolorFillSelection(k); renderOptions(); }, prefs.fillTarget, (src) => {
        // Match from a fill: its floor or texture and its direction too, for the next fill and any picked
        prefs.fillTexture = src.texture || 'none'; prefs.fillTexAngle = src.texAngle || 0; savePrefs();
        const picked = selectedElements().filter((e) => e.type === 'fill');
        if (picked.length) commit(doc.elements.map((e) => { if (!picked.some((p) => p.id === e.id)) return e; const n = { ...e, color: src.color ?? null }; if (src.texture) { n.texture = src.texture; n.texAngle = src.texAngle || 0; } else delete n.texture; return n; }));
        renderOptions(); requestRender();
      });
      if (prefs.fillTarget !== 'room') return;
      const pf = selectedElements().filter((e) => e.type === 'fill');
      const setFills = (patch) => commit(doc.elements.map((e) => (pf.some((f) => f.id === e.id) ? { ...e, ...patch(e) } : e)));
      section('Floor').seg([['none', 'Plain'], ...Object.entries(TEXTURES)], () => (pf.length ? pf[0].texture || 'none' : prefs.fillTexture), (v) => {
        prefs.fillTexture = v; savePrefs();
        // (going back to Plain on a texture-only fill gives it the current colour, so it doesn't vanish)
        if (pf.length) setFills((e) => (v === 'none' ? { texture: undefined, color: e.color || (palEntry(prefs.fillColor) || PALETTE[0]).room || PALETTE[0].room } : { texture: v, texAngle: e.texAngle ?? prefs.fillTexAngle }));
        renderOptions(); requestRender();
      });
      const angNow = pf.length ? pf[0].texAngle || 0 : prefs.fillTexAngle || 0;
      const turn = (to) => {
        const n = ((Math.round(to) % 180) + 180) % 180; // a floor pattern repeats every half turn
        prefs.fillTexAngle = n; savePrefs();
        if (pf.length) setFills(() => ({ texAngle: n }));
        renderOptions(); requestRender();
      };
      const dir = section('Boards / rows run at');
      dir.button('⟲', () => turn(angNow - 15));
      dir.button(`${Math.round(angNow)}°…`, () => {
        const t = prompt('Direction of the boards / tile rows, in degrees (0 = across the page)', String(Math.round(angNow)));
        const n = t == null ? NaN : parseFloat(t);
        if (isFinite(n)) turn(n);
      });
      dir.button('⟳', () => turn(angNow + 15));
    },
    summary: () => {
      const pf = selectedElements().filter((e) => e.type === 'fill');
      const tex = pf.length ? pf[0].texture : prefs.fillTexture !== 'none' && prefs.fillTexture;
      const ang = pf.length ? pf[0].texAngle || 0 : prefs.fillTexAngle || 0;
      return `${prefs.fillTarget === 'wall' ? 'Wall' : 'Room'}${prefs.fillTarget === 'room' && tex ? ` · ${TEXTURES[tex] || tex} ${Math.round(ang)}°` : ''}`;
    },
    color: () => { const p = palEntry(prefs.fillColor); return p && (prefs.fillTarget === 'wall' ? p.wall : p.preview); },
  },
};
TOOL_POPS.export = {
  title: 'Sheet setup',
  build(section) {
    const E = prefs.export, S = curSheet();
    const set = (k) => (v) => { E[k] = v; savePrefs(); exportReady = null; renderOptions(); requestRender(); };
    const setS = (k) => (v) => { setSheet({ [k]: v }); renderOptions(); requestRender(); };
    if (doc.floors.length > 1) section(`Floor shown (sheet ${S.number || ''})`).seg([['', 'The one being drawn'], ...doc.floors.map((f) => [f.id, f.name])], () => S.floor || '', (v) => { setSheet({ floor: v || null }); renderOptions(); });
    if (doc.elements.some((e) => e.type === 'roof') && !sheetFloor(S).roof) section(`Roof (sheet ${S.number || ''})`).seg([['outline', 'Overhang dashed'], ['full', 'Roof plan'], ['none', 'None']], () => S.roofView || 'outline', (v) => { setSheet({ roofView: v }); renderOptions(); requestRender(); });
    section(`Paper (sheet ${S.number || ''})`).seg(Object.entries(PAPERS).map(([k, p]) => [k, p.name]), () => S.paper, setS('paper'));
    section('Orientation').seg([['landscape', 'Landscape'], ['portrait', 'Portrait']], () => S.orient, setS('orient'));
    section(viewsOnly(S) ? 'Notes & line weights sized as at' : 'Scale').seg([['1/8', '⅛"'], ['3/16', '³⁄₁₆"'], ['1/4', '¼"'], ['3/8', '⅜"'], ['1/2', '½"'], ['fit', 'Fit']], () => S.scale, (v) => { setS('scale')(v); showWholePage(); });
    section('Look (all sheets)').seg([['white', 'White'], ['panel', 'Blue on white'], ['blueprint', 'Blueprint']], () => E.style, set('style'));
    section('Lines').seg([['light', 'Light'], ['normal', 'Normal'], ['bold', 'Bold']], () => E.lines || 'normal', set('lines'));
    const show = section('Show');
    for (const [k, text] of [['grid', 'Grid'], ['title', 'Title block']]) { const b = show.button(text, () => set(k)(!E[k])); if (E[k]) b.classList.add('on'); }
    if (E.title) {
      // the sheet's title, in one or two lines, as typed
      const ts = section(`Title (sheet ${S.number || ''})`);
      ts.field('Title, first line', S.title, (v) => { setSheet({ title: v }); renderOptions(); requestRender(); });
      ts.field('Second line (optional)', S.title2, (v) => { setSheet({ title2: v }); renderOptions(); requestRender(); });
    }
    if (E.title) {
      // issue date, then up to four revision dates, as typed (in the box above the sheet number)
      const ds = [...(S.dates || [])];
      const sec = section(`Issue & revision dates (sheet ${S.number || ''})`);
      for (let k = 0; k < 5; k++) {
        if (k > ds.length) break; // (one empty box at a time)
        sec.field(k === 0 ? 'Issued, e.g. 12/2/26' : `Revision ${k}`, ds[k], (v) => {
          const next = [...ds]; next[k] = v;
          while (next.length && !next[next.length - 1]) next.pop();
          setSheet({ dates: next }); renderOptions(); requestRender();
        });
      }
    }
    if (E.title) section('Title size').seg([['0.18', 'A'], ['0.24', 'A+'], ['0.32', 'A++'], ['0.42', 'A+++']], () => String(E.titleH || 0.24), (v) => set('titleH')(+v));
    {
      // north: turns in 15° steps, or to an exact angle; saved with the drawing
      const turnNorth = (deg) => { doc.north = ((((doc.north || 0) + deg) % 360) + 360) % 360; scheduleSave(); exportReady = null; renderOptions(); requestRender(); };
      const n = section('North (names the elevations)');
      n.button('⟲', () => turnNorth(-15));
      n.button(`${Math.round(doc.north || 0)}°…`, () => {
        const t = prompt('North arrow angle, in degrees clockwise from straight up', String(Math.round(doc.north || 0)));
        const v = t == null ? NaN : parseFloat(t);
        if (isFinite(v)) turnNorth(v - (doc.north || 0));
      });
      n.button('⟳', () => turnNorth(15));
    }
  },
  summary: () => { const S = curSheet(); return `${PAPERS[S.paper].name} ${S.orient === 'portrait' ? 'portrait' : 'landscape'} · ${S.scale === 'fit' ? 'fit' : SCALES[S.scale].label.split(' =')[0]}`; },
};
// The way the building is longest, of the two directions its elevations look (a direction in the
// plan): where a gable's ridge usually runs.
function longWay(sel) {
  const plan = planOf(sel), d = sel.d, u = [d[1], -d[0]];
  const pts = plan ? plan.elements.filter((x) => x.type === 'wall').flatMap((w) => idealCenter(w)) : [];
  const ext = (a) => { const v = pts.map((q) => q[0] * a[0] + q[1] * a[1]); return v.length ? Math.max(...v) - Math.min(...v) : 0; };
  return ext(u) >= ext(d) ? u : [d[0], d[1]];
}
// Roof, trim and walls: shared by the elevations of one plan in this drawing.
function elevSet() {
  const sel = selectedElements().find((x) => x.type === 'elev');
  return sel ? doc.elements.filter((x) => x.type === 'elev' && (x.planId || null) === (sel.planId || null)) : [];
}
// (whether an elevation's plan has roofs drawn: then its elevations show those, and the made-up
// roof here — its form, pitch, overhang and fascia — would do nothing, so it isn't offered)
function planHasRoofs(e) {
  const plan = e && planOf(e);
  if (!plan) return false;
  const has = (els) => (els || []).some((x) => x.type === 'roof' && x.pts && x.pts.length >= 3);
  return has(plan.elements) || Object.values(plan.floorEls || {}).some(has);
}
const lookSel = () => selectedElements().find((x) => x.type === 'elev');
TOOL_POPS.elevlook = {
  get title() { return planHasRoofs(lookSel()) ? 'Trim & walls' : 'Roof, trim & walls'; },
  build(section) {
    const set = elevSet();
    if (!set.length) return;
    const sel = lookSel();
    const look = { ...DEFAULT_LOOK, ...(sel.look || {}) };
    const roofed = planHasRoofs(sel);
    const apply = (patch) => {
      const ids = new Set(set.map((x) => x.id));
      const next = { ...look, ...patch };
      commit(doc.elements.map((x) => (ids.has(x.id) ? { ...x, look: next } : x)));
      renderOptions();
    };
    // the set's four sides by name, for the roof's direction
    const sides = set.map((x) => ({ name: (elevView(x).title || '').split(' ')[0], d: x.d })).filter((x) => x.name);
    const near = (a, b) => a && b && Math.abs(a[0] * b[0] + a[1] * b[1]) > 0.99;
    if (!roofed) section('Roof').seg([['flat', 'Flat'], ['shed', 'Shed'], ['gable', 'Gable']], () => look.roof, (v) => apply({ roof: v, ridge: look.ridge || (v === 'flat' ? null : longWay(sel)) }));
    if (!roofed && look.roof === 'gable') {
      const pairs = [];
      for (const sd of sides) if (!pairs.some((q) => near(q.d, sd.d))) pairs.push({ ...sd, other: (sides.find((o) => o !== sd && near(o.d, sd.d)) || {}).name });
      section('Ridge runs').seg(pairs.map((q, i) => [String(i), `${q.name}${q.other ? `–${q.other}` : ''}`]), () => String(pairs.findIndex((q) => near(q.d, look.ridge))), (v) => apply({ ridge: pairs[+v].d }));
    }
    if (!roofed && look.roof === 'shed') {
      section('Rises toward').seg(sides.map((q, i) => [String(i), q.name]), () => String(sides.findIndex((q) => look.ridge && q.d[0] * look.ridge[0] + q.d[1] * look.ridge[1] > 0.99)), (v) => apply({ ridge: sides[+v].d }));
    }
    if (!roofed && look.roof !== 'flat') section('Pitch').seg([1, 2, 3, 4, 6, 8, 12].map((n) => [String(n), `${n}:12`]), () => String(look.pitch), (v) => apply({ pitch: +v }));
    if (!roofed) section('Overhang').seg([0, 6, 12, 18, 24].map((n) => [String(n), n ? formatInches(n) : 'None']), () => String(look.overhang), (v) => apply({ overhang: +v }));
    if (!roofed) section('Fascia').seg([0, 6, 8, 10, 12].map((n) => [String(n), n ? formatInches(n) : 'None']), () => String(look.fascia), (v) => apply({ fascia: +v }));
    section('Trim round doors & windows').seg([0, 2.5, 3.5, 5.5].map((n) => [String(n), n ? formatInches(n) : 'None']), () => String(look.casing), (v) => apply({ casing: +v }));
    section('Window sills').seg([['no', 'None'], ['yes', 'Sills']], () => (look.sill ? 'yes' : 'no'), (v) => apply({ sill: v === 'yes' }));
    section('Door sills').seg([['no', 'None'], ['yes', 'Sills']], () => (look.doorSill ? 'yes' : 'no'), (v) => apply({ doorSill: v === 'yes' }));
    section('Walls').seg([['none', 'Plain'], ['lap', 'Lap siding'], ['batten', 'Board & batten'], ['metal', 'Metal siding'], ['stucco', 'Stucco'], ['brick', 'Brick']], () => look.walls, (v) => apply({ walls: v }));
  },
  summary: () => TOOL_POPS.elevlook.title,
};
let toolPopFor = null;
function openToolPop(t) {
  if (!TOOL_POPS[t]) return;
  toolPopFor = t;
  buildToolPop();
  // beside the tool's button, kept on screen
  const btn = document.querySelector(`.tool[data-tool="${t}"]`);
  const ph = toolPop.offsetHeight;
  if (btn) {
    const tb = btn.getBoundingClientRect();
    toolPop.style.left = `${tb.right + 10}px`;
    toolPop.style.top = `${Math.max(8, Math.min(window.innerHeight - ph - 8, tb.top - 8))}px`;
  } else {
    // (no tool button, as for Export: under the top bar)
    const ob = $('#options').getBoundingClientRect();
    toolPop.style.left = `${ob.left + 12}px`;
    toolPop.style.top = `${Math.max(8, Math.min(window.innerHeight - ph - 8, ob.bottom + 6))}px`;
  }
}
function buildToolPop() {
  const def = TOOL_POPS[toolPopFor];
  if (!def) return;
  toolPop.innerHTML = '';
  const h = document.createElement('h3'); h.textContent = def.title; toolPop.append(h);
  def.build((name) => {
    const lab = document.createElement('label'); lab.textContent = name;
    const row = document.createElement('div'); row.className = 'pop-row';
    lab.append(row); toolPop.append(lab);
    return makeOptionHelpers(row);
  });
  const done = document.createElement('button'); done.className = 'btn primary done'; done.textContent = 'Done';
  done.addEventListener('click', closeToolPop); toolPop.append(done);
  toolPop.hidden = false;
  // it may have grown (more colors, another row): keep its bottom on screen; past that it scrolls
  const r = toolPop.getBoundingClientRect();
  if (r.bottom > window.innerHeight - 8) toolPop.style.top = `${Math.max(8, window.innerHeight - 8 - r.height)}px`;
}
// The top bar's button showing a tool's settings in brief; tapping it reopens the pop-up.
function toolPopButton(t, box) {
  const def = TOOL_POPS[t];
  const b = document.createElement('button'); b.className = 'btn pop-summary';
  const c = def.color && def.color();
  if (c) { const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = c; b.append(dot); }
  b.append(`${def.summary()} ▾`);
  b.addEventListener('click', () => openToolPop(t));
  box.append(b);
}
function closeToolPop() { toolPop.hidden = true; toolPopFor = null; }
toolPop.addEventListener('pointerdown', (e) => e.stopPropagation());
// anywhere else (the drawing included: the stroke still starts) closes it
document.addEventListener('pointerdown', (e) => { if (!toolPop.hidden && !e.target.closest('.tool, .popover, .modal')) closeToolPop(); }, true);

function bindSeg(el, get, set) {
  const sync = () => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(get()) === b.dataset.v));
  el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { set(b.dataset.v); sync(); }));
  sync();
  return sync;
}
document.querySelectorAll('.seg[data-pref]').forEach((el) => {
  const k = el.dataset.pref;
  bindSeg(el, () => prefs[k], (v) => { prefs[k] = v; savePrefs(); requestRender(); });
});

// Line and Wall tools: draw Straight, Curve, a Rectangle (dragged corner to corner), or (lines) a Circle or an Oval
function drawKindSeg(seg, kind) {
  const items = [['straight', 'Straight'], ['curve', 'Curve'], ['rect', 'Rectangle']];
  if (kind === 'line') items.push(['circle', 'Circle'], ['oval', 'Oval']);
  seg(items, () => (prefs.tool === 'rect' || prefs.tool === 'circle' || prefs.tool === 'oval' ? prefs.tool : prefs.lineKind), (v) => {
    if (v === 'rect') { prefs.rectKind = kind; savePrefs(); setTool('rect'); return; }
    if (v === 'circle' || v === 'oval') { setTool(v); return; }
    prefs.lineKind = v; savePrefs();
    if (prefs.tool === 'rect' || prefs.tool === 'circle' || prefs.tool === 'oval') setTool(kind); else renderOptions();
  });
}
function renderOptions() { renderOptionsBar(); holdDrawingStill(); renderFloatBar(); if (!toolPop.hidden) buildToolPop(); }

// ---------- export (Stage 4) ----------
let exportC = null;        // centre of the page window in the drawing (null = centred on the drawing)
let exportReady = null;    // a prepared file waiting for the Save / Print now tap
let exportPrev = null;     // tool and view to go back to
// The whole sheet, in the drawing's units.
function sheetRect(L) {
  return { x0: L.frame.x0 - L.win.x * L.R, y0: L.frame.y0 - L.win.y * L.R, w: L.pw * L.R, h: L.ph * L.R };
}
// ---------- sheets ----------
// A drawing's print sheets: page frames placed on its canvas, each with its own number, title,
// paper, orientation, scale and position (c: centre of its drawing window; none: centred on the
// drawing). Style, line weights, grid and title block are shared by all of them.
let curSheetId = null;
function sheetsOf() {
  if (!doc.sheets || !doc.sheets.length) {
    const E = prefs.export;
    const s0 = { id: uid(), number: 'A-101', title: doc.sheetTitle || doc.name || '', paper: E.paper, orient: E.orient, scale: E.scale === 'fit' ? '1/8' : E.scale, mode: 'views', views: [] };
    doc.sheets = [s0];
    s0.c = sheetSpot(s0);
  }
  return doc.sheets;
}
function curSheet() {
  const ss = sheetsOf();
  let s = ss.find((x) => x.id === curSheetId);
  if (!s) { s = ss[0]; curSheetId = s.id; }
  return s;
}
function setSheet(patch, s = curSheet()) {
  doc.sheets = sheetsOf().map((x) => (x.id === s.id ? { ...x, ...patch } : x));
  scheduleSave(); exportReady = null;
}
// ---------- views ----------
// A view: another area of the drawing (src, in drawing inches) shown on the sheet at its own scale,
// in a box whose top-left is at x, y (paper inches). The drawing itself stays full size.
const curView = () => (curSheet().views || []).find((v) => v.id === curViewId) || null;
function setView(id, patch) {
  const S = sheetsOf().find((x) => (x.views || []).some((v) => v.id === id)) || curSheet();
  setSheet({ views: (S.views || []).map((v) => (v.id === id ? { ...v, ...patch } : v)) }, S);
}
// A view's detail number: its own, or its place among the sheet's views
function numberedViews(S) { return (S.views || []).map((v, i) => ({ ...v, num: v.num || String(i + 1) })); }
// Views called out somewhere: a detail whose bubble shows on a drawing at a smaller scale (a sheet's
// window or another view). Only these get the numbered circle by their title; a floor plan or an
// elevation, called out nowhere, doesn't.
function calledOutIds() {
  const ss = sheetsOf(), hosts = [], out = new Set();
  for (const S of ss) {
    if (!viewsOnly(S)) { const L = exportLayout(S); hosts.push({ id: null, R: L.R, r: L.frame }); }
    for (const v of S.views || []) hosts.push({ id: v.id, R: viewBox(v).R, r: v.src });
  }
  for (const S of ss) for (const v of S.views || []) {
    if (v.bubble === false) continue;
    const R = viewBox(v).R, a = v.src;
    if (hosts.some((h) => h.id !== v.id && R < h.R && a.x0 < h.r.x1 && a.x1 > h.r.x0 && a.y0 < h.r.y1 && a.y1 > h.r.y0)) out.add(v.id);
  }
  return out;
}
// a sheet's views as their titles draw: numbered, and circled if called out
function titledViews(S) { const co = calledOutIds(); return numberedViews(S).map((v) => ({ ...v, circle: co.has(v.id) })); }
// every view's bubble, for the plan on whichever sheet shows its area
function sheetCallouts() {
  return sheetsOf().flatMap((S) => numberedViews(S).filter((v) => v.bubble !== false).map((v) => ({ id: v.id, src: v.src, num: v.num, sheetNo: S.number, tagd: v.tagd, R: viewBox(v).R })));
}
// A sheet of views only: no window onto the drawing; every drawing on it (the plan too) is a view.
// It sits off to the side of the drawing.
const viewsOnly = (S) => S.mode === 'views';
// a place for a sheet of views: in a row below the drawing, after the others there
function sheetSpot(S) {
  const b = drawingBounds(doc.elements) || { x0: 0, y0: 0, x1: 0, y1: 0 };
  const L = pageLayout({ ...prefs.export, paper: S.paper, orient: S.orient, scale: S.scale === 'fit' ? '1/8' : S.scale, c: [0, 0] }, null);
  let x = b.x0;
  for (const o of sheetsOf()) if (o.id !== S.id && viewsOnly(o)) { const r = sheetRect(exportLayout(o)); x = Math.max(x, r.x0 + r.w + 48); }
  const top = b.y1 + 240;
  return [x + (L.win.x + L.win.w / 2) * L.R, top + (L.win.y + L.win.h / 2) * L.R];
}
// Turns a sheet's window onto the drawing into a view at the same scale and in the same place on the
// paper, so it prints as before; the sheet then holds views only and moves off the drawing.
function sheetToViews(S = curSheet()) {
  if (S.scale === 'fit' || !VIEW_SCALES.some(([k]) => k === S.scale)) { toast('Pick a scale for this sheet first (in Sheet setup), then try again'); return; }
  const L = exportLayout(S), f = L.frame;
  const v = { id: uid(), scale: S.scale, src: { x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1 }, x: L.win.x, y: L.win.y, bubble: false };
  // (numbered first; the details already on it count on from there)
  const views = [{ ...v, num: '1' }, ...(S.views || []).map((x, i) => ({ ...x, num: x.num || String(i + 2) }))];
  setSheet({ mode: 'views', views }, S);
  setSheet({ c: sheetSpot(sheetsOf().find((x) => x.id === S.id)) }, sheetsOf().find((x) => x.id === S.id));
  curViewId = v.id; renderOptions(); showWholePage();
  toast('The plan is now view 1 on this sheet, and the sheet has moved below the drawing. Use New area… to fit the view to just the plan, and Title… to name it.', 7000);
}
// A view's box on the sheet, in the drawing's units (where the sheet lies over the drawing)
function viewRectOnSheet(v, L = exportLayout()) {
  const b = viewBox(v), sh = sheetRect(L);
  return { x0: sh.x0 + b.x * L.R, y0: sh.y0 + b.y * L.R, x1: sh.x0 + (b.x + b.w) * L.R, y1: sh.y0 + (b.y + b.h) * L.R };
}
// a box on the paper (x, y, w, h in paper inches), where it lies on the sheet over the drawing
function paperRectOnSheet(b, L = exportLayout()) {
  const sh = sheetRect(L);
  return { x0: sh.x0 + b.x * L.R, y0: sh.y0 + b.y * L.R, x1: sh.x0 + (b.x + b.w) * L.R, y1: sh.y0 + (b.y + b.h) * L.R };
}
const inRect = (p, r) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
// keeps a view's box inside the drawing window (as far as it fits)
function clampView(v, L = exportLayout()) {
  const b = viewBox(v), W0 = L.win, th = v.title && !v.tdx && !v.tdy ? VIEW_TITLE_H : 0; // (its title goes under it, unless moved)
  return { ...v, x: Math.max(W0.x, Math.min(W0.x + W0.w - b.w, v.x)), y: Math.max(W0.y, Math.min(W0.y + W0.h - b.h - th, v.y)) };
}
function addView(src) {
  const S = curSheet(), L = exportLayout();
  const nums = numberedViews(S).map((v) => parseInt(v.num, 10)).filter((n) => n > 0);
  let v0 = { id: uid(), scale: prefs.viewScale || '1', src, x: 0, y: 0, num: String(Math.max(0, ...nums) + 1) };
  // (a smaller scale, if the area is too big for the window at the last one used)
  const fits = (v) => { const b = viewBox(v); return b.w <= L.win.w && b.h <= L.win.h; };
  if (!fits(v0)) {
    const smaller = VIEW_SCALES.map(([k]) => k).filter((k) => SCALES[k].R > viewBox(v0).R).reverse().find((k) => fits({ ...v0, scale: k }));
    if (smaller) { v0 = { ...v0, scale: smaller }; toast(`Shown at ${SCALES[smaller].label} so it fits the sheet`); }
  }
  // a view only helps at a larger scale than the sheet's own: at the same scale or smaller, an area
  // the sheet already shows would just appear twice
  const f = L.frame, inside = src.x0 < f.x1 && src.x1 > f.x0 && src.y0 < f.y1 && src.y1 > f.y0;
  if (!viewsOnly(S) && viewBox(v0).R >= L.R && inside) {
    toast(`That area is already on this sheet at ${S.scale === 'fit' ? 'its scale' : SCALES[S.scale].label}. A view is for showing part of the drawing larger, like a detail: draw a smaller box around just that part.`, 6000);
    return false;
  }
  const b = viewBox(v0);
  const v = clampView({ ...v0, x: L.win.x + L.win.w - b.w - 0.25, y: L.win.y + 0.25 }, L); // (top right of the window, to start)
  setSheet({ views: [...(S.views || []), v] });
  curViewId = v.id;
  return true;
}
// On screen: each view's box on the sheet, drawn at its scale as it will print, and the area of the
// drawing it shows outlined where it lies.
function drawSheetViews(L, els) {
  const S = curSheet(), v0 = doc.view;
  const white = prefs.export.style === 'white', saved = white ? { ...COLORS } : null;
  for (const v of S.views || []) {
    const b = viewBox(v), r = viewRectOnSheet(v, L), on = v.id === curViewId;
    if (white) Object.assign(COLORS, WHITE);
    ctx.save();
    ctx.beginPath(); ctx.rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    ctx.fillStyle = COLORS.bg; ctx.fill(); ctx.clip();
    ctx.translate(r.x0, r.y0); ctx.scale(L.R / b.R, L.R / b.R); ctx.translate(-v.src.x0, -v.src.y0);
    drawElements(ctx, v.northArrow ? withoutNorth(els) : els, { scale: 96 / (lineFactor(b.R, prefs.export.lines) * b.R), style: prefs.style, joints: prefs.joints, overshootPx: prefs.feel.overshootPx,
      hideSpots: prefs.showSpots === false, hideContours: prefs.showContours === false, hideSlopes: prefs.showSlopes === false, annoScale: 2 * (L.R / b.R), roofView: sheetRoofView(S), wallWeight: prefs.wallWeight, live: true });
    ctx.restore();
    if (white) Object.assign(COLORS, saved);
    // its box (on screen only) and the area it shows, labelled with its scale
    ctx.save();
    ctx.setLineDash([6 / v0.scale, 4 / v0.scale]); ctx.lineWidth = (on ? 2 : 1.2) / v0.scale; ctx.strokeStyle = on ? COLORS.select : 'rgba(255,209,102,0.6)';
    ctx.strokeRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    ctx.strokeRect(v.src.x0, v.src.y0, v.src.x1 - v.src.x0, v.src.y1 - v.src.y0);
    ctx.setLineDash([]);
    ctx.translate(v.src.x0 + 6 / v0.scale, v.src.y0 - 6 / v0.scale); ctx.scale(1 / v0.scale, 1 / v0.scale);
    ctx.font = '600 13px -apple-system, Helvetica, sans-serif'; ctx.fillStyle = on ? COLORS.select : 'rgba(255,209,102,0.85)';
    ctx.fillText(`View · ${SCALES[v.scale].label}`, 0, 0);
    ctx.restore();
  }
  // a view's area being drawn
  if (drag && drag.kind === 'viewPick') {
    const a = drag.start, c = drag.cur;
    ctx.save(); ctx.setLineDash([6 / v0.scale, 4 / v0.scale]); ctx.lineWidth = 2 / v0.scale; ctx.strokeStyle = COLORS.select;
    ctx.strokeRect(Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.abs(c[0] - a[0]), Math.abs(c[1] - a[1]));
    ctx.restore();
  }
}
// The scale a scale bar shows: the sheet it sits on (or, on none, the sheet being set up).
let inScaleHook = false; // (working out a sheet's layout measures the drawing, scale bars included)
scaleHook.at = (p) => {
  if (!doc || inScaleHook) return null;
  inScaleHook = true;
  try { return sheetScaleAt(p); } finally { inScaleHook = false; }
};
function sheetScaleAt(p) {
  const ss = sheetsOf();
  // in an area a view shows: that view's scale (the smallest such area: a detail inside the plan's)
  let best = null, ba = Infinity;
  for (const x of ss) for (const v of x.views || []) {
    const a = (v.src.x1 - v.src.x0) * (v.src.y1 - v.src.y0);
    if (p[0] >= v.src.x0 && p[0] <= v.src.x1 && p[1] >= v.src.y0 && p[1] <= v.src.y1 && a < ba) { best = v; ba = a; }
  }
  if (best) return { R: viewBox(best).R, label: SCALES[best.scale].label.toUpperCase() };
  const s = ss.find((x) => { if (viewsOnly(x)) return false; const f = exportLayout(x).frame; return p[0] >= f.x0 && p[0] <= f.x1 && p[1] >= f.y0 && p[1] <= f.y1; }) || curSheet();
  const L = exportLayout(s);
  return { R: L.R, label: s.scale === 'fit' ? 'NOT TO SCALE' : SCALES[s.scale].label.toUpperCase() };
}
// What a sheet prints: its floor's drawing (or the floor being worked on), with the elevations.
function sheetElements(s) {
  if (!s.floor || s.floor === doc.curFloor || !doc.floorEls[s.floor]) return doc.elements;
  return [...doc.floorEls[s.floor], ...doc.elements.filter(isGlobal)];
}
function exportLayout(s = curSheet()) {
  return pageLayout({ ...prefs.export, paper: s.paper, orient: s.orient, scale: sheetScale(s), c: s.c }, drawingBounds(doc.elements));
}
// What goes in a sheet's title block.
// (a sheet of views has no fitted window: its scale only sets its line weights and text sizes)
const sheetScale = (s) => (viewsOnly(s) && s.scale === 'fit' ? '1/8' : s.scale);
const sheetDecor = (s) => ({ ...prefs.export, paper: s.paper, orient: s.orient, scale: sheetScale(s), roofView: sheetRoofView(s), name: doc.name, title_text: s.title || (s.title2 ? '' : doc.name), title2: s.title2 || '', sheetNo: s.number, dates: (s.dates || []).filter(Boolean).length ? s.dates : null, views: titledViews(s), callouts: sheetCallouts(), noMain: viewsOnly(s), north: northOf(doc) });
// A new sheet like the current one, placed just to its right.
function addSheet() {
  const s = curSheet(), L = exportLayout(s), w = sheetRect(L).w + 24; // the next sheet, 2' along
  const ss = sheetsOf();
  const num = (() => { const m = /^(.*?)(\d+)$/.exec(s.number || ''); return m ? `${m[1]}${+m[2] + 1}` : `A-${100 + ss.length + 1}`; })();
  const n0 = { ...s, id: uid(), number: num, title: '', title2: '', dates: [], views: [], mode: 'views', scale: s.scale === 'fit' ? '1/8' : s.scale };
  void w; const n = { ...n0, c: sheetSpot(n0) };
  doc.sheets = [...ss, n]; curSheetId = n.id; scheduleSave(); exportReady = null;
  renderOptions(); showWholePage();
}
// Zooms so the whole page window is in view.
function showWholePage() {
  const L = exportLayout(), m = RULER + 40;
  const x0 = L.frame.x0 - L.win.x * L.R, y0 = L.frame.y0 - L.win.y * L.R, w = L.pw * L.R, h = L.ph * L.R; // whole sheet
  const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min((W - 2 * m) / w, (H - 2 * m - 16) / h)));
  doc.view = { scale: s, ox: W / 2 - (x0 + w / 2) * s, oy: H / 2 + 8 - (y0 + h / 2) * s };
  requestRender();
}
function enterExport() {
  if (prefs.tool === 'export') { exitExport(); return; }
  exportPrev = { tool: prefs.tool, view: { ...doc.view } };
  exportReady = null;
  setTool('export');
  // fit the sheet once the (taller) Export bar has settled
  requestAnimationFrame(() => { resize(); showWholePage(); });
}
function exitExport() {
  const prev = exportPrev || { tool: 'select' };
  exportPrev = null; exportReady = null;
  if (prev.view) doc.view = prev.view;
  setTool(prev.tool === 'export' ? 'select' : prev.tool);
}
// kind: 'pdf' | 'png' | 'print' for the current sheet, or 'pdfall' for every sheet in one PDF.
async function prepareExport(kind) {
  toast('Preparing…');
  await new Promise((r) => setTimeout(r, 30)); // let the message show before the heavy work
  try {
    const optsFor = (s) => ({ ...prefs.export, paper: s.paper, orient: s.orient, scale: s.scale, c: s.c, ...sheetDecor(s), spacing: doc.grid.spacing,
      draw: { style: prefs.style, joints: prefs.joints, overshootPx: prefs.feel.overshootPx, wallWeight: prefs.wallWeight, hideSpots: prefs.showSpots === false, hideContours: prefs.showContours === false, hideSlopes: prefs.showSlopes === false } });
    const bounds = drawingBounds(doc.elements);
    const S = curSheet();
    const base = `${(doc.name || 'Sketch').replace(/[^\w\- ]+/g, '').trim() || 'Sketch'}${kind === 'pdfall' ? '' : ` ${(S.number || '').replace(/[^\w\-]+/g, '')}`}`.trim();
    let blob, L, dpi;
    if (kind === 'pdfall') {
      const pages = [];
      for (const s of sheetsOf()) {
        const r = renderPage(sheetElements(s), optsFor(s), bounds);
        pages.push(await pdfPage(r.canvas, r.layout.pw, r.layout.ph));
        L = r.layout; dpi = r.dpi;
        r.canvas.width = r.canvas.height = 0; // free the memory before the next page
      }
      blob = makePdfPages(pages);
      kind = 'pdf';
    } else {
      const r = renderPage(sheetElements(S), optsFor(S), bounds);
      L = r.layout; dpi = r.dpi;
      const pc = r.canvas;
      if (kind === 'pdf') blob = await makePdf(pc, L.pw, L.ph);
      else blob = await new Promise((res) => pc.toBlob(res, 'image/png'));
      pc.width = pc.height = 0; // free the memory
    }
    if (exportReady && exportReady.url) URL.revokeObjectURL(exportReady.url);
    const url = URL.createObjectURL(blob);
    if (kind === 'print') {
      let sheet = $('#print-sheet');
      if (!sheet) { sheet = document.createElement('div'); sheet.id = 'print-sheet'; document.body.append(sheet); }
      sheet.innerHTML = `<style>@page { size: ${L.pw}in ${L.ph}in; margin: 0; } @media print { #print-sheet img { width: ${L.pw}in; height: ${L.ph}in; } }</style><img alt="">`;
      await new Promise((r) => { const im = sheet.querySelector('img'); im.onload = r; im.onerror = r; im.src = url; });
      exportReady = { kind, url };
    } else {
      exportReady = { kind, url, file: new File([blob], `${base}.${kind}`, { type: blob.type }) };
    }
    log(`export ${kind} ${L.pw}x${L.ph}in at ${dpi}dpi, ${Math.round(blob.size / 1024)}KB`);
    toast(kind === 'print' ? 'Ready to print' : `${exportReady.file.name} is ready`);
  } catch (err) {
    log(`export failed: ${err && err.message}`);
    toast('Sorry, that page was too big to prepare. Try a smaller paper size.');
  }
  renderOptions();
}
$('#btn-export').addEventListener('click', enterExport);

// ---------- floating selection actions ----------
// Shown next to the selection (Select tool): Select more, and, for two walls/lines,
// Intersect and Corner. (Clean up joints, for older drawings, is in the Select bar.)
const floatBar = $('#float-bar');
function renderFloatBar() {
  floatBar.innerHTML = '';
  const sel = prefs.tool === 'select' ? selectedElements() : [];
  const lw = sel.filter((e) => e.type === 'wall' || e.type === 'line');
  if (!sel.length || sel.every((e) => e.type === 'area')) { floatBar.hidden = true; return; }
  const add = (text, fn, on) => {
    const b = document.createElement('button'); b.className = `btn${on ? ' on' : ''}`; b.textContent = text;
    b.addEventListener('click', (ev) => { ev.stopPropagation(); fn(); });
    floatBar.append(b);
  };
  add(selectMore ? '✓ Selecting more' : '+ Select more', () => { selectMore = !selectMore; renderOptions(); }, selectMore);
  if (sel.length === 1 && sel[0].type === 'line' && !isClosed(sel[0].pts)) add('Break…', () => { selectMore = false; breakPick = { one: sel[0].id }; renderOptions(); toast('Tap where to break it: at a crossing line or wall it snaps there', 4000); });
  if (sel.length === 2 && lw.length === 2 && lw.every((e) => !isClosed(e.pts))) {
    add('Intersect', () => { selectMore = false; intersectSelection(false); });
    add('Corner: square', () => { selectMore = false; intersectSelection(true); });
    if (lw[0].type === lw[1].type) add('Corner: radius…', () => { selectMore = false; radiusSelection(); });
    if (lw.every((e) => e.type === 'wall') && joinWalls(doc.elements, lw[0].id, lw[1].id)) add('Join', () => {
      selectMore = false;
      const j = joinWalls(doc.elements, lw[0].id, lw[1].id);
      if (!j) return;
      selection.delete(lw[1].id); commit(j); renderOptions(); requestRender(); toast('Joined into one wall');
    });
    if (lw.every((e) => e.type === 'wall')) add('Align…', () => { selectMore = false; alignPick = { ids: [lw[0].id, lw[1].id] }; toast('Tap the face to line up with: the other wall slides over to it', 4000); });
    if (lw[0].type === 'line' && lw[1].type === 'line') {
      const X = linesCross(lw[0], lw[1]);
      if (X) add('Break line', () => { selectMore = false; breakPick = { ids: [lw[0].id, lw[1].id], X }; toast('Tap the line to break where they cross', 4000); });
    }
  }
  floatBar.hidden = false;
  placeFloatBar();
}
// Below the selection (the rotate handle sits above it), kept inside the drawing area.
function placeFloatBar() {
  if (floatBar.hidden) return;
  const busy = drag && drag.kind !== 'marquee';
  floatBar.style.visibility = busy ? 'hidden' : 'visible';
  const sel = prefs.tool === 'select' ? selectedElements() : [];
  const byId = byIdMap();
  const b = unionBounds(sel.map((e) => elementBounds(e, byId)).filter(Boolean));
  if (!b) { floatBar.hidden = true; return; }
  const v = doc.view, w = floatBar.offsetWidth, h = floatBar.offsetHeight;
  const cx = ((b.x0 + b.x1) / 2) * v.scale + v.ox;
  let y = b.y1 * v.scale + v.oy + 18;
  if (y + h > H - 36) y = b.y0 * v.scale + v.oy - 34 - 26 - h; // no room below: go above the rotate handle
  y = Math.max(RULER + 6, Math.min(H - RULER - h - 6, y));
  const x = Math.max(RULER + 6, Math.min(W - RULER - w - 6, cx - w / 2));
  floatBar.style.left = `${x}px`; floatBar.style.top = `${y}px`;
}
floatBar.addEventListener('pointerdown', (e) => e.stopPropagation());
// Buttons, switches and swatches for a tool's settings, added to box (the top bar or a pop-up).
const arrowsItems = [['none', 'None'], ['start', '← Start'], ['end', 'End →'], ['both', '↔ Both']];
const dashItems = [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['center', 'Center']];
function makeOptionHelpers(box) {
  // (a "do this" instruction — Tap…, Draw…, Drag… — shows in the accent yellow, so it isn't missed)
  const label = (t) => { const s = document.createElement('span'); s.className = /(^|[:·]\s*)(tap|draw|drag|pick|choose|trace|hold|press|put|move|type|enter|now tap)\b/i.test(t) ? 'label do' : 'label'; s.textContent = t; box.append(s); };
  const seg = (items, get, set) => {
    const el = document.createElement('div'); el.className = 'seg';
    for (const [v, text] of items) { const b = document.createElement('button'); b.dataset.v = v; b.textContent = text; el.append(b); }
    box.append(el);
    return bindSeg(el, get, set);
  };
  const button = (text, fn, cls = '') => {
    const b = document.createElement('button'); b.className = `btn ${cls}`; b.textContent = text;
    b.addEventListener('click', fn); box.append(b); return b;
  };
  const swatches = (get, set, kind, onFill = null) => {
    const wrap = document.createElement('div'); wrap.className = 'swatches';
    const entries = [...PALETTE.filter((p) => p.key !== 'none').map((p) => palEntry(p.key)), ...prefs.customColors.map(palEntry), palEntry('none')];
    for (const p of entries) {
      const b = document.createElement('button');
      b.className = 'swatch' + (p.key === 'none' ? ' none' : '') + (get() === p.key ? ' on' : '');
      if (p.key !== 'none') b.style.background = kind === 'wall' ? p.wall : p.preview;
      b.title = p.key === 'none' ? 'No fill' : 'Color';
      b.addEventListener('click', () => { set(p.key); wrap.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === b)); });
      wrap.append(b);
    }
    // Match: pick up the color of a fill already on the drawing
    const match = document.createElement('button');
    match.className = 'btn match'; match.textContent = onFill ? 'Match fill…' : 'Match…'; match.title = onFill ? 'Use the color and floor of a fill on the drawing' : 'Use the color of a fill on the drawing';
    match.addEventListener('click', (ev) => { ev.stopPropagation(); startMatch('color', (key, src) => { if (onFill && src && src.type === 'fill') onFill(src); set(key); }); }); // (texture first: then no color on a textured fill keeps it)
    // Custom colour: wheel with saturation, lightness and opacity.
    const plus = document.createElement('button');
    plus.className = 'swatch wheel'; plus.title = 'Custom color…';
    plus.addEventListener('click', (ev) => { ev.stopPropagation(); openColorPicker(kind, (key) => { set(key); renderOptions(); }); });
    wrap.append(plus, match);
    // (fills: a second Match that takes only the color, leaving the floor as it is)
    if (onFill) {
      const mc = document.createElement('button');
      mc.className = 'btn match'; mc.textContent = 'Match color…'; mc.title = 'Use only the color of a fill on the drawing';
      mc.addEventListener('click', (ev) => { ev.stopPropagation(); startMatch('color', (key) => set(key), true); });
      wrap.append(mc);
    }
    box.append(wrap);
  };
  const thicknessSeg = (get, set) => {
    const cur = get();
    const items = WALL_PRESETS.map((n) => [String(n), `${n}"`]);
    const custom = cur != null && !WALL_PRESETS.includes(cur);
    items.push(['custom', custom ? `Custom ${formatInches(cur)}` : 'Custom…']);
    seg(items, () => (cur == null ? '' : WALL_PRESETS.includes(cur) ? String(cur) : 'custom'), (v) => {
      if (v === 'custom') {
        const ans = prompt('Wall thickness (e.g. 7, 5.5, 1\'2")', formatInches(cur || 6));
        const n = ans == null ? null : parseLength(ans);
        if (n && n > 0 && n <= 120) set(n);
        renderOptions(); return;
      }
      set(parseFloat(v));
    });
  };

  // a short text box: onSet(text) when it's changed and left
  const field = (placeholder, value, onSet) => {
    const i = document.createElement('input'); i.type = 'text'; i.className = 'field'; i.placeholder = placeholder; i.value = value || '';
    i.addEventListener('change', () => onSet(i.value.trim()));
    // while typing, keep the box above the on-screen keyboard: the pop-up moves to the top of what
    // can be seen and scrolls the box into view
    const lift = () => {
      const pop = i.closest('.popover'), vv = window.visualViewport;
      if (!pop || !vv || document.activeElement !== i) return;
      pop.style.top = `${vv.offsetTop + 8}px`;
      pop.style.maxHeight = `${vv.height - 16}px`;
      i.scrollIntoView({ block: 'center' });
    };
    i.addEventListener('focus', () => { lift(); setTimeout(lift, 350); if (window.visualViewport) visualViewport.addEventListener('resize', lift); });
    i.addEventListener('blur', () => { if (window.visualViewport) visualViewport.removeEventListener('resize', lift); const pop = i.closest('.popover'); if (pop) pop.style.maxHeight = ''; });
    box.append(i); return i;
  };
  return { label, seg, button, swatches, thicknessSeg, field };
}
function renderOptionsBar() {
  const box = $('#options');
  box.innerHTML = '';
  if (!doc) return; // (no drawing open yet: filled in once one is)
  const { label, seg, button, swatches, thicknessSeg } = makeOptionHelpers(box);

  switch (prefs.tool) {
    case 'line':
      if (contourMode) {
        seg([['straight', 'Straight'], ['curve', 'Curve']], () => (prefs.lineKind === 'curve' ? 'curve' : 'straight'), (v) => { prefs.lineKind = v; savePrefs(); renderOptions(); });
        button('Done', () => { contourMode = false; setTool('select'); renderOptions(); requestRender(); });
        label(contourMode === 'revise' ? 'Revising: start on a dotted contour, go around, end back on it' : 'Existing contours: draw each one, then type its elevation');
        break;
      }
      toolPopButton('line', box);
      drawKindSeg(seg, 'line');
      label(prefs.lineKind === 'curve' ? 'Draw a curve with the Pencil' : 'Draw with the Pencil: lines follow the grids (Q: any angle)');
      break;
    case 'text':
      label('Tap where a note goes (or tap a note to edit it). Type, or write with the Pencil.');
      break;
    case 'export': {
      const E = prefs.export, set = (k) => (v) => { E[k] = v; savePrefs(); exportReady = null; renderOptions(); requestRender(); };
      // the sheets: pick one to set up (or tap it on the drawing), add, renumber, remove
      const S = curSheet(), ss = sheetsOf();
      if (ss.length > 1) seg(ss.map((x) => [x.id, x.number || '?']), () => S.id, (v) => { curSheetId = v; exportReady = null; renderOptions(); showWholePage(); });
      button(`${S.number || 'Sheet'}${S.title ? ` ${S.title}` : ''}…`, () => {
        const no = prompt('Sheet number', S.number || '');
        if (no == null) return;
        const t = prompt('Sheet title, first line', S.title || '');
        if (t == null) return;
        const t2 = prompt('Sheet title, second line (or leave empty for one line)', S.title2 || '');
        if (t2 == null) return;
        setSheet({ number: no.trim(), title: t.trim(), title2: t2.trim() }); renderOptions(); requestRender();
      });
      button('+ Sheet', addSheet);
      if (ss.length > 1) button('Remove sheet', () => { if (!confirm(`Remove sheet ${S.number}? (The drawing itself isn't changed.)`)) return; doc.sheets = ss.filter((x) => x.id !== S.id); curSheetId = null; scheduleSave(); exportReady = null; renderOptions(); showWholePage(); }, 'danger');
      // the last sheet can't go: it starts over, blank, as a sheet of views below the drawing
      else button('Start over', () => {
        if (!confirm(`Clear sheet ${S.number || ''} and start it over? Its views, title and dates go; the drawing itself isn't changed.`)) return;
        const n0 = { id: S.id, number: S.number || 'SK-1', title: '', title2: '', dates: [], paper: S.paper, orient: S.orient, scale: S.scale === 'fit' ? '1/8' : S.scale, mode: 'views', views: [] };
        doc.sheets = [n0]; setSheet({ c: sheetSpot(n0) }, n0);
        curViewId = null; viewPick = null; renderOptions(); showWholePage();
      }, 'danger');
      // paper, scale, look and title block: in a pop-up
      toolPopButton('export', box);
      if (exportReady) {
        if (exportReady.kind === 'print') button('Print now', () => window.print(), 'primary');
        else {
          const a = document.createElement('a');
          a.className = 'btn primary'; a.textContent = `Save ${exportReady.file.name}`; a.href = exportReady.url; a.download = exportReady.file.name;
          a.addEventListener('click', (ev) => {
            // the Share sheet (Files, Mail, AirDrop, Print…) where the browser offers it; otherwise a plain download
            if (navigator.canShare && navigator.canShare({ files: [exportReady.file] })) {
              ev.preventDefault();
              navigator.share({ files: [exportReady.file], title: exportReady.file.name }).catch(() => {});
            }
          });
          box.append(a);
        }
      } else {
        button('PDF', () => prepareExport('pdf'));
        if (ss.length > 1) button(`PDF · all ${ss.length} sheets`, () => prepareExport('pdfall'), 'primary');
        button('PNG', () => prepareExport('png'));
        button('Print', () => prepareExport('print'));
      }
      button('Done', exitExport);
      // views: other areas of the drawing on this sheet, each at its own scale
      const CV = curView();
      if (viewPick) {
        button('Cancel', () => { viewPick = null; renderOptions(); requestRender(); });
        label(viewPick.id ? 'Draw a box around the area this view should show' : 'Draw a box around the area of the drawing to show (a detail, say), drawn full size off to the side of the plan');
        break;
      }
      if (CV) {
        label('View');
        seg(VIEW_SCALES, () => CV.scale, (v) => {
          prefs.viewScale = v; savePrefs(); setView(CV.id, clampView({ ...CV, scale: v }));
          const b = viewBox({ ...CV, scale: v }), L0 = exportLayout();
          if (b.w > L0.win.w || b.h > L0.win.h) toast('At that scale the view is bigger than the sheet: pick a smaller scale, or draw a smaller area');
          renderOptions(); requestRender();
        });
        button(CV.title ? `Title: ${CV.title}…` : 'Title…', () => {
          const t = prompt('Title under this view (its scale is added below it)', CV.title || '');
          if (t == null) return;
          setView(CV.id, clampView({ ...CV, title: t.trim() })); renderOptions(); requestRender();
        });
        const NV = numberedViews(curSheet()).find((v) => v.id === CV.id);
        button(`No. ${NV.num}…`, () => {
          const t = prompt('Detail number (shown in its title and in the bubble on the plan)', NV.num);
          if (t == null || !t.trim()) return;
          setView(CV.id, { num: t.trim() }); renderOptions(); requestRender();
        });
        button(CV.northArrow ? 'North: on' : 'North: off', () => {
          if (!CV.title && !CV.northArrow) { toast('Give this view a title first: the north arrow goes beside it'); return; }
          setView(CV.id, { northArrow: !CV.northArrow }); renderOptions(); requestRender();
        });
        button(CV.bubble === false ? 'Bubble: off' : 'Bubble: on', () => { setView(CV.id, { bubble: CV.bubble === false }); renderOptions(); requestRender(); });
        button('New area…', () => { viewPick = { id: CV.id }; renderOptions(); requestRender(); });
        button('Remove view', () => { setSheet({ views: (curSheet().views || []).filter((v) => v.id !== CV.id) }); curViewId = null; renderOptions(); requestRender(); }, 'danger');
        label('Drag the view\'s box to place it on the sheet; drag its outlined area to show another part; drag its title or bubble tag to move them');
        break;
      }
      button('+ View', () => { viewPick = {}; curViewId = null; renderOptions(); requestRender(); });
      if (!viewsOnly(S) && S.scale !== 'fit') button('Make the plan a view', () => sheetToViews());
      const L = exportLayout(), b = drawingBounds(doc.elements);
      const outside = b && (b.x0 < L.frame.x0 || b.y0 < L.frame.y0 || b.x1 > L.frame.x1 || b.y1 > L.frame.y1);
      label(exportReady ? (exportReady.kind === 'print' ? 'Ready: for exact scale, print at 100% (no "fit to page")' : 'Ready: tap Save, then choose where it goes')
        : `${S.scale === 'fit' ? 'Whole drawing, fitted to the page' : 'Drag to slide the sheet over the drawing; tap another sheet to set it up'}${E.title ? ' · drag the title block to the bottom or right' : ''}`);
      break;
    }
    case 'stair': {
      const num = (key, what, dflt) => button(`${what} ${formatInches(prefs[key] || dflt)}…`, () => {
        const a = prompt(what, formatInches(prefs[key] || dflt)); const n = a == null ? null : parseLength(a);
        if (n > 0) { prefs[key] = n; savePrefs(); } renderOptions();
      });
      label('Start at');
      seg([['bottom', 'Bottom'], ['top', 'Top']], () => prefs.stairEnd || 'bottom', (v) => { prefs.stairEnd = v; savePrefs(); renderOptions(); });
      seg([['left', 'Left edge'], ['center', 'Center'], ['right', 'Right edge']], () => prefs.stairJust || 'center', (v) => { prefs.stairJust = v; savePrefs(); renderOptions(); });
      num('stairW', 'Width', 36); num('stairTread', 'Tread', 10.5); num('stairMaxRiser', 'Max riser', 7.5);
      const rise = stairRiseOn(doc, doc.curFloor);
      label(`${prefs.stairEnd === 'top' ? 'Tap the top edge (at the landing) and drag the way it goes down' : 'Tap where the bottom step starts and drag the way it goes up'} · ${formatInches(rise)} floor to floor`);
      break;
    }
    case 'furn':
      button(`${(findItem(prefs.furnItem) || {}).name || prefs.furnItem} ▾`, openFurnPanel, 'primary');
      label('Tap to place. Use Select to move, rotate or resize.');
      break;
    case 'roof': {
      const cur = doc.elements.find((e) => e.id === roofPick && e.type === 'roof');
      if (roofPts.length) {
        label(`${roofPts.length} corner${roofPts.length > 1 ? 's' : ''}: tap more, then Done (or tap the first corner)`);
        const done = button('Done', finishRoof, 'primary'); done.disabled = roofPts.length < 3;
        button('Undo corner', () => { roofPts.pop(); renderOptions(); requestRender(); });
        button('Cancel', () => { roofPts = []; renderOptions(); requestRender(); });
      } else if (cur && roofCorner && roofCorner.id === cur.id && roofCorner.idx < cur.pts.length) {
        // a corner picked
        label(`Corner ${roofCorner.idx + 1} of ${cur.pts.length}`);
        const del = button('Delete corner', () => {
          const r1 = polyRemove(cur, roofCorner.idx);
          if (!roofShapeOK(r1)) { refuseRoof(r1); return; }
          roofCorner = null; commit(doc.elements.map((e) => (e.id === cur.id ? r1 : e))); renderOptions(); requestRender();
        }, 'danger');
        del.disabled = cur.pts.length <= 3;
        button('Done', () => { roofCorner = null; renderOptions(); requestRender(); });
        label(cur.pts.length <= 3 ? 'A roof keeps three corners at least' : 'Drag a corner to move it; drag the dot in the middle of an edge for a new corner');
      } else if (cur) {
        const setR = (patch) => { commit(doc.elements.map((e) => (e.id === cur.id ? { ...e, ...patch } : e))); renderOptions(); };
        const edges = cur.pts.map((_, k) => ({ ...((cur.edges || [])[k] || {}), kind: edgeKind((cur.edges || [])[k]) }));
        const pitchItems = [[0.125, '⅛"'], [0.25, '¼"'], [0.5, '½"'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6'], [8, '8'], [10, '10'], [12, '12']];
        if (roofEdge != null && roofEdge < edges.length) {
          // the picked edge
          const e = edges[roofEdge], setE = (patch) => { const es = edges.map((x, k) => (k === roofEdge ? { ...x, ...patch } : x)); setR({ edges: es, form: 'custom' }); };
          label(`Edge ${roofEdge + 1} of ${edges.length}`);
          seg([['eave', 'Eave'], ['gable', 'Gable'], ['parapet', 'Parapet'], ['parapetLow', 'Parapet · low side']],
            () => (e.parapet ? (e.kind === 'eave' ? 'parapetLow' : 'parapet') : e.kind),
            (v) => setE(v === 'eave' ? { kind: 'eave', parapet: false } : v === 'gable' ? { kind: 'gable', parapet: false } : v === 'parapet' ? { kind: 'gable', parapet: true } : { kind: 'eave', parapet: true }));
          if (e.parapet) {
            const ph = e.ph ?? cur.parapetH ?? 30, hs = [18, 24, 30, 36, 42];
            seg([...hs.map((n) => [String(n), `${formatInches(n)} above roof`]), ['c', hs.includes(ph) ? 'Custom…' : `Custom ${formatInches(ph)}`]], () => (hs.includes(ph) ? String(ph) : 'c'), (v) => {
              if (v === 'c') { const a = prompt('Parapet height above the roof at this edge', formatInches(ph)); const n = a == null ? null : parseLength(a); if (n > 0) setE({ ph: n }); }
              else setE({ ph: +v });
            });
            button('Same for all parapets', () => setR({ parapetH: ph, edges: edges.map((x) => { const c = { ...x }; delete c.ph; return c; }) }));
          }
          button('All edges like this', () => setR({ form: 'custom', edges: edges.map(() => ({ kind: e.kind, parapet: e.parapet, ...(e.ph ? { ph: e.ph } : {}) })) }));
          button('Done', () => { roofEdge = null; renderOptions(); requestRender(); });
          label('A flat roof: every edge Gable or Parapet; a low-slope roof: its low edge Eave or Parapet · low side, the others Gable or Parapet');
        } else {
          const nEave = edges.filter((x) => x.kind === 'eave').length;
          const form = roofForm(cur), mode = roofEdgeMode(cur);
          // 1. its type, for the whole roof
          seg([['hip', 'Hip'], ['gable', 'Gable'], ['shed', 'Low slope'], ['flat', 'Flat'], ['custom', 'Custom']], () => form, (v) => { const r1 = shapeRoof(cur, v); if (!roofShapeOK(r1)) refuseRoof(r1); else setR(r1); });
          // 2. its edges: an overhang all round, or a parapet all round (its height above the roof's highest point)
          const askPH = () => { const a = prompt('Parapet height above the roof\'s highest point', formatInches(cur.parapetH ?? 30)); const h = a == null ? null : parseLength(a); return h > 0 ? h : null; };
          const base = form === 'custom' ? roofForm({ ...cur, form: null }) : form;
          seg([['overhang', 'Overhang'], ['parapet', 'Parapet'], ['mixed', 'Mixed']], () => (roofMixed === cur.id ? 'mixed' : mode), (v) => {
            if (v === 'mixed') {
              // start from what it has; with no parapet yet, ask its height first
              if (mode === 'overhang') { const h = askPH(); if (h == null) return; roofMixed = cur.id; roofTapPar = true; setR({ parapetH: h }); }
              else { roofMixed = cur.id; roofTapPar = true; renderOptions(); requestRender(); }
              toast('Tap each edge that gets a parapet (dotted); the others get the overhang.', 5000);
              return;
            }
            roofMixed = null;
            if (v === 'parapet') { const h = askPH(); if (h == null) return; setR({ ...shapeRoof(cur, base, { parapet: true }), parapetH: h }); }
            else setR(shapeRoof(cur, base, { parapet: false }));
          });
          const mixedTap = roofMixed === cur.id && (form === 'shed' || form === 'gable');
          if (mixedTap) seg([['par', 'Tap: parapet on/off'], ['shape', form === 'shed' ? 'Tap: low side' : 'Tap: gable end']], () => (roofTapPar ? 'par' : 'shape'), (v) => { roofTapPar = v === 'par'; renderOptions(); });
          if (mode !== 'overhang') button(`Parapet ${formatInches(cur.parapetH ?? 30)} above roof…`, () => {
            const a = prompt('Parapet height above the roof\'s highest point', formatInches(cur.parapetH ?? 30));
            const h = a == null ? null : parseLength(a);
            if (h > 0) setR({ parapetH: h, edges: edges.map((x) => { const c = { ...x }; delete c.ph; return c; }) });
          });
          if (mode !== 'parapet' || roofMixed === cur.id) {
            const ohs = [0, 6, 12, 18, 24], oh = cur.overhang ?? 12;
            seg([...ohs.map((n) => [String(n), n ? `${formatInches(n)} overhang` : 'No overhang']), ['c', ohs.includes(oh) ? 'Custom…' : `${formatInches(oh)} overhang`]], () => (ohs.includes(oh) ? String(oh) : 'c'), (v) => {
              if (v === 'c') { const a = prompt('Overhang (from the outside of the walls)', formatInches(oh)); const n = a == null ? null : parseLength(a); if (n != null && n >= 0) { prefs.roofOverhang = n; savePrefs(); setR({ overhang: n }); } }
              else { prefs.roofOverhang = +v; savePrefs(); setR({ overhang: +v }); }
            });
          }
          if (nEave) seg(pitchItems.map(([v, t]) => [String(v), `${t}:12`]), () => String(cur.pitch ?? 4), (v) => { if (+v >= 2) { prefs.roofPitch = +v; savePrefs(); } setR({ pitch: +v, edges: edges.map((x) => { const c = { ...x }; delete c.pitch; return c; }) }); });
          { const dl = mainLevel(); button(`Plate ${formatInches(cur.plate)}${dl ? ` (${fmtLevel(cur.plate - dl)} from FF)` : ''}…`, () => { const n = askLevel(`Plate height: top of the walls the roof bears on, from the main floor (FF ${fmtElev(dl)})`, cur.plate - dl); if (n != null) setR({ plate: n + dl }); }); }
          seg([6, 8, 10, 12, 14].map((n) => [String(n), `${formatInches(n)} thick`]), () => String(cur.thick ?? 10), (v) => { prefs.roofThick = +v; savePrefs(); setR({ thick: +v }); });
          // the ceiling under it: the floor's ceiling height, or the underside of the roof (older roofs: the roof)
          seg([['default', `Ceiling at ${(() => { const fh = (doc.floors.find((x) => !x.roof && x.height > 0) || {}).height; return fh ? formatInches(fh) : 'floor height'; })()}`], ['roof', 'Ceiling follows roof']], () => (cur.ceiling === 'default' ? 'default' : 'roof'), (v) => setR({ ceiling: v }));
          button('Delete roof', () => { commit(doc.elements.filter((e) => e.id !== cur.id)); roofPick = null; renderOptions(); }, 'danger');
          button('Done', () => { roofPick = null; renderOptions(); requestRender(); });
          label(roofMixed === cur.id && form !== 'custom' && (roofTapPar || !mixedTap) ? 'Tap an edge to give it a parapet or not (dotted: parapet; solid: overhang)' : form === 'shed' ? 'Tap the edge it slopes down to' : form === 'gable' ? 'Tap an edge to make it a gable end (or not)' : form === 'custom' ? 'Tap an edge to set it on its own: eave, gable or parapet' : 'Tap an edge to set it on its own (the roof becomes Custom)');
        }
      } else {
        label('Tap the corners of a roof along the outside of its walls. A low-slope or flat roof can be any shape; a hip or gable roof has no inside corners (overlap roofs for L and T shapes). Tap a roof to change it.');
      }
      break;
    }
    case 'ceiling': {
      const cur = doc.elements.find((e) => e.id === ceilPick && e.type === 'ceiling');
      if (ceilPts.length) {
        label(`${ceilPts.length} corner${ceilPts.length > 1 ? 's' : ''}: tap more, then Done (or tap the first corner)`);
        const done = button('Done', () => makeCeilOrVoid(ceilPts.slice()), 'primary'); done.disabled = ceilPts.length < 3;
        button('Undo corner', () => { ceilPts.pop(); renderOptions(); requestRender(); });
        button('Cancel', () => { ceilPts = []; renderOptions(); requestRender(); });
      } else if (doc.elements.some((e) => e.id === ceilPick && e.type === 'void')) {
        label('Open to below · to move its corners, use Select and tap its outline');
        button('Delete', () => { commit(doc.elements.filter((e) => e.id !== ceilPick)); ceilPick = null; renderOptions(); requestRender(); }, 'danger');
        button('Done', () => { ceilPick = null; renderOptions(); requestRender(); });
      } else if (cur) {
        const setC = (patch) => { commit(doc.elements.map((e) => (e.id === cur.id ? { ...e, ...patch } : e))); renderOptions(); requestRender(); };
        seg([['flat', 'Flat'], ['roof', 'Follows roof'], ['sloped', 'Sloped']], () => cur.kind || 'flat', (v) => { setC({ kind: v, ...(v === 'sloped' && cur.pitch == null ? { pitch: 4, low: cur.low || 0 } : {}) }); if (v === 'sloped') { ceilLowTap = true; renderOptions(); toast('Tap the edge where the sloped ceiling is lowest', 4000); } });
        if (cur.kind !== 'roof') button(`${cur.kind === 'sloped' ? 'Low side height' : 'Height'} ${formatInches(cur.h || 96)}…`, () => { const a = prompt(cur.kind === 'sloped' ? 'Ceiling height at its low edge' : 'Ceiling height', formatInches(cur.h || 96)); const h = a == null ? null : parseLength(a); if (h > 0) { prefs.ceilH = h; savePrefs(); setC({ h }); } });
        if (cur.kind === 'sloped') {
          seg([1, 2, 3, 4, 5, 6, 8, 10, 12].map((n) => [String(n), `${n}:12`]), () => String(cur.pitch ?? 4), (v) => setC({ pitch: +v }));
          seg([['tap', ceilLowTap ? 'Tap the low edge…' : 'Low edge: tap to change']], () => (ceilLowTap ? 'tap' : ''), () => { ceilLowTap = !ceilLowTap; renderOptions(); requestRender(); });
        }
        button('Delete', () => { commit(doc.elements.filter((e) => e.id !== cur.id)); ceilPick = null; renderOptions(); requestRender(); }, 'danger');
        button('Done', () => { ceilPick = null; ceilLowTap = false; renderOptions(); requestRender(); });
      } else {
        seg([['ceiling', 'Ceiling area'], ['open', 'Open to below']], () => (prefs.ceilMake === 'open' ? 'open' : 'ceiling'), (v) => { prefs.ceilMake = v; savePrefs(); ceilPick = null; renderOptions(); requestRender(); });
        seg([['room', 'Tap a room'], ['trace', 'Trace corners']], () => (prefs.ceilTrace ? 'trace' : 'room'), (v) => { prefs.ceilTrace = v === 'trace'; savePrefs(); renderOptions(); });
        button(`Ceiling height ${formatInches(ceilFloorH())}…`, () => {
          const f = curFloor(); if (!f || f.roof) return;
          const a = prompt(`Ceiling height on ${f.name}: full-height walls rise to it`, formatInches(ceilFloorH())); const n = a == null ? null : parseLength(a);
          if (n > 0) { prefs.lastCeiling = n; savePrefs(); doc.floors = doc.floors.map((x) => (x.id === f.id ? { ...x, height: n } : x)); scheduleSave(); renderOptions(); requestRender(); }
        });
        label(prefs.ceilMake === 'open' ? (prefs.ceilTrace ? 'Tap the corners of the area open to the floor below (no floor there). Tap one to remove it.' : 'Tap inside the space open to the floor below (bounded by walls or railings): no floor there. Tap one to remove it.')
          : prefs.ceilTrace ? 'Tap the corners of a ceiling area. Tap one to change it.' : 'Tap inside a room to give it its own ceiling (flat, following the roof, or sloped). Tap one to change it.');
      }
      break;
    }
    case 'area': {
      const sa = selectedArea();
      if (areaPts.length) {
        label(`${patioMode ? 'Patio: ' : zoneMode ? 'Level zone: ' : ''}${areaPts.length} corner${areaPts.length > 1 ? 's' : ''}: tap more, then Done (or tap the first corner)`);
        const done = button('Done', finishArea, 'primary'); done.disabled = areaPts.length < 3;
        button('Undo corner', () => { areaPts.pop(); renderOptions(); requestRender(); });
        button('Cancel', () => { areaPts = []; renderOptions(); requestRender(); });
      } else if (sa) {
        label(areaLabel(sa).replace('\n', ' · '));
        button('Name…', () => {
          const n = prompt('Name for this area (e.g. LIVING ROOM)', sa.name || '');
          if (n == null) return;
          commit(doc.elements.map((e) => (e.id === sa.id ? { ...e, name: n.trim() } : e))); renderOptions();
        });
        button(sa.pinned ? 'Hide from drawing' : 'Show on drawing', () => { commit(doc.elements.map((e) => (e.id === sa.id ? { ...e, pinned: !e.pinned } : e))); renderOptions(); });
        button('Delete', () => { commit(doc.elements.filter((e) => e.id !== sa.id)); selection.clear(); renderOptions(); }, 'danger');
        label('Drag a corner to reshape');
      } else {
        label('Tap the corners of an area one by one. Tap an existing area to see, rename or reshape it.');
      }
      break;
    }
    case 'circle': case 'oval': // (part of the Line tool)
      toolPopButton('line', box);
      drawKindSeg(seg, 'line');
      label(prefs.tool === 'circle' ? 'Drag from the center out, then type the diameter' : 'Drag from one corner of its box to the opposite one, then type width × depth');
      break;
    case 'rect': // (part of the Line and Wall tools: a box of lines or of walls)
      toolPopButton(prefs.rectKind === 'line' ? 'line' : 'wall', box);
      drawKindSeg(seg, prefs.rectKind === 'line' ? 'line' : 'wall');
      label(prefs.rectKind === 'wall' ? 'Drag from one outside corner to the opposite one' : 'Drag from one corner to the opposite corner');
      break;
    case 'trim':
      label(trimCut ? 'Now tap the piece to remove (it goes back to the cut), or cut again further along' : 'Tap a piece of wall/line to trim it back to where it meets others, or cut across first to choose where it stops');
      if (trimCut) button('Cancel', () => { trimCut = null; renderOptions(); requestRender(); });
      break;
    case 'dim':
      if (dimChain.length) {
        label(`${dimChain.length} point${dimChain.length > 1 ? 's' : ''}: tap more, then Done (or tap the last point again)`);
        const done = button('Done', finishDimChain, 'primary'); done.disabled = dimChain.length < 2;
        button('Undo point', () => { dimChain.pop(); renderOptions(); requestRender(); });
        button('Cancel', () => { dimChain = []; dimMeasure = 'auto'; renderOptions(); requestRender(); });
        if (dimChain.length >= 2) {
          const cur = dimMeasure === 'auto' ? dimMeasureOf({ pts: dimChain, ...dimAxisFor(dimChain, 'auto') }) : dimMeasure;
          seg(dimMeasureItems(dimChain), () => cur, (v) => { dimMeasure = v; renderOptions(); requestRender(); });
        }
      } else {
        const ed = dimEdit && doc.elements.find((e) => e.id === dimEdit.id && e.type === 'dim');
        if (dimEdit && !ed) dimEdit = null;
        const last = doc.elements.find((e) => e.id === dimLast && e.type === 'dim');
        if (ed && dimEdit.mode === 'add') {
          label('Tap points to add to this string. Tap one of its points to take it out.');
          button('Done', () => { dimEdit = null; renderOptions(); requestRender(); }, 'primary');
          break;
        }
        if (ed) {
          const n = dimEdit.seg, nt = n != null ? (ed.notes || {})[n] : null;
          if (nt) {
            label(`Note "${nt.text}":`);
            seg([['below', 'Under the number'], ['replace', 'In place of the number']], () => (nt.replace ? 'replace' : 'below'), (v) => setDimNote(ed.id, n, { ...nt, replace: v === 'replace' }));
            button('Change…', () => editDimNote(ed, n));
            button('Remove note', () => setDimNote(ed.id, n, null), 'danger');
          }
          label('Tap a segment of the string to give it a note');
          button('Done', () => { dimEdit = null; renderOptions(); requestRender(); }, 'primary');
          break;
        }
        if (last) {
          label('Last dimension:');
          seg(dimMeasureItems(dimPoints(last)), () => dimMeasureOf(last), (v) => setDimMeasure(last.id, v));
          button('Add points', () => startDimEdit(last.id, 'add'));
          button('Notes', () => startDimEdit(last.id, 'note'));
        }
        label('Tap points one by one for a dimension string, or drag from one point to another. Drag a dimension line to slide it.');
      }
      break;
    case 'stretch':
      // (its settings live in the pop-up; this shows them and reopens it)
      toolPopButton('stretch', box);
      if (stretchBox) {
        button('Move…', () => openMovePanel(stretchBy, 'Stretch by'));
        button('Clear', () => { stretchBox = null; movePanel.hidden = true; renderOptions(); requestRender(); });
      }
      label(stretchBox
        ? `Drag inside the selection to move what's in it; walls and lines crossing its edge stretch.${prefs.stretchAdd ? ' Draw another shape to add to it.' : ''}`
        : (prefs.stretchShape === 'box' ? 'Draw a box around the part of the drawing to move' : 'Draw a loop around the part of the drawing to move'));
      break;
    case 'wall':
      toolPopButton('wall', box);
      drawKindSeg(seg, 'wall');
      label(prefs.lineKind === 'curve' ? 'Draw a curved wall with the Pencil' : 'Draw with the Pencil: walls follow the grids (Q: any angle)');
      break;
    case 'opening':
      label('Draw a short cut across a wall at each side of the opening, then choose door, window or opening');
      break;
    case 'fill': {
      toolPopButton('fill', box);
      const picked = selectedElements();
      if (prefs.fillTarget === 'room') {
        const pf = picked.filter((e) => e.type === 'fill');
        // where the pattern starts, for one picked textured floor
        if (pf.length === 1 && pf[0].texture) {
          const f = pf[0];
          const setStart = (centre) => {
            texPick = null;
            commit(doc.elements.map((e) => { if (e.id !== f.id) return e; const n = { ...e }; delete n.texOrigin; delete n.texCenter; if (centre) n.texCenter = true; return n; }));
            renderOptions(); requestRender();
          };
          label('Line up');
          button(f.texCenter ? 'Centered ✓' : 'Center in room', () => setStart(true));
          if (!texPick) {
            button('Start at…', () => { texPick = { id: f.id, origin: null }; renderOptions(); });
            if (doc.elements.some((e) => e.type === 'fill' && e.id !== f.id && e.texture)) button('Match a floor…', () => { texPick = { id: f.id, match: true }; renderOptions(); });
          } else if (texPick.match) {
            button('Cancel', () => { texPick = null; renderOptions(); });
            label('Tap the floor this one should carry on from');
          } else if (!texPick.origin) {
            button('Cancel', () => { texPick = null; renderOptions(); });
            label('Tap a room corner or a wall face: a full tile or board starts there');
          } else {
            button('Done', () => { texPick = null; renderOptions(); requestRender(); });
            label('Now tap a second point along the wall to set the direction (or Done to keep it)');
          }
          if ((f.texOrigin || f.texCenter) && !texPick) button('Reset to grid', () => setStart(false));
        }
      }
      if (picked.length) {
        const walls = picked.filter((e) => e.type === 'wall');
        button(walls.length ? `Remove wall fill${walls.length > 1 ? ` (${walls.length} walls)` : ''}` : 'Delete fill', deleteFillSelection, 'danger');
        label('Tap the button at left to change its color or floor');
      } else {
        label(prefs.fillTarget === 'room' ? 'Tap inside a room to fill it, or tap a fill to change or delete it' : 'Tap a wall to fill it and every wall joined to it');
      }
      break;
    }
    case 'erase':
      label('Drag across lines, walls, doors or windows to erase them');
      break;
    case 'select': {
      const sel = selectedElements();
      if (repeatPick && sel.length) {
        label(`Repeat: ${repeatPick.total} in all (the selected one plus ${repeatPick.n}), ${formatInches(repeatPick.sp)} apart. Drag from the drawing the way they should go`);
        button('Change…', openRepeatPanel);
        button('Cancel', () => { repeatPick = null; renderOptions(); requestRender(); });
        break;
      }
      if (repeatPick) repeatPick = null;
      if (mirrorPick && sel.length) {
        label('Mirror');
        seg([['copy', 'Mirror copy'], ['flip', 'Flip across'], ['place', 'Mirror in place']], () => prefs.mirrorMode || 'copy', (v) => { prefs.mirrorMode = v; savePrefs(); renderOptions(); });
        label((prefs.mirrorMode || 'copy') === 'place' ? 'Drag the way to flip it: it flips over its own middle' : 'Draw the mirror line: drag along it');
        button('Cancel', () => { mirrorPick = null; renderOptions(); requestRender(); });
        break;
      }
      if (mirrorPick) mirrorPick = null;
      if (refCopy) {
        label('Copy from reference: tap orange lines, or drag a box around them');
        button(`Copy (${refCopy.picked.size})`, copyFromRef, 'primary');
        button('Cancel', () => { refCopy = null; renderOptions(); requestRender(); });
        break;
      }
      if (!sel.length && doc && refsOf(doc.elements).length) {
        const refs = refsOf(doc.elements);
        button(prefs.showRefs === false ? 'Reference: hidden' : prefs.refOnTop ? 'Reference: on top' : 'Reference: underneath', () => { if (prefs.showRefs === false) { prefs.showRefs = true; prefs.refOnTop = false; } else if (!prefs.refOnTop) prefs.refOnTop = true; else { prefs.showRefs = false; prefs.refOnTop = false; } savePrefs(); renderOptions(); requestRender(); });
        button('Copy from reference…', () => { refCopy = { picked: new Set() }; selection.clear(); renderOptions(); requestRender(); });
        button('Move reference', () => { prefs.showRefs = true; savePrefs(); commit(doc.elements.map((x) => (x.type === 'elev' && x.ref ? { ...x, refLock: false } : x))); selection.clear(); selection.add(refs[0].id); renderOptions(); requestRender(); });
        button('Remove reference', () => { if (confirm(`Remove the reference elevation${refs.length > 1 ? 's' : ''}? (Your edited elevation stays as it is.)`)) { commit(doc.elements.filter((x) => !(x.type === 'elev' && x.ref))); renderOptions(); } }, 'danger');
      }
      if (!sel.length) {
        selectMore = false;
        if (clip) button(`Paste (${clip.els.filter((e) => e.type !== 'opening').length + (clip.loose || []).length})`, pasteClip, 'primary');
        seg([['box', 'Box'], ['lasso', 'Lasso']], () => (prefs.lasso ? 'lasso' : 'box'), (v) => { prefs.lasso = v === 'lasso'; savePrefs(); renderOptions(); });
        button('Clean up joints', cleanupJoints);
        if (doc && doc.elements.some((e) => e.type === 'wall')) {
          if (elevFresh) {
            // every side has one: make a fresh live copy of the side picked (beside any edited one)
            const north = northOf(doc);
            label('Every side already has an elevation. Make a fresh copy of:');
            for (const pl of elevFresh.all) {
              const nm = compass(pl.d, north);
              button(nm[0] + nm.slice(1).toLowerCase(), () => {
                const H = elevFresh.H; elevFresh = null;
                commit([...doc.elements, { id: uid(), type: 'elev', ...pl, H, hidden: [] }]);
                selection.clear(); renderOptions(); fitView();
                toast(`A fresh ${nm.toLowerCase()} elevation added (live). Your other one is untouched.`, 4000);
              });
            }
            button('Cancel', () => { elevFresh = null; renderOptions(); });
            break;
          }
          if (!elevPick) {
            button('Make elevations…', () => { elevPick = true; renderOptions(); });
            if (elevationGroups().length || doc.elements.some((e) => e.type === 'elev')) button('Arrange elevations', arrangeElevations);
          }
          else { button('Cancel', () => { elevPick = false; renderOptions(); }); label('Tap a wall: the four elevations will be square to it'); break; }
        }
        // notes left upside down (say, by rotating the whole drawing before this was automatic)
        const flipped = doc ? doc.elements.filter((e) => e.type === 'text' && textUpsideDown(e)) : [];
        if (flipped.length) button(`Turn ${flipped.length} note${flipped.length > 1 ? 's' : ''} upright`, () => { commit(doc.elements.map(uprightText)); renderOptions(); });
        label(prefs.lasso ? 'Tap an item to select it, or draw a loop around several' : 'Tap an item to select it, or drag a box around several');
        break;
      }
      const types = new Set(sel.map((e) => e.type));
      if (sel.length === 1 && types.has('elev') && elevOpPick && elevOpPick.elevId === sel[0].id) {
        const e = sel[0], plan = planOf(e), op = plan && plan.elements.find((x) => x.id === elevOpPick.opId);
        if (op) {
          const win = op.kind === 'window', W0 = Math.abs(op.s1 - op.s0);
          const ask = (q, cur, fn) => { const a = prompt(q, formatInches(cur)); const n = a == null ? null : parseLength(a); if (n && n > 0) fn(n); };
          label(win ? 'Window' : 'Door');
          seg(Object.entries(win ? WINDOW_STYLES : DOOR_STYLES), () => op.estyle || (win ? 'fixed' : op.dtype === 'pair' ? 'pair' : op.dtype === 'bifold' ? 'bifold' : 'flush'), (v) => setOpening(e, op.id, { estyle: v }));
          button(`Width ${formatInches(W0)}…`, () => ask('Width', W0, (n) => setOpening(e, op.id, { s0: Math.min(op.s0, op.s1), s1: Math.min(op.s0, op.s1) + n })));
          if (win) {
            const sl = op.sill ?? 36, hd = op.head ?? 84;
            button(`Sill ${formatInches(sl)}…`, () => ask('Sill height above the floor', sl, (n) => { if (n < hd - 6) setOpening(e, op.id, { sill: n }); }));
            button(`Head ${formatInches(hd)}…`, () => ask('Head height above the floor', hd, (n) => { if (n > sl + 6) setOpening(e, op.id, { head: n }); }));
            if (op.mull && ((op.mull.v || []).length || (op.mull.h || []).length)) button('Remove mullions', () => setOpening(e, op.id, { mull: null }));
          } else {
            const hd = op.head ?? 80;
            button(`Head ${formatInches(hd)}…`, () => ask('Door head height above the floor', hd, (n) => setOpening(e, op.id, { head: n })));
            button('Flip hinge', () => setOpening(e, op.id, { flipH: !op.flipH }));
          }
          button('Done', () => { elevOpPick = null; renderOptions(); requestRender(); });
          label('Changes go to the plan, so every view of it follows');
          break;
        }
      }
      if (sel.length === 1 && types.has('elev') && elevWallPick && elevWallPick.elevId === sel[0].id) {
        const e = sel[0], plan = planOf(e), w = plan && plan.elements.find((x) => x.id === elevWallPick.wallId);
        if (w) {
          const cur = w.h > 0 ? w.h : e.H;
          label(`Wall height ${formatInches(cur)}${w.h > 0 ? '' : ' (the elevation\'s)'}`);
          button('−6"', () => setWallHeight(e, w.id, Math.max(12, cur - 6)));
          button('+6"', () => setWallHeight(e, w.id, cur + 6));
          button('Height…', () => { const a = prompt('Height of this wall', formatInches(cur)); const n = a == null ? null : parseLength(a); if (n && n > 0) setWallHeight(e, w.id, n); });
          if (w.h > 0) button('Same as elevation', () => setWallHeight(e, w.id, null));
          button('Done', () => { elevWallPick = null; renderOptions(); requestRender(); });
          label('Drag the wall\'s top line to change it; Q for no steps');
          break;
        }
      }
      if (sel.length === 1 && types.has('elev') && sel[0].ref) {
        label('Reference elevation · drag it onto your edited elevation (it snaps when they line up)');
        button('Lock in place', () => { updateSelected((x) => ({ ...x, refLock: true })); selection.clear(); renderOptions(); toast('Locked: taps now go to your elevation. Copy from reference and the other choices are in the bar when nothing is selected.', 5000); }, 'primary');
        button('Turn 90°', () => updateSelected((x) => turnElev(x, Math.PI / 2)));
        button('Remove reference', () => { deleteSelection(); renderOptions(); }, 'danger');
        break;
      }
      { const det = sel.find((x) => x.detSrc); if (det) button('Compare with plan', () => compareWithPlan(det.detSrc)); }
      if (sel.length === 1 && types.has('elev')) {
        const e = sel[0], v = elevView(e);
        label(v.missing ? 'Live elevation · its plan drawing is missing' : `${v.title || 'Elevation'} · follows the plan`);
        button('Delete', deleteSelection, 'danger');
        button('Move…', openMovePanel);
        button('⟲ 90°', () => rotateSelection(-90));
        button('⟳ 90°', () => rotateSelection(90));
        toolPopButton('elevlook', box);
        // which way is north names the elevations (the drawing's North setting, also in Export's sheet setup)
        button(`Wall height ${formatInches(e.H)}…`, () => {
          const ans = prompt('Wall height', formatInches(e.H));
          const n = ans == null ? null : parseLength(ans);
          if (n && n > 0) { prefs.elevH = n; savePrefs(); updateSelected((x) => ({ ...x, H: n })); }
        });
        if ((e.hidden || []).length) button(`Bring back ${e.hidden.length} erased line${e.hidden.length > 1 ? 's' : ''}`, () => updateSelected((x) => ({ ...x, hidden: [] })));
        button('Use as reference', () => { prefs.showRefs = true; savePrefs(); updateSelected((x) => ({ ...uprightElev(x), ref: true, refLock: false })); renderOptions(); toast('Now drag it onto your edited elevation; it snaps when they line up. Then Lock in place.', 5000); });
        button('Detach…', () => { if (confirm('Turn this elevation into plain lines, each one on its own? It will no longer follow the plan (and Arrange elevations will no longer move it).')) detachElevation(e); });
        label('Tap a wall on it to set its height · draw on it to add detail · erase its lines to hide them');
        break;
      }
      if (sel.length === 1 && types.has('patio')) {
        const pa = sel[0];
        if (patioEdgePick === pa.id) { label('Tap its high edge (along the house): it slopes away from there'); button('Cancel', () => { patioEdgePick = null; renderOptions(); }); break; }
        const deck = pa.kind === 'deck';
        seg([['patio', 'Patio'], ['deck', 'Deck']], () => (deck ? 'deck' : 'patio'), (v) => {
          if (v === 'deck') {
            const t = askDeckThick(pa.deckThick ?? prefs.deckThick ?? 12);
            if (t == null) return;
            updateSelected((e) => ({ ...e, kind: 'deck', deckThick: t }));
          } else updateSelected((e) => ({ ...e, kind: 'patio' }));
        });
        { const dl = mainLevel(), rel = (n) => (dl ? ` (${fmtLevel(n)} from FF)` : ''); label(`${deck ? 'Deck' : 'Patio'} ${fmtLevel((pa.level || 0) + dl)}${rel(pa.level || 0)} at its high side${patioDrain(pa) ? `, ${fmtLevel(patioLowZ(pa) + dl)} at its low side` : ' (level)'}`); }
        if (deck) button(`Assembly ${formatInches(pa.deckThick ?? 12)}…`, () => { const t = askDeckThick(pa.deckThick ?? 12); if (t != null) updateSelected((e) => ({ ...e, deckThick: t })); });
        button('Level…', () => { const n = askPatioLevel(pa.level); if (n != null) { prefs.patioLevel = n; savePrefs(); updateSelected((e) => ({ ...e, level: n })); } });
        const sl = [0, 0.125, 0.25, 0.5, 1], byLow = pa.lowLevel != null;
        const cur = byLow ? 'low' : sl.includes(pa.slope || 0) ? String(pa.slope || 0) : 'c';
        const withHigh = (e) => (e.low == null && e.high == null ? { high: defaultHighEdge(e.pts, doc.elements.filter((w) => w.type === 'wall')) } : {});
        seg([...sl.map((v) => [String(v), v ? `${{ 0.125: '⅛', 0.25: '¼', 0.5: '½', 1: '1' }[v]}"/ft` : 'Level']), ['c', cur !== 'c' ? 'Custom…' : `${pa.slope}"/ft`], ['low', 'To low level…']], () => cur, (v) => {
          if (v === 'low') {
            // the slope set by the level at its low side; offered: the low side of a patio it touches
            const dl = mainLevel(), near = doc.elements.find((e) => e.type === 'patio' && e.id !== pa.id && e.pts && patioDrain(e) && e.pts.some((q) => pa.pts.some((r) => Math.hypot(q[0] - r[0], q[1] - r[1]) < 2)));
            const n = askLevel(`Top of the ${deck ? 'deck' : 'patio'} at its low side: how far above or below the main floor, FF ${fmtElev(dl)}? (its slope is then whatever gets it there${near ? '; filled in: the low side of the slab it meets' : ''})`, pa.lowLevel ?? (near ? patioLowZ(near) : patioLowZ(pa)));
            if (n == null) return;
            if (n > (pa.level || 0)) { toast('The low side has to be below the high side'); return; }
            updateSelected((e) => ({ ...e, lowLevel: n, slope: e.slope > 0 ? e.slope : 0.125, ...withHigh(e) }));
            return;
          }
          let n = +v;
          if (v === 'c') { const a = prompt('Slope, inches per foot (e.g. 0.25, 1/8)', String(pa.slope || 0.25)); if (a == null) return; n = a.includes('/') ? +a.split('/')[0] / +a.split('/')[1] : parseFloat(a); if (!(n >= 0)) return; }
          if (n > 0) { prefs.patioSlope = n; savePrefs(); }
          updateSelected((e) => { const o = { ...e, slope: n, ...(n > 0 ? withHigh(e) : {}) }; delete o.lowLevel; return o; });
        });
        if (patioDrain(pa)) button('High edge…', () => { patioEdgePick = pa.id; renderOptions(); toast('Tap the patio\'s high edge (along the house)'); });
        button('Delete', deleteSelection, 'danger');
        break;
      }
      if (sel.length === 1 && types.has('flmark')) {
        const x = sel[0];
        label(`Floor level marker FF ${fmtLevel(x.z || 0)}`);
        button('Level…', () => { const n = askLevel('Floor level shown here, from the main floor', x.z); if (n != null) updateSelected((e) => ({ ...e, z: n })); });
        label('Drag it to move it');
        button('Delete', deleteSelection, 'danger');
        break;
      }
      if (sel.length === 1 && types.has('contour')) {
        const x = sel[0], zx = contourZ(x, byIdMap());
        label(`${x.rev ? 'Revised contour' : 'Contour'} ${fmtElev(zx + mainLevel())}`);
        if (!x.rev || !doc.elements.some((e) => e.id === x.of)) button('Elevation…', () => { const z = askContourLevel(zx); if (z != null) updateSelected((e) => ({ ...e, z })); });
        button('Delete', deleteSelection, 'danger');
        break;
      }
      if (sel.length === 1 && (types.has('spot') || types.has('zone'))) {
        const x = sel[0], spot = x.type === 'spot';
        { const ml = mainLevel(); label(spot ? `Ground spot ${fmtElev((x.z || 0) + ml)}${ml ? ` (${fmtLevel(x.z || 0)} from FF)` : ''}` : `Level zone ${fmtLevel(x.level || 0)}`); }
        button(spot ? 'Ground level…' : 'Zone level…', () => { const n = askLevel(spot ? `Ground level here: how far above or below the main floor, FF ${fmtElev(mainLevel())}? (e.g. -1'6" for 1'-6" below)` : 'Floor level of this zone, from this floor', spot ? x.z : x.level); if (n != null) updateSelected((e) => (spot ? { ...e, z: n } : { ...e, level: n })); });
        button('Delete', deleteSelection, 'danger');
        break;
      }
      if (sel.length === 1 && types.has('area')) {
        const a = sel[0];
        label('Area note');
        button('Hide from drawing', () => { commit(doc.elements.map((e) => (e.id === a.id ? { ...e, pinned: false } : e))); selection.clear(); renderOptions(); });
        button('Name…', () => {
          const n = prompt('Name this area', a.name || '');
          if (n == null) return;
          commit(doc.elements.map((e) => (e.id === a.id ? { ...e, name: n.trim() } : e))); renderOptions();
        });
        button('Delete area', () => { commit(doc.elements.filter((e) => e.id !== a.id)); selection.clear(); renderOptions(); }, 'danger');
        label('Reshape it in the Area tool');
        break;
      }
      const names = { wall: 'wall', line: 'line', opening: 'opening', fill: 'fill', text: 'note', furn: 'piece', stair: 'stair', void: 'open-to-below area', dim: 'dimension', area: 'area note', scalebar: 'scale', roof: 'roof', zone: 'level zone', spot: 'ground spot', contour: 'contour', flmark: 'floor level marker', elev: 'elevation', planref: 'reference plan' };
      label(sel.length === 1 ? `1 ${names[sel[0].type]}` : `${sel.length} items`);
      button('Delete', deleteSelection, 'danger');
      button('Move…', openMovePanel);
      if (types.size === 1 && types.has('opening')) button('Copy', copySelection);
      if (!(types.size === 1 && types.has('opening'))) {
        button('Duplicate', duplicateSelection);
        button('Repeat…', openRepeatPanel);
        button('Mirror…', () => { repeatPick = null; mirrorPick = {}; renderOptions(); });
        button('Copy', copySelection);
        if (sel.some((e) => (e.type === 'wall' || e.type === 'line') && segmentCount(e) > 1)) button('Separate', separateSelection);
        const groups = new Set(sel.map((e) => e.group).filter(Boolean));
        if (sel.length > 1 && !(groups.size === 1 && sel.every((e) => e.group))) button('Group', groupSelection);
        if (groups.size) button('Ungroup', ungroupSelection);
        button('⟲ 90°', () => rotateSelection(-90));
        button('⟳ 90°', () => rotateSelection(90));
        button('Rotate…', () => {
          const ans = prompt('Rotate by how many degrees? (positive = clockwise)', '30');
          const n = ans == null ? NaN : parseFloat(ans);
          if (isFinite(n) && n) rotateSelection(n);
        });
      }
      if (types.size === 1 && types.has('wall')) {
        const kindOf = (x) => (x.under ? 'under' : x.partial ? 'partial' : 'full'), k0 = kindOf(sel[0]), same = sel.every((x) => kindOf(x) === k0);
        seg([['full', 'Full height'], ['partial', 'Partial'], ['under', 'Under stair']], () => (same ? k0 : ''), (v) => updateSelected((x) => { const c = { ...x }; delete c.under; if (v === 'partial') { c.partial = true; c.h = x.h > 0 ? x.h : prefs.partialH || 42; } else { delete c.partial; delete c.h; if (v === 'under') c.under = true; } return c; }));
      }
      if (sel.length === 1 && types.has('wall')) {
        const w = sel[0];
        button(w.h > 0 ? `Height ${formatInches(w.h)}…` : 'Height…', () => {
          const a = prompt('Height of this wall (leave empty: the elevation\'s wall height)', w.h > 0 ? formatInches(w.h) : '');
          if (a == null) return;
          const n = a.trim() ? parseLength(a) : null;
          updateSelected((x) => { const c = { ...x }; if (n > 0) c.h = n; else delete c.h; return c; });
        });
      }
      if (types.size === 1 && types.has('wall')) {
        const th = new Set(sel.map((e) => e.thick));
        thicknessSeg(() => (th.size === 1 ? sel[0].thick : null), (n) => updateSelected((e) => ({ ...e, thick: n })));
        const js = new Set(sel.map((e) => e.just));
        seg([['center', 'Center'], ['left', 'Left'], ['right', 'Right']],
          () => (js.size === 1 ? sel[0].just : ''), (v) => updateSelected((e) => ({ ...e, just: v })));
      }
      if (types.size === 1 && types.has('line')) {
        const ws = new Set(sel.map((e) => e.weight));
        seg(Object.entries(WEIGHT_NAMES), () => (ws.size === 1 ? sel[0].weight : ''),
          (v) => updateSelected((e) => { const n = { ...e, weight: v }; delete n.w; return n; }));
        button('Match weight…', () => startMatch('weight', (l) => updateSelected((e) => { const n = { ...e, weight: l.weight || 'medium' }; if (l.w != null) n.w = l.w; else delete n.w; return n; })));
        const ds = new Set(sel.map((e) => e.dash || 'solid'));
        seg(dashItems, () => (ds.size === 1 ? (sel[0].dash || 'solid') : ''),
          (v) => updateSelected((e) => { const n = { ...e }; if (v === 'solid') delete n.dash; else n.dash = v; return n; }));
        const arrowOf = (e) => (e.arrowStart && e.arrowEnd ? 'both' : e.arrowStart ? 'start' : e.arrowEnd ? 'end' : 'none');
        const as = new Set(sel.map(arrowOf));
        seg(arrowsItems, () => (as.size === 1 ? arrowOf(sel[0]) : ''),
          (v) => updateSelected((e) => ({ ...e, arrowStart: v === 'start' || v === 'both', arrowEnd: v === 'end' || v === 'both' })));
        if (sel.length === 1 && sel[0].circle) button(`Diameter ${q4(shapeOf(sel[0]).rx * 2)}…`, () => openCircBox(sel[0].id));
        if (sel.length === 1 && sel[0].oval) { const o = shapeOf(sel[0]); button(`Size ${q4(o.rx * 2)} × ${q4(o.ry * 2)}…`, () => openCircBox(sel[0].id)); }
      }
      if (sel.length === 1 && sel[0].type === 'dim') {
        const dm = sel[0];
        seg(dimMeasureItems(dimPoints(dm)), () => dimMeasureOf(dm), (v) => setDimMeasure(dm.id, v));
        button('Add points', () => { selection.clear(); startDimEdit(dm.id, 'add'); });
        button('Notes', () => { selection.clear(); startDimEdit(dm.id, 'note'); });
      }
      // several doors and windows: their heights set together
      if (sel.length > 1 && types.size === 1 && types.has('opening')) {
        const askN = (q, cur, fn) => { const a = prompt(q, formatInches(cur)); const n = a == null ? null : parseLength(a); if (n && n > 0) fn(n); };
        const heads = new Set(sel.map((e) => e.head ?? (e.kind === 'window' || e.kind === 'cased' ? 84 : 80)));
        const hd = [...heads][0];
        button(heads.size === 1 ? `Head ${formatInches(hd)}…` : 'Head (mixed)…', () => askN(`Head height above the floor, for all ${sel.length}`, hd, (n) => updateSelected((e) => (e.kind === 'window' && n <= (e.sill ?? 36) + 6 ? e : { ...e, head: n }))));
        const wins = sel.filter((e) => e.kind === 'window');
        if (wins.length) {
          const hs = new Set(wins.map((e) => (e.head ?? 84) - (e.sill ?? 36))), wh = [...hs][0];
          button(hs.size === 1 ? `Window height ${formatInches(wh)}…` : 'Window height (mixed)…', () => askN(`Window height, for all ${wins.length} windows`, wh, (n) => updateSelected((e) => (e.kind === 'window' && n < (e.head ?? 84) ? { ...e, sill: (e.head ?? 84) - n } : e))));
        }
      }
      if (sel.length === 1 && sel[0].type === 'opening') {
        const op = sel[0];
        seg([['door', 'Door'], ['window', 'Window'], ['cased', 'Opening'], ['gap', 'Open to ceiling']], () => op.kind, (v) => {
          if (v !== 'gap') { updateSelected((e) => ({ ...e, kind: v, ...(v === 'window' && e.sill == null ? { sill: (e.head ?? 84) - 48 } : {}) })); renderOptions(); return; }
          const next = cutOpening(doc.elements, op);
          if (!next) return;
          selection.clear(); commit(next); renderOptions();
        });
        if (op.kind === 'door') {
          seg([['single', 'Single'], ['pair', 'Double'], ['bifold', 'Bifold']], () => op.dtype || 'single', (v) => { updateSelected((e) => { const { dtype, ...rest } = e; return v === 'single' ? rest : { ...rest, dtype: v }; }); renderOptions(); });
          const both = op.dtype === 'pair' || (op.dtype === 'bifold' && Math.abs(op.s1 - op.s0) > 36);
          button('Set handing…', () => askHanding({ id: op.id, wallId: op.wallId, s0: op.s0, s1: op.s1, dtype: op.dtype }), 'primary');
          if (!both) button('Flip hinge', () => updateSelected((e) => ({ ...e, flipH: !e.flipH })));
          button('Flip swing', () => updateSelected((e) => ({ ...e, flipS: !e.flipS })));
        }
        // heights: a door or opening's head; a window's head and its height (the sill is the difference)
        {
          const askN = (q, cur, fn) => { const a = prompt(q, formatInches(cur)); const n = a == null ? null : parseLength(a); if (n && n > 0) fn(n); };
          const hd = op.head ?? (op.kind === 'window' ? 84 : op.kind === 'cased' ? 84 : 80);
          button(`Head ${formatInches(hd)}…`, () => askN('Head height above the floor', hd, (n) => updateSelected((e) => (e.kind === 'window' && n <= (e.sill ?? 36) + 6 ? e : { ...e, head: n }))));
          if (op.kind === 'window') {
            const wh = hd - (op.sill ?? 36);
            button(`Window height ${formatInches(wh)}…`, () => askN('Window height', wh, (n) => { if (n < hd) updateSelected((e) => ({ ...e, sill: (e.head ?? 84) - n })); }));
          }
        }
        if (op.kind === 'window') {
          // mullions: asks how many, and spaces them equally (equal panes); drag a handle to move one
          const W = Math.abs(op.s1 - op.s0), vs = (op.mull && op.mull.v) || [];
          button(vs.length ? `Mullions (${vs.length})…` : 'Add mullions…', () => {
            const a = prompt('How many mullions? (spaced equally across the window; 0 for none)', String(vs.length || 1));
            if (a == null) return;
            const n = parseInt(a, 10);
            if (!(n >= 0)) { toast('Type a number, e.g. 2'); return; }
            if (n && (W - 4 - n * 2) / (n + 1) < 6) { toast(`No room for ${n} mullions in ${formatInches(W)}`); return; }
            const v = Array.from({ length: n }, (_, k) => ({ n: n + 1, k: k + 1 }));
            updateSelected((e) => ({ ...e, mull: { v, h: (e.mull && e.mull.h) || [] } }));
          });
          if (vs.length) button(`Remove mullion${vs.length > 1 ? 's' : ''}`, () => updateSelected((e) => ({ ...e, mull: { v: [], h: (e.mull && e.mull.h) || [] } })));
        }
        button(`Width ${formatInches(op.s1 - op.s0)}…`, () => {
          const ans = prompt('Opening width', formatInches(op.s1 - op.s0));
          const n = ans == null ? null : parseLength(ans);
          if (!n || n <= 0) return;
          const w = byIdMap().get(op.wallId);
          if (!w) return;
          updateSelected((e) => { const o = { s0: Math.min(e.s0, e.s1), s1: Math.max(e.s0, e.s1) }; resizeOpening(o, w, n); return { ...e, s0: o.s0, s1: o.s1 }; });
        });
        label('Drag it to slide along the wall');
      }
      if (sel.length === 1 && sel[0].type === 'text') {
        const t = sel[0];
        button('Edit text…', () => openTextEditor({ ...t }), 'primary');
        seg([['5', 'XS'], ['6', 'S'], ['9', 'M'], ['12', 'L'], ['18', 'XL']], () => String(t.h), (v) => updateSelected((e) => ({ ...e, h: +v })));
        button(t.bold ? 'Bold ✓' : 'Bold', () => updateSelected((e) => ({ ...e, bold: !e.bold })));
      }
      if (sel.length === 1 && sel[0].type === 'stair') {
        const st = sel[0];
        label(`Stair: ${stairSummary(st, formatInches)}`);
        const num = (key, what, dflt) => button(`${what} ${formatInches(st[key] || dflt)}…`, () => {
          const a = prompt(what, formatInches(st[key] || dflt)); const n = a == null ? null : parseLength(a);
          if (n > 0) updateSelected((e) => ({ ...e, [key]: n }));
        });
        num('w', 'Width', 36); num('tread', 'Tread', 10.5); num('maxRiser', 'Max riser', 7.5);
        button(st.risers ? `Risers ${st.risers}…` : 'Risers (auto)…', () => {
          const a = prompt('How many risers? (empty: as many as keep each one under the max riser)', st.risers ? String(st.risers) : '');
          if (a == null) return;
          const n = parseInt(a, 10);
          updateSelected((e) => { const o = { ...e }; if (n > 1) o.risers = n; else delete o.risers; return o; });
        });
        // (the same footprint, climbing the other way)
        button('Reverse', () => updateSelected((e) => { const g = stairGeom(e); const o = { ...e, p: g.at(g.run, 0), angle: (e.angle || 0) + Math.PI }; delete o.brk; [o.brkL, o.brkR] = [e.brkR, e.brkL]; return o; }));
        button('Flip break line', () => updateSelected((e) => ({ ...e, brkFlip: !e.brkFlip })));
        // the break line: across the walls beside the stair too, on either side (as you go up)
        button(st.brkL ? 'Break across left wall ✓' : 'Break across left wall', () => updateSelected((e) => ({ ...e, brkL: !e.brkL })));
        button(st.brkR ? 'Break across right wall ✓' : 'Break across right wall', () => updateSelected((e) => ({ ...e, brkR: !e.brkR })));
        label('Drag a corner or end to move it (it snaps); drag the middle handle to slide the break line');
      }
      if (sel.length === 1 && sel[0].type === 'furn') {
        const f = sel[0];
        label(`${f.name} ${formatInches(f.w)} × ${formatInches(f.d)}`);
        // elevation windows and doors: any style
        const st = STYLE_OF(f.kind);
        if (st) seg(Object.entries(st.set), () => st.style, (v) => updateSelected((e) => ({ ...e, kind: st.prefix + v, name: (ELEV_CATALOG.flatMap((g) => g.items).find((i) => i.kind === st.prefix + v) || {}).name || e.name })));
        if (LOCKED_SHAPES.has(f.kind)) button('Size…', () => {
          const a = prompt(f.kind === 'sh-circle' ? 'Diameter (e.g. 36 or 3\')' : 'Size of each side (e.g. 36 or 3\')', formatInches(f.w));
          const n = a == null ? null : parseLength(a);
          if (n && n > 0) updateSelected((e) => ({ ...e, w: n, d: n }));
        });
        else button('Size…', () => {
          const ans = prompt('Size: width × depth (e.g. 36 x 80, or 3\' x 6\'8")', `${formatInches(f.w)} x ${formatInches(f.d)}`);
          if (ans == null) return;
          const parts = ans.split(/\s*[x×,]\s*/i).map(parseLength);
          if (parts.length !== 2 || parts.some((n) => !n || n <= 0)) { toast('Use width x depth, e.g. 36 x 80'); return; }
          updateSelected((e) => ({ ...e, w: parts[0], d: parts[1] }));
        });
      }
      if (types.size === 1 && types.has('fill')) {
        swatches(() => '', (k) => {
          const pal = palEntry(k);
          if (!pal.room && !selectedElements().some((e) => e.texture)) deleteSelection(); else updateSelected((e) => ({ ...e, color: pal.room }));
        }, 'room', (src) => updateSelected((e) => { const n = { ...e, color: src.color ?? null }; if (src.texture) { n.texture = src.texture; n.texAngle = src.texAngle || 0; } else delete n.texture; return n; }));
      }
      break;
    }
    default:
  }
}

$('#btn-undo').addEventListener('click', undo);
$('#btn-redo').addEventListener('click', redo);
$('#btn-fit').addEventListener('click', fitView);
$('#doc-name').addEventListener('click', () => {
  const n = prompt('Drawing name', doc.name);
  if (n && n.trim()) { doc.name = n.trim(); $('#doc-name').textContent = doc.name; scheduleSave(); }
});

// ---------- grid panel ----------
const gridPanel = $('#grid-panel');
const feelPanel = $('#feel-panel');
let gridSegSyncs = [];
const stylePanel = $('#style-panel');
const movePanel = $('#move-panel');
function closePopovers() { gridPanel.hidden = true; feelPanel.hidden = true; stylePanel.hidden = true; movePanel.hidden = true; $('#levels-panel').hidden = true; $('#color-panel').hidden = true; $('#furn-panel').hidden = true; }
$('#btn-grid').addEventListener('click', (e) => { e.stopPropagation(); const show = gridPanel.hidden; closePopovers(); gridPanel.hidden = !show; syncGridPanel(); });
gridPanel.addEventListener('pointerdown', (e) => e.stopPropagation());
bindSeg($('#roof-outline'), () => (prefs.hideRoofOutline ? 'hide' : 'show'), (v) => { prefs.hideRoofOutline = v === 'hide'; savePrefs(); requestRender(); });
bindSeg($('#text-upright'), () => (prefs.textUpright === false ? 'off' : 'on'), (v) => { prefs.textUpright = v === 'on'; savePrefs(); });
$('#btn-style').addEventListener('click', (e) => {
  e.stopPropagation(); const show = stylePanel.hidden; closePopovers(); stylePanel.hidden = !show;
  const old = !!doc && doc.elements.some((x) => x.sketch);
  $('#btn-cleanup-drawing').hidden = !old; $('#cleanup-hint').hidden = !old;
});
// Clean up drawing: lines and walls from the old Sketch look become clean, straight ones
// (their snapped skeleton where they kept one; otherwise the stroke is straightened again).
$('#btn-cleanup-drawing').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!doc) return;
  const bare = { ...buildSnapCtx(), endpoints: [], faceCorners: [], faces: [], lines: [], walls: [], endDirs: new Map(), snapInc: 0 };
  let n = 0;
  const els = doc.elements.map((x) => {
    if (!x.sketch || !x.pts) return x;
    let pts = x.skel ? x.skel.map((p) => [p[0], p[1]]) : null;
    if (!pts) { const r = interpretStroke(x.pts, 'strict', bare); pts = r ? r.pts.map((p) => [p[0], p[1]]) : x.pts.map((p) => [p[0], p[1]]); }
    n++;
    const y = { ...x, pts, sketch: false }; delete y.skel; return y;
  });
  if (!n) { toast('Nothing in the old Sketch look'); return; }
  commit(els);
  stylePanel.hidden = true;
  toast(`${n} sketched line${n > 1 ? 's and walls' : ' or wall'} cleaned up (Undo to go back)`, 4000);
});
stylePanel.addEventListener('pointerdown', (e) => e.stopPropagation());
movePanel.addEventListener('pointerdown', (e) => e.stopPropagation());
// Move the selection an exact distance (in 1/2" steps) along the grid lines: a distance,
// then a direction; the panel stays open for more moves.
// onMove(dx, dy): what a tap on an arrow does (the selection moves, unless told otherwise)
function openMovePanel(onMove = nudgeSelection, title = 'Move selection') {
  if (typeof onMove !== 'function') onMove = nudgeSelection; // (called from a click: gets the event)
  closePopovers();
  movePanel.innerHTML = '';
  const h = document.createElement('h3'); h.textContent = title; movePanel.append(h);
  const dist = document.createElement('div'); dist.className = 'dist';
  const input = document.createElement('input'); input.type = 'text'; input.inputMode = 'decimal';
  input.value = formatHalf(prefs.moveDist || 12);
  const val = () => { const n = parseLength(input.value); return n ? Math.round(n * 2) / 2 : null; };
  const bump = (k) => { const n = Math.max(0.5, (val() || 0) + k); input.value = formatHalf(n); };
  const minus = document.createElement('button'); minus.className = 'btn'; minus.textContent = '−½"'; minus.addEventListener('click', () => bump(-0.5));
  const plus = document.createElement('button'); plus.className = 'btn'; plus.textContent = '+½"'; plus.addEventListener('click', () => bump(0.5));
  dist.append(minus, input, plus); movePanel.append(dist);
  const pad = (title, angle) => {
    if (title) { const l = document.createElement('p'); l.className = 'hint'; l.textContent = title; movePanel.append(l); }
    const g = document.createElement('div'); g.className = 'pad';
    const c = Math.cos(angle), sn = Math.sin(angle);
    // up, left, right, down, turned with the grid
    for (const [col, row, dx, dy, glyph] of [[2, 1, 0, -1, '↑'], [1, 2, -1, 0, '←'], [3, 2, 1, 0, '→'], [2, 3, 0, 1, '↓']]) {
      const b = document.createElement('button'); b.className = 'btn';
      const span = document.createElement('span'); span.textContent = glyph; span.style.transform = `rotate(${angle}rad)`; b.append(span);
      b.style.gridColumn = col; b.style.gridRow = row;
      b.addEventListener('click', () => {
        const n = val();
        if (!n) { toast('Enter a distance, like 42.5 or 3\'6 1/2'); return; }
        prefs.moveDist = n; savePrefs(); input.value = formatHalf(n);
        onMove((dx * c - dy * sn) * n, (dx * sn + dy * c) * n);
      });
      g.append(b);
    }
    movePanel.append(g);
  };
  const g2 = doc.grid2 && doc.grid2.on && ((doc.grid2.angle % 90) + 90) % 90;
  pad(g2 ? 'Along the main grid' : '', 0);
  if (g2) pad(`Along the second grid (${doc.grid2.angle}°)`, (doc.grid2.angle * Math.PI) / 180);
  movePanel.hidden = false;
}

gridPanel.querySelectorAll('.seg[data-setting]').forEach((el) => {
  const k = el.dataset.setting;
  gridSegSyncs.push(bindSeg(el, () => (doc ? doc.grid[k] : ''), (v) => { doc.grid[k] = parseFloat(v); scheduleSave(); requestRender(); }));
});
const swatchBox = $('#g2-colors');
for (const c of GRID2_COLORS) {
  const b = document.createElement('button');
  b.className = 'swatch'; b.style.background = c; b.dataset.c = c;
  b.addEventListener('click', () => { doc.grid2.color = c; syncGridPanel(); scheduleSave(); requestRender(); });
  swatchBox.append(b);
}
// Base grid on screen (snapping to it carries on: set Snap to Off for none)
$('#g1-on').addEventListener('change', (e) => {
  if (e.target.checked) delete doc.grid.hidden; else doc.grid.hidden = true;
  scheduleSave(); requestRender();
});
$('#g2-on').addEventListener('change', (e) => {
  doc.grid2.on = e.target.checked;
  if (doc.grid2.on && doc.grid2.ox === 0 && doc.grid2.oy === 0) {
    // Start the rotated grid in the middle of the screen.
    const c = toWorld(W / 2, H / 2);
    doc.grid2.ox = Math.round(c[0] / 12) * 12; doc.grid2.oy = Math.round(c[1] / 12) * 12;
  }
  if (!doc.grid2.on) setPositioning(false);
  syncGridPanel(); scheduleSave(); requestRender();
});
const setAngle = (v) => {
  const a = Math.max(-90, Math.min(90, parseFloat(v) || 0));
  doc.grid2.angle = a; syncGridPanel(); scheduleSave(); requestRender();
};
$('#g2-angle').addEventListener('input', (e) => setAngle(e.target.value));
$('#g2-angle-num').addEventListener('change', (e) => setAngle(e.target.value));
$('#g2-position').addEventListener('click', () => { setPositioning(!positioningGrid2); closePopovers(); });
$('#g2-reset').addEventListener('click', () => {
  const c = toWorld(W / 2, H / 2);
  Object.assign(doc.grid2, { angle: 30, ox: Math.round(c[0] / 12) * 12, oy: Math.round(c[1] / 12) * 12 });
  syncGridPanel(); scheduleSave(); requestRender();
});

function setPositioning(on) {
  positioningGrid2 = on;
  const banner = $('#banner');
  banner.hidden = !on;
  if (on) {
    banner.innerHTML = '<span>Drag with the Pencil to move the second grid</span>';
    const done = document.createElement('button');
    done.className = 'btn primary'; done.textContent = 'Done';
    done.addEventListener('click', () => setPositioning(false));
    banner.append(done);
  }
}

function syncGridPanel() {
  if (!doc) return;
  gridSegSyncs.forEach((f) => f());
  $('#g1-on').checked = !doc.grid.hidden;
  $('#g2-on').checked = doc.grid2.on;
  $('#g2-controls').classList.toggle('disabled', !doc.grid2.on);
  $('#g2-angle').value = doc.grid2.angle;
  $('#g2-angle-num').value = doc.grid2.angle;
  swatchBox.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('on', b.dataset.c === doc.grid2.color));
}

// ---------- feel panel ----------
const FEEL_SLIDERS = [
  ['snapPx', 'Snap reach', 0, 40, 1, (v) => (v ? `${v} px` : 'Off'), 'How close an end must be to jump onto (or reach) a point, wall or line'],
  ['angleTol', 'Angle snap', 0, 20, 0.5, (v) => (v ? `±${v}°` : 'Off'), 'How near a snap angle a line must be to lock to it'],
  ['cornerDeg', 'Corner sharpness', 25, 90, 1, (v) => `${v}°`, 'Lower = more turns become corners; higher = more stay curves'],
  ['straightPct', 'Straightening', 1, 20, 0.5, (v) => `${v}%`, 'How wobbly a stroke can be and still become a straight line'],
  ['waviness', 'Sketch waviness', 0, 100, 5, (v) => `${v}%`, 'Sketch mode: how much of your hand\'s wobble stays on the clean, snapped line'],
  ['smoothing', 'Wobble smoothing', 0, 4, 1, (v) => (v ? `${v}` : 'None'), 'Higher = gentler, longer waves in Sketch mode'],
  ['overshootPx', 'Overshoot length', 2, 12, 0.5, (v) => `${v} px`, 'How far lines cross past corners when Overshoot is on'],
];
const feelSyncs = [];
for (const [key, name, min, max, step, fmt, help] of FEEL_SLIDERS) {
  const wrap = document.createElement('div'); wrap.className = 'slider';
  wrap.innerHTML = `<div class="top"><span>${name}</span><span></span></div><input type="range" min="${min}" max="${max}" step="${step}"><small>${help}</small>`;
  const input = wrap.querySelector('input'), out = wrap.querySelector('.top span:last-child');
  const sync = () => { input.value = prefs.feel[key]; out.textContent = fmt(prefs.feel[key]); };
  input.addEventListener('input', () => { prefs.feel[key] = parseFloat(input.value); sync(); savePrefs(); snapCtxCache = null; requestRender(); });
  feelSyncs.push(sync);
  $('#feel-sliders').append(wrap);
}
feelSyncs.push(bindSeg($('#feel-arcs'), () => String(prefs.feel.arcs), (v) => { prefs.feel.arcs = v === 'true'; savePrefs(); }));
feelSyncs.push(bindSeg($('#feel-step'), () => String(prefs.feel.angleStep), (v) => { prefs.feel.angleStep = parseFloat(v); savePrefs(); snapCtxCache = null; }));
$('#feel-reset').addEventListener('click', () => { prefs.feel = { ...DEFAULT_FEEL }; savePrefs(); snapCtxCache = null; feelSyncs.forEach((f) => f()); requestRender(); });
$('#btn-feel').addEventListener('click', (e) => { e.stopPropagation(); const show = feelPanel.hidden; closePopovers(); feelPanel.hidden = !show; feelSyncs.forEach((f) => f()); });
// Settings: one top-bar button for Style, Grid and Feel, each a tab (it opens on the one used last)
{
  const tabs = [['style', 'Style', stylePanel], ['grid', 'Grid', gridPanel], ['feel', 'Feel', feelPanel]];
  const open = (k) => { prefs.setTab = k; savePrefs(); const btn = $(`#btn-${k}`); const panel = tabs.find((t) => t[0] === k)[2]; if (panel.hidden) btn.click(); };
  for (const [k, , panel] of tabs) {
    const strip = document.createElement('div'); strip.className = 'set-tabs';
    for (const [k2, name] of tabs) {
      const b = document.createElement('button'); b.className = `btn${k2 === k ? ' on' : ''}`; b.textContent = name;
      b.addEventListener('click', (e) => { e.stopPropagation(); if (k2 !== k) open(k2); });
      strip.append(b);
    }
    strip.addEventListener('pointerdown', (e) => e.stopPropagation());
    panel.prepend(strip);
  }
  $('#btn-settings').addEventListener('click', (e) => {
    e.stopPropagation();
    if (tabs.some((t) => !t[2].hidden)) { closePopovers(); return; }
    open(prefs.setTab || 'style');
  });
}
feelPanel.addEventListener('pointerdown', (e) => e.stopPropagation());

// ---------- library ----------
const library = $('#library');
async function showLibrary() {
  closePopovers();
  await saveNow();
  const list = $('#lib-list');
  list.innerHTML = '';
  const all = await listDrawings();
  if (!all.length) list.innerHTML = '<div class="empty">No drawings yet.</div>';
  for (const d of all) {
    const card = document.createElement('div');
    card.className = 'card' + (d.id === doc.id ? ' current' : '');
    const img = document.createElement(d.thumb ? 'img' : 'div');
    if (d.thumb) img.src = d.thumb; else img.className = 'thumb';
    const meta = document.createElement('div'); meta.className = 'meta';
    const b = document.createElement('b'); b.textContent = d.name;
    const small = document.createElement('small'); small.textContent = new Date(d.updated).toLocaleString();
    meta.append(b, small);
    const actions = document.createElement('div'); actions.className = 'actions';
    const act = (text, fn, cls) => { const x = document.createElement('button'); x.textContent = text; if (cls) x.className = cls; x.addEventListener('click', (ev) => { ev.stopPropagation(); fn(); }); actions.append(x); };
    act('Rename', async () => {
      const n = prompt('Drawing name', d.name);
      if (!n || !n.trim()) return;
      if (d.id === doc.id) { doc.name = n.trim(); $('#doc-name').textContent = doc.name; await saveNow(); }
      else { d.name = n.trim(); await saveDrawing(d); }
      showLibrary();
    });
    act('Duplicate', async () => {
      const copy = JSON.parse(JSON.stringify(d.id === doc.id ? doc : d));
      copy.id = uid(); copy.name = `${copy.name} copy`; copy.created = copy.updated = Date.now();
      await saveDrawing(copy); showLibrary();
    });
    act('Delete', async () => {
      if (!confirm(`Delete "${d.name}"? This cannot be undone.`)) return;
      await deleteDrawing(d.id);
      if (d.id === doc.id) {
        const rest = await listDrawings();
        await openDoc(rest[0] || newDoc('Untitled 1'));
        if (!rest.length) await saveNow();
      }
      showLibrary();
    }, 'danger');
    card.append(img, meta, actions);
    card.addEventListener('click', async () => {
      if (d.id !== doc.id) await openDoc(await getDrawing(d.id));
      library.hidden = true;
    });
    list.append(card);
  }
  library.hidden = false;
}
$('#btn-library').addEventListener('click', showLibrary);
$('#lib-close').addEventListener('click', () => { library.hidden = true; });
$('#lib-new').addEventListener('click', async () => {
  await saveNow();
  const n = (await listDrawings()).length + 1;
  const name = prompt('Name for the new drawing', `Untitled ${n}`);
  if (name === null) return;
  await openDoc(newDoc(name.trim() || `Untitled ${n}`));
  await saveNow();
  library.hidden = true;
});
$('#lib-export').addEventListener('click', async () => {
  await saveNow();
  prefs.lastBackupAt = Date.now(); savePrefs();
  const all = await listDrawings();
  const blob = new Blob([JSON.stringify({ app: 'sketch', version: 1, drawings: all })], { type: 'application/json' });
  const name = `sketch-backup-${new Date().toISOString().slice(0, 10)}.json`;
  // the Share sheet (Save to Files, AirDrop, Mail…) where there is one; otherwise a plain download
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (err) { if (err && err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('#lib-import').addEventListener('click', () => $('#lib-file').click());
$('#lib-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const drawings = data.drawings || [];
    const existing = new Set((await listDrawings()).map((d) => d.id));
    let added = 0;
    for (const d of drawings) {
      if (!d.id || !Array.isArray(d.elements)) continue;
      if (existing.has(d.id)) d.id = uid();
      await saveDrawing(d); added++;
    }
    alert(`Imported ${added} drawing${added === 1 ? '' : 's'}.`);
    showLibrary();
  } catch (err) {
    alert('That file could not be read as a Sketch backup.');
  }
});

window.addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ---------- start ----------
(async function init() {
  log('app start');
  requestPersistence();
  if (prefs.tool === 'export') prefs.tool = 'select';
  if (prefs.fillTexture !== 'none' && !TEXTURES[prefs.fillTexture]) prefs.fillTexture = 'none'; // a texture no longer offered
  setTool(prefs.tool);
  // Never let a slow or stuck on-device database stop the app from starting.
  const withTimeout = (p, ms, fallback) => Promise.race([p.catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms))]);
  let d = prefs.lastDoc ? await withTimeout(getDrawing(prefs.lastDoc), 2500, null) : null;
  if (!d) d = (await withTimeout(listDrawings(), 2500, []))[0];
  if (!d) d = newDoc('Untitled 1');
  await openDoc(d);
  resize();
  log(`app ready doc=${doc.id} els=${doc.elements.length} size=${W}x${H}`);
  saveNow();
  if ('serviceWorker' in navigator && window.isSecureContext && location.hostname !== 'localhost') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})().catch((e) => log('INIT FAILED ' + (e.stack || e)));

// ---------- update banner ----------
// While testing from the Mac, the dev server reports a version stamp that
// changes whenever the app is edited. When it changes, offer a reload.
// (On a host without /__version this quietly does nothing.)
(function watchForUpdates() {
  // (from the Mac: the dev server's stamp; hosted: version.txt, written each time the app is published)
  const url = location.protocol === 'http:' ? '/__version' : 'version.txt';
  let current = null, shown = false;
  const check = async () => {
    if (shown) return;
    try {
      const r = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) return;
      const v = (await r.text()).trim();
      if (current == null) { current = v; return; }
      if (v !== current) { shown = true; showUpdateBar(); }
    } catch (_) { /* offline or not the dev server */ }
  };
  check();
  setInterval(check, location.protocol === 'http:' ? 15000 : 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  function showUpdateBar() {
    const bar = document.createElement('div');
    bar.id = 'update-bar';
    bar.innerHTML = '<span>Update available</span>';
    const go = document.createElement('button');
    go.className = 'btn primary'; go.textContent = 'Reload';
    go.addEventListener('click', async () => { go.disabled = true; go.textContent = 'Saving…'; await saveNow(); location.reload(); });
    const later = document.createElement('button');
    later.className = 'btn'; later.textContent = 'Later';
    later.addEventListener('click', () => { bar.remove(); shown = false; current = null; });
    bar.append(go, later);
    document.body.append(bar);
  }
})();

// Expose for debugging in the browser console.
// ---------- 3D view ----------
// (full screen, or beside the plan: there it follows the plan as you draw)
view3d = create3DView($('#view3d'), {
  getSite: () => { if (!doc) return null; ensureFloors(doc); syncStairs(doc); setRoofWalls(planWalls()); return siteOf(doc); },
  getKey: () => doc && doc.elements,
  // the sun: the drawing's place, date and time of day (kept with the drawing), and its north
  getSun: () => (doc ? { ...(doc.sun || {}), north: northOf(doc) } : null),
  setSun: (s) => { if (!doc) return; doc.sun = s; scheduleSave(); },
  onMode: (m) => { document.body.classList.toggle('v3-full', m === 'full'); document.body.classList.toggle('v3-split', m === 'split'); },
  toast: (t) => toast(t),
  getTitle: () => (doc && doc.name) || '',
});
$('#btn-3d').addEventListener('click', () => { if (view3d.isOpen() && view3d.layout() === 'split') view3d.close(); else view3d.open(); });

window.__sketch = { get doc() { return doc; }, openDoc, get view3d() { return view3d; }, prefs, render: requestRender, selection, setTool, commit, dimSnap, withAttachedDims, hitCandidates, elevView, roofCornerSnap, dimTargets };
