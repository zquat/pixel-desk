// The drawing screen. Pencil or mouse draws, fingers move the canvas.
import * as db from "./store.js";
import { encode } from "./png.js";
import { thumbOf } from "./sync.js";
import * as px from "./core.js";
import { $, el, toast, ask, para } from "./ui.js";

const UNDO_BYTES = 96e6;
const canvas = $("canvas"), ctx = canvas.getContext("2d"), stage = $("stage");
const TIPS = { brush: 5, eraser: 9 };
let S = null;            // the open sprite: doc, frames, guide image, palette, callbacks
let f = 0, l = 0;        // current frame and layer
let tool = "brush", before = "brush", colour = "#000000", sizes = { ...TIPS };
let view = { x: 0, y: 0, z: 4 }, undo = [], redo = [], clip = null, sel = null;
let onion = { on: true, before: 1, after: 1, tint: true, front: false, alpha: .4 }, ghost = null;   // ghost: the onion layers as one picture
let base = "#000000", step = 0;   // the shade strip: `colour` is `step` shades from `base`
let mirror = false, grid = false, playing = true, guideAlpha = .35, finger = false;
let dirtyView = false, saveTimer = 0, saving = Promise.resolve(), changed = false;
const flats = [];        // per frame: { c: canvas, x: its context, p: pixels }
let stale = false;       // the current frame changed and is redrawn at the next screen update

export const isOpen = () => !!S;
const cel = () => S.frames[f][l];
const size = () => sizes[tool] || 1;

export async function openEditor(open) {
  finger = !!await db.get("kv", "finger");
  onion = { ...onion, ...await db.get("kv", "onion") };
  S = { ...open, doc: structuredClone(open.doc) };
  S.guideImg = null;
  if (S.guide) { const i = new Image(); i.onload = () => { if (S) { S.guideImg = i; paint(); } }; i.src = S.guide; }
  f = 0; l = S.doc.layers.length - 1; undo = []; redo = []; sel = null; changed = !!open.isNew; ghost = null; playing = true;
  if (!S.palette.includes(colour)) colour = S.palette[0];
  $("editor").hidden = false;
  drawRef(); drawOnion();
  $("name").textContent = S.doc.id;
  refreshAll(); fit(); setTool("brush");
  if (changed) await saveNow(true);
  requestAnimationFrame(loop);
}

async function close() {
  endSelection();
  await saveNow();
  const done = S.close;
  S = null; $("editor").hidden = true;
  await done();
}

// saving: a moment after each change, and at once when the app is left
function touch() { changed = true; clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 500); }
export function saveNow(force) {
  if (!S || !(changed || force === true)) return saving;
  clearTimeout(saveTimer);
  changed = false;
  const { doc } = S;
  Object.assign(doc, { rev: Math.max(Date.now(), doc.rev + 1), dirty: true, frames: S.frames.length });
  // Copies are taken now, so drawing can go on while the write finishes.
  const meta = structuredClone(doc), frames = structuredClone(S.frames);
  saving = saving.then(async () => {
    try { meta.thumb = await thumbOf(frames, meta); await db.saveDoc(meta, frames); }
    catch (e) { changed = true; toast(`Not saved: ${e.message}. Is the iPad out of space?`, 8000); }
  });
  return saving;
}

// undo: entries hold what to put back; putting it back stores the current state for redo
function remember(entry) {
  undo.push(entry); redo = [];
  let bytes = 0;
  for (let i = undo.length - 1; i >= 0; i--) if ((bytes += undo[i].old?.byteLength || 4096) > UNDO_BYTES) { undo.splice(0, i + 1); break; }
}
const rememberCel = () => remember({ f, l, target: cel(), old: cel().slice() });
// After a change: keep only the part that differs, so large sprites get many steps too.
function rememberChange(old) {
  const { w, h } = S.doc, rect = px.changed(old, cel(), w, h);
  if (rect) remember({ f, l, target: cel(), rect, old: px.crop(old, w, rect) });
}
const shape = () => ({ shape: { layers: structuredClone(S.doc.layers), frames: S.frames.map((c) => [...c]) }, f, l });
function swap(from, to) {
  const e = from.pop();
  if (!e || stroke) return;
  endSelection();
  if (e.shape) {
    to.push(shape());
    S.doc.layers = e.shape.layers; S.frames = e.shape.frames;
  } else {
    const { w, h } = S.doc, r = e.rect || { x: 0, y: 0, w, h };
    to.push({ ...e, old: px.crop(e.target, w, r) });
    px.blit(e.target, w, h, e.old, r.w, r.h, r.x, r.y);
  }
  f = Math.min(e.f, S.frames.length - 1); l = Math.min(e.l, S.doc.layers.length - 1);
  refreshAll(); touch();
}

