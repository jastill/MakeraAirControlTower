import { zipSync, strToU8 } from 'fflate';
import { expect, it } from 'vitest';
import { importFile } from '../src/core/import/index.ts';
import { wasm } from './helpers.ts';

const V = [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0], [0, 0, 5], [20, 0, 5], [20, 10, 5], [0, 10, 5]];
const F = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const size = async (n: string, d: Uint8Array, o = {}) => { const r: any = await importFile(n, d, { occtWasm: wasm, ...o }); expect(r.kind).toBe('model'); const t: Float32Array = r.mesh.tris; const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; t.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); }); return hi.map((h, i) => +(h - lo[i]).toFixed(3)); };

it('reads text and binary STL', async () => {
  const txt = 'solid box\n' + F.map((f) => `facet normal 0 0 0\nouter loop\n${f.map((i) => `vertex ${V[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n') + '\nendsolid';
  expect(await size('a.stl', strToU8(txt))).toEqual([20, 10, 5]);
  const b = Buffer.alloc(84 + 50 * F.length); b.write('solid but binary'); b.writeUInt32LE(F.length, 80); F.forEach((f, i) => f.forEach((v, j) => V[v].forEach((c, k) => b.writeFloatLE(c, 84 + i * 50 + 12 + j * 12 + k * 4))));
  expect(await size('b.stl', b)).toEqual([20, 10, 5]); expect(await size('b.stl', b, { unit: 'inch' })).toEqual([508, 254, 127]);
});
it('reads OBJ', async () => { const r = await size('a.obj', strToU8(V.map((v) => `v ${v.join(' ')}`).join('\n') + '\n' + F.map((f) => `f ${f.map((i) => `${i + 1}//1`).join(' ')}`).join('\n'))); expect([...r].sort((a, b) => a - b)).toEqual([5, 10, 20]); });
it('reads 3MF with a transform', async () => {
  const m = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${V.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join('')}</vertices><triangles>${F.map((f) => `<triangle v1="${f[0]}" v2="${f[1]}" v3="${f[2]}"/>`).join('')}</triangles></mesh></object></resources><build><item objectid="1" transform="2 0 0 0 1 0 0 0 1 5 5 0"/></build></model>`;
  expect(await size('a.3mf', zipSync({ '3D/3dmodel.model': strToU8(m) }))).toEqual([40, 10, 5]);
});
it('reads a STEP block', async () => {
  // A 30 x 20 x 10 block written the way CAD programs write it.
  const { readFileSync } = await import('node:fs'); expect(await size('block.step', readFileSync('tests/fixtures/block.step'))).toEqual([30, 20, 10]);
});
it('refuses a broken file in plain words', async () => { await expect(importFile('x.step', strToU8('hello'), { occtWasm: wasm })).rejects.toThrow(/STEP|read/i); await expect(importFile('x.stl', new Uint8Array(10), { occtWasm: wasm })).rejects.toThrow(); });
