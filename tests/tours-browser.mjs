/* node tests/tours-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   Load the real wallet with a watched address, no server and no external requests. */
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
  } catch { console.log('  skip page tutorials: Playwright is not installed'); process.exit(0); }
}

const root = path.resolve('.');
const base = 'http://localhost:3890';
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, locale: 'fr', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base) {
      const file = path.resolve(root, '.' + url.pathname);
      if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
    }
    if (url.hostname === 'terra-classic-lcd.publicnode.com') return route.fulfill({ json: { balances: [], pagination: {} } });
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('frontier_wallet_v1', JSON.stringify({ v: 2, active: 'a', list: [
      { id: 'a', name: 'Demo', addr: 'terra1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2l', watch: true }
    ] }));
  });
  const click = sel => page.locator(sel).click();
  const shown = sel => page.locator(sel).isVisible();
  const tab = id => click('#tabs [data-tab="' + id + '"]');
  const start = id => click('#st-' + id + ' .tour-start');
  const go = id => page.evaluate(async id => (await import('./assets/js/shell.js')).go(id), id);
  const ready = async () => {
    await page.waitForSelector('#st-home.on');
    await page.waitForSelector('#fw-splash', { state: 'detached' });
  };
  const closed = () => page.waitForSelector('#page-tour', { state: 'hidden' });
  const aligned = sel => page.waitForFunction(sel => {
    const rect = q => document.querySelector(q)?.getBoundingClientRect();
    const spot = rect('.tour-spot'), target = rect(sel), card = rect('.tour-card');
    return target?.width && spot.width >= target.width && Math.abs(spot.left - target.left) < 8 &&
      spot.top <= target.top && spot.bottom >= target.bottom &&
      (spot.right < card.left || spot.left > card.right || spot.bottom < card.top || spot.top > card.bottom);
  }, sel);

  group('first visit, per-page skip and global opt-out');
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await ready();
  ok('the invitation leaves the wallet usable', await shown('#st-home .tour-start') && !await shown('#page-tour'));
  await click('#st-home .tour-skip');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  ok('no repeat after a reload', !await shown('#st-home .tour-invite'));
  await tab('settings');
  await start('settings');
  await click('#page-tour .tour-off');
  ok('disabling in a tutorial closes it and updates Settings', !await shown('#page-tour') &&
    await page.getAttribute('#set-tours', 'aria-checked') === 'false');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await tab('activity');
  ok('a new page also stays quiet after a reload', !await shown('#st-activity .tour-invite'));
  await tab('settings');
  await click('#set-tours');
  await tab('home');

  group('the guide stays separate from the wallet');
  await start('home');
  await aligned('#st-home .wtop');
  ok('the tutorial restarts in the chosen language', await page.textContent('#tour-count') === 'Étape 1 sur 4' &&
    await page.textContent('#tour-next') === 'Suivant');
  await click('#tour-next');
  await aligned('#st-home .bal');
  await page.setViewportSize({ width: 1380, height: 840 });
  await aligned('#tabs .dk-bal');
  await click('#tour-back');
  ok('Back updates progress and focus', await page.textContent('#tour-count') === 'Étape 1 sur 4' &&
    await page.evaluate(() => document.activeElement.id === 'tour-next'));
  for (let i = 0; i < 4; i++) await click('#tour-next');
  await closed();
  await click('#act-recv');
  await start('receive');
  await page.keyboard.press('Shift+Tab');
  ok('Tab stays inside the tutorial above a desktop window', await shown('#st-receive.as-modal') &&
    await page.evaluate(() => document.activeElement.matches('#page-tour .tour-off')));
  await page.keyboard.press('Escape');
  await closed();
  ok('Escape leaves the underlying window open', await shown('#st-receive.as-modal'));
  await click('#st-receive .back');

  // Open the Send view directly. The watched wallet has no key and cannot send.
  await go('send');
  await page.fill('#send-memo', 'untouched');
  await start('send');
  await aligned('#sd-token');
  const picker = await page.locator('#sd-token').boundingBox();
  await page.mouse.click(picker.x + picker.width / 2, picker.y + picker.height / 2);
  ok('clicking the highlight cannot open the real picker', await shown('#page-tour') && !await shown('#sd-sheet'));
  await click('#tour-next');
  await page.setViewportSize({ width: 568, height: 320 });
  await aligned('#send-to');
  await click('#page-tour .tour-skip');
  ok('leaving the tour preserves the form', await page.inputValue('#send-memo') === 'untouched');

  await go('settings');
  await start('settings');
  await page.evaluate(() => { document.querySelector('#p2p-sheet').hidden = false; });
  await closed();
  ok('an incoming confirmation takes priority', await shown('#p2p-sheet'));
  await page.evaluate(() => { document.querySelector('#p2p-sheet').hidden = true; });
  await go('activity');
  await start('activity');
  // Late content should take the place of the heading while the guide is open.
  await page.evaluate(() => {
    const chips = document.querySelector('#ac-chips');
    chips.replaceChildren(document.createElement('button'));
    chips.firstChild.textContent = 'All';
  });
  await aligned('#ac-chips');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('frontier:locked')));
  ok('locking dismisses the tutorial', !await shown('#page-tour'));

  group('resize with an unanswered invitation behind the window');
  await page.setViewportSize({ width: 1380, height: 840 });
  await tab('settings');
  await click('#set-tours');
  await click('#set-tours');
  await tab('home');
  await click('#act-recv');
  ok('opening Receive leaves the Home invitation underneath', await shown('#st-home .tour-invite') &&
    await shown('#st-receive.as-modal .tour-invite'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForSelector('#st-receive.on:not(.as-modal)');
  await click('#st-receive .back');
  ok('Home does not repeat after the window becomes a full page', !await shown('#st-home .tour-invite'));

  group('Android system bars and Back');
  // Capacitor supplies insets even when the WebView reports zero in env().
  // Exercise the real Back listener in shell.js, including after a rotation.
  await page.addInitScript(() => {
    window.Capacitor = { isNativePlatform: () => true, Plugins: { App: {
      addListener(name, fn){ if (name === 'backButton') window.androidBack = fn; },
      minimizeApp(){ window.minimized = true; },
    } } };
  });
  const insets = values => page.evaluate(values => {
    for (const [edge, px] of Object.entries(values)) {
      document.documentElement.style.setProperty('--safe-area-inset-' + edge, px + 'px');
    }
  }, values);
  const inside = values => page.evaluate(({ top, right, bottom, left }) =>
    ['.tour-area', '.tour-card', '.tour-spot'].every(sel => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return r.width > 0 && r.left >= left && r.top >= top &&
        r.right <= innerWidth - right && r.bottom <= innerHeight - bottom;
    }), values);
  const androidBack = () => page.evaluate(() => window.androidBack({ canGoBack: false }));
  const portrait = { top: 24, right: 0, bottom: 48, left: 0 };
  const landscape = { top: 24, right: 48, bottom: 0, left: 28 };
  await page.evaluate(() => localStorage.removeItem('fw:tours'));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await insets(portrait);
  await start('home');
  for (let i = 0; i < 3; i++) await click('#tour-next');
  await aligned('#hm-seg');
  ok('the last step clears the Android navigation bar', await inside(portrait));
  await page.setViewportSize({ width: 640, height: 360 });
  await insets(landscape);
  await aligned('#hm-seg');
  ok('rotation keeps the card clear of the cutout and side buttons', await inside(landscape));
  const flipped = { ...landscape, left: landscape.right, right: landscape.left };
  await insets(flipped);
  await aligned('#hm-seg');
  ok('the highlight follows a change of side without a resize', await inside(flipped));
  await androidBack();
  ok('Back closes a tutorial on Home without minimizing the app',
    !await shown('#page-tour') && await shown('#st-home.on') && !await page.evaluate(() => window.minimized));
  await click('#act-recv');
  await start('receive');
  await androidBack();
  ok('the first Back leaves Receive open', !await shown('#page-tour') && await shown('#st-receive.on'));
  await androidBack();
  ok('the next Back returns to Home without repeating its invitation',
    await shown('#st-home.on') && !await shown('#st-home .tour-invite'));
  ok('no uncaught errors', !errors.length && !await shown('.crash.on'), errors.join(', '));
} finally { await browser.close(); }
report();
