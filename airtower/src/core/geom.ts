import ClipperLib from 'clipper-lib';

export type Pt = [number, number];
/** Closed ring, last point is not repeated. */
export type Ring = Pt[];
/** A set of rings: outer rings run counter-clockwise, holes clockwise. */
export type Region = Ring[];
export interface Box { minX: number; minY: number; maxX: number; maxY: number }

const S = 10000;
const toC = (r: Pt[]) => r.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) }));
const fromC = (r: { X: number; Y: number }[]): Pt[] => r.map((p) => [p.X / S, p.Y / S]);

export function area(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}
export const regionArea = (g: Region) => g.reduce((s, r) => s + area(r), 0);

export function bbox(rings: Pt[][]): Box {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rings) for (const [x, y] of r) {
    if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
    if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
  }
  return b;
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export function pathLength(p: Pt[], closed = false): number {
  let l = 0;
  for (let i = 1; i < p.length; i++) l += dist(p[i - 1], p[i]);
  if (closed && p.length > 1) l += dist(p[p.length - 1], p[0]);
  return l;
}

function boolOp(op: number, a: Region, b: Region, fill = ClipperLib.PolyFillType.pftNonZero): Region {
  const c = new ClipperLib.Clipper();
  c.StrictlySimple = true;
  if (a.length) c.AddPaths(a.map(toC), ClipperLib.PolyType.ptSubject, true);
  if (b.length) c.AddPaths(b.map(toC), ClipperLib.PolyType.ptClip, true);
  const out: any = new ClipperLib.Paths();
  c.Execute(op, out, fill, fill);
  return out.map(fromC).filter((r: Ring) => r.length > 2);
}
export const union = (a: Region, b: Region = [], evenOdd = false) =>
  boolOp(ClipperLib.ClipType.ctUnion, a, b, evenOdd ? ClipperLib.PolyFillType.pftEvenOdd : undefined);
export const difference = (a: Region, b: Region) => (a.length ? boolOp(ClipperLib.ClipType.ctDifference, a, b) : []);
export const intersect = (a: Region, b: Region) => (a.length && b.length ? boolOp(ClipperLib.ClipType.ctIntersection, a, b) : []);

/** Grow (d > 0) or shrink (d < 0) a region with round corners. */
export function offset(g: Region, d: number, tol = 0.01): Region {
  if (!g.length) return [];
  if (Math.abs(d) < 1e-6) return g;
  const co = new ClipperLib.ClipperOffset(2, tol * S);
  co.AddPaths(g.map(toC), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const out: any = new ClipperLib.Paths();
  co.Execute(out, d * S);
  return ClipperLib.Clipper.CleanPolygons(out, 0.002 * S).map(fromC).filter((r: Ring) => r.length > 2);
}

/** Turn open lines into filled strokes of a given width. */
export function strokeLines(lines: Pt[][], width: number): Region {
  const co = new ClipperLib.ClipperOffset(2, 0.01 * S);
  for (const l of lines) if (l.length > 1) co.AddPath(toC(l), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etOpenRound);
  const out: any = new ClipperLib.Paths();
  co.Execute(out, (width / 2) * S);
  return out.map(fromC);
}

/** Split a region into islands: one outer ring plus the holes directly inside it. */
export function islands(g: Region): Region[] {
  const outers = g.filter((r) => area(r) > 0).map((r) => ({ r, a: area(r), holes: [] as Ring[] }));
  outers.sort((a, b) => a.a - b.a);
  for (const h of g) {
    if (area(h) >= 0) continue;
    const o = outers.find((o) => o.a > -area(h) && pointInRing(h[0], o.r));
    if (o) o.holes.push(h);
  }
  return outers.map((o) => [o.r, ...o.holes]);
}

export function pointInRing([x, y]: Pt, r: Ring): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
export function pointInRegion(p: Pt, g: Region): boolean {
  let c = false;
  for (const r of g) if (pointInRing(p, r)) c = !c;
  return c;
}

/** Fast distance to region edges, using a uniform bucket grid of segments. */
export class EdgeIndex {
  private cells = new Map<number, number[]>();
  private segs: number[] = [];
  private cell: number;
  private b: Box;
  private nx: number; private ny: number;
  constructor(g: Region) {
    this.b = bbox(g);
    const w = this.b.maxX - this.b.minX, h = this.b.maxY - this.b.minY;
    let n = 0;
    for (const r of g) n += r.length;
    this.cell = Math.max(0.05, Math.sqrt((w * h) / Math.max(1, n)), Math.max(w, h) / 1500);
    this.nx = Math.ceil(w / this.cell) + 1; this.ny = Math.ceil(h / this.cell) + 1;
    for (const r of g) for (let i = 0; i < r.length; i++) {
      const a = r[i], c = r[(i + 1) % r.length];
      const id = this.segs.length / 4;
      this.segs.push(a[0], a[1], c[0], c[1]);
      const x0 = this.ix(Math.min(a[0], c[0])), x1 = this.ix(Math.max(a[0], c[0]));
      const y0 = this.iy(Math.min(a[1], c[1])), y1 = this.iy(Math.max(a[1], c[1]));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const k = y * this.nx + x;
        const l = this.cells.get(k);
        if (l) l.push(id); else this.cells.set(k, [id]);
      }
    }
  }
  private ix(x: number) { return Math.floor((x - this.b.minX) / this.cell); }
  private iy(y: number) { return Math.floor((y - this.b.minY) / this.cell); }
  distance(p: Pt): number {
    const cx = this.ix(p[0]), cy = this.iy(p[1]);
    let best = Infinity;
    const far = Math.max(this.nx, this.ny, Math.abs(cx), Math.abs(cy)) + 2;
    for (let ring = 0; ring <= far; ring++) {
      if (best <= (ring - 1) * this.cell) break;
      for (let y = cy - ring; y <= cy + ring; y++) {
        const edge = y === cy - ring || y === cy + ring;
        for (let x = cx - ring; x <= cx + ring; x += edge || ring === 0 ? 1 : 2 * ring) {
          if (x < 0 || y < 0 || x > this.nx || y > this.ny) continue;
          const l = this.cells.get(y * this.nx + x);
          if (l) for (const id of l) best = Math.min(best, this.segDist(p, id));
        }
      }
    }
    return best;
  }
  private segDist([x, y]: Pt, id: number): number {
    const s = this.segs, i = id * 4;
    const dx = s[i + 2] - s[i], dy = s[i + 3] - s[i + 1];
    const l = dx * dx + dy * dy;
    let t = l ? ((x - s[i]) * dx + (y - s[i + 1]) * dy) / l : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(x - s[i] - t * dx, y - s[i + 1] - t * dy);
  }
}

