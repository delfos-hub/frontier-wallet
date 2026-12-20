// Copies the static site from the repo root into mobile/www, the folder
// Capacitor packs into the app. Only what the wallet page loads goes in:
// workers, tests and probe scripts stay out of the APK.
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(here, 'www');
const take = ['index.html', 'terms.html', 'favicon.ico', 'ads.json', 'tonconnect-manifest.json', 'assets', 'vendor'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of take) {
  const src = join(root, f);
  if (!existsSync(src)) { console.error('missing: ' + f); process.exit(1); }
  cpSync(src, join(out, f), { recursive: true });
}
console.log('www ready: ' + take.join(', '));
