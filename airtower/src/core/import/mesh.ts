import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

/** Triangle soup, 9 numbers per triangle, mm, z up. */
export interface Mesh { tris: Float32Array; min: [number, number, number]; max: [number, number, number] }

export function finish(tris: Float32Array): Mesh {
  const min: any = [Infinity, Infinity, Infinity], max: any = [-Infinity, -Infinity, -Infinity];
  if (!tris.length) throw new Error('This model has no surfaces.');
  for (let i = 0; i < tris.length; i++) { const v = tris[i], k = i % 3; if (!Number.isFinite(v)) throw new Error('This model contains invalid coordinates.'); if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  return { tris, min, max };
}
export function transform(m: Mesh, f: (x: number, y: number, z: number) => [number, number, number]): Mesh {
  const t = new Float32Array(m.tris.length);
  for (let i = 0; i < t.length; i += 3) { const p = f(m.tris[i], m.tris[i + 1], m.tris[i + 2]); t[i] = p[0]; t[i + 1] = p[1]; t[i + 2] = p[2]; }
  return finish(t);
}

export function parseStl(buf: Uint8Array): Mesh {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = buf.byteLength >= 84 ? dv.getUint32(80, true) : -1;
  if (n >= 0 && 84 + n * 50 === buf.byteLength || (n > 0 && 84 + n * 50 <= buf.byteLength && !/^\s*solid/.test(strFromU8(buf.subarray(0, 80))))) {
    const t = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) t[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true);
    return finish(t);
  }
  const v: number[] = [];
  for (const m of strFromU8(buf).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) v.push(+m[1], +m[2], +m[3]);
  if (!v.length || v.length % 9) throw new Error('This STL file is damaged or cut short.');
  return finish(new Float32Array(v));
}
export function parseObj(text: string): Mesh {
  const vs: number[][] = [], out: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') vs.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'f') {
      const idx = p.slice(1).map((s) => { const i = parseInt(s); return i < 0 ? vs.length + i : i - 1; });
      for (let i = 2; i < idx.length; i++) for (const j of [idx[0], idx[i - 1], idx[i]]) { if (!vs[j]) throw new Error('This OBJ file refers to a missing point.'); out.push(...vs[j]); }
    }
  }
  return finish(new Float32Array(out));
}
export function parse3mf(buf: Uint8Array): Mesh {
  const files = unzipSync(buf, { filter: (f) => /\.model$/i.test(f.name) && f.originalSize < 500e6 });
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', removeNSPrefix: true, isArray: (n) => ['object', 'vertex', 'triangle', 'item', 'component'].includes(n) });
  const objs = new Map<string, any>(); let model: any, unit = 1;
  for (const data of Object.values(files)) {
    const x = parser.parse(strFromU8(data)).model;
    for (const o of x?.resources?.object ?? []) objs.set(String(o.id), o);
    if (x?.build?.item || !model) { model = x; unit = ({ micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 } as any)[x?.unit ?? 'millimeter'] ?? 1; }
  }
  const out: number[] = [];
  const T = (s?: string) => { const m = s?.trim().split(/\s+/).map(Number); return (p: number[]) => (m?.length === 12 ? [0, 1, 2].map((i) => p[0] * m[i] + p[1] * m[3 + i] + p[2] * m[6 + i] + m[9 + i]) : p); };
  const add = (id: string, f: (p: number[]) => number[], depth = 0) => {
    const o = objs.get(String(id)); if (!o || depth > 10) return;
    const v = (o.mesh?.vertices?.vertex ?? []).map((p: any) => f([+p.x, +p.y, +p.z]));
    for (const t of o.mesh?.triangles?.triangle ?? []) for (const k of ['v1', 'v2', 'v3']) out.push(...v[+t[k]].map((c: number) => c * unit));
    for (const c of o.components?.component ?? []) { const g = T(c.transform); add(c.objectid, (p) => f(g(p)), depth + 1); }
  };
  for (const it of model?.build?.item ?? []) add(it.objectid, T(it.transform));
  return finish(new Float32Array(out));
}
let occt: any;
export async function parseStep(buf: Uint8Array, wasmPath: string, iges = false): Promise<Mesh> {
  if (!occt) { const init = (await import('occt-import-js')).default; occt = await init({ locateFile: () => wasmPath }); }
  const opt = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 };
  const r = iges ? occt.ReadIgesFile(buf, opt) : occt.ReadStepFile(buf, opt);
  if (!r.success || !r.meshes?.length) throw new Error('This STEP file could not be read, or has no solid in it.');
  let n = 0; for (const m of r.meshes) n += m.index.array.length * 3;
  const t = new Float32Array(n); let o = 0;
  for (const m of r.meshes) { const p = m.attributes.position.array; for (const i of m.index.array) { t[o++] = p[i * 3]; t[o++] = p[i * 3 + 1]; t[o++] = p[i * 3 + 2]; } }
  return finish(t);
}
