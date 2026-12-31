/** Packet format used by Makera firmware 1.0.4 and later, and by community firmware 2.1 and later. */
export const T = { realtime: 0xa1, command: 0xa2, fileStart: 0xb0, md5: 0xb1, view: 0xb2, data: 0xb3, end: 0xb4, cancel: 0xb5, retry: 0xb6, status: 0x81, diag: 0x82, text: 0x90 } as const;

const table = new Uint16Array(256);
for (let i = 0; i < 256; i++) { let c = i << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1; table[i] = c & 0xffff; }
export function crc16(b: Uint8Array): number { let c = 0; for (const v of b) c = ((c << 8) ^ table[((c >> 8) ^ v) & 255]) & 0xffff; return c; }

export function encode(type: number, payload: Uint8Array | string = new Uint8Array()): Buffer {
  const p: Buffer = typeof payload === 'string' ? Buffer.from(payload) : Buffer.from(payload), out = Buffer.alloc(p.length + 9);
  out.writeUInt16BE(0x8668, 0); out.writeUInt16BE(p.length + 3, 2); out[4] = type; p.copy(out, 5);
  out.writeUInt16BE(crc16(out.subarray(2, 5 + p.length)), 5 + p.length); out.writeUInt16BE(0x55aa, 7 + p.length);
  return out;
}
export interface Frame { type: number; payload: Buffer }
export class Decoder {
  private buf: Buffer = Buffer.alloc(0);
  push(chunk: Buffer): Frame[] {
    this.buf = Buffer.concat([this.buf, chunk]); const out: Frame[] = [];
    for (;;) {
      let i = 0; while (i + 1 < this.buf.length && !(this.buf[i] === 0x86 && this.buf[i + 1] === 0x68)) i++;
      if (i) this.buf = this.buf.subarray(i);
      if (this.buf.length < 9) break;
      const len = this.buf.readUInt16BE(2);
      if (len < 3 || len > 8300) { this.buf = this.buf.subarray(2); continue; }
      if (this.buf.length < len + 6) break;
      const ok = this.buf.readUInt16BE(len + 4) === 0x55aa && crc16(this.buf.subarray(2, len + 2)) === this.buf.readUInt16BE(len + 2);
      if (!ok) { this.buf = this.buf.subarray(2); continue; }
      out.push({ type: this.buf[4], payload: Buffer.from(this.buf.subarray(5, len + 2)) }); this.buf = this.buf.subarray(len + 6);
    }
    return out;
  }
}
