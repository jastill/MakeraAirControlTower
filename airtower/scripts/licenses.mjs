// Collects the licence text of everything that ends up inside the app.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync('package.json')), seen = new Map(), walk = (n, from) => {
  const at = [`${from}/node_modules/${n}`, `node_modules/${n}`].find((p) => existsSync(`${p}/package.json`)); if (!at || seen.has(at)) return; const j = JSON.parse(readFileSync(`${at}/package.json`));
  const f = readdirSync(at).find((f) => /^(licen[cs]e|copying)/i.test(f)); seen.set(at, `${j.name} ${j.version} (${typeof j.license === 'string' ? j.license : 'see text'})\n\n${f ? readFileSync(`${at}/${f}`, 'utf8') : 'No licence file is included in the package.'}`); for (const d of Object.keys(j.dependencies ?? {})) walk(d, at);
};
for (const d of Object.keys(pkg.dependencies)) walk(d, '.');
writeFileSync('THIRD_PARTY.txt', `Airtower includes the work of others. OCCT, which reads STEP and IGES files, is LGPL 2.1 and is the separate, replaceable file occt-import-js.wasm.\nBit data comes from Makera's published CarveraProfiles.\n\n${[...seen.values()].join(`\n\n${'='.repeat(70)}\n\n`)}`); console.log(`${seen.size} packages`);
