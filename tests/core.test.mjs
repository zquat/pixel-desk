// node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { encode, decode, toB64, fromB64 } from "../js/png.js";
import * as px from "../js/core.js";

test("PNG round trip keeps every pixel", async () => {
  const p = Uint32Array.from({ length: 31 * 17 }, (_, i) => (i % 3 ? (0xff000000 | (i * 7919)) >>> 0 : 0));
  const r = await decode(fromB64(toB64(await encode(p, 31, 17))));
  assert.equal(r.w, 31); assert.equal(r.h, 17); assert.deepEqual(r.px, p);
});
test("colours survive hex and back", () => { for (const c of ["#000000", "#ff7f00", "#0102fe"]) assert.equal(px.hexOf(px.colour(c)), c); });
test("fill stays inside a closed line", () => {
  const w = 40, p = new Uint32Array(w * w), c = px.colour("#ff0000");
  for (const [a, b, d, e] of [[5, 5, 30, 8], [30, 8, 20, 30], [20, 30, 5, 5]]) px.line(p, w, w, a, b, d, e, 1, c, false);
  px.fill(p, p.slice(), w, w, 18, 14, 9); assert.equal(p[0], 0); assert.equal(p[14 * w + 18], 9);
});
test("mirror is exact", () => { const p = new Uint32Array(64 * 8); px.stamp(p, 64, 8, 10, 4, 5, 1, true); assert.deepEqual(px.flip(p, 64, 8), p); });
test("sheet and back", () => {
  const fr = [0, 1, 2].map((f) => [0, 1].map((l) => new Uint32Array(12).fill(f * 10 + l + 1)));
  assert.deepEqual(px.unsheet(px.sheet(fr, 4, 3), 4, 3, 3, 2), fr);
});
test("changed area is exact", () => {
  const a = new Uint32Array(80), b = a.slice(); assert.equal(px.changed(a, b, 10, 8), null);
  b[2 * 10 + 3] = 1; b[6 * 10 + 7] = 1; assert.deepEqual(px.changed(a, b, 10, 8), { x: 3, y: 2, w: 5, h: 5 });
});
test("size limits", () => { assert.ok(px.fits(960, 540, 1, 6)); assert.ok(px.fits(1024, 1024, 8, 1)); assert.ok(!px.fits(1024, 1024, 32, 1)); assert.ok(px.fits(128, 128, 32, 6)); });
test("shades", () => {
  for (const c of ["#ff7f00", "#000000", "#7f7f7f", "#3050a0"]) {
    assert.equal(px.shade(c, 0), c);
    const lum = (h) => { const [r, g, b] = h.slice(1).match(/../g).map((v) => parseInt(v, 16)); return .3 * r + .59 * g + .11 * b; };
    let last = -1;
    for (let n = -20; n <= 20; n++) { const s = px.shade(c, n); if (s) { assert.match(s, /^#[0-9a-f]{6}$/); assert.ok(lum(s) >= last, `${c} ${n}`); last = lum(s); } }
  }
  const [r, g, b] = px.shade("#7f7f7f", 2).slice(1).match(/../g); assert.ok(r === g && g === b);
  assert.equal(px.shade("#ffffff", 1), null); assert.equal(px.shade("#000000", -1), null);
});
test("onion frames", () => {
  assert.deepEqual(px.onionFrames(0, 4, 1, 1, false), [[1, 1]]);
  assert.deepEqual(px.onionFrames(0, 4, 1, 1, true), [[1, 1], [3, -1]]);
  assert.deepEqual(px.onionFrames(2, 6, 2, 1, false), [[0, -2], [3, 1], [1, -1]]);
  assert.deepEqual(px.onionFrames(0, 2, 3, 3, true), [[1, -1]]);
});
