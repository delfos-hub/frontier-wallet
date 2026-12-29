/* node tests/swaplist-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   The offers of an open swap screen follow the market by themselves, on USDT and
   on GRAM: a new one comes, a sold one goes, a failed read keeps the last ones.
   The half minute between two reads is half a second here. And the seller's link
   "Claim it yourself" is centred like the buttons it stands with. */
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
  } catch { console.log('  skip swap list: Playwright is not installed'); process.exit(0); }
}
const ONE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', ME = 'terra1amdttz2937a3dytmxmkany53pp6ma6dy4vsllv';
const root = path.resolve('.'), base = 'http://localhost:3893', now = () => Math.floor(Date.now() / 1000);
const TA = 'TT1WRksH1E8BmvbxV84hn5gBVAdAKYYRcF', MK = 'terra1' + 'q'.repeat(38);
const mk = (id, over) => Object.assign({ id, maker: MK, maker_tron: TA, price: '36900000', min_lunc: '6840000000000', max_lunc: '13680000000000', total_lunc: '13680000000000', remaining_lunc: '13680000000000', expires: now() + 80000, live: true, maker_stats: {} }, over);
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }), page = await context.newPage(), errors = [];
page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(() => { try { localStorage.setItem('fw:tours', JSON.stringify({ off: true, seen: [] })); } catch (e) {} const si = window.setInterval; window.setInterval = (f, ms, ...a) => si(f, ms === 30000 ? 500 : ms, ...a); });
const W = { offers: [mk('a1')], down: false, takesDown: false, takes: [], one: {}, paused: null, bal: '20000000000000', reads: 0 };
await page.route('**/*', route => {
  const url = new URL(route.request().url()), p = url.pathname;
  if (url.origin === base) { const f = path.resolve(root, '.' + p); if (f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ path: f }); }
  const json = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
  if (/htlc-offers-testnet/.test(url.host)) {
    if (p === '/tron/offers' || p === '/offers') { W.reads++; return W.down ? route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }) : json({ offers: W.net && (p === '/offers') !== (W.net === 'GRAM') ? [] : W.offers }); }
    if (/^(\/tron)?\/offers\/./.test(p)) { const o = W.one[p.split('/').pop()] || W.offers.find(o => p.endsWith(o.id)); return o ? json(o) : route.fulfill({ status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' }); }
    if (/takes$/.test(p) && url.searchParams.get('maker')) return W.takesDown ? route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }) : json({ takes: p === '/takes' && W.net === 'GRAM' || p === '/tron/takes' && W.net === 'USDT' ? W.takes : [], stats: {} });
    if (/takes$/.test(p)) return json({ buys: [] });
  }
  if (/balances/.test(p)) return json({ balance: { denom: 'uluna', amount: W.bal }, balances: [] });
  return route.abort();
});
const press = sel => page.evaluate(sel => document.querySelector(sel).click(), sel);
const until = async f => { for (let i = 0; i < 80; i++) { if (await f()) return true; await page.waitForTimeout(100); } return false; };
await page.goto(base + '/index.html?gramnet=testnet&labs=1', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#fw-splash', { state: 'detached' });
await page.evaluate(async () => (await import('./assets/js/shell.js')).go('import'));
await page.fill('#imp', ONE); await page.fill('#ip1', '24681357'); await page.waitForSelector('#btn-import:not([disabled])'); await press('#btn-import'); await page.waitForSelector('#st-home.on');
await press('#xc-tron-live [data-ttab="buy"]'); await page.waitForSelector('#tr-book .sx-offer');
for (const [net, pre] of [['USDT', 'tr'], ['GRAM', 'gx']]) {
  group('the offers of an open screen, ' + net);
  if (pre === 'gx') { W.offers = [mk('a1')]; W.down = false; await press('#st-tron .sx-net-b[data-net="gram"]'); await page.waitForSelector('#st-gram.on'); }
  const ids = () => page.evaluate(q => [...document.querySelectorAll(q + ' button[data-id]')].map(b => b.dataset.id).sort().join(), '#' + pre + '-book');
  const mine = () => page.evaluate(q => [...document.querySelectorAll(q + ' button[data-id]')].map(b => b.dataset.id).join(), '#' + pre + '-offers');
  ok('one offer to start with', await until(async () => await ids() === 'a1'), await ids());
  await page.evaluate(q => document.querySelector(q).focus(), '#' + pre + '-book button[data-id="a1"]');
  W.offers = [mk('a1'), mk('a2', { price: '36500000' })];
  ok('a new offer comes by itself', await until(async () => await ids() === 'a1,a2'), await ids());
  ok('the button that had the focus keeps it', await page.evaluate(() => (document.activeElement.dataset || {}).id) === 'a1');
  if (pre === 'tr') { await press('#tr-book button[data-id="a1"]'); await page.waitForSelector('#tr-buybox:not([hidden])'); W.offers = [mk('a1'), mk('a2', { price: '36500000' }), mk('a3')];
    await until(async () => await ids() === 'a1,a2,a3'); ok('the picked offer stays marked, its form open', await page.locator('#tr-book .sx-offer.sel button[data-id="a1"]').count() === 1 && await page.locator('#tr-buybox').isVisible()); await press('#tr-bb-x'); }
  W.offers = [mk('a2', { price: '36500000' })];
  ok('a sold one goes, with its Buy button', await until(async () => await ids() === 'a2'), await ids());
  W.offers = [mk('a2', { price: '36500000' }), mk('m1', { maker: ME })];
  ok('mine shows under My offers', await until(async () => await mine() === 'm1'), await mine());
  W.offers = [mk('a2', { price: '36500000', expires: now() + 3 }), mk('a4')]; await until(async () => /a4/.test(await ids()));
  W.down = true; const r = W.reads; await until(async () => W.reads > r + 1);
  ok('the service is away: the offers stay', /a4/.test(await ids()), await ids());
  ok('...without the one past its end', await until(async () => await ids() === 'a4'), await ids());
  W.down = false; W.offers = [];
  ok('back, and none left: the empty list', await until(async () => await page.locator('#' + pre + '-book .sx-make').count() === 1));
}
{
  const at = W.reads; await press('#st-gram .sx-net-b[data-net="tron"]'); await page.evaluate(async () => (await import('./assets/js/shell.js')).go('home')); await page.waitForTimeout(700); const r = W.reads; await page.waitForTimeout(1600);
  ok('the screen is closed: its offers are not read any more', W.reads - r <= 1, String(W.reads - r) + ' ' + at);
}
for (const [net, pre, st] of [['USDT', 'tr', 'tron'], ['GRAM', 'gx', 'gram']]) {
  group('what a seller can still offer, ' + net + ' (#146 review)');
  Object.assign(W, { net, offers: [], takes: [], one: {}, down: false, takesDown: false });
  const show = async () => { await page.evaluate(async () => (await import('./assets/js/shell.js')).go('home')); W.down = true; await press(pre === 'tr' ? '#xc-tron-live [data-ttab="sell"]' : '#xc-gram [data-tab="sell"]'); await page.waitForSelector('#st-' + st + '.on'); };
  await show();
  const said = () => page.locator('#' + pre + '-status').innerText();
  ok('the first read fails: said', await until(async () => /Could not load/.test(await said())), await said());
  W.offers = [mk('b1'), mk('b2')]; W.down = false;
  ok('the service is back: the offers come by themselves, the error goes', await until(async () => await page.locator('#' + pre + '-book button[data-id]').count() === 2 && !/Could not load/.test(await said())), await said());
  const max = async () => { await page.evaluate(q => { document.querySelector(q + '-sell').value = ''; document.querySelector(q + '-max-btn').click(); }, '#' + pre); return (await page.locator('#' + pre + '-sell').inputValue()).replace(/\..*/, ''); };
  const own = over => mk('own', Object.assign({ maker: ME, min_lunc: '2500000000000', max_lunc: '3000000000000', total_lunc: '3000000000000', remaining_lunc: '3000000000000' }, over));
  W.bal = '5400000000000'; W.offers = [own()]; const full = await (async () => { let v = ''; await until(async () => (v = await max()) && Number(v) < 2400000 && Number(v) > 2200000); return v; })();
  ok('3,000,000 of 5,400,000 offered: Max is what is left', Number(full) > 2200000, full);
  W.takesDown = true; W.offers = []; W.one.own = own({ remaining_lunc: '400000000000', live: false }); W.takes = [{ lock_id: 'k'.repeat(4), ton_lock: 'k'.repeat(4), offer_id: 'own', status: 'pending', lunc: '2600000000000', usdt: '1', gram: '1', created: now() - 5, terms: { amount: '1', recipient: TA, timeout: now() + 9000 } }];
  await until(async () => await page.locator('#' + pre + '-offers button').count() === 0); const seen = new Set(); for (let i = 0; i < 12; i++) { if (i === 6) W.takesDown = false; seen.add(await max()); await page.waitForTimeout(250); }
  ok('a buyer takes 2,600,000, the rest leaves the book, the takes come late: Max never moves', seen.size === 1 && seen.has(full), [...seen].join() + ' / ' + full);
  if (pre === 'gx') {
    await page.evaluate(() => { const t = document.querySelector('#gx-ton'); t.value = 'UQDv5WLiT79cdIQjT9KE1BWeyomLMz7H8iRnW5_ef7LkgePj'; document.querySelector('#gx-ton-line').hidden = false; document.querySelector('#gx-ton-edit').hidden = true; document.querySelector('#gx-ton-change').click(); });
    const r = W.reads; await until(async () => W.reads > r + 2);
    ok('the TON address stays open to edit while the lists are read', await page.locator('#gx-ton-edit').isVisible() && await page.evaluate(() => document.activeElement.id) === 'gx-ton');
  }
}
group('"Claim it yourself"');
{
  await press('#xc-tron-live [data-ttab="sell"]');
  const m = await page.evaluate(() => { const d = document.querySelector('#tr-takes'); d.innerHTML = '<div class="gx-item gx-deal"><div class="gx-l"><b>x</b></div><a class="btn solid gx-answer" href="#">Claim it yourself</a></div><div class="gx-item gx-deal"><div class="gx-l"><b>x</b></div><button class="btn solid gx-answer">Claim it yourself</button></div>';
    return [...d.querySelectorAll('.gx-answer')].map(e => { const r = document.createRange(); r.selectNodeContents(e); const t = r.getBoundingClientRect(), b = e.getBoundingClientRect(); return { off: Math.abs((t.top + t.bottom) / 2 - (b.top + b.bottom) / 2), side: Math.abs((t.left + t.right) / 2 - (b.left + b.right) / 2), h: b.height, w: b.width }; }); });
  ok('its words are in the middle, as in a button of the same size', m[0].off <= 1.5 && m[0].side <= 1.5 && Math.abs(m[0].h - m[1].h) <= 1 && Math.abs(m[0].w - m[1].w) <= 1, JSON.stringify(m));
}
ok('no page error', !errors.length, errors.join('|'));
await browser.close();
report();
