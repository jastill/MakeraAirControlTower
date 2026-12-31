import library from './toolLibrary.json';

export type ToolKind = 'flat' | 'ball' | 'vbit' | 'drill';
export type MaterialId = 'softwood' | 'hardwood' | 'plastic' | 'aluminum' | 'brass' | 'copper' | 'fr4' | 'carbon';
export interface Preset { rpm: number; feed?: number; plunge: number; stepdown?: number }
export interface Tool {
  id: string; name: string; kind: ToolKind;
  /** Largest cutting diameter, mm */ diameter: number;
  flutes: number; fluteLength: number; shank: number;
  /** Included angle for V bits, degrees */ angle?: number;
  /** Flat width at the tip of a V bit, mm */ tip?: number;
  metal?: boolean; cut?: string; custom?: boolean;
  presets: Partial<Record<MaterialId, Preset>>;
}
export interface Material {
  id: MaterialId; name: string;
  /** Approximate cutting energy, J per mm³ removed. Textbook ballpark, used only for load warnings. */ energy: number;
  note: string; color: number;
}

export const MATERIALS: Material[] = [
  { id: 'softwood', name: 'Softwood or MDF', energy: 0.05, color: 0xd9b382, note: 'Cuts easily but fuzzes. MDF dust is harmful, so run extraction and wear a mask.' },
  { id: 'hardwood', name: 'Hardwood', energy: 0.1, color: 0x9a6a42, note: 'Burns if the bit dwells or rubs. Keep the feed up. Carve with the grain running along the longest strokes where you can.' },
  { id: 'plastic', name: 'Acrylic or other plastic', energy: 0.1, color: 0x9fd3df, note: 'Melts if chips are too thin. A single flute bit clears chips best. Never cut PVC without strong ventilation.' },
  { id: 'aluminum', name: 'Aluminum', energy: 0.9, color: 0xb9bec4, note: 'Take shallow passes with a bit marked for metal. Use a little lubricant and keep chips out of the cut.' },
  { id: 'brass', name: 'Brass', energy: 2, color: 0xc9a24b, note: 'Grabs sharp bits. Clamp it hard and take light passes.' },
  { id: 'copper', name: 'Copper', energy: 2.5, color: 0xb87048, note: 'Gummy. Lubricate and take light passes.' },
  { id: 'fr4', name: 'Circuit board (FR4)', energy: 0.5, color: 0x2e7d4f, note: 'Glass dust is harmful. Use extraction and wear a mask.' },
  { id: 'carbon', name: 'Carbon fiber sheet', energy: 0.5, color: 0x33363a, note: 'Conductive, harmful dust. Use extraction and wear a mask.' },
];
export const material = (id: string): Material => {
  const m = MATERIALS.find((m) => m.id === id);
  if (!m) throw new Error(`Unknown material "${id}". Use one of: ${MATERIALS.map((m) => m.id).join(', ')}`);
  return m;
};

export const LIBRARY = library as unknown as Tool[];
const rad = Math.PI / 180;

export function validateTool(t: Tool): Tool {
  const bad = (m: string): never => { throw new Error(`Bit "${t.name}": ${m}`); };
  if (!t.name) bad('needs a name');
  if (!['flat', 'ball', 'vbit', 'drill'].includes(t.kind)) bad('unknown shape');
  if (!(t.diameter > 0 && t.diameter <= 60)) bad('diameter must be between 0 and 60 mm');
  if (!(t.fluteLength > 0)) bad('needs a cutting length');
  if (!(t.flutes >= 1)) bad('needs at least one flute');
  if (!(t.shank > 0)) bad('needs a shank diameter');
  if (t.kind === 'vbit') {
    if (!(t.angle! > 5 && t.angle! < 170)) bad('V angle must be between 5 and 170 degrees');
    if ((t.tip ?? 0) < 0 || (t.tip ?? 0) >= t.diameter) bad('tip width must be smaller than the diameter');
  }
  return t;
}

/** Height of the cutter surface above its tip at radius r, or Infinity outside the cutter. */
export function cutterHeight(t: Tool, r: number): number {
  const R = t.diameter / 2;
  if (r > R + 1e-9) return Infinity;
  switch (t.kind) {
    case 'flat': return 0;
    case 'ball': return R - Math.sqrt(Math.max(0, R * R - r * r));
    case 'vbit': return Math.max(0, (r - (t.tip ?? 0) / 2) / Math.tan((t.angle! / 2) * rad));
    case 'drill': return r / Math.tan(59 * rad);
  }
}
/** Deepest a V bit can cut before its full width is buried. */
export const vMaxDepth = (t: Tool) => Math.min(t.fluteLength, (t.diameter - (t.tip ?? 0)) / 2 / Math.tan((t.angle! / 2) * rad));
/** Depth at which a V bit makes a groove of half width w. */
export const vDepth = (t: Tool, w: number) => Math.max(0, (w - (t.tip ?? 0) / 2) / Math.tan((t.angle! / 2) * rad));

const FALLBACK: Record<MaterialId, { feed: number; plunge: number; doc: number }> = {
  softwood: { feed: 800, plunge: 250, doc: 0.5 }, hardwood: { feed: 700, plunge: 250, doc: 0.3 },
  plastic: { feed: 700, plunge: 250, doc: 0.3 }, aluminum: { feed: 400, plunge: 100, doc: 0.05 },
  brass: { feed: 300, plunge: 100, doc: 0.03 }, copper: { feed: 300, plunge: 100, doc: 0.03 },
  fr4: { feed: 400, plunge: 150, doc: 0.1 }, carbon: { feed: 400, plunge: 150, doc: 0.1 },
};
export interface Cut { rpm: number; feed: number; plunge: number; stepdown: number; source: 'makera' | 'estimate' }
/** Speeds for a bit and material. Makera's published preset when there is one, otherwise a cautious estimate. */
export function speeds(t: Tool, m: MaterialId): Cut {
  const f = FALLBACK[m];
  const p = t.presets[m];
  const est = { rpm: 12000, feed: Math.round(f.feed * Math.min(1, Math.max(0.35, t.diameter / 3))), plunge: f.plunge, stepdown: +Math.max(0.05, t.diameter * f.doc).toFixed(2) };
  if (!p) return { ...est, source: 'estimate' };
  return { rpm: p.rpm, feed: p.feed ?? est.feed, plunge: p.plunge, stepdown: p.stepdown || est.stepdown, source: 'makera' };
}
