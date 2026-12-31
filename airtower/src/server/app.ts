import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Artwork } from '../core/import/artwork.ts';
import { EXTENSIONS, type Imported } from '../core/import/index.ts';
import type { Mesh } from '../core/import/mesh.ts';
import { AIR } from '../core/machine.ts';
import { parseGcode } from '../core/gcode.ts';
import type { Issue } from '../core/sim.ts';
import { renumber } from '../core/post.ts';
import { artSize, cutFor, detectGoal, meshSize, SAFE_Z, type Choice, type Goal, type JobResult, type JobSpec, type OpSpec, type Placement } from '../core/project.ts';
import { LIBRARY, material, MATERIALS, validateTool, type MaterialId, type Tool } from '../core/tools.ts';
import { atRest, discover, HALT, Machine, type Found, type Status } from '../machine/client.ts';
import { FakeAir } from '../machine/fake.ts';

export type Who = 'you' | 'assistant';
interface Settings { mine: string[]; custom: Tool[]; onlyMine: boolean; lastHost: string; loaded: { number: number; toolId: string; host: string } | null }
interface Source { kind: 'file' | 'text'; name: string; data?: Uint8Array; text?: string; height?: number; align?: string; fontId?: string; spacing?: number; unit?: 'mm' | 'inch' | 'm' }
export interface Approval { id: string; from: Who; checklist: string[]; seconds: number; hash: string; at: number }
const FRESH: Placement = { scale: 1, rotate: 0, up: '+z', x: null, y: null };
const r2 = (n: number) => Math.round(n * 100) / 100;

export class App extends EventEmitter {
  version = 0; log: { at: number; text: string; who?: Who | 'machine' }[] = [];
  source: Source | null = null; art?: Artwork; mesh?: Mesh; gcode?: string; warnings: string[] = [];
  name = 'Untitled'; stock = { x: 120, y: 80, z: 12 }; stockTouched = false; material: MaterialId = 'softwood'; place: Placement = { ...FRESH }; goal: Goal | null = null; planOpts: { depth?: number; cutOut?: boolean } = {};
  ops: OpSpec[] = []; choices: Record<string, Choice[]> = {}; notes: string[] = []; gcodeTools: Record<number, string> = {}; dust = false; air = false;
  result: JobResult | null = null; hash = ''; busy = '';
  machine = new Machine(); fake: FakeAir | null = null; found: Found[] = []; upload: number | null = null; approval: Approval | null = null; allowMotion = false; running: { hash: string; started: number; remote: string; seen: boolean } | null = null;
  settings: Settings; private worker!: Worker; private calls = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>(); private n = 0; private restSince = 0; private rev = 0;

