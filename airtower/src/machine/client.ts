import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { connect, type Socket } from 'node:net';
import { crc16, Decoder, encode, T, type Frame } from './frame.ts';

export interface Status {
  state: string; mpos: number[]; wpos: number[]; feed: number; rpm: number; targetRpm: number; feedOverride: number;
  tool: number; tlo: number; targetTool: number; percent?: number; elapsed?: number; line?: number; halt?: number; playing: boolean; raw: string; at: number;
}
/** Truly at rest. Between two moves of a job the machine briefly says Idle while the spindle still turns. */
export const atRest = (s: Status) => s.state === 'Idle' && !s.playing && s.rpm < 100;
/** Community firmware says in P whether a file is playing. Makera's only sends P while one is. Reads the status line the firmware prints, such as <Idle|MPos:..|WPos:..|F:..|S:..|T:..|P:..>. */
export function parseStatus(s: string): Status | null {
  const m = /<([^>]*)>/.exec(s); if (!m) return null;
  const [state, ...f] = m[1].split('|'), g: Record<string, number[]> = {};
  for (const x of f) { const i = x.indexOf(':'); if (i > 0) g[x.slice(0, i)] = x.slice(i + 1).split(',').map(Number); }
  if (!g.MPos || !g.WPos || [...g.MPos, ...g.WPos].some(Number.isNaN)) return null;
  return { state, mpos: g.MPos, wpos: g.WPos, feed: g.F?.[0] ?? 0, feedOverride: g.F?.[2] ?? 100, rpm: g.S?.[0] ?? 0, targetRpm: g.S?.[1] ?? 0, tool: g.T?.[0] ?? -1, tlo: g.T?.[1] ?? 0, targetTool: g.T?.[2] ?? -1, line: g.P?.[0], percent: g.P?.[1], elapsed: g.P?.[2], halt: g.H?.[0], playing: !!g.P && (g.P.length < 4 || g.P[3] === 1), raw: m[0], at: Date.now() };
}
/** Alarm numbers from HALT_REASON in Makera's firmware. */
export const HALT: Record<number, string> = { 1: 'Stopped by you', 2: 'Homing failed', 3: 'The probe did not touch anything', 4: 'Tool length measurement failed', 5: 'Tool change failed', 6: 'Invalid tool number', 7: 'No tool found', 8: 'A tool is already loaded', 9: 'The spindle overheated', 10: 'A soft travel limit was reached', 11: 'The cover was opened', 12: 'The probe is dead or not set', 13: 'The emergency stop button is pressed', 14: 'The power supply overheated', 15: 'The machine has not been homed', 21: 'A travel limit switch was hit', 22: 'The X motor reported a fault', 23: 'The Y motor reported a fault', 24: 'The Z motor reported a fault', 25: 'The spindle stalled', 26: 'The memory card failed' };

