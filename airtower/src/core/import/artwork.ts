import { area, bbox, pointInRing, union, type Box, type Pt, type Region, type Ring } from '../geom.ts';

/** 2D shapes in mm, y up. `outline` is the edge of the board when the drawing has a shape around everything else. */
export interface Artwork { kind: 'artwork'; region: Region; outline?: Ring; lines: Pt[][]; circles: { c: Pt; r: number }[]; warnings: string[]; box: Box }

/** Find a ring that surrounds everything else. The rest becomes filled shapes, with nested rings as holes. */
export function splitOutline(rings: Ring[], others: Ring[]): { outline?: Ring; inside: Region } {
  const all = [...rings, ...others];
  if (rings.length && all.length > 1) {
    const big = rings.reduce((m, r) => (Math.abs(area(r)) > Math.abs(area(m)) ? r : m)), b = bbox([big]);
    const rest = all.filter((r) => r !== big);
    const contains = rest.every((r) => { const c = bbox([r]); return c.minX >= b.minX - 1e-6 && c.maxX <= b.maxX + 1e-6 && c.minY >= b.minY - 1e-6 && c.maxY <= b.maxY + 1e-6 && pointInRing(r[0], big) && pointInRing(r[r.length >> 1], big); });
    if (contains) return { outline: big, inside: union(rings.filter((r) => r !== big), [], true) };
  }
  return { inside: union(rings, [], true) };
}
