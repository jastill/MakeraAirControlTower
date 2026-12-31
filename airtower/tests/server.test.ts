import { mkdtempSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Machine } from '../src/machine/client.ts';
import { FakeAir } from '../src/machine/fake.ts';
import { App } from '../src/server/app.ts';
import { serve } from '../src/server/http.ts';
import { invoke } from '../src/server/tools.ts';

const until = async (f: () => boolean, what = 'condition', ms = 20000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`Timed out: ${what}`); await new Promise((r) => setTimeout(r, 25)); } };
const make = () => new App(mkdtempSync(join(tmpdir(), 'airtower-')), { worker: resolve('dist/worker.mjs'), fonts: resolve('dist/fonts'), occt: resolve('dist/occt-import-js.wasm') });

describe.each(['framed', 'text'] as const)('machine link, %s firmware', (proto) => {
  it('connects, sends files intact, plays, pauses and stops', async () => {
    const f = new FakeAir(proto, 50), m = new Machine(), port = await f.listen(); const alarms: string[] = []; m.on('status', (s) => alarms.push(s.state));
    await m.connect('127.0.0.1', port); expect(m.protocol).toBe(proto); await until(() => m.model.startsWith('CA1'), 'model');
    const data = Buffer.from('G90\nT1 M6\nS9000 M3\n' + Array.from({ length: 3000 }, (_, i) => `G1 X${i % 90}.125 Y${i % 40} Z-1 F600`).join('\n') + '\n'), seen: number[] = [];
    await m.upload('/sd/gcodes/a.nc', data, (p) => seen.push(p)); expect(f.files.get('/sd/gcodes/a.nc')!.equals(data)).toBe(true); expect(seen.at(-1)).toBe(1);
    m.command('play /sd/gcodes/a.nc'); await m.waitFor((s) => s.state === 'Tool', 5000, 'tool'); m.command('M490.2'); await m.waitFor((s) => s.state === 'Run', 5000, 'run');
    m.command('suspend'); await m.waitFor((s) => s.state === 'Pause', 5000, 'pause'); m.command('resume'); await m.waitFor((s) => s.state === 'Run', 5000, 'resume');
    m.halt(); const s = await m.waitFor((s) => s.state === 'Alarm', 2000, 'halt'); expect(s.halt).toBe(1); expect(s.rpm).toBe(0);
    expect(() => m.command('G0 X0\nplay x')).toThrow(); await expect(m.upload('/sd/gcodes/../config.txt', data)).rejects.toThrow(/Unsafe/); m.disconnect(); f.close();
  });
  it('can be stopped in the middle of sending a file', async () => {
    const f = new FakeAir(proto, 50), m = new Machine(); await m.connect('127.0.0.1', await f.listen()); const p = m.upload('/sd/gcodes/b.nc', Buffer.alloc(3e6, 65), (x) => { if (x > 0.2 && f.state !== 'Alarm') m.halt(); }).catch((e) => e); await until(() => f.state === 'Alarm', 'alarm'); m.disconnect(); await p; f.close();
  });
});

