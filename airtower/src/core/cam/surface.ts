import { bbox, intersect, offset, simplify, union, type Pt, type Region, type Ring } from '../geom.ts';
import type { Mesh } from '../import/mesh.ts';
import { cutterHeight, type Tool } from '../tools.ts';
import { depths, PathBuilder } from './builder.ts';
import { clearRings, fillRings } from './ops2d.ts';

/** Heights sampled at x0 + i*res, y0 + j*res. NaN-free: empty cells hold -Infinity until floored. */
export interface Grid { nx: number; ny: number; x0: number; y0: number; res: number; z: Float32Array }

export function heightmap(m: Mesh, res: number, pad: number): Grid {
  const x0 = Math.floor((m.min[0] - pad) / res) * res, y0 = Math.floor((m.min[1] - pad) / res) * res;
  const nx = Math.ceil((m.max[0] + pad - x0) / res) + 1, ny = Math.ceil((m.max[1] + pad - y0) / res) + 1;
  const z = new Float32Array(nx * ny).fill(-Infinity), t = m.tris, e = 1e-4;
  for (let i = 0; i < t.length; i += 9) {
    const ax = (t[i] - x0) / res, ay = (t[i + 1] - y0) / res, az = t[i + 2], bx = (t[i + 3] - x0) / res, by = (t[i + 4] - y0) / res, bz = t[i + 5], cx = (t[i + 6] - x0) / res, cy = (t[i + 7] - y0) / res, cz = t[i + 8];
    // Corners are always recorded, so peaks thinner than the grid are never lost.
    for (const [vx, vy, vz] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]]) { const k = Math.round(vy) * nx + Math.round(vx); if (vz > z[k]) z[k] = vz; }
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy); if (Math.abs(d) < 1e-9) continue;
    const X0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - e)), X1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx) + e));
    const Y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - e)), Y1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy) + e));
    for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
      const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d, v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d, w = 1 - u - v;
      if (u < -e || v < -e || w < -e) continue;
      const h = u * az + v * bz + w * cz, k = y * nx + x; if (h > z[k]) z[k] = h;
    }
  }
  return { nx, ny, x0, y0, res, z };
}

/** Largest value within w cells either side along one line, in linear time (van Herk's method). */
function slideMax(src: Float32Array, dst: Float32Array, at: number, step: number, n: number, w: number, f: Float32Array, b: Float32Array) {
  const k = 2 * w + 1, len = n + 2 * w, v = (i: number) => (i < w || i >= n + w ? -Infinity : src[at + (i - w) * step]);
  for (let i = 0; i < len; i++) { const q = v(i); f[i] = i % k === 0 || q > f[i - 1] ? q : f[i - 1]; }
  for (let i = len - 1; i >= 0; i--) { const q = v(i); b[i] = i % k === k - 1 || i === len - 1 || q > b[i + 1] ? q : b[i + 1]; }
  for (let i = 0; i < n; i++) dst[at + i * step] = Math.max(b[i], f[i + 2 * w]);
}

/** Lowest height the tool tip can take at each point without touching the surface. */
export function toolSurface(g: Grid, tool: Tool, allowance = 0): Grid {
  const { nx, ny, z, res } = g, R = tool.diameter / 2 + allowance, n = Math.ceil(R / res), out = new Float32Array(z.length).fill(-Infinity);
  const f = new Float32Array(Math.max(nx, ny) + 2 * n + 1), b = new Float32Array(f.length), row = new Float32Array(z.length);
  if (tool.kind === 'flat') {
    for (let dy = 0; dy <= n; dy++) {
      const w = Math.floor(Math.sqrt(Math.max(-1, (R / res) ** 2 - dy * dy)) + 1e-9); if (!(w >= 0)) continue;
      for (let y = 0; y < ny; y++) slideMax(z, row, y * nx, 1, nx, w, f, b);
      for (const s of dy ? [-dy, dy] : [0]) for (let y = Math.max(0, -s); y < Math.min(ny, ny - s); y++) for (let i = y * nx, k = (y + s) * nx, e = i + nx; i < e; i++, k++) if (row[k] > out[i]) out[i] = row[k];
    }
    if (allowance) for (let i = 0; i < out.length; i++) out[i] += allowance;
    return { ...g, z: out };
  }
  const kernel: { x: number; y: number; h: number }[] = [];
  for (let y = -n; y <= n; y++) for (let x = -n; x <= n; x++) { const r = Math.hypot(x, y) * res; if (r <= R + 1e-9) kernel.push({ x, y, h: cutterHeight(tool, Math.max(0, r - allowance)) - allowance }); }
  kernel.sort((p, q) => p.h - q.h);
  // The highest point nearby bounds what the rest of the cutter could still touch, so most cells finish after a few looks.
  const peak = new Float32Array(z.length);
  for (let y = 0; y < ny; y++) slideMax(z, row, y * nx, 1, nx, n, f, b);
  for (let x = 0; x < nx; x++) slideMax(row, peak, x, nx, ny, n, f, b);
  const K = kernel.length, O = Int32Array.from(kernel, (k) => k.y * nx + k.x), H = Float32Array.from(kernel, (k) => k.h), dx = Int32Array.from(kernel, (k) => k.x), dy = Int32Array.from(kernel, (k) => k.y);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const i = y * nx + x, top = peak[i], edge = x < n || x >= nx - n || y < n || y >= ny - n; let m = -Infinity;
    for (let k = 0; k < K && top - H[k] > m; k++) { if (edge) { const p = x + dx[k], q = y + dy[k]; if (p < 0 || q < 0 || p >= nx || q >= ny) continue; } const v = z[i + O[k]] - H[k]; if (v > m) m = v; }
    out[i] = m;
  }
  return { ...g, z: out };
}

