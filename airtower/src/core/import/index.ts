import { extname } from 'node:path';
import type { Artwork } from './artwork.ts';
import { importDxf } from './dxf.ts';
import { parse3mf, parseObj, parseStep, parseStl, transform, type Mesh } from './mesh.ts';
import { importSvg } from './svg.ts';

export interface Model { kind: 'model'; mesh: Mesh; warnings: string[] }
export interface GcodeFile { kind: 'gcode'; text: string; warnings: string[] }
export type Imported = Artwork | Model | GcodeFile;

export const EXTENSIONS = ['.svg', '.dxf', '.stl', '.step', '.stp', '.iges', '.igs', '.obj', '.3mf', '.nc', '.gcode', '.cnc', '.ngc', '.tap'];

export async function importFile(name: string, data: Uint8Array, o: { fontId?: string; occtWasm: string; unit?: 'mm' | 'inch' | 'm' }): Promise<Imported> {
  const ext = extname(name).toLowerCase();
  const text = () => new TextDecoder().decode(data);
  if (!data.length) throw new Error('This file is empty.');
  switch (ext) {
    case '.svg': return importSvg(text(), o);
    case '.dxf': return importDxf(text(), o);
    case '.dwg': throw new Error('DWG is a closed AutoCAD format. In AutoCAD choose Save As, pick "AutoCAD DXF", and import that file. For a solid, use Export and pick STEP or STL.');
    case '.blend': throw new Error('This is a Blender project. In Blender choose File, Export, then STL, and import that file.');
    case '.nc': case '.gcode': case '.cnc': case '.ngc': case '.tap': return { kind: 'gcode', text: text(), warnings: [] };
  }
  const mesh = ext === '.stl' ? parseStl(data) : ext === '.obj' ? parseObj(text()) : ext === '.3mf' ? parse3mf(data)
    : ext === '.step' || ext === '.stp' ? await parseStep(data, o.occtWasm) : ext === '.iges' || ext === '.igs' ? await parseStep(data, o.occtWasm, true) : null;
  if (!mesh) throw new Error(`"${ext || name}" files are not supported. Use one of: ${EXTENSIONS.join(' ')}`);
  const warnings: string[] = [];
  const size = Math.max(...[0, 1, 2].map((k) => mesh.max[k] - mesh.min[k]));
  let k = o.unit === 'inch' ? 25.4 : o.unit === 'm' ? 1000 : 1;
  if (!o.unit && (ext === '.stl' || ext === '.obj')) {
    // Blender's default scene is in metres, so a 100 mm part can arrive as 0.1.
    if (size < 1) { k = 1000; warnings.push(`This model is only ${size.toFixed(3)} units across, which is what a Blender file in metres looks like, so I scaled it to ${(size * 1000).toFixed(1)} mm. Check the size.`); }
    else warnings.push(`${ext.slice(1).toUpperCase()} files do not store units. I read this one as millimetres.`);
  }
  return { kind: 'model', mesh: k === 1 ? mesh : transform(mesh, (x, y, z) => [x * k, y * k, z * k]), warnings };
}
