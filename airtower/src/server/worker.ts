import { parentPort, workerData } from 'node:worker_threads';
import { setFontAssets, textToRegion, listFonts } from '../core/fonts.ts';
import { bbox } from '../core/geom.ts';
import { importFile } from '../core/import/index.ts';
import { build, plan } from '../core/project.ts';

// Heavy work runs here, so the stop button and machine link never wait for a calculation.
setFontAssets(workerData.fonts);
parentPort!.on('message', async ({ id, fn, args }) => {
  try {
    let r: any;
    if (fn === 'import') r = await importFile(args.name, args.data, { fontId: args.fontId, unit: args.unit, occtWasm: workerData.occt });
    else if (fn === 'text') { const t = textToRegion(args.text, { fontId: args.fontId, size: args.height, capHeight: true, align: args.align, spacing: args.spacing, tol: 0.008 }); r = { kind: 'artwork', region: t.region, lines: [], circles: [], warnings: [], box: bbox(t.region), fontName: t.fontName }; }
    else if (fn === 'fonts') r = listFonts();
    else if (fn === 'plan') r = plan(args.job, args.goal, args.opts);
    else if (fn === 'build') r = build(args.job);
    if (fn === 'build') r.sim.stock = { size: r.sim.stock.size, nx: r.sim.stock.nx, ny: r.sim.stock.ny, res: r.sim.stock.res, h: r.sim.stock.h };
    parentPort!.postMessage({ id, ok: r });
  } catch (e: any) { parentPort!.postMessage({ id, error: String(e?.message ?? e) }); }
});
