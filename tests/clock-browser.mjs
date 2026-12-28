/* node tests/clock-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   Audit E12, B02: the buyer's own claim close to the end of the seller's lock, on a
   real page, with a device two minutes fast, slow or on time. The first screen
   decides nothing before the chain's time is known; the next one is right, the
   same on every device. The clocks stand still, so 150 and 151 s stay what they are. */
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
  } catch { console.log('  skip clock: Playwright is not installed'); process.exit(0); }
}
const root = path.resolve('.'), base = 'http://localhost:3893', H = c => c.repeat(64), ID = H('2');
const ONE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', ME = 'terra1amdttz2937a3dytmxmkany53pp6ma6dy4vsllv';
const TA = 'TT1WRksH1E8BmvbxV84hn5gBVAdAKYYRcF', T = Math.floor(Date.now() / 1000);          // the chains' time
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
const bad = [], first = [], asked = [], boc = [];
let n = 0;
async function open(width, off, tron, shared, wallet){
  const context = shared || await browser.newContext({ viewport: { width, height: 720 }, reducedMotion: 'reduce' }), page = await context.newPage();
  page.setDefaultTimeout(20000);
  let gone = 0;                         // how far the chains have moved on since T
  let hold = null;                      // the chain's answer waits until the first screen was looked at
  await page.addInitScript(t => { localStorage.setItem('fw:lang', 'en'); const D = Date; const F = class extends D { constructor(...a){ super(...(a.length ? a : [t * 1000])); } static now(){ return (t + (window.slept || 0) + (window.awake || 0)) * 1000; } }; window.Date = F; const p = performance.now.bind(performance); performance.now = () => p() + (window.awake || 0) * 1000; }, T + off);
  if (wallet) await page.addInitScript(a => { window.tronWeb = { ready: true, defaultAddress: { base58: a }, fullNode: { host: 'https://nile.trongrid.io' }, trx: {} }; window.tronLink = { ready: true, tronWeb: window.tronWeb, request: async () => ({ code: 200 }) }; }, TA);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === base) { const f = path.resolve(root, '.' + url.pathname); if (f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ path: f }); }
    const json = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify(o) });
    if (/blocks\/latest$/.test(url.pathname)) { if (hold) await hold; return json({ block: { header: { time: new Date((T + gone) * 1000).toISOString() } } }); }
    if (/getnowblock$/.test(url.pathname) && tron) return json({ block_header: { raw_data: { timestamp: (T + gone) * 1000 } } });
    if (/sendBoc$/.test(url.pathname)) { boc.push(page); return json({ ok: true, result: {} }); }
    if (wallet && /triggersmartcontract$/.test(url.pathname)) { asked.push(page); return new Promise(() => {}); }          // the first step of a signature, left open
    if (wallet && /triggerconstantcontract$/.test(url.pathname)) return json({ result: { result: true }, constant_result: ['1'.padStart(64, '0')] });
    return route.abort();
  });
  await page.goto(base + '/index.html?gramnet=testnet&labs=1', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#fw-splash', { state: 'detached' });
  await page.evaluate(async () => (await import('./assets/js/shell.js')).go('import'));
  await page.fill('#imp', ONE); await page.fill('#ip1', '24681357');
  await page.waitForSelector('#btn-import:not([disabled])');
  await page.evaluate(() => document.querySelector('#btn-import').click());
  await page.waitForSelector('#st-home.on');
  const errors = []; page.on('pageerror', e => errors.push(String(e.message)));
  // a purchase nobody answered, its lock ending in `left` seconds; asks: how often the window asked for the views again
  const putBack = (left, refundable) => page.evaluate(([k, id, b]) => { window.asks = 0; if (!window.counted) { window.counted = true; document.addEventListener('frontier:deals-ask', () => { window.asks++; }); } localStorage.setItem(k, JSON.stringify({ [id]: b })); document.dispatchEvent(new CustomEvent('frontier:lang')); },
    ['fw:tron:buys:testnet:' + ME, ID, { created: T - 9000, sentAt: T - 9000, stage: 'unanswered', refundable, offerId: 'o1', lunc: '6840000000000', usdt: '250000000', fee: '1000000', hash: H('a'), secret: H('e'),
      terms: { hash: H('a'), amount: '250000000', fee: '1000000', network_fee: '13960000', timeout: T + left, taker_ref: H('c'), recipient: TA, refund_to: TA, fee_to: TA, relayer: TA } }]);
  const back = () => page.evaluate(() => { const a = document.querySelector('#dw-act'), t = document.querySelector('#tr-buys').textContent; return { asks: window.asks, now: /can come back now/.test(t), checking: /Checking how much/.test(t), list: !!document.querySelector('#tr-buys .tr-refund-buy'), act: !!a && a.getClientRects().length > 0 && /Get my USDT back/.test(a.textContent) }; });
  const put = left => page.evaluate(([k, id, b]) => { localStorage.setItem(k, JSON.stringify({ [id]: b })); document.dispatchEvent(new CustomEvent('frontier:lang')); },
    ['fw:tron:buys:testnet:' + ME, ID, { created: T - 900, sentAt: T - 900, stage: 'claiming', terraLockId: 5, terraTimeout: T + left, since: T - 600, relay: 'held', offerId: 'o1', lunc: '6840000000000', usdt: '250000000', fee: '1000000', hash: H('a'), secret: H('e'),
      terms: { hash: H('a'), amount: '250000000', fee: '1000000', network_fee: '13960000', timeout: T + 7200, taker_ref: H('c'), recipient: TA, refund_to: TA, fee_to: TA, relayer: TA } }]);
  const see = () => page.evaluate(id => ({ list: !!document.querySelector('#tr-buys .tr-selfclaim'), act: (() => { const a = document.querySelector('#dw-act'); return !!a && a.getClientRects().length > 0 && /Claim the LUNC myself/.test(a.textContent); })(),
    checking: /Checking how much time is left/.test(document.querySelector('#tr-buys').textContent) && /Checking how much time is left/.test(document.querySelector('#dw-body').textContent) }), ID);
  // time goes by: with the page awake, or asleep with its timer stopped
  const pass = (s, asleep) => { gone += s; return page.evaluate(([s, k]) => { window[k] = (window[k] || 0) + s; }, [s, asleep ? 'slept' : 'awake']); };
  return { pass, page, context, put, see, putBack, back, errors, holdOn: () => { let go; hold = new Promise(r => { go = r; }); return () => { hold = null; go(); }; } };
}
try {
  group('audit E12, B02: the claim by hand, 149 to 151 s before the end, on a device fast, slow or on time');
  for (const width of [320, 390]) for (const off of [-120, 0, 120]) {
    const p = await open(width, off, true), go = p.holdOn();
    let known = false;
    for (const left of [151, 150, 149]) {
      await p.put(left);
      await p.page.evaluate(id => document.dispatchEvent(new CustomEvent('frontier:deal-open', { detail: { key: 'buy:' + id }, cancelable: true })), ID);
      if (!known) {
        const a = await p.see();
        first.push(a.checking && !a.list && !a.act);
        go(); known = true;
        await p.page.waitForFunction(() => !/Checking how much/.test(document.querySelector('#tr-buys').textContent));
      }
      const s = await p.see(); n++;
      if (s.list !== (left > 150) || s.act !== (left > 150)) bad.push([width, off, left, JSON.stringify(s)].join(' '));
    }
    await p.context.close();
  }
  ok(first.length + ' first screens: neither a button nor its absence, the time is being checked', first.every(Boolean), first.join());
  ok(n + ' screens once the time is known: the button at 151 s, none at 150 and 149, in the list and the window', !bad.length, bad.join(' | '));

  group('#140 review: a refund whose time is close or past, before the chain\u2019s time is known');
  for (const [name, off, left] of [['30 s past, a device on time', 0, -30], ['90 s left, a device two minutes fast', 120, 90], ['30 s past, a device two minutes slow', -120, -30]]) {
    const p = await open(390, off, true), go = p.holdOn();
    await p.putBack(left, true);
    await p.page.evaluate(id => document.dispatchEvent(new CustomEvent('frontier:deal-open', { detail: { key: 'buy:' + id }, cancelable: true })), ID);
    await p.page.waitForTimeout(2500);                          // the window's own ticks
    const a = await p.back();
    ok(name + ': nothing is said to be ready, the time is being checked', a.checking && !a.now && !a.list && !a.act, JSON.stringify(a));
    ok(name + ': the views are not asked for over and over', a.asks < 5 && !p.errors.length, a.asks + ' ' + p.errors.join(' | '));
    go();
    await p.page.waitForFunction(() => !/Checking how much/.test(document.querySelector('#tr-buys').textContent));
    const b = await p.back();
    ok(name + ': then the refund is there only once its time has come, in the list and the window', b.now === (left < 0) && b.list === (left < 0) && b.act === (left < 0), JSON.stringify(b));
    await p.context.close();
  }

  group('E12 M32: two tabs of one browser, with the locks it really has');
  {
    const a = await open(390, 0, true, null, true);
    const b = await open(390, 0, true, a.context, true);
    const press = (p, s) => p.page.evaluate(s => document.querySelector(s).click(), s);
    for (const p of [a, b]) {
      await p.page.evaluate(async () => { (await import('./assets/js/shell.js')).go('tron'); });
      await p.putBack(-60, true);
      await press(p, '#tr-tw-tl');
      await p.page.waitForFunction(() => !document.querySelector('#tr-tw-off').hidden);
      await p.page.waitForSelector('#tr-buys .tr-refund-buy', { state: 'attached' });
      await press(p, '#tr-buys .tr-refund-buy');
      await p.page.waitForSelector('#tr-buys .tr-refund-go:not([disabled])', { state: 'attached' });
    }
    await press(a, '#tr-buys .tr-refund-go');
    await a.page.waitForTimeout(1500);
    await press(b, '#tr-buys .tr-refund-go');
    await b.page.waitForFunction(() => /another Frontier tab/.test(document.querySelector('#tr-status').textContent));
    ok('the second tab asks for nothing while the first one waits', asked.length === 1 && asked[0] === a.page, String(asked.length));
    await a.page.close(); await b.page.waitForTimeout(500);
    await press(b, '#tr-buys .tr-refund-buy');
    await b.page.waitForSelector('#tr-buys .tr-refund-go:not([disabled])', { state: 'attached' });
    await press(b, '#tr-buys .tr-refund-go');
    await b.page.waitForTimeout(1500);
    ok('the first tab closed: the second one can ask', asked.length === 2 && asked[1] === b.page, String(asked.length));
    await a.context.close();
  }

  group('#140 review 6: a device a minute fast that slept: no refund before the lock is over, GRAM and USDT');
  for (const tron of [true, false]) for (const left of [30, 1, 0, -1]) {
    const p = await open(390, 60, tron, null, true), what = (tron ? 'both chains' : 'Terra alone') + ', ' + (left > 0 ? left + ' s before the end' : left ? '1 s after' : 'at the end');
    await p.page.evaluate(async () => { (await import('./assets/js/shell.js')).go('tron'); });
    const skew = () => p.page.evaluate(async () => { try { await (await import('./assets/js/gram.js')).chainSkew(true); } catch (e) {} });
    await skew(); await p.pass(25); await skew(); await p.pass(300, true); await skew(); await p.pass(25); await skew();
    await p.putBack(350 + left, true);
    await p.page.evaluate(([k, id, b]) => { localStorage.setItem(k, JSON.stringify({ [id]: b })); document.dispatchEvent(new CustomEvent('frontier:clock')); },
      ['fw:gram:buys:testnet:' + ME, '0:' + H('3'), { created: T - 9000, stage: 'unanswered', timeout: T + 350 + left, offerId: 'o1', lunc: '6840000000000', gram: '1000000000', hash: H('a'), secret: H('e') }]);
    await p.page.waitForTimeout(300);
    const s = await p.page.evaluate(() => { const g = document.querySelector('.gx-refund'), u = document.querySelector('#tr-buys .tr-refund-buy'), r = { gram: !!g, usdt: !!u, buy: !!document.querySelector('#tr-buys [data-buy]'), text: document.querySelector('#gx-buys').textContent + document.querySelector('#gx-hero').textContent }; if (g) g.click(); return r; });
    await p.page.waitForTimeout(300);
    const sent = boc.filter(x => x === p.page).length;
    ok(what + ': ' + (left > 0 ? 'neither button, the time is being checked, nothing is sent' : 'both buttons, and the GRAM refund goes'), s.buy && s.gram === (left <= 0) && s.usdt === (left <= 0) && sent === (left <= 0 ? 1 : 0) && (left <= 0 || /Checking how much/.test(s.text)) && !p.errors.length, JSON.stringify(s) + sent + p.errors);
    await p.context.close();
  }
} finally { await browser.close(); }
report();
