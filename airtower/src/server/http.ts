import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { MATERIALS, LIBRARY } from '../core/tools.ts';
import { placeArt, placeMesh } from '../core/project.ts';
import type { App } from './app.ts';
import { mcpServer } from './mcp.ts';
import { invoke } from './tools.ts';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff' };
const body = (q: IncomingMessage, max = 320e6) => new Promise<Buffer>((ok, no) => { const p: Buffer[] = []; let n = 0; q.on('data', (c) => { n += c.length; if (n > max) { no(new Error('Too much data.')); q.destroy(); } else p.push(c); }); q.on('end', () => ok(Buffer.concat(p))); q.on('error', no); });

/** Serves the window and MCP on this computer only. */
export async function serve(app: App, ui: string, port: number): Promise<{ port: number; url: string; key: string; close: () => void }> {
  const key = randomBytes(24).toString('hex'), streams = new Set<ServerResponse>(); let real = port;
  const json = (r: ServerResponse, code: number, v: unknown) => { r.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); r.end(JSON.stringify(v)); };
  // A web page elsewhere must not be able to reach a machine with a spinning cutter: check the address bar name and the page origin.
  const local = (q: IncomingMessage) => { const h = q.headers.host ?? '', ok = [`127.0.0.1:${real}`, `localhost:${real}`]; return ok.includes(h) && (!q.headers.origin || ok.some((o) => q.headers.origin === `http://${o}`)); };
  const mine = (q: IncomingMessage) => { const k = Buffer.from(String(q.headers['x-airtower-key'] ?? '')); return k.length === key.length && timingSafeEqual(k, Buffer.from(key)); };
  const srv = createServer(async (q, r) => {
    try {
      if (!local(q)) return json(r, 403, { error: 'Only this computer can use Airtower.' });
      const u = new URL(q.url ?? '/', 'http://x'), p = u.pathname;
      r.setHeader('x-content-type-options', 'nosniff'); r.setHeader('x-frame-options', 'DENY');
      if (p === '/mcp') {
        if (q.method !== 'POST') return json(r, 405, { error: 'Use POST.' });
        const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true }), s = mcpServer((n, i) => invoke(app, n, i, 'assistant'));
        r.on('close', () => { void t.close(); void s.close(); }); await s.connect(t as any); return await t.handleRequest(q, r, JSON.parse((await body(q, 5e6)).toString()));
      }
      if (p === '/health') return json(r, 200, { app: 'airtower' });
      if (p.startsWith('/assistant/') && q.method === 'POST') { if (!/^application\/json/.test(q.headers['content-type'] ?? '')) return json(r, 415, { error: 'Send JSON.' }); return json(r, 200, { ok: await invoke(app, p.slice(11), JSON.parse((await body(q, 5e6)).toString() || '{}'), 'assistant') }); }
      if (p.startsWith('/api/')) {
        if (p === '/api/events' ? u.searchParams.get('key') !== key : !mine(q)) return json(r, 401, { error: 'Reload the window.' });
        if (p === '/api/events') { r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); streams.add(r); r.write(`data: ${JSON.stringify(app.state())}\n\n`); q.on('close', () => streams.delete(r)); return; }
        if (p === '/api/library') return json(r, 200, { mcp: { url: `http://127.0.0.1:${real}/mcp`, command: process.execPath, args: [join(dirname(ui), 'server.mjs'), 'mcp'], env: { ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), ...(real === 4319 ? {} : { AIRTOWER_PORT: String(real) }) } }, tools: [...app.settings.custom, ...LIBRARY], materials: MATERIALS, fonts: await app.fonts() });
        if (p === '/api/upload' && q.method === 'POST') { const o: any = {}; for (const k of ['unit', 'fontId']) if (u.searchParams.get(k)) o[k] = u.searchParams.get(k); await app.importData(u.searchParams.get('name') ?? 'file', new Uint8Array(await body(q)), o); return json(r, 200, { ok: true }); }
        if (p === '/api/gcode') { if (!app.result) return json(r, 404, { error: 'Nothing simulated yet.' }); r.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return r.end(app.result.gcode); }
        if (p === '/api/stock') { if (!app.result) return json(r, 404, { error: 'Nothing simulated yet.' }); const s = app.result.sim.stock; r.writeHead(200, { 'content-type': 'application/octet-stream', 'x-grid': `${s.nx},${s.ny}` }); return r.end(Buffer.from(s.h.buffer, s.h.byteOffset, s.h.byteLength)); }
        if (p === '/api/design') { if (!app.art) return json(r, 200, null); const a = placeArt(app.art, app.place, app.stock); return json(r, 200, { region: a.region, outline: a.outline, lines: a.lines }); }
        if (p === '/api/mesh') { if (!app.mesh) return json(r, 404, { error: 'No model.' }); const m = placeMesh(app.mesh, app.place, app.stock).tris; r.writeHead(200, { 'content-type': 'application/octet-stream' }); return r.end(Buffer.from(m.buffer, m.byteOffset, m.byteLength)); }
        if (q.method === 'POST') return json(r, 200, { ok: await invoke(app, p.slice(5), JSON.parse((await body(q, 5e6)).toString() || '{}'), 'you') });
      }
      if (q.method !== 'GET') return json(r, 404, { error: 'Not found.' });
      const f = normalize(join(ui, p === '/' ? 'index.html' : p)); if (!f.startsWith(normalize(ui)) || !existsSync(f)) return json(r, 404, { error: 'Not found.' });
      r.setHeader('content-type', TYPES[extname(f)] ?? 'application/octet-stream');
      if (p === '/' || p === '/index.html') { r.setHeader('cache-control', 'no-store'); r.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'"); // Only the window that was opened with the key gets it back, so an assistant that can fetch pages cannot press Start.
        if (u.searchParams.get('key') !== key) { r.setHeader('content-type', 'text/plain; charset=utf-8'); r.statusCode = 403; return r.end('Open Airtower from its own window, or from the address it printed when it started.'); }
        r.setHeader('referrer-policy', 'no-referrer'); return r.end(readFileSync(f, 'utf8').replace('__KEY__', key)); }
      createReadStream(f).pipe(r);
    } catch (e: any) { if (!r.headersSent) json(r, 400, { error: String(e?.message ?? e) }); else r.end(); }
  });
  let due: any = null; const push = () => { due ??= setTimeout(() => { due = null; const m = `data: ${JSON.stringify(app.state())}\n\n`; for (const s of streams) s.write(m); }, 80); };
  app.on('change', push); app.on('status', push);
  await new Promise<void>((ok, no) => { srv.once('error', no); srv.listen(port, '127.0.0.1', ok); }); real = (srv.address() as any).port;
  return { port: real, url: `http://127.0.0.1:${real}/?key=${key}`, key, close: () => { for (const s of streams) s.end(); srv.close(); } };
}