// drawing to the screen
function flat(i) {
  const { w, h } = S.doc;
  flats[i] ??= (() => { const c = el("canvas", { width: w, height: h }); return { c, x: c.getContext("2d") }; })();
  const p = px.flatten(S.frames[i], S.doc.layers, w, h, flats[i].p);
  flats[i].x.putImageData(new ImageData(new Uint8ClampedArray(p.buffer), w, h), 0, 0);
  flats[i].p = p;
}
function refreshAll() {
  flats.length = 0; ghost = null; stale = false;
  S.frames.forEach((_, i) => flat(i));
  $("undo").disabled = !undo.length; $("redo").disabled = !redo.length;
  drawPalette(); drawLayers(); drawTimeline(); paint();
}
function refreshCel() {
  stale = false; flat(f); paint();
  $("undo").disabled = !undo.length; $("redo").disabled = !redo.length;
  const t = $("timeline").querySelectorAll(".frame canvas")[f];
  if (t) small(t, f);
}
// The pencil reports up to 240 times a second: redraw once per screen update.
const later = () => { stale = true; };
const flush = () => { if (stale) refreshCel(); };
function small(c, i) { const x = c.getContext("2d"); x.clearRect(0, 0, c.width, c.height); x.drawImage(flats[i].c, 0, 0, c.width, c.height); }
const paint = () => { dirtyView = true; };

function loop(now) {
  if (!S) return;
  flush();
  if (dirtyView) { dirtyView = false; render(); }
  const p = $("preview").firstElementChild, n = S.frames.length, step = Math.floor(now / 1000 * S.doc.fps);
  const i = !playing ? f : S.doc.loop ? step % n : Math.min(step % (n + 4), n - 1);
  if (p.width !== S.doc.w || p.height !== S.doc.h) { p.width = S.doc.w; p.height = S.doc.h; }
  const x = p.getContext("2d"); x.clearRect(0, 0, p.width, p.height); x.drawImage(flats[i].c, 0, 0);
  requestAnimationFrame(loop);
}

