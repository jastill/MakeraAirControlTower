import { area, bbox, difference, islands, offset, regionArea, union, type Pt, type Region, type Ring } from './geom.ts';
import { drill, engrave, pocket, profile, face } from './cam/ops2d.ts';
import { finish, prepare, rough, type Prepared } from './cam/surface.ts';
import { medialAxis, vcarve, vcarveFlat, vcarveLimit } from './cam/vcarve.ts';
import type { PathBuilder } from './cam/builder.ts';
import { transform, type Mesh } from './import/mesh.ts';
import type { Artwork } from './import/artwork.ts';
import { AIR } from './machine.ts';
import { parseGcode } from './gcode.ts';
import { post, type PostOp } from './post.ts';
import { simulate, type Issue, type SimResult, type StockSpec, type Target } from './sim.ts';
import { material, speeds, vDepth, vMaxDepth, type Cut, type MaterialId, type Tool } from './tools.ts';

export type OpType = 'vcarve' | 'pocket' | 'profile' | 'engrave' | 'drill' | 'rough' | 'finish' | 'face';
export type Goal = 'carve' | 'pocket' | 'cutout' | 'engrave' | 'model';
export type Shapes = 'art' | 'outline' | 'flat';
export interface OpSpec {
  id: string; type: OpType; name: string; toolId: string; enabled: boolean;
  /** Which shapes to cut. flat: the wide areas a V bit leaves behind. */ shapes?: Shapes;
  /** mm below the top of the stock */ depth?: number;
  side?: 'outside' | 'inside' | 'on'; tabs?: number;
  /** For flat: the V bit whose carving this clears */ forTool?: string;
  allowance?: number; stepover?: number; along?: 'x' | 'y';
  /** Overrides for the suggested speeds */ rpm?: number; feed?: number; plunge?: number; stepdown?: number;
  /** Why this bit and these settings were suggested */ why?: string[];
}
export interface Placement { scale: number; rotate: number; /** which side of the model faces up */ up: '+z' | '-z' | '+x' | '-x' | '+y' | '-y'; x: number | null; y: number | null }
export interface JobSpec {
  name: string; art?: Artwork; mesh?: Mesh; gcode?: string; stock: StockSpec; material: MaterialId; place: Placement; ops: OpSpec[];
  tools: Tool[]; gcodeTools?: Record<number, string>; dust: boolean; air: boolean;
}
export const SAFE_Z = 5;
export const THROUGH = 0.3;

export function placeArt(a: Artwork, p: Placement, stock: StockSpec): Artwork {
  const c = Math.cos((p.rotate * Math.PI) / 180) * p.scale, s = Math.sin((p.rotate * Math.PI) / 180) * p.scale;
  const f = ([x, y]: Pt): Pt => [x * c - y * s, x * s + y * c];
  const turn = { region: a.region.map((r) => r.map(f)), outline: a.outline?.map(f), lines: a.lines.map((l) => l.map(f)), circles: a.circles.map((k) => ({ c: f(k.c), r: k.r * p.scale })) };
  const b = bbox([...turn.region, ...(turn.outline ? [turn.outline] : []), ...turn.lines]);
  const dx = (p.x ?? (stock.x - (b.maxX - b.minX)) / 2) - b.minX, dy = (p.y ?? (stock.y - (b.maxY - b.minY)) / 2) - b.minY;
  const m = ([x, y]: Pt): Pt => [x + dx, y + dy];
  return { ...a, region: turn.region.map((r) => r.map(m)), outline: turn.outline?.map(m), lines: turn.lines.map((l) => l.map(m)), circles: turn.circles.map((k) => ({ c: m(k.c), r: k.r })), box: { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy } };
}
const UP: Record<Placement['up'], (x: number, y: number, z: number) => [number, number, number]> = {
  '+z': (x, y, z) => [x, y, z], '-z': (x, y, z) => [x, -y, -z], '+y': (x, y, z) => [x, -z, y], '-y': (x, y, z) => [x, z, -y], '+x': (x, y, z) => [-z, y, x], '-x': (x, y, z) => [z, y, -x],
};
export function placeMesh(m: Mesh, p: Placement, stock: StockSpec): Mesh {
  const c = Math.cos((p.rotate * Math.PI) / 180), s = Math.sin((p.rotate * Math.PI) / 180), up = UP[p.up];
  const a = transform(m, (x, y, z) => { const q = up(x * p.scale, y * p.scale, z * p.scale); return [q[0] * c - q[1] * s, q[0] * s + q[1] * c, q[2]]; });
  const dx = (p.x ?? (stock.x - (a.max[0] - a.min[0])) / 2) - a.min[0], dy = (p.y ?? (stock.y - (a.max[1] - a.min[1])) / 2) - a.min[1], dz = -a.max[2];
  return transform(a, (x, y, z) => [x + dx, y + dy, z + dz]);
}
export const artSize = (a: Artwork, p: Placement) => { const b = placeArt(a, { ...p, x: 0, y: 0 }, { x: 0, y: 0, z: 0 }).box; return { x: b.maxX - b.minX, y: b.maxY - b.minY }; };
export const meshSize = (m: Mesh, p: Placement) => { const a = placeMesh(m, { ...p, x: 0, y: 0 }, { x: 0, y: 0, z: 0 }); return { x: a.max[0], y: a.max[1], z: -a.min[2] }; };

