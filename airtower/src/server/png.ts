import { zlibSync } from 'fflate';
import { crc32 } from 'node:zlib';
/** Shaded picture of the finished stock from above. */
export function shade(s: { nx: number; ny: number; h: Float32Array; size: { x: number; y: number; z: number } }, color: number, width = 900): Buffer {
  const w = Math.min(width, s.nx), hgt = Math.max(1, Math.round((w * s.size.y) / s.size.x)), raw = new Uint8Array((w * 3 + 1) * hgt), c = [color >> 16, (color >> 8) & 255, color & 255];
  const at = (x: number, y: number) => s.h[Math.min(s.ny - 1, Math.max(0, y)) * s.nx + Math.min(s.nx - 1, Math.max(0, x))], px = s.size.x / s.nx;
  for (let j = 0; j < hgt; j++) for (let i = 0; i < w; i++) {
    const x = Math.floor(((i + 0.5) * s.nx) / w), y = s.ny - 1 - Math.floor(((j + 0.5) * s.ny) / hgt), z = at(x, y), o = j * (w * 3 + 1) + 1 + i * 3;
    if (z <= -s.size.z + 1e-3) { raw[o] = raw[o + 1] = raw[o + 2] = 28; continue; }
    const dx = (at(x + 1, y) - at(x - 1, y)) / (2 * px), dy = (at(x, y + 1) - at(x, y - 1)) / (2 * px), l = Math.max(0, (0.5 * dx - 0.5 * dy + 0.72) / Math.sqrt(dx * dx + dy * dy + 1)), k = (0.25 + 1.05 * l) * (1 - 0.3 * Math.min(1, -z / s.size.z));
    for (let q = 0; q < 3; q++) raw[o + q] = Math.min(255, c[q] * k);
  }
  const chunk = (t: string, d: Uint8Array) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'latin1'); b.set(d, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(hgt, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array())]);
}