function render() {
  const d = devicePixelRatio, W = stage.clientWidth, H = stage.clientHeight, { w, h } = S.doc, { x, y, z } = view;
  if (canvas.width !== Math.round(W * d) || canvas.height !== Math.round(H * d)) { canvas.width = Math.round(W * d); canvas.height = Math.round(H * d); }
  ctx.setTransform(d, 0, 0, d, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w * z, h * z); ctx.clip();
  ctx.fillStyle = "#c9cace"; ctx.fillRect(x, y, w * z, h * z);
  ctx.fillStyle = "#bcbdc2";
  for (let b = Math.max(0, Math.floor(-y / 16)); b * 16 < Math.min(h * z, H - y); b++) for (let a = Math.max(0, Math.floor(-x / 16)); a * 16 < Math.min(w * z, W - x); a++) if (a + b & 1) ctx.fillRect(x + a * 16, y + b * 16, 16, 16);
  ctx.imageSmoothingEnabled = z < 1;
  const put = (img, alpha) => { ctx.globalAlpha = alpha; ctx.drawImage(img, x, y, w * z, h * z); ctx.globalAlpha = 1; };
  if (S.guideImg) put(S.guideImg, guideAlpha);
  if (S.ref) { const r = refRect(); ctx.globalAlpha = S.ref.alpha; ctx.drawImage(refCanvas(), x + r.x * z, y + r.y * z, r.w * z, r.h * z); ctx.globalAlpha = 1; }
  const onions = onion.on && S.frames.length > 1;
  if (onions && !onion.front) put(onionCanvas(), 1);
  put(flats[f].c, 1);
  if (onions && onion.front) put(onionCanvas(), 1);
  ctx.restore();
  if (grid && z >= 6) {
    ctx.strokeStyle = "#0003"; ctx.lineWidth = 1; ctx.beginPath();
    for (let a = 1; a < w; a++) { const v = Math.round(x + a * z) + .5; if (v > 0 && v < W) { ctx.moveTo(v, Math.max(0, y)); ctx.lineTo(v, Math.min(H, y + h * z)); } }
    for (let b = 1; b < h; b++) { const v = Math.round(y + b * z) + .5; if (v > 0 && v < H) { ctx.moveTo(Math.max(0, x), v); ctx.lineTo(Math.min(W, x + w * z), v); } }
    ctx.stroke();
  }
  ctx.strokeStyle = "#0009"; ctx.lineWidth = 1; ctx.strokeRect(x - .5, y - .5, w * z + 1, h * z + 1);
  if (mirror) { ctx.strokeStyle = "#ffd23f"; ctx.beginPath(); ctx.moveTo(x + w * z / 2, y); ctx.lineTo(x + w * z / 2, y + h * z); ctx.stroke(); }
  if (sel) for (const [c, o] of [["#000", 0], ["#fff", 5]]) { ctx.strokeStyle = c; ctx.setLineDash([5, 5]); ctx.lineDashOffset = o; ctx.strokeRect(x + sel.x * z, y + sel.y * z, sel.w * z, sel.h * z); ctx.setLineDash([]); }
  if (hover && (tool === "brush" || tool === "eraser")) {
    const s = size(), k = Math.floor((s - 1) / 2);
    ctx.strokeStyle = "#0008"; ctx.strokeRect(x + (hover.x - k) * z, y + (hover.y - k) * z, s * z, s * z);
  }
}
// onion layers: earlier frames in red, later ones in blue, fainter with distance
function onionCanvas() {
  if (ghost) return ghost;
  const { w, h, loop } = S.doc, c = el("canvas", { width: w, height: h }), one = el("canvas", { width: w, height: h }), x = c.getContext("2d"), o = one.getContext("2d");
  for (const [i, d] of px.onionFrames(f, S.frames.length, onion.before, onion.after, loop)) {
    o.globalCompositeOperation = "copy"; o.globalAlpha = 1; o.drawImage(flats[i].c, 0, 0);
    if (onion.tint) { o.globalCompositeOperation = "source-atop"; o.globalAlpha = .65; o.fillStyle = d < 0 ? "#ff3b30" : "#0a84ff"; o.fillRect(0, 0, w, h); }
    x.globalAlpha = onion.alpha / Math.abs(d); x.drawImage(one, 0, 0);
  }
  return ghost = c;
}
function drawOnion() {
  const box = $("onion");
  box.hidden = S.doc.kind !== "anim" || S.frames.length < 2;
  $("onionon").textContent = onion.on ? "On" : "Off"; $("onionon").setAttribute("aria-pressed", onion.on);
  for (const b of box.querySelectorAll("[data-o]")) {
    const k = b.dataset.o; b.disabled = !onion.on;
    if (k === "before" || k === "after") b.textContent = `${k === "before" ? "Before" : "After"}: ${onion[k]}`; else b.setAttribute("aria-pressed", onion[k]);
  }
  box.querySelector("input").value = onion.alpha * 100;
}
function setOnion(change) { Object.assign(onion, change); ghost = null; db.put("kv", "onion", { ...onion }); drawOnion(); paint(); }
$("onionon").onclick = () => setOnion({ on: !onion.on });
$("onion").addEventListener("click", (e) => { const k = e.target.dataset.o; if (k) setOnion({ [k]: typeof onion[k] === "number" ? (onion[k] + 1) % 4 : !onion[k] }); });
$("onion").querySelector("input").oninput = (e) => setOnion({ alpha: e.target.value / 100 });