// ---------- choosing bits ----------

export interface Choice { tool: Tool; score: number; pros: string[]; cons: string[] }
const METAL = new Set<MaterialId>(['aluminum', 'brass', 'copper']);
const f1 = (n: number) => n.toFixed(n < 1 ? 2 : 1).replace(/\.0$/, '');
const pct = (n: number) => (n < 0.01 ? 'under 1%' : `${Math.round(n * 100)}%`);

function usable(t: Tool, m: MaterialId): string | null {
  if (!AIR.collets.some((c) => Math.abs(c - t.shank) < 0.03)) return `No Carvera Air collet fits a ${t.shank} mm shank.`;
  if (METAL.has(m) && !t.metal && !t.custom) return `Not made for ${material(m).name.toLowerCase()}.`;
  if (t.cut === 'corn' && m !== 'fr4' && m !== 'carbon') return 'Made for circuit board and carbon fiber.';
  return null;
}
/** Small preferences that apply to every cut. */
function common(t: Tool, m: MaterialId, c: Choice) {
  if (Math.abs(t.shank - 3.175) < 0.03) { c.score += 0.3; c.pros.push('Fits the 1/8 inch collet that comes with the machine.'); }
  else c.cons.push(`Needs the ${t.shank} mm collet.`);
  if (t.metal && !METAL.has(m)) { c.score -= 0.8; c.cons.push('Made mainly for metal.'); }
  if (t.presets[m]) { c.score += 0.6; c.pros.push('Makera publishes tested speeds for this bit in this material.'); }
  else c.cons.push('No published speeds for this material, so the speeds are a cautious estimate.');
}
const rank = (c: Choice[]) => c.sort((a, b) => b.score - a.score);

export function chooseVbit(chains: [number, number, number][][], tools: Tool[], m: MaterialId, maxDepth: number): Choice[] {
  let total = 0; const w: [number, number][] = [];
  for (const c of chains) for (let i = 1; i < c.length; i++) { const l = Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]); total += l; w.push([(c[i][2] + c[i - 1][2]) / 2, l]); }
  w.sort((a, b) => a[0] - b[0]);
  const widest = w.length ? w[w.length - 1][0] : 0; let acc = 0, typical = widest; for (const [d, l] of w) { acc += l; if (acc >= total / 2) { typical = d; break; } }
  return rank(tools.filter((t) => t.kind === 'vbit' && !usable(t, m)).map((t) => {
    const lost = total ? w.reduce((s, [d, l]) => s + (d < (t.tip ?? 0) / 2 ? l : 0), 0) / total : 0;
    const lim = Math.min(maxDepth, vMaxDepth(t)), deep = Math.min(lim, vDepth(t, widest)), typ = Math.min(lim, vDepth(t, typical));
    const flat = total ? w.reduce((s, [d, l]) => s + (vDepth(t, d) > lim ? l : 0), 0) / total : 0;
    const c: Choice = { tool: t, score: 10, pros: [], cons: [] };
    c.score -= lost * 25 + flat * 6 + Math.abs(Math.log2(Math.max(0.02, typ) / 1.5)) * 1.2;
    if (lost < 0.03) c.pros.push(`The ${f1(t.tip ?? 0)} mm tip reaches into the finest lines.`); else c.cons.push(`The ${f1(t.tip ?? 0)} mm tip is too wide for ${pct(lost)} of the lines, so fine corners go soft.`);
    if (typ >= 0.4) c.pros.push(`Typical strokes come out ${f1(typ)} mm deep, which casts a clear shadow.`); else c.cons.push(`Typical strokes are only ${f1(typ)} mm deep, so the text may look faint.`);
    if (flat > 0.02) c.cons.push(`${pct(flat)} of the shape is too wide to reach a point, so it gets a flat floor at ${f1(lim)} mm.`); else c.pros.push(`Carves to a clean V everywhere, ${f1(deep)} mm at the deepest.`);
    common(t, m, c); return c;
  }));
}