/** Outline of the cells where test() holds. */
export function contour(g: Grid, level: (i: number) => number): Region {
  // Marching squares with interpolation on value = level(i), inside where value > 0.
  const { nx, ny, res, x0, y0 } = g, segs = new Map<number, number[]>(), pts: Pt[] = [], pid = new Map<number, number>();
  const val = (x: number, y: number) => (x < 0 || y < 0 || x >= nx || y >= ny ? -1 : level(y * nx + x));
  const W = nx + 2;
  const pt = (x: number, y: number, horiz: boolean, a: number, b: number) => {
    const k = ((y + 1) * W + x + 1) * 2 + (horiz ? 0 : 1); let i = pid.get(k);
    if (i === undefined) { let t = a / (a - b); t = Number.isFinite(t) ? Math.min(0.98, Math.max(0.02, t)) : 0.5; i = pts.length; pts.push([x0 + (x + (horiz ? t : 0)) * res, y0 + (y + (horiz ? 0 : t)) * res]); pid.set(k, i); }
    return i;
  };
  const add = (a: number, b: number) => { const l = segs.get(a); if (l) l.push(b); else segs.set(a, [b]); };
  for (let y = -1; y < ny; y++) for (let x = -1; x < nx; x++) {
    const a = val(x, y), b = val(x + 1, y), c = val(x + 1, y + 1), d = val(x, y + 1);
    const m = (a > 0 ? 1 : 0) | (b > 0 ? 2 : 0) | (c > 0 ? 4 : 0) | (d > 0 ? 8 : 0); if (!m || m === 15) continue;
    const S = () => pt(x, y, true, a, b), E = () => pt(x + 1, y, false, b, c), N = () => pt(x, y + 1, true, d, c), Wt = () => pt(x, y, false, a, d);
    // Interior stays on the left.
    switch (m) {
      case 1: add(S(), Wt()); break; case 2: add(E(), S()); break; case 3: add(E(), Wt()); break; case 4: add(N(), E()); break;
      case 5: add(S(), Wt()); add(N(), E()); break; case 6: add(N(), S()); break; case 7: add(N(), Wt()); break; case 8: add(Wt(), N()); break;
      case 9: add(S(), N()); break; case 10: add(E(), S()); add(Wt(), N()); break; case 11: add(E(), N()); break; case 12: add(Wt(), E()); break;
      case 13: add(S(), E()); break; case 14: add(Wt(), S()); break;
    }
  }
  const rings: Ring[] = [];
  for (const [s, l] of segs) while (l.length) {
    const r: Ring = []; let c = s;
    for (;;) { const nx2 = segs.get(c); if (!nx2?.length) break; r.push(pts[c]); c = nx2.pop()!; if (c === s) break; }
    if (r.length > 2) rings.push(r);
  }
  return union(rings.map((r) => simplify([...r, r[0]], res * 0.15).slice(0, -1)).filter((r) => r.length > 2));
}

export interface Prepared { grid: Grid; /** outline of the model from above */ silhouette: Region; floor: number }
/** Sample a model whose top is at z = 0. Everything outside it is treated as a floor at `floor`. */
export function prepare(mesh: Mesh, floor: number, pad: number, maxCells = 1.2e6): Prepared {
  const w = mesh.max[0] - mesh.min[0] + 2 * pad, h = mesh.max[1] - mesh.min[1] + 2 * pad;
  const res = Math.max(0.08, Math.sqrt((w * h) / maxCells));
  const grid = heightmap(mesh, res, pad);
  const silhouette = contour(grid, (i) => (grid.z[i] > -Infinity ? 1 : -1));
  for (let i = 0; i < grid.z.length; i++) if (grid.z[i] < floor) grid.z[i] = floor;
  return { grid, silhouette, floor };
}