// reference: another sprite under the drawing. It is never part of the picture.
// S.ref: { key, id, w, h, frames: [pixels], alpha, actual }
function refCanvas() {
  const r = S.ref, i = f % r.frames.length;
  if (r.shown !== i) {
    r.c ??= el("canvas", { width: r.w, height: r.h });
    r.c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(r.frames[i].buffer), r.w, r.h), 0, 0); r.shown = i;
  }
  return r.c;
}
function refRect() {
  const { w, h } = S.doc, r = S.ref, k = r.actual ? 1 : Math.min(w / r.w, h / r.h);
  return { x: Math.floor((w - r.w * k) / 2), y: Math.floor((h - r.h * k) / 2), w: r.w * k, h: r.h * k, k };
}
function refPixel(q) {
  const r = refRect(), a = Math.floor((q.x + .5 - r.x) / r.k), b = Math.floor((q.y + .5 - r.y) / r.k);
  return a >= 0 && b >= 0 && a < S.ref.w && b < S.ref.h ? S.ref.frames[f % S.ref.frames.length][b * S.ref.w + a] : 0;
}
function drawRef() {
  const r = S.ref;
  $("ref").hidden = !r; $("refpick").textContent = r ? "Change" : "Choose";
  if (r) {
    $("refname").textContent = r.id; $("ref").querySelector("input").value = r.alpha * 100;
    $("reffit").hidden = r.w === S.doc.w && r.h === S.doc.h; $("reffit").textContent = r.actual ? "Actual size" : "Fitted";
  }
  paint();
}
const keepRef = () => S.saveRef(S.ref && { key: S.ref.key, alpha: S.ref.alpha, actual: S.ref.actual });
$("refpick").onclick = async () => { const open = S, r = await S.chooseRef(); if (r && S === open) { S.ref = { alpha: S.ref?.alpha ?? .4, actual: false, ...r }; keepRef(); drawRef(); } };
$("refoff").onclick = () => { S.ref = null; keepRef(); drawRef(); };
$("reffit").onclick = () => { S.ref.actual = !S.ref.actual; keepRef(); drawRef(); };
$("ref").querySelector("input").oninput = (e) => { S.ref.alpha = e.target.value / 100; paint(); };
$("ref").querySelector("input").onchange = keepRef;

function fit() {
  const { w, h } = S.doc, W = stage.clientWidth, H = stage.clientHeight, z = Math.min((W - 32) / w, (H - 32) / h);
  view.z = z >= 1 ? Math.floor(z) : z;
  view.x = Math.round((W - w * view.z) / 2); view.y = Math.round((H - h * view.z) / 2);
  paint();
}
function zoomAt(x, y, z) {
  z = Math.max(.25, Math.min(64, z));
  view.x = x - (x - view.x) * z / view.z; view.y = y - (y - view.y) * z / view.z; view.z = z; paint();
}

// selection: the piece being moved is already in the picture, over `base`
const inside = (p) => sel && p.x >= sel.x && p.y >= sel.y && p.x < sel.x + sel.w && p.y < sel.y + sel.h;
function lift() {
  if (sel.piece) return;
  const { w, h } = S.doc;
  rememberCel();
  sel.piece = px.crop(cel(), w, sel);
  px.blit(cel(), w, h, new Uint32Array(sel.w * sel.h), sel.w, sel.h, sel.x, sel.y);
  sel.base = cel().slice();
}
function drop() {
  const { w, h } = S.doc;
  cel().set(sel.base);
  px.blit(cel(), w, h, sel.piece, sel.w, sel.h, sel.x, sel.y, true);
  later(); touch();
}
function endSelection() { sel = null; $("selbar").hidden = true; if (S) paint(); }
function paste() {
  const { w, h } = S.doc;
  setTool("select"); rememberCel();
  sel = { x: Math.round((w - clip.w) / 2), y: Math.round((h - clip.h) / 2), w: clip.w, h: clip.h, piece: clip.p.slice(), base: cel().slice() };
  $("selbar").hidden = false; drop();
}
$("selbar").onclick = (e) => {
  const a = e.target.dataset.s;
  if (!a || !sel) return;
  if (a === "copy") { clip = { w: sel.w, h: sel.h, p: sel.piece ? sel.piece.slice() : px.crop(cel(), S.doc.w, sel) }; toast("Copied. Paste is under More."); return; }
  if (a !== "done") {
    lift();
    if (a === "cut") sel.piece.fill(0); else sel.piece = px.flip(sel.piece, sel.w, sel.h, a === "flipv");
    drop();
  }
  if (a === "done" || a === "cut") endSelection();
};

// input
const at = (e) => { const r = stage.getBoundingClientRect(); return { sx: e.clientX - r.left, sy: e.clientY - r.top }; };
const toPx = ({ sx, sy }) => ({ x: Math.floor((sx - view.x) / view.z), y: Math.floor((sy - view.y) / view.z) });
let stroke = null, hover = null, space = false, penAt = 0;
const fingers = new Map();
let gesture = null;