export function chooseFlat(centreRegion: Region | null, tools: Tool[], m: MaterialId, depth: number, o: { maxD?: number; ideal?: number; want: number }): Choice[] {
  const total = centreRegion ? Math.abs(regionArea(centreRegion)) : 0;
  return rank(tools.filter((t) => t.kind === 'flat' && !usable(t, m)).map((t) => {
    const c: Choice = { tool: t, score: 10, pros: [], cons: [] };
    if (t.fluteLength < depth) { const over = depth - t.fluteLength; c.score -= 8 + over; c.cons.push(`Cuts only ${t.fluteLength} mm deep, and this job needs ${f1(depth)} mm.`); }
    else { c.score -= Math.min(3, (t.fluteLength - depth) * 0.08); c.pros.push(`The ${t.fluteLength} mm cutting length covers the ${f1(depth)} mm depth${t.fluteLength - depth > 12 ? ', though a shorter bit would be stiffer' : ''}.`); }
    if (centreRegion && total) {
      const open = Math.abs(regionArea(offset(offset(centreRegion, -t.diameter / 2, 0.03), t.diameter / 2, 0.03))) / total;
      const miss = Math.max(0, 1 - open);
      if (miss > 0.6) c.score -= 6;
      if (o.want > 0.9) { c.score -= miss * 40; } else c.score -= miss * 6;
      if (miss > 0.02) c.cons.push(`Too wide to reach ${pct(miss)} of the area.`); else c.pros.push('Reaches the whole area apart from tiny corner radii.');
    }
    if (o.maxD && t.diameter > o.maxD) { c.score -= (t.diameter - o.maxD) * 2; c.cons.push(`At ${t.diameter} mm it is wide for this shape.`); }
    if (o.ideal) c.score -= Math.abs(Math.log2(t.diameter / o.ideal)) * 1.8; else c.score += Math.min(2.4, Math.log2(t.diameter) * 1.1);
    const slender = t.fluteLength / t.diameter; if (slender > 7) { c.score -= (slender - 7) * 0.25; c.cons.push('Long and thin, so it bends easily. Passes are made shallower to compensate.'); }
    if (t.diameter >= 3) c.pros.push('Stiff enough for steady cuts.'); else if (t.diameter < 1.5) c.cons.push('Thin and easy to snap.');
    common(t, m, c); return c;
  }));
}
export function chooseBall(tools: Tool[], m: MaterialId, depth: number, ideal: number): Choice[] {
  return rank(tools.filter((t) => t.kind === 'ball' && !usable(t, m)).map((t) => {
    const c: Choice = { tool: t, score: 10, pros: [], cons: [] };
    if (t.fluteLength < depth) { c.score -= 5 + (depth - t.fluteLength); c.cons.push(`Cuts only ${t.fluteLength} mm deep, and the model is ${f1(depth)} mm tall.`); } else c.pros.push(`Reaches the full ${f1(depth)} mm height of the model.`);
    c.score -= Math.abs(Math.log2(t.diameter / ideal)) * 2;
    c.pros.push(`Its ${f1(t.diameter / 2)} mm radius suits a model this size.`); common(t, m, c); return c;
  }));
}

