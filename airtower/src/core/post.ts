import type { Move } from './cam/builder.ts';
import type { Cut, Tool } from './tools.ts';
import { AIR } from './machine.ts';

export interface PostOp { name: string; tool: Tool; toolNumber: number; cut: Cut; moves: Move[] }
const ascii = (s: string) => s.replace(/″/g, 'in').replace(/[^\x20-\x7e]/g, '').replace(/[();]/g, ' ').slice(0, 90);
const n = (v: number) => { const s = v.toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

/** Write G-code the Carvera Air firmware accepts: absolute millimetres, straight moves only, tool changes on their own line. */
export function post(ops: PostOp[], o: { title: string; dust?: boolean; air?: boolean }): string {
  const L: string[] = [`; ${ascii(o.title)}`, '; Made with Airtower for the Makera Carvera Air', '; Work zero: front left corner of the stock, Z0 on its top face'];
  for (const [num, t] of new Map(ops.map((p) => [p.toolNumber, p.tool]))) L.push(`; T${num} = ${ascii(t.name)}`);
  L.push('G90 G21 G17', 'G54', `G53 G0 Z${AIR.clearanceZ}`);
  let tool = -1, rpm = 0;
  for (const op of ops) {
    if (!op.moves.length) continue;
    L.push('', `; ${ascii(op.name)}`);
    if (op.toolNumber !== tool) {
      if (tool >= 0) { L.push('M5'); if (o.dust) L.push('M852'); if (o.air) L.push('M9'); }
      L.push(`G53 G0 Z${AIR.clearanceZ}`, `T${op.toolNumber} M6`, `G53 G0 Z${AIR.clearanceZ}`);
      tool = op.toolNumber; rpm = 0;
    }
    let X = NaN, Y = NaN, Z = NaN, F = 0, G = -1;
    const first = op.moves[0];
    if (rpm !== op.cut.rpm) { L.push(`S${op.cut.rpm} M3`); if (!rpm) { if (o.dust) L.push('M851 S100'); if (o.air) L.push('M7'); } rpm = op.cut.rpm; }
    L.push(`G0 X${n(first.x)} Y${n(first.y)}`); X = first.x; Y = first.y; G = 0;
    for (const m of op.moves) {
      const dx = m.x - (Number.isNaN(X) ? m.x : X), dy = m.y - (Number.isNaN(Y) ? m.y : Y), dz = m.z - (Number.isNaN(Z) ? m.z : Z);
      const xs = n(m.x), ys = n(m.y), zs = n(m.z);
      let s = '';
      if (xs !== n(X)) s += ` X${xs}`; if (ys !== n(Y)) s += ` Y${ys}`; if (Number.isNaN(Z) || zs !== n(Z)) s += ` Z${zs}`;
      X = m.x; Y = m.y; Z = m.z;
      if (!s) continue;
      const g = m.k === 0 ? 0 : 1;
      let f = '';
      if (g) {
        let want = m.k === 2 ? op.cut.plunge : op.cut.feed;
        // Going downhill, keep the downward part of the motion within the plunge speed.
        if (m.k === 1 && dz < 0) want = Math.min(want, op.cut.plunge / (-dz / Math.hypot(dx, dy, dz)));
        want = Math.max(20, Math.floor(want / 10) * 10);
        if (want !== F) { f = ` F${want}`; F = want; }
      }
      L.push(`${g !== G ? `G${g}` : `G${g}`}${s}${f}`); G = g;
    }
  }
  L.push('', 'M5'); if (o.dust) L.push('M852'); if (o.air) L.push('M9');
  L.push(`G53 G0 Z${AIR.clearanceZ}`, 'G28', 'M2', '');
  return L.join('\n');
}

/** Give bits new numbers, so the machine only skips a change when that exact bit is already loaded. */
export const renumber = (g: string, map: Record<number, number>) => g.replace(/^T(\d+) M6$/gm, (_, t) => `T${map[+t] ?? t} M6`).replace(/^; T(\d+) = /gm, (_, t) => `; T${map[+t] ?? t} = `);