  constructor(private dir: string, private assets: { worker: string; fonts: string; occt: string }) {
    super(); mkdirSync(dir, { recursive: true }); this.settings = { mine: [], custom: [], onlyMine: false, lastHost: '', loaded: null };
    try { Object.assign(this.settings, JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))); } catch { /* first run */ }
    this.spawn();
    this.machine.on('status', (s) => { this.follow(s); this.emit('status'); });
    this.machine.on('log', (l) => this.note(l, 'machine')); this.machine.on('closed', (w) => { this.note(`${w}${this.running ? ' The job runs from the machine itself, so it may still be cutting. Go and look.' : ''}`, 'machine'); this.approval = null; });
  }
  /** Notice when a job ends, however it ends. */
  private follow(s: Status) {
    if (!this.running) return; const end = (t: string) => { this.running = null; this.note(t, 'machine'); };
    if (s.state === 'Alarm') return end(`The job stopped: ${HALT[s.halt ?? 0] ?? 'the machine raised an alarm'}.`);
    if (['Run', 'Tool', 'Pause', 'Wait', 'Hold'].includes(s.state)) this.running.seen = true;
    if (!atRest(s)) this.restSince = 0; else if (this.running.seen && Date.now() - (this.restSince ||= Date.now()) > 1200) end('The job finished.');
  }
  private save() { const p = join(this.dir, 'settings.json'); writeFileSync(p + '.tmp', JSON.stringify(this.settings, null, 1)); renameSync(p + '.tmp', p); }
  private spawn() {
    this.worker = new Worker(this.assets.worker, { workerData: { fonts: this.assets.fonts, occt: this.assets.occt } });
    this.worker.on('message', ({ id, ok, error }) => { const c = this.calls.get(id); this.calls.delete(id); if (c) error ? c.no(new Error(error)) : c.ok(ok); });
    this.worker.on('error', (e: any) => { for (const c of this.calls.values()) c.no(new Error(`The calculation failed: ${e.message}`)); this.calls.clear(); this.spawn(); });
  }
  private call(fn: string, args: any): Promise<any> { return new Promise((ok, no) => { const id = ++this.n; this.calls.set(id, { ok, no }); this.worker.postMessage({ id, fn, args }); }); }
  /** Abandon a calculation that is no longer wanted. */
  cancelWork() { const w = this.worker; for (const c of this.calls.values()) c.no(new Error('Cancelled.')); this.calls.clear(); void w.terminate(); this.spawn(); }
  private async work<T>(label: string, f: () => Promise<T>): Promise<T> { this.busy = label; this.emit('change'); try { return await f(); } finally { this.busy = ''; this.emit('change'); } }
  note(text: string, who?: Who | 'machine') { this.log.push({ at: Date.now(), text: text.slice(0, 400), who }); if (this.log.length > 400) this.log.splice(0, 100); this.emit('change'); }
  close() { this.machine.disconnect(); this.fake?.close(); void this.worker.terminate(); }

  // ---------- design ----------
  allTools() { return [...this.settings.custom, ...LIBRARY]; }
  private usableTools() { const a = this.allTools(); return this.settings.onlyMine && this.settings.mine.length ? a.filter((t) => this.settings.mine.includes(t.id)) : a; }
  private dirty() { this.result = null; this.hash = ''; this.approval = null; this.rev++; this.version++; this.emit('change'); }
  private spec(): JobSpec { return { name: this.name, art: this.art, mesh: this.mesh, gcode: this.gcode, stock: this.stock, material: this.material, place: this.place, ops: this.ops, tools: this.allTools(), gcodeTools: this.gcodeTools, dust: this.dust, air: this.air }; }

  private async adopt(src: Source, r: Imported | Artwork, keep = false) {
    this.source = src; this.art = this.mesh = this.gcode = undefined; this.warnings = r.warnings; if (!keep) { this.place = { ...FRESH }; this.goal = null; this.planOpts = {}; this.stockTouched = false; this.gcodeTools = {}; }
    this.ops = []; this.choices = {}; this.notes = []; this.name = src.name.replace(/\.[^.]+$/, '').slice(0, 60);
    if (r.kind === 'artwork') this.art = r; else if (r.kind === 'model') this.mesh = r.mesh; else this.gcode = r.text;
    if (r.kind === 'gcode') { const p = parseGcode(r.text); let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, z = 0; for (const s of p.segs) if (!s.park && Math.min(s.z0, s.z1) < 0) { x0 = Math.min(x0, s.x0, s.x1); x1 = Math.max(x1, s.x0, s.x1); y0 = Math.min(y0, s.y0, s.y1); y1 = Math.max(y1, s.y0, s.y1); z = Math.min(z, s.z0, s.z1); } if (x1 > x0) this.stock = { x: Math.ceil(x1 + 5), y: Math.ceil(y1 + 5), z: Math.ceil(-z) || 10 }; }
    else this.goal = this.goal ?? (this.mesh ? 'model' : detectGoal(this.art!));
    this.fitStock(); this.dirty();
  }
  designSize() { if (this.art) { const s = artSize(this.art, this.place); return { x: r2(s.x), y: r2(s.y), z: 0 }; } if (this.mesh) { const s = meshSize(this.mesh, this.place); return { x: r2(s.x), y: r2(s.y), z: r2(s.z) }; } return null; }
  private fitStock() { const s = this.designSize(); if (!s || this.stockTouched) return; this.stock = { x: Math.ceil(s.x + 24), y: Math.ceil(s.y + 24), z: this.mesh ? Math.ceil(s.z + 1.5) : this.stock.z }; }
  async importPath(path: string, o: { fontId?: string; unit?: Source['unit'] } = {}) {
    const p = resolve(path.replace(/^~(?=[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? '~')); if (!existsSync(p)) throw new Error(`There is no file at ${p}`);
    if (![...EXTENSIONS, '.dwg', '.blend'].includes(extname(p).toLowerCase())) throw new Error(`"${extname(p)}" files are not supported. Use one of: ${EXTENSIONS.join(' ')}`);
    if (statSync(p).size > 300e6) throw new Error('This file is larger than 300 MB.'); await this.importData(basename(p), readFileSync(p), o);
  }
  async importData(name: string, data: Uint8Array, o: { fontId?: string; unit?: Source['unit'] } = {}) { const r = await this.work(`Reading ${name}`, () => this.call('import', { name, data, ...o })); await this.adopt({ kind: 'file', name, data, ...o }, r); }
  async addText(t: { text: string; height: number; fontId?: string; align?: string; spacing?: number }) {
    if (!t.text.trim()) throw new Error('Type some text first.'); if (!(t.height >= 1 && t.height <= 200)) throw new Error('Letter height must be between 1 and 200 mm.');
    const keep = this.source?.kind === 'text'; const r = await this.work('Drawing the text', () => this.call('text', t)); await this.adopt({ kind: 'text', name: t.text.replace(/\s+/g, ' ').slice(0, 40), ...t }, r, keep);
  }
  fonts() { return this.call('fonts', {}); }
  setStock(s: Partial<{ x: number; y: number; z: number; material: string; dust: boolean; air: boolean }>) {
    const n = { x: s.x ?? this.stock.x, y: s.y ?? this.stock.y, z: s.z ?? this.stock.z }; if (!(n.x > 0 && n.y > 0 && n.z > 0)) throw new Error('Stock sizes must be above zero.');
    if (n.x > 400 || n.y > 300 || n.z > AIR.work.z) throw new Error(`Stock of ${n.x} x ${n.y} x ${n.z} mm does not fit in the Carvera Air.`);
    const m = s.material ? material(s.material).id : this.material, replan = m !== this.material || n.z !== this.stock.z;
    if (s.x !== undefined || s.y !== undefined || s.z !== undefined) this.stockTouched = true; this.stock = n; this.material = m; if (s.dust !== undefined) this.dust = s.dust; if (s.air !== undefined) this.air = s.air;
    if (replan && this.ops.length) { this.ops = []; this.choices = {}; } this.dirty();
  }
  setPlace(p: Partial<Placement> & { width?: number; height?: number }) {
    const { width, height, ...q } = p; const n = { ...this.place, ...q }; if (!(n.scale > 0 && n.scale < 1e5)) throw new Error('Scale must be above zero.');
    this.place = n; for (const [k, v] of [['x', width], ['y', height]] as const) if (v) { const s = this.designSize(); if (!s) throw new Error('Import a design first.'); this.place = { ...this.place, scale: (this.place.scale * v) / s[k] }; }
    this.fitStock(); this.ops = []; this.choices = {}; this.dirty();
  }
  async makePlan(o: { goal?: Goal; depth?: number; cutOut?: boolean } = {}) {
    if (this.gcode !== undefined) throw new Error('This is a finished G-code file, so there is nothing to plan. Assign its bits and simulate it.');
    if (!this.art && !this.mesh) throw new Error('Import a design or add text first.');
    const goal = o.goal ?? this.goal ?? 'carve', rev = this.rev; const opts = { depth: o.depth, cutOut: o.cutOut ?? this.planOpts.cutOut };
    const p = await this.work('Choosing bits and steps', () => this.call('plan', { job: { ...this.spec(), tools: this.usableTools() }, goal, opts })); if (rev !== this.rev) throw new Error('The design changed while planning. Try again.');
    this.goal = goal; this.planOpts = opts; this.ops = p.ops; this.choices = p.choices; this.notes = p.notes; this.dirty(); return p;
  }
  updateStep(id: string, c: Partial<OpSpec>) {
    const i = this.ops.findIndex((o) => o.id === id); if (i < 0) throw new Error(`There is no step "${id}".`); if (c.toolId && !this.allTools().some((t) => t.id === c.toolId)) throw new Error(`Unknown bit "${c.toolId}".`);
    const clean = Object.fromEntries(Object.entries(c).filter(([k, v]) => v !== undefined && k !== 'id' && k !== 'type')), next = { ...this.ops[i], ...clean } as OpSpec;
    if (c.toolId && c.toolId !== this.ops[i].toolId) { next.rpm = c.rpm; next.feed = c.feed; next.plunge = c.plunge; next.stepdown = c.stepdown; const k = this.choices[id]?.find((x) => x.tool.id === c.toolId); next.why = k ? [...k.pros, ...k.cons] : ['You picked this bit yourself.']; }
    this.ops = this.ops.map((o, j) => (j === i ? next : o)); this.dirty();
  }
  removeStep(id: string) { this.ops = this.ops.filter((o) => o.id !== id); this.dirty(); }
  setGcodeTool(n: number, toolId: string) { if (!this.allTools().some((t) => t.id === toolId)) throw new Error(`Unknown bit "${toolId}".`); this.gcodeTools = { ...this.gcodeTools, [n]: toolId }; this.dirty(); }
  async simulate() {
    if (!this.art && !this.mesh && this.gcode === undefined) throw new Error('Import a design first.'); if (this.gcode === undefined && !this.ops.length) await this.makePlan();
    const rev = this.rev, r: JobResult = await this.work('Making toolpaths and simulating the cut', () => this.call('build', { job: this.spec() })); if (rev !== this.rev) throw new Error('The design changed during the simulation. Run it again.');
    this.result = r; this.hash = createHash('sha256').update(r.gcode).digest('hex').slice(0, 12); this.version++; this.emit('change'); return r;
  }
  problems(): Issue[] {
    const r = this.result; if (!r) return []; const out: Issue[] = [...r.notes, ...r.sim.issues], h = r.sim.seconds / 3600, left = r.sim.fit?.leftover ?? 0;
    if (h > 3) out.push({ severity: 'warning', title: `This takes about ${Math.round(h)} hours`, detail: 'Do not leave the machine alone while it cuts. A thicker roughing bit, a wider row spacing, thinner stock or a smaller design all save time.' });
    if (left > 1) out.push({ severity: 'warning', title: 'Some of the model is not reached', detail: `Up to ${r2(left)} mm of material stays in places, usually narrow gaps the bits do not fit into. Compare the preview with your model, or pick a thinner bit.` });
    return out;
  }
  passed() { return !!this.result && !this.problems().some((i) => i.severity === 'error'); }
  saveGcode(path: string) { if (!this.result) throw new Error('Simulate the job first.'); const p = resolve(path); if (!/\.(nc|cnc|gcode|tap)$/i.test(p)) throw new Error('Use a file name ending in .nc'); if (existsSync(p)) throw new Error(`${p} already exists. Choose another name.`); writeFileSync(p, this.result.gcode); return p; }
  setBits(o: { mine?: string[]; onlyMine?: boolean }) { if (o.mine) { const ok = new Set(this.allTools().map((t) => t.id)), bad = o.mine.filter((i) => !ok.has(i)); if (bad.length) throw new Error(`Unknown bits: ${bad.join(', ')}`); this.settings.mine = [...new Set(o.mine)]; } if (o.onlyMine !== undefined) this.settings.onlyMine = o.onlyMine; this.save(); this.emit('change'); }
  addBit(t: Omit<Tool, 'id' | 'presets' | 'custom'>) { const n: Tool = validateTool({ ...t, id: `custom-${randomUUID().slice(0, 8)}`, custom: true, presets: {} }); this.settings.custom.push(n); this.settings.mine.push(n.id); this.save(); this.emit('change'); return n; }

  // ---------- machine ----------
  async find() { this.found = await this.work('Looking for machines on your network', () => discover()); this.emit('change'); return this.found; }
  async connect(host: string, port = 2222) {
    if (host === 'simulator') { this.fake ??= new FakeAir('framed', 30); port = (this.fake as any).port ??= await this.fake.listen(); host = '127.0.0.1'; }
    else if (!/^[\w.-]{1,100}$/.test(host)) throw new Error('That does not look like a machine address.');
    await this.work('Connecting', () => this.machine.connect(host, port)); if (!this.fake || host !== '127.0.0.1') { this.settings.lastHost = host; this.save(); } this.note(`Connected to ${this.isFake() ? 'the practice machine' : host}.`);
  }
  isFake() { return !!this.fake && this.machine.host.startsWith('127.0.0.1'); }
  disconnect() { if (this.running) throw new Error('A job is running. Stop it first, or leave the app connected so you can stop it.'); this.machine.disconnect(); this.approval = null; this.note('Disconnected.'); }
  private st() { const s = this.machine.status; if (!this.machine.connected || !s) throw new Error('Connect to the machine first.'); return s; }
  private idle() { const s = this.st(); if (s.state !== 'Idle') throw new Error(`The machine must be idle for this. It says "${s.state}".`); if (this.running || !atRest(s)) throw new Error('A job is still finishing, or the spindle is still turning. Wait a moment.'); if (this.upload !== null) throw new Error('A file is being sent to the machine.'); return s; }
  private may(who: Who, what: string) { if (who === 'assistant' && !this.allowMotion) throw new Error(`Only the person at the machine can ${what}. Ask them to do it, or to turn on "Let the assistant move the machine" on the Run tab.`); }
  home(who: Who) { this.may(who, 'home the machine'); const s = this.st(); if (!['Idle', 'Alarm'].includes(s.state)) throw new Error(`The machine must be idle to home. It says "${s.state}".`); this.machine.command('$H'); }
  unlock(who: Who) { this.may(who, 'unlock the machine'); this.st(); this.machine.command('$X'); }
  jog(who: Who, d: { x?: number; y?: number; z?: number }) {
    this.may(who, 'move the machine'); const s = this.idle(), v = [d.x ?? 0, d.y ?? 0, d.z ?? 0]; if (v.some((q) => !Number.isFinite(q) || Math.abs(q) > 100)) throw new Error('Move at most 100 mm at a time.');
    const lo = [AIR.min.x, AIR.min.y, AIR.min.z], names = ['X', 'Y', 'Z']; v.forEach((q, i) => { const t = s.mpos[i] + q; if (q && (t > 0.01 || t < lo[i])) throw new Error(`That would run ${names[i]} past the end of its travel.`); });
    const w = v.map((q, i) => (q ? `${names[i]}${r2(q)}` : '')).filter(Boolean); if (!w.length) return;
    // Not $J: Makera's firmware reads its F as a fraction of top speed, community firmware as mm/min. Plain G-code means the same on both.
    this.machine.command(`G21 G91 G1 ${w.join(' ')} F${v[2] ? (Math.abs(v[2]) <= 1 ? 200 : 800) : 1500}`); this.machine.command('G90');
  }
  setZero(who: Who, axes: ('x' | 'y' | 'z')[]) { this.may(who, 'set the work zero'); this.idle(); if (!axes.length) throw new Error('Choose at least one axis.'); this.machine.command('G54'); this.machine.command(`G10 L20 P1 ${axes.map((a) => `${a.toUpperCase()}0`).join(' ')}`); }
  /** The bit the app knows is in the spindle, if the machine still agrees. */
  loadedBit() { const l = this.settings.loaded, s = this.machine.status; return l && s && s.tool === l.number && l.host === this.machine.host.split(':')[0] ? l : null; }
  async loadBit(who: Who, toolId: string) {
    this.may(who, 'change the bit'); const s = this.idle(), t = this.allTools().find((t) => t.id === toolId); if (!t) throw new Error(`Unknown bit "${toolId}".`); if (this.loadedBit()?.toolId === toolId) throw new Error(`${t.name} is already loaded and measured.`);
    const number = s.tool === 1 ? 2 : 1; this.machine.command(`T${number} M6`); this.settings.loaded = { number, toolId, host: this.machine.host.split(':')[0] }; this.save(); this.note(`Put ${t.name} in the spindle, then confirm.`);
  }
  confirmBit(who: Who) { this.may(who, 'confirm that a bit is seated'); const s = this.st(); if (s.state !== 'Tool') throw new Error('The machine is not waiting for a bit.'); this.machine.command('M490.2'); }

  /** Reasons this job cannot start right now. */
  blockers(): string[] {
    const out: string[] = [], s = this.machine.status;
    if (!this.result) out.push('Simulate the job first.'); else if (!this.passed()) out.push('The simulation found problems that must be fixed first.');
    if (!this.machine.connected || !s) { out.push('Connect to the machine.'); return out; }
    if (s.state === 'Alarm') out.push(`The machine is in an alarm${s.halt ? `: ${HALT[s.halt] ?? s.halt}` : ''}. Unlock it and home it.`); else if (s.state !== 'Idle') out.push(`The machine is busy (${s.state}).`); else if (this.running || !atRest(s)) out.push('A job is still finishing, or the spindle is still turning.');
    if (s.tool < 0) out.push('Load the first bit from this tab, then set the work zero. The machine has not measured a bit yet, so it cannot know how deep it is cutting.');
    if (this.result) {
      const b = this.result.sim.bounds, off = [0, 1, 2].map((i) => s.mpos[i] - s.wpos[i]);
      const span = (n: string, lo: number, hi: number, min: number, max: number) => { if (lo < min - 0.01) out.push(`From this work zero the job runs ${r2(min - lo)} mm past the ${n} travel limit. Move the stock and set zero again.`); else if (hi > max + 0.01) out.push(`From this work zero the job runs ${r2(hi - max)} mm past the ${n} travel limit. Move the stock and set zero again.`); };
      if (b.minX < Infinity) { span('X', b.minX + off[0], b.maxX + off[0], AIR.min.x, AIR.max.x); span('Y', b.minY + off[1], b.maxY + off[1], AIR.min.y, AIR.max.y); span('Z', b.minZ + off[2], Math.min(b.maxZ, SAFE_Z) + off[2], AIR.min.z, AIR.max.z); }
    }
    return out;
  }
  private checklist(): string[] {
    const r = this.result!, first = r.toolNumbers[0], t = first && this.allTools().find((t) => t.id === first.toolId), l = this.loadedBit(), deep = r.sim.tools.find((x) => x.toolNumber === first?.number)?.deepest ?? 0;
    return [
      `The stock is ${this.stock.x} x ${this.stock.y} x ${this.stock.z} mm (${material(this.material).name}) and is clamped so it cannot move. No clamp is in the path of the bit.`,
      ...(-r.sim.bounds.minZ > this.stock.z ? ['There is a sacrificial board under the stock, because this job cuts all the way through.'] : []),
      'I set the work zero for this piece: the front left corner of the stock, on its top face.',
      ...(t ? [l?.toolId === t.id ? `${t.name} is still in the spindle.` : `I have ${t.name} ready. The machine will stop and ask for it first. Leave at least ${Math.ceil(deep + 3)} mm sticking out of the collet.`] : ['The right bits for this file are ready.']),
      'The dust extraction is on, I am wearing eye protection, and I can reach the emergency stop.',
    ];
  }
  requestRun(who: Who): Approval { const b = this.blockers(); if (b.length) throw new Error(b.join(' ')); this.approval = { id: randomUUID(), from: who, checklist: this.checklist(), seconds: this.result!.sim.seconds, hash: this.hash, at: Date.now() }; this.emit('change'); return this.approval; }
  dismissRun() { this.approval = null; this.emit('change'); }
  /** Only the app window can call this, after the person ticks every box. */
  async approveRun(id: string, ticked: number) {
    const a = this.approval; if (!a || a.id !== id) throw new Error('This request is out of date. Start again.'); if (ticked !== a.checklist.length) throw new Error('Tick every item first.'); if (a.hash !== this.hash) throw new Error('The job changed. Check it again.');
    const b = this.blockers(); if (b.length) throw new Error(b.join(' ')); this.approval = null;
    const r = this.result!, loaded = this.loadedBit(), active = this.machine.status!.tool; let g = r.gcode;
    if (this.gcode === undefined) {
      // The machine skips a tool change when the number matches what it thinks is loaded, so a number is only reused for the same physical bit.
      const map: Record<number, number> = {}, taken = new Set([active, 0]); let k = 1;
      for (const t of r.toolNumbers) { if (loaded && loaded.toolId === t.toolId) { map[t.number] = loaded.number; continue; } while (taken.has(k)) k++; map[t.number] = k; taken.add(k); }
      g = renumber(g, map); const last = this.ops.filter((o) => o.enabled).at(-1); if (last) this.settings.loaded = { number: map[r.toolNumbers.find((t) => t.toolId === last.toolId)!.number], toolId: last.toolId, host: this.machine.host.split(':')[0] };
    } else this.settings.loaded = null;
    this.save(); const data = Buffer.from(g), remote = `/sd/gcodes/at-${createHash('sha256').update(data).digest('hex').slice(0, 12)}.nc`; this.upload = 0; this.emit('change');
    try { await this.machine.upload(remote, data, (f) => { this.upload = f; this.emit('change'); }); } finally { this.upload = null; this.emit('change'); }
    await this.machine.waitFor((s) => s.state === 'Idle', 5000, 'The machine was not ready after receiving the file.');
    this.machine.command(`play ${remote}`); this.restSince = 0; this.running = { hash: this.hash, started: Date.now(), remote, seen: false };
    try { await this.machine.waitFor((s) => ['Run', 'Tool', 'Home', 'Wait'].includes(s.state), 6000, 'The machine received the file but did not start. It may need homing first.'); } catch (e) { if (this.machine.status?.state === 'Idle') this.running = null; throw e; }
    this.note(`Started ${this.name}.`, a.from);
  }
  pause() { this.st(); this.machine.command('suspend'); }
  resume(who: Who) { this.may(who, 'resume a paused job'); const s = this.st(); if (s.state !== 'Pause') throw new Error('The job is not paused.'); this.machine.command('resume'); }
  abort() { this.st(); this.machine.command('abort'); this.note('Asked the machine to end the job.'); }
  stop() { if (!this.machine.host || !this.machine.status) throw new Error('The machine is not connected. Use its emergency stop button.'); this.machine.halt(); this.note('Stopped. Unlock and home the machine before using it again.'); }

  // ---------- views ----------
  state() {
    const r = this.result, s = this.machine.status, tool = (id: string) => this.allTools().find((t) => t.id === id);
    return {
      version: this.version, busy: this.busy, name: this.name, source: this.source && { kind: this.source.kind, name: this.source.name, text: this.source.text, height: this.source.height, fontId: this.source.fontId, align: this.source.align, spacing: this.source.spacing },
      kind: this.art ? 'artwork' : this.mesh ? 'model' : this.gcode !== undefined ? 'gcode' : null, warnings: this.warnings, designSize: this.designSize(), stock: this.stock, material: this.material, place: this.place, goal: this.goal, planOpts: this.planOpts, dust: this.dust, air: this.air, hasOutline: !!this.art?.outline,
      steps: this.ops.map((o) => { const t = tool(o.toolId); return { ...o, bit: t?.name, speeds: t && cutFor(o, t, this.material), options: (this.choices[o.id] ?? []).map((c) => ({ id: c.tool.id, name: c.tool.name, score: r2(c.score), pros: c.pros, cons: c.cons })) }; }), planNotes: this.notes,
      gcodeTools: this.gcode !== undefined ? parseGcode(this.gcode).tools.map((n) => ({ number: n, toolId: this.gcodeTools[n] ?? null })) : [],
      result: r && { passed: this.passed(), issues: this.problems(), minutes: r2(r.sim.seconds / 60), toolChanges: r.sim.toolChanges, tools: r.sim.tools, bits: r.toolNumbers, fit: r.sim.fit, bounds: r.sim.bounds, removed: r.sim.removed, hash: this.hash },
      bits: { mine: this.settings.mine, onlyMine: this.settings.onlyMine },
      machine: { connected: this.machine.connected, practice: this.isFake(), host: this.machine.host, model: this.machine.model, version: this.machine.version, lastHost: this.settings.lastHost, found: this.found, status: s && { ...s, haltText: s.halt ? HALT[s.halt] ?? `Alarm ${s.halt}` : undefined }, upload: this.upload, running: !!this.running, blockers: this.blockers(), allowMotion: this.allowMotion, loaded: this.loadedBit() },
      approval: this.approval, log: this.log.slice(-60),
    };
  }
}
export { MATERIALS };