/** Remove points that sit within tol of the straight line (Douglas-Peucker, any dimension). */
export function simplify<T extends number[]>(p: T[], tol: number): T[] {
  if (p.length < 3) return p;
  const keep = new Uint8Array(p.length);
  keep[0] = keep[p.length - 1] = 1;
  const stack: [number, number][] = [[0, p.length - 1]];
  const dim = p[0].length;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, wd = tol;
    let ll = 0;
    for (let k = 0; k < dim; k++) ll += (p[b][k] - p[a][k]) ** 2;
    for (let i = a + 1; i < b; i++) {
      let t = 0;
      if (ll) { for (let k = 0; k < dim; k++) t += (p[i][k] - p[a][k]) * (p[b][k] - p[a][k]); t = Math.max(0, Math.min(1, t / ll)); }
      let d = 0;
      for (let k = 0; k < dim; k++) d += (p[i][k] - p[a][k] - t * (p[b][k] - p[a][k])) ** 2;
      d = Math.sqrt(d);
      if (d > wd) { wd = d; worst = i; }
    }
    if (worst > 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
  return p.filter((_, i) => keep[i]);
}

/** Flatten a cubic Bezier, appending points after p0. */
export function flattenCubic(out: Pt[], p0: Pt, p1: Pt, p2: Pt, p3: Pt, tol = 0.01) {
  const d = Math.max(
    Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]),
    Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]));
  const n = Math.min(200, Math.max(1, Math.ceil(Math.sqrt((0.75 * d) / tol))));
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]]);
  }
}

/** Join open lines end to end, and report which became closed. DXF files often store shapes as loose lines. */
export function joinLines(lines: Pt[][], tol = 0.02): { closed: Ring[]; open: Pt[][] } {
  const closed: Ring[] = [], open: Pt[][] = [];
  const pool = lines.filter((l) => l.length > 1).map((l) => l.slice());
  const used = new Array(pool.length).fill(false);
  const key = (p: Pt) => [Math.round(p[0] / tol), Math.round(p[1] / tol)];
  const map = new Map<string, number[]>();
  pool.forEach((l, i) => { for (const p of [l[0], l[l.length - 1]]) { const k = key(p).join(); (map.get(k) ?? map.set(k, []).get(k)!).push(i); } });
  const find = (p: Pt) => {
    const [kx, ky] = key(p);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
      for (const i of map.get(`${kx + dx},${ky + dy}`) ?? [])
        if (!used[i] && (dist(pool[i][0], p) <= tol || dist(pool[i][pool[i].length - 1], p) <= tol)) return i;
    return -1;
  };
  for (let i = 0; i < pool.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let cur = pool[i];
    for (let pass = 0; pass < 2; pass++) {
      while (dist(cur[0], cur[cur.length - 1]) > tol || cur.length < 3) {
        const end = cur[cur.length - 1];
        const j = find(end);
        if (j < 0) break;
        used[j] = true;
        const n = dist(pool[j][0], end) <= tol ? pool[j] : pool[j].slice().reverse();
        cur = cur.concat(n.slice(1));
      }
      cur.reverse();
    }
    if (cur.length > 3 && dist(cur[0], cur[cur.length - 1]) <= tol) closed.push(cur.slice(0, -1));
    else open.push(cur);
  }
  return { closed, open };
}
