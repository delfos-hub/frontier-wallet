/* node tests/defihome-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   The order of a real start: a watched address has no PIN, so its wallet can be
   open before defi.js has run, and the event that says so is gone by then
   (#135 review 4). defi.js is served late here; the page is the shipped one. */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import { group, ok, report } from './harness.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch {
  try {
    const global = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    ({ chromium } = createRequire(path.join(global, 'noop.js'))('playwright'));
  } catch { console.log('  skip DeFi at start: Playwright is not installed'); process.exit(0); }
}
const root = path.resolve('.'), base = 'http://localhost:3894';
const GRDX = 'terra1dttut659lxn35m7elu794rglzjzmph3a7v8cs6866qn0csa05u7sk0jg3s';
const ME = 'terra1l74mn5dh8lsun003ukzzm60crgdgav9fff6kx7', TOK = 'terra1vhgq25vwuhdhn9xjll0rhl2s67jzw78a4g2t78y5kz89q9lsdskq2pxcj2';
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(20000);
  let late = false, reads = 0, opened = 0, served = 0;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === base) {
      const file = path.resolve(root, '.' + url.pathname);
      if (late && url.pathname.endsWith('/defi.js')) {
        await page.waitForFunction(() => document.querySelector('#st-home.on')).catch(() => {});
        opened = Date.now(); await new Promise(r => setTimeout(r, 300)); served = Date.now();
      }
      if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
    }
    const json = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
    if (/coingecko/.test(url.host)) return json({ 'terra-luna': { usd: 0.00004 }, terrausd: { usd: 0.005 } });
    const c = url.pathname.match(/contract\/([^/]+)\/smart\/(.+)$/);
    if (c && c[1] === GRDX) {
      const m = JSON.parse(Buffer.from(decodeURIComponent(c[2]), 'base64').toString());
      if (m.assets) { reads++; return json({ data: [{ amount: '5000000' }] }); }
      return json({ data: { token_address: TOK } });
    }
    if (/\/balances\//.test(url.pathname)) return json({ balances: [{ denom: 'uluna', amount: '1000000' }], pagination: {} });
    return route.abort();
  });
  group('a watched address, reopened, with defi.js behind the rest');
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#fw-splash', { state: 'detached' });
  await page.evaluate(async () => (await import('./assets/js/shell.js')).go('watch'));
  await page.fill('#wa', ME);
  await page.waitForSelector('#btn-watch:not([disabled])');
  await page.evaluate(() => document.querySelector('#btn-watch').click());
  await page.waitForSelector('#st-home.on');
  // nothing about its positions is known on the device
  await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('fw:earn:')).forEach(k => localStorage.removeItem(k)));
  late = true; reads = 0;
  await page.goto(base + '/index.html?again', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#st-home.on');
  await page.waitForFunction(() => /^1 position/.test(document.querySelector('#earn-sub').textContent), null, { timeout: 60000 }).catch(() => {});
  ok('home was open before defi.js came', opened > 0 && served > opened);
  ok('its positions are read all the same', reads > 0, 'reads ' + reads);
  ok('and the card has them', /^1 position/.test(await page.locator('#earn-sub').textContent()), await page.locator('#earn-sub').textContent());
} finally { await browser.close(); }
report();
