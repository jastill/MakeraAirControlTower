import * as dxfLib from 'dxf';
import { bbox, joinLines, union, type Pt, type Ring } from '../geom.ts';
import { textToRegion } from '../fonts.ts';
import { splitOutline, type Artwork } from './artwork.ts';

const lib: any = (dxfLib as any).default?.parseString ? (dxfLib as any).default : dxfLib;
/** $INSUNITS codes to millimetres. */
const UNITS: Record<number, number> = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 25.4e-6, 9: 0.0254, 10: 914.4, 13: 0.001, 14: 100 };

export function importDxf(text: string, opts: { fontId?: string } = {}): Artwork {
  if (text.startsWith('AutoCAD Binary DXF')) throw new Error('This is a binary DXF. In AutoCAD choose Save As, then "AutoCAD DXF", and keep the ASCII option.');
  const warnings: string[] = [];
  // The library can draw curves itself, but coarsely, so only its parser is used here.
  const parsed = lib.parseString(text);
  if (!parsed?.entities) throw new Error('This DXF could not be read.');
  const units = +parsed.header?.insUnits || 0;
  let k = UNITS[units];
  const measurement = +(/\$MEASUREMENT\s+70\s+(\d)/.exec(text)?.[1] ?? NaN);
  if (!k) { k = measurement === 0 ? 25.4 : 1; warnings.push(`The DXF does not state its units, so I read it as ${k === 1 ? 'millimetres' : 'inches'}. Check the size before cutting.`); }
  const ents = lib.denormalise(parsed);
  const off = new Set(Object.values(parsed.tables?.layers ?? {}).filter((l: any) => l.colorNumber < 0).map((l: any) => l.name));
  const lines: Pt[][] = [], circles: { c: Pt; r: number }[] = [], textRings: Ring[] = [];
  const skipped = new Map<string, number>();
  const xf = (p: Pt, ts: any[] = []): Pt => {
    let [x, y] = p;
    for (const t of [...ts].reverse()) {
      if (t.scaleX) x *= t.scaleX; if (t.scaleY) y *= t.scaleY;
      if (t.rotation) { const a = (t.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); [x, y] = [x * c - y * s, x * s + y * c]; }
      if (t.x) x += t.x; if (t.y) y += t.y;
      if (t.extrusionZ === -1) x = -x;
    }
    return [x * k, y * k];
  };
  const ellipse = (cx: number, cy: number, mx: number, my: number, ratio: number, a0: number, a1: number): Pt[] => {
    while (a1 <= a0 + 1e-9) a1 += 2 * Math.PI;
    const r = Math.hypot(mx, my) * k;
    const step = 2 * Math.acos(Math.max(0.5, 1 - 0.005 / Math.max(r, 0.01)));
    const n = Math.max(4, Math.min(720, Math.ceil((a1 - a0) / step)));
    return Array.from({ length: n + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / n; return [cx + Math.cos(a) * mx - Math.sin(a) * my * ratio, cy + Math.cos(a) * my + Math.sin(a) * mx * ratio]; });
  };
  const bulge = (a: any, b: any): Pt[] => {
    const B = a.bulge; if (!B) return [[b.x, b.y]];
    const th = 4 * Math.atan(B), dx = b.x - a.x, dy = b.y - a.y, c = Math.hypot(dx, dy);
    if (c < 1e-9) return [[b.x, b.y]];
    const r = c / 2 / Math.sin(th / 2), h = r * Math.cos(th / 2);
    const cx = (a.x + b.x) / 2 - (dy / c) * h, cy = (a.y + b.y) / 2 + (dx / c) * h, s = Math.atan2(a.y - cy, a.x - cx);
    const n = Math.max(2, Math.min(360, Math.ceil(Math.abs(th) / (2 * Math.acos(Math.max(0.5, 1 - 0.005 / Math.max(Math.abs(r) * k, 0.01)))))));
    return Array.from({ length: n }, (_, i) => (i === n - 1 ? [b.x, b.y] : [cx + Math.abs(r) * Math.cos(s + (th * (i + 1)) / n), cy + Math.abs(r) * Math.sin(s + (th * (i + 1)) / n)]) as Pt);
  };
  for (const e of ents) {
    if (off.has(e.layer)) continue;
    const T = (p: Pt[]) => { let q = p; if (e.extrusionZ === -1) q = q.map(([x, y]) => [-x, y]); return q.map((x) => xf(x, e.transforms)); };
    switch (e.type) {
      case 'LINE': lines.push(T([[e.start.x, e.start.y], [e.end.x, e.end.y]])); break;
      case 'CIRCLE': case 'ARC': {
        const full = e.type === 'CIRCLE';
        const p = T(ellipse(e.x, e.y, e.r, 0, 1, full ? 0 : e.startAngle, full ? 2 * Math.PI : e.endAngle));
        lines.push(p);
        if (full) { const b = bbox([p]); const w = b.maxX - b.minX, h = b.maxY - b.minY; if (Math.abs(w - h) < 0.01) circles.push({ c: [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2], r: w / 2 }); }
        break;
      }
      case 'ELLIPSE': lines.push(T(ellipse(e.x, e.y, e.majorX, e.majorY, e.axisRatio, e.startAngle ?? 0, e.endAngle ?? 2 * Math.PI))); break;
      case 'LWPOLYLINE': case 'POLYLINE': {
        const v = e.vertices ?? []; if (v.length < 2) break;
        const p: Pt[] = [[v[0].x, v[0].y]];
        for (let i = 1; i < v.length; i++) p.push(...bulge(v[i - 1], v[i]));
        if (e.closed) p.push(...bulge(v[v.length - 1], v[0]));
        lines.push(T(p)); break;
      }
      case 'SPLINE': {
        const p = bspline(e.degree, e.controlPoints, e.knots, e.weights, k);
        if (p.length > 1) lines.push(T(p)); else skipped.set('curve drawn through fit points', (skipped.get('curve drawn through fit points') ?? 0) + 1); break;
      }
      case 'TEXT': case 'MTEXT': {
        const s = String(e.string ?? '').replace(/\\P/g, ' ').replace(/\\[A-Za-z][^;\\]*;|[{}]/g, '').trim(); if (!s) break;
        const size = e.textHeight ?? e.nominalTextHeight ?? 2.5;
        const r = textToRegion(s, { fontId: opts.fontId, size: 1, capHeight: true, tol: 0.01 / (size * k) });
        const a = ((e.rotation ?? 0) * Math.PI) / 180;
        for (const ring of r.region) textRings.push(T(ring.map(([x, y]) => [e.x + size * (x * Math.cos(a) - y * Math.sin(a)), e.y + size * (x * Math.sin(a) + y * Math.cos(a))])));
        warnings.push(`The text "${s.slice(0, 30)}" was redrawn with ${r.fontName}. In AutoCAD, the TXTEXP command turns text into outlines and keeps the original letters.`);
        break;
      }
      case 'POINT': case 'VIEWPORT': break;
      default: skipped.set(e.type, (skipped.get(e.type) ?? 0) + 1);
    }
  }
  if (skipped.size) warnings.push(`Skipped items this app cannot cut: ${[...skipped].map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ')}.`);
  const j = joinLines(lines, 0.03);
  if (!j.closed.length && !j.open.length && !textRings.length) throw new Error('No lines, arcs or shapes found in this DXF.');
  if (j.open.length) warnings.push(`${j.open.length} line${j.open.length > 1 ? 's do' : ' does'} not close into a shape. ${j.open.length > 1 ? 'They' : 'It'} can be engraved, but not pocketed or cut out.`);
  const split = splitOutline(j.closed, textRings);
  let region = split.inside;
  if (textRings.length) region = union(region, union(textRings));
  return { kind: 'artwork', region, outline: split.outline, lines: [...j.closed.filter((r) => r !== split.outline).map((r) => [...r, r[0]] as Pt[]), ...j.open], circles, warnings, box: bbox([...region, ...j.closed, ...j.open]) };
}

