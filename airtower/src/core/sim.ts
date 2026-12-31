import { timing, type Parsed, type Seg } from './gcode.ts';
import { cutterHeight, type Material, type Tool } from './tools.ts';
import { AIR } from './machine.ts';

export interface StockSpec { x: number; y: number; z: number }
export interface Issue { severity: 'error' | 'warning' | 'info'; title: string; detail: string; line?: number }
export interface ToolStats { toolNumber: number; name: string; minutes: number; maxDepthOfCut: number; deepest: number; peakWatts: number; removed: number; chip: number }

/** Stock as a grid of heights. Runs in the app window for playback and in the background for checking. */
export class Stock {
  nx: number; ny: number; res: number; h: Float32Array;
  constructor(public size: StockSpec, maxCells = 1200000) {
    this.res = Math.max(0.12, Math.sqrt((size.x * size.y) / maxCells));
    this.nx = Math.max(2, Math.round(size.x / this.res)); this.ny = Math.max(2, Math.round(size.y / this.res));
    this.h = new Float32Array(this.nx * this.ny);
  }
  private profiles = new Map<string, { R: number; t: Float32Array; n: number }>();
  private profile(t: Tool) {
    let p = this.profiles.get(t.id);
    if (!p) { const R = t.diameter / 2, n = 512, a = new Float32Array(n + 2); for (let i = 0; i <= n + 1; i++) a[i] = cutterHeight(t, Math.min(R, Math.sqrt(i / n) * R)); p = { R, t: a, n }; this.profiles.set(t.id, p); }
    return p;
  }
  /** Move a cutter along a line. Returns volume removed, deepest bite and how far the bit ran into material. */
  sweep(t: Tool, s: Seg, out: { vol: number; bite: number; wall: number }) {
    const { nx, ny, res, h } = this, p = this.profile(t), R2 = p.R * p.R, sx = this.size.x / nx, sy = this.size.y / ny, ca = sx * sy;
    const l = Math.hypot(s.x1 - s.x0, s.y1 - s.y0), n = Math.max(1, Math.ceil(l / (res * 0.8)));
    let vol = 0, bite = 0, wall = 0; const flute = t.fluteLength;
    for (let i = l > 0 && s.z0 === s.z1 ? 1 : 0; i <= n; i++) {
      const f = i / n, x = s.x0 + (s.x1 - s.x0) * f, y = s.y0 + (s.y1 - s.y0) * f, z = s.z0 + (s.z1 - s.z0) * f;
      if (z >= 0) continue;
      let R = p.R; if (t.kind !== 'flat') R = Math.min(R, reach(t, -z));
      const x0 = Math.max(0, Math.ceil((x - R) / sx - 0.5)), x1 = Math.min(nx - 1, Math.floor((x + R) / sx - 0.5)), y0 = Math.max(0, Math.ceil((y - R) / sy - 0.5)), y1 = Math.min(ny - 1, Math.floor((y + R) / sy - 0.5));
      const rr = Math.min(R2, R * R), core = Math.max(p.R * 0.5, p.R - res) ** 2;
      for (let b = y0; b <= y1; b++) { const dy = (b + 0.5) * sy - y, dy2 = dy * dy; for (let a = x0, k = b * nx + x0; a <= x1; a++, k++) {
        const dx = (a + 0.5) * sx - x, d2 = dx * dx + dy2; if (d2 > rr) continue;
        const c = z + p.t[((d2 / R2) * p.n + 0.5) | 0], o = h[k]; if (o <= c) continue;
        const e = o - c; vol += e; if (e > bite && d2 < core) bite = e; h[k] = c;
      } }
      if (-z > flute) wall = Math.max(wall, this.around(x, y, Math.max(p.R, t.shank / 2)) - z - flute);
    }
    out.vol = vol * ca; out.bite = bite; out.wall = wall;
  }
  /** Highest material just outside a circle, where the shank would touch. */
  private around(x: number, y: number, R: number): number {
    let top = -Infinity; const r = R + this.res;
    for (let k = 0; k < 16; k++) { const i = Math.floor((x + r * Math.cos((k * Math.PI) / 8)) / (this.size.x / this.nx)), j = Math.floor((y + r * Math.sin((k * Math.PI) / 8)) / (this.size.y / this.ny)); if (i >= 0 && j >= 0 && i < this.nx && j < this.ny) top = Math.max(top, this.h[j * this.nx + i]); }
    return top;
  }
  /** Highest material the cutter would hit along a line, without cutting. */
  hits(t: Tool, s: Seg): number {
    const { nx, ny, res, h } = this, p = this.profile(t), R2 = p.R * p.R, sx = this.size.x / nx, sy = this.size.y / ny;
    if (Math.min(s.z0, s.z1) >= 0) return 0;
    const l = Math.hypot(s.x1 - s.x0, s.y1 - s.y0), n = Math.max(1, Math.ceil(l / (res * 1.5))); let worst = 0;
    for (let i = 0; i <= n; i++) {
      const f = l ? i / n : 1, x = s.x0 + (s.x1 - s.x0) * f, y = s.y0 + (s.y1 - s.y0) * f, z = l ? s.z0 + (s.z1 - s.z0) * f : Math.min(s.z0, s.z1), R = p.R;
      const x0 = Math.max(0, Math.ceil((x - R) / sx - 0.5)), x1 = Math.min(nx - 1, Math.floor((x + R) / sx - 0.5)), y0 = Math.max(0, Math.ceil((y - R) / sy - 0.5)), y1 = Math.min(ny - 1, Math.floor((y + R) / sy - 0.5));
      for (let b = y0; b <= y1; b++) for (let a = x0; a <= x1; a++) { const dx = (a + 0.5) * sx - x, dy = (b + 0.5) * sy - y, d2 = dx * dx + dy * dy; if (d2 > R2) continue; const e = h[b * nx + a] - z - p.t[((d2 / R2) * p.n + 0.5) | 0]; if (e > worst) worst = e; }
      if (!l) break;
    }
    return worst;
  }
}
/** Radius of the cutter that is below the stock top when the tip is `d` deep. */
function reach(t: Tool, d: number): number {
  const R = t.diameter / 2;
  if (t.kind === 'ball') return d >= R ? R : Math.sqrt(Math.max(0, 2 * R * d - d * d));
  if (t.kind === 'vbit') return Math.min(R, (t.tip ?? 0) / 2 + d * Math.tan(((t.angle! / 2) * Math.PI) / 180));
  if (t.kind === 'drill') return Math.min(R, d * Math.tan((59 * Math.PI) / 180));
  return R;
}

