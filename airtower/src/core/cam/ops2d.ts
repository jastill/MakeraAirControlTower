import { area, dist, islands, offset, pathLength, simplify, type Pt, type Region, type Ring } from '../geom.ts';
import type { Tool } from '../tools.ts';
import { depths, PathBuilder, rampRing, startAt } from './builder.ts';

/** Concentric rings filling an area the tool centre may visit, innermost first. */
export function fillRings(centre: Region, step: number): Ring[][] {
  return islands(centre).map((isl) => {
    const levels: Ring[] = [];
    let cur: Region = isl;
    for (let i = 0; cur.length && i < 5000; i++) {
      levels.push(...cur.map((r) => simplify([...r, r[0]], 0.004).slice(0, -1)).filter((r) => r.length > 2));
      cur = offset(cur, -step);
    }
    return levels.reverse();
  });
}
const nearest = (ring: Ring, p: Pt) => Math.min(...ring.map((q) => dist(q, p)));

/** Clear a set of rings at one depth, sliding between neighbours that are close enough to stay in cleared material. */
export function clearRings(b: PathBuilder, groups: Ring[][], zPrev: number, z: number, step: number) {
  const left = groups.slice();
  while (left.length) {
    const here: Pt = [Number.isNaN(b.x) ? 0 : b.x, Number.isNaN(b.y) ? 0 : b.y];
    let gi = 0, gd = Infinity;
    left.forEach((g, i) => { const d = g.length ? nearest(g[0], here) : 0; if (d < gd) { gd = d; gi = i; } });
    const rings = left.splice(gi, 1)[0].slice();
    let first = true;
    while (rings.length) {
      let ri = 0;
      if (!first) { let bd = Infinity; const lim = Math.min(rings.length, 40); for (let i = 0; i < lim; i++) { const d = nearest(rings[i], [b.x, b.y]); if (d < bd - 1e-6) { bd = d; ri = i; } } if (bd > step * 1.5) ri = 0; }
      const ring = startAt(rings.splice(ri, 1)[0], [b.x || 0, b.y || 0]);
      const near = !first && dist(ring[0], [b.x, b.y]) <= step * 1.5 && b.z <= z + 1e-6;
      if (near) { b.path([...ring, ring[0]], z); }
      else { b.goTo(ring[0][0], ring[0][1], zPrev); rampRing(b, ring, zPrev, z); }
      first = false;
    }
  }
}

export interface PocketOpts { region: Region; depth: number; startDepth?: number; tool: Tool; stepdown: number; stepover?: number; safeZ: number; allowance?: number }
export function pocket(o: PocketOpts): PathBuilder {
  const R = o.tool.diameter / 2, step = o.tool.diameter * (o.stepover ?? 0.4);
  const centre = offset(o.region, -(R + (o.allowance ?? 0)));
  const b = new PathBuilder(o.safeZ);
  const groups = fillRings(centre, step), top = o.startDepth ?? 0;
  let prev = -top;
  for (const d of depths(o.depth - top, o.stepdown)) { clearRings(b, groups, prev, -top + d, step); prev = -top + d; }
  b.retract();
  return b;
}

