import * as fontkit from 'fontkit';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, extname, join } from 'node:path';
import { flattenCubic, union, type Pt, type Region, type Ring } from './geom.ts';

export interface FontInfo { id: string; name: string; bundled: boolean }
interface Entry extends FontInfo { file: string; index?: string; family: string; bold: boolean }
let entries: Entry[] | null = null;
const cache = new Map<string, any>();
let assetDir = '';
export const setFontAssets = (dir: string) => { assetDir = dir; entries = null; };

function scan(): Entry[] {
  if (entries) return entries;
  const out: Entry[] = [];
  const bundled: [string, string, boolean][] = [['roboto-700', 'Roboto', true], ['roboto-400', 'Roboto', false], ['roboto-slab-700', 'Roboto Slab', true], ['roboto-slab-400', 'Roboto Slab', false], ['oswald-600', 'Oswald', true], ['pacifico-400', 'Pacifico', false]];
  for (const [f, fam, bold] of bundled) { const file = join(assetDir, `${f}.woff`); if (existsSync(file)) out.push({ id: f, name: `${fam}${bold ? ' Bold' : ''}`, family: fam, bold, file, bundled: true }); }
  const dirs = platform() === 'darwin' ? ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts', join(homedir(), 'Library/Fonts')]
    : platform() === 'win32' ? ['C:\\Windows\\Fonts', join(homedir(), 'AppData\\Local\\Microsoft\\Windows\\Fonts')] : ['/usr/share/fonts', join(homedir(), '.fonts')];
  const walk = (d: string, depth: number) => {
    let list; try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(p, depth + 1); continue; }
      if (!['.ttf', '.otf', '.ttc'].includes(extname(e.name).toLowerCase()) || e.name.startsWith('.')) continue;
      const n = basename(e.name, extname(e.name));
      out.push({ id: `sys:${n}`, name: n.replace(/[-_]/g, ' '), family: n.replace(/[-_ ]?(regular|bold|italic|oblique|light|medium|black|semibold|condensed|bd|bi)+$/i, ''), bold: /bold|bd$/i.test(n), file: p, bundled: false });
    }
  };
  for (const d of dirs) walk(d, 0);
  return (entries = out);
}
export const listFonts = (): FontInfo[] => scan().map(({ id, name, bundled }) => ({ id, name, bundled }));

function load(e: Entry): any {
  let f = cache.get(e.id);
  if (!f) { f = (fontkit as any).create(readFileSync(e.file)); if (f.fonts) f = f.fonts[0]; cache.set(e.id, f); }
  return f;
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface TextOpts { fontId?: string; family?: string; bold?: boolean; size: number; tol?: number; anchor?: string; capHeight?: boolean; spacing?: number; lineHeight?: number; align?: 'left' | 'center' | 'right' }
/** Outline text at the origin, y up. Size is the em size, or the capital letter height with capHeight. */
export function textToRegion(text: string, o: TextOpts): { region: Region; fontName: string; substituted: boolean } {
  const all = scan();
  let e = o.fontId ? all.find((f) => f.id === o.fontId) : undefined;
  if (o.fontId && !e) throw new Error(`Unknown font "${o.fontId}". Call list_fonts to see what is available.`);
  let substituted = false;
  if (!e && o.family) {
    for (const fam of o.family.split(',').map(norm)) { const m = all.filter((f) => norm(f.family) === fam || norm(f.name) === fam); e = m.find((f) => f.bold === !!o.bold) ?? m[0]; if (e) break; }
    substituted = !e;
  }
  e ??= all.find((f) => f.id === (o.bold === false ? 'roboto-400' : 'roboto-700')) ?? all[0];
  if (!e) throw new Error('No fonts found on this computer.');
  let font; try { font = load(e); } catch { throw new Error(`The font "${e.name}" could not be read. Pick another one.`); }
  const k = o.size / (o.capHeight ? font.capHeight || font.unitsPerEm * 0.7 : font.unitsPerEm), tol = o.tol ?? 0.01;
  const rings: Ring[] = [];
  const missing = new Set<string>();
  const lines = text.split('\n').map((l) => { const r = font.layout(l); return { r, w: r.positions.reduce((s: number, p: any) => s + p.xAdvance * k + (o.spacing ?? 0), 0) - (o.spacing ?? 0) }; });
  const widest = Math.max(...lines.map((l) => l.w));
  lines.forEach(({ r, w }, li) => {
    let x = o.align === 'center' ? (widest - w) / 2 : o.align === 'right' ? widest - w : 0;
    if (o.anchor === 'middle') x = -w / 2; else if (o.anchor === 'end') x = -w;
    let y = -li * o.size * (o.lineHeight ?? (o.capHeight ? 1.6 : 1.2));
    r.glyphs.forEach((g: any, i: number) => {
      const p = r.positions[i];
      if (g.id === 0) g.codePoints.forEach((c: number) => missing.add(String.fromCodePoint(c)));
      const t = (a: number, b: number): Pt => [x + (a + p.xOffset) * k, y + (b + p.yOffset) * k];
      let cur: Pt[] = [], pos: Pt = [0, 0];
      const end = () => { if (cur.length > 2) rings.push(cur); cur = []; };
      for (const { command, args: a } of g.path.commands) {
        if (command === 'moveTo') { end(); pos = t(a[0], a[1]); cur = [pos]; }
        else if (command === 'lineTo') { pos = t(a[0], a[1]); cur.push(pos); }
        else if (command === 'quadraticCurveTo') { const q = t(a[0], a[1]), e2 = t(a[2], a[3]); flattenCubic(cur, pos, [pos[0] + (2 / 3) * (q[0] - pos[0]), pos[1] + (2 / 3) * (q[1] - pos[1])], [e2[0] + (2 / 3) * (q[0] - e2[0]), e2[1] + (2 / 3) * (q[1] - e2[1])], e2, tol); pos = e2; }
        else if (command === 'bezierCurveTo') { const e2 = t(a[4], a[5]); flattenCubic(cur, pos, t(a[0], a[1]), t(a[2], a[3]), e2, tol); pos = e2; }
        else end();
      }
      end();
      x += p.xAdvance * k + (o.spacing ?? 0);
    });
  });
  if (missing.size) throw new Error(`The font ${e.name} has no letters for: ${[...missing].join(' ')}`);
  // Work at a fixed scale inside the polygon clipper, so tiny unit-size text keeps its detail.
  const up = 100 / o.size, big = union(rings.map((r) => r.map(([a, b]) => [a * up, b * up] as Pt)));
  return { region: big.map((r) => r.map(([a, b]) => [a / up, b / up] as Pt)), fontName: e.name, substituted };
}
