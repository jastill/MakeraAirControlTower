import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { parseGcode, timing, type Seg } from '../core/gcode.ts';
import { Stock, type StockSpec } from '../core/sim.ts';
import { cutterHeight, type Tool } from '../core/tools.ts';

export const TOOL_COLORS = [0x0a7f8a, 0x7a4fb5, 0xb5487e, 0x5b7f1e, 0x2f62b8, 0x9b5b1a];
const css = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

export class Viewer {
  private r: THREE.WebGLRenderer; private scene = new THREE.Scene(); private cam = new THREE.PerspectiveCamera(38, 1, 0.5, 5000); private ctl: OrbitControls;
  private group = new THREE.Group(); private field?: { geo: THREE.BufferGeometry; nx: number; ny: number; pos: Float32Array }; private bit = new THREE.Group(); private pathsObj?: THREE.Object3D; private need = true;
  private segs: Seg[] = []; private T: Float64Array = new Float64Array(); private cum: Float64Array = new Float64Array(); private live?: Stock; private at = 0; private size: StockSpec = { x: 1, y: 1, z: 1 }; private bits = new Map<number, Tool>(); private bitNow = -1; private framed = '';
  total = 0; now = 0; playing = false; speed = 60; onTime = () => {}; private last = 0; showPaths = true;
  constructor(private canvas: HTMLCanvasElement) {
    this.r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); this.r.setPixelRatio(Math.min(2, devicePixelRatio));
    this.cam.up.set(0, 0, 1); this.ctl = new OrbitControls(this.cam, canvas); this.ctl.addEventListener('change', () => (this.need = true)); this.ctl.maxPolarAngle = Math.PI * 0.95;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a939a, 1.5)); const d = new THREE.DirectionalLight(0xffffff, 2.4); d.position.set(-0.7, -0.5, 1); this.scene.add(d, this.group, this.bit);
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!); this.resize(); requestAnimationFrame((t) => this.loop(t));
  }
  private resize() { const p = this.canvas.parentElement!, w = p.clientWidth || 1, h = p.clientHeight || 1; this.r.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); this.need = true; }
  private clear() { this.group.traverse((o: any) => { o.geometry?.dispose(); o.material?.dispose?.(); }); this.group.clear(); this.bit.clear(); this.bitNow = -1; this.field = undefined; this.pathsObj = undefined; this.need = true; }
  private frame(s: StockSpec) {
    const k = [s.x, s.y, s.z].join(); this.size = s; if (k === this.framed) return; this.framed = k;
    const c = new THREE.Vector3(s.x / 2, s.y / 2, -s.z / 2), rad = Math.hypot(s.x, s.y, s.z) / 2, fit = rad / Math.sin(((this.cam.fov / 2) * Math.PI) / 180) / Math.min(1, this.cam.aspect);
    this.ctl.target.copy(c); this.cam.position.copy(c).add(new THREE.Vector3(-0.25, -0.75, 0.85).normalize().multiplyScalar(fit * 1.02)); this.ctl.update();
  }
  private zero(s: StockSpec) { const l = Math.max(8, Math.min(s.x, s.y) * 0.16), a = new THREE.AxesHelper(l); a.position.z = 0.05; this.group.add(a); }
  empty() { this.clear(); this.total = 0; this.segs = []; }
  /** The design sitting in uncut stock. */
  design(s: StockSpec, color: number, art: { region: number[][][]; outline?: number[][]; lines: number[][][] } | null, tris: Float32Array | null) {
    this.clear(); this.frame(s); this.total = 0; this.segs = []; this.playing = false;
    const box = new THREE.Mesh(new THREE.BoxGeometry(s.x, s.y, s.z), new THREE.MeshStandardMaterial({ color, transparent: !!tris, opacity: tris ? 0.22 : 1, depthWrite: !tris, roughness: 0.9 })); box.position.set(s.x / 2, s.y / 2, -s.z / 2); this.group.add(box);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({ color: 0x5a6872 })); e.position.copy(box.position); this.group.add(e);
    if (art) {
      const line = (p: number[][], close: boolean, c: number) => { const v = p.map((q) => new THREE.Vector3(q[0], q[1], 0.06)); const g = new THREE.BufferGeometry().setFromPoints(v), m = new THREE.LineBasicMaterial({ color: c }); this.group.add(close ? new THREE.LineLoop(g, m) : new THREE.Line(g, m)); };
      const outers = art.region.filter((r) => sign(r) > 0), holes = art.region.filter((r) => sign(r) < 0), shapes = outers.map((r) => { const sh = new THREE.Shape(r.map((q) => new THREE.Vector2(q[0], q[1]))); for (const h of holes) if (within(h[0], r)) sh.holes.push(new THREE.Path(h.map((q) => new THREE.Vector2(q[0], q[1])))); return sh; });
      if (shapes.length) { const m = new THREE.Mesh(new THREE.ShapeGeometry(shapes), new THREE.MeshBasicMaterial({ color: 0x20282d, side: THREE.DoubleSide })); m.position.z = 0.04; this.group.add(m); }
      art.lines.forEach((l) => line(l, false, 0x20282d)); if (art.outline) line(art.outline, true, 0xc02a1b);
    }
    if (tris) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(tris, 3)); g.computeVertexNormals(); this.group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x3f8f99, roughness: 0.7, side: THREE.DoubleSide }))); }
    this.zero(s);
  }
  result(s: StockSpec, color: number, gcode: string, bits: Map<number, Tool>, nx: number, ny: number, h: Float32Array) {
    this.clear(); this.frame(s); this.bits = bits; const p = parseGcode(gcode); this.segs = p.segs; this.T = timing(p.segs); this.cum = new Float64Array(p.segs.length + 1); for (let i = 0; i < this.T.length; i++) this.cum[i + 1] = this.cum[i] + this.T[i];
    this.total = this.cum[this.T.length]; this.now = this.total; this.at = this.segs.length; this.live = undefined; this.playing = false;
    this.makeField(s, color); let low = 0; for (const v of h) if (v < low && v > -s.z + 0.02) low = v; this.shade.value = Math.max(0.5, Math.min(-low, s.z * 0.5)); this.fill(nx, ny, h); this.drawPaths(); this.zero(s); this.onTime();
  }
  private makeField(s: StockSpec, color: number) {
    const k = Math.min(1, 640 / Math.max(s.x, s.y) / 2), nx = Math.max(40, Math.round(s.x * 2 * k)), ny = Math.max(40, Math.round(s.y * 2 * k)), pos = new Float32Array(nx * ny * 3), idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = (y * nx + x) * 3; pos[i] = (s.x * x) / (nx - 1); pos[i + 1] = (s.y * y) / (ny - 1); }
    let o = 0; for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) { const a = y * nx + x; idx.set([a, a + 1, a + nx + 1, a, a + nx + 1, a + nx], o); o += 6; }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(new THREE.BufferAttribute(idx, 1)); this.field = { geo, nx, ny, pos };
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.85, side: THREE.DoubleSide, flatShading: false });
    // Cells cut right through are see-through.
    mat.onBeforeCompile = (sh) => { sh.uniforms.floorZ = { value: -s.z + 0.02 }; sh.uniforms.shadeZ = this.shade; sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vZ;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvZ = position.z;'); sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vZ; uniform float floorZ; uniform float shadeZ;').replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vZ < floorZ) discard;').replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(1.0, 0.42, smoothstep(0.02, shadeZ, -vZ));'); };
    this.group.add(new THREE.Mesh(geo, mat));
    const side = new THREE.Mesh(new THREE.BoxGeometry(s.x, s.y, s.z), [0, 1, 2, 3].map(() => new THREE.MeshStandardMaterial({ color, roughness: 0.95 })).concat([new THREE.MeshStandardMaterial({ visible: false }), new THREE.MeshStandardMaterial({ visible: false })])); side.position.set(s.x / 2, s.y / 2, -s.z / 2); this.group.add(side);
  }
  private fill(nx: number, ny: number, h: Float32Array) {
    const f = this.field!; const { pos } = f, rx = nx / (f.nx - 1), ry = ny / (f.ny - 1);
    for (let y = 0; y < f.ny; y++) for (let x = 0; x < f.nx; x++) { const u = Math.min(nx - 1, (x * rx) | 0), v = Math.min(ny - 1, (y * ry) | 0); pos[(y * f.nx + x) * 3 + 2] = Math.max(-this.size.z, h[v * nx + u]); }
    f.geo.attributes.position.needsUpdate = true; f.geo.computeVertexNormals(); this.need = true;
  }
  private drawPaths() {
    const cut = new Map<number, number[]>(), fast: number[] = [];
    for (const s of this.segs) { if (s.park) continue; if (s.rapid) { fast.push(s.x0, s.y0, Math.min(s.z0, 8), s.x1, s.y1, Math.min(s.z1, 8)); continue; } let l = cut.get(s.tool); if (!l) cut.set(s.tool, (l = [])); l.push(s.x0, s.y0, s.z0, s.x1, s.y1, s.z1); }
    const g = new THREE.Group(), add = (p: number[], c: number, o: number) => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.add(new THREE.LineSegments(b, new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: o }))); };
    [...cut].forEach(([, p], i) => add(p, TOOL_COLORS[i % TOOL_COLORS.length], 0.75)); if (fast.length) add(fast, 0xd9822b, 0.35); g.visible = this.showPaths; this.pathsObj = g; this.group.add(g);
  }
  legend(): { color: string; text: string }[] { if (!this.segs.length) return []; return [...new Set(this.segs.filter((s) => !s.rapid && !s.park).map((s) => s.tool))].map((t, i) => ({ color: css(TOOL_COLORS[i % TOOL_COLORS.length]), text: `T${t} ${this.bits.get(t)?.name ?? ''}` })).concat({ color: '#d9822b', text: 'Fast moves' }); }
  setPaths(v: boolean) { this.showPaths = v; if (this.pathsObj) this.pathsObj.visible = v; this.need = true; }
  seek(t: number) { this.now = Math.max(0, Math.min(this.total, t)); this.onTime(); this.need = true; this.stale = true; }
  private stale = false; private shade = { value: 1 };
  private advance(limit: number): boolean {
    if (!this.live || (this.at > 0 && this.cum[this.at - 1] > this.now)) { this.live = new Stock(this.size, 220000); this.at = 0; }
    const out = { vol: 0, bite: 0, wall: 0 }, end = performance.now() + limit; let n = 0;
    while (this.at < this.segs.length && this.cum[this.at + 1] <= this.now) { const s = this.segs[this.at++], t = this.bits.get(s.tool); if (t && !s.rapid && Math.min(s.z0, s.z1) < 0) this.live.sweep(t, s, out); if ((++n & 31) === 0 && performance.now() > end) return false; }
    return true;
  }
  private showBit() {
    const i = Math.min(this.at, this.segs.length - 1), s = this.segs[i]; if (!s) return; const t = this.bits.get(s.tool);
    if (s.tool !== this.bitNow) { this.bit.clear(); this.bitNow = s.tool; if (t) { const p: THREE.Vector2[] = [new THREE.Vector2(0, 0)]; for (let k = 0; k <= 24; k++) { const r = (t.diameter / 2) * (k / 24); p.push(new THREE.Vector2(r, cutterHeight(t, r))); } p.push(new THREE.Vector2(t.diameter / 2, t.fluteLength), new THREE.Vector2(t.shank / 2, t.fluteLength + Math.abs(t.shank - t.diameter) / 2 + 0.01), new THREE.Vector2(t.shank / 2, t.fluteLength + 14), new THREE.Vector2(0, t.fluteLength + 14)); const m = new THREE.Mesh(new THREE.LatheGeometry(p, 32), new THREE.MeshStandardMaterial({ color: 0xd3dade, metalness: 0.5, roughness: 0.35, side: THREE.DoubleSide })); m.rotation.x = Math.PI / 2; this.bit.add(m); } }
    const f = this.T[i] ? Math.max(0, Math.min(1, (this.now - this.cum[i]) / this.T[i])) : 1; this.bit.position.set(s.x0 + (s.x1 - s.x0) * f, s.y0 + (s.y1 - s.y0) * f, s.z0 + (s.z1 - s.z0) * f); this.bit.visible = this.now < this.total;
  }
  private loop(t: number) {
    const dt = Math.min(0.1, (t - this.last) / 1000); this.last = t;
    if (this.playing) { if (!this.stale) { this.now = Math.min(this.total, this.now + dt * this.speed); if (this.now >= this.total) this.playing = false; } this.stale = true; this.onTime(); }
    if (this.stale && this.field) { this.stale = !this.advance(14); this.fill(this.live!.nx, this.live!.ny, this.live!.h); this.showBit(); }
    if (this.ctl.enableDamping) this.ctl.update(); if (this.need) { this.need = false; this.r.render(this.scene, this.cam); } requestAnimationFrame((q) => this.loop(q));
  }
}
const sign = (r: number[][]) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a; };
const within = (p: number[], r: number[][]) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
