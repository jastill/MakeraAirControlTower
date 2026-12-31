// Time each stage of a sample job: node scripts/time.mjs [carve|model|dxf]
import { build } from 'esbuild';
await build({ stdin: { contents: `import {art,dome,job} from './tests/helpers.ts'; import * as V from './src/core/cam/vcarve.ts'; import {placeArt} from './src/core/project.ts';
const t=(n,f)=>{const s=performance.now();const r=f();console.log(n,Math.round(performance.now()-s),'ms');return r;};
const w=process.argv[2];
if(w==='axis'){const a=await art('sign.svg');t('axis',()=>V.medialAxis(a.region));}
if(w==='carve'){const a=await art('sign.svg');const r=t('carve',()=>job({art:a,stock:{x:150,y:90,z:9}},'carve'));console.log(JSON.stringify([r.plan.ops.map(o=>[o.type,o.toolId,o.depth,o.why]),r.result.sim.issues,r.result.notes,r.result.sim.seconds/60,r.result.gcode.length,r.result.sim.tools],null,1));}
if(w==='dxf'){const a=await art('plate.dxf');const r=t('dxf',()=>job({art:a,stock:{x:100,y:75,z:3}},'cutout','plastic'));console.log(JSON.stringify([r.plan.ops.map(o=>[o.type,o.toolId]),r.result.sim.issues,r.result.notes,r.result.sim.seconds/60,r.result.sim.tools],null,1));}
if(w==='model'){const r=t('model',()=>job({mesh:dome(),stock:{x:75,y:75,z:12}},'model',process.argv[3]||'softwood'));console.log(JSON.stringify([r.plan.ops.map(o=>[o.type,o.toolId,o.stepover,o.why]),r.result.sim.issues,r.result.notes,r.result.sim.seconds/60,r.result.sim.fit,r.result.sim.tools],null,1));}
`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: 'dist/time.mjs', packages: 'external', logLevel: 'error' });
