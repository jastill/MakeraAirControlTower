import { XMLParser } from 'fast-xml-parser';
import svgpath from 'svgpath';
import { area, flattenCubic, union, bbox, joinLines, type Pt, type Region } from '../geom.ts';
import { splitOutline, type Artwork } from './artwork.ts';
import { textToRegion } from '../fonts.ts';

type Style = Record<string, string>;
type M = number[];
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const app = (m: M, [x, y]: Pt): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function parseTransform(s?: string): M {
  let m = ID;
  if (!s) return m;
  for (const [, fn, args] of s.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const a = args.split(/[\s,]+/).filter(Boolean).map(Number);
    const c = (d: number) => Math.cos((d * Math.PI) / 180), n = (d: number) => Math.sin((d * Math.PI) / 180), t = (d: number) => Math.tan((d * Math.PI) / 180);
    let k: M = ID;
    if (fn === 'matrix' && a.length === 6) k = a;
    else if (fn === 'translate') k = [1, 0, 0, 1, a[0], a[1] ?? 0];
    else if (fn === 'scale') k = [a[0], 0, 0, a[1] ?? a[0], 0, 0];
    else if (fn === 'rotate') { k = [c(a[0]), n(a[0]), -n(a[0]), c(a[0]), 0, 0]; if (a.length > 2) k = mul(mul([1, 0, 0, 1, a[1], a[2]], k), [1, 0, 0, 1, -a[1], -a[2]]); }
    else if (fn === 'skewX') k = [1, 0, t(a[0]), 1, 0, 0];
    else if (fn === 'skewY') k = [1, t(a[0]), 0, 1, 0, 0];
    m = mul(m, k);
  }
  return m;
}
const UNIT: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96, q: 0.25 };
function len(s: string | undefined): number | undefined {
  const m = /^\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*([a-z]*)\s*$/i.exec(s ?? '');
  const u = m && UNIT[m[2].toLowerCase()];
  return m && u ? parseFloat(m[1]) * u : undefined;
}
const num = (s: any, d = 0) => { const v = parseFloat(s); return Number.isFinite(v) ? v : d; };
/** A length attribute in user units (96 per inch). */
const uu = (s: any, d = 0) => { const v = len(s); return v === undefined ? num(s, d) : v / UNIT.px; };

export function flattenPath(d: string, m: M, tol: number): { pts: Pt[]; closed: boolean }[] {
  const p = svgpath(d);
  if (p.err) throw new Error(`Bad SVG path: ${p.err}`);
  const out: { pts: Pt[]; closed: boolean }[] = [];
  let cur: Pt[] = [], pos: Pt = [0, 0], start: Pt = [0, 0], lastC: Pt | null = null, lastQ: Pt | null = null;
  const push = (closed: boolean) => { if (cur.length > 1) out.push({ pts: cur, closed }); cur = []; };
  const cubic = (a: Pt, b: Pt, e: Pt) => { if (!cur.length) cur.push(app(m, pos)); flattenCubic(cur, app(m, pos), app(m, a), app(m, b), app(m, e), tol); pos = e; };
  const quad = (q: Pt, e: Pt) => cubic([pos[0] + (2 / 3) * (q[0] - pos[0]), pos[1] + (2 / 3) * (q[1] - pos[1])], [e[0] + (2 / 3) * (q[0] - e[0]), e[1] + (2 / 3) * (q[1] - e[1])], e);
  const line = (e: Pt) => { if (!cur.length) cur.push(app(m, pos)); cur.push(app(m, e)); pos = e; };
  p.abs().unarc().iterate((s: any[]) => {
    const c = s[0]; let nc: Pt | null = null, nq: Pt | null = null;
    if (c === 'M') { push(false); pos = start = [s[1], s[2]]; }
    else if (c === 'L') line([s[1], s[2]]);
    else if (c === 'H') line([s[1], pos[1]]);
    else if (c === 'V') line([pos[0], s[1]]);
    else if (c === 'C') { nc = [s[3], s[4]]; cubic([s[1], s[2]], nc, [s[5], s[6]]); }
    else if (c === 'S') { const a: Pt = lastC ? [2 * pos[0] - lastC[0], 2 * pos[1] - lastC[1]] : pos; nc = [s[1], s[2]]; cubic(a, nc, [s[3], s[4]]); }
    else if (c === 'Q') { nq = [s[1], s[2]]; quad(nq, [s[3], s[4]]); }
    else if (c === 'T') { nq = lastQ ? [2 * pos[0] - lastQ[0], 2 * pos[1] - lastQ[1]] : pos; quad(nq, [s[1], s[2]]); }
    else if (c === 'Z' || c === 'z') { push(true); pos = start; }
    lastC = nc; lastQ = nq;
  });
  push(false);
  return out;
}

