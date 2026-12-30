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
// the rules as the offers service publishes them for the testnet pin
if (!globalThis.window) Object.assign(globalThis, { window: globalThis, location: { search: '?gramnet=testnet', hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} } });
const PIN = (await import('../assets/js/gram-net.js')).NETS.testnet, RULES = Object.assign({}, PIN.policy, { tax_bps: 50, ton_code_hash: PIN.tonCodeHash });
const TRULES = Object.assign({ chain: 'tron', network: 'testnet', tron_htlc: PIN.tron.htlc, usdt: PIN.tron.usdt, fee_to: PIN.tron.fee_to, relayer: PIN.tron.relayer, fee_bps: PIN.tron.fee_bps, min_fee: PIN.tron.min_fee, terra_htlc: PIN.htlc,
  min_deal: null, max_deal: null, min_tron_left_sec: 3300, intent_ttl_sec: 1800, tax_bps: 50 }, Object.fromEntries(['t_terra_sec', 'terra_gap_sec', 'min_terra_left_sec', 'report_slack_sec', 'answer_window_sec'].map(k => [k, PIN.policy[k]])));
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }), page = await context.newPage(), errors = [];
page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(() => { try { localStorage.setItem('fw:tours', JSON.stringify({ off: true, seen: [] })); } catch (e) {} const si = window.setInterval; window.setInterval = (f, ms, ...a) => si(ms === 30000 ? () => { if (!window.__still) f(...a); } : f, ms === 30000 ? 500 : ms, ...a); });
const W = { offers: [mk('a1')], down: false, takesDown: false, takes: [], one: {}, paused: null, bal: '20000000000000', reads: 0, owed: '0', owedDown: false, asked: 0, posted: 0, rules: RULES, trules: TRULES, holdBal: null, holdTP: null };
await page.route('**/*', async route => {
  const url = new URL(route.request().url()), p = url.pathname;
  if (url.origin === base) { const f = path.resolve(root, '.' + p); if (f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ path: f }); }
  const json = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
  if (/htlc-offers-testnet/.test(url.host)) {
    if (route.request().method() === 'POST') { if (/offers$/.test(p)) W.posted++; return json({}); }
    if (p === '/committed') { W.asked++; return W.owedDown ? route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }) : json({ maker: url.searchParams.get('maker'), committed_lunc: W.owed }); }
    // GET /policy and GET /tron/policy, never from the list's cache
    if ((p === '/tron/policy' || p === '/policy') && W.down) return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' });
    if (p === '/tron/policy' || p === '/policy') { const now = () => JSON.stringify(Object.assign({ paused: null }, p === '/policy' ? W.rules : W.trules)); let was = now(); if (W.holdTP && !W.holdTP.taken) { W.holdTP.taken = true; await W.holdTP.go; if (W.holdTP && W.holdTP.late) was = JSON.stringify(W.holdTP.late); } return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: was }); }
    // one read of the offers kept back until it is let go (#146 review 3)
    if ((p === '/tron/offers' || p === '/offers') && W.hold && !W.hold.taken) { const h = W.hold, was = JSON.stringify({ policy: p === '/offers' ? W.rules : W.trules, offers: W.offers }); h.taken = true; await h.go; const late = h.late && JSON.stringify({ policy: h.late, paused: h.late.paused || null, offers: W.offers }); return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: late || was }); }
    if (p === '/tron/offers' || p === '/offers') { W.reads++; return W.down ? route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }) : json({ policy: p === '/offers' ? W.rules : W.trules, paused: (p === '/offers' ? W.rules : W.trules).paused || null, offers: W.net && (p === '/offers') !== (W.net === 'GRAM') ? [] : W.offers }); }
    if (/^(\/tron)?\/offers\/./.test(p)) { const o = W.one[p.split('/').pop()] || W.offers.find(o => p.endsWith(o.id)); return o ? json(o) : route.fulfill({ status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' }); }
    if (/takes$/.test(p) && url.searchParams.get('maker')) return W.takesDown ? route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }) : json({ takes: p === '/takes' && W.net === 'GRAM' || p === '/tron/takes' && W.net === 'USDT' ? W.takes : [], stats: {} });
    if (/takes$/.test(p)) return json({ buys: [] });
  }
  if (/by_denom/.test(p) && W.holdBal) { W.holdBal.taken = true; await W.holdBal.go; }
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
  Object.assign(W, { net, offers: [], takes: [], one: {}, down: false, takesDown: false, posted: 0 });
  const show = async () => { await page.evaluate(async () => (await import('./assets/js/shell.js')).go('home')); W.down = true; await press(pre === 'tr' ? '#xc-tron-live [data-ttab="sell"]' : '#xc-gram [data-tab="sell"]'); await page.waitForSelector('#st-' + st + '.on'); };
  await show();
  const said = () => page.locator('#' + pre + '-status').innerText();
  ok('the first read fails: said', await until(async () => /Could not load/.test(await said())), await said());
  W.offers = [mk('b1'), mk('b2')]; W.down = false;
  ok('the service is back: the offers come by themselves, the error goes', await until(async () => await page.locator('#' + pre + '-book button[data-id]').count() === 2 && !/Could not load/.test(await said())), await said());
  const max = async () => { await page.evaluate(q => { document.querySelector(q + '-sell').value = ''; document.querySelector(q + '-max-btn').click(); }, '#' + pre); return (await page.locator('#' + pre + '-sell').inputValue()).replace(/\..*/, ''); };
  const own = over => mk('own', Object.assign({ maker: ME, min_lunc: '2500000000000', max_lunc: '3000000000000', total_lunc: '3000000000000', remaining_lunc: '3000000000000' }, over));
  W.bal = '5400000000000'; W.owed = '3000000000000'; W.offers = [own()]; const full = await (async () => { let v = ''; await until(async () => (v = await max()) && Number(v) < 2400000 && Number(v) > 2200000); return v; })();
  ok('3,000,000 of 5,400,000 offered: Max is what is left', Number(full) > 2200000, full);
  W.takesDown = true; W.offers = []; W.one.own = own({ remaining_lunc: '400000000000', live: false }); W.takes = [{ lock_id: 'k'.repeat(4), ton_lock: 'k'.repeat(4), offer_id: 'own', status: 'locked', lunc: '2600000000000', usdt: '1', gram: '1', created: now() - 5, terms: { amount: '1', recipient: TA, timeout: now() + 9000 } }];
  await until(async () => await page.locator('#' + pre + '-offers button').count() === 0); const seen = new Set(); for (let i = 0; i < 12; i++) { if (i === 6) W.takesDown = false; seen.add(await max()); await page.waitForTimeout(250); }
  ok('a buyer takes 2,600,000, the rest leaves the book, the takes come late: Max never moves', seen.size === 1 && seen.has(full), [...seen].join() + ' / ' + full);
  // the buyer was answered: 2,600,000 left the balance, the rest of 400,000 is in no list and still counts
  W.owedDown = true; W.bal = '2786934673366'; const asked = W.asked; await until(async () => W.asked > asked + 3);
  ok('the count cannot be read while the balance moves: Max stays', await max() === full, await max());
  W.owedDown = false; W.owed = '400000000000'; { const k = W.asked; await until(async () => W.asked > k + 4); }
  ok('#146 review 2: the hidden rest still counts: the same Max', await max() === full, await max());
  // the count goes up elsewhere, the balance too: one unread never mixes with the other
  W.owedDown = true; W.owed = '1000000000000'; W.bal = '5700000000000'; { const k = W.asked, s2 = new Set(); await until(async () => { s2.add(await max()); return W.asked > k + 3; }); ok('...never the new balance with the old count', s2.size === 1 && s2.has(full), [...s2].join()); }
  W.owedDown = false; ok('...then both together', await until(async () => Number(await max()) > 4500000 && Number(await max()) < 4700000), await max());
  for (const listFails of [false, true]) {
    // read A has its figures and waits for its offers; read B, begun later, is done before it
    W.owed = '0'; W.bal = '5400000000000'; W.offers = [mk('b1')]; await until(async () => Number(await max()) > 5300000 || pre === 'tr' && Number(await max()) > 5200000);
    let let_; W.hold = { go: new Promise(r => { let_ = r; }) }; await until(async () => W.hold.taken); await page.waitForTimeout(300);
    W.down = listFails; W.owed = '3000000000000'; W.offers = [mk('b1'), own()];
    const low = await until(async () => (await max()) === full), before = await max(); await page.waitForTimeout(200);
    const all = new Set(); let_(); for (let i = 0; i < 6; i++) { all.add(await max()); await page.waitForTimeout(60); }
    ok('#146 review 3: an older read that ends last' + (listFails ? ', the newer list of offers failed' : '') + ': Max stays at the newer figures', low && all.size === 1 && all.has(full), before + ' ' + [...all].join()); W.hold = null; W.down = false;
  }
  {
    // nothing known from the first read on: no Publish (#146 review 2, case 3)
    W.owedDown = true; W.owed = '0'; W.bal = '5400000000000'; W.takes = []; W.offers = [mk('b1')];
    await page.evaluate(async () => { (await import('./assets/js/shell.js')).go('home'); }); await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#fw-splash', { state: 'detached' });
    await page.waitForSelector('#st-unlock.on, #st-home.on'); if (await page.locator('#st-unlock.on').count()) await page.fill('#pu', '24681357'); await page.waitForSelector('#st-home.on'); await show(); W.down = false;
    await until(async () => await page.locator('#' + pre + '-book button[data-id="b1"]').count() === 1);
    const form = (v, get) => page.evaluate(([q, v, g, a]) => { const e = document.querySelector(q + '-addr') || document.querySelector(q + '-ton'); if (e) { e.value = a; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); } for (const [s, x] of [['-sell', v], ['-get', g]]) { const i = document.querySelector(q + s); i.value = x; i.dispatchEvent(new Event('input')); } }, ['#' + pre, v, get, pre === 'tr' ? TA : 'UQDv5WLiT79cdIQjT9KE1BWeyomLMz7H8iRnW5_ef7LkgePj']);
    const off = () => page.locator('#' + pre + '-post').isDisabled(), msg = () => page.locator('#' + pre + '-msg').innerText();
    await form('6000000', '240'); await page.waitForTimeout(700);
    ok('what can be offered was never read: Publish and Max wait, and it says why', await off() && await page.locator('#' + pre + '-max-btn').isDisabled() && /could not be read, so no offer can be published yet/.test(await msg()), await msg());
    W.owedDown = false;
    ok('read: 6,000,000 of 5,400,000 are refused with the limit', await until(async () => /You can offer up to/.test(await msg())) && await off(), await msg());
    if (pre === 'gx') {
      await form('1000000', '40'); ok('1,000,000: it can be published', await until(async () => !(await off())), await msg());
      await press('#gx-post'); await page.waitForSelector('#gx-terms:not([hidden]), #gx-sheet:not([hidden])'); if (await page.locator('#gx-terms').isVisible()) await press('#gx-terms-ok'); await page.waitForSelector('#gx-sheet:not([hidden])');
      W.bal = '900000000000'; { const k = W.asked; await until(async () => W.asked > k + 4); }
      await page.fill('#gx-pin', '24681357'); await page.waitForSelector('#gx-sheet[data-mode="fail"]');
      ok('the balance falls while the sheet is open: nothing is signed or sent', /balance changed: you can offer up to/.test(await page.locator('#gx-done-text').innerText()) && W.posted === 0, await page.locator('#gx-done-text').innerText() + ' ' + W.posted);
      await press('#gx-done-btns button');
      // #146 review 4: the offers, and with them the rules, fail on the first load; count and balance are read
      W.down = true; W.bal = '5400000000000'; await page.evaluate(async () => { (await import('./assets/js/shell.js')).go('home'); }); await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#fw-splash', { state: 'detached' });
      await page.waitForSelector('#st-unlock.on, #st-home.on'); if (await page.locator('#st-unlock.on').count()) await page.fill('#pu', '24681357'); await page.waitForSelector('#st-home.on');
      // without the half-minute reads: they would start the load again and again here
      await page.evaluate(() => { window.__still = true; }); const cold = W.asked; await show(); await until(async () => W.asked > cold + 1 && /5,400,000/.test(await page.locator('#gx-bal').innerText()));
      const shut = []; for (let i = 0; i < 40; i++) { await form('5390000', '240'); shut.push(await off() && await page.locator('#gx-max-btn').isDisabled()); await page.waitForTimeout(37); }
      ok('#146 review 4: the rules not read, count and balance there: Max and Publish wait', shut.every(Boolean) && /Could not load/.test(await said()), shut.join() + ' ' + await said());
      await press('#gx-post'); await page.waitForTimeout(200); ok('...pressed all the same: no sheet', await page.locator('#gx-sheet').isHidden() && await page.locator('#gx-terms').isHidden());
      W.down = false; await page.evaluate(() => { window.__still = false; }); ok('...they are back, the same wallet: refused with the limit after the tax', await until(async () => /up to 5,372,900\.5 LUNC/.test(await msg())) && await off(), await msg());
      // the rules change, or cannot be read, while the sheet is open
      const sheet = async change => { await form('5370000', '240'); await until(async () => !(await off())); await press('#gx-post'); await page.waitForSelector('#gx-terms:not([hidden]), #gx-sheet:not([hidden])'); if (await page.locator('#gx-terms').isVisible()) await press('#gx-terms-ok'); await page.waitForSelector('#gx-sheet:not([hidden])');
        change(); await page.fill('#gx-pin', '24681357'); await page.waitForSelector('#gx-sheet[data-mode="fail"]'); const text = await page.locator('#gx-done-text').innerText(); await press('#gx-done-btns button'); W.rules = RULES; W.down = false; return text; };
      for (const [what, change, re] of [['a higher tax', () => { W.rules = Object.assign({}, RULES, { tax_bps: 100 }); }, /you can offer up to 5,345,901 LUNC now/], ['a pause', () => { W.rules = Object.assign({}, RULES, { paused: 'closed for a test' }); }, /closed for a test/],
        ['rules that are not this wallet\u2019s', () => { W.rules = Object.assign({}, RULES, { fee_bps: 9 }); }, /Not published: .*fee_bps/], ['no answer', () => { W.down = true; }, /rules could not be read, so this offer was not published/]]) {
        const text = await sheet(change); ok('...the sheet open, then ' + what + ': nothing is signed or sent', re.test(text) && W.posted === 0, text + ' ' + W.posted);
        await press('#gx-refresh'); await until(async () => await page.locator('#gx-notice').isHidden() && !/Could not load/.test(await said())); await page.waitForTimeout(700);
      }
    }
  }
  // #146 review 5: the read of the confirmation (A) is asked for first and answered last; a read of the half minute (B) has newer rules
  if (pre === 'gx') for (const [what, newer, re] of [['a higher tax', { tax_bps: 100 }, /you can offer up to 5,345,901 LUNC now/], ['a pause', { paused: 'closed for a test' }, /closed for a test/]]) {
    W.rules = RULES; await press('#gx-refresh'); await until(async () => await page.locator('#gx-notice').isHidden());
    const put = () => page.evaluate(() => { for (const [q, x] of [['#gx-sell', '5370000'], ['#gx-get', '240']]) { const i = document.querySelector(q); i.value = x; i.dispatchEvent(new Event('input')); } });
    await until(async () => { await put(); return !(await page.locator('#gx-post').isDisabled()); });
    await page.evaluate(() => { window.__still = true; }); await page.waitForTimeout(700);
    await press('#gx-post'); await page.waitForSelector('#gx-sheet:not([hidden])');
    let letA; W.holdTP = { go: new Promise(r => { letA = r; }) }; const posted = W.posted;
    await page.fill('#gx-pin', '24681357'); const held = await until(async () => !!W.holdTP.taken);
    W.rules = Object.assign({}, RULES, newer); await page.evaluate(() => { window.__still = false; }); const r = W.reads; await until(async () => W.reads > r + 1); await page.waitForTimeout(300);
    letA(); await page.waitForSelector('#gx-sheet[data-mode="fail"]'); const text = await page.locator('#gx-done-text').innerText(); W.holdTP = null; await press('#gx-done-btns button');
    ok('#146 review 5: ' + what + ' came while the confirmation read the rules, its own answer older and last: nothing is signed or sent', held && re.test(text) && W.posted === posted, held + ' ' + text + ' ' + W.posted);
    ok('...and the newer rules stay', what === 'a pause' ? await page.locator('#gx-notice').isVisible() : /5345901/.test(await max()), await max());
    W.rules = RULES;
  }
  // #146 review 6
  const gate = () => { let open; const g = { go: new Promise(r => { open = r; }) }; g.open = open; return g; };
  const ready = async () => { W.rules = RULES; W.trules = TRULES; W.owed = '0'; W.bal = '5400000000000'; await page.evaluate(() => { window.__still = false; }); await press('#' + pre + '-refresh'); await until(async () => await page.locator('#' + pre + '-notice').isHidden());
    await until(async () => { await page.evaluate(([q, a]) => { const e = document.querySelector(q + '-addr'); if (e && e.value !== a) { e.value = a; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }
      for (const [s, x] of [['-sell', '5370000'], ['-get', '240']]) { const i = document.querySelector(q + s); i.value = x; i.dispatchEvent(new Event('input')); } }, ['#' + pre, TA]); await page.waitForTimeout(150); return !(await page.locator('#' + pre + '-post').isDisabled()); });
    await page.evaluate(() => { window.__still = true; }); await page.waitForTimeout(700);
    await press('#' + pre + '-post'); await page.waitForSelector('#gx-terms:not([hidden]), #gx-sheet:not([hidden])'); if (await page.locator('#gx-terms').isVisible()) { await press('#gx-terms-ok'); await page.waitForSelector('#gx-sheet:not([hidden])'); } };
  const end = async () => { await page.waitForSelector('#gx-sheet[data-mode="fail"], #gx-sheet[data-mode="done"]'); const s = await page.locator('#gx-done-text').innerText(); await press('#gx-done-btns button'); W.rules = RULES; W.trules = TRULES; W.hold = W.holdTP = W.holdBal = null; await page.evaluate(() => { window.__still = false; }); return s; };
  for (const [what, newer, re] of [['a higher tax', { tax_bps: 100 }, /you can offer up to 5,345,901 LUNC now/], ['a pause', { paused: 'closed for a test' }, /closed for a test/]]) {
    // the confirmation asks (A) and waits; a read of the half minute (B) has newer rules, and its balance never comes; A is answered then
    await ready(); const A = gate(), bal = gate(), posted = W.posted; W.holdTP = A;
    await page.fill('#gx-pin', '24681357'); const held = await until(async () => !!A.taken);
    if (pre === 'gx') W.rules = Object.assign({}, RULES, newer); else W.trules = Object.assign({}, TRULES, newer);
    W.holdBal = bal; const r = W.reads; await page.evaluate(() => { window.__still = false; }); await until(async () => W.reads > r && bal.taken); await page.waitForTimeout(250);
    A.open(); const s = await end(); bal.open();
    ok('#146 review 6: ' + what + ' came with a newer read whose balance is still awaited, the older answer last: nothing is signed or sent', held && re.test(s) && W.posted === posted, held + ' ' + s + ' ' + W.posted);
  }
  if (pre === 'tr') for (const [what, w, re] of [['an empty answer', { chain: undefined }, /Not published: .*did not send/], ['another fee', { fee_bps: 9 }, /Not published: .*another Delfos fee/], ['a burn tax out of bounds', { tax_bps: 101 }, /Not published: .*burn tax/], ['no burn tax', { tax_bps: undefined }, /Not published: .*burn tax/]]) {
    await ready(); const posted = W.posted; W.trules = what === 'an empty answer' ? {} : Object.assign({}, TRULES, w);
    await page.fill('#gx-pin', '24681357'); const s = await end(); ok('#146 review 6: the last answer is ' + what + ': nothing is signed or sent', re.test(s) && W.posted === posted, s + ' ' + W.posted);
  }
  // #146 review 7: the read of the half minute (B) is asked for later, ends first and is a list the service kept: the old rules. The confirmation's own answer (A) comes last and is the newer one
  const base = pre === 'gx' ? RULES : TRULES;
  for (const [what, own, re] of [['a pause', Object.assign({}, base, { paused: 'the relayer is waiting for more TRX' }), /waiting for more TRX/], ['an empty answer', {}, /Not published: /], ['a higher tax', Object.assign({}, base, { tax_bps: 100 }), /you can offer up to 5,345,901 LUNC now/]]
    .concat(pre === 'tr' ? [['a larger smallest deal', Object.assign({}, base, { min_deal: '300000000' }), /smallest or largest deal changed/]] : [])) {
    await ready(); const A = gate(), posted = W.posted; A.late = own; W.holdTP = A;
    await page.fill('#gx-pin', '24681357'); const held = await until(async () => !!A.taken);
    const r = W.reads; await page.evaluate(() => { window.__still = false; }); await until(async () => W.reads > r + 1); await page.waitForTimeout(250);
    A.open(); const s = await end();
    ok('#146 review 7: the confirmation is answered with ' + what + ' after a later read of the kept list: nothing is signed or sent', held && re.test(s) && W.posted === posted, held + ' ' + s + ' ' + W.posted);
  }
  // #146 review 8: a list (B) is delivered while the confirmation's own answer (A), the old rules, is awaited; asked for before A or after it. And a second list, the old rules again, right after B
  const tick = () => page.evaluate(() => { window.__still = false; });
  for (const first of ['B', 'A']) for (const again of [false, true]) for (const [what, own, re] of [['a pause', { paused: 'the relayer is waiting for more TRX' }, /waiting for more TRX/], ['a higher tax', { tax_bps: 100 }, /you can offer up to 5,345,901 LUNC now/]]
    .concat(pre === 'tr' ? [['a larger smallest deal', { min_deal: '300000000' }, /smallest or largest deal changed/]] : []).concat([['unchanged rules', {}, null]])) {
    await ready(); const A = gate(), B = gate(), posted = W.posted, old = Object.assign({}, base);
    A.late = old; B.late = Object.assign({}, base, own);
    if (first === 'B') { W.hold = B; await tick(); await until(async () => !!B.taken); await page.evaluate(() => { window.__still = true; }); }
    W.holdTP = A; await page.fill('#gx-pin', '24681357'); const held = await until(async () => !!A.taken);
    if (first === 'A') { W.hold = B; await tick(); await until(async () => !!B.taken); await page.evaluate(() => { window.__still = true; }); }
    B.open(); await page.waitForTimeout(250);
    if (again) { const r = W.reads; await tick(); await until(async () => W.reads > r); await page.waitForTimeout(250); }
    A.open(); const s = await end();
    ok('#146 review 8: asked for ' + (first === 'B' ? 'before' : 'after') + ' the confirmation, the list comes first, with ' + what + (again ? ', then an older list' : '') + ': ' + (re ? 'nothing is signed or sent' : 'it is published'), held && (re ? re.test(s) && W.posted === posted : W.posted === posted + 1), held + ' ' + s + ' ' + (W.posted - posted));
  }
  { await ready(); const A = gate(), posted = W.posted; W.holdTP = A; await page.fill('#gx-pin', '24681357'); await until(async () => !!A.taken); const r = W.reads; await page.evaluate(() => { window.__still = false; }); await until(async () => W.reads > r + 1); await page.waitForTimeout(250); A.open(); const s = await end();
    ok('...the same order with unchanged rules: it is published', W.posted === posted + 1, s); }
  { await ready(); const posted = W.posted; await page.fill('#gx-pin', '24681357'); await until(async () => W.posted > posted); const s = await end(); ok('...and with the same rules it is published', W.posted === posted + 1, s); }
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
