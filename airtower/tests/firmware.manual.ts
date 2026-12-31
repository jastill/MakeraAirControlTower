/** Runs a whole job against real Carvera firmware code. Needs github.com/f355/carvera_firmware_simulator listening on the port given, see README. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { App } from '../src/server/app.ts';
const port = +process.argv[2], app = new App(mkdtempSync(join(tmpdir(), 'at-')), { worker: resolve('dist/worker.mjs'), fonts: resolve('dist/fonts'), occt: resolve('dist/occt-import-js.wasm') });
const t0 = Date.now(), L = (...a: any[]) => console.log(((Date.now() - t0) / 1000).toFixed(1), ...a), m = app.machine; m.on('log', (l) => L('  |', l.slice(0, 160))); let state = ''; m.on('status', (s) => { if (s.state !== state) { state = s.state; L('STATE', s.raw.slice(0, 240)); } });
const until = async (f: () => boolean, what: string, ms = 60000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`Timed out: ${what}`); await new Promise((r) => setTimeout(r, 20)); } }, idle = async () => { await new Promise((r) => setTimeout(r, 500)); await until(() => m.status?.state === 'Idle', 'idle'); };
const ask = (s: string) => { process.stdout.write(`@${s}\n`); return new Promise((r) => setTimeout(r, 400)); };
try {
  if (process.argv[4]) await app.importPath(process.argv[4]); else await app.addText({ text: 'HI', height: 10 }); app.setStock(process.argv[4] ? { z: 9 } : { x: 50, y: 40, z: 9 }); await app.simulate(); L('passed', app.passed(), 'estimate s', app.result!.sim.seconds.toFixed(0), app.result!.toolNumbers);
  if (process.argv[3]) writeFileSync(process.argv[3], app.result!.gcode);
  await app.connect('127.0.0.1', port); L('protocol', m.protocol); await idle(); app.home('you'); await idle();
  app.allowMotion = false; const first = app.result!.toolNumbers[0]; await ask(`tool 1 38`); await app.loadBit('you', first.toolId); await until(() => m.status?.state === 'Tool', 'asks for the bit'); app.confirmBit('you'); await until(() => m.status?.state !== 'Tool', 'accepts the bit'); await idle(); await until(() => m.status!.tool === first.number, 'measured'); L('loaded', app.loadedBit(), m.status!.raw);
  for (const d of [{ x: -90 }, { x: -90 }, { y: -90 }, { y: -60 }, { z: -50 }]) { const b = m.status!.mpos; app.jog('you', d); await idle(); L('jog', d, b.slice(0, 3), m.status!.mpos.slice(0, 3)); }
  app.setZero('you', ['x', 'y', 'z']); await until(() => m.status!.wpos.slice(0, 3).every((v) => Math.abs(v) < 0.01), 'zero', 5000); L('blockers', app.blockers());
  let a = app.requestRun('you'); L(a.checklist); await app.approveRun(a.id, a.checklist.length); const start = Date.now(); let low = 9;
  m.on('status', (s) => { low = Math.min(low, s.wpos[2]); }); await until(() => m.status!.state === 'Run' && m.status!.rpm > 5000, 'spindle', 30000); app.pause(); await until(() => m.status!.state === 'Pause', 'pause'); L('paused', m.status!.raw); app.resume('you'); await until(() => m.status!.state === 'Run', 'resume');
  let tools = 0; await until(() => { if (m.status?.state === 'Tool' && tools < 9) { tools++; L('tool', m.status.targetTool); app.confirmBit('you'); state = ''; (m.status as any).state = '-'; } return !app.running; }, 'job end', 150000); L('job took', (Date.now() - start) / 1000, 'lowest z', low, m.status?.raw); await idle();
  a = app.requestRun('you'); await app.approveRun(a.id, a.checklist.length); await until(() => m.status!.state === 'Run', 'second run'); await new Promise((r) => setTimeout(r, 1500)); const t = Date.now(); app.stop(); await until(() => m.status!.state === 'Alarm', 'alarm', 3000); L('stopped in', Date.now() - t, 'ms', m.status!.raw); await new Promise((r) => setTimeout(r, 600)); L('rpm', m.status!.rpm); app.unlock('you'); await idle(); app.home('you'); await idle(); L('DONE', m.status!.raw);
} catch (e: any) { L('FAIL', e.message, m.status?.raw); }
app.close(); process.exit(0);