describe('the app', () => {
  let app: App, web: Awaited<ReturnType<typeof serve>>, base = '';
  const you = (n: string, i: any = {}) => invoke(app, n, i, 'you'), ai = (n: string, i: any = {}) => invoke(app, n, i, 'assistant'), st = () => app.machine.status!;
  beforeAll(async () => { app = make(); web = await serve(app, resolve('dist/ui'), 0); base = `http://127.0.0.1:${web.port}`; });
  afterAll(() => { web.close(); app.close(); });

  it('goes from text to a running job, and only the person can start it', async () => {
    await ai('add_text', { text: 'HI', height: 12 }); await ai('set_stock', { x: 60, y: 40, z: 10, material: 'softwood' }); const s: any = await ai('simulate'); expect(s.passed ?? s.result?.passed).toBe(true);
    await expect(ai('request_run')).rejects.toThrow(/Connect/); await you('connect_machine', { host: 'simulator' });
    for (const [n, i] of [['home_machine', {}], ['jog', { z: 1 }], ['set_work_zero', { axes: ['z'] }], ['load_bit', { toolId: app.ops[0].toolId }], ['unlock_machine', {}]] as const) await expect(ai(n, i)).rejects.toThrow(/person/);
    await expect(ai('approve_run', { id: 'x', ticked: 9 })).rejects.toThrow(/Unknown/); await expect(ai('allow_motion', { on: true })).rejects.toThrow(/Unknown/); await expect(ai('confirm_bit')).rejects.toThrow(/Unknown/);
    // No bit measured yet, so depth is unknown.
    await expect(ai('request_run')).rejects.toThrow(/Load the first bit/);
    const first = app.result!.toolNumbers[0].toolId; await you('load_bit', { toolId: first }); await until(() => st().state === 'Tool', 'asks for bit'); await you('confirm_bit'); await until(() => st().state === 'Idle' && st().tool === 1, 'bit in'); expect(app.loadedBit()?.toolId).toBe(first);
    // Zero too close to the edge of travel is refused.
    app.fake!.m = [-20, -20, -60]; await until(() => st().mpos[0] === -20, 'moved'); await you('set_work_zero', { axes: ['x', 'y', 'z'] }); await until(() => Math.abs(st().wpos[0]) < 0.01, 'zeroed'); expect(app.blockers().join()).toMatch(/past the X travel limit/);
    app.fake!.m = [-200, -150, -60]; await until(() => st().mpos[0] === -200, 'moved'); await you('set_work_zero', { axes: ['x', 'y', 'z'] }); await until(() => app.blockers().length === 0, 'no blockers');
    const r: any = await ai('request_run'); expect(r.waitingForPerson).toBe(true); expect(st().state).toBe('Idle'); const a = app.approval!;
    await expect(you('approve_run', { id: a.id, ticked: a.checklist.length - 1 })).rejects.toThrow(/Tick/); await expect(you('approve_run', { id: 'nope', ticked: a.checklist.length })).rejects.toThrow(/out of date/);
    // Any change to the job cancels the request.
    await ai('set_stock', { x: 61 }); expect(app.approval).toBeNull(); await expect(you('approve_run', { id: a.id, ticked: a.checklist.length })).rejects.toThrow(/out of date/); await ai('simulate');
    const b = app.requestRun('assistant'); await you('approve_run', { id: b.id, ticked: b.checklist.length }); expect(['Run', 'Tool']).toContain(st().state);
    // The first bit is already in, so the job does not ask for it again.
    const sent = [...app.fake!.files.values()].at(-1)!.toString(); expect(sent).toMatch(/^T1 M6$/m); expect(st().state).toBe('Run');
    await ai('pause_job'); await until(() => st().state === 'Pause', 'paused'); await expect(ai('resume_job')).rejects.toThrow(/person/); await you('resume_job');
    let early = 0; const watch = (s: any) => { if (s.state === 'Idle' && s.rpm > 100) { early++; expect(app.running).toBeTruthy(); expect(app.blockers().join()).toMatch(/finishing/); } }; app.machine.on('status', watch);
    await until(() => { if (st().state === 'Tool') app.confirmBit('you'); return !app.running && st().state === 'Idle'; }, 'finished', 60000); expect(app.log.map((l) => l.text)).toContain('The job finished.'); expect(early).toBeGreaterThan(0); app.machine.off('status', watch);
    app.requestRun('you'); const c = app.approval!; await you('approve_run', { id: c.id, ticked: c.checklist.length }); await ai('emergency_stop'); await until(() => st().state === 'Alarm', 'stopped'); expect(app.blockers().join()).toMatch(/alarm/);
  }, 90000);

  it('gives a different number to a bit the machine does not know', async () => {
    await you('unlock_machine'); await until(() => st().state === 'Idle', 'idle'); app.settings.loaded = null; const active = st().tool; const a = app.requestRun('you'); await you('approve_run', { id: a.id, ticked: a.checklist.length });
    const g = [...app.fake!.files.values()].at(-1)!.toString(), n = +/^T(\d+) M6$/m.exec(g)![1]; expect(n).not.toBe(active); await until(() => st().state === 'Tool', 'asks'); await you('emergency_stop'); await until(() => st().state === 'Alarm', 'stop'); await you('unlock_machine');
  });

  it('turns away other web pages and callers without the window key', async () => {
    const raw = (path: string, headers: any, method = 'POST') => new Promise<{ code: number; body: string }>((ok, no) => { const r = request({ host: '127.0.0.1', port: web.port, path, method, headers: { 'content-type': 'application/json', ...headers } }, (s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => ok({ code: s.statusCode!, body: b })); }); r.on('error', no); if (method === 'POST') r.write('{}'); r.end(); });
    expect((await raw('/assistant/get_job', { host: 'evil.example' })).code).toBe(403); expect((await raw('/assistant/get_job', { origin: 'https://evil.example' })).code).toBe(403); expect((await raw('/mcp', { origin: 'https://evil.example' })).code).toBe(403);
    expect((await raw('/api/approve_run', {})).code).toBe(401); expect((await raw('/api/events', {}, 'GET')).code).toBe(401); expect((await raw('/assistant/get_job', { 'content-type': 'text/plain' })).code).toBe(415);
    expect((await raw('/assistant/allow_motion', {})).body).toMatch(/Unknown/); const page = await raw('/', {}, 'GET'); expect(page.code).toBe(403); expect(page.body).not.toContain(web.key); expect((await raw(`/?key=${web.key}`, {}, 'GET')).body).toContain(web.key);
    for (const p of ['/../server.mjs', '/..%2fserver.mjs', '/%2e%2e/server.mjs']) expect((await raw(p, {}, 'GET')).code).not.toBe(200);
  });

  it('works as an MCP server over HTTP and over a command', async () => {
    const drive = async (t: any) => {
      const c = new Client({ name: 'test', version: '1' }); await c.connect(t); const { tools } = await c.listTools(); const names = tools.map((t) => t.name); expect(names).toContain('plan_job'); expect(names).not.toContain('approve_run'); expect(names).not.toContain('allow_motion');
      const r: any = await c.callTool({ name: 'import_file', arguments: { path: resolve('tests/fixtures/sign.svg') } }); expect(r.isError).toBeFalsy(); await c.callTool({ name: 'set_stock', arguments: { z: 9 } }); const p: any = await c.callTool({ name: 'plan_job', arguments: { goal: 'carve' } }); expect(p.content[0].text).toMatch(/60 deg/);
      await c.callTool({ name: 'simulate', arguments: {} }); const v: any = await c.callTool({ name: 'view_result', arguments: {} }); expect(v.content[0].type).toBe('image'); expect(Buffer.from(v.content[0].data, 'base64').subarray(1, 4).toString()).toBe('PNG');
      const bad: any = await c.callTool({ name: 'import_file', arguments: { path: '/nope.svg' } }); expect(bad.isError).toBe(true); expect(bad.content[0].text).toMatch(/no file/); await c.close(); return v.content[0].data;
    };
    const png = await drive(new StreamableHTTPClientTransport(new URL(`${base}/mcp`))); (await import('node:fs')).writeFileSync(join(tmpdir(), 'airtower-view.png'), Buffer.from(png, 'base64'));
    await drive(new StdioClientTransport({ command: process.execPath, args: ['dist/server.mjs', 'mcp'], env: { ...process.env as any, AIRTOWER_PORT: String(web.port) } }));
  }, 90000);

  it('reads a STEP file in the worker', async () => { await app.importPath('tests/fixtures/block.step'); expect(app.designSize()).toEqual({ x: 30, y: 20, z: 10 }); expect(readFileSync('dist/ui/index.html', 'utf8')).toContain('__KEY__'); });
});