function begin(e, p) {
  const { w, h } = S.doc, q = toPx(p);
  flush();
  if (!S.doc.layers[l].visible && tool !== "pick") return toast("This layer is hidden. Show it to draw on it.");
  if (tool === "pick" || e.altKey) {
    const c = q.x >= 0 && q.y >= 0 && q.x < w && q.y < h ? flats[f].p[q.y * w + q.x] || (S.ref?.alpha ? refPixel(q) : 0) : 0;
    if (c) { setColour(px.hexOf(c)); if (tool === "pick") setTool(before); }
    return;
  }
  if (tool === "fill") {
    if (q.x < 0 || q.y < 0 || q.x >= w || q.y >= h) return;
    const old = cel().slice(); px.fill(cel(), flats[f].p, w, h, q.x, q.y, px.colour(colour)); rememberChange(old);
    refreshCel(); touch(); return;
  }
  if (tool === "select") {
    if (inside(q)) stroke = { id: e.pointerId, move: true, from: q, x: sel.x, y: sel.y };
    else { endSelection(); stroke = { id: e.pointerId, rect: true, from: q }; }
    return;
  }
  stroke = { id: e.pointerId, old: cel().slice(), last: q, c: tool === "eraser" ? 0 : px.colour(colour) };
  dab(q);
}
function dab(q) {
  const { w, h } = S.doc;
  px.line(cel(), w, h, stroke.last.x, stroke.last.y, q.x, q.y, size(), stroke.c, mirror);
  stroke.last = q; later();
}
function extend(e) {
  const q = toPx(at(e)), { w, h } = S.doc;
  if (stroke.move) {
    if (q.x === stroke.from.x && q.y === stroke.from.y && !sel.piece) return;
    lift(); sel.x = stroke.x + q.x - stroke.from.x; sel.y = stroke.y + q.y - stroke.from.y; drop();
  } else if (stroke.rect) {
    const lim = (v, n) => Math.max(0, Math.min(n - 1, v)), a = { x: lim(stroke.from.x, w), y: lim(stroke.from.y, h) }, b = { x: lim(q.x, w), y: lim(q.y, h) };
    sel = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
    $("selbar").hidden = false; paint();
  } else {
    const all = e.getCoalescedEvents?.() || [];
    for (const c of all.length ? all : [e]) { const p = toPx(at(c)); if (p.x !== stroke.last.x || p.y !== stroke.last.y) dab(p); }
  }
}
function finish(cancel) {
  if (!stroke) return;
  if (stroke.old) { if (cancel) cel().set(stroke.old); else { rememberChange(stroke.old); touch(); } refreshCel(); }
  stroke = null;
}

