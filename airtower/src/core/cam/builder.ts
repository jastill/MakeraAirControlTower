import type { Pt, Ring } from '../geom.ts';
import { dist, pathLength } from '../geom.ts';

/** k: 0 rapid, 1 cutting move, 2 plunge. Z is measured from the top of the stock, so cuts are negative. */
export interface Move { k: 0 | 1 | 2; x: number; y: number; z: number }

export class PathBuilder {
  moves: Move[] = [];
  x = NaN; y = NaN; z: number;
  constructor(public safeZ: number, public clear = 1) { this.z = safeZ; }
  private put(k: 0 | 1 | 2, x: number, y: number, z: number) {
    if (Math.abs(x - this.x) < 1e-5 && Math.abs(y - this.y) < 1e-5 && Math.abs(z - this.z) < 1e-5) return;
    this.moves.push({ k, x, y, z }); this.x = x; this.y = y; this.z = z;
  }
  retract() { if (this.z < this.safeZ) this.put(0, this.x, this.y, this.safeZ); }
  /** Lift, travel over (x, y), then come down quickly to just above `surface`. */
  goTo(x: number, y: number, surface = 0) {
    if (dist([x, y], [this.x, this.y]) > 1e-4 || Number.isNaN(this.x)) { this.retract(); this.put(0, x, y, this.safeZ); }
    const z = Math.min(this.safeZ, surface + this.clear);
    if (z < this.z) this.put(0, x, y, z);
  }
  plunge(z: number) { this.put(z < this.z ? 2 : 1, this.x, this.y, z); }
  rapidZ(z: number) { this.put(0, this.x, this.y, z); }
  cut(x: number, y: number, z = this.z) { this.put(1, x, y, z); }
  path(p: Pt[], z = this.z) { for (const [x, y] of p) this.cut(x, y, z); }
}

export function startAt(ring: Ring, p: Pt): Ring {
  let b = 0, bd = Infinity;
  for (let i = 0; i < ring.length; i++) { const d = (ring[i][0] - p[0]) ** 2 + (ring[i][1] - p[1]) ** 2; if (d < bd) { bd = d; b = i; } }
  return ring.slice(b).concat(ring.slice(0, b));
}

/** Enter a closed ring by sliding down along it, then cut the full ring at depth. */
export function rampRing(b: PathBuilder, ring: Ring, zFrom: number, zTo: number, slope = Math.tan((4 * Math.PI) / 180)) {
  const total = pathLength(ring, true);
  const z0 = Math.min(b.z, zFrom + 0.2);
  let z = z0;
  if (b.z > z0) b.plunge(z0);
  let i = 0, guard = 0;
  const n = ring.length;
  const s = Math.max(slope, (z0 - zTo) / (total * 6)); // tiny rings: no more than six laps down
  while (z > zTo + 1e-6 && guard++ < 200000) {
    const a = ring[i % n], c = ring[(i + 1) % n], l = dist(a, c);
    const dz = l * s;
    if (z - dz >= zTo) { z -= dz; b.cut(c[0], c[1], z); i++; }
    else { const t = (z - zTo) / dz; z = zTo; b.cut(a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t, z); i++; b.cut(c[0], c[1], z); break; }
  }
  for (let j = 0; j <= n; j++) b.cut(ring[(i + j) % n][0], ring[(i + j) % n][1], zTo);
}
export const depths = (total: number, step: number): number[] => { const n = Math.max(1, Math.ceil(total / step - 1e-6)); return Array.from({ length: n }, (_, i) => -(total * (i + 1)) / n); };
