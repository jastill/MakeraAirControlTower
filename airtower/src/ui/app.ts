import type { App } from '../server/app.ts';
import type { Tool } from '../core/tools.ts';
import { Viewer } from './viewer.ts';

type S = ReturnType<App['state']>;
const $ = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q)!;
const KEY = $<HTMLMetaElement>('meta[name=key]').content;
let S: S, lib: { mcp: { url: string; command: string; args: string[]; env: Record<string, string> }; tools: Tool[]; materials: { id: string; name: string; note: string; color: number }[]; fonts: { id: string; name: string; bundled: boolean }[] }, tab = 'design', shown = '', panelKey = '', jogStep = 1;
// Everything except the picture still works on a computer without 3D graphics.
const view: Viewer = (() => { try { return new Viewer($<HTMLCanvasElement>('#gl')); } catch { $('#gl').replaceWith(Object.assign(document.createElement('p'), { textContent: 'The 3D view needs graphics acceleration, which is off on this computer.', style: 'padding:60px 24px' })); return { empty() {}, design() {}, result() {}, legend: () => [], seek() {}, setPaths() {}, onTime() {}, total: 0, now: 0 } as any; } })();

type Kid = Node | string | number | null | undefined | false | Kid[];
function h(tag: string, p: Record<string, any> = {}, ...kids: Kid[]): HTMLElement {
  const [t, ...c] = tag.split('.'), e = document.createElement(t || 'div'); if (c.length) e.className = c.join(' ');
  for (const [k, v] of Object.entries(p)) { if (v === undefined || v === false || v === null) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'value') (e as any).value = v; else if (k === 'checked') (e as any).checked = v; else e.setAttribute(k, v === true ? '' : String(v)); }
  const add = (k: Kid): void => { if (Array.isArray(k)) k.forEach(add); else if (k || k === 0) e.append(k as any); }; add(kids); if ('value' in p) (e as any).value = p.value; return e;
}
let toastT: any; const toast = (m: string) => { const t = $('#toast'); t.textContent = m; t.className = 'on'; clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), Math.max(4000, m.length * 70)); };
async function api(name: string, input: any = {}): Promise<any> { const r = await fetch(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-airtower-key': KEY }, body: JSON.stringify(input) }), j = await r.json(); if (j.error) throw new Error(j.error); return j.ok; }
const get = (p: string) => fetch(p, { headers: { 'x-airtower-key': KEY } });
const run = (name: string, input?: any) => api(name, input).catch((e) => { toast(e.message); panelKey = ''; paint(); });
const n1 = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d).replace(/\.0+$/, '') : '-');
const mins = (m: number) => (m < 1 ? 'under a minute' : m < 90 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`);
const btn = (text: string, f: () => void, c = '', p = {}) => h(`button${c ? '.' + c.split(' ').join('.') : ''}`, { type: 'button', onclick: f, ...p }, text);
const field = (label: string, el: HTMLElement) => h('label.f', {}, label, el);
const num = (k: string, label: string, v: number | null | undefined, f: (n: number) => void, p: any = {}) => field(label, h('input', { type: 'number', step: 'any', min: 0, 'data-k': k, value: v ?? '', onchange: (e: any) => { const x = parseFloat(e.target.value); if (Number.isFinite(x)) f(x); }, ...p }));
const chk = (label: string, v: boolean, f: (b: boolean) => void) => h('label.chk', {}, h('input', { type: 'checkbox', checked: v, onchange: (e: any) => f(e.target.checked) }), h('span', {}, label));
const note = (i: { severity: string; title: string; detail: string; line?: number }) => h(`.note.${i.severity}`, {}, h('b', {}, i.title), i.detail, i.line ? h('small', {}, ` G-code line ${i.line}.`) : null);

const TABS: [string, string][] = [['design', 'Design'], ['stock', 'Stock'], ['bits', 'Bits and steps'], ['sim', 'Simulate'], ['run', 'Run']];
const go = (t: string) => { tab = t; panelKey = ''; paint(); $('#panel').scrollTop = 0; };

async function sendFile(f: File) { try { const u = new URLSearchParams({ name: f.name }); const r = await fetch(`/api/upload?${u}`, { method: 'POST', headers: { 'x-airtower-key': KEY }, body: f }), j = await r.json(); if (j.error) throw new Error(j.error); go('design'); } catch (e: any) { toast(e.message); } }
const chooseFile = () => { const i = h('input', { type: 'file', accept: '.svg,.dxf,.dwg,.stl,.step,.stp,.iges,.igs,.obj,.3mf,.nc,.gcode,.cnc,.ngc,.tap' }) as HTMLInputElement; i.onchange = () => i.files?.[0] && sendFile(i.files[0]); i.click(); };

let draft: { text: string; height: number; fontId: string; align: string } | null = null;
function design(): Kid[] {
  const s = S.source; draft ??= { text: s?.text ?? '', height: s?.height ?? 15, fontId: s?.fontId ?? 'roboto-slab-700', align: s?.align ?? 'center' }; const d = draft, sz = S.designSize;
  const fonts = (b: boolean) => lib.fonts.filter((f) => f.bundled === b).map((f) => h('option', { value: f.id }, f.name));
  const scaleBy = (k: 'width' | 'height') => (v: number) => run('place_design', { [k]: v });
  return [h('h2', {}, 'What are you making?'), h('p.soft', {}, 'Open a drawing or model, or type some text to carve.'), btn('Open a file', chooseFile, 'go wide'),
    h('h3', {}, 'Or carve text'), h('textarea', { 'data-k': 'txt', 'aria-label': 'Text to carve', placeholder: 'Your text', oninput: (e: any) => (d.text = e.target.value), value: d.text }),
    h('.row', { style: 'margin-top:8px' }, num('txh', 'Capital height, mm', d.height, (v) => (d.height = v)), field('Font', h('select', { 'data-k': 'txf', onchange: (e: any) => (d.fontId = e.target.value), value: d.fontId }, h('optgroup', { label: 'Included' }, fonts(true)), h('optgroup', { label: 'On this computer' }, fonts(false)))), field('Lines', h('select', { 'data-k': 'txa', onchange: (e: any) => (d.align = e.target.value), value: d.align }, ['left', 'center', 'right'].map((a) => h('option', { value: a }, a[0].toUpperCase() + a.slice(1)))))),
    btn(s?.kind === 'text' ? 'Update text' : 'Use this text', () => run('add_text', d)),
    S.kind && [h('h3', {}, S.name), S.warnings.map((w) => h('.note.warning', {}, w)),
      sz && [h('.row', {}, num('w', 'Width, mm', sz.x, scaleBy('width')), num('hh', S.kind === 'model' ? 'Depth, mm' : 'Height, mm', sz.y, scaleBy('height')), num('rot', 'Turn, degrees', S.place.rotate, (v) => run('place_design', { rotate: v }), { min: -360 })),
        h('.row', {}, num('px', 'From left, mm', S.place.x, (v) => run('place_design', { x: v }), { placeholder: 'Centered' }), num('py', 'From front, mm', S.place.y, (v) => run('place_design', { y: v }), { placeholder: 'Centered' }), S.kind === 'model' ? field('Side facing up', h('select', { 'data-k': 'up', value: S.place.up, onchange: (e: any) => run('place_design', { up: e.target.value }) }, [['+z', 'Top'], ['-z', 'Bottom'], ['+y', 'Back'], ['-y', 'Front'], ['+x', 'Right'], ['-x', 'Left']].map(([v, t]) => h('option', { value: v }, t)))) : null),
        S.kind === 'model' && h('p.soft', {}, `The model is ${n1(sz.z)} mm tall. The bit works from above, so undercuts are not possible.`), btn('Center it on the stock', () => run('place_design', { x: null, y: null }), 'quiet')],
      btn('Next: stock', () => go('stock'), 'go wide')]];
}
function stock(): Kid[] {
  const m = lib.materials.find((m) => m.id === S.material)!;
  return [h('h2', {}, 'What are you cutting?'), h('p.soft', {}, 'Measure the real piece, especially its thickness. Everything below depends on it.'),
    h('.row', {}, num('sx', 'Width, mm', S.stock.x, (v) => run('set_stock', { x: v })), num('sy', 'Depth, mm', S.stock.y, (v) => run('set_stock', { y: v })), num('sz', 'Thickness, mm', S.stock.z, (v) => run('set_stock', { z: v }))),
    h('.pick', {}, lib.materials.map((q) => h('button', { type: 'button', 'aria-pressed': String(q.id === S.material), onclick: () => run('set_stock', { material: q.id }) }, q.name))), h('.note', {}, m.note),
    h('h3', {}, 'Extras'), chk('Switch a vacuum on the external control port with the spindle', S.dust, (b) => run('set_stock', { dust: b })), chk('Air assist', S.air, (b) => run('set_stock', { air: b })),
    h('p.soft', {}, 'The colored axes in the view mark the work zero: front left corner, on the top face.'), S.kind && btn('Next: bits and steps', () => { go('bits'); if (S.kind !== 'gcode' && !S.steps.length) void run('plan_job'); }, 'go wide')];
}
const GOALS: [string, string, string][] = [['carve', 'V carve', 'Sharp lettering and artwork'], ['pocket', 'Pocket', 'Flat-bottomed recess'], ['cutout', 'Cut out', 'Shapes cut right through'], ['engrave', 'Engrave', 'Trace the lines']];
const openSteps = new Set<string>();
function bits(): Kid[] {
  if (!S.kind) return [h('h2', {}, 'Bits and steps'), h('p.soft', {}, 'Open a design first.'), btn('Go to design', () => go('design'))];
  if (S.kind === 'gcode') return [h('h2', {}, 'Which bits does this file use?'), h('p.soft', {}, 'G-code only stores numbers. Match each one to the bit you will fit, so the simulation can check it.'), S.gcodeTools.map((t) => field(`Tool ${t.number}`, h('select', { value: t.toolId ?? '', 'data-k': `g${t.number}`, onchange: (e: any) => e.target.value && run('assign_gcode_bit', { number: t.number, toolId: e.target.value }) }, h('option', { value: '' }, 'Choose a bit'), lib.tools.map((q) => h('option', { value: q.id }, q.name))))), h('p'), btn('Simulate', sim, 'go wide')];
  const d = S.planOpts.depth;
  return [h('h2', {}, 'Bits and steps'), S.kind === 'artwork' && h('.pick', {}, GOALS.map(([id, t, s]) => h('button', { type: 'button', 'aria-pressed': String(S.goal === id), onclick: () => run('plan_job', { goal: id }) }, t, h('small', {}, s)))),
    h('.row', {}, S.kind === 'artwork' && S.goal !== 'cutout' ? num('dep', S.goal === 'carve' ? 'Deepest cut, mm' : 'Depth, mm', d, (v) => run('plan_job', { depth: v }), { placeholder: 'Suggested' }) : null, h('div', {}, (S.hasOutline || S.kind === 'model') && S.goal !== 'cutout' ? chk('Cut the piece free', S.planOpts.cutOut !== false, (b) => run('plan_job', { cutOut: b, depth: d })) : null)),
    h('.flex', {}, btn('Suggest again', () => run('plan_job', { depth: d })), btn(`My bits (${S.bits.mine.length})`, myBits)), S.planNotes.map((t) => h('.note.warning', {}, t)),
    S.steps.map((o, i) => {
      const upd = (c: any) => run('update_step', { id: o.id, ...c });
      const det = (k: string, title: string, ...kids: Kid[]) => h('details', { open: openSteps.has(o.id + k), ontoggle: (e: any) => (e.target.open ? openSteps.add(o.id + k) : openSteps.delete(o.id + k)) }, h('summary', {}, title), kids);
      return h(`.step${o.enabled ? '' : '.off'}`, {}, h('header', {}, h('b', {}, `${i + 1}. ${o.name}`), chk('Use', o.enabled, (b) => upd({ enabled: b }))), h('div', {}, o.bit), o.speeds && h('small', {}, `${o.speeds.rpm} rpm, ${o.speeds.feed} mm/min${o.type === 'finish' ? '' : `, ${n1(o.speeds.stepdown, 2)} mm per pass`}. ${o.speeds.source === 'makera' ? "Makera's tested speeds." : 'Cautious estimate.'}`),
        o.why?.length ? h('ul', {}, o.why.map((w) => h('li', {}, w))) : null,
        o.options.length > 1 && det('c', 'Compare other bits', o.options.map((c) => h('.opt', {}, h('.flex', { style: 'justify-content:space-between;margin:0' }, h('b', {}, c.name), c.id === o.toolId ? h('small', {}, 'In use') : btn('Use this', () => upd({ toolId: c.id }))), h('div', {}, c.pros.map((p) => h('div.pro', {}, p)), c.cons.map((p) => h('div.con', {}, p)))))),
        o.speeds && det('s', 'Adjust', h('.row', {}, o.depth !== undefined && num(o.id + 'd', 'Depth, mm', o.depth, (v) => upd({ depth: v })), o.type !== 'finish' && num(o.id + 'p', 'Per pass, mm', o.speeds.stepdown, (v) => upd({ stepdown: v })), o.type === 'finish' && num(o.id + 'o', 'Row spacing, mm', o.stepover, (v) => upd({ stepover: v })), o.type === 'profile' && num(o.id + 't', 'Tabs', o.tabs ?? 0, (v) => upd({ tabs: Math.round(v) }))), h('.row', {}, num(o.id + 'r', 'Spindle, rpm', o.speeds.rpm, (v) => upd({ rpm: v })), num(o.id + 'f', 'Feed, mm/min', o.speeds.feed, (v) => upd({ feed: v })), num(o.id + 'l', 'Plunge, mm/min', o.speeds.plunge, (v) => upd({ plunge: v }))), btn('Remove this step', () => run('remove_step', { id: o.id }), 'quiet')));
    }), S.steps.length ? btn('Simulate', sim, 'go wide') : !S.busy && btn('Suggest bits and steps', () => run('plan_job'), 'go wide')];
}
const sim = () => { go('sim'); void run('simulate'); };
function simulate(): Kid[] {
  const r = S.result; if (!r) return [h('h2', {}, 'Simulate'), h('p.soft', {}, 'Checks the exact G-code the machine will run: crashes, depth, bit reach, spindle load and time.'), S.kind && btn('Simulate', sim, 'go wide', { disabled: !!S.busy })];
  const f = r.fit;
  return [h('h2', {}, !r.passed ? 'Fix these before cutting' : r.issues.some((i) => i.severity === 'warning') ? 'It can run, but read these first' : 'The cut looks good'), h('p.soft', {}, `About ${mins(r.minutes)}, including ${r.toolChanges} bit change${r.toolChanges === 1 ? '' : 's'}.`), r.issues.map(note), !r.issues.length && h('.note.good', {}, h('b', {}, 'No problems found'), 'This cannot see your clamps, or a work zero set in the wrong place.'),
    f && h('.note', {}, h('b', {}, `${Math.floor(f.within * 1000) / 10}% of the surface is within 0.1 mm of your model`), `The most material left behind is ${n1(f.leftover, 2)} mm.`),
    h('h3', {}, 'By bit'), h('table', {}, h('tr', {}, h('th', {}, 'Bit'), h('th', {}, 'Time'), h('th', {}, 'Deepest'), h('th', {}, 'Load')), r.tools.map((t) => h('tr', {}, h('td', {}, `T${t.toolNumber} ${t.name}`), h('td', {}, t.minutes < 1 ? `${Math.round(t.minutes * 60)} s` : `${Math.round(t.minutes)} min`), h('td', {}, `${n1(t.deepest, 2)} mm`), h('td', {}, `${Math.max(1, Math.round(t.peakWatts / 2))}%`)))), h('p'),
    h('.flex', {}, btn('Save G-code', saveG), btn('Simulate again', sim)), r.passed && btn('Next: run it', () => go('run'), 'go wide')];
}
async function saveG() { const t = await (await get('/api/gcode')).text(), a = h('a', { href: URL.createObjectURL(new Blob([t], { type: 'text/plain' })), download: `${S.name.replace(/[^\w -]/g, '') || 'job'}.nc` }) as HTMLAnchorElement; a.click(); }
function runTab(): Kid[] {
  const m = S.machine, s = m.status;
  if (!m.connected || !s) return [h('h2', {}, 'Connect to your Carvera Air'), h('p.soft', {}, 'Close the Makera controller first. The machine only talks to one program at a time.'), btn('Find it on my network', () => run('find_machines'), 'go wide', { disabled: !!S.busy }), h('p'), m.found.map((f) => h('.step', {}, h('header', {}, h('div', {}, h('b', {}, f.name), h('small', {}, ` ${f.address}`)), f.busy ? h('small', {}, 'In use by another program') : btn('Connect', () => run('connect_machine', { host: f.address }))))),
    h('.row', { style: 'grid-template-columns:1fr auto;grid-auto-flow:row' }, field('Or type its address', h('input', { id: 'host', 'data-k': 'host', value: m.lastHost, placeholder: '192.168.1.50' })), btn('Connect', () => run('connect_machine', { host: $<HTMLInputElement>('#host').value.trim() }))), h('h3', {}, 'No machine nearby?'), btn('Use the practice machine', () => run('connect_machine', { host: 'simulator' })), h('p.soft', {}, 'It behaves like the real one, but nothing moves.')];
  const idle = s.state === 'Idle' && m.upload === null && !m.running && !s.playing && s.rpm < 100, j = (x: any) => () => run('jog', x), J = jogStep, active = m.running || ['Run', 'Pause', 'Wait', 'Tool', 'Hold'].includes(s.state);
  const next = s.state === 'Tool' ? S.result?.bits.find((b) => b.number === s.targetTool) : null;
  return [h('h2', {}, m.practice ? 'Practice machine' : 'Carvera Air'), m.upload !== null && h('.note', {}, h('b', {}, 'Sending the job'), h('progress', { max: 1, value: m.upload })),
    s.state === 'Alarm' && h('.note.error', {}, h('b', {}, s.haltText ?? 'The machine is in an alarm'), 'Find out why, then unlock and home it.', h('.flex', { style: 'margin:8px 0 0' }, btn('Unlock', () => run('unlock_machine')), btn('Home', () => run('home_machine')))),
    s.state === 'Tool' && h('.note.warning', {}, h('b', {}, `Fit the bit for T${s.targetTool}${bitName(s.targetTool, next)}`), 'Seat it in the collet, tighten it and take your hands out. The machine then moves by itself to measure it.', h('.flex', { style: 'margin:8px 0 0' }, btn('The bit is in, carry on', () => run('confirm_bit'), 'go'))),
    h('.dro', {}, ['X', 'Y', 'Z'].map((a, i) => h('div', {}, h('small', {}, a), n1(s.wpos[i], 2)))),
    active ? [m.running && h('progress', { max: 100, value: s.percent ?? 0 }), m.running && h('p.soft', {}, `${s.percent ?? 0}% of the file, ${mins((s.elapsed ?? 0) / 60)} so far. Spindle ${Math.round(s.rpm)} rpm.${s.state === 'Pause' ? ' The spindle can keep turning during a pause, so keep your hands out.' : ''}`), h('.flex', {}, !m.running ? null : s.state === 'Pause' ? btn('Resume', () => run('resume_job'), 'go') : btn('Pause', () => run('pause_job'), '', { disabled: s.state === 'Tool' }), btn(m.running ? 'End the job' : 'Cancel', () => run('end_job')))]
      : [h('h3', {}, 'Move'), h('.flex', {}, [0.1, 1, 10, 50].map((d) => h('button', { type: 'button', 'aria-pressed': String(d === J), class: d === J ? 'go' : '', onclick: () => { jogStep = d; panelKey = ''; paint(); } }, `${d} mm`)), btn('Home', () => run('home_machine'), '', { disabled: !idle })),
        h('.jog', {}, [['Left', { x: -J }], ['Right', { x: J }], ['Back', { y: J }], ['Front', { y: -J }], ['Up', { z: J }], ['Down', { z: -J }]].map(([t, d]: any) => btn(t, j(d), '', { disabled: !idle }))),
        h('h3', {}, 'Set up'), h('p.soft', {}, m.loaded ? `Loaded: ${lib.tools.find((t) => t.id === m.loaded!.toolId)?.name}.` : 'Load the first bit here before setting zero, so the machine knows its length.'),
        S.result?.bits[0]?.toolId && m.loaded?.toolId !== S.result.bits[0].toolId ? btn(`Load ${S.result.bits[0].name}`, () => run('load_bit', { toolId: S.result!.bits[0].toolId }), '', { disabled: !idle }) : null,
        h('p.soft', { style: 'margin-top:10px' }, 'Move the tip to the front left corner of the stock. Lower it until it just grips a sheet of paper, then set zero.'), h('.flex', {}, btn('Zero X and Y', () => run('set_work_zero', { axes: ['x', 'y'] }), '', { disabled: !idle }), btn('Zero Z', () => run('set_work_zero', { axes: ['z'] }), '', { disabled: !idle })),
        h('h3', {}, 'Cut'), m.blockers.map((b) => h('.note.warning', {}, b)), btn('Check and start', () => run('request_run'), 'go wide', { disabled: m.blockers.length > 0 })],
    h('h3', {}, 'Assistant'), chk('Let the assistant move the machine: home, jog, set zero, ask for bits and resume. It can never start a cut.', m.allowMotion, (b) => run('allow_motion', { on: b })),
    h('h3', {}, 'Messages'), h('.log', {}, S.log.slice(-25).reverse().map((l) => h('div', {}, l.text))), h('p'), btn('Disconnect', () => run('disconnect_machine'), 'quiet')];
}
const bitName = (n: number, b: any) => { const t = S.machine.loaded?.number === n ? lib.tools.find((t) => t.id === S.machine.loaded!.toolId)?.name : b?.name; return t ? `: ${t}` : ''; };

function myBits() {
  const d = $<HTMLDialogElement>('#dlg'), mine = new Set(S.bits.mine), kinds: [string, string][] = [['vbit', 'V bits and engravers'], ['flat', 'Flat bits'], ['ball', 'Ball nose bits'], ['drill', 'Drills']]; let only = S.bits.onlyMine;
  const f: any = { kind: 'flat', diameter: 3.175, flutes: 2, fluteLength: 12, shank: 3.175, angle: 60, tip: 0.1 };
  const inp = (k: string, l: string) => field(l, h('input', { type: k === 'name' ? 'text' : 'number', step: 'any', value: f[k] ?? '', oninput: (e: any) => (f[k] = k === 'name' ? e.target.value : +e.target.value) }));
  d.replaceChildren(h('h2', {}, 'My bits'), h('p.soft', {}, "Tick the ones you own. The list comes from Makera's published tool libraries."), h('div', { style: 'max-height:46vh;overflow:auto' }, kinds.map(([k, t]) => [h('h3', {}, t), lib.tools.filter((q) => q.kind === k).map((q) => chk(q.name, mine.has(q.id), (b) => (b ? mine.add(q.id) : mine.delete(q.id))))])),
    h('details', {}, h('summary', {}, 'Add another bit'), h('.row', {}, inp('name', 'Name'), field('Shape', h('select', { value: 'flat', onchange: (e: any) => (f.kind = e.target.value) }, kinds.map(([k, t]) => h('option', { value: k }, t))))), h('.row', {}, inp('diameter', 'Diameter, mm'), inp('fluteLength', 'Cutting length, mm'), inp('shank', 'Shank, mm'), inp('flutes', 'Flutes')), h('.row', {}, inp('angle', 'V angle, degrees'), inp('tip', 'V tip, mm')), chk('Made for metal', false, (b) => (f.metal = b)), btn('Add', async () => { try { const { angle, tip, ...x } = f; const t = await api('add_bit', f.kind === 'vbit' ? { ...x, angle, tip } : x); mine.add(t.id); await library(); await api('set_my_bits', { mine: [...mine] }); d.close(); myBits(); } catch (e: any) { toast(e.message); } })),
    chk('Only suggest bits I own', only, (b) => (only = b)), h('.flex', {}, btn('Cancel', () => d.close()), btn('Save', async () => { await run('set_my_bits', { mine: [...mine], onlyMine: only }); d.close(); if (S.steps.length) void run('plan_job', { depth: S.planOpts.depth }); }, 'go'))); if (!d.open) { if (S.machine.running) d.show(); else d.showModal(); } // Never cover the stop button during a cut.
}
function assistant() {
  const d = $<HTMLDialogElement>('#dlg'), m = lib.mcp;
  d.replaceChildren(h('h2', {}, 'Connect an assistant'), h('p.soft', {}, 'Any assistant that supports MCP can design, choose bits and simulate here while you watch. Only you can start a cut. Keep Airtower open while you use it.'),
    h('h3', {}, 'Claude Desktop'), h('p.soft', {}, 'In Claude, open Settings, Developer, Edit Config. Add this, then restart Claude.'), h('pre', {}, JSON.stringify({ mcpServers: { airtower: { command: m.command, args: m.args, env: m.env } } }, null, 2)),
    h('h3', {}, 'Claude Code'), h('pre', {}, `claude mcp add --transport http airtower ${m.url}`), h('h3', {}, 'Anything else'), h('p.soft', {}, 'Use this address with streamable HTTP.'), h('pre', {}, m.url), h('.flex', {}, btn('Close', () => d.close(), 'go')));
  if (!d.open) { if (S.machine.running) d.show(); else d.showModal(); }
}
let asking = '';
function approval() {
  const a = S.approval, d = $<HTMLDialogElement>('#dlg'); if (!a) { if (asking) { asking = ''; d.close(); } return; } if (asking === a.id) return; asking = a.id;
  const on = new Set<number>(), start = btn('Start cutting', async () => { start.setAttribute('disabled', ''); await run('approve_run', { id: a.id, ticked: on.size }); }, 'go', { disabled: true });
  d.replaceChildren(h('h2', {}, `Ready to cut ${S.name}?`), h('p.soft', {}, `${a.from === 'assistant' ? 'The assistant is asking to start this job. ' : ''}It takes about ${mins(a.seconds / 60)}. Check each item at the machine, not from memory.`), ...a.checklist.map((t, i) => chk(t, false, (b) => { b ? on.add(i) : on.delete(i); start.toggleAttribute('disabled', on.size !== a.checklist.length); })), h('.flex', {}, btn('Not now', () => run('dismiss_run')), start)); d.oncancel = () => void run('dismiss_run'); if (!d.open) d.showModal();
}
function paint() {
  if (!S || !lib) return; const m = S.machine, r = S.result;
  $('#job').textContent = S.kind ? S.name : ''; $('#busy').textContent = S.busy; $('#stop').hidden = !m.connected; $('#mach').textContent = m.connected ? `${m.practice ? 'Practice' : 'Air'}: ${m.status?.state ?? '...'}` : 'No machine';
  $('#tabs').replaceChildren(...TABS.map(([id, t]) => h('button', { type: 'button', class: (id === 'design' && S.kind) || (id === 'bits' && S.steps.length) || (id === 'sim' && r?.passed) ? 'ok' : id === 'sim' && r && !r.passed ? 'bad' : '', 'aria-current': id === tab ? 'step' : undefined, onclick: () => go(id) }, t)));
  // Rebuild the side panel only when what it shows has changed, and keep the field being typed in.
  const st = m.status, key = JSON.stringify([tab, S.version, S.busy, S.bits, S.planNotes, tab === 'run' && [m.found, m.connected, m.upload, m.blockers, m.allowMotion, m.running, m.loaded, st?.state, st?.wpos, st?.percent, st?.targetTool, S.log.length]]); approval(); if (key === panelKey) return; panelKey = key;
  const p = $('#panel'), f = document.activeElement as HTMLInputElement | null, k = f?.dataset?.k, v = f?.value, typing = k && f && 'value' in f;
  p.replaceChildren(); const add = (c: Kid): void => { if (Array.isArray(c)) c.forEach(add); else if (c) p.append(c as Node); }; add(({ design, stock, bits, sim: simulate, run: runTab } as any)[tab]());
  if (typing) { const e = p.querySelector<HTMLInputElement>(`[data-k="${k}"]`); if (e) { if (tab === 'run' || k!.startsWith('tx')) e.value = v!; e.focus(); } }
}
async function scene() {
  const key = `${S.version}:${S.result?.hash ?? ''}`; if (key === shown) return; shown = key; $('#view').classList.toggle('empty', !S.kind); $('#play').hidden = !S.result; const color = lib.materials.find((m) => m.id === S.material)!.color, s = { ...S.stock };
  if (!S.kind) view.empty();
  else if (S.result) { const bitsBy = new Map(S.result.bits.map((b) => [b.number, lib.tools.find((t) => t.id === b.toolId)!] as const).filter((b) => b[1])); const [g, q] = await Promise.all([get('/api/gcode').then((r) => r.text()), get('/api/stock')]); const [nx, ny] = (q.headers.get('x-grid') ?? '').split(',').map(Number), b = await q.arrayBuffer(); if (key !== shown) return; if (q.ok) view.result(s, color, g, bitsBy, nx, ny, new Float32Array(b)); }
  else { const a = S.kind === 'artwork' ? await (await get('/api/design')).json() : null, t = S.kind === 'model' ? new Float32Array(await (await get('/api/mesh')).arrayBuffer()) : null; if (key !== shown) return; view.design(s, color, a, t); }
  $('#legend').replaceChildren(...view.legend().map((l) => h('span', {}, h('i', { style: `background:${l.color}` }), l.text)));
}
const library = async () => { lib = await (await get('/api/library')).json(); };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
view.onTime = () => { $<HTMLInputElement>('#seek').value = String((1000 * view.now) / (view.total || 1)); $('#time').textContent = `${clock(view.now)} / ${clock(view.total)}`; $('#pp').textContent = view.playing ? 'Pause' : 'Play'; };
$('#pp').onclick = () => { if (!view.playing && view.now >= view.total) view.seek(0); view.playing = !view.playing; view.onTime(); };
$('#seek').oninput = (e: any) => { view.playing = false; view.seek((view.total * +e.target.value) / 1000); }; $('#speed').onchange = (e: any) => (view.speed = +e.target.value); $('#paths').onchange = (e: any) => view.setPaths(e.target.checked); $('#stop').onclick = () => run('emergency_stop'); $('#ai').onclick = assistant; $('#toast').onclick = () => ($('#toast').className = '');
const v = $('#view'); addEventListener('dragover', (e) => { e.preventDefault(); v.classList.add('over'); }); addEventListener('dragleave', (e) => { if (!e.relatedTarget) v.classList.remove('over'); }); addEventListener('drop', (e) => { e.preventDefault(); v.classList.remove('over'); const f = e.dataTransfer?.files[0]; if (f) void sendFile(f); });
await library(); const es = new EventSource(`/api/events?key=${KEY}`); es.onmessage = (e) => { S = JSON.parse(e.data); paint(); void scene(); }; es.onerror = () => { $('#busy').textContent = 'Airtower is not running. Open it again.'; if (es.readyState === 2) setTimeout(() => location.reload(), 2000); };
(window as any).airtower = view;
