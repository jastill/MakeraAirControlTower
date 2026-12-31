import { describe, expect, it } from 'vitest';
import { area, bbox, offset, regionArea, type Region } from '../src/core/geom.ts';
import { medialAxis } from '../src/core/cam/vcarve.ts';
import { textToRegion } from '../src/core/fonts.ts';
import { parseGcode, timing } from '../src/core/gcode.ts';
import { simulate } from '../src/core/sim.ts';
import { heightmap, toolSurface } from '../src/core/cam/surface.ts';
import { cutterHeight, LIBRARY, material } from '../src/core/tools.ts';
import { importSvg } from '../src/core/import/svg.ts';
import { renumber } from '../src/core/post.ts';
import { art, dome, job, place } from './helpers.ts';
import { build } from '../src/core/project.ts';

const sq = (x: number, y: number, s: number): Region => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]];
const errors = (r: any) => [...r.sim.issues, ...r.notes].filter((i: any) => i.severity === 'error');

describe('import', () => {
  it('reads an SVG sign with real size, text and a border', async () => {
    const a = await art('sign.svg'), b = a.box;
    expect(b.maxX - b.minX).toBeCloseTo(120, 1); expect(b.maxY - b.minY).toBeCloseTo(60, 1);
    expect(a.outline).toBeTruthy(); expect(a.region.length).toBeGreaterThan(6); expect(a.warnings).toEqual([]);
  });
  it('treats a filled background as the board', () => {
    const a = importSvg('<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="50mm" viewBox="0 0 50 50"><rect width="50" height="50" fill="#fff"/><circle cx="25" cy="25" r="10"/></svg>');
    expect(a.outline).toBeTruthy(); expect(regionArea(a.region)).toBeCloseTo(Math.PI * 100, 0);
  });
  it('reads an AutoCAD DXF in inches, with loose arcs, blocks and splines', async () => {
    const a = await art('plate.dxf'), b = a.box;
    expect(b.maxX - b.minX).toBeCloseTo(76.2, 1); expect(a.circles).toHaveLength(4); expect(a.circles[0].r * 2).toBeCloseTo(3, 2);
    // four holes, a slot and a rotated square
    expect(a.region.filter((r) => area(r) > 0)).toHaveLength(6);
    const slot = a.region.reduce((m, r) => (area(r) > area(m) ? r : m)); expect(area(slot)).toBeCloseTo((1 * 0.4 + Math.PI * 0.04) * 645.16, 0);
    expect(a.warnings.join()).toMatch(/1 line does not close/);
  });
  it('explains DWG and Blender files', async () => {
    const { importFile } = await import('../src/core/import/index.ts');
    await expect(importFile('a.dwg', new Uint8Array([1]), { occtWasm: '' })).rejects.toThrow(/DXF/);
    await expect(importFile('a.blend', new Uint8Array([1]), { occtWasm: '' })).rejects.toThrow(/STL/);
  });
});

describe('geometry', () => {
  it('keeps every bit shape clear of the model, checked against the slow direct method', () => {
    const g = heightmap(dome(12, 4, 1, 12), 0.25, 2); for (let i = 0; i < g.z.length; i++) if (g.z[i] < 0) g.z[i] = 0;
    for (const id of ['flat', 'ball', 'vbit']) for (const al of [0, 0.3]) {
      const t = LIBRARY.find((t) => t.kind === id && t.diameter > 2.5)!, f = toolSurface(g, t, al), R = t.diameter / 2 + al, n = Math.ceil(R / g.res);
      for (let k = 7; k < g.z.length; k += 97) { const x = k % g.nx, y = (k / g.nx) | 0; let m = -Infinity; for (let b = -n; b <= n; b++) for (let a = -n; a <= n; a++) { const r = Math.hypot(a, b) * g.res; if (r > R + 1e-9 || x + a < 0 || y + b < 0 || x + a >= g.nx || y + b >= g.ny) continue; m = Math.max(m, g.z[(y + b) * g.nx + x + a] - cutterHeight(t, Math.max(0, r - al)) + al); } expect(f.z[k]).toBeCloseTo(m, 3); }
    }
  });
  it('finds the centre lines of a square, reaching all four corners', () => {
    const c = medialAxis(sq(0, 0, 10)); const pts = c.flat();
    expect(Math.max(...pts.map((p) => p[2]))).toBeCloseTo(5, 1);
    for (const k of [[0, 0], [10, 0], [10, 10], [0, 10]]) expect(Math.min(...pts.map((p) => Math.hypot(p[0] - k[0], p[1] - k[1])))).toBeLessThan(1e-6);
    let l = 0; for (const p of c) for (let i = 1; i < p.length; i++) l += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); expect(l).toBeCloseTo(4 * Math.SQRT2 * 5, 0);
  });
  it('shrinks and grows', () => { expect(regionArea(offset(sq(0, 0, 10), -1))).toBeCloseTo(64, 1); });
});