export interface Target { nx: number; ny: number; x0: number; y0: number; res: number; z: Float32Array; inside: Uint8Array }
export interface SimResult {
  ok: boolean; issues: Issue[]; seconds: number; tools: ToolStats[]; toolChanges: number;
  bounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }; removed: number;
  fit?: { within: number; gouge: number; leftover: number }; stock: Stock;
}

export function simulate(p: Parsed, size: StockSpec, toolOf: (n: number) => Tool | undefined, mat: Material, o: { target?: Target; throughOk?: number; maxCells?: number; stepdown?: (n: number) => number | undefined } = {}): SimResult {
  const stock = new Stock(size, o.maxCells), issues: Issue[] = p.problems.map((q) => ({ severity: q.severity, title: 'Problem in the G-code', detail: q.text, line: q.line }));
  const T = timing(p.segs), out = { vol: 0, bite: 0, wall: 0 }, st = new Map<number, ToolStats>();
  const once = new Map<string, Issue & { n: number }>();
  const flag = (severity: Issue['severity'], title: string, detail: string, line?: number) => { const e = once.get(title); if (e) e.n++; else once.set(title, { severity, title, detail, line, n: 1 }); };
  const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  let seconds = p.dwell, removed = 0, winV = 0, winT = 0;
  const through = o.throughOk ?? 0.5;
  for (let i = 0; i < p.segs.length; i++) {
    const s = p.segs[i]; seconds += T[i];
    const tool = toolOf(s.tool);
    if (!s.park) { b.minX = Math.min(b.minX, s.x0, s.x1); b.maxX = Math.max(b.maxX, s.x0, s.x1); b.minY = Math.min(b.minY, s.y0, s.y1); b.maxY = Math.max(b.maxY, s.y0, s.y1); b.minZ = Math.min(b.minZ, s.z0, s.z1); b.maxZ = Math.max(b.maxZ, s.z1); }
    if (!tool) { if (Math.min(s.z0, s.z1) < 0) flag('error', 'Unknown bit', `The file cuts with tool ${s.tool}, but no bit is chosen for that number. Pick one so the cut can be checked.`, s.line); continue; }
    let t = st.get(s.tool); if (!t) st.set(s.tool, (t = { toolNumber: s.tool, name: tool.name, minutes: 0, maxDepthOfCut: 0, deepest: 0, peakWatts: 0, removed: 0, chip: 0 }));
    t.minutes += T[i] / 60;
    if (s.rapid) {
      const hit = stock.hits(tool, s);
      if (hit > 0.03) { flag('error', 'Fast move through material', `The bit travels at full speed through up to ${hit.toFixed(2)} mm of stock. This would break the bit.`, s.line); stock.sweep(tool, s, out); }
      continue;
    }
    if (Math.min(s.z0, s.z1) >= 0) continue;
    stock.sweep(tool, s, out);
    if (!(out.vol > 0)) continue;
    removed += out.vol; t.removed += out.vol;
    const low = Math.min(s.z0, s.z1); t.deepest = Math.max(t.deepest, -low);
    if (out.bite > t.maxDepthOfCut) t.maxDepthOfCut = out.bite;
    if (!s.on || s.rpm <= 0) flag('error', 'Cutting with the spindle off', 'The bit enters the material before the spindle is running.', s.line);
    if (out.wall > 0.1) flag(tool.shank > tool.diameter + 0.05 ? 'error' : 'warning', 'Bit is too short for this depth', `The cut is ${out.wall.toFixed(1)} mm deeper than the cutting edge of ${tool.name}, so the shank would rub or crash into the wall.`, s.line);
    if (-low > size.z + through + 0.01) flag('error', 'Cuts too far below the stock', `The bit goes ${(-low - size.z).toFixed(2)} mm below the bottom of the stock, into the bed or spoilboard.`, s.line);
    t.chip = Math.max(t.chip, s.rpm ? s.feed / s.rpm / tool.flutes : 0);
    winV += out.vol; winT += T[i];
    if (winT > 0.4) { t.peakWatts = Math.max(t.peakWatts, (winV / winT) * mat.energy); winV = winT = 0; }
  }
  seconds += p.toolChanges * (60 + AIR.spinUp);
  if (b.minX < Infinity) {
    if (b.maxX - b.minX > AIR.work.x || b.maxY - b.minY > AIR.work.y) flag('error', 'Too big for the machine', `The job moves over ${(b.maxX - b.minX).toFixed(0)} x ${(b.maxY - b.minY).toFixed(0)} mm. The Carvera Air reaches ${AIR.work.x} x ${AIR.work.y} mm.`);
    if (removed <= 0) flag('error', 'Nothing is cut', 'The bit never touches the stock. Check the stock size and the work zero.');
  } else flag('error', 'Nothing is cut', 'This file has no motion in it.');
  for (const t of st.values()) {
    const tool = toolOf(t.toolNumber)!, sd = o.stepdown?.(t.toolNumber);
    if (t.peakWatts > AIR.spindleWatts * 0.9) flag('error', `Spindle overload with T${t.toolNumber}`, `This cut needs roughly ${t.peakWatts.toFixed(0)} W. The spindle has ${AIR.spindleWatts} W. Reduce the depth per pass or the feed.`);
    else if (t.peakWatts > AIR.spindleWatts * 0.5) flag('warning', `Heavy cut with T${t.toolNumber}`, `This cut needs roughly ${t.peakWatts.toFixed(0)} W of the spindle's ${AIR.spindleWatts} W. It may slow or chatter.`);
    if (sd && tool.kind !== 'drill' && t.maxDepthOfCut > sd * 1.6 + 0.15) flag('warning', `Deep bite with T${t.toolNumber}`, `${tool.name} takes up to ${t.maxDepthOfCut.toFixed(2)} mm at once. The suggested depth per pass is ${sd} mm.`);
  }
  const maxRpm = p.segs.reduce((m, s) => Math.max(m, s.rpm), 0); if (maxRpm > AIR.maxRpm) flag('error', 'Spindle speed too high', `The file asks for ${maxRpm} rpm. The Carvera Air tops out at ${AIR.maxRpm} rpm.`);
  issues.push(...[...once.values()].map(({ n, ...i }) => (n > 1 && i.line ? { ...i, detail: `${i.detail} It happens ${n} times.` } : i)));
  const r: SimResult = { ok: !issues.some((i) => i.severity === 'error'), issues, seconds, tools: [...st.values()], toolChanges: p.toolChanges, bounds: b, removed, stock };
  if (o.target) {
    const g = o.target; let n = 0, good = 0, gouge = 0, left = 0; const sx = size.x / stock.nx, sy = size.y / stock.ny;
    for (let j = 0; j < stock.ny; j++) for (let i = 0; i < stock.nx; i++) {
      const u = Math.round(((i + 0.5) * sx - g.x0) / g.res), v = Math.round(((j + 0.5) * sy - g.y0) / g.res); if (u < 1 || v < 1 || u >= g.nx - 1 || v >= g.ny - 1) continue;
      const k = v * g.nx + u; if (!g.inside[k]) continue; n++;
      // Compare against the neighbourhood, so a steep wall that is half a cell off is not called a mistake.
      let lo = Infinity, hi = -Infinity; for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) { const z = g.z[k + a * g.nx + c]; if (z < lo) lo = z; if (z > hi) hi = z; }
      const h = stock.h[j * stock.nx + i]; if (h < lo) gouge = Math.max(gouge, lo - h); if (h > hi) left = Math.max(left, h - hi); if (h >= lo - 0.1 && h <= hi + 0.1) good++;
    }
    r.fit = { within: n ? good / n : 0, gouge, leftover: left };
    if (gouge > 0.15) { issues.push({ severity: 'error', title: 'Cuts into the part', detail: `The bit removes up to ${gouge.toFixed(2)} mm more than the model allows.` }); r.ok = false; }
  }
  return r;
}