export function importSvg(text: string, opts: { fontId?: string } = {}): Artwork {
  const warnings: string[] = [];
  const xml = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', trimValues: false, parseTagValue: false, processEntities: true }).parse(text);
  const tag = (n: any) => Object.keys(n).find((k) => k !== ':@')!;
  const root = xml.find((n: any) => tag(n)?.replace(/^\w+:/, '') === 'svg');
  if (!root) throw new Error('This file has no <svg> element, so it is not a drawing I can read.');
  const ra = root[':@'] ?? {};
  const vb = (ra.viewBox ?? '').split(/[\s,]+/).map(Number);
  const hasVb = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
  let k = UNIT.px;
  const w = len(ra.width), h = len(ra.height);
  if (hasVb && w) k = h ? Math.min(w / vb[2], h / vb[3]) : w / vb[2];
  if (!w || !/(mm|cm|in|pt|pc)\s*$/i.test(ra.width ?? '')) warnings.push('The SVG does not state a real size, so I assumed 96 units per inch. Check the size before cutting.');
  const base: M = [k, 0, 0, -k, hasVb ? -vb[0] * k : 0, hasVb ? vb[1] * k : 0];

  const ids = new Map<string, any>(), css: { sel: string; style: Style }[] = [];
  const decl = (s = ''): Style => Object.fromEntries(s.split(';').map((d) => d.split(':').map((x) => x.trim())).filter((d) => d.length === 2 && d[0]));
  const textOf = (n: any): string => (n['#text'] ?? '') + (Array.isArray(n[tag(n)]) ? n[tag(n)].map(textOf).join('') : '');
  (function scan(nodes: any[]) {
    for (const n of nodes) {
      const t = tag(n); if (!t || t === '#text') continue;
      if (n[':@']?.id) ids.set(n[':@'].id, n);
      if (t === 'style') for (const [, sels, body] of textOf(n).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g))
        for (const sel of sels.split(',')) css.push({ sel: sel.trim(), style: decl(body) });
      if (Array.isArray(n[t])) scan(n[t]);
    }
  })([root]);

  const fills: Region[] = []; const lines: Pt[][] = [];
  let textCount = 0, images = 0;
  const TOL = 0.01;
  const addFill = (rings: Pt[][], evenOdd: boolean) => { const r = union(rings.filter((r) => r.length > 2), [], evenOdd); if (r.length) fills.push(r); };

  const walk = (n: any, m: M, inherited: Style, depth: number) => {
    const t = tag(n); if (!t || t === '#text' || depth > 60) return;
    const name = t.replace(/^\w+:/, ''), a = n[':@'] ?? {};
    if (['defs', 'symbol', 'clipPath', 'mask', 'marker', 'pattern', 'style', 'metadata', 'title', 'desc', 'namedview', 'script'].includes(name)) return;
    const st: Style = { ...inherited };
    for (const p of ['fill', 'stroke', 'stroke-width', 'fill-rule', 'display', 'visibility', 'font-size', 'font-family', 'font-weight', 'text-anchor']) if (a[p] !== undefined) st[p] = String(a[p]);
    const cls = (a.class ?? '').split(/\s+/);
    for (const c of css) if (c.sel === name || c.sel === '*' || (c.sel[0] === '.' && cls.includes(c.sel.slice(1))) || (c.sel[0] === '#' && a.id === c.sel.slice(1))) Object.assign(st, c.style);
    Object.assign(st, decl(a.style));
    if (st.display === 'none' || st.visibility === 'hidden') return;
    let mm = mul(m, parseTransform(a.transform));
    const kids = Array.isArray(n[t]) ? n[t] : [];
    if (name === 'use') {
      const ref = ids.get(String(a.href ?? a['xlink:href'] ?? '').replace('#', ''));
      if (!ref) return;
      mm = mul(mm, [1, 0, 0, 1, uu(a.x), uu(a.y)]);
      if (tag(ref) === 'symbol') for (const c of ref.symbol) walk(c, mm, st, depth + 1); else walk(ref, mm, st, depth + 1);
      return;
    }
    if (name === 'svg' && depth) mm = mul(mm, [1, 0, 0, 1, uu(a.x), uu(a.y)]);
    if (['svg', 'g', 'a', 'switch'].includes(name)) { for (const c of kids) walk(c, mm, st, depth + 1); return; }
    if (name === 'image') { images++; return; }
    if (name === 'text') {
      const place = (node: any, s: Style, x: number, y: number) => {
        const str = textOf(node).replace(/\s+/g, ' ').trim(); if (!str) return;
        const size = uu(s['font-size'], 16);
        const r = textToRegion(str, { fontId: opts.fontId, family: s['font-family'], bold: /bold|[6-9]00/.test(s['font-weight'] ?? ''), size: 1, tol: TOL / Math.max(1e-6, k * size), anchor: s['text-anchor'] });
        if (r.substituted) warnings.push(`The font "${s['font-family'] ?? 'default'}" is not on this computer, so "${str.slice(0, 30)}" uses ${r.fontName}. Convert the text to outlines in your drawing program to keep the original letters.`);
        addFill(r.region.map((ring) => ring.map(([px, py]) => app(mm, [x + px * size, y - py * size]))), false);
        textCount++;
      };
      const x = uu(String(a.x ?? '').split(/[\s,]+/)[0]), y = uu(String(a.y ?? '').split(/[\s,]+/)[0]);
      const spans = kids.filter((c: any) => tag(c) === 'tspan' && (c[':@']?.x !== undefined || c[':@']?.y !== undefined || c[':@']?.dy !== undefined));
      if (spans.length) { let cy = y; for (const s of spans) { const sa = s[':@'] ?? {}; cy = sa.y !== undefined ? uu(sa.y) : cy + uu(sa.dy); place(s, { ...st, ...decl(sa.style), ...(sa['font-size'] ? { 'font-size': sa['font-size'] } : {}) }, sa.x !== undefined ? uu(sa.x) : x, cy); } }
      else place(n, st, x, y);
      return;
    }
    let d = '';
    if (name === 'path') d = a.d ?? '';
    else if (name === 'rect') {
      const [x, y, W, H] = [uu(a.x), uu(a.y), uu(a.width), uu(a.height)]; if (!W || !H) return;
      const rx = Math.min(W / 2, uu(a.rx, uu(a.ry))), ry = Math.min(H / 2, uu(a.ry, uu(a.rx)));
      d = rx && ry ? `M${x + rx} ${y}H${x + W - rx}A${rx} ${ry} 0 0 1 ${x + W} ${y + ry}V${y + H - ry}A${rx} ${ry} 0 0 1 ${x + W - rx} ${y + H}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + H - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z` : `M${x} ${y}H${x + W}V${y + H}H${x}Z`;
    } else if (name === 'circle' || name === 'ellipse') {
      const rx = uu(a.rx, uu(a.r)), ry = uu(a.ry, uu(a.r)), x = uu(a.cx), y = uu(a.cy); if (!rx || !ry) return;
      d = `M${x - rx} ${y}A${rx} ${ry} 0 1 0 ${x + rx} ${y}A${rx} ${ry} 0 1 0 ${x - rx} ${y}Z`;
    } else if (name === 'line') d = `M${uu(a.x1)} ${uu(a.y1)}L${uu(a.x2)} ${uu(a.y2)}`;
    else if (name === 'polyline' || name === 'polygon') { const v = String(a.points ?? '').trim().split(/[\s,]+/); if (v.length > 3) d = 'M' + v.join(' ') + (name === 'polygon' ? 'Z' : ''); }
    if (!d) return;
    const subs = flattenPath(d, mm, TOL);
    const isFilled = st.fill !== 'none' && st.fill !== 'transparent' && name !== 'line';
    if (isFilled) addFill(subs.map((s) => s.pts), st['fill-rule'] === 'evenodd');
    if ((st.stroke && st.stroke !== 'none') || !isFilled) for (const s of subs) lines.push(s.closed ? [...s.pts, s.pts[0]] : s.pts);
  };
  walk(root, base, {}, 0);
  if (images) warnings.push(`${images} embedded picture${images > 1 ? 's were' : ' was'} skipped. Only shapes and text can be cut.`);
  const j = joinLines(lines);
  // A filled shape behind everything else is the board, not something to carve.
  let backdrop: Region = [];
  if (fills.length > 1) {
    const all = bbox(fills.flat()), i = fills.findIndex((f) => { const b = bbox(f); return b.minX <= all.minX + 0.01 && b.minY <= all.minY + 0.01 && b.maxX >= all.maxX - 0.01 && b.maxY >= all.maxY - 0.01 && f.filter((r) => area(r) > 0).length === 1; });
    if (i >= 0) backdrop = fills.splice(i, 1)[0].filter((r) => area(r) > 0);
  }
  let filled = union(fills.flat());
  if (!filled.length && !j.closed.length && !j.open.length) throw new Error('No shapes or text found in this SVG.');
  const loose = !filled.length;
  const split = splitOutline([...backdrop, ...j.closed], loose ? [] : filled);
  if (loose) filled = split.inside;
  return { kind: 'artwork', region: filled, outline: split.outline, lines: [...j.closed.filter((r) => r !== split.outline).map((r) => [...r, r[0]] as Pt[]), ...j.open], circles: [], warnings, box: bbox([...filled, ...(split.outline ? [split.outline] : []), ...j.closed, ...j.open]) };
}