function bspline(deg: number, cp: any[], knots: number[], w: number[] | undefined, k: number): Pt[] {
  if (!cp?.length || !knots || knots.length < cp.length + deg + 1) return (cp ?? []).map((p) => [p.x, p.y]);
  const at = (u: number, s: number): Pt => {
    const d = Array.from({ length: deg + 1 }, (_, j) => { const q = cp[j + s - deg], ww = w?.[j + s - deg] || 1; return [q.x * ww, q.y * ww, ww]; });
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
      const lo = knots[j + s - deg], hi = knots[j + 1 + s - r], a = hi > lo ? (u - lo) / (hi - lo) : 0;
      for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
    }
    return [d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]];
  };
  const out: Pt[] = [];
  for (let s = deg; s < cp.length; s++) {
    if (knots[s + 1] - knots[s] < 1e-12) continue;
    let l = 0; for (let i = s - deg; i < s; i++) l += Math.hypot(cp[i + 1].x - cp[i].x, cp[i + 1].y - cp[i].y) * k;
    const n = Math.max(4, Math.min(200, Math.ceil(l / 0.25)));
    for (let i = out.length ? 1 : 0; i <= n; i++) out.push(at(knots[s] + ((knots[s + 1] - knots[s]) * i) / n, s));
  }
  return out;
}
