/* node tests/swapscreen-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   The swap screens on a real page: the switch between USDT and GRAM, the offers,
   the picked one, the empty list, and the width in every language. */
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
  } catch { console.log('  skip swap screens: Playwright is not installed'); process.exit(0); }
}
const ONE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const root = path.resolve('.'), base = 'http://localhost:3893', now = () => Math.floor(Date.now() / 1000);
const TA = 'TT1WRksH1E8BmvbxV84hn5gBVAdAKYYRcF', MK = 'terra1' + 'q'.repeat(38);
const offer = (id, price, st) => ({ id, maker: MK, maker_tron: TA, price, min_lunc: '6840000000000', max_lunc: '13680000000000', total_lunc: '13680000000000', remaining_lunc: '13680000000000', expires: now() + 80000, live: true, maker_stats: st });
const OFFERS = [offer('o2', '36900000', { answered: 8, unanswered: 1 }), offer('o1', '36549700', { answered: 12, unanswered: 0 }), offer('o3', '37313400', {})];
if (!globalThis.window) Object.assign(globalThis, { window: globalThis, location: { search: '?gramnet=testnet', hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} } });
const PIN = (await import('../assets/js/gram-net.js')).NETS.testnet, RULES = Object.assign({}, PIN.policy, { tax_bps: 50, ton_code_hash: PIN.tonCodeHash });
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
try {
  for (const [width, height] of [[320, 640], [390, 844], [1440, 900]]) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    // no tutorial strip: it goes away once a page was visited, that is not a jump of the switch
    await context.addInitScript(() => { try { localStorage.setItem('fw:tours', JSON.stringify({ off: true, seen: [] })); } catch (e) {} });
    const page = await context.newPage(), errors = [];
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => errors.push(e.message));
    let empty = false, price = 0.00004;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base) {
        const file = path.resolve(root, '.' + url.pathname);
        if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
      }
      const json = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
      if (/htlc-offers-testnet/.test(url.host)) {
        if (/^\/tron\/offers\/./.test(url.pathname)) return json(OFFERS.find(o => url.pathname.endsWith(o.id)));
        if (url.pathname === '/tron/offers') return json({ offers: empty ? [] : OFFERS });
        // the GRAM side: empty lists. Unread, nothing can be published there either (#146 review 2)
        if (url.pathname === '/offers') return json({ policy: RULES, offers: [] });
        if (url.pathname === '/policy') return json(RULES);
        if (url.pathname === '/takes') return json({ takes: [], stats: {} });
        if (url.pathname === '/committed') return json({ maker: url.searchParams.get('maker'), committed_lunc: '0' });
        if (url.pathname === '/tron/takes') return json(url.searchParams.get('maker') ? { takes: [], stats: {} } : { buys: [] });
      }
      if (/balances/.test(url.pathname)) return json({ balance: { denom: 'uluna', amount: '14200000000000' }, balances: [] });
      if (/coingecko/.test(url.host) && price) return json({ 'terra-luna': { usd: price }, 'the-open-network': { usd: 0.8 } });
      return route.abort();
    });
    const press = sel => page.evaluate(sel => document.querySelector(sel).click(), sel);
    const lit = sel => page.locator(sel).isVisible();
    const fits = () => page.evaluate(() => {
      const out = [...document.querySelectorAll('.step.on *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); });
      return document.documentElement.scrollWidth <= innerWidth && !out.length;
    });
    group('the swap screens, ' + width + ' px');
    await page.goto(base + '/index.html?gramnet=testnet&labs=1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#fw-splash', { state: 'detached' });
    await page.evaluate(async () => (await import('./assets/js/shell.js')).go('import'));
    await page.fill('#imp', ONE); await page.fill('#ip1', '24681357');
    await page.waitForSelector('#btn-import:not([disabled])');
    await press('#btn-import');
    await page.waitForSelector('#st-home.on');
    await press('#xc-tron-live [data-ttab="buy"]');
    await page.waitForSelector('#tr-book .sx-offer');
    ok('the best price first, marked, once', await page.evaluate(() => document.querySelector('#tr-book .sx-offer button').dataset.id === 'o1' && document.querySelectorAll('#tr-book .sx-best').length === 1 && !!document.querySelector('#tr-book .sx-offer .sx-best')));
    ok('its size in USDT to the cent', /250 - 500 USDT/.test(await page.locator('#tr-book .sx-offer').first().innerText()));
    ok('the buyer\'s steps, not the seller\'s', width < 1080 ? !await lit('.sx-hero .sx-steps >> nth=0') : await lit('#st-tron .sx-hero .sx-steps[data-side="buy"]') && !await lit('#st-tron .sx-hero .sx-steps[data-side="sell"]'));
    await press('#tr-book button[data-id="o2"]');
    await page.waitForSelector('#tr-buybox:not([hidden])');
    ok('the picked offer is marked while its form is open', await page.locator('#tr-book .sx-offer.sel button[data-id="o2"]').count() === 1 && await page.locator('#tr-book .sx-offer.sel').count() === 1);
    ok('nothing runs out of the screen', await fits());
    await press('#tr-bb-x');
    ok('closed: no offer is marked', await page.locator('#tr-book .sx-offer.sel').count() === 0);
    empty = true; await press('#tr-refresh');
    await page.waitForSelector('#tr-book .sx-make');
    await press('#tr-book .sx-make');
    ok('no offers: the button opens the seller\'s side', await lit('#tr-pane-sell') && !await lit('#tr-pane-buy'));
    // the switch: what is under it stays where it is, at once and once all is read
    const places = () => page.evaluate(() => { const st = document.querySelector('.step.on'); return ['.sx-net', '.sx-hero', '.gx-tabs', '.sx-cols:not([hidden]) .sx-side', '.sx-cols:not([hidden])'].map(q => { const e = st.querySelector(q), r = e.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round).join(); }).join(' | '); });
    const colour = () => page.evaluate(() => getComputedStyle(document.querySelector('.step.on')).getPropertyValue('--n1').trim());
    // the notices belong to the rules of each network, not served here
    await page.addStyleTag({ content: '#gx-notice,#tr-notice{display:none!important}' });
    const moved = [], red = await colour();
    for (const t of ['buy', 'sell']) {
      await press('#st-tron .gx-tab[data-ttab="' + t + '"]'); await page.waitForTimeout(60); const at = await places();
      await press('#st-tron .sx-net-b[data-net="gram"]');
      for (const ms of [0, 500]) { await page.waitForTimeout(ms); const now = await places(); if (now !== at) moved.push(t + ' ' + ms + ': ' + at + ' -> ' + now); }
      if (t === 'buy') ok('each network in its own colour, on one screen each', red && await colour() && red !== await colour());
      await press('#st-gram .sx-net-b[data-net="tron"]');
      { const now = await places(); if (now !== at) moved.push(t + ' back: ' + at + ' -> ' + now); }
    }
    ok('nothing jumps when the network is switched', !moved.length, moved.join('\n'));
    await press('#st-tron .sx-net-b[data-net="gram"]');
    ok('GRAM: its screen, on the same side', await lit('#st-gram') && await lit('#gx-pane-sell') && !await lit('#st-tron'));
    await press('#st-gram .sx-net-b[data-net="tron"]');
    ok('and back', await lit('#st-tron') && await lit('#tr-pane-sell'));
    const tight = [];
    // a deal with the longest button, as drawBuys writes it (counter-audit E08-13)
    await page.evaluate(() => { const d = document.createElement('div'); d.innerHTML = '<div class="gx-item gx-deal" id="t-deal"><span class="xc-ico gx-deal-ico"><span class="sym"></span><span class="sym"></span></span><div class="gx-l"><b>5,000,000 LUNC for 250 USDT</b><span>The seller locked your LUNC.</span></div><button class="btn solid gx-answer" type="button">Claim the LUNC myself</button></div>'; document.querySelector('#tr-book').before(d); });
    for (const l of ['fr', 'it', 'es', 'tr', 'ru']) {
      await press('.lg-tile[data-lang="' + l + '"]'); await page.waitForTimeout(80);
      for (const t of ['sell', 'buy']) { await press('#st-tron .gx-tab[data-ttab="' + t + '"]'); if (!await fits()) tight.push(l + ' ' + t); }
    }
    await page.evaluate(() => document.querySelector('#t-deal').parentNode.remove());
    ok('it fits in every language', !tight.length, tight.join());
    await press('#set-lang');
    // an amount that follows the market goes with the price (#137 review)
    if (width === 1440) for (const [net, pre, get] of [['tron', 'tr', '250'], ['gram', 'gx', '312.5']]) {
      const at = q => page.evaluate(ms => { if (!window.__now) { window.__now = Date.now.bind(Date); window.__skew = 0; Date.now = () => window.__now() + window.__skew; } window.__skew += ms; }, q);
      const val = async id => (await page.locator('#' + pre + '-' + id).inputValue()).replace(',', '.'), refresh = async () => { await page.locator('#' + pre + '-refresh').evaluate(b => b.click()); await page.waitForTimeout(500); };
      // an amount that is worked out once the price is in: waited for
      const becomes = async v => { for (let i = 0; i < 200; i++) { if (await val('get') === v) return true; await page.waitForTimeout(100); } return false; };
      if (!await lit('#st-' + net)) await press('.step.on .sx-net-b[data-net="' + net + '"]');
      await press('#st-' + net + ' .gx-tab[data-' + (net === 'tron' ? 't' : '') + 'tab="sell"]');
      price = 0.00004; await at(16 * 60e3); await refresh();
      await page.fill('#' + pre + '-sell', '6250000');
      ok(net + ': the amount follows the market', await becomes(get), await val('get'));
      price = 0; await at(14 * 60e3); await page.fill('#' + pre + '-sell', '12500000');
      ok('the price a quarter of an hour old at most: still followed', await val('get') === String(2 * get), await val('get'));
      await at(2 * 60e3); await page.fill('#' + pre + '-sell', '6250000');
      ok('older, before any refresh: the amount is cleared', await val('get') === '', await val('get'));
      ok('and no offer can be made of it', await page.locator('#' + pre + '-post').isDisabled());
      await refresh(); await page.fill('#' + pre + '-sell', '12500000');
      ok('after a refresh with no answer: still none', await val('get') === '');
      price = 0.00005; await at(60e3); await refresh();
      ok('the prices are back: followed again', await becomes(String(2 * get * 1.25)), await val('get'));
      await page.fill('#' + pre + '-get', '700'); price = 0; await at(16 * 60e3); await refresh(); await page.fill('#' + pre + '-sell', '6250000');
      ok('an amount typed by hand stays', await val('get') === '700', await val('get'));
    }
    // the terms left open while the price runs out: no review of an old amount (#137 review 2)
    if (width === 1440) {
      const at = ms => page.evaluate(ms => { window.__skew += ms; }, ms), msg = () => page.locator('#gx-msg').innerText();
      for (const hand of [false, true]) {
        price = 0.00004; await at(16 * 60e3); await page.locator('#gx-refresh').evaluate(b => b.click()); await page.waitForTimeout(500);
        await page.evaluate(() => { const t = document.querySelector('#gx-ton'); t.value = 'kQDv5WLiT79cdIQjT9KE1BWeyomLMz7H8iRnW5_ef7LkgU7j'; t.dispatchEvent(new Event('input')); document.querySelector('.gx-chip[data-pct="0"]').click(); });
        await page.fill('#gx-sell', '6250000'); if (hand) await page.fill('#gx-get', '330');
        price = 0; await at(14 * 60e3 + 50e3);
        await press('#gx-post'); await page.waitForSelector('#gx-terms:not([hidden])');
        await at(11e3); await press('#gx-terms-ok'); await page.waitForTimeout(300);
        const open = await lit('#gx-sheet');
        if (hand) { ok('gram: an amount typed by hand goes on to the review', open && /330 GRAM/.test(await page.locator('#gx-lines').innerText()), await msg()); await press('#gx-sheet-x'); }
        else ok('gram: the price ran out while the terms were open: no review, the amount cleared', !open && await page.locator('#gx-get').inputValue() === '' && !!await msg(), open + ' ' + await msg());
        await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (/terms/.test(k)) localStorage.removeItem(k); });
      }
    }
    // USDT not offered on this network: no switch at all
    await page.evaluate(() => { document.querySelector('#xc-tron-live').hidden = true; document.dispatchEvent(new CustomEvent('frontier:wallet', { detail: {} })); });
    await page.evaluate(async () => (await import(performance.getEntriesByType('resource').map(r => r.name).find(n => /\/shell\.js/.test(n)))).go('gram'));
    ok('with one swap only there is no switch', !await lit('#st-gram .sx-net'));
    ok('no script error', errors.length === 0, errors.join('\n'));
    await context.close();
  }
} finally { await browser.close(); }
report();
