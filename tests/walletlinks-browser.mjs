/* node tests/walletlinks-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   "Switch wallet" and "Back to my wallets" follow the wallets on the device
   while the app runs, not only after a reload (review of #133). Real import,
   lock and reset, no server and no external requests. */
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
  } catch { console.log('  skip wallet links: Playwright is not installed'); process.exit(0); }
}

// published test phrases (BIP-39 vectors): nobody's wallets
const ONE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const TWO = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const root = path.resolve('.');
const base = 'http://localhost:3891';
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
try {
  for (const width of [320, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 700 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base) {
        const file = path.resolve(root, '.' + url.pathname);
        if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
      }
      return route.abort();
    });
    const shown = sel => page.locator(sel).isVisible();
    const go = id => page.evaluate(async id => (await import('./assets/js/shell.js')).go(id), id);
    const press = sel => page.evaluate(sel => document.querySelector(sel).click(), sel);
    const restore = async phrase => {
      await go('import');
      await page.fill('#imp', phrase);
      await page.waitForSelector('#btn-words:not([disabled])'); await press('#btn-words');
      await page.fill('#ip1', '24681357');
      await page.waitForSelector('#btn-import:not([disabled])');
      await press('#btn-import');
      await page.waitForSelector('#st-home.on');
    };
    const lock = async () => { await press('#btn-lock'); await page.waitForSelector('#st-unlock.on'); };

    group('wallets change while the app runs, ' + width + ' px');
    await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#fw-splash', { state: 'detached' });
    ok('no wallet: no way back offered', await shown('#st-welcome') && !await shown('#welcome-back'));
    await restore(ONE);
    await lock();
    ok('one wallet: nothing to switch to', !await shown('#unlock-switch'));
    await restore(TWO);
    await lock();
    ok('a second one: Switch wallet, without a reload', await shown('#unlock-switch'));
    await go('import');
    await press('#st-import [data-go="welcome"]');
    ok('from adding a wallet: the way back is there', await shown('#welcome-back'));
    await press('#btn-reset');
    await page.waitForFunction(() => !localStorage.getItem('frontier_wallet_v1') || !/"addr"/.test(localStorage.getItem('frontier_wallet_v1')));
    await page.waitForSelector('#st-welcome.on');
    ok('all removed: no way back offered, without a reload', !await shown('#welcome-back'));
    ok('no uncaught errors', !errors.length, errors.join(', '));
    await context.close();
  }
} finally { await browser.close(); }
report();