stage.addEventListener("pointerdown", (e) => {
  if (e.target.closest("#selbar")) return;
  e.preventDefault();
  try { stage.setPointerCapture(e.pointerId); } catch {}
  const p = at(e);
  if (e.pointerType === "pen") {
    // A palm that landed first must not have moved the canvas.
    if (gesture) view = { ...gesture.start };
    gesture = null; fingers.clear(); penAt = Date.now();
  } else if (e.pointerType === "touch") {
    if ((stroke && !stroke.touch) || Date.now() - penAt < 300) return;
    fingers.set(e.pointerId, p);
    if (finger && fingers.size === 1) { begin(e, p); if (stroke) stroke.touch = true; }
    if (finger && fingers.size > 1) finish(true);
    gesture = { ...gesture, start: gesture?.start || { ...view }, t: gesture?.t || Date.now(), most: Math.max(gesture?.most || 0, fingers.size), moved: gesture?.moved || 0, ref: pinch(), view: { ...view } };
    return;
  } else if (space || e.button === 1) { stroke = { id: e.pointerId, pan: p, view: { ...view } }; return; }
  else if (e.button) return;
  if (!stroke) begin(e, p);
});
const pinch = () => {
  const a = [...fingers.values()].slice(0, 2), b = a[1] || a[0];
  return a.length ? { x: (a[0].sx + b.sx) / 2, y: (a[0].sy + b.sy) / 2, d: Math.hypot(a[0].sx - b.sx, a[0].sy - b.sy), n: a.length } : null;
};
stage.addEventListener("pointermove", (e) => {
  const p = at(e);
  if (stroke?.id === e.pointerId) {
    if (e.pointerType === "pen") penAt = Date.now();
    if (stroke.pan) { view.x = stroke.view.x + p.sx - stroke.pan.sx; view.y = stroke.view.y + p.sy - stroke.pan.sy; paint(); } else extend(e);
  } else if (fingers.has(e.pointerId) && gesture) {
    fingers.set(e.pointerId, p);
    if (stroke) return;
    const now = pinch(), { ref, view: v } = gesture;
    gesture.moved = Math.max(gesture.moved, Math.hypot(now.x - ref.x, now.y - ref.y), Math.abs(now.d - ref.d));
    if (gesture.moved < 6) return;
    view = { ...v };
    if (ref.n > 1 && ref.d > 0) zoomAt(ref.x, ref.y, v.z * now.d / ref.d);
    view.x += now.x - ref.x; view.y += now.y - ref.y; paint();
  }
  if (e.pointerType !== "touch") { hover = toPx(p); paint(); }
});
const up = (e) => {
  if (stroke?.id === e.pointerId) finish(e.type === "pointercancel");
  if (e.pointerType === "pen") penAt = Date.now();
  if (!fingers.delete(e.pointerId) || !gesture) return;
  if (fingers.size) { Object.assign(gesture, { ref: pinch(), view: { ...view } }); return; }
  // Two-finger tap: undo. Three-finger tap: redo. (Same as Procreate.)
  if (e.type === "pointerup" && gesture.moved < 6 && Date.now() - gesture.t < 350) { if (gesture.most === 2) swap(undo, redo); else if (gesture.most === 3) swap(redo, undo); }
  gesture = null;
};
stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
stage.addEventListener("pointerleave", () => { hover = null; paint(); });
for (const t of ["touchstart", "touchmove"]) stage.addEventListener(t, (e) => { if (!e.target.closest("#selbar")) e.preventDefault(); }, { passive: false });
stage.addEventListener("wheel", (e) => { e.preventDefault(); const p = at(e); zoomAt(p.sx, p.sy, view.z * Math.exp(-e.deltaY / 400)); }, { passive: false });
new ResizeObserver(() => { if (S) fit(); }).observe(stage);

addEventListener("keydown", (e) => {
  if (!S || $("dialog").open || e.target.tagName === "INPUT" && e.target.type !== "range") return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (k === "z") { e.preventDefault(); e.shiftKey ? swap(redo, undo) : swap(undo, redo); }
    if (k === "y") { e.preventDefault(); swap(redo, undo); }
    return;
  }
  const t = { b: "brush", e: "eraser", g: "fill", i: "pick", v: "select" }[k];
  if (t) setTool(t);
  if (k === "[" || k === "]") setSize(size() + (k === "]" ? 1 : -1));
  if (k === " ") { space = true; e.preventDefault(); }
});
addEventListener("keyup", (e) => { if (e.key === " ") space = false; });