describe('jobs', () => {
  it('V carves text without touching anything outside the letters', async () => {
    const t = textToRegion('Oak & Pine', { size: 14, capHeight: true }), b = bbox(t.region);
    const a: any = { kind: 'artwork', region: t.region, lines: [], circles: [], warnings: [], box: b };
    const { result: r, spec } = job({ art: a, stock: { x: 140, y: 40, z: 12 } }, 'carve');
    expect(errors(r)).toEqual([]);
    const { placeArt } = await import('../src/core/project.ts'); const grown = offset(placeArt(a, place, spec.stock).region, 0.2); const { pointInRegion } = await import('../src/core/geom.ts');
    const s = r.sim.stock; let outside = 0, cut = 0;
    for (let y = 0; y < s.ny; y += 3) for (let x = 0; x < s.nx; x += 3) if (s.h[y * s.nx + x] < -0.05) { cut++; if (!pointInRegion([(x + 0.5) * (140 / s.nx), (y + 0.5) * (40 / s.ny)], grown)) outside++; }
    expect(cut).toBeGreaterThan(1000); expect(outside).toBe(0);
    // Everything inside the letters is carved.
    const shrunk = offset(placeArt(a, place, spec.stock).region, -0.25); let uncut = 0, n = 0;
    for (let y = 0; y < s.ny; y += 3) for (let x = 0; x < s.nx; x += 3) if (pointInRegion([(x + 0.5) * (140 / s.nx), (y + 0.5) * (40 / s.ny)], shrunk)) { n++; if (s.h[y * s.nx + x] > -0.05) uncut++; }
    expect(uncut / n).toBeLessThan(0.01);
  });
  it('cuts a sign free with tabs still holding it', async () => {
    const { result: r } = job({ art: await art('sign.svg'), stock: { x: 150, y: 90, z: 9 } }, 'carve'); expect(errors(r)).toEqual([]);
    const s = r.sim.stock, through = s.h.filter((h) => h <= -9).length, tab = s.h.filter((h) => h > -8.2 && h < -7).length;
    expect(through).toBeGreaterThan(5000); expect(tab).toBeGreaterThan(100);
  });
  it('drills, pockets openings and cuts out a DXF plate to size', async () => {
    const { result: r, plan: p } = job({ art: await art('plate.dxf'), stock: { x: 100, y: 75, z: 3 } }, 'cutout', 'plastic');
    expect(p.ops.map((o) => o.type)).toEqual(['drill', 'profile', 'profile']); expect(errors(r)).toEqual([]);
    // Measure the finished plate along a row clear of holes and tabs: the drawing says 3 inches.
    const s = r.sim.stock, row = Math.round((12.1 + 25.4 * 0.65) / (75 / s.ny)), at: number[] = []; for (let x = Math.round(5 / (100 / s.nx)); x < s.nx; x++) if (s.h[row * s.nx + x] === 0) at.push(x);
    const inside = at.filter((x) => x * (100 / s.nx) > 11 && x * (100 / s.nx) < 89); expect((inside[inside.length - 1] - inside[0] + 1) * (100 / s.nx)).toBeCloseTo(76.2, 0);
  });
  it('shapes a 3D model to within a tenth of a millimetre, and never cuts into it', () => {
    {
      const { result: r } = job({ mesh: dome(), stock: { x: 75, y: 75, z: 12 } }, 'model'); expect(errors(r)).toEqual([]);
      expect(r.sim.fit!.within).toBeGreaterThan(0.97); expect(r.sim.fit!.gouge).toBeLessThan(0.1);
    }
  }, 40000);
  it('writes only what the firmware accepts', async () => {
    const { result: r } = job({ art: await art('sign.svg'), stock: { x: 150, y: 90, z: 9 } }, 'carve'); const L = r.gcode.split('\n');
    expect(Math.max(...L.map((l) => l.length))).toBeLessThan(120); expect(/[^\x20-\x7e\n]/.test(r.gcode)).toBe(false); expect(r.gcode).not.toMatch(/NaN|Infinity|e-/);
    L.forEach((l, i) => { if (/M6$/.test(l)) { expect(l).toMatch(/^T\d+ M6$/); const before = L.slice(0, i).filter((q) => /M[35]\b/.test(q)).pop(); if (before) expect(before).toBe('M5'); } });
    expect(renumber(r.gcode, { 1: 5 })).toMatch(/^T5 M6$/m);
  });
  it('rejects a design larger than the stock, and a bit of the wrong kind', async () => {
    const { result: r, spec } = job({ art: await art('sign.svg'), stock: { x: 80, y: 40, z: 9 } }, 'carve'); expect(errors(r).length).toBeGreaterThan(0);
    const ops = spec.ops.map((o) => (o.type === 'vcarve' ? { ...o, toolId: LIBRARY.find((t) => t.kind === 'flat')!.id } : o)); expect(() => build({ ...spec, ops })).toThrow(/V bit/);
  });
});

describe('simulation catches dangerous files', () => {
  const flat = LIBRARY.find((t) => t.kind === 'flat' && t.diameter === 3.175)!, run = (g: string, z = 10) => simulate(parseGcode(g), { x: 50, y: 50, z }, () => flat, material('softwood'));
  const has = (g: string, t: string) => expect(run(g).issues.map((i) => i.title)).toContain(t);
  const start = 'G90 G21\nT1 M6\nS10000 M3\nG0 X10 Y10\nG0 Z5\n';
  it('rapid through stock', () => has(start + 'G0 Z-3\nG1 X20 F500\n', 'Fast move through material'));
  it('spindle off', () => has('G90\nT1 M6\nG0 X10 Y10\nG0 Z5\nG1 Z-1 F100\nG1 X20\n', 'Cutting with the spindle off'));
  it('through the bed', () => has(start + 'G1 Z-14 F100\n', 'Cuts too far below the stock'));
  it('out of reach', () => has(start + 'G1 Z-1 F100\nG1 X400\n', 'Too big for the machine'));
  it('mid-job zero shift', () => has(start + 'G92 X0\nG1 Z-1 F100\n', 'Problem in the G-code'));
  it('accepts a clean cut, arcs included', () => { const r = run(start + 'G1 Z-1 F100\nG2 X20 Y10 I5 J0 F600\nG0 Z5\n'); expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]); expect(r.removed).toBeGreaterThan(40); });
  it('a 100 mm move at 600 mm/min takes about ten seconds', () => { const t = timing(parseGcode('G0 X0 Y0 Z0\nG1 X100 F600\n').segs); expect(t[1]).toBeCloseTo(10, 0); });
});