export const holding = (z: number) => Math.min(1, z * 0.15);

/** Speeds for an operation, including overrides and the slowdown for long thin bits. */
export function cutFor(op: OpSpec, t: Tool, m: MaterialId): Cut {
  const s = speeds(t, m), slender = t.fluteLength / t.diameter, k = t.kind === 'flat' || t.kind === 'ball' ? Math.min(1, Math.max(0.35, 7 / slender)) : 1;
  let sd = Math.min(s.stepdown * k, t.kind === 'flat' ? t.diameter : 99);
  if (op.type === 'finish') sd = 99;
  return { rpm: Math.min(AIR.maxRpm, op.rpm ?? s.rpm), feed: Math.min(AIR.maxFeedXY, op.feed ?? s.feed), plunge: Math.min(AIR.maxFeedZ, op.plunge ?? s.plunge), stepdown: op.stepdown ?? +Math.max(0.03, sd).toFixed(3), source: s.source };
}

export function detectGoal(a: Artwork): Goal {
  if (!a.region.length && !a.outline) return 'engrave';
  if (a.circles.length && a.outline) return 'cutout';
  return a.region.length ? 'carve' : 'cutout';
}

export interface Plan { ops: OpSpec[]; choices: Record<string, Choice[]>; notes: string[] }
/** Build a full set of operations for a goal, picking bits and explaining each pick. */
export function plan(j: Omit<JobSpec, 'ops'>, goal: Goal, o: { depth?: number; cutOut?: boolean } = {}): Plan {
  const ops: OpSpec[] = [], choices: Record<string, Choice[]> = {}, notes: string[] = []; let n = 0;
  const id = () => `op${++n}`, m = j.material;
  const why = (c: Choice, extra: string[] = []) => [...extra, ...c.pros, ...c.cons.slice(0, 2)];
  // A bit already in the job saves a tool change, so it wins close calls.
  const reuse = (c: Choice[]) => { for (const x of c) if (ops.some((o) => o.toolId === x.tool.id)) { x.score += 1; x.pros.push('Already in the machine for an earlier step, so there is one less bit to change.'); } return rank(c); };
  const need = (c: Choice[], what: string): Choice => { if (!c.length) throw new Error(`None of your bits can do ${what} in ${material(m).name.toLowerCase()}. Mark more bits as yours, or turn off "only my bits".`); return c[0]; };
  const add = (op: Omit<OpSpec, 'id' | 'enabled'>, c: Choice[]) => { const i = id(); ops.push({ id: i, enabled: true, ...op }); choices[i] = c.slice(0, 6); };
  const cut = (region: Region, side: 'outside' | 'inside', name: string, shapes: Shapes, tabs: number) => {
    const d = j.stock.z + THROUGH;
    const c = reuse(chooseFlat(side === 'inside' ? region : null, j.tools, m, d, { want: 0.95, ideal: 3 }));
    const t = need(c, 'a cutout'); if (t.tool.fluteLength < d) notes.push(`No available bit has cutting edges long enough for ${j.stock.z} mm stock. Use thinner stock or a longer bit.`);
    add({ type: 'profile', name, toolId: t.tool.id, shapes, side, depth: d, tabs, why: why(t, tabs ? [`${tabs} small tabs hold the piece so it cannot shift or fly off at the end. Snap or trim them afterwards.`] : []) }, c);
  };
  if (goal === 'model') {
    if (!j.mesh) throw new Error('Import a 3D model first.');
    const mesh = placeMesh(j.mesh, j.place, j.stock), h = Math.min(-mesh.min[2], j.stock.z - holding(j.stock.z)), small = Math.min(mesh.max[0] - mesh.min[0], mesh.max[1] - mesh.min[1]);
    if (-mesh.min[2] > j.stock.z + 0.01) notes.push(`The model is ${f1(-mesh.min[2])} mm tall but the stock is ${j.stock.z} mm thick, so the bottom is cut off. Use thicker stock or a smaller scale.`);
    const rc = chooseFlat(null, j.tools, m, h, { want: 0, ideal: Math.min(6, Math.max(2, small / 14)), maxD: small / 4 }), r = need(rc, 'rough shaping');
    add({ type: 'rough', name: 'Rough out the shape', toolId: r.tool.id, allowance: METAL.has(m) ? 0.15 : 0.3, why: why(r, ['A flat bit removes most of the waste quickly and leaves a thin skin for the finishing bit.']) }, rc);
    const bc = chooseBall(j.tools, m, h, Math.min(4, Math.max(1, small / 25))), b = need(bc, 'smooth finishing'), D = b.tool.diameter;
    const so = Math.min(D * 0.16, Math.sqrt(8 * (D / 2) * 0.015));
    add({ type: 'finish', name: 'Smooth the surface', toolId: b.tool.id, stepover: +so.toFixed(2), along: 'x', why: why(b, [`Rows ${so.toFixed(2)} mm apart leave ridges of about ${((so * so) / (4 * D)).toFixed(3)} mm, which light sanding removes.`]) }, bc);
    if (o.cutOut !== false) cut([], 'outside', 'Cut the part free', 'outline', 4);
    return { ops, choices, notes };
  }
  if (!j.art) throw new Error('Import a drawing or add some text first.');
  const a = placeArt(j.art, j.place, j.stock);
  if (goal === 'carve') {
    if (!a.region.length) throw new Error('This drawing has no closed shapes to carve. Choose engrave to follow its lines instead.');
    const chains = medialAxis(a.region), cap = o.depth ?? Math.min(j.stock.z * 0.6, METAL.has(m) ? 1 : 4);
    const c = chooseVbit(chains, j.tools, m, cap), v = need(c, 'V carving'), D = vcarveLimit(v.tool, cap);
    const flat = vcarveFlat(a.region, v.tool, cap), wide = Math.abs(regionArea(flat));
    if (wide > 8) {
      const fc = chooseFlat(flat, j.tools, m, D, { want: 0.7 });
      const t = fc.find((x) => { const o2 = offset(offset(flat, -x.tool.diameter / 2, 0.03), x.tool.diameter / 2, 0.03); return Math.abs(regionArea(o2)) > wide * 0.4; });
      if (t) add({ type: 'pocket', name: 'Clear the wide areas', toolId: t.tool.id, shapes: 'flat', forTool: v.tool.id, depth: +D.toFixed(3), why: why(t, ['Some shapes are too wide for the V bit alone. A flat bit clears their floors first, which is much faster.']) }, fc);
    }
    add({ type: 'vcarve', name: 'V carve', toolId: v.tool.id, shapes: 'art', depth: +D.toFixed(3), why: why(v) }, c);
  } else if (goal === 'pocket') {
    if (!a.region.length) throw new Error('This drawing has no closed shapes to pocket.');
    const d = o.depth ?? Math.min(3, j.stock.z / 2), c = chooseFlat(a.region, j.tools, m, d, { want: 0.97 }), t = need(c, 'a pocket');
    add({ type: 'pocket', name: `Pocket ${f1(d)} mm deep`, toolId: t.tool.id, shapes: 'art', depth: d, why: why(t) }, c);
  } else if (goal === 'engrave') {
    const d = o.depth ?? 0.4, c = rank(j.tools.filter((t) => t.kind === 'vbit' && !usable(t, m)).map((t) => { const k: Choice = { tool: t, score: 10 - Math.abs((t.angle ?? 60) - 60) / 30 - (t.tip ?? 0) * 3, pros: [`Draws a line about ${f1(2 * d * Math.tan(((t.angle! / 2) * Math.PI) / 180) + (t.tip ?? 0))} mm wide at ${f1(d)} mm deep.`], cons: [] }; common(t, m, k); return k; })), t = need(c, 'engraving');
    add({ type: 'engrave', name: 'Engrave the lines', toolId: t.tool.id, shapes: 'art', depth: d, why: why(t) }, c);
  } else {
    const dia = new Map<string, number>(); for (const k of a.circles) if (k.r * 2 <= 3.2) dia.set((k.r * 2).toFixed(2), (dia.get((k.r * 2).toFixed(2)) ?? 0) + 1);
        for (const [d, count] of dia) {
      const t = j.tools.find((t) => t.kind === 'drill' && Math.abs(t.diameter - +d) < 0.06 && !usable(t, m)); if (!t) continue;
      const c: Choice = { tool: t, score: 10, pros: [`Matches the ${count} hole${count > 1 ? 's' : ''} of ${f1(+d)} mm in the drawing.`], cons: t.fluteLength < j.stock.z + THROUGH ? [`Drills only ${t.fluteLength} mm deep.`] : [] };
      add({ type: 'drill', name: `Drill ${f1(+d)} mm holes`, toolId: t.id, depth: j.stock.z + THROUGH, why: why(c) }, [c]);
    }
    if (a.outline) { const rest = withoutDrilled(a, ops, j.tools); if (rest.length) cut(rest, 'inside', 'Cut the openings', 'art', 0); }
    else cut(a.region, 'outside', 'Cut out the shapes', 'art', 4);
  }
  if (a.outline && o.cutOut !== false) cut([a.outline], 'outside', 'Cut out the board', 'outline', 4);
  else if (o.cutOut && goal !== 'cutout' && !a.outline) notes.push('The drawing has no border around the artwork, so there is nothing to cut the board out with.');
  return { ops, choices, notes };
}
function withoutDrilled(a: Artwork, ops: OpSpec[], tools: Tool[]): Region {
  const ds = ops.filter((o) => o.type === 'drill' && o.enabled).map((o) => tools.find((t) => t.id === o.toolId)?.diameter ?? 0);
  const gone = a.circles.filter((c) => ds.some((d) => Math.abs(c.r * 2 - d) < 0.06));
  return a.region.filter((r) => { const b = bbox([r]), c: Pt = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2]; return !gone.some((k) => Math.hypot(k.c[0] - c[0], k.c[1] - c[1]) < 0.05 && Math.abs((b.maxX - b.minX) / 2 - k.r) < 0.05); });
}