// tools and colours
function setTool(t) {
  if (t !== "pick") before = t; 
  tool = t;
  if (t !== "select") endSelection();
  for (const b of $("tools").querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.tool === t);
  $("size").style.visibility = sizes[t] ? "" : "hidden";
  setSize(size()); paint();
}
function setSize(n) {
  if (sizes[tool]) sizes[tool] = Math.max(1, Math.min(64, n));
  $("size").querySelector("input").value = size(); $("size").querySelector("output").textContent = size(); paint();
}
$("tools").onclick = (e) => { const t = e.target.closest("[data-tool]")?.dataset.tool; if (t) setTool(t); };
$("size").querySelector("input").oninput = (e) => setSize(+e.target.value);
function setColour(c) {
  colour = c;
  if (tool === "eraser") setTool("brush");
  drawPalette();
}
function changePalette(list) { S.palette = list; S.savePalette(list); drawPalette(); }
// Two shades darker and two lighter than the current colour. Tapping one moves the strip along.
function drawShades() {
  if (px.shade(base, step) !== colour) { base = colour; step = 0; }
  $("shades").replaceChildren(...[-2, -1, 0, 1, 2].map((d) => {
    const c = px.shade(base, step + d), b = el("button", { disabled: !c, title: c || "", attrs: { "aria-pressed": !d, "aria-label": !d ? `Current colour ${c}` : `${Math.abs(d)} ${d < 0 ? "darker" : "lighter"}` }, onclick: () => { step += d; setColour(c); } });
    if (c) b.style.setProperty("--c", c);
    return b;
  }));
}
// A shade goes next to the colour it came from.
function keepShade() {
  const list = [...S.palette], i = list.indexOf(base);
  list.splice(i < 0 ? list.length : step > 0 ? i + 1 : i, 0, colour); changePalette(list);
}
function drawPalette() {
  drawShades();
  const add = el("input", { type: "color", value: colour, attrs: { "aria-label": "Add a colour" } });
  add.onchange = () => { const c = add.value.toLowerCase(); if (!S.palette.includes(c)) changePalette([...S.palette, c]); setColour(c); };
  $("palette").replaceChildren(...S.palette.map((c) => { const b = el("button", { title: c, attrs: { "aria-pressed": c === colour, "aria-label": `Colour ${c}` }, onclick: () => setColour(c) }); b.style.setProperty("--c", c); return b; }),
    el("label", {}, "Add", add),
    ...(S.palette.includes(colour) ? [] : [el("button", { className: "less", textContent: "Keep shade", onclick: keepShade })]),
    ...(S.palette.includes(colour) && S.palette.length > 1 ? [el("button", { className: "less", textContent: "Remove", onclick: () => { const rest = S.palette.filter((c) => c !== colour); changePalette(rest); setColour(rest[0]); } })] : []));
}

// layers
function drawLayers() {
  const { layers } = S.doc;
  $("layers").replaceChildren(...layers.map((y, i) => el("div", { className: "layer" },
    el("button", { textContent: y.visible ? "Hide" : "Show", attrs: { "aria-label": `${y.visible ? "Hide" : "Show"} ${y.name}` }, onclick: () => { if (stroke) return; remember(shape()); y.visible = !y.visible; refreshAll(); touch(); } }),
    el("button", { textContent: y.name, attrs: { "aria-pressed": i === l }, onclick: () => { if (stroke) return; endSelection(); l = i; drawLayers(); } }))).reverse());
  const move = (d) => reshape(() => { for (const list of [layers, ...S.frames]) list.splice(l + d, 0, list.splice(l, 1)[0]); l += d; });
  if (layers.length > 1) $("layers").append(el("div", { className: "ops" },
    el("button", { textContent: "Up", disabled: l === layers.length - 1, onclick: () => move(1) }), el("button", { textContent: "Down", disabled: !l, onclick: () => move(-1) }),
    el("button", { textContent: "Delete", onclick: () => reshape(() => { for (const list of [layers, ...S.frames]) list.splice(l, 1); l = Math.max(0, l - 1); }) })));
  $("addlayer").disabled = !room(0, 1);
  $("guide").hidden = !S.guide; $("guide").querySelector("input").value = guideAlpha * 100;
}
const room = (frames, layers) => px.fits(S.doc.w, S.doc.h, S.frames.length + frames, S.doc.layers.length + layers);
function reshape(work) { if (stroke) return; endSelection(); remember(shape()); work(); refreshAll(); touch(); }
const blank = () => new Uint32Array(S.doc.w * S.doc.h);
$("addlayer").onclick = () => reshape(() => {
  const n = Math.max(0, ...S.doc.layers.map((y) => +y.name.split(" ")[1] || 0)) + 1;
  S.doc.layers.splice(l + 1, 0, { name: `Layer ${n}`, visible: true }); for (const c of S.frames) c.splice(l + 1, 0, blank()); l++;
});
$("guide").querySelector("input").oninput = (e) => { guideAlpha = e.target.value / 100; paint(); };

