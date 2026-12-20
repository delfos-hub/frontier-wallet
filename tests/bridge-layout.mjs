/* The Bridge header keeps its shape on every route (a browser check).

   Switching the destination (BNB Smart Chain, Ethereum, Solana) must not move
   anything: at each width the header has the same height on every route, the
   link art sits at the same place, and no network name is cut or spills out
   of its chip. Run in Chromium with the wallet's own font (Exo 2), across
   phone widths (including 411-433 px, where it once broke) and desktop
   widths with the side panels open.

       node tests/bridge-layout.mjs                 full sweep
       node tests/bridge-layout.mjs --quick         a few widths only

   Needs Playwright with Chromium (npm i -g playwright && npx playwright install chromium).
   Without it the check is skipped, not failed. The chain is mocked: no
   network call reaches Terra Classic. Fonts load from Google Fonts as on the
   site; FW_FONTS=<dir with Exo 2 / Rajdhani woff2 files> serves them locally.
*/
import http from 'http';
import fs from 'fs';
import path from 'path';

// Playwright from the project, or from a global install (npm i -g playwright):
// a global package is not seen by import() on its own, so it is looked up in npm's global folder
let chromium;
try { ({ chromium } = await import('playwright')); }
catch (e) {
  try {
    const { createRequire } = await import('module'), { execSync } = await import('child_process');
    const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    ({ chromium } = createRequire(path.join(root, 'noop.js'))('playwright'));
  } catch (e2) { console.log('  skip bridge layout: Playwright is not installed'); console.log('\n0 passed, 0 failed'); process.exit(0); }
}

let pass = 0, fail = 0;
function ok(name, cond, more){
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (more ? '\n       ' + more : '')); }
}

const quick = process.argv.includes('--quick');
const ROOT = path.resolve('.');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = http.createServer((q, r) => {
  const p = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(r);
});
await new Promise(res => server.listen(0, '127.0.0.1', res));
const base = 'http://127.0.0.1:' + server.address().port;

// a watched wallet with some LUNC, and live quotes for the three routes
const FEES = { 56: '1489010895', 1: '3878750498', 1399811149: '1451541308' };
async function lcd(route){
  const u = route.request().url();
  if (u.includes('/by_denom')) return route.fulfill({ json: { balance: { denom: 'uluna', amount: '27996699687' } } });
  const m = u.match(/\/smart\/([^?]+)/);
  if (m) {
    let q = {}; try { q = JSON.parse(Buffer.from(decodeURIComponent(m[1]), 'base64').toString()); } catch (e) {}
    const qd = q.hook && q.hook.quote_dispatch;
    const data = q.connection ? { hook: 'terra1hook' } : qd ? { fees: [{ denom: 'uluna', amount: FEES[qd.msg.dest_domain] || '1' }] } : {};
    return route.fulfill({ json: { data } });
  }
  return route.fulfill({ json: {} });
}
const FONTS = process.env.FW_FONTS;
async function fonts(route){
  const u = route.request().url();
  if (u.includes('googleapis')) {
    const face = (fam, w, f) => `@font-face{font-family:'${fam}';font-weight:${w};font-style:normal;font-display:block;src:url(https://fonts.gstatic.com/x/${f}) format('woff2')}`;
    return route.fulfill({ contentType: 'text/css', body: [400, 500, 600, 700].map(w => face('Exo 2', w, `exo-2-latin-${w}-normal.woff2`)).join('') +
      [600, 700].map(w => face('Rajdhani', w, `rajdhani-latin-${w}-normal.woff2`)).join('') });
  }
  const f = u.split('/').pop(), p = [path.join(FONTS, f), path.join(FONTS, 'fontsource-exo/files', f), path.join(FONTS, 'fontsource-rajdhani/files', f)].find(x => fs.existsSync(x));
  return p ? route.fulfill({ contentType: 'font/woff2', body: fs.readFileSync(p) }) : route.abort();
}

const browser = await chromium.launch(process.env.FW_CHROME ? { executablePath: process.env.FW_CHROME, args: ['--no-sandbox'] } : {});
async function openBridge(width, height){
  const pg = await browser.newPage({ viewport: { width, height } });
  await pg.route(/terra-classic-lcd\.publicnode\.com/, lcd);
  if (FONTS) { await pg.route(/fonts\.googleapis\.com/, fonts); await pg.route(/fonts\.gstatic\.com/, fonts); }
  await pg.route(/coingecko|workers\.dev|accounts\.google/, r => r.abort());
  await pg.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await pg.click('[data-go="watch"]');
  await pg.fill('#wa', 'terra1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2l');
  await pg.click('#btn-watch');
  await pg.waitForSelector('.tab[data-tab="bridge"]', { state: 'attached' });
  await pg.evaluate(() => document.fonts.ready);
  await pg.evaluate(() => document.querySelector('.tab[data-tab="bridge"]').click());
  await pg.waitForTimeout(3000);   // the opening has finished
  return pg;
}
// what must not change between routes, and what must never happen
const MEASURE = () => {
  const r = e => e.getBoundingClientRect();
  const head = document.querySelector('.br-head'), link = document.querySelector('.br-land .br-link');
  const names = [...document.querySelectorAll('.br-chip')].map(c => {
    const b = c.querySelector('b'), cr = r(c), br = r(b);
    return { t: b.textContent, cut: b.scrollWidth > b.clientWidth + 0.5, out: br.right > cr.right + 0.5 || br.left < cr.left - 0.5 };
  });
  return { h: Math.round(r(head).height * 4) / 4, y: Math.round((r(link).top + r(link).height / 2) * 4) / 4, w: Math.round(r(link).width), names };
};
async function sweep(label, widths, height){
  const pg = await openBridge(widths[0], height);
  const bad = [];
  for (const w of widths) {
    await pg.setViewportSize({ width: w, height });
    const seen = {};
    for (const ch of ['ethereum', 'bsc', 'solana']) {
      await pg.evaluate(c => document.querySelector(`.br-net[data-chain="${c}"]`).click(), ch);
      await pg.waitForTimeout(60);
      seen[ch] = await pg.evaluate(MEASURE);
    }
    const v = Object.values(seen);
    const why = [];
    if (new Set(v.map(m => m.h)).size > 1) why.push('height ' + v.map(m => m.h).join('/'));
    if (new Set(v.map(m => m.y)).size > 1) why.push('link moves ' + v.map(m => m.y).join('/'));
    if (v.some(m => m.w < 40)) why.push('link too small ' + v.map(m => m.w).join('/'));
    v.forEach(m => m.names.forEach(n => { if (n.cut || n.out) why.push(`"${n.t}" ${n.cut ? 'cut' : 'spills out'}`); }));
    if (why.length) bad.push(w + ' px: ' + [...new Set(why)].join(', '));
  }
  await pg.close();
  ok(`${label}: same header on every route, names whole (${widths[0]}-${widths[widths.length - 1]} px, ${widths.length} widths)`, !bad.length, bad.slice(0, 8).join('\n       '));
}
const range = (a, b, s = 1) => { const o = []; for (let x = a; x <= b; x += s) o.push(x); return o; };

try {
  if (quick) {
    await sweep('phone', [320, 360, 390, 411, 422, 433, 440], 823);
    await sweep('desktop', [1123, 1280, 1440, 1571, 1920], 900);
  } else {
    await sweep('phone', range(320, 480), 823);
    await sweep('tablet and small laptop', range(481, 1099, 6), 900);
    await sweep('desktop, side panels open', range(1100, 1920, 3), 900);
  }
} finally { await browser.close(); server.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
