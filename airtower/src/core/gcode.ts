import { AIR } from './machine.ts';

/** One straight motion. rapid: G0. line: 1-based line in the file. */
export interface Seg { rapid: boolean; x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; feed: number; rpm: number; on: boolean; tool: number; line: number; /** motion in machine coordinates, height unknown */ park?: boolean }
export interface Parsed { segs: Seg[]; tools: number[]; problems: { line: number; text: string; severity: 'error' | 'warning' }[]; dwell: number; toolChanges: number }
export const HIGH = 40;

export function parseGcode(text: string): Parsed {
  const segs: Seg[] = [], problems: Parsed['problems'] = [], tools: number[] = [];
  let x = 0, y = 0, z = HIGH, abs = true, unit = 1, mode = 0, feed = 1000, rpm = 0, on = false, tool = 0, next = 0, dwell = 0, changes = 0, known = false;
  const add = (rapid: boolean, X: number, Y: number, Z: number, line: number, park = false) => { if (X === x && Y === y && Z === z) return; segs.push({ rapid, x0: x, y0: y, z0: z, x1: X, y1: Y, z1: Z, feed, rpm, on, tool, line, ...(park ? { park } : {}) }); x = X; y = Y; z = Z; };
  const said = new Set<string>();
  const problem = (line: number, text: string, severity: 'error' | 'warning' = 'error') => { if (said.has(text)) return; said.add(text); problems.push({ line, text, severity }); };
  text.split(/\r?\n/).forEach((raw, i) => {
    const ln = i + 1;
    if (raw.length > 126 && !raw.trimStart().startsWith(';')) problem(ln, 'Some lines are longer than 126 characters. The machine throws such lines away.');
    const s = raw.replace(/;.*/, '').replace(/\([^)]*\)/g, '').trim().toUpperCase(); if (!s || s === '%') return;
    const w: [string, number][] = [...s.matchAll(/([A-Z])\s*(-?\d*\.?\d+)/g)].map((m) => [m[1], +m[2]]);
    const get = (c: string) => w.find((p) => p[0] === c)?.[1];
    let g53 = false, motion: number | null = null, skip = false, cycle = false;
    for (const [c, v] of w) {
      if (c === 'G') {
        if (v <= 3 && [0, 1, 2, 3].includes(v)) { mode = v; motion = v; }
        else if (v === 90) abs = true; else if (v === 91) abs = false; else if (v === 20) unit = 25.4; else if (v === 21) unit = 1;
        else if (v === 53) g53 = true;
        else if (v === 28) { add(true, x, y, HIGH, ln, true); known = false; skip = true; }
        else if (v === 4) { dwell += get('P') ?? get('S') ?? 0; skip = true; }
        else if (v === 18 || v === 19) problem(ln, `G${v} arcs are not checked by this simulation.`, 'warning');
        else if ([81, 82, 83, 73].includes(v)) cycle = true;
        else if ([41, 42].includes(v)) problem(ln, 'This file relies on cutter compensation, which the Carvera Air ignores.');
        else if (v === 10 || Math.floor(v) === 92) { problem(ln, `G${v} moves the work zero in the middle of the job, so positions after it cannot be checked.`); skip = true; }
        else if (Math.floor(v) === 38) { problem(ln, 'The file contains probing moves, which are not simulated.', 'warning'); skip = true; }
        else if (![17, 40, 43, 49, 54, 55, 56, 57, 58, 59, 61, 64, 80, 94, 98, 99].includes(v)) problem(ln, `G${v} is not a code this simulation knows.`, 'warning');
      } else if (c === 'M') {
        if (v === 3 || v === 4) on = true; else if (v === 5) on = false;
        else if (v === 6) { const t = get('T') ?? next; if (t !== tool || !tools.length) { tool = t; tools.push(t); changes++; on = false; } }
      } else if (c === 'S') rpm = v; else if (c === 'F') feed = v * unit; else if (c === 'T') next = v;
      else if (c === 'A' || c === 'B') problem(ln, 'The file moves a rotary axis, which is not simulated.');
    }
    if (skip) return;
    const has = w.some(([c]) => c === 'X' || c === 'Y' || c === 'Z');
    if (g53) { add(true, x, y, get('Z') !== undefined ? HIGH : z, ln, true); return; }
    if (!has && !(motion !== null && motion >= 2 && (get('I') !== undefined || get('J') !== undefined))) return;
    const t = (c: string, cur: number) => { const v = get(c); return v === undefined ? cur : abs ? v * unit : cur + v * unit; };
    const X = t('X', x), Y = t('Y', y), Z = t('Z', z);
    if (cycle) { const r = t('R', z); add(true, X, Y, Math.max(z, r), ln); add(true, X, Y, r, ln); add(false, X, Y, Z, ln); add(true, X, Y, r, ln); return; }
    const m = motion ?? mode;
    if (m < 2) { if (!known) { segs.push({ rapid: m === 0, x0: X, y0: Y, z0: z, x1: X, y1: Y, z1: Z, feed, rpm, on, tool, line: ln, park: true }); x = X; y = Y; z = Z; known = true; } else add(m === 0, X, Y, Z, ln); return; }
    let cx = x + (get('I') ?? 0) * unit, cy = y + (get('J') ?? 0) * unit; const R = get('R');
    if (R !== undefined) { const r = R * unit, dx = X - x, dy = Y - y, q = Math.hypot(dx, dy), h = Math.sqrt(Math.max(0, r * r - (q * q) / 4)) * ((m === 2) === r > 0 ? -1 : 1); cx = (x + X) / 2 - (dy / q) * h; cy = (y + Y) / 2 + (dx / q) * h; }
    const r = Math.hypot(x - cx, y - cy), a0 = Math.atan2(y - cy, x - cx); let da = Math.atan2(Y - cy, X - cx) - a0;
    if (m === 2 && da >= -1e-9) da -= 2 * Math.PI; if (m === 3 && da <= 1e-9) da += 2 * Math.PI;
    if (Math.abs(r - Math.hypot(X - cx, Y - cy)) > 0.1) problem(ln, 'An arc does not end where it should.', 'warning');
    const k = Math.max(2, Math.ceil(Math.abs(da) / (2 * Math.acos(Math.max(0.5, 1 - 0.01 / Math.max(r, 0.02)))))), z0 = z;
    for (let j = 1; j <= k; j++) { const a = a0 + (da * j) / k; if (j === k) add(false, X, Y, Z, ln); else add(false, cx + r * Math.cos(a), cy + r * Math.sin(a), z0 + ((Z - z0) * j) / k, ln); }
  });
  return { segs, tools, problems, dwell, toolChanges: changes };
}

