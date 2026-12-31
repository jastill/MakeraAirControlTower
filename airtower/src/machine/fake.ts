import { createServer, type Server, type Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { parseGcode, timing, type Seg } from '../core/gcode.ts';
import { crc16, Decoder, encode, T } from './frame.ts';

/** A stand-in Carvera Air that speaks both firmware protocols, for practice and for tests. Nothing physical moves. */
export class FakeAir {
  state = 'Idle'; m = [-5, -21, -3]; off = [-200, -160, -90]; tool = -1; target = -1; rpm = 0; homed = true; files = new Map<string, Buffer>(); halt = 0; log: string[] = [];
  private srv: Server; private job: { segs: Seg[]; t: Float64Array; i: number; at: number; elapsed: number; lines: number } | null = null; private timer: any; private pendingTool: (() => void) | null = null; private last = Date.now();
  constructor(public protocol: 'framed' | 'text' = 'framed', public speed = 20) { this.srv = createServer((s) => this.client(s)); this.timer = setInterval(() => this.tick(), 50); this.timer.unref?.(); }
  listen(port = 0): Promise<number> { return new Promise((r) => this.srv.listen(port, '127.0.0.1', () => r((this.srv.address() as any).port))); }
  close() { clearInterval(this.timer); this.srv.close(); }
  statusLine() {
    const f = (a: number[]) => [...a, 0, 0].map((v) => v.toFixed(4)).join(','), w = this.m.map((v, i) => v - this.off[i]), j = this.job;
    return `<${this.state}|MPos:${f(this.m)}|WPos:${f(w)}|F:${this.state === 'Run' ? '1000.0' : '0.0'},3000.0,100.0|S:${this.rpm.toFixed(1)},${this.rpm.toFixed(1)},100.0,0,24.7,22.9,0,0,0|T:${this.tool},-20.734,${this.target}|W:0.00|L:0, 0, 0, 0.0,100.0${j ? `|P:${j.segs[Math.min(j.i, j.segs.length - 1)]?.line ?? 0},${Math.floor((100 * j.i) / j.segs.length)},${Math.floor(j.elapsed)}` : ''}${this.halt ? `|H:${this.halt}` : ''}|C:2,1,0,1>\n`;
  }
  private tick() {
    const now = Date.now(), dt = ((now - this.last) / 1000) * this.speed; this.last = now; const j = this.job; if (!j || this.state !== 'Run') return;
    j.at += dt; j.elapsed += dt;
    while (j.i < j.segs.length && j.at >= j.t[j.i]) {
      const s = j.segs[j.i]; if (s.tool && s.tool !== this.tool) { this.change(s.tool, () => { this.state = 'Run'; }); return; }
      j.at -= j.t[j.i]; j.i++; this.rpm = s.on ? s.rpm : 0; this.m = s.park ? [this.m[0], this.m[1], -3] : [s.x1 + this.off[0], s.y1 + this.off[1], s.z1 + this.off[2]];
    }
    // Like the real firmware, it says Idle for a moment before the last move, with the spindle still turning.
    if (j.i >= j.segs.length) { this.state = 'Idle'; this.rpm = 9000; setTimeout(() => { if (this.job !== j || this.state !== 'Idle') return; this.state = 'Run'; this.rpm = 0; j.i = 0; setTimeout(() => { if (this.job !== j || this.state !== 'Run') return; this.job = null; this.state = 'Idle'; this.m = [-5, -21, -3]; }, 400); }, 500); j.t = new Float64Array(j.segs.length).fill(1e9); }
  }
  private change(t: number, done: () => void) { this.state = 'Tool'; this.rpm = 0; this.target = t; this.m = [-33, -7, -3]; this.pendingTool = () => { this.tool = t; this.target = -1; this.state = 'Idle'; done(); }; }
  private exec(c: string, say: (s: string) => void) {
    this.log.push(c); const [cmd, ...a] = c.trim().split(/\s+/), g = c.toUpperCase();
    if (cmd === 'model') return say('model = CA1, 2, 1, 0\n'); if (cmd === 'version') return say(`version = ${this.protocol === 'framed' ? '1.0.9' : '2.0.0c'}\n`);
    if (g === '$X' || g === 'M999') { this.halt = 0; this.state = 'Idle'; return say('ok\n'); }
    if (g === '$H') { this.halt = 0; this.state = 'Home'; this.homed = true; setTimeout(() => { this.state = 'Idle'; this.m = [-5, -21, -3]; }, 400); return; }
    if (this.state === 'Alarm') return say('error:Alarm lock\n');
    if (cmd === 'play') { const f = this.files.get(a[0]); if (!f) return say(`File not found: ${a[0]}\n`); if (!this.homed) return; const p = parseGcode(f.toString()); this.job = { segs: p.segs, t: timing(p.segs), i: 0, at: 0, elapsed: 0, lines: 0 }; this.last = Date.now(); this.state = 'Run'; return say(`Playing ${a[0]}\n`); }
    if (cmd === 'suspend') { if (this.job) this.state = 'Pause'; return say('Suspended, resume to continue playing\n'); }
    if (cmd === 'resume') { if (this.state === 'Pause') this.state = 'Run'; return; }
    if (cmd === 'abort') { this.job = null; this.state = 'Idle'; this.rpm = 0; return say('Aborted playing or paused file. \n'); }
    if (g === 'M490.2') { const p = this.pendingTool; this.pendingTool = null; p?.(); return; }
    const t = /^T(\d+) M6$/.exec(g); if (t) { if (+t[1] !== this.tool) this.change(+t[1], () => {}); return; }
    if (g.startsWith('G21 G91 G1')) { for (const [, x, v] of g.matchAll(/([XYZ])(-?[\d.]+)/g)) this.m['XYZ'.indexOf(x)] += +v; return; }
    if (g.startsWith('G10 L20')) { for (const [, x, v] of g.slice(7).matchAll(/([XYZ])(-?[\d.]+)/g)) { const i = 'XYZ'.indexOf(x); this.off[i] = this.m[i] - +v; } return say('ok\n'); }
    say('ok\n');
  }
  private client(s: Socket) {
    s.on('error', () => {}); const dec = new Decoder(); let up: any = null, buf: Buffer = Buffer.alloc(0);
    const halt = () => { this.halt = 1; this.state = 'Alarm'; this.job = null; this.rpm = 0; };
    if (this.protocol === 'framed') {
      const say = (t: string) => s.write(encode(T.text, t)), ask = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n, 0); s.write(encode(T.data, b)); };
      s.on('data', (b) => { for (const f of dec.push(b as Buffer)) {
        if (f.type === T.realtime) { if (f.payload[0] === 63) s.write(encode(T.status, this.statusLine())); else if (f.payload[0] === 0x18) halt(); }
        else if (f.type === T.command) this.exec(f.payload.toString(), say);
        else if (f.type === T.fileStart) up = { path: f.payload.toString().split(' ')[1], parts: [] };
        else if (up && f.type === T.md5) { up.md5 = f.payload.toString(); s.write(encode(T.view)); }
        else if (up && f.type === T.view) { up.total = f.payload.readUInt32BE(0); ask(1); }
        else if (up && f.type === T.data) { const n = f.payload.readUInt32BE(0); up.parts[n - 1] = f.payload.subarray(4); if (n < up.total) ask(n + 1); else { const d = Buffer.concat(up.parts); if (createHash('md5').update(d).digest('hex') === up.md5) { this.files.set(up.path, d); s.write(encode(T.end)); say('Info: upload success\n'); } else s.write(encode(T.cancel)); up = null; } }
      } }); return;
    }
    const say = (t: string) => s.write(t);
    s.on('data', (b) => {
      buf = Buffer.concat([buf, b as Buffer]);
      while (buf.length) {
        if (up) {
          if (buf[0] === 4) { buf = buf.subarray(1); this.files.set(up.path, Buffer.concat(up.parts)); up = null; s.write(Buffer.from([6])); say('Info: upload success\n'); continue; }
          if (buf[0] === 0x16) { up = null; buf = Buffer.alloc(0); break; }
          const big = buf[0] === 2, n = big ? 8199 : 134; if (buf.length < n) break; const p = buf.subarray(0, n); buf = buf.subarray(n); const body = p.subarray(3, n - 2);
          if (crc16(body) !== p.readUInt16BE(n - 2)) { s.write(Buffer.from([0x15])); continue; }
          const l = big ? body.readUInt16BE(0) : body[0]; if (up.seq++) up.parts.push(Buffer.from(body.subarray(big ? 2 : 1, (big ? 2 : 1) + l))); s.write(Buffer.from([6])); continue;
        }
        if (buf[0] === 63) { say(this.statusLine()); buf = buf.subarray(1); continue; } if (buf[0] === 0x18) { halt(); buf = buf.subarray(1); continue; }
        const i = buf.indexOf(10); if (i < 0) break; const c = buf.subarray(0, i).toString().trim(); buf = buf.subarray(i + 1);
        if (c.startsWith('upload ')) { up = { path: c.split(' ')[1], parts: [], seq: 0 }; s.write('C'); } else if (c) this.exec(c, say);
      }
    });
  }
}
