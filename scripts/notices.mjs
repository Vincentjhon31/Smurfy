// Collects the licenses of everything that ships in Smurfy into THIRD_PARTY_NOTICES.txt. Runs before every packaging.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
// Tools that build or test Smurfy and don't end up in it. Anything new counts as shipped until it is listed here.
const tools = new Set(['@electron/fuses', '@playwright/test', '@tailwindcss/vite', '@vitejs/plugin-react', 'drizzle-kit', 'electron', 'electron-builder', 'electron-vite', 'typescript', 'vite', 'vitest']);
const roots = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies).filter((n) => !tools.has(n) && !n.startsWith('@types/'))];

const found = new Map();
function visit(name, from) {
  let folder = from;
  for (;;) {
    const at = join(folder, 'node_modules', name);
    if (existsSync(join(at, 'package.json'))) return collect(name, at);
    const up = join(folder, '..');
    if (up === folder || folder === '.') return; // optional and not installed
    folder = up;
  }
}
function collect(name, at) {
  const info = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
  const key = `${name} ${info.version}`;
  if (found.has(key)) return;
  const texts = readdirSync(at).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).map((f) => readFileSync(join(at, f), 'utf8').trim());
  const license = typeof info.license === 'string' ? info.license : (info.license?.type ?? info.licenses?.map((l) => l.type).join(' or ') ?? 'not stated');
  found.set(key, { license, text: texts.join('\n\n'), home: info.homepage ?? (typeof info.repository === 'string' ? info.repository : info.repository?.url) ?? '' });
  for (const dep of Object.keys(info.dependencies ?? {})) if (!dep.startsWith('@types/')) visit(dep, at);
}
for (const name of roots) visit(name, process.cwd());

const entries = [...found].sort(([a], [b]) => a.localeCompare(b));
const unknown = entries.filter(([, e]) => /not stated|UNLICENSED|GPL|SSPL|BUSL/i.test(e.license) && !/ OR /.test(e.license));
if (unknown.length > 0) {
  console.error('These licenses need a look before Smurfy is given to others:', unknown.map(([n, e]) => `${n}: ${e.license}`));
  process.exit(1);
}
const line = '='.repeat(80);
writeFileSync(
  'resources/THIRD_PARTY_NOTICES.txt',
  `Smurfy contains the following software by others, under their own licenses.\nElectron and Chromium: see LICENSE.electron.txt and LICENSES.chromium.html in the program folder.\n\n${entries.map(([n, e]) => `${line}\n${n}\nLicense: ${e.license}\n${e.home}\n\n${e.text || 'The package has no license file of its own.'}\n`).join('\n')}`,
);
console.log(`${entries.length} packages written to resources/THIRD_PARTY_NOTICES.txt`);
