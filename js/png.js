// A small PNG reader and writer. The canvas is not used for this on purpose:
// browsers may alter canvas read-back, and sprites must keep their exact colours.
// Pixels are Uint32Array, one RGBA pixel per entry (bytes R, G, B, A in memory).

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

const pipe = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

export async function encode(px, w, h) {
  const src = new Uint8Array(px.buffer, px.byteOffset, w * h * 4);
  const raw = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) raw.set(src.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const data = await pipe(raw, new CompressionStream("deflate"));
  const chunk = (type, body) => {
    const out = new Uint8Array(body.length + 12), v = new DataView(out.buffer);
    v.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    v.setUint32(body.length + 8, crc(out.subarray(4, body.length + 8)));
    return out;
  };
  const head = new Uint8Array(13), hv = new DataView(head.buffer);
  hv.setUint32(0, w); hv.setUint32(4, h); head.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array(SIG), chunk("IHDR", head), chunk("IDAT", data), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Reads 8-bit RGBA, non-interlaced: what encode() and the laptop script write.
export async function decode(bytes) {
  if (SIG.some((b, i) => bytes[i] !== b)) throw new Error("Not a PNG file");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let w = 0, h = 0; const idat = [];
  for (let o = 8; o < bytes.length;) {
    const n = v.getUint32(o), type = String.fromCharCode(...bytes.subarray(o + 4, o + 8)), body = bytes.subarray(o + 8, o + 8 + n);
    if (type === "IHDR") {
      w = v.getUint32(o + 8); h = v.getUint32(o + 12);
      if (body[8] !== 8 || body[9] !== 6 || body[12] !== 0) throw new Error("Only 8-bit RGBA PNG files are supported");
    } else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    o += n + 12;
  }
  const raw = await pipe(await new Blob(idat).arrayBuffer(), new DecompressionStream("deflate"));
  const px = new Uint32Array(w * h), out = new Uint8Array(px.buffer), row = w * 4;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)];
    for (let i = 0; i < row; i++) {
      const p = y * row + i, a = i > 3 ? out[p - 4] : 0, b = y ? out[p - row] : 0, c = i > 3 && y ? out[p - row - 4] : 0;
      let add = 0;
      if (f === 1) add = a; else if (f === 2) add = b; else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[p] = raw[y * (row + 1) + 1 + i] + add;
    }
  }
  return { px, w, h };
}

export const toB64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };
export const fromB64 = (s) => Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0));