// frames
function drawTimeline() {
  $("addlayer").disabled = !room(0, 1); drawOnion();
  const { doc, frames } = S, b = (textContent, onclick, props = {}) => el("button", { textContent, onclick, ...props });
  if (doc.kind !== "anim") {
    $("timeline").replaceChildren(b("Animate", async () => { const next = await S.animate(doc, flats[f].p.slice()); if (next) { const go = S; await close(); go.next(next); } }), el("span", { textContent: `${doc.w} × ${doc.h} still sprite. Animate makes a separate strip from it.` }));
    return;
  }
  const go = (i) => { if (stroke) return; flush(); endSelection(); f = i; ghost = null; drawTimeline(); paint(); };
  $("timeline").replaceChildren(
    b(playing ? "Pause" : "Play", () => { playing = !playing; drawTimeline(); }),
    ...frames.map((_, i) => { const k = Math.min(1, 160 / Math.max(doc.w, doc.h)), c = el("canvas", { width: Math.ceil(doc.w * k), height: Math.ceil(doc.h * k) }); small(c, i); return el("button", { className: "frame", attrs: { "aria-pressed": i === f, "aria-label": `Frame ${i + 1}` }, onclick: () => go(i) }, c); }),
    b("Copy frame", () => reshape(() => { S.frames.splice(f + 1, 0, S.frames[f].map((p) => p.slice())); f++; }), { disabled: !room(1, 0) }),
    b("New frame", () => reshape(() => { S.frames.splice(f + 1, 0, doc.layers.map(blank)); f++; }), { disabled: !room(1, 0) }),
    b("←", () => reshape(() => { S.frames.splice(f - 1, 0, S.frames.splice(f, 1)[0]); f--; }), { disabled: !f, ariaLabel: "Move frame left" }),
    b("→", () => reshape(() => { S.frames.splice(f + 1, 0, S.frames.splice(f, 1)[0]); f++; }), { disabled: f === frames.length - 1, ariaLabel: "Move frame right" }),
    b("Delete", () => reshape(() => { S.frames.splice(f, 1); f = Math.max(0, f - 1); }), { disabled: frames.length < 2 }),
    el("label", {}, "Speed", el("input", { type: "number", id: "fps", min: 1, max: 60, value: doc.fps, inputMode: "numeric", onchange: (e) => { doc.fps = Math.max(1, Math.min(60, Math.round(+e.target.value) || 8)); e.target.value = doc.fps; touch(); } }), "fps"),
    b("Loop", (e) => { doc.loop = !doc.loop; e.target.setAttribute("aria-pressed", doc.loop); ghost = null; paint(); touch(); }, { attrs: { "aria-pressed": doc.loop } }));
}

// top bar
$("back").onclick = close;
$("undo").onclick = () => swap(undo, redo);
$("redo").onclick = () => swap(redo, undo);
$("fit").onclick = fit;
$("mirror").onclick = () => { mirror = !mirror; $("mirror").setAttribute("aria-pressed", mirror); paint(); };
$("grid").onclick = () => { grid = !grid; $("grid").setAttribute("aria-pressed", grid); paint(); if (grid && view.z < 6) toast("The grid shows when you zoom in."); };
$("more").onclick = async () => {
  flush();
  const { doc } = S, pick = (label, v, off) => el("button", { type: "button", textContent: label, disabled: !!off, onclick: () => { chosen = v; $("dialog").close(); } });
  let chosen = "";
  await ask(doc.id, [para(`${doc.w} × ${doc.h}, ${S.frames.length} frame${S.frames.length > 1 ? "s" : ""}. Two-finger tap: undo. Three-finger tap: redo.`),
    el("div", { className: "stack" }, pick("Paste", "paste", !clip), pick("Flip the whole layer", "flip"), pick("Share as PNG", "share"), pick("Delete or start over", "remove"))], [["Close", ""]]);
  if (chosen === "paste") paste();
  if (chosen === "flip") { rememberCel(); cel().set(px.flip(cel(), doc.w, doc.h, false)); refreshCel(); touch(); }
  if (chosen === "share") {
    const png = await encode(px.strip(flats.map((x) => x.p), doc.w, doc.h), doc.w * S.frames.length, doc.h), file = new File([png], `${doc.id}.png`, { type: "image/png" });
    // The share sheet needs a tap of its own.
    const r = await ask("Share as PNG", [para(`${doc.id}.png is ready.`)], [["Cancel", ""], ["Share", "ok", true]]);
    if (!r.value) return;
    if (navigator.canShare?.({ files: [file] })) navigator.share({ files: [file] }).catch(() => {});
    else { const url = URL.createObjectURL(file); el("a", { href: url, download: file.name }).click(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
  }
  if (chosen === "remove") {
    clearTimeout(saveTimer); await saving;
    if (await S.remove(doc)) { const done = S.close; changed = false; S = null; $("editor").hidden = true; await done(); }
    else if (changed) saveNow();
  }
};