export interface Found { name: string; address: string; port: number; busy: boolean }
/** Machines announce themselves on the local network by UDP. This only listens. */
export function discover(ms = 3500, port = 3333): Promise<Found[]> {
  return new Promise((resolve, reject) => {
    const s = createSocket({ type: 'udp4', reuseAddr: true }), found = new Map<string, Found>();
    s.on('message', (b) => { const p = b.toString('utf8').replace(/[\0\r\n]+$/, '').split(','); if (p.length === 4 && /^\d+\.\d+\.\d+\.\d+$/.test(p[1]) && +p[2] > 0 && +p[2] < 65536) found.set(p[1], { name: p[0].replace(/[^\x20-\x7e]/g, '').slice(0, 40), address: p[1], port: +p[2], busy: p[3] === '1' }); });
    s.on('error', (e: any) => { s.close(); reject(new Error(e.code === 'EADDRINUSE' ? 'Another program, probably the Makera controller, is already listening for machines. Close it and try again.' : `Could not search the network: ${e.message}`)); });
    s.bind(port, () => setTimeout(() => { s.close(); resolve([...found.values()]); }, ms));
  });
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One connection to one Carvera. Emits 'status', 'log' and 'closed'. */
export class Machine extends EventEmitter {
  status: Status | null = null; protocol: 'framed' | 'text' | null = null; host = ''; model = ''; version = '';
  private sock: Socket | null = null; private dec = new Decoder(); private text = ''; private timer: any = null; private lastSeen = 0;
  private transfer: ((f: Frame | Buffer) => void) | null = null;
  get connected() { return !!this.sock && !!this.protocol; }

  async connect(host: string, port = 2222): Promise<void> {
    this.disconnect();
    const s = await new Promise<Socket>((res, rej) => {
      const k = connect({ host, port }); k.setNoDelay(true);
      const t = setTimeout(() => { k.destroy(); rej(new Error(`No answer from ${host}. Check that the machine is on and on the same network.`)); }, 6000);
      k.once('connect', () => { clearTimeout(t); res(k); });
      k.once('error', (e: any) => { clearTimeout(t); rej(new Error(e.code === 'ECONNREFUSED' ? `${host} refused the connection. Only one program can control the machine at a time, so close the Makera controller first.` : `Could not reach ${host}: ${e.message}`)); });
    });
    this.sock = s; this.host = `${host}:${port}`; this.dec = new Decoder(); this.text = ''; this.status = null;
    s.on('data', (b) => this.onData(b as Buffer)); s.on('error', () => {}); s.on('close', () => { if (this.sock === s) this.drop('The connection to the machine was lost.'); });
    // Older firmware answers a bare question mark. Newer firmware ignores it and only answers packets.
    for (const p of ['text', 'framed'] as const) for (let i = 0; i < 2 && !this.protocol; i++) {
      s.write(p === 'text' ? '?' : encode(T.realtime, '?')); const until = Date.now() + 700;
      while (Date.now() < until && !this.status) await wait(20);
      if (this.status) this.protocol = p;
    }
    if (!this.protocol) { this.disconnect(); throw new Error('Something answered, but it does not talk like a Carvera. Check the address.'); }
    this.lastSeen = Date.now();
    this.timer = setInterval(() => { if (this.transfer) return; if (Date.now() - this.lastSeen > 6000) return this.drop('The machine stopped answering.'); this.realtime('?'); }, 250);
    this.command('model'); this.command('version');
  }
  disconnect() { const s = this.sock; this.sock = null; this.protocol = null; clearInterval(this.timer); this.status = null; this.model = this.version = ''; s?.destroy(); }
  private drop(why: string) { if (!this.sock) return; const t = this.transfer; this.disconnect(); this.emit('closed', why); t?.(Buffer.alloc(0)); }

  private onData(b: Buffer) {
    this.lastSeen = Date.now();
    if (this.protocol !== 'text') {
      const fr = this.dec.push(b);
      for (const f of fr) { if (this.transfer && f.type >= 0xb0 && f.type <= 0xb6) this.transfer(f); else this.onText(f.payload.toString('utf8')); }
      if (this.protocol === 'framed' || fr.length) return;
    } else if (this.transfer) { this.transfer(b); return; }
    this.onText(b.toString('utf8'));
  }
  private onText(s: string) {
    this.text += s; if (!s.endsWith('\n') && !/>\s*$/.test(s) && this.protocol === 'framed') this.text += '\n';
    if (this.text.length > 1e5) this.text = this.text.slice(-1e4);
    this.text = this.text.replace(/<[^<>\n]*>\s?/g, (m) => { const st = parseStatus(m); if (st) { this.status = st; this.emit('status', st); } return ''; });
    let i; while ((i = this.text.indexOf('\n')) >= 0) {
      const l = this.text.slice(0, i).replace(/[\r\0]/g, '').trim(); this.text = this.text.slice(i + 1); if (!l || l === 'ok') continue;
      const m = /^(model|version)\s*=\s*(.+)$/.exec(l); if (m) { if (m[1] === 'model') this.model = m[2]; else this.version = m[2]; }
      this.emit('log', l);
    }
  }
  private send(b: Buffer | string) { if (!this.sock) throw new Error('The machine is not connected.'); this.sock.write(b); }
  realtime(c: string | number) { const b: Buffer = typeof c === 'string' ? Buffer.from(c) : Buffer.from([c]); this.send(this.protocol === 'framed' ? encode(T.realtime, b) : b); }
  command(s: string) {
    if (!this.protocol) throw new Error('The machine is not connected.');
    if (this.transfer) throw new Error('A file is being sent to the machine. Wait for it to finish.');
    if (/[\r\n]/.test(s) || s.length > 120) throw new Error('Commands must be one short line.');
    this.emit('log', `> ${s}`); this.send(this.protocol === 'framed' ? encode(T.command, s) : `${s}\n`);
  }
  /** Immediate stop. The machine drops into an alarm and must be unlocked and homed again. */
halt() {
    const t = this.transfer; if (t) { this.send(this.protocol === 'framed' ? encode(T.cancel, 'ok') : Buffer.from([0x16, 0x16])); t(this.protocol === 'framed' ? { type: T.cancel, payload: Buffer.alloc(0) } as Frame : Buffer.from([0x16])); }
    this.realtime(0x18);
    // While it is taking in a file, older firmware can mistake the stop for part of that file, so repeat it until the machine reports the alarm.
    const sock = this.sock; let n = 0, timer: any; const done = () => { clearInterval(timer); this.off('status', seen); }, seen = (s: Status) => { if (s.state === 'Alarm') done(); };
    this.on('status', seen); timer = setInterval(() => { if (this.sock !== sock || ++n > 12) return done(); try { this.realtime(0x18); this.realtime('?'); } catch { done(); } }, 150);
  }

  async waitFor(test: (s: Status) => boolean, ms: number, what: string): Promise<Status> {
    const start = Date.now();
    while (Date.now() - start < ms) { if (!this.connected) throw new Error('The connection to the machine was lost.'); if (this.status && this.status.at >= start && test(this.status)) return this.status; await wait(50); }
    throw new Error(what);
  }

  async upload(path: string, data: Buffer, progress: (f: number) => void = () => {}): Promise<void> {
    if (!/^\/sd\/gcodes\/[\w.-]{1,48}$/.test(path)) throw new Error('Unsafe file name for the machine.');
    if (!data.length) throw new Error('Nothing to send.');
    if (this.transfer) throw new Error('A file is already being sent.');
    const md5 = createHash('md5').update(data).digest('hex'), q: (Frame | Buffer)[] = []; let wake = () => {};
    this.transfer = (f) => { q.push(f); wake(); };
    const next = async (ms: number) => { if (!q.length) await Promise.race([new Promise<void>((r) => (wake = r)), wait(ms)]); if (!this.sock) throw new Error('The connection was lost while sending the file.'); return q.shift(); };
    try { await (this.protocol === 'framed' ? this.sendFramed(path, data, md5, next, progress) : this.sendText(path, data, md5, next, progress)); }
    catch (e) { if (this.sock) this.send(this.protocol === 'framed' ? encode(T.cancel, 'ok') : Buffer.from([0x16, 0x16])); throw e; }
    finally { this.transfer = null; this.lastSeen = Date.now(); }
  }
  private async sendFramed(path: string, data: Buffer, md5: string, next: (ms: number) => Promise<any>, progress: (f: number) => void) {
    const SIZE = 8192, total = Math.ceil(data.length / SIZE), meta = () => this.send(encode(T.md5, md5));
    this.send(encode(T.fileStart, `upload ${path}`)); meta(); let last = meta, quiet = 0;
    for (;;) {
      const f: Frame | undefined = await next(3000);
      if (!f) { if (++quiet > 8) throw new Error('The machine stopped answering while the file was being sent.'); last(); continue; }
      quiet = 0;
      if (f.type === T.md5) (last = meta)();
      else if (f.type === T.view) (last = () => { const v = Buffer.alloc(6); v.writeUInt32BE(total, 0); v.writeUInt16BE(SIZE, 4); this.send(encode(T.view, v)); })();
      else if (f.type === T.data) {
        const n = f.payload.readUInt32BE(0); if (n < 1 || n > total) throw new Error('The machine asked for a part of the file that does not exist.');
        (last = () => { const h = Buffer.alloc(4); h.writeUInt32BE(n, 0); this.send(encode(T.data, Buffer.concat([h, data.subarray((n - 1) * SIZE, n * SIZE)]))); })(); progress(n / total);
      } else if (f.type === T.retry) last();
      else if (f.type === T.end) return;
      else if (f.type === T.cancel) throw new Error('The machine refused the file. It must be idle, with a working memory card.');
    }
  }
  private async sendText(path: string, data: Buffer, md5: string, next: (ms: number) => Promise<any>, progress: (f: number) => void) {
    const pack = (seq: number, p: Buffer) => {
      const big = p.length > 128, size = big ? 8192 : 128, lh = big ? 2 : 1, body = Buffer.alloc(lh + size, 0x1a);
      if (big) body.writeUInt16BE(p.length, 0); else body[0] = p.length; p.copy(body, lh);
      const c = Buffer.alloc(2); c.writeUInt16BE(crc16(body), 0); return Buffer.concat([Buffer.from([big ? 2 : 1, seq & 255, 255 - (seq & 255)]), body, c]);
    };
    let buf = Buffer.alloc(0);
    const byte = async (want: number[], ms: number): Promise<number> => { const end = Date.now() + ms; for (;;) { for (let i = 0; i < buf.length; i++) if (want.includes(buf[i])) { const v = buf[i]; buf = buf.subarray(i + 1); return v; } buf = Buffer.alloc(0); if (Date.now() > end) return -1; const n = await next(Math.max(50, end - Date.now())); if (n) buf = Buffer.concat([buf, n]); } };
    this.send(`upload ${path}\n`); if ((await byte([0x43], 10000)) < 0) throw new Error('The machine did not accept the file.');
    const total = Math.ceil(data.length / 8192);
    for (let k = 0; k <= total; k++) {
      const p = pack(k, k ? data.subarray((k - 1) * 8192, k * 8192) : Buffer.from(md5));
      for (let tries = 0; ; tries++) { this.send(p); const r = await byte([0x06, 0x15, 0x16], 10000); if (r === 0x06) break; if (r !== 0x15 || tries > 4) throw new Error('The machine stopped accepting the file.'); }
      progress(k / total);
    }
    this.send(Buffer.from([0x04])); if ((await byte([0x06], 10000)) < 0) throw new Error('The machine did not confirm the file.');
  }
}
