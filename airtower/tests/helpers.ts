import { readFileSync } from 'node:fs';
import { importFile, type Imported } from '../src/core/import/index.ts';
import type { Artwork } from '../src/core/import/artwork.ts';
import { finish, type Mesh } from '../src/core/import/mesh.ts';
import { setFontAssets } from '../src/core/fonts.ts';
import { LIBRARY, type MaterialId } from '../src/core/tools.ts';
import { build, plan, type Goal, type JobSpec } from '../src/core/project.ts';

setFontAssets('assets/fonts');
export const wasm = 'node_modules/occt-import-js/dist/occt-import-js.wasm';
export const load = (n: string): Promise<Imported> => importFile(n, readFileSync(`tests/fixtures/${n}`), { occtWasm: wasm });
export const place = { scale: 1, rotate: 0, up: '+z' as const, x: null, y: null };
export function job(o: Partial<JobSpec> & { stock: JobSpec['stock'] }, goal: Goal, material: MaterialId = 'softwood', p = {}) {
  const j = { name: 'test', material, place, tools: LIBRARY, dust: false, air: false, ...o };
  const pl = plan(j, goal, p); const spec: JobSpec = { ...j, ops: pl.ops };
  return { plan: pl, spec, result: build(spec) };
}
export const art = async (n: string) => (await load(n)) as Artwork;
/** A shallow dome on a square base, the kind of relief people carve. */
export function dome(size = 50, h = 8, base = 2, n = 60): Mesh {
  const t: number[] = [], R = size / 2, z = (x: number, y: number) => base + Math.max(0, h * (1 - ((x - R) ** 2 + (y - R) ** 2) / (R * 0.8) ** 2)), s = size / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = [i * s, j * s], b = [a[0] + s, a[1] + s]; t.push(a[0], a[1], z(a[0], a[1]), b[0], a[1], z(b[0], a[1]), b[0], b[1], z(b[0], b[1]), a[0], a[1], z(a[0], a[1]), b[0], b[1], z(b[0], b[1]), a[0], b[1], z(a[0], b[1])); }
  t.push(0, 0, 0, size, size, 0, size, 0, 0, 0, 0, 0, 0, size, 0, size, size, 0);
  return finish(new Float32Array(t));
}