export interface RoughOpts { prep: Prepared; tool: Tool; stepdown: number; stepover?: number; allowance: number; margin: number; safeZ: number }
export function rough(o: RoughOpts): PathBuilder {
  const g = toolSurface(o.prep.grid, o.tool, o.allowance), b = new PathBuilder(o.safeZ), step = o.tool.diameter * (o.stepover ?? 0.4);
  const zone = offset(o.prep.silhouette, o.margin, 0.05);
  let low = 0; for (const v of g.z) if (v < low) low = v;
  let prev = 0;
  for (const z of depths(-low, o.stepdown)) {
    const reachable = intersect(contour(g, (i) => z + 1e-4 - g.z[i]), zone);
    clearRings(b, fillRings(reachable, step), prev, z, step);
    prev = z;
  }
  b.retract(); return b;
}

export interface FinishOpts { prep: Prepared; tool: Tool; stepover: number; margin: number; safeZ: number; along: 'x' | 'y' }
export function finish(o: FinishOpts): PathBuilder {
  const g = toolSurface(o.prep.grid, o.tool), b = new PathBuilder(o.safeZ);
  const zone = offset(o.prep.silhouette, o.margin, 0.05), bb = bbox(zone);
  const X = o.along === 'x', step = Math.max(1, Math.round(o.stepover / g.res));
  const lo = X ? Math.max(0, Math.ceil((bb.minY - g.y0) / g.res)) : Math.max(0, Math.ceil((bb.minX - g.x0) / g.res));
  const hi = X ? Math.min(g.ny - 1, Math.floor((bb.maxY - g.y0) / g.res)) : Math.min(g.nx - 1, Math.floor((bb.maxX - g.x0) / g.res));
  let dir = 1; const len = X ? g.nx : g.ny;
  const rows = []; for (let r = lo; r <= hi; r += step) rows.push(r); if (rows.length && rows[rows.length - 1] !== hi) rows.push(hi);
  type P3 = [number, number, number];
  const surfaceAt = (x: number, y: number) => { const i = Math.round((x - g.x0) / g.res), j = Math.round((y - g.y0) / g.res); return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? 0 : g.z[j * g.nx + i]; };
  for (const r of rows) {
    const fixed = (X ? g.y0 : g.x0) + r * g.res;
    const spans = crossings(zone, fixed, X); let line: P3[][] = [];
    for (const [s, e] of spans) {
      const i0 = Math.max(0, Math.ceil((s - (X ? g.x0 : g.y0)) / g.res)), i1 = Math.min(len - 1, Math.floor((e - (X ? g.x0 : g.y0)) / g.res));
      const p: P3[] = []; for (let i = i0; i <= i1; i++) p.push(X ? [g.x0 + i * g.res, fixed, g.z[r * g.nx + i]] : [fixed, g.y0 + i * g.res, g.z[i * g.nx + r]]);
      if (p.length > 1) line.push(simplify(p, 0.006));
    }
    if (dir < 0) line = line.reverse().map((l) => l.reverse());
    for (const l of line) {
      const s = l[0], gap = Math.hypot(s[0] - b.x, s[1] - b.y);
      if (gap <= o.stepover * 4) {
        // Step over to the next row at the highest point between them, so the bit never drags through a ridge.
        let top = Math.max(b.z, s[2]); for (let t = 0; t <= 1; t += 0.125) top = Math.max(top, surfaceAt(b.x + (s[0] - b.x) * t, b.y + (s[1] - b.y) * t));
        b.cut(b.x, b.y, top); b.cut(s[0], s[1], top); b.cut(s[0], s[1], s[2]);
      } else { b.goTo(s[0], s[1], 0); b.plunge(s[2]); }
      for (const q of l.slice(1)) b.cut(q[0], q[1], q[2]);
    }
    dir = -dir;
  }
  b.retract(); return b;
}
function crossings(g: Region, v: number, horizontal: boolean): [number, number][] {
  const a = horizontal ? 1 : 0, o = 1 - a, xs: number[] = [];
  for (const r of g) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][a] > v !== r[j][a] > v) xs.push(r[i][o] + ((v - r[i][a]) / (r[j][a] - r[i][a])) * (r[j][o] - r[i][o]));
  xs.sort((p, q) => p - q); const out: [number, number][] = []; for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]); return out;
}
