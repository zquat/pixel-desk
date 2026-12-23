// Pixel operations on Uint32Array buffers. No soft edges anywhere: a pixel is
// either fully one colour or empty (0).

export const colour = (hex) => { const n = parseInt(hex.slice(1), 16); return ((255 << 24) | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0; };
export const hexOf = (c) => "#" + [c & 255, (c >> 8) & 255, (c >> 16) & 255].map((v) => v.toString(16).padStart(2, "0")).join("");

const discs = new Map();
// Offsets [dx, dy, ...] of a round hard-edged brush `size` pixels wide.
export function disc(size) {
  if (!discs.has(size)) {
    const o = [], r = size / 2, k = Math.floor((size - 1) / 2);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dx = x + .5 - r, dy = y + .5 - r;
      if (size < 3 || dx * dx + dy * dy <= r * r - (size > 4 ? 0 : .3)) o.push(x - k, y - k);
    }
    discs.set(size, o);
  }
  return discs.get(size);
}

export function stamp(px, w, h, x, y, size, c, mirror) {
  const o = disc(size);
  for (let i = 0; i < o.length; i += 2) {
    const a = x + o[i], b = y + o[i + 1];
    if (b < 0 || b >= h) continue;
    if (a >= 0 && a < w) px[b * w + a] = c;
    const m = w - 1 - a;
    if (mirror && m >= 0 && m < w) px[b * w + m] = c;
  }
}

export function line(px, w, h, x0, y0, x1, y1, size, c, mirror) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  for (let e = dx + dy; ;) {
    stamp(px, w, h, x0, y0, size, c, mirror);
    if (x0 === x1 && y0 === y1) return;
    const e2 = 2 * e;
    if (e2 >= dy) { e += dy; x0 += sx; }
    if (e2 <= dx) { e += dx; y0 += sy; }
  }
}

// Fill the area of one colour around (x, y) as seen in `ref`, writing to `px`.
export function fill(px, ref, w, h, x, y, c) {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const from = ref[y * w + x], seen = new Uint8Array(w * h), todo = [y * w + x];
  seen[todo[0]] = 1;
  while (todo.length) {
    const p = todo.pop(), a = p % w;
    px[p] = c;
    for (const q of [a > 0 ? p - 1 : -1, a < w - 1 ? p + 1 : -1, p - w, p + w])
      if (q >= 0 && q < seen.length && !seen[q] && ref[q] === from) { seen[q] = 1; todo.push(q); }
  }
}

// The largest sprite side, and what still fits in a tablet's memory and in one texture.
export const MAX_SIDE = 1024;
export const fits = (w, h, frames, layers) => frames <= 32 && layers <= 6 && w * frames <= 16384 && w * h * frames * (layers + 2) <= 32e6;

// The smallest area where two buffers differ, or null.
export function changed(a, b, w, h) {
  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) if (a[p] !== b[p]) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return y1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// Stack a frame's visible layers, bottom first. `out` can be a buffer to reuse.
export function flatten(cels, layers, w, h, out = new Uint32Array(w * h)) {
  out.fill(0);
  cels.forEach((px, i) => { if (layers[i].visible) for (let p = 0; p < out.length; p++) if (px[p] >>> 24) out[p] = px[p]; });
  return out;
}

export function blit(dst, dw, dh, src, sw, sh, x, y, skipEmpty = false) {
  for (let b = Math.max(0, -y); b < sh && b + y < dh; b++) for (let a = Math.max(0, -x); a < sw && a + x < dw; a++) {
    const c = src[b * sw + a];
    if (c || !skipEmpty) dst[(b + y) * dw + a + x] = c;
  }
}

export function crop(src, sw, r) {
  const out = new Uint32Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) out.set(src.subarray((r.y + y) * sw + r.x, (r.y + y) * sw + r.x + r.w), y * r.w);
  return out;
}

export function flip(px, w, h, vertical) {
  const out = new Uint32Array(px.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[(vertical ? h - 1 - y : y) * w + (vertical ? x : w - 1 - x)] = px[y * w + x];
  return out;
}

// Frames side by side: the strip the games read.
export function strip(frames, w, h) {
  const W = w * frames.length, out = new Uint32Array(W * h);
  frames.forEach((f, i) => blit(out, W, h, f, w, h, i * w, 0));
  return out;
}

// Every layer of every frame in one image (a row per layer), and back.
export function sheet(frames, w, h) {
  const n = frames[0].length, W = w * frames.length, out = new Uint32Array(W * h * n);
  frames.forEach((cels, f) => cels.forEach((px, l) => blit(out, W, h * n, px, w, h, f * w, l * h)));
  return out;
}
export const unsheet = (px, w, h, frames, layers) =>
  Array.from({ length: frames }, (_, f) => Array.from({ length: layers }, (_, l) => crop(px, w * frames, { x: f * w, y: l * h, w, h })));