/** Seconds per motion, using the machine's own acceleration and cornering limits. */
export function timing(segs: Seg[]): Float64Array {
  const n = segs.length, len = new Float64Array(n), v = new Float64Array(n), ent = new Float64Array(n + 1), out = new Float64Array(n), a = AIR.accel;
  let px = 0, py = 0, pz = 0;
  for (let i = 0; i < n; i++) {
    const s = segs[i], dx = s.x1 - s.x0, dy = s.y1 - s.y0, dz = s.z1 - s.z0, l = Math.hypot(dx, dy, dz); len[i] = l;
    let f = s.rapid ? AIR.rapid : s.feed; if (l > 0) f = Math.min(f, AIR.maxFeedXY / Math.max(1e-9, Math.max(Math.abs(dx), Math.abs(dy)) / l), AIR.maxFeedZ / Math.max(1e-9, Math.abs(dz) / l));
    v[i] = Math.max(0.1, f / 60);
    if (l > 0) {
      const ux = dx / l, uy = dy / l, uz = dz / l, cos = -(px * ux + py * uy + pz * uz);
      let j = 0;
      if (i && (px || py || pz) && cos < 0.999) { const sh = Math.sqrt(Math.max(0, 0.5 * (1 - cos))); j = sh > 0.9999 ? Infinity : Math.sqrt((a * AIR.junctionDeviation * sh) / (1 - sh)); }
      ent[i] = Math.min(j, v[i], i ? v[i - 1] : 0); px = ux; py = uy; pz = uz;
    }
  }
  for (let i = n - 1; i >= 0; i--) ent[i] = Math.min(ent[i], Math.sqrt(ent[i + 1] ** 2 + 2 * a * len[i]));
  for (let i = 0; i < n; i++) ent[i + 1] = Math.min(ent[i + 1], Math.sqrt(ent[i] ** 2 + 2 * a * len[i]));
  for (let i = 0; i < n; i++) {
    const l = len[i]; if (!l) continue; const v0 = ent[i], v1 = ent[i + 1], vp = Math.min(v[i], Math.sqrt((2 * a * l + v0 * v0 + v1 * v1) / 2));
    const d = (vp * vp - v0 * v0 + vp * vp - v1 * v1) / (2 * a); out[i] = (vp - v0 + (vp - v1)) / a + Math.max(0, l - d) / vp;
  }
  return out;
}
