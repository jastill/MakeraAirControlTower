import { Delaunay } from 'd3-delaunay';
import { dist, EdgeIndex, offset, pathLength, simplify, difference, type Pt, type Region } from '../geom.ts';
import { vDepth, vMaxDepth, type Tool } from '../tools.ts';
import { PathBuilder } from './builder.ts';
import { fillRings } from './ops2d.ts';

type P3 = [number, number, number];
/** Centre lines of a shape. Each point carries its distance to the nearest edge in the third value. */
export function medialAxis(region: Region): P3[][] {
  if (!region.length) return [];
  let per = 0; for (const r of region) per += pathLength(r, true);
  const h = Math.max(0.04, per / 60000);
  const px: number[] = [], tx: number[] = [], ty: number[] = [], ringStart: number[] = [], ringOf: number[] = [];
  const corners: { p: Pt; i: number }[] = [];
  region.forEach((r, ri) => {
    ringStart.push(px.length / 2);
    const n = r.length;
    for (let i = 0; i < n; i++) {
      const a = r[(i + n - 1) % n], p = r[i], c = r[(i + 1) % n];
      const l0 = dist(a, p) || 1, l1 = dist(p, c) || 1;
      const ux = (p[0] - a[0]) / l0, uy = (p[1] - a[1]) / l0, vx = (c[0] - p[0]) / l1, vy = (c[1] - p[1]) / l1;
      const turn = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      if (turn > 0.42) corners.push({ p, i: px.length / 2 });
      px.push(p[0], p[1]); tx.push(ux + vx); ty.push(uy + vy); ringOf.push(ri);
      const m = Math.ceil(l1 / h);
      for (let k = 1; k < m; k++) { px.push(p[0] + ((c[0] - p[0]) * k) / m, p[1] + ((c[1] - p[1]) * k) / m); tx.push(vx); ty.push(vy); ringOf.push(ri); }
    }
  });
  ringStart.push(px.length / 2);
  const del = new Delaunay(Float64Array.from(px)), { triangles: T, halfedges: H } = del;
  const nt = T.length / 3, cx = new Float64Array(nt), cy = new Float64Array(nt), rr = new Float64Array(nt), inside = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
    const ax = px[2 * a], ay = px[2 * a + 1], dx = px[2 * b] - ax, dy = px[2 * b + 1] - ay, ex = px[2 * c] - ax, ey = px[2 * c + 1] - ay;
    const ab = 2 * (dx * ey - dy * ex); if (Math.abs(ab) < 1e-14) continue;
    const bl = dx * dx + dy * dy, cl = ex * ex + ey * ey;
    const ox = (ey * bl - dy * cl) / ab, oy = (dx * cl - ex * bl) / ab;
    cx[t] = ax + ox; cy[t] = ay + oy; rr[t] = Math.hypot(ox, oy);
    // Interior lies to the left of every edge, so the nearest edge tells which side we are on.
    let s = 0; for (const v of [a, b, c]) { const l = Math.hypot(tx[v], ty[v]) || 1; s += (tx[v] * (cy[t] - px[2 * v + 1]) - ty[v] * (cx[t] - px[2 * v])) / l; }
    inside[t] = s > 0 ? 1 : 0;
  }
  const adj = new Map<number, number[]>(), nodes: P3[] = [], id = new Map<number, number>();
  const node = (t: number) => { let n = id.get(t); if (n === undefined) { n = nodes.length; nodes.push([cx[t], cy[t], rr[t]]); id.set(t, n); } return n; };
  const link = (a: number, b: number) => { (adj.get(a) ?? adj.set(a, []).get(a)!).push(b); (adj.get(b) ?? adj.set(b, []).get(b)!).push(a); };
  const near = new Map<number, number[]>();
  for (let e = 0; e < H.length; e++) {
    const f = H[e]; if (f <= e) continue;
    const t1 = (e / 3) | 0, t2 = (f / 3) | 0; if (!inside[t1] || !inside[t2]) continue;
    const p = T[e], q = T[e % 3 === 2 ? e - 2 : e + 1], ring = ringOf[p];
    const d = Math.hypot(px[2 * p] - px[2 * q], px[2 * p + 1] - px[2 * q + 1]);
    if (d < 0.4 * Math.min(rr[t1], rr[t2])) continue;
    if (ring === ringOf[q]) { const n = ringStart[ring + 1] - ringStart[ring], k = Math.abs(p - q); if (Math.min(k, n - k) <= 1) continue; }
    const a = node(t1), b = node(t2);
    if (a === b) continue;
    link(a, b);
    for (const s of [p, q]) (near.get(s) ?? near.set(s, []).get(s)!).push(a, b);
  }
  // Run each branch all the way up into its sharp corner.
  const idx = new EdgeIndex(region);
  for (const c of corners) {
    const ring = ringOf[c.i], s = ringStart[ring], n = ringStart[ring + 1] - s;
    let best = -1, bd = Infinity;
    for (let k = -4; k <= 4; k++) for (const m of near.get(s + ((c.i - s + k + n) % n)) ?? []) { const d = Math.hypot(nodes[m][0] - c.p[0], nodes[m][1] - c.p[1]); if (d < bd) { bd = d; best = m; } }
    if (best >= 0 && bd < 12 * h) { nodes.push([c.p[0], c.p[1], 0]); link(best, nodes.length - 1); }
  }
  for (const n of nodes) if (n[2]) n[2] = Math.min(n[2], idx.distance([n[0], n[1]]));
  // Walk the graph into long chains.
  const seen = new Set<string>(), key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`), chains: P3[][] = [];
  const walk = (from: number) => {
    let cur = from, prev = -1; const c: P3[] = [nodes[cur]];
    for (;;) {
      const opts = (adj.get(cur) ?? []).filter((n) => !seen.has(key(cur, n))); if (!opts.length) break;
      let nx = opts[0];
      if (prev >= 0 && opts.length > 1) { const dir = (n: number) => { const ax = nodes[cur][0] - nodes[prev][0], ay = nodes[cur][1] - nodes[prev][1], bx = nodes[n][0] - nodes[cur][0], by = nodes[n][1] - nodes[cur][1]; return (ax * bx + ay * by) / ((Math.hypot(ax, ay) * Math.hypot(bx, by)) || 1); }; nx = opts.reduce((m, n) => (dir(n) > dir(m) ? n : m)); }
      seen.add(key(cur, nx)); c.push(nodes[nx]); prev = cur; cur = nx;
    }
    if (c.length > 1) chains.push(c);
  };
  const ks = [...adj.keys()];
  for (const k of ks) if (adj.get(k)!.length === 1) walk(k);
  for (const k of ks) if (adj.get(k)!.length > 2) while (adj.get(k)!.some((n) => !seen.has(key(k, n)))) walk(k);
  for (const k of ks) if (adj.get(k)!.some((n) => !seen.has(key(k, n)))) walk(k);
  return chains.map((c) => simplify(c, 0.004)).filter((c) => c.length > 1);
}

export interface VcarveOpts { region: Region; tool: Tool; maxDepth: number; stepdown: number; safeZ: number; /** flat bit that has already cleared the wide areas */ clearedBy?: Tool | null; chains?: P3[][] }
export interface VcarveResult { moves: PathBuilder; deepest: number; flat: Region; /** share of the centre line narrower than the bit tip */ lost: number }

export const vcarveLimit = (tool: Tool, maxDepth: number) => Math.min(maxDepth, vMaxDepth(tool));
/** Area where the carving reaches the depth limit and gets a flat floor. */
export function vcarveFlat(region: Region, tool: Tool, maxDepth: number): Region {
  const D = vcarveLimit(tool, maxDepth);
  return offset(region, -(D * Math.tan(((tool.angle! / 2) * Math.PI) / 180) + (tool.tip ?? 0) / 2));
}

export function vcarve(o: VcarveOpts): VcarveResult {
  const D = vcarveLimit(o.tool, o.maxDepth), tip = (o.tool.tip ?? 0) / 2;
  const wMax = D * Math.tan(((o.tool.angle! / 2) * Math.PI) / 180) + tip;
  const chains = o.chains ?? medialAxis(o.region);
  let total = 0, lost = 0, deepest = 0;
  const paths: P3[][] = [];
  for (const c of chains) {
    let cur: P3[] = [];
    const flush = () => { if (cur.length > 1) paths.push(cur); cur = []; };
    for (let i = 1; i < c.length; i++) {
      const a = c[i - 1], b = c[i], l = Math.hypot(a[0] - b[0], a[1] - b[1]); total += l;
      if (a[2] < tip * 0.98 && b[2] < tip * 0.98) lost += l;
      // Centre lines inside the flat floor are replaced by the outline of the floor below.
      if (a[2] >= wMax && b[2] >= wMax) { flush(); continue; }
      const p = clip(a, b, wMax), za = -vDepth(o.tool, p[0][2]), zb = -vDepth(o.tool, p[1][2]);
      if (!cur.length) cur.push([p[0][0], p[0][1], za]);
      cur.push([p[1][0], p[1][1], zb]);
      deepest = Math.max(deepest, -za, -zb);
      if (b[2] >= wMax) flush();
    }
    flush();
  }
  const flat = vcarveFlat(o.region, o.tool, o.maxDepth);
  const rings: Pt[][] = flat.map((r) => simplify([...r, r[0]], 0.004));
  if (flat.length) {
    deepest = D;
    const R = o.clearedBy ? o.clearedBy.diameter / 2 : 0;
    const rest = R ? difference(offset(flat, -0.02), offset(offset(flat, -R - 0.05), R)) : offset(flat, -0.02);
    const step = Math.max(o.tool.tip ?? 0, 0.2) * 0.8;
    for (const g of fillRings(rest, step)) for (const r of g) if (pathLength(r, true) > 0.3) rings.push([...r, r[0]]);
  }
  const b = new PathBuilder(o.safeZ);
  const items: P3[][] = [...paths, ...rings.map((r) => r.map(([x, y]) => [x, y, -D] as P3))];
  const passes = Math.max(1, Math.ceil(deepest / o.stepdown - 1e-6));
  // Finish each letter through all its passes before moving far away.
  const left = items.map((p) => ({ p, deep: Math.max(...p.map((q) => -q[2])) })).filter((i) => i.deep > 0.005);
  while (left.length) {
    let bi = 0, bd = Infinity, flip = false;
    for (let i = 0; i < left.length; i++) { const p = left[i].p, q = p[p.length - 1], x = b.x || 0, y = b.y || 0; const d0 = Math.hypot(p[0][0] - x, p[0][1] - y), d1 = Math.hypot(q[0] - x, q[1] - y); if (d0 < bd) { bd = d0; bi = i; flip = false; } if (d1 < bd) { bd = d1; bi = i; flip = true; } }
    const it = left.splice(bi, 1)[0]; let p = flip ? it.p.slice().reverse() : it.p;
    for (let k = 1; k <= passes; k++) {
      const top = -(k - 1) * o.stepdown, floor = -k * o.stepdown;
      if (it.deep <= -top + 1e-6) break;
      for (const run of runs(p, top, floor)) {
        const s = run[0], joined = Math.hypot(s[0] - b.x, s[1] - b.y) < 0.02;
        if (!joined) b.goTo(s[0], s[1], top);
        b.plunge(s[2]);
        for (const q of run.slice(1)) b.cut(q[0], q[1], q[2]);
      }
      p = p.slice().reverse();
    }
  }
  b.retract();
  return { moves: b, deepest, flat, lost: total ? lost / total : 0 };
}
function clip(a: P3, b: P3, w: number): [P3, P3] {
  const at = (t: number): P3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, w];
  if (a[2] > w) return [at((w - a[2]) / (b[2] - a[2])), b];
  if (b[2] > w) return [a, at((w - a[2]) / (b[2] - a[2]))];
  return [a, b];
}
/** Parts of a path deeper than `top`, clamped to `floor`. */
function runs(p: P3[], top: number, floor: number): P3[][] {
  const out: P3[][] = []; let cur: P3[] = [];
  const cz = (q: P3): P3 => [q[0], q[1], Math.max(q[2], floor)];
  const cross = (a: P3, b: P3, z: number): P3 => { const t = (z - a[2]) / (b[2] - a[2]); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z]; };
  for (let i = 0; i < p.length; i++) {
    const q = p[i], a = p[i - 1];
    if (a) {
      const zs = [top, floor].filter((z) => (a[2] - z) * (q[2] - z) < 0).sort((m, n) => (a[2] > q[2] ? n - m : m - n));
      for (const z of zs) { const c = cross(a, q, z); if (z === top) { if (a[2] > top) cur = [c]; else { cur.push(c); if (cur.length > 1) out.push(cur); cur = []; } } else if (cur.length) cur.push(c); }
    }
    if (q[2] <= top) cur.push(cz(q)); else { if (cur.length > 1) out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}