export interface ProfileOpts { region: Region; side: 'outside' | 'inside' | 'on'; depth: number; tool: Tool; stepdown: number; safeZ: number; tabs?: { count: number; width: number; height: number } | null; holesInside?: boolean }
export function profile(o: ProfileOpts): PathBuilder {
  const R = o.tool.diameter / 2, b = new PathBuilder(o.safeZ);
  const rings = o.side === 'on' ? o.region : offset(o.region, o.side === 'outside' ? R : -R);
  // Holes first, then outlines, so nothing is cut free before it is finished.
  let todo = rings.map((r) => simplify([...r, r[0]], 0.004).slice(0, -1)).sort((a, c) => (area(a) > 0 ? 1 : 0) - (area(c) > 0 ? 1 : 0));
  const zs = depths(o.depth, o.stepdown);
  while (todo.length) {
    const holes = todo.some((r) => area(r) < 0);
    const pick = todo.filter((r) => area(r) < 0 === holes);
    const here: Pt = [b.x || 0, b.y || 0];
    const r0 = pick.reduce((m, r) => (nearest(r, here) < nearest(m, here) ? r : m), pick[0]);
    todo = todo.filter((r) => r !== r0);
    // Climb milling: material on the right of travel for a clockwise spindle.
    let ring = startAt(area(r0) > 0 === (o.side !== 'inside') ? r0.slice().reverse() : r0, here);
    const L = pathLength(ring, true), t = o.tabs;
    const n = t && L > 3 * (t.width + o.tool.diameter) ? Math.min(t.count, Math.floor(L / (3 * (t.width + o.tool.diameter)))) : 0;
    const tabZ = t ? -o.depth + t.height : -Infinity;
    if (n) ring = splitForTabs(ring, n, t!.width + o.tool.diameter);
    let prev = 0;
    b.goTo(ring[0][0], ring[0][1], 0);
    for (const z of zs) {
      if (n && z < tabZ - 1e-6) tabRing(b, ring as TabRing, z, tabZ);
      else rampRing(b, ring, prev, z);
      prev = z;
      // The ramp ends partway round, so the next pass carries on from there.
      if (dist([b.x, b.y], ring[0]) > 0.01) { ring = n ? rotateTabs(ring as TabRing, [b.x, b.y]) : startAt(ring, [b.x, b.y]); }
    }
    b.retract();
  }
  return b;
}
type TabRing = Ring & { tab?: boolean[] };
function rotateTabs(ring: TabRing, p: Pt): TabRing {
  let k = 0, bd = Infinity; ring.forEach((q, i) => { const d = dist(q, p); if (d < bd) { bd = d; k = i; } });
  const r = ring.slice(k).concat(ring.slice(0, k)) as TabRing; r.tab = ring.tab!.slice(k).concat(ring.tab!.slice(0, k)); return r;
}
/** Insert points at tab edges. tab[i] says the edge leaving point i crosses a tab. */
function splitForTabs(ring: Ring, n: number, width: number): TabRing {
  const L = pathLength(ring, true), spans = Array.from({ length: n }, (_, i) => { const c = (L * (i + 0.5)) / n; return [c - width / 2, c + width / 2]; });
  const cuts = spans.flat(), out: TabRing = [], tab: boolean[] = []; let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], c = ring[(i + 1) % ring.length], l = dist(a, c);
    const ts = [0, ...cuts.filter((x) => x > s + 1e-6 && x < s + l - 1e-6).map((x) => (x - s) / l).sort((x, y) => x - y)];
    ts.forEach((t, j) => { out.push([a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t]); const mid = s + (l * (t + (ts[j + 1] ?? 1))) / 2; tab.push(spans.some(([p, q]) => mid > p && mid < q)); });
    s += l;
  }
  out.tab = tab; return out;
}
function tabRing(b: PathBuilder, ring: TabRing, z: number, tabZ: number) {
  const n = ring.length, slope = Math.tan((4 * Math.PI) / 180);
  let k = ring.tab!.findIndex((t) => !t); if (k < 0) k = 0;
  if (dist([b.x, b.y], ring[k]) > 1e-3) { for (let i = 0; i <= k; i++) b.cut(ring[i][0], ring[i][1], Math.max(b.z, tabZ)); }
  let cz = Math.max(b.z, z);
  // Two laps: slide down on the first, reach full depth everywhere outside the tabs on the second.
  for (let j = 0; j < 2 * n; j++) {
    const i = (k + j) % n, c = ring[(i + 1) % n], l = dist(ring[i], c);
    if (ring.tab![i]) { if (b.z < tabZ) b.cut(b.x, b.y, tabZ); b.cut(c[0], c[1], Math.max(tabZ, b.z)); }
    else {
      const full = Math.max(z, cz - l * slope);
      if (b.z > cz + 1e-6) b.plunge(cz);
      cz = j < n ? full : z;
      if (j >= n && b.z > z + 1e-6) b.plunge(z);
      b.cut(c[0], c[1], cz);
    }
  }
}

/** Follow open or closed lines at a fixed depth. */
export function engrave(lines: Pt[][], depth: number, stepdown: number, safeZ: number): PathBuilder {
  const b = new PathBuilder(safeZ), left = lines.map((l) => simplify(l, 0.004)).filter((l) => l.length > 1);
  const zs = depths(depth, stepdown);
  while (left.length) {
    let bi = 0, bd = Infinity, flip = false;
    left.forEach((l, i) => { const h: Pt = [b.x || 0, b.y || 0]; const d0 = dist(l[0], h), d1 = dist(l[l.length - 1], h); if (d0 < bd) { bd = d0; bi = i; flip = false; } if (d1 < bd) { bd = d1; bi = i; flip = true; } });
    let l = left.splice(bi, 1)[0]; if (flip) l = l.slice().reverse();
    b.goTo(l[0][0], l[0][1], 0);
    for (const z of zs) { b.plunge(z); b.path(l, z); if (dist(l[0], l[l.length - 1]) > 1e-3) l = l.slice().reverse(); }
    b.retract();
  }
  return b;
}

export function drill(holes: Pt[], depth: number, tool: Tool, safeZ: number): PathBuilder {
  const b = new PathBuilder(safeZ), left = holes.slice(), peck = Math.max(0.5, tool.diameter * 1.5);
  while (left.length) {
    let bi = 0; left.forEach((h, i) => { if (dist(h, [b.x || 0, b.y || 0]) < dist(left[bi], [b.x || 0, b.y || 0])) bi = i; });
    const [x, y] = left.splice(bi, 1)[0];
    b.goTo(x, y, 0);
    for (let z = -peck; ; z -= peck) {
      const t = Math.max(z, -depth); b.plunge(t);
      if (t <= -depth) break;
      b.rapidZ(b.clear); b.rapidZ(t + 0.3);
    }
    b.retract();
  }
  return b;
}

/** Rows across a rectangle, for flattening the top of the stock. */
export function face(w: { minX: number; minY: number; maxX: number; maxY: number }, depth: number, tool: Tool, stepdown: number, safeZ: number): PathBuilder {
  const b = new PathBuilder(safeZ), R = tool.diameter / 2, step = tool.diameter * 0.6;
  let prev = 0;
  for (const z of depths(depth, stepdown)) {
    const n = Math.max(1, Math.ceil((w.maxY - w.minY) / step)); let dir = 1;
    b.retract();
    for (let i = 0; i <= n; i++) {
      const y = w.minY + ((w.maxY - w.minY) * i) / n, a = dir > 0 ? w.minX - R - 1 : w.maxX + R + 1, c = dir > 0 ? w.maxX + R + 1 : w.minX - R - 1;
      if (i === 0) { b.goTo(a, y, prev); b.plunge(z); } else b.cut(a, y, z);
      b.cut(c, y, z); dir = -dir;
    }
    prev = z;
  }
  b.retract(); return b;
}