// ---------- making the job ----------

export interface JobResult { gcode: string; sim: SimResult; notes: Issue[]; opStats: { id: string; moves: number; cut: Cut }[]; toolNumbers: { number: number; toolId: string; name: string }[] }

export function build(j: JobSpec): JobResult {
  const tool = (id: string) => { const t = j.tools.find((t) => t.id === id); if (!t) throw new Error(`Bit "${id}" is not in the library.`); return t; };
  const notes: Issue[] = [], mat = material(j.material);
  if (!(j.stock.x > 0 && j.stock.y > 0 && j.stock.z > 0)) throw new Error('Enter the size of your stock.');
  if (j.gcode !== undefined) {
    const p = parseGcode(j.gcode), of = (n: number) => { const id = j.gcodeTools?.[n]; return id ? j.tools.find((t) => t.id === id) : undefined; };
    return { gcode: j.gcode, sim: simulate(p, j.stock, of, mat), notes, opStats: [], toolNumbers: p.tools.map((n) => ({ number: n, toolId: j.gcodeTools?.[n] ?? '', name: of(n)?.name ?? '' })) };
  }
  const ops = j.ops.filter((o) => o.enabled); if (!ops.length) throw new Error('There are no operations to cut. Ask for a plan first.');
  const art = j.art && placeArt(j.art, j.place, j.stock), mesh = j.mesh && placeMesh(j.mesh, j.place, j.stock);
  const box = art ? art.box : mesh ? { minX: mesh.min[0], minY: mesh.min[1], maxX: mesh.max[0], maxY: mesh.max[1] } : null;
  if (box && (box.minX < -0.01 || box.minY < -0.01 || box.maxX > j.stock.x + 0.01 || box.maxY > j.stock.y + 0.01)) notes.push({ severity: 'error', title: 'Design is bigger than the stock', detail: `The design spans ${f1(box.maxX - box.minX)} x ${f1(box.maxY - box.minY)} mm and hangs over the edge of the ${j.stock.x} x ${j.stock.y} mm stock.` });
  const nums = new Map<string, number>(), out: PostOp[] = [], stats: JobResult['opStats'] = [];
  let prep: Prepared | undefined, chains: [number, number, number][][] | undefined;
  const getPrep = () => { if (!mesh) throw new Error('This operation needs a 3D model.'); return (prep ??= prepare(mesh, Math.max(mesh.min[2], -(j.stock.z - holding(j.stock.z))), 8)); };
  const outline = (): Region => (art ? (art.outline ? [area(art.outline) > 0 ? art.outline : art.outline.slice().reverse()] : art.region) : getPrep().silhouette);
  const depthOf = (o: OpSpec) => { const d = o.depth ?? 1; if (!(d > 0)) throw new Error(`"${o.name}" needs a depth above zero.`); return d; };
  for (const o of ops) {
    const t = tool(o.toolId), cut = cutFor(o, t, j.material); let b: PathBuilder;
    if (![cut.rpm, cut.feed, cut.plunge, cut.stepdown].every((v) => v > 0)) throw new Error(`"${o.name}" has a speed or depth per pass that is not above zero.`);
    const shapes = (): Region => { if (!art) throw new Error(`"${o.name}" needs a drawing.`); return o.shapes === 'outline' ? outline() : art.region; };
    const kind = (k: Tool['kind'][], what: string) => { if (!k.includes(t.kind)) throw new Error(`"${o.name}" needs ${what}, but ${t.name} is not one.`); };
    switch (o.type) {
      case 'vcarve': {
        kind(['vbit'], 'a V bit'); const r = shapes(); if (o.shapes !== 'outline') chains ??= medialAxis(r);
        const cleared = ops.slice(0, ops.indexOf(o)).find((p) => p.type === 'pocket' && p.shapes === 'flat');
        const v = vcarve({ region: r, tool: t, maxDepth: depthOf(o), stepdown: cut.stepdown, safeZ: SAFE_Z, clearedBy: cleared ? tool(cleared.toolId) : null, chains: o.shapes === 'outline' ? undefined : chains });
        if (v.lost > 0.05) notes.push({ severity: 'warning', title: 'Fine detail will be lost', detail: `${pct(v.lost)} of the lines are thinner than the ${f1(t.tip ?? 0)} mm tip of this bit. Make the design larger or use a finer bit.` });
        b = v.moves; break;
      }
      case 'pocket': {
        kind(['flat', 'ball'], 'a flat bit');
        const v = o.shapes === 'flat' ? ops.find((p) => p.type === 'vcarve') : undefined;
        if (o.shapes === 'flat' && !v) throw new Error('Clearing wide areas only makes sense together with a V carve.');
        const vt = v ? tool(v.toolId) : undefined, r = v ? vcarveFlat(shapes(), vt!, v.depth ?? 1) : shapes(), depth = v ? vcarveLimit(vt!, v.depth ?? 1) : depthOf(o);
        b = pocket({ region: r, depth, tool: t, stepdown: cut.stepdown, stepover: o.stepover, safeZ: SAFE_Z });
        if (!v) { const miss = Math.abs(regionArea(difference(r, offset(offset(r, -t.diameter / 2), t.diameter / 2 + 0.02)))) / Math.abs(regionArea(r)); if (miss > 0.03) notes.push({ severity: 'warning', title: 'Bit is too wide for parts of the pocket', detail: `${pct(miss)} of the area is narrower than the ${f1(t.diameter)} mm bit and stays uncut.` }); }
        break;
      }
      case 'profile': {
        kind(['flat', 'ball'], 'a flat bit');
        let r = o.shapes === 'outline' ? outline() : withoutDrilled(art!, ops, j.tools);
        if (o.side === 'inside') { r = union(r); const lost = islands(r).filter((i) => !offset(i, -t.diameter / 2).length).length; if (lost) notes.push({ severity: 'warning', title: 'Some openings are too small', detail: `${lost} opening${lost > 1 ? 's are' : ' is'} narrower than the ${f1(t.diameter)} mm bit and will not be cut.` }); }
        const depth = depthOf(o);
        b = profile({ region: r, side: o.side ?? 'outside', depth, tool: t, stepdown: cut.stepdown, safeZ: SAFE_Z, tabs: o.tabs ? { count: o.tabs, width: 4, height: Math.min(1.5, j.stock.z * 0.4) + Math.max(0, depth - j.stock.z) } : null });
        break;
      }
      case 'engrave': b = engrave([...(o.shapes === 'outline' ? [] : [...art!.lines, ...(art!.lines.length ? [] : art!.region.map((r) => [...r, r[0]] as Pt[]))])], depthOf(o), cut.stepdown, SAFE_Z); break;
      case 'drill': kind(['drill'], 'a drill bit'); b = drill(art!.circles.filter((c) => Math.abs(c.r * 2 - t.diameter) < 0.06).map((c) => c.c), depthOf(o), t, SAFE_Z); break;
      case 'face': kind(['flat'], 'a flat bit'); b = face({ minX: 0, minY: 0, maxX: j.stock.x, maxY: j.stock.y }, depthOf(o), t, cut.stepdown, SAFE_Z); break;
      case 'rough': kind(['flat', 'ball'], 'a flat bit'); b = rough({ prep: getPrep(), tool: t, stepdown: cut.stepdown, stepover: o.stepover, allowance: o.allowance ?? 0.3, margin: t.diameter * 0.75, safeZ: SAFE_Z }); break;
      case 'finish': kind(['ball', 'flat'], 'a ball nose bit'); b = finish({ prep: getPrep(), tool: t, stepover: o.stepover ?? t.diameter * 0.15, margin: t.diameter / 2, safeZ: SAFE_Z, along: o.along ?? 'x' }); break;
    }
    if (!b.moves.length) notes.push({ severity: 'warning', title: `"${o.name}" cuts nothing`, detail: 'The bit is too wide for these shapes, or the drawing has none of the kind this step needs.' });
    if (!nums.has(t.id)) nums.set(t.id, nums.size + 1);
    out.push({ name: o.name, tool: t, toolNumber: nums.get(t.id)!, cut, moves: b.moves }); stats.push({ id: o.id, moves: b.moves.length, cut });
  }
  const shanks = [...new Set([...nums.keys()].map((i) => tool(i).shank))];
  if (shanks.length > 1) notes.push({ severity: 'info', title: 'Two collets needed', detail: `The bits have ${shanks.join(' mm and ')} mm shanks, so you also swap the collet between them. Bits with one shank size save that step.` });
  const cutout = out.some((_, i) => ops[i].type === 'profile' && (ops[i].depth ?? 0) > j.stock.z);
  if (cutout) notes.push({ severity: 'info', title: 'Cuts through the stock', detail: `The bit goes ${THROUGH} mm past the bottom, so put a sacrificial board under the stock.` });
  const gcode = post(out, { title: j.name, dust: j.dust, air: j.air }), byNum = new Map(out.map((o) => [o.toolNumber, o]));
  const target: Target | undefined = prep && ops.some((o) => o.type === 'finish') ? { ...prep.grid, inside: Uint8Array.from(prep.grid.z, () => 0) } : undefined;
  if (target) markInside(target, offset(prep!.silhouette, -0.3));
  const sim = simulate(parseGcode(gcode), j.stock, (n) => byNum.get(n)?.tool, mat, { target, throughOk: 0.5, stepdown: (n) => { const all = out.filter((o) => o.toolNumber === n); return all.some((o) => o.cut.stepdown >= 99) ? undefined : Math.max(...all.map((o) => o.cut.stepdown)); } });
  return { gcode, sim, notes, opStats: stats, toolNumbers: [...nums].map(([toolId, number]) => ({ number, toolId, name: tool(toolId).name })) };
}
function markInside(t: Target, g: Region) {
  for (let y = 0; y < t.ny; y++) {
    const v = t.y0 + y * t.res, xs: number[] = [];
    for (const r of g as Ring[]) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > v !== r[j][1] > v) xs.push(r[i][0] + ((v - r[i][1]) / (r[j][1] - r[i][1])) * (r[j][0] - r[i][0]));
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.ceil((xs[i] - t.x0) / t.res)); x <= Math.min(t.nx - 1, Math.floor((xs[i + 1] - t.x0) / t.res)); x++) t.inside[y * t.nx + x] = 1;
  }
}
